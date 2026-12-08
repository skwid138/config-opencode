import assert from "node:assert/strict"
import { mkdtemp, mkdir, rm, writeFile, chmod, realpath, lstat, readFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import test from "node:test"
import { runNativeCommand } from "../lib/runner.mjs"
import { acquireWorktreeLock, requestWorktreeCancellation } from "../lib/worktree-lock.mjs"

async function ownedCancellation(root) {
  const hostHome = await realpath(root)
  const target = { hostHome, worktree: hostHome, runtimeRoot: path.join(hostHome, "private-runtime"), assignmentId: "owned-runner-fixture" }
  const lock = await acquireWorktreeLock(target)
  return { lock, request: () => requestWorktreeCancellation(target) }
}

test("runner attributes steps and estimates only to the selected primary session", async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), "autonomous-primary-events-"))
  t.after(() => rm(root, { recursive: true, force: true }))
  const script = path.join(root, "events.mjs")
  await writeFile(script, `for (const sessionID of ["ses_primary", "ses_child", "ses_primary"]) console.log(JSON.stringify({type:"step_finish",sessionID,part:{tokens:{input:2,output:1,reasoning:0,cache:{read:0,write:0}},cost:0.1}}));`)
  const result = await runNativeCommand({ binary: process.execPath, args: [script], cwd: root, env: {}, primarySessionId: "ses_primary", budget: { maxNativeSteps: 4, maxMinutes: 1, maxTokens: 100 } })
  assert.equal(result.sessionId, "ses_primary")
  assert.equal(result.usage.nativeSteps, 2)
  assert.equal(result.usage.completedNativeSteps, 2)
  assert.equal(result.usage.tokens, 6)
  assert.equal(result.usage.costUsd, 0.2)
})

test("runner retains only structured owned child identities for lifecycle reconciliation", async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), "autonomous-child-identities-"))
  t.after(() => rm(root, { recursive: true, force: true }))
  const script = path.join(root, "events.mjs")
  const event = (sessionID, childID) => ({ type: "tool_use", sessionID, part: { tool: "subagent", state: { status: "completed",
    metadata: { metadata: { sessionID: childID }, content: "SYNTHETIC_CHILD_CONTENT_NOT_RETAINED" } } } })
  await writeFile(script, `for(const event of ${JSON.stringify([event("ses_primary", "ses_child"), event("ses_other", "ses_foreign"), event("ses_primary", "ses_child"), event("ses_primary", undefined)])}) console.log(JSON.stringify(event));`)
  const snapshots = []
  const result = await runNativeCommand({ binary: process.execPath, args: [script], cwd: root, env: {}, primarySessionId: "ses_primary",
    budget: { maxNativeSteps: 4, maxMinutes: 1, maxTokens: 100 }, onProgress: (snapshot) => snapshots.push(snapshot) })
  assert.deepEqual(result.usage.childSessionIds, ["ses_child"])
  assert.equal(result.usage.childIdentityUnknown, true)
  assert.deepEqual(snapshots.at(-1).childSessionIds, ["ses_child"])
  assert.doesNotMatch(JSON.stringify({ result, snapshots }), /SYNTHETIC_CHILD_CONTENT_NOT_RETAINED|ses_foreign/)
})

test("active execution charges tool and child waiting at subsecond precision", async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), "autonomous-active-wait-"))
  t.after(() => rm(root, { recursive: true, force: true }))
  const script = path.join(root, "wait.mjs")
  await writeFile(script, 'console.log(JSON.stringify({type:"tool_use",sessionID:"ses_primary",part:{tool:"subagent"}})); setTimeout(()=>{},75);')
  const result = await runNativeCommand({ binary: process.execPath, args: [script], cwd: root, env: {}, budget: { maxNativeSteps: 4, maxMinutes: 1, maxTokens: 100 } })
  assert.ok(result.elapsedSeconds >= 0.075, "active waiting must not round down to a zero-length run")
  assert.equal(result.usage.childUsage, "observed-subagent")
})

test("runner honors an explicitly authorized estimated-cost ceiling", async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), "autonomous-estimated-cost-"))
  t.after(() => rm(root, { recursive: true, force: true }))
  const script = path.join(root, "cost.mjs")
  await writeFile(script, 'console.log(JSON.stringify({type:"step_finish",sessionID:"ses_primary",part:{cost:0.1,tokens:{input:1,output:0,reasoning:0,cache:{read:0,write:0}}}})); setTimeout(()=>{},75);')
  const result = await runNativeCommand({ binary: process.execPath, args: [script], cwd: root, env: {}, budget: { maxNativeSteps: 4, maxMinutes: 1, maxTokens: 100, maxEstimatedCostUsd: 0.1 } })
  assert.equal(result.stopReason, "resource-limit")
  assert.equal(result.usage.observedCostUsdLowerBound, 0.1)
  assert.equal(result.usage.costUsd, null, "interruption retains an estimate lower bound, not an exact total")
})

test("expected primary filtering does not conceal native session recreation", async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), "autonomous-observed-id-"))
  t.after(() => rm(root, { recursive: true, force: true }))
  const script = path.join(root, "identity.mjs")
  await writeFile(script, 'console.log(JSON.stringify({type:"step_finish",sessionID:"ses_recreated",part:{}}));')
  const result = await runNativeCommand({ binary: process.execPath, args: [script], cwd: root, env: {}, primarySessionId: "ses_original", budget: { maxNativeSteps: 4, maxMinutes: 1, maxTokens: 100 } })
  assert.equal(result.sessionId, "ses_recreated", "return observed identity so the launcher can reject it")
  assert.equal(result.usage.completedNativeSteps, 0, "replacement work cannot be attributed to the approved primary")
})

test("runner keeps JSON event output private and returns only bounded accounting metadata", async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), "autonomous-runner-"))
  t.after(() => rm(root, { recursive: true, force: true }))
  const fakeBinary = path.join(root, "opencode-stub")
  await mkdir(root, { recursive: true })
  await writeFile(
    fakeBinary,
    "#!/bin/sh\nprintf '%s\\n' '{\"type\":\"step_finish\",\"sessionID\":\"ses_synthetic\",\"part\":{\"tokens\":{\"input\":10,\"output\":5,\"reasoning\":1,\"cache\":{\"read\":2,\"write\":3}},\"cost\":0.01}}'\nprintf '%s\\n' '{\"type\":\"text\",\"sessionID\":\"ses_synthetic\",\"part\":{\"text\":\"SENSITIVE_SENTINEL_NEVER_RETURN\"}}'\n",
  )
  await chmod(fakeBinary, 0o700)

  const result = await runNativeCommand({
    binary: fakeBinary,
    args: ["--standalone", "run", "--auto", "--agent", "autonomous"],
    cwd: root,
    env: { PATH: "/usr/bin:/bin" },
    budget: { maxNativeSteps: 4, maxMinutes: 5, maxTokens: 100, maxEstimatedCostUsd: 1 },
  })

  assert.equal(result.exitCode, 0)
  assert.equal(result.sessionId, "ses_synthetic")
  assert.deepEqual(result.usage, {
    nativeSteps: 1,
    tokens: 21,
    costUsd: 0.01,
    childUsage: "unknown",
    childSessionIds: [],
    childIdentityUnknown: false,
    completedNativeSteps: 1,
    observedTokensLowerBound: 21,
    observedCostUsdLowerBound: 0.01,
    accountingStatus: "observed",
  })
  assert.doesNotMatch(JSON.stringify(result), /SENSITIVE_SENTINEL_NEVER_RETURN/)
})

test("malformed nonempty event output permanently invalidates accounting while retaining later observed lower bounds", async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), "autonomous-corrupt-events-"))
  t.after(() => rm(root, { recursive: true, force: true }))
  const script = path.join(root, "events.mjs")
  const event = (input, cost) => JSON.stringify({ type: "step_finish", sessionID: "ses_primary", part: {
    tokens: { input, output: 1, reasoning: 0, cache: { read: 0, write: 0 } }, cost,
  } })
  const canary = ["SYNTHETIC", "_CORRUPT", "_EVENT"].join("")
  await writeFile(script, `process.stdout.write(${JSON.stringify(`${event(2, 0.1)}\n{"${canary}":\n${event(3, 0.2)}\n`)});`)
  const snapshots = []
  const result = await runNativeCommand({ binary: process.execPath, args: [script], cwd: root, env: {},
    budget: { maxNativeSteps: 10, maxMinutes: 1, maxTokens: 100 }, onProgress: (snapshot) => snapshots.push(snapshot) })
  assert.equal(result.usage.accountingStatus, "incomplete")
  assert.equal(result.usage.nativeSteps, null)
  assert.equal(result.usage.tokens, null)
  assert.equal(result.usage.costUsd, null)
  assert.equal(result.usage.completedNativeSteps, 2)
  assert.equal(result.usage.observedTokensLowerBound, 7)
  assert.ok(Math.abs(result.usage.observedCostUsdLowerBound - 0.3) < 1e-12)
  assert.equal(result.errorType, "invalid-json-event")
  assert.equal(result.stopReason, "event-stream-invalid")
  assert.notEqual(result.exitCode, 0)
  assert.equal(result.sessionId, "ses_primary")
  assert.ok(result.elapsedSeconds > 0)
  assert.ok(snapshots.slice(1).every((snapshot) => snapshot.accountingStatus === "incomplete"))
  assert.equal(snapshots.at(-1).completedNativeSteps, 2)
  assert.doesNotMatch(JSON.stringify({ result, snapshots }), new RegExp(canary))
})

test("nonobject JSON event output is incomplete without fabricating a primary identity", async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), "autonomous-invalid-event-shape-"))
  t.after(() => rm(root, { recursive: true, force: true }))
  const script = path.join(root, "events.mjs")
  for (const payload of ["42", "null", "[]", '"future-event"']) {
    await writeFile(script, `process.stdout.write(${JSON.stringify(`${payload}\n`)});`)
    const snapshots = []
    const result = await runNativeCommand({ binary: process.execPath, args: [script], cwd: root, env: {},
      budget: { maxNativeSteps: 10, maxMinutes: 1, maxTokens: 100 }, onProgress: (snapshot) => snapshots.push(snapshot) })
    assert.equal(result.usage.accountingStatus, "incomplete")
    assert.equal(result.sessionId, null)
    assert.equal(result.usage.nativeSteps, null)
    assert.equal(result.usage.completedNativeSteps, 0, "zero is only the observed lower bound, not a fabricated complete total")
    assert.equal(result.usage.tokens, null)
    assert.equal(result.usage.costUsd, null)
    assert.equal(result.errorType, "invalid-json-event")
    assert.equal(result.stopReason, "event-stream-invalid")
    assert.notEqual(result.exitCode, 0)
    assert.equal(snapshots.at(-1).accountingStatus, "incomplete")
    assert.equal(snapshots.at(-1).sessionId, undefined)
  }
})

test("malformed unterminated final output drains its uncertain checkpoint before returning", async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), "autonomous-corrupt-final-event-"))
  t.after(() => rm(root, { recursive: true, force: true }))
  const script = path.join(root, "events.mjs")
  const finishedStep = { type: "step_finish", sessionID: "ses_primary", part: {
    tokens: { input: 2, output: 1, reasoning: 0, cache: { read: 0, write: 0 } }, cost: 0.1,
  } }
  await writeFile(script, `process.stdout.write(${JSON.stringify(`${JSON.stringify(finishedStep)}\n{"type":"step_finish"`)});`)
  let firstStarted, secondStarted, releaseFirst, releaseSecond
  const first = new Promise((resolve) => firstStarted = resolve)
  const second = new Promise((resolve) => secondStarted = resolve)
  const firstGate = new Promise((resolve) => releaseFirst = resolve)
  const secondGate = new Promise((resolve) => releaseSecond = resolve)
  t.after(() => { releaseFirst(); releaseSecond() })
  const snapshots = []
  let returned = false
  const pending = runNativeCommand({ binary: process.execPath, args: [script], cwd: root, env: {},
    budget: { maxNativeSteps: 10, maxMinutes: 0.05, maxTokens: 100 }, onProgress: async (snapshot) => {
      snapshots.push(snapshot)
      if (snapshots.length === 1) { firstStarted(); await firstGate }
      else { secondStarted(); await secondGate }
    } }).then((result) => { returned = true; return result })
  await first
  assert.equal(returned, false)
  releaseFirst()
  await second
  assert.equal(returned, false, "the malformed-tail checkpoint must drain too")
  assert.equal(snapshots.at(-1).accountingStatus, "incomplete")
  releaseSecond()
  const result = await pending
  assert.equal(result.usage.accountingStatus, "incomplete")
  assert.equal(result.usage.nativeSteps, null)
  assert.equal(result.usage.tokens, null)
  assert.equal(result.usage.costUsd, null)
  assert.equal(result.usage.completedNativeSteps, 1)
  assert.equal(result.usage.observedTokensLowerBound, 3)
  assert.equal(result.usage.observedCostUsdLowerBound, 0.1)
  assert.equal(result.errorType, "invalid-json-event")
  assert.equal(result.stopReason, "event-stream-invalid")
  assert.notEqual(result.exitCode, 0)
})

test("blank lines and unfamiliar object event types do not invalidate otherwise valid JSON accounting", async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), "autonomous-compatible-events-"))
  t.after(() => rm(root, { recursive: true, force: true }))
  const script = path.join(root, "events.mjs")
  const lines = [" ", "\t", JSON.stringify({ type: "future_native_event", sessionID: "ses_primary" }),
    JSON.stringify({ type: "step_finish", sessionID: "ses_primary", part: { cost: 0.1,
      tokens: { input: 2, output: 1, reasoning: 0, cache: { read: 0, write: 0 } } } }), " \t"]
  await writeFile(script, `process.stdout.write(${JSON.stringify(lines.join("\n"))});`)
  const result = await runNativeCommand({ binary: process.execPath, args: [script], cwd: root, env: {},
    budget: { maxNativeSteps: 10, maxMinutes: 1, maxTokens: 100 } })
  assert.equal(result.exitCode, 0)
  assert.equal(result.errorType, null)
  assert.equal(result.stopReason, "completed")
  assert.equal(result.usage.accountingStatus, "observed")
  assert.equal(result.usage.nativeSteps, 1)
  assert.equal(result.usage.tokens, 3)
  assert.equal(result.usage.costUsd, 0.1)
})

test("runner checks an already-owned cancellation before spawn and reports no started process", async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), "autonomous-runner-pre-cancel-"))
  t.after(() => rm(root, { recursive: true, force: true }))
  const script = path.join(root, "never-start.mjs")
  const sentinel = path.join(root, "prompt-spawned")
  await writeFile(script, `import {writeFileSync} from "node:fs";writeFileSync(${JSON.stringify(sentinel)},"A prompted process actually started");`)
  const { lock, request } = await ownedCancellation(root)
  await lock.admit()
  await request()
  let spawnCallbacks = 0
  const result = await runNativeCommand({ binary: process.execPath, args: [script], cwd: root, env: {},
    budget: { maxNativeSteps: 32, maxMinutes: 1, maxTokens: 1000 },
    cancellationRequested: lock.cancellationRequested, onSpawn: () => { spawnCallbacks += 1 } })
  await assert.rejects(lstat(sentinel), { code: "ENOENT" }, "not even a fast child may run before the first cancellation check")
  assert.equal(result.processStarted, false)
  assert.equal(result.stopReason, "cancelled-before-start")
  assert.equal(result.sessionId, null)
  assert.equal(result.usage.nativeSteps, 0)
  assert.equal(result.usage.tokens, 0)
  assert.equal(result.usage.costUsd, 0)
  assert.equal(spawnCallbacks, 0)
  lock.processNotStarted() // Positive runner fact, not a missing-session-ID inference.
  await lock.finish()
})

test("runner forwards a synthetic cancellation marker as an interrupt", async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), "autonomous-runner-cancel-"))
  t.after(() => rm(root, { recursive: true, force: true }))
  const fakeBinary = path.join(root, "opencode-stub")
  const { lock, request } = await ownedCancellation(root)
  await lock.admit()
  await writeFile(fakeBinary, "#!/bin/sh\ntrap 'exit 130' INT\nprintf '%s\\n' '{\"type\":\"step_start\",\"sessionID\":\"ses_synthetic\",\"part\":{\"type\":\"step-start\"}}'\nwhile :; do sleep 1; done\n")
  await chmod(fakeBinary, 0o700)

  const resultPromise = runNativeCommand({
    binary: fakeBinary,
    args: ["--standalone", "run", "--auto"],
    cwd: root,
    env: { PATH: "/usr/bin:/bin" },
    budget: { maxNativeSteps: 32, maxMinutes: 5, maxTokens: 1000, maxEstimatedCostUsd: 1 },
    cancellationRequested: lock.cancellationRequested,
  })
  await new Promise((resolve) => setTimeout(resolve, 100))
  await request()
  const result = await resultPromise

  assert.equal(result.sessionId, "ses_synthetic")
  assert.equal(result.stopReason, "interrupted")
  assert.equal(result.exitCode, 130)
  assert.equal(result.usage.nativeSteps, null, "an unfinished step must not regain budget")
  assert.equal(result.usage.tokens, null)
  assert.equal(result.usage.costUsd, null)
  assert.equal(result.usage.completedNativeSteps, 0)
  assert.equal(result.usage.accountingStatus, "incomplete")
})
test("runner rejects malformed owned-path cancellation without spawning or exposing marker contents", async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), "autonomous-runner-bad-cancel-"))
  t.after(() => rm(root, { recursive: true, force: true }))
  const { lock } = await ownedCancellation(root)
  const script = path.join(root, "never-start.mjs")
  const sentinel = path.join(root, "never-created")
  await writeFile(script, `import {writeFileSync} from "node:fs";writeFileSync(${JSON.stringify(sentinel)},"spawned");`)
  const raw = ["SYNTHETIC", "_PRIVATE_MARKER", "_NOT_OUTPUT"].join("")
  await writeFile(lock.cancelPath, raw, { mode: 0o600 })
  const result = await runNativeCommand({ binary: process.execPath, args: [script], cwd: root, env: {},
    budget: { maxNativeSteps: 32, maxMinutes: 1, maxTokens: 1000 }, cancellationRequested: lock.cancellationRequested })
  assert.equal(result.processStarted, false)
  assert.equal(result.errorType, "cancel-check-failed")
  assert.doesNotMatch(JSON.stringify(result), new RegExp(raw))
  await assert.rejects(lstat(sentinel), { code: "ENOENT" })
  await lock.finish()
  assert.equal(JSON.parse(await readFile(lock.path)).state, "RECOVERY")
  assert.equal(await readFile(lock.cancelPath, "utf8"), raw)
})

test("runner native-step threshold interrupts and checkpoints its completed lower bound", async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), "autonomous-step-limit-"))
  t.after(() => rm(root, { recursive: true, force: true }))
  const script = path.join(root, "fixture.mjs")
  await writeFile(script, 'process.stdout.write(JSON.stringify({type:"step_finish",sessionID:"ses_fixture",part:{tokens:{input:2,output:1,reasoning:0,cache:{read:0,write:0}},cost:0.1}})+"\\n"); setInterval(()=>{},1000);')
  const snapshots = []
  const result = await runNativeCommand({ binary: process.execPath, args: [script], cwd: root, env: {}, budget: { maxNativeSteps: 1, maxMinutes: 1, maxTokens: 100, maxEstimatedCostUsd: 1 }, onProgress: (snapshot) => snapshots.push(snapshot) })
  assert.equal(result.stopReason, "native-step-limit")
  assert.notEqual(result.exitCode, 0)
  assert.equal(result.usage.nativeSteps, null)
  assert.equal(result.usage.completedNativeSteps, 1)
  assert.equal(snapshots.at(-1).tokens, 3)
  assert.equal(snapshots.at(-1).costUsd, 0.1)
})

test("runner time, token and cost thresholds stop bounded fixture processes with honest consumption", async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), "autonomous-resource-limits-"))
  t.after(() => rm(root, { recursive: true, force: true }))
  const script = path.join(root, "fixture.mjs")
  await writeFile(script, 'process.stdout.write(JSON.stringify({type:"step_finish",sessionID:"ses_fixture",part:{tokens:{input:2,output:1,reasoning:0,cache:{read:0,write:0}},cost:0.1}})+"\\n"); setInterval(()=>{},1000);')
  for (const limits of [{ maxMinutes: 0.01 }, { maxTokens: 3 }, { maxEstimatedCostUsd: 0.1 }]) {
    const snapshots = []
    const result = await runNativeCommand({ binary: process.execPath, args: [script], cwd: root, env: {}, budget: { maxNativeSteps: 10, maxMinutes: 1, maxTokens: 100, maxEstimatedCostUsd: 1, ...limits }, onProgress: (snapshot) => snapshots.push(snapshot) })
    assert.equal(result.stopReason, "resource-limit")
    assert.notEqual(result.exitCode, 0)
    assert.equal(result.usage.tokens, null)
    assert.equal(result.usage.costUsd, null)
    assert.equal(result.usage.observedTokensLowerBound, 3)
    assert.equal(result.usage.observedCostUsdLowerBound, 0.1)
    assert.equal(snapshots.at(-1).nativeSteps, 1)
    if (limits.maxMinutes) assert.ok(result.elapsedSeconds >= 0.6)
  }
})

test("runner missing process and checkpoint failure never invent known zero usage", async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), "autonomous-runner-errors-"))
  t.after(() => rm(root, { recursive: true, force: true }))
  const budget = { maxNativeSteps: 10, maxMinutes: 0.02, maxTokens: 100, maxEstimatedCostUsd: 1 }
  const missing = await runNativeCommand({ binary: path.join(root, "missing"), args: [], cwd: root, env: {}, budget })
  assert.notEqual(missing.exitCode, 0)
  assert.equal(missing.errorType, "ENOENT")
  assert.equal(missing.usage.nativeSteps, null)
  assert.equal(missing.usage.tokens, null)
  const script = path.join(root, "checkpoint.mjs")
  await writeFile(script, 'process.stdout.write(JSON.stringify({type:"step_start",sessionID:"ses_fixture",part:{type:"step-start"}})+"\\n"); setInterval(()=>{},1000);')
  const failure = await runNativeCommand({ binary: process.execPath, args: [script], cwd: root, env: {}, budget, onProgress: () => { throw new Error("synthetic checkpoint failure") } })
  assert.equal(failure.stopReason, "checkpoint-write-failed")
  assert.notEqual(failure.exitCode, 0)
  assert.equal(failure.usage.nativeSteps, null)
  assert.equal(failure.usage.accountingStatus, "incomplete")
})

test("failed run retains finished lower bounds without claiming unproven total usage", async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), "autonomous-failed-finish-"))
  t.after(() => rm(root, { recursive: true, force: true }))
  const script = path.join(root, "failed.mjs")
  await writeFile(script, 'process.stdout.write(JSON.stringify({type:"step_finish",sessionID:"ses_fixture",part:{tokens:{input:2,output:1,reasoning:0,cache:{read:0,write:0}},cost:0.1}})+"\\n"); process.exitCode=1;')
  const result = await runNativeCommand({ binary: process.execPath, args: [script], cwd: root, env: {}, budget: { maxNativeSteps: 10, maxMinutes: 1, maxTokens: 100, maxEstimatedCostUsd: 1 } })
  assert.equal(result.stopReason, "process-failed")
  assert.equal(result.usage.nativeSteps, null)
  assert.equal(result.usage.tokens, null)
  assert.equal(result.usage.costUsd, null)
  assert.equal(result.usage.completedNativeSteps, 1)
  assert.equal(result.usage.observedTokensLowerBound, 3)
  assert.equal(result.usage.observedCostUsdLowerBound, 0.1)
})

test("interrupt after a finished step but before the next start marker leaves totals unknown", async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), "autonomous-late-step-marker-"))
  t.after(() => rm(root, { recursive: true, force: true }))
  const script = path.join(root, "inflight.mjs")
  const { lock, request } = await ownedCancellation(root)
  await lock.admit()
  await writeFile(script, 'process.stdout.write(JSON.stringify({type:"step_finish",sessionID:"ses_fixture",part:{tokens:{input:2,output:1,reasoning:0,cache:{read:0,write:0}},cost:0.1}})+"\\n"); setInterval(()=>{},1000);')
  let observedFinish
  const finished = new Promise((resolve) => observedFinish = resolve)
  const pending = runNativeCommand({ binary: process.execPath, args: [script], cwd: root, env: {}, budget: { maxNativeSteps: 10, maxMinutes: 0.05, maxTokens: 100, maxEstimatedCostUsd: 1 }, cancellationRequested: lock.cancellationRequested, onProgress: () => observedFinish() })
  await finished
  await request()
  const result = await pending
  assert.equal(result.stopReason, "interrupted")
  assert.equal(result.usage.nativeSteps, null)
  assert.equal(result.usage.tokens, null)
  assert.equal(result.usage.costUsd, null)
  assert.equal(result.usage.completedNativeSteps, 1)
  assert.equal(result.usage.observedTokensLowerBound, 3)
  assert.equal(result.usage.observedCostUsdLowerBound, 0.1)
})

test("unterminated final event drains asynchronous checkpoint failure before returning", async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), "autonomous-final-line-drain-"))
  t.after(() => rm(root, { recursive: true, force: true }))
  const script = path.join(root, "final.mjs")
  await writeFile(script, 'process.stdout.write(JSON.stringify({type:"step_finish",sessionID:"ses_fixture",part:{tokens:{input:2,output:1,reasoning:0,cache:{read:0,write:0}},cost:0.1}}));')
  let startCallback, releaseCallback
  const started = new Promise((resolve) => startCallback = resolve)
  const gate = new Promise((resolve) => releaseCallback = resolve)
  t.after(() => releaseCallback())
  let returned = false
  const pending = runNativeCommand({ binary: process.execPath, args: [script], cwd: root, env: {}, budget: { maxNativeSteps: 10, maxMinutes: 0.05, maxTokens: 100, maxEstimatedCostUsd: 1 }, onProgress: async () => { startCallback(); await gate; throw new Error("owned trailing checkpoint failure") } }).then((result) => { returned = true; return result })
  await started
  await new Promise(setImmediate)
  assert.equal(returned, false, "result must not outrun a final trailing-line checkpoint")
  releaseCallback()
  const result = await pending
  assert.equal(result.errorType, "checkpoint-write-failed")
  assert.equal(result.stopReason, "checkpoint-write-failed")
  assert.notEqual(result.exitCode, 0)
  assert.equal(result.usage.nativeSteps, null)
})
