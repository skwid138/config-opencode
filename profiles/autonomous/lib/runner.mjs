import { spawn } from "node:child_process"

const MAX_EVENT_LINE_BYTES = 8 * 1024 * 1024

function tokenTotal(value) {
  if (
    !value ||
    !Number.isFinite(value.input) ||
    !Number.isFinite(value.output) ||
    !Number.isFinite(value.reasoning) ||
    !Number.isFinite(value.cache?.read) ||
    !Number.isFinite(value.cache?.write)
  )
    return undefined
  return value.input + value.output + value.reasoning + value.cache.read + value.cache.write
}

export async function runNativeCommand({ binary, args, cwd, env, budget, cancellationRequested, onSpawn, onProgress, primarySessionId }) {
  const startedAt = performance.now()
  const usage = { nativeSteps: 0, tokens: null, costUsd: null, childUsage: "unknown" }
  let tokenKnown = false
  let tokenUnknown = false
  let costKnown = false
  let costUnknown = false
  let sessionId
  let stopReason
  let errorType
  let child
  let interval
  let timeout
  let pendingCancelCheck = false
  let outputBuffer = ""
  let settled = false
  let checkpointQueue = Promise.resolve()
  let openSteps = 0
  let completedSteps = 0
  let streamUncertain = false
  const childSessionIds = new Set()
  let childIdentityUnknown = false
  let processStarted = false

  const accounting = (final = false, successful = false) => {
    // The next provider request can precede step_start. Completed markers are
    // lower bounds, never proof of exact totals after an abnormal termination.
    const incomplete = streamUncertain || openSteps > 0 || (final && !successful)
    return {
      nativeSteps: incomplete ? null : completedSteps,
      completedNativeSteps: completedSteps,
      tokens: !incomplete && tokenKnown && !tokenUnknown ? usage.tokens : null,
      costUsd: !incomplete && costKnown && !costUnknown ? usage.costUsd : null,
      observedTokensLowerBound: usage.tokens ?? 0,
      observedCostUsdLowerBound: usage.costUsd ?? 0,
      accountingStatus: incomplete ? "incomplete" : tokenKnown && !tokenUnknown && costKnown && !costUnknown ? "observed" : "unknown",
      childUsage: usage.childUsage,
      childSessionIds: [...childSessionIds],
      childIdentityUnknown,
    }
  }

  // The owner validates its marker/lock, not arbitrary signal-file contents.
  // No await separates this final check from the synchronous spawn below.
  if (cancellationRequested) {
    let cancelled
    let checkFailed = false
    try { cancelled = await cancellationRequested() } catch { checkFailed = true }
    if (cancelled || checkFailed) return {
      exitCode: checkFailed ? 1 : 130, signal: null, processStarted: false, sessionId: null,
      usage: { ...accounting(), nativeSteps: 0, tokens: 0, costUsd: 0, accountingStatus: "not-started" }, elapsedSeconds: 0,
      stopReason: checkFailed ? "cancel-check-failed" : "cancelled-before-start", errorType: checkFailed ? "cancel-check-failed" : null,
    }
  }

  const result = await new Promise((resolve) => {
    const finish = async (code, signal) => {
      if (settled) return
      settled = true
      if (outputBuffer.trim()) consumeLine(outputBuffer)
      if (interval) clearInterval(interval)
      if (timeout) clearTimeout(timeout)
      process.removeListener("SIGINT", interrupt)
      process.removeListener("SIGTERM", interrupt)
      // consumeLine can enqueue the trailing, unterminated event. Drain after
      // consuming it, including callback failures, before finalization wins.
      await checkpointQueue
      resolve({
        exitCode: code === 0 && (stopReason || errorType) ? 1 : code ?? (signal ? 128 + (signal === "SIGINT" ? 2 : 15) : 1),
        signal: signal ?? null,
        processStarted,
        sessionId: sessionId ?? null,
        usage: accounting(true, code === 0 && !signal && !stopReason && !errorType),
        elapsedSeconds: Math.max(0, (performance.now() - startedAt) / 1000),
        stopReason: stopReason ?? (signal || code === 130 || code === 143 ? "interrupted" : code === 0 ? "completed" : "process-failed"),
        errorType: errorType ?? null,
      })
    }

    const interrupt = () => {
      stopReason ??= "interrupted"
      child?.kill("SIGINT")
    }

    const requestStop = (reason) => {
      if (stopReason) return
      stopReason = reason
      child?.kill("SIGINT")
    }

    const queueProgress = () => {
      if (!onProgress) return
      const snapshot = {
        sessionId,
        ...accounting(),
        elapsedSeconds: Math.max(0, (performance.now() - startedAt) / 1000),
      }
      checkpointQueue = checkpointQueue.then(() => onProgress(snapshot)).catch(() => {
        errorType = "checkpoint-write-failed"
        requestStop("checkpoint-write-failed")
      })
    }

    const consumeLine = (line) => {
      if (!line.trim()) return
      let event
      try {
        event = JSON.parse(line)
        if (!event || typeof event !== "object" || Array.isArray(event))
          throw new Error("native event must be an object")
      } catch {
        streamUncertain = true
        errorType ??= "invalid-json-event"
        requestStop("event-stream-invalid")
        queueProgress()
        return
      }
      let changed = false
      if (!sessionId && typeof event.sessionID === "string" && event.sessionID.length > 0) {
        sessionId = event.sessionID
        changed = true
      }
      // v2.4.3 CLI noninteractive.ts:152-178,368-372 filters other sessions and
      // emits root input.sessionID. This is observed output, not an early root
      // creation marker: interruption before any emission can leave ID unknown.
      // Keep defensive filtering without attributing another session's usage.
      if (!sessionId || event.sessionID !== sessionId || (primarySessionId && sessionId !== primarySessionId)) return
      if (event.type === "tool_use" && event.part?.tool === "subagent") {
        usage.childUsage = "observed-subagent"
        // Pinned CLI renderer wraps SubagentTool's metadata in state.metadata.metadata.
        // Retain identities, never tool inputs, outputs, descriptions or prompts.
        const id = event.part.state?.metadata?.metadata?.sessionID
        if (typeof id === "string" && /^ses_[A-Za-z0-9_-]+$/.test(id) && id !== sessionId) childSessionIds.add(id)
        else childIdentityUnknown = true
        changed = true
      }
      if (event.type === "step_start") {
        openSteps += 1
        changed = true
      }
      if (event.type === "step_finish") {
        openSteps = Math.max(0, openSteps - 1)
        completedSteps += 1
        usage.nativeSteps = completedSteps
        const stepTokens = tokenTotal(event.part?.tokens)
        if (stepTokens === undefined) tokenUnknown = true
        else {
          tokenKnown = true
          usage.tokens = (usage.tokens ?? 0) + stepTokens
        }
        if (!Number.isFinite(event.part?.cost)) costUnknown = true
        else {
          costKnown = true
          usage.costUsd = (usage.costUsd ?? 0) + event.part.cost
        }

        const elapsedMinutes = (performance.now() - startedAt) / 60_000
        if (usage.nativeSteps >= budget.maxNativeSteps) requestStop("native-step-limit")
        if (elapsedMinutes >= budget.maxMinutes) requestStop("resource-limit")
        if (tokenKnown && !tokenUnknown && usage.tokens >= budget.maxTokens) requestStop("resource-limit")
        if (budget.maxEstimatedCostUsd != null && costKnown && usage.costUsd >= budget.maxEstimatedCostUsd) requestStop("resource-limit")
        changed = true
      }
      if (changed) queueProgress()
    }

    try {
      child = spawn(binary, args, { cwd, env, stdio: ["ignore", "pipe", "ignore"] })
    } catch (error) {
      errorType = error?.code ?? "spawn"
      finish(1, null)
      return
    }
    child.once("spawn", () => {
      processStarted = true
      if (onSpawn) checkpointQueue = checkpointQueue.then(onSpawn).catch(() => {
        errorType = "checkpoint-write-failed"
        requestStop("checkpoint-write-failed")
      })
    })
    child.stdout.setEncoding("utf8")
    child.stdout.on("data", (chunk) => {
      outputBuffer += chunk
      if (Buffer.byteLength(outputBuffer) > MAX_EVENT_LINE_BYTES && !outputBuffer.includes("\n")) {
        outputBuffer = ""
        errorType = "output-line-too-large"
        requestStop("output-limit")
        return
      }
      let newline
      while ((newline = outputBuffer.indexOf("\n")) !== -1) {
        const line = outputBuffer.slice(0, newline)
        outputBuffer = outputBuffer.slice(newline + 1)
        consumeLine(line)
      }
    })
    child.on("error", (error) => {
      errorType = error?.code ?? "spawn"
      void finish(1, null)
    })
    child.on("close", (code, signal) => void finish(code, signal))
    process.on("SIGINT", interrupt)
    process.on("SIGTERM", interrupt)

    if (budget.maxMinutes > 0) {
      timeout = setTimeout(() => requestStop("resource-limit"), budget.maxMinutes * 60_000)
      timeout.unref?.()
    }
    if (cancellationRequested) {
      interval = setInterval(async () => {
        if (pendingCancelCheck || stopReason) return
        pendingCancelCheck = true
        try {
          if (await cancellationRequested()) requestStop("interrupted")
        } catch {
          requestStop("cancel-check-failed")
        } finally {
          pendingCancelCheck = false
        }
      }, 500)
      interval.unref?.()
    }
  })

  return result
}
