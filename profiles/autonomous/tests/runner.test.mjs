import assert from "node:assert/strict"
import { mkdtemp, mkdir, rm, writeFile, chmod } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import test from "node:test"
import { runNativeCommand } from "../lib/runner.mjs"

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
    budget: { maxNativeSteps: 4, maxMinutes: 5, maxTokens: 100, maxCostUsd: 1 },
  })

  assert.equal(result.exitCode, 0)
  assert.equal(result.sessionId, "ses_synthetic")
  assert.deepEqual(result.usage, {
    nativeSteps: 1,
    tokens: 21,
    costUsd: 0.01,
    childUsage: "unknown",
    completedNativeSteps: 1,
    observedTokensLowerBound: 21,
    observedCostUsdLowerBound: 0.01,
    accountingStatus: "observed",
  })
  assert.doesNotMatch(JSON.stringify(result), /SENSITIVE_SENTINEL_NEVER_RETURN/)
})

test("runner forwards a synthetic cancellation marker as an interrupt", async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), "autonomous-runner-cancel-"))
  t.after(() => rm(root, { recursive: true, force: true }))
  const fakeBinary = path.join(root, "opencode-stub")
  const cancelFile = path.join(root, "cancel.json")
  await writeFile(fakeBinary, "#!/bin/sh\ntrap 'exit 130' INT\nprintf '%s\\n' '{\"type\":\"step_start\",\"sessionID\":\"ses_synthetic\",\"part\":{\"type\":\"step-start\"}}'\nwhile :; do sleep 1; done\n")
  await chmod(fakeBinary, 0o700)

  const resultPromise = runNativeCommand({
    binary: fakeBinary,
    args: ["--standalone", "run", "--auto"],
    cwd: root,
    env: { PATH: "/usr/bin:/bin" },
    budget: { maxNativeSteps: 32, maxMinutes: 5, maxTokens: 1000, maxCostUsd: 1 },
    cancelFile,
  })
  await new Promise((resolve) => setTimeout(resolve, 100))
  await writeFile(cancelFile, "synthetic cancellation request\n", { mode: 0o600 })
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

test("runner native-step threshold interrupts and checkpoints its completed lower bound", async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), "autonomous-step-limit-"))
  t.after(() => rm(root, { recursive: true, force: true }))
  const script = path.join(root, "fixture.mjs")
  await writeFile(script, 'process.stdout.write(JSON.stringify({type:"step_finish",sessionID:"ses_fixture",part:{tokens:{input:2,output:1,reasoning:0,cache:{read:0,write:0}},cost:0.1}})+"\\n"); setInterval(()=>{},1000);')
  const snapshots = []
  const result = await runNativeCommand({ binary: process.execPath, args: [script], cwd: root, env: {}, budget: { maxNativeSteps: 1, maxMinutes: 1, maxTokens: 100, maxCostUsd: 1 }, onProgress: (snapshot) => snapshots.push(snapshot) })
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
  for (const limits of [{ maxMinutes: 0.01 }, { maxTokens: 3 }, { maxCostUsd: 0.1 }]) {
    const snapshots = []
    const result = await runNativeCommand({ binary: process.execPath, args: [script], cwd: root, env: {}, budget: { maxNativeSteps: 10, maxMinutes: 1, maxTokens: 100, maxCostUsd: 1, ...limits }, onProgress: (snapshot) => snapshots.push(snapshot) })
    assert.equal(result.stopReason, "resource-limit")
    assert.notEqual(result.exitCode, 0)
    assert.equal(result.usage.tokens, null)
    assert.equal(result.usage.costUsd, null)
    assert.equal(result.usage.observedTokensLowerBound, 3)
    assert.equal(result.usage.observedCostUsdLowerBound, 0.1)
    assert.equal(snapshots.at(-1).nativeSteps, 1)
    if (limits.maxMinutes) assert.ok(result.elapsedSeconds >= 1)
  }
})

test("runner missing process and checkpoint failure never invent known zero usage", async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), "autonomous-runner-errors-"))
  t.after(() => rm(root, { recursive: true, force: true }))
  const budget = { maxNativeSteps: 10, maxMinutes: 0.02, maxTokens: 100, maxCostUsd: 1 }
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
  const result = await runNativeCommand({ binary: process.execPath, args: [script], cwd: root, env: {}, budget: { maxNativeSteps: 10, maxMinutes: 1, maxTokens: 100, maxCostUsd: 1 } })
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
  const cancelFile = path.join(root, "cancel")
  await writeFile(script, 'process.stdout.write(JSON.stringify({type:"step_finish",sessionID:"ses_fixture",part:{tokens:{input:2,output:1,reasoning:0,cache:{read:0,write:0}},cost:0.1}})+"\\n"); setInterval(()=>{},1000);')
  let observedFinish
  const finished = new Promise((resolve) => observedFinish = resolve)
  const pending = runNativeCommand({ binary: process.execPath, args: [script], cwd: root, env: {}, budget: { maxNativeSteps: 10, maxMinutes: 0.05, maxTokens: 100, maxCostUsd: 1 }, cancelFile, onProgress: () => observedFinish() })
  await finished
  await writeFile(cancelFile, "owned fixture cancellation")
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
  const pending = runNativeCommand({ binary: process.execPath, args: [script], cwd: root, env: {}, budget: { maxNativeSteps: 10, maxMinutes: 0.05, maxTokens: 100, maxCostUsd: 1 }, onProgress: async () => { startCallback(); await gate; throw new Error("owned trailing checkpoint failure") } }).then((result) => { returned = true; return result })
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
