import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { execFileSync, spawn, spawnSync } from "node:child_process"
import { chmod, cp, lstat, mkdir, mkdtemp, readFile, realpath, rename, rm, symlink, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import test from "node:test"

const profileRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")

async function waitForFile(filepath, timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    try {
      await lstat(filepath)
      return
    } catch (error) {
      if (error.code !== "ENOENT") throw error
    }
    await new Promise((resolve) => setTimeout(resolve, 25))
  }
  throw new Error(`timed out waiting for synthetic fixture file: ${path.basename(filepath)}`)
}

async function runFixture(t, { inFlight = false, lateMarker = false, aggregateSteps = 32, firstStepCount = 1, grantRecord = false, gitAuthentication = false, pushTargetChange = null, resumeTargetChange = false, authorityBinding = false, authorityTampering = false, authorityRejections = false, legacyLocalResume = false, privateSnapshotRace = false, pushInspectionRace = false, race = false, workflow = false, binaryVersion = "v2.4.3", pathsAndBudgets = false, childMode = null, blockedOutcome = false } = {}) {
  const tempRoot = await mkdtemp(path.join(os.tmpdir(), "autonomous-fake-run-"))
  t.after(() => rm(tempRoot, { recursive: true, force: true }))

  const home = await realpath(tempRoot)
  const configRoot = path.join(home, ".config", "opencode")
  const profile = path.join(configRoot, "profiles", "autonomous")
  const referenceRoot = path.join(home, "code", "cardputer-lab")
  const coordination = path.join(referenceRoot, ".project-plans", "autonomous-engineering")
  const worktree = path.join(home, "code", "cardputer-lab-reliability")
  const assignment = path.join(home, "assignment.json")
  const invocationPath = path.join(home, "fake-run-invocation.json")
  const mismatchPath = path.join(home, "session-fingerprint-mismatch")
  const missingSessionPath = path.join(home, "inert-session-missing")
  const snapshotRacePath = path.join(home, "inert-private-snapshot-race")
  const inspectionRacePath = path.join(home, "inert-push-inspection-race")
  const completionGate = path.join(home, "normal-input-finish")
  const fakeBinary = path.join(configRoot, "bin", "opencode")

  await cp(profileRoot, profile, { recursive: true })
  await mkdir(path.join(referenceRoot, "CLAUDE.md", ".."), { recursive: true })
  await mkdir(path.join(coordination, "shared"), { recursive: true })
  await mkdir(path.join(coordination, "reports", "reliability"), { recursive: true })
  await mkdir(worktree, { recursive: true })
  await mkdir(path.dirname(fakeBinary), { recursive: true })
  await writeFile(path.join(referenceRoot, "CLAUDE.md"), "Synthetic reviewed agreement.\n")

  const configPath = path.join(profile, "config", "opencode.jsonc")
  const config = JSON.parse(await readFile(configPath, "utf8"))
  config.instructions = [path.join(referenceRoot, "CLAUDE.md")]
  await writeFile(configPath, `${JSON.stringify(config, null, 2)}\n`)

  const gitEnv = {
    PATH: `${path.dirname(process.execPath)}:/usr/bin:/bin`,
    HOME: home,
    USER: "synthetic",
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_SYSTEM: "/dev/null",
  }
  execFileSync("git", ["init", "--quiet", "-b", "main"], { cwd: worktree, env: gitEnv })
  await writeFile(path.join(worktree, "fixture.txt"), "synthetic only\n")
  execFileSync("git", ["add", "fixture.txt"], { cwd: worktree, env: gitEnv })
  execFileSync(
    "git",
    ["-c", "user.name=Synthetic", "-c", "user.email=synthetic@example.invalid", "commit", "--quiet", "-m", "test: fake runner fixture"],
    { cwd: worktree, env: gitEnv },
  )
  const baseSha = execFileSync("git", ["rev-parse", "HEAD"], { cwd: worktree, encoding: "utf8" }).trim()
  execFileSync("git", ["switch", "--quiet", "-c", "test/23-synthetic-run"], { cwd: worktree, env: gitEnv })
  if (gitAuthentication) {
    // Local metadata only in this owned repository. No remote contact or push.
    execFileSync("git", ["remote", "add", "origin", "https://github.com/example/cardputer-lab.git"], { cwd: worktree, env: gitEnv })
    execFileSync("git", ["config", "--add", "remote.origin.pushurl", "https://github.com/example/cardputer-lab.git"], { cwd: worktree, env: gitEnv })
    execFileSync("git", ["config", "--add", "remote.origin.pushurl", "git@github.com:example/cardputer-lab.git"], { cwd: worktree, env: gitEnv })
    const invalidConfig = {
      "second-url": ["--add", "remote.origin.pushurl", "https://synthetic-user:SYNTHETIC_URL_SENTINEL@github.com/other/fixture.git"],
      mirror: ["remote.origin.mirror", "true"],
      "follow-tags": ["push.followTags", "true"],
      refspec: ["--add", "remote.origin.push", "refs/heads/*:refs/heads/*"],
    }[pushTargetChange]
    if (invalidConfig) execFileSync("git", ["config", ...invalidConfig], { cwd: worktree, env: gitEnv })
  }

  await writeFile(
    assignment,
    JSON.stringify({
      version: 1,
      id: "synthetic-run-23",
      status: "approved",
      lane: "reliability",
      project: "cardputer-lab",
      worktree,
      base: { ref: "main", sha: baseSha },
      branch: "test/23-synthetic-run",
      issue: {
        repository: "example/cardputer-lab",
        number: 23,
        url: "https://github.com/example/cardputer-lab/issues/23",
        ownerApproved: true,
      },
      objective: workflow ? "Perform a synthetic edit-test-docs-authorized-commit work cycle" : "Verify the fake runner path only",
      scope: workflow ? ["fixture.txt", "assignment.test.mjs", "README.md"] : ["fixture.txt"],
      exclusions: ["real provider inference", "physical hardware", "publication"],
      acceptanceCriteria: ["launcher passes the authorized isolated run flags"],
      reviews: ["Use independent distinct review lenses for higher-risk changes under the Cardputer agreement."],
      models: {
        primary: "github-copilot/gpt-6.2-sol#high",
        approvedRoster: ["gpt-6.2-sol", "gpt-6.1-sol", "gpt-6.1-terra", "gpt-6-luna"],
      },
      resources: { maxNativeSteps: aggregateSteps, maxSubagents: childMode ? 1 : 0, maxMinutes: 5, maxTokens: firstStepCount > 1 ? 100000 : 1000, maxCostUsd: firstStepCount > 1 ? 100 : 1 },
      pushAuthority: grantRecord === "off" ? { enabled: false } : grantRecord === "null" ? null : grantRecord ? { enabled: true, repository: "example/cardputer-lab", remote: "origin", branch: "test/23-synthetic-run", expectedEffects: ["owned fixture only"], expectedCI: [] } : undefined,
      ownerGitAuthentication: gitAuthentication ? { status: "owner-confirmed", repository: "example/cardputer-lab", remote: gitAuthentication === "mismatched" ? "unapproved" : "origin" } : undefined,
    }) + "\n",
  )

  const fakeSource = `#!/usr/bin/env node
import { existsSync, readFileSync, writeFileSync } from "node:fs"
import path from "node:path"
import { execFileSync } from "node:child_process"
const args = process.argv.slice(2)
const emit = (value) => process.stdout.write(JSON.stringify(value) + "\\n")
const configPath = path.join(process.env.XDG_CONFIG_HOME, "opencode", "opencode.jsonc")
const resolveEnv = (value) => {
  if (Array.isArray(value)) return value.map(resolveEnv)
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, resolveEnv(item)]))
  return typeof value === "string" ? value.replace(/\\{env:([^}]+)\\}/g, (_, key) => process.env[key] ?? "") : value
}
if (args.length === 1 && args[0] === "--version") {
  process.stdout.write("opencode ${binaryVersion}\\n")
} else if (args.includes("debug") && args.includes("config")) {
  emit([{ type: "document", path: configPath, info: resolveEnv(JSON.parse(readFileSync(configPath, "utf8"))) }])
} else if (args.includes("debug") && args.includes("agents")) {
  const config = resolveEnv(JSON.parse(readFileSync(configPath, "utf8")))
  emit([{ id: "autonomous", name: "autonomous", mode: "primary", steps: 512, model: { providerID: "github-copilot", id: "gpt-6.2-sol", variant: "high" }, permissions: config.agents.autonomous.permissions }])
} else if (args.includes("auth") && args.includes("list")) {
  emit([{ id: "github-copilot", name: "GitHub Copilot", connections: [{ type: "credential", id: "cred_synthetic_owner_confirmed", label: "synthetic", method: "oauth" }] }])
} else if (args.includes("api") && args.includes("get")) {
  const route = args.find((item) => item.startsWith("/api/session")) ?? ""
   if (route.includes("parentID=")) {
     const childMode = ${JSON.stringify(childMode)}
     if (childMode === "lookup-failed") process.exitCode = 1
     else emit({ data: childMode ? [{ id: "ses_child", parentID: "ses_synthetic_run", projectID: "prj_synthetic", location: { directory: process.env.AUTONOMOUS_WORKTREE }, cost: childMode === "unknown" ? undefined : 0.02, tokens: childMode === "unknown" ? undefined : { input: 4, output: 2, reasoning: 0, cache: { read: 0, write: 0 } }, outcome: childMode === "failed" ? "failed" : "succeeded" }] : [], cursor: {} })
   }
   else {
     if (existsSync(${JSON.stringify(missingSessionPath)})) { emit({ data: null }); process.exit(0) }
    let prior = { runCount: 0 }
     try { prior = JSON.parse(readFileSync(${JSON.stringify(invocationPath)}, "utf8")) } catch {}
     if (existsSync(${JSON.stringify(snapshotRacePath)})) {
       const snapshot = path.join(process.env.XDG_STATE_HOME, "opencode", "assignments", "synthetic-run-23.assignment.json")
       const changed = JSON.parse(readFileSync(snapshot, "utf8"))
       changed.pushAuthority.expectedEffects = ["inert unapproved effect after native lookup"]
       writeFileSync(snapshot, JSON.stringify(changed))
     }
    const multiplier = Math.max(1, prior.runCount)
    emit({ data: { id: "ses_synthetic_run", projectID: "prj_synthetic", location: { directory: process.env.AUTONOMOUS_WORKTREE }, parentID: null, cost: 0.01 * multiplier, tokens: { input: 10 * multiplier, output: 5 * multiplier, reasoning: 1 * multiplier, cache: { read: 2 * multiplier, write: 3 * multiplier } }, time: { created: 1798000000000 + (existsSync(${JSON.stringify(mismatchPath)}) ? 1 : 0) }, outcome: "succeeded" } })
  }
} else if (args.includes("run")) {
  let prior = { runCount: 0 }
  try { prior = JSON.parse(readFileSync(${JSON.stringify(invocationPath)}, "utf8")) } catch {}
  const runCount = prior.runCount + 1
   writeFileSync(${JSON.stringify(invocationPath)}, JSON.stringify({ args, runCount, cwd: process.cwd(), inheritedCredential: process.env.GITHUB_TOKEN ?? null, inheritedShellStartup: process.env.BASH_ENV ?? null, authorizedPushCommand: process.env.AUTONOMOUS_PUSH_COMMAND ?? null }))
   if (${race} && runCount === 3) writeFileSync(${JSON.stringify(mismatchPath)}, "inert same-ID recreation AFTER successful lookup")
   if (${blockedOutcome} && runCount === 2) writeFileSync(path.join(process.env.AUTONOMOUS_REPORT_DIR, "outcome.json"), JSON.stringify({ version: 1, assignmentId: "synthetic-run-23", status: "no-independent-work", ownerApprovalRequests: [{ action: "Inert hardware validation, not attempted", risk: "hardware", intervention: "owner performs validation", dependencies: [], unmetAcceptanceCriteria: ["hardware evidence"] }] }))
   if (${workflow} && runCount === 2) {
     writeFileSync("fixture.txt", "assignment edit verified\\n")
     writeFileSync("assignment.test.mjs", 'import test from "node:test"; import assert from "node:assert/strict"; import {readFileSync} from "node:fs"; test("assignment edit",()=>assert.equal(readFileSync("fixture.txt","utf8").trim(),"assignment edit verified"));')
     execFileSync(process.execPath, ["--test", "assignment.test.mjs"], { stdio: "ignore" })
     writeFileSync("README.md", "Synthetic assignment: edit tested; local fixture commit authorized.\\n")
     const gitEnv = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_SYSTEM: "/dev/null" }
     execFileSync("git", ["add", "fixture.txt", "assignment.test.mjs", "README.md"], { env: gitEnv })
     execFileSync("git", ["-c", "user.name=Synthetic", "-c", "user.email=synthetic@example.invalid", "commit", "--quiet", "-m", "test: complete authorized synthetic assignment"], { env: gitEnv })
     writeFileSync(path.join(process.env.AUTONOMOUS_REPORT_DIR, "outcome.json"), JSON.stringify({ version: 1, assignmentId: "synthetic-run-23", status: "completed", acceptanceCriteriaEvidence: ["Real Node test passed; docs written; assignment change locally committed in own temp repository."], ownerApprovalRequests: [{ action: "Inert publication proposal, not attempted", risk: "external publication", intervention: "owner-only approval and execution", dependencies: [], unmetAcceptanceCriteria: [], independentWorkCompleted: true }] }))
   }
   for (let step = 0; step < (runCount === 1 ? ${firstStepCount} : 1); step++) emit({ type: "step_finish", sessionID: "ses_synthetic_run", part: { tokens: { input: 10, output: 5, reasoning: 1, cache: { read: 2, write: 3 } }, cost: 0.01 } })
   if (${inFlight} && runCount === 1) emit({ type: "step_start", sessionID: "ses_synthetic_run", part: { type: "step-start" } })
  emit({ type: "text", sessionID: "ses_synthetic_run", part: { text: "SENSITIVE_SENTINEL_NEVER_RETURN" } })
   if (runCount === 1) {
     if (${inFlight || lateMarker}) setInterval(() => {}, 1000)
     else { const timer = setInterval(() => { if (existsSync(${JSON.stringify(completionGate)})) { clearInterval(timer) } }, 25) }
   }
} else {
  process.exitCode = 64
}
`
  await writeFile(fakeBinary, fakeSource)
  await chmod(fakeBinary, 0o700)

  const env = {
    PATH: `${path.dirname(process.execPath)}:/usr/bin:/bin`,
    HOME: home,
    USER: "synthetic",
    GITHUB_TOKEN: "SYNTHETIC_NOT_A_CREDENTIAL",
    BASH_ENV: "/synthetic/ambient-startup",
    AUTONOMOUS_PUSH_COMMAND: "git push --no-follow-tags hostile HEAD:refs/heads/main",
  }
  if (pushInspectionRace) {
    const bin = path.join(home, "owned-inspection-bin")
    await mkdir(bin)
    // The launcher derives SAFE_PATH from its resolved Node executable. An
    // owned regular wrapper keeps this Git adapter in that private PATH.
    await writeFile(path.join(bin, "node"), `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} "$@"\n`)
    await writeFile(path.join(bin, "git"), `#!/usr/bin/env node
import { existsSync, readFileSync, writeFileSync } from "node:fs"
import { spawnSync } from "node:child_process"
import path from "node:path"
const args = process.argv.slice(2)
if (existsSync(${JSON.stringify(inspectionRacePath)}) && args.join(" ") === "config --type=bool --get push.followTags") {
  // This is inspectLocalPushTarget's LAST metadata read, not session lookup.
  const snapshot = path.join(process.env.XDG_STATE_HOME, "opencode", "assignments", "synthetic-run-23.assignment.json")
  const changed = JSON.parse(readFileSync(snapshot, "utf8"))
  changed.pushAuthority.expectedEffects = ["inert unapproved effect during final push-target inspection"]
  writeFileSync(snapshot, JSON.stringify(changed))
}
const result = spawnSync("/usr/bin/git", args, { stdio: "inherit" })
process.exit(result.status ?? 1)
`)
    await chmod(path.join(bin, "node"), 0o700)
    await chmod(path.join(bin, "git"), 0o700)
    env.PATH = `${bin}:${env.PATH}`
  }
  const prepared = spawnSync(
    "/bin/zsh",
    ["-f", path.join(profile, "launch.zsh"), "prepare", "--lane", "reliability", "--worktree", worktree, "--assignment", assignment],
    { cwd: configRoot, encoding: "utf8", env },
  )
  assert.equal(prepared.status, 0, prepared.stderr)

  const validation = path.join(home, ".local", "share", "opencode-autonomous", "reliability", "state", "opencode", "owner-auth-validation.json")
  await writeFile(
    validation,
    JSON.stringify({
      version: 1,
      profile: "autonomous",
      lane: "reliability",
      status: "owner-validated",
      ownerConfirmedIdentity: true,
      ownerConfirmedAllRows: true,
      expectedCredentialId: "cred_synthetic_owner_confirmed",
      validatedAt: "2026-12-06T00:00:00.000Z",
    }) + "\n",
    { mode: 0o600 },
  )

  const approvedAssignmentBytes = await readFile(assignment)
  const incompleteAssignment = JSON.parse(approvedAssignmentBytes)
  incompleteAssignment.acceptanceCriteria = []
  await writeFile(assignment, `${JSON.stringify(incompleteAssignment)}\n`)
  const missingAcceptanceCriteria = spawnSync(
    "/bin/zsh",
    ["-f", path.join(profile, "launch.zsh"), "new", "--lane", "reliability", "--worktree", worktree, "--assignment", assignment],
    { cwd: configRoot, encoding: "utf8", env },
  )
  assert.notEqual(missingAcceptanceCriteria.status, 0)
  assert.match(missingAcceptanceCriteria.stderr, /assignment acceptanceCriteria must be a non-empty array of strings/)
  await assert.rejects(lstat(invocationPath), { code: "ENOENT" })
  await writeFile(assignment, approvedAssignmentBytes)

  if (authorityRejections) {
    const ownerAssignment = JSON.parse(approvedAssignmentBytes)
    for (const changes of [{ branch: "main" }, { repository: "other/fixture" }, { remote: "--all" }, { enabled: "yes" }, { extraGrant: true }]) {
      await writeFile(assignment, JSON.stringify({ ...ownerAssignment, pushAuthority: { ...ownerAssignment.pushAuthority, ...changes } }))
      const refused = spawnSync("/bin/zsh", ["-f", path.join(profile, "launch.zsh"), "new", "--lane", "reliability", "--worktree", worktree, "--assignment", assignment], { cwd: configRoot, encoding: "utf8", env, timeout: 3000 })
      assert.notEqual(refused.status, 0)
      assert.match(refused.stderr, /push authority is invalid/)
      await assert.rejects(lstat(invocationPath), { code: "ENOENT" })
    }
    await writeFile(assignment, approvedAssignmentBytes)
  }

  if (aggregateSteps <= 512) {
  const fractionalTokenBudget = JSON.parse(approvedAssignmentBytes)
  fractionalTokenBudget.resources.maxTokens = 1.5
  await writeFile(assignment, `${JSON.stringify(fractionalTokenBudget)}\n`)
  const invalidBudget = spawnSync(
    "/bin/zsh",
    ["-f", path.join(profile, "launch.zsh"), "new", "--lane", "reliability", "--worktree", worktree, "--assignment", assignment],
    { cwd: configRoot, encoding: "utf8", env },
  )
  assert.notEqual(invalidBudget.status, 0)
  assert.match(invalidBudget.stderr + invalidBudget.stdout, /maxTokens must be a positive integer/, JSON.stringify(invalidBudget))
  await assert.rejects(lstat(invocationPath), { code: "ENOENT" })
  await writeFile(assignment, approvedAssignmentBytes)
  }

  if (binaryVersion !== "v2.4.3") {
    const refused = spawnSync("/bin/zsh", ["-f", path.join(profile, "launch.zsh"), "new", "--lane", "reliability", "--worktree", worktree, "--assignment", assignment], { cwd: configRoot, encoding: "utf8", env, timeout: 3000 })
    assert.notEqual(refused.status, 0)
    assert.match(refused.stderr, /not v2.4.3/)
    await assert.rejects(lstat(invocationPath), { code: "ENOENT" })
    return
  }

  if (aggregateSteps > 512) await writeFile(completionGate, "owned normal input completion")
  const firstProcess = spawn(
    "/bin/zsh",
    ["-f", path.join(profile, "launch.zsh"), "new", "--lane", "reliability", "--worktree", worktree, "--assignment", assignment],
    { cwd: configRoot, env, stdio: ["ignore", "pipe", "pipe"] },
  )
  t.after(() => {
    if (firstProcess.exitCode === null) firstProcess.kill("SIGKILL")
  })
  firstProcess.stdout.setEncoding("utf8")
  firstProcess.stderr.setEncoding("utf8")
  let firstStdout = ""
  let firstStderr = ""
  firstProcess.stdout.on("data", (chunk) => (firstStdout += chunk))
  firstProcess.stderr.on("data", (chunk) => (firstStderr += chunk))
  const firstClosed = new Promise((resolve, reject) => {
    firstProcess.once("error", reject)
    firstProcess.once("close", (code, signal) => resolve({ code, signal }))
  })
  if (aggregateSteps > 512) {
    const firstExit = await firstClosed
    assert.equal(firstExit.code, 0, firstStderr)
  }
  await waitForFile(invocationPath)

  if (aggregateSteps <= 512) {
  const duplicate = spawnSync(
    "/bin/zsh",
    ["-f", path.join(profile, "launch.zsh"), "new", "--lane", "reliability", "--worktree", worktree, "--assignment", assignment],
    { cwd: configRoot, encoding: "utf8", env },
  )
  assert.notEqual(duplicate.status, 0)
  assert.match(duplicate.stderr, /assignment lock already exists/)
  assert.equal(JSON.parse(await readFile(invocationPath, "utf8")).runCount, 1)
  }

  if (inFlight || lateMarker) {
  const cancelled = spawnSync(
    "/bin/zsh",
    ["-f", path.join(profile, "launch.zsh"), "cancel", "--lane", "reliability", "--worktree", worktree, "--assignment", assignment],
    { cwd: configRoot, encoding: "utf8", env },
  )
  assert.equal(cancelled.status, 0, cancelled.stderr)
  assert.equal(JSON.parse(cancelled.stdout).status, "cancellation-requested")
  } else await writeFile(completionGate, "owned normal input completion")
  let exitTimeout
  const firstExit = await Promise.race([
    firstClosed,
    new Promise((_, reject) => {
      exitTimeout = setTimeout(() => reject(new Error("synthetic launcher did not stop after cancellation")), 5000)
    }),
  ]).finally(() => clearTimeout(exitTimeout))
  if (inFlight || lateMarker) assert.notEqual(firstExit.code, 0, `${firstStdout}\n${firstStderr}`)
  else assert.equal(firstExit.code, childMode ? 1 : 0, firstStderr)
  const firstResult = JSON.parse(firstStdout)
  assert.equal(firstResult.status, inFlight || lateMarker ? "interrupted" : childMode ? "blocked" : "checkpointed")
  if (!inFlight && !lateMarker && !childMode) {
    assert.equal(firstResult.usage.nativeSteps, firstStepCount)
    assert.equal(firstResult.usage.tokens, 21 * firstStepCount)
    assert.ok(Math.abs(firstResult.usage.costUsd - 0.01 * firstStepCount) < 1e-9)
    if (firstStepCount === 512) assert.equal(firstResult.stopReason, "native-input-step-cap-reached")
  }
  assert.doesNotMatch(firstStdout, /SENSITIVE_SENTINEL_NEVER_RETURN/)
  const firstInvocation = JSON.parse(await readFile(invocationPath, "utf8"))
  assert.equal(firstInvocation.runCount, 1)
  assert.ok(firstInvocation.args.includes("--standalone"))
  assert.ok(firstInvocation.args.includes("--auto"))
  assert.ok(firstInvocation.args.includes("--agent"))
  assert.ok(firstInvocation.args.includes("autonomous"))
  assert.ok(firstInvocation.args.includes("--model"))
  assert.ok(firstInvocation.args.includes("github-copilot/gpt-6.2-sol#high"))
  assert.match(firstInvocation.args.at(-1), /Approved model roster/)
  assert.match(firstInvocation.args.at(-1), /gpt-6.1-terra/)
  assert.match(firstInvocation.args.at(-1), /Review requirements/)
  assert.equal(firstInvocation.inheritedCredential, null)
  assert.equal(firstInvocation.inheritedShellStartup, null)
   const enabledGrant = grantRecord === true
   const scopeValidated = enabledGrant && gitAuthentication === true && !pushTargetChange
   const expectedPushCommand = scopeValidated ? "git push --no-follow-tags origin HEAD:refs/heads/test/23-synthetic-run" : null
   assert.equal(firstInvocation.authorizedPushCommand, expectedPushCommand, "only validated assignment authority, never ambient permission")
  assert.equal(firstInvocation.cwd, worktree)

  const stateRecordPath = path.join(home, ".local", "share", "opencode-autonomous", "reliability", "state", "opencode", "assignments", "synthetic-run-23.json")
  if (childMode) {
    const record = JSON.parse(await readFile(stateRecordPath, "utf8"))
    assert.equal(record.usage.childNativeSteps, null)
    assert.equal(record.usage.nativeSteps, null, "aggregate steps include unobservable child steps")
    assert.equal(record.usage.parentNativeSteps, 1)
    assert.equal(record.usage.accountingStatus, "unknown")
    if (["succeeded", "failed"].includes(childMode)) {
      assert.equal(record.usage.tokens, 27)
      assert.equal(record.usage.costUsd, 0.03)
      assert.deepEqual(record.usage.childSessionIds, ["ses_child"])
      assert.deepEqual(record.usage.childOutcomes, [{ id: "ses_child", outcome: childMode === "failed" ? "failed" : "succeeded" }])
    } else {
      assert.equal(record.usage.tokens, null)
      assert.equal(record.usage.costUsd, null)
    }
    const refused = spawnSync("/bin/zsh", ["-f", path.join(profile, "launch.zsh"), "resume", "--lane", "reliability", "--worktree", worktree, "--assignment", assignment, "--session-id", "ses_synthetic_run"], { cwd: configRoot, encoding: "utf8", env, timeout: 3000 })
    assert.notEqual(refused.status, 0)
    assert.match(refused.stderr, /child usage is unknown|usage is unknown|check failed|accounting is invalid/)
    assert.equal(JSON.parse(await readFile(invocationPath, "utf8")).runCount, 1)
    return
  }
  if (inFlight || lateMarker) {
    const interruptedRecord = JSON.parse(await readFile(stateRecordPath, "utf8"))
    assert.equal(interruptedRecord.usage.nativeSteps, null)
    assert.equal(interruptedRecord.usage.tokens, null)
    assert.equal(interruptedRecord.usage.costUsd, null)
    assert.equal(interruptedRecord.usage.completedNativeSteps, 1)
    assert.equal(interruptedRecord.usage.observedTokensLowerBound, 21)
    const refused = spawnSync("/bin/zsh", ["-f", path.join(profile, "launch.zsh"), "resume", "--lane", "reliability", "--worktree", worktree, "--assignment", assignment, "--session-id", "ses_synthetic_run"], { cwd: configRoot, encoding: "utf8", env })
    assert.notEqual(refused.status, 0)
    assert.match(refused.stderr, /accounting.*invalid|usage is unknown/)
    assert.equal(JSON.parse(await readFile(invocationPath, "utf8")).runCount, 1)
    return
  }

  const wrongSession = spawnSync(
    "/bin/zsh",
    ["-f", path.join(profile, "launch.zsh"), "resume", "--lane", "reliability", "--worktree", worktree, "--assignment", assignment, "--session-id", "ses_wrong"],
    { cwd: configRoot, encoding: "utf8", env },
  )
  assert.notEqual(wrongSession.status, 0)
  assert.match(wrongSession.stderr, /session ID does not match/)
  assert.equal(JSON.parse(await readFile(invocationPath, "utf8")).runCount, 1)

  await writeFile(mismatchPath, "synthetic mismatch\n")
  const mismatchedFingerprint = spawnSync(
    "/bin/zsh",
    ["-f", path.join(profile, "launch.zsh"), "resume", "--lane", "reliability", "--worktree", worktree, "--assignment", assignment, "--session-id", "ses_synthetic_run"],
    { cwd: configRoot, encoding: "utf8", env },
  )
  assert.notEqual(mismatchedFingerprint.status, 0)
  assert.match(mismatchedFingerprint.stderr, /binding validation failed/)
  assert.equal(JSON.parse(await readFile(invocationPath, "utf8")).runCount, 1)
  await rm(mismatchPath)

  const recordPath = path.join(home, ".local", "share", "opencode-autonomous", "reliability", "state", "opencode", "assignments", "synthetic-run-23.json")
  const originalRecord = JSON.parse(await readFile(recordPath, "utf8"))
  if (legacyLocalResume) {
    const legacy = structuredClone(originalRecord)
    for (const binding of [legacy, legacy.checkpoint, legacy.sessionBinding]) {
      delete binding.pushAuthority
      delete binding.pushAuthoritySha256
    }
    delete legacy.assignmentSnapshotPath
    delete legacy.publicationAvailability
    delete legacy.checkpoint.assignmentSha256
    delete legacy.sessionBinding.assignmentSha256
    await writeFile(recordPath, JSON.stringify(legacy))
  }
  if (authorityTampering) {
    const resume = () => spawnSync("/bin/zsh", ["-f", path.join(profile, "launch.zsh"), "resume", "--lane", "reliability", "--worktree", worktree, "--assignment", assignment, "--session-id", "ses_synthetic_run"], { cwd: configRoot, encoding: "utf8", env, timeout: 3000 })
    const changedGrant = { ...originalRecord.pushAuthority, expectedEffects: ["unapproved extra effect"] }
    const changedDigest = createHash("sha256").update(JSON.stringify(changedGrant)).digest("hex")
    const legacyLookalike = { ...originalRecord }
    for (const field of ["pushAuthority", "pushAuthoritySha256", "assignmentSnapshotPath"]) delete legacyLookalike[field]
    for (const changed of [
      { ...originalRecord, pushAuthority: changedGrant, pushAuthoritySha256: changedDigest },
      { ...originalRecord, pushAuthoritySha256: "0".repeat(64) },
      { ...originalRecord, checkpoint: { ...originalRecord.checkpoint, pushAuthoritySha256: "0".repeat(64) } },
      { ...originalRecord, sessionBinding: { ...originalRecord.sessionBinding, pushAuthority: changedGrant, pushAuthoritySha256: changedDigest } },
      { ...originalRecord, checkpoint: { ...originalRecord.checkpoint, creationFingerprint: { ...originalRecord.checkpoint.creationFingerprint, pushAuthoritySha256: "0".repeat(64) } } },
      { ...originalRecord, assignmentSnapshotPath: assignment },
      legacyLookalike,
    ]) {
      const changedBytes = JSON.stringify(changed)
      await writeFile(recordPath, changedBytes)
      const refused = resume()
      assert.notEqual(refused.status, 0, "changed durable authority must stop before any resumed prompt")
      assert.match(refused.stderr, /push authority|private assignment/)
      assert.equal(await readFile(recordPath, "utf8"), changedBytes, "rejected resume preserves counters and checkpoint")
      assert.equal(JSON.parse(await readFile(invocationPath, "utf8")).runCount, 1)
    }
    await writeFile(recordPath, JSON.stringify(originalRecord))
    const changedAssignment = { ...JSON.parse(approvedAssignmentBytes), pushAuthority: changedGrant }
    await writeFile(assignment, JSON.stringify(changedAssignment))
    assert.match(resume().stderr, /assignment changed since the saved checkpoint/)
    await writeFile(assignment, approvedAssignmentBytes)
    await writeFile(originalRecord.assignmentSnapshotPath, JSON.stringify(changedAssignment))
    assert.match(resume().stderr, /private assignment.*digest/)
    await writeFile(originalRecord.assignmentSnapshotPath, approvedAssignmentBytes)
    assert.equal(JSON.parse(await readFile(invocationPath, "utf8")).runCount, 1)
  }
  if (authorityBinding) {
    const ownerAssignment = JSON.parse(approvedAssignmentBytes)
    const sourceSha256 = createHash("sha256").update(approvedAssignmentBytes).digest("hex")
    const grantSha256 = createHash("sha256").update(JSON.stringify(ownerAssignment.pushAuthority)).digest("hex")
    assert.equal(originalRecord.assignmentSnapshotPath, path.join(path.dirname(recordPath), "synthetic-run-23.assignment.json"))
    assert.deepEqual(await readFile(originalRecord.assignmentSnapshotPath), approvedAssignmentBytes)
    assert.equal((await lstat(originalRecord.assignmentSnapshotPath)).mode & 0o777, 0o600)
    for (const binding of [originalRecord, originalRecord.checkpoint, originalRecord.sessionBinding, firstResult]) {
      assert.equal(binding.assignmentSha256, sourceSha256)
      assert.deepEqual(binding.pushAuthority, ownerAssignment.pushAuthority)
      assert.equal(binding.pushAuthoritySha256, grantSha256)
    }
    const prompt = firstInvocation.args.at(-1)
    assert.ok(prompt.includes(`Owner assignment SHA256: ${sourceSha256}`))
    assert.ok(prompt.includes(`Push authority SHA256: ${grantSha256}`))
    assert.ok(prompt.includes(JSON.stringify(ownerAssignment.pushAuthority)))
    assert.match(prompt, /Before every push/)
    assert.match(prompt, /publication\.mjs/)
    assert.match(prompt, /validated.*new.*preflight|new.*validated.*preflight/)
    assert.match(prompt, /subsequent.*in-scope/)
    assert.match(prompt, /cooperative/)
  }
  await writeFile(recordPath, `${JSON.stringify({ ...originalRecord, agentReportPath: path.join(home, "unassigned-report.md") }, null, 2)}\n`)
  const mismatchedReport = spawnSync(
    "/bin/zsh",
    ["-f", path.join(profile, "launch.zsh"), "resume", "--lane", "reliability", "--worktree", worktree, "--assignment", assignment, "--session-id", "ses_synthetic_run"],
    { cwd: configRoot, encoding: "utf8", env },
  )
  assert.notEqual(mismatchedReport.status, 0)
  assert.match(mismatchedReport.stderr, /checkpoint report path does not match/)
  assert.equal(JSON.parse(await readFile(invocationPath, "utf8")).runCount, 1)
  await writeFile(recordPath, `${JSON.stringify(originalRecord, null, 2)}\n`)

  if (pathsAndBudgets) {
    const resume = () => spawnSync("/bin/zsh", ["-f", path.join(profile, "launch.zsh"), "resume", "--lane", "reliability", "--worktree", worktree, "--assignment", assignment, "--session-id", "ses_synthetic_run"], { cwd: configRoot, encoding: "utf8", env, timeout: 3000 })
    for (const usage of [{ nativeSteps: 32 }, { elapsedSeconds: 300 }, { tokens: 1000 }, { costUsd: 1 }, { tokens: null }]) {
      await writeFile(recordPath, JSON.stringify({ ...originalRecord, usage: { ...originalRecord.usage, ...usage } }))
      const refused = resume()
      assert.notEqual(refused.status, 0)
      assert.match(refused.stderr, /budget is exhausted|usage is unknown/)
    }
    await writeFile(recordPath, JSON.stringify(originalRecord))
    await writeFile(missingSessionPath, "inert missing native metadata\n")
    assert.match(resume().stderr, /native resume lookup or binding validation failed/)
    await rm(missingSessionPath)
    await writeFile(recordPath, JSON.stringify({ ...originalRecord, checkpoint: null }))
    assert.match(resume().stderr, /resume checkpoint is missing/)
    await writeFile(recordPath, JSON.stringify(originalRecord))
    const reportFile = originalRecord.agentReportPath
    const savedReport = await readFile(reportFile)
    const sentinel = path.join(home, "unassigned-sentinel.md")
    await writeFile(sentinel, "outside assigned report\n")
    await rm(reportFile)
    await symlink(sentinel, reportFile)
    assert.match(resume().stderr, /regular, non-symlink/)
    await rm(reportFile)
    await writeFile(reportFile, savedReport)
    const reportDir = path.dirname(reportFile)
    await rename(reportDir, `${reportDir}-owned-fixture`)
    await symlink(`${reportDir}-owned-fixture`, reportDir)
    assert.match(resume().stderr, /not a symlink|not canonical/)
    await rm(reportDir)
    await rename(`${reportDir}-owned-fixture`, reportDir)
    await writeFile(recordPath, JSON.stringify({ ...originalRecord, agentReportPath: `${reportDir}/../../../../shared/escape.md` }))
    assert.match(resume().stderr, /checkpoint report path does not match/)
    await writeFile(recordPath, JSON.stringify(originalRecord))
    assert.equal(JSON.parse(await readFile(invocationPath, "utf8")).runCount, 1)
    assert.equal(await readFile(sentinel, "utf8"), "outside assigned report\n")
    const lockPath = path.join(path.dirname(path.dirname(recordPath)), "locks", "synthetic-run-23.json")
    const staleLock = JSON.stringify({ version: 1, assignmentId: "synthetic-run-23", runToken: "f".repeat(32), pid: 2147483647 })
    await writeFile(lockPath, staleLock, { mode: 0o600 })
    const staleCancel = spawnSync("/bin/zsh", ["-f", path.join(profile, "launch.zsh"), "cancel", "--lane", "reliability", "--worktree", worktree, "--assignment", assignment], { cwd: configRoot, encoding: "utf8", env, timeout: 3000 })
    assert.notEqual(staleCancel.status, 0)
    assert.match(staleCancel.stderr, /owner recovery.*never force-unlock/)
    assert.match(resume().stderr, /assignment lock already exists/)
    assert.equal(await readFile(lockPath, "utf8"), staleLock)
    await rm(lockPath) // Test-owned fixture reset, never a real launcher recovery.
  }

  if (resumeTargetChange) execFileSync("git", ["config", "remote.origin.mirror", "true"], { cwd: worktree, env: gitEnv })
  const beforeResumeBytes = await readFile(recordPath, "utf8")
  const beforeResumeReportBytes = await readFile(originalRecord.launcherReportPath, "utf8")
  if (privateSnapshotRace) await writeFile(snapshotRacePath, "owned inert mutation during metadata lookup")
  if (pushInspectionRace) await writeFile(inspectionRacePath, "owned inert mutation during final push-target metadata read")
  const resumed = spawnSync(
    "/bin/zsh",
    ["-f", path.join(profile, "launch.zsh"), "resume", "--lane", "reliability", "--worktree", worktree, "--assignment", assignment, "--session-id", "ses_synthetic_run"],
    { cwd: configRoot, encoding: "utf8", env },
  )
  if (privateSnapshotRace || pushInspectionRace) {
    if (pushInspectionRace) assert.deepEqual(JSON.parse(await readFile(originalRecord.assignmentSnapshotPath, "utf8")).pushAuthority.expectedEffects, ["inert unapproved effect during final push-target inspection"])
    assert.notEqual(resumed.status, 0)
    assert.match(resumed.stderr, /private assignment snapshot digest/)
    assert.equal(JSON.parse(await readFile(invocationPath, "utf8")).runCount, 1, "no prompt after private snapshot mutation during lookup")
    assert.equal(await readFile(recordPath, "utf8"), beforeResumeBytes, "late private snapshot rejection preserves the durable checkpoint and counters")
    assert.equal(await readFile(originalRecord.launcherReportPath, "utf8"), beforeResumeReportBytes, "no launcher report update after late private snapshot mutation")
    return
  }
  assert.equal(resumed.error, undefined)
  assert.equal(resumed.status, blockedOutcome ? 1 : 0, resumed.stderr)
  assert.doesNotMatch(resumed.stdout, /SENSITIVE_SENTINEL_NEVER_RETURN/)
  const resumeInvocation = JSON.parse(await readFile(invocationPath, "utf8"))
  assert.equal(resumeInvocation.runCount, 2)
  assert.ok(resumeInvocation.args.includes("--session"))
  assert.ok(resumeInvocation.args.includes("ses_synthetic_run"))
  assert.equal(resumeInvocation.inheritedCredential, null)
  assert.equal(resumeInvocation.inheritedShellStartup, null)
  assert.equal(resumeInvocation.authorizedPushCommand, resumeTargetChange ? null : expectedPushCommand)
  assert.equal(resumeInvocation.cwd, worktree)

  const noActiveRun = spawnSync(
    "/bin/zsh",
    ["-f", path.join(profile, "launch.zsh"), "cancel", "--lane", "reliability", "--worktree", worktree, "--assignment", assignment],
    { cwd: configRoot, encoding: "utf8", env },
  )
  assert.equal(noActiveRun.status, 0, noActiveRun.stderr)
  assert.equal(JSON.parse(noActiveRun.stdout).status, "no-active-launcher-run")

  const sessionBinding = JSON.parse(
    await readFile(
      path.join(home, ".local", "share", "opencode-autonomous", "reliability", "state", "opencode", "assignments", "synthetic-run-23.json"),
      "utf8",
    ),
  )
  assert.equal(sessionBinding.sessionBinding.id, "ses_synthetic_run")
  assert.equal(sessionBinding.sessionBinding.created, 1798000000000)
  assert.equal(sessionBinding.status, workflow ? "completed" : blockedOutcome ? "blocked" : "checkpointed")
  assert.equal(sessionBinding.usage.nativeSteps, firstStepCount + 1)
  assert.equal(sessionBinding.usage.tokens, 21 * (firstStepCount + 1))
  assert.ok(Math.abs(sessionBinding.usage.costUsd - 0.01 * (firstStepCount + 1)) < 1e-9)
  assert.equal(sessionBinding.resourceLimits.maxNativeSteps, aggregateSteps)
  if (enabledGrant) {
    const assignmentRecord = JSON.parse(approvedAssignmentBytes)
    assert.deepEqual(sessionBinding.pushAuthority, assignmentRecord.pushAuthority)
    assert.match(sessionBinding.pushAuthoritySha256, /^[a-f0-9]{64}$/)
    assert.match(firstInvocation.args.at(-1), /Push authority SHA256:/)
    assert.equal(sessionBinding.publicationAvailability, scopeValidated && !resumeTargetChange ? "scope-validated" : "blocked")
    assert.ok(resumeInvocation.args.at(-1).includes(`Push authority SHA256: ${sessionBinding.pushAuthoritySha256}`))
  }
  else {
    assert.equal(sessionBinding.pushAuthority ?? null, null)
    assert.equal(sessionBinding.pushAuthoritySha256 ?? null, null)
    assert.equal(sessionBinding.publicationAvailability, "local-only")
  }
  assert.equal(sessionBinding.usage.childrenUsageStatus, "observed")
  assert.deepEqual(sessionBinding.hardwareValidationQueue, [])
  const launcherReport = JSON.parse(
    await readFile(path.join(coordination, "reports", "reliability", "launcher", "synthetic-run-23.json"), "utf8"),
  )
  assert.deepEqual(launcherReport.hardwareValidationQueue, [])
  assert.doesNotMatch(JSON.stringify(launcherReport) + resumed.stdout, /SYNTHETIC_URL_SENTINEL/)
  if (authorityBinding) {
    for (const binding of [launcherReport, sessionBinding.checkpoint, sessionBinding.sessionBinding]) {
      assert.equal(binding.assignmentSha256, originalRecord.assignmentSha256)
      assert.deepEqual(binding.pushAuthority, originalRecord.pushAuthority)
      assert.equal(binding.pushAuthoritySha256, originalRecord.pushAuthoritySha256)
    }
  }
  assert.equal(launcherReport.models.primary, "github-copilot/gpt-6.2-sol#high")
  assert.deepEqual(launcherReport.reviews, ["Use independent distinct review lenses for higher-risk changes under the Cardputer agreement."])
  if (blockedOutcome) {
    assert.equal(sessionBinding.stopReason, "no-independent-work")
    assert.equal(launcherReport.ownerApprovalRequests[0].action, "Inert hardware validation, not attempted")
    assert.equal(launcherReport.checkpoint.stage, "blocked")
  }
  if (workflow) {
    assert.equal(sessionBinding.stopReason, "completion")
    assert.equal(sessionBinding.ownerApprovalRequests.length, 1)
    assert.equal(await readFile(path.join(worktree, "fixture.txt"), "utf8"), "assignment edit verified\n")
    assert.match(await readFile(path.join(worktree, "README.md"), "utf8"), /edit tested/)
    assert.notEqual(execFileSync("git", ["rev-parse", "HEAD"], { cwd: worktree, encoding: "utf8" }).trim(), baseSha)
    assert.equal(execFileSync("git", ["status", "--porcelain"], { cwd: worktree, encoding: "utf8" }), "")
    assert.equal(launcherReport.status, "completed")
    assert.equal(launcherReport.checkpoint.stage, "completed")
  }
  if (race) {
    const raced = spawnSync("/bin/zsh", ["-f", path.join(profile, "launch.zsh"), "resume", "--lane", "reliability", "--worktree", worktree, "--assignment", assignment, "--session-id", "ses_synthetic_run"], { cwd: configRoot, encoding: "utf8", env })
    assert.notEqual(raced.status, 0)
    assert.equal(JSON.parse(await readFile(invocationPath, "utf8")).runCount, 3, "one run actually happened after preflight; no retry or new fallback")
    const afterRace = JSON.parse(await readFile(stateRecordPath, "utf8"))
    assert.equal(afterRace.checkpoint.stage, "post-run-binding-error")
    assert.match(afterRace.stopReason, /creation fingerprint mismatch.*already ran/)
    assert.equal(afterRace.usage.completedNativeSteps, 3)
    assert.equal(afterRace.sessionBinding.created, 1798000000000)
    await assert.rejects(lstat(path.join(path.dirname(path.dirname(stateRecordPath)), "locks", "synthetic-run-23.json")), { code: "ENOENT" })
  }
}

test("new builds the explicit standalone auto command with a sanitized environment", (t) => runFixture(t))
test("interrupted in-flight accounting stays unknown and cannot regain budget on resume", (t) => runFixture(t, { inFlight: true }))
test("late-marker interruption remains unknown in persisted state and refuses resume", (t) => runFixture(t, { lateMarker: true }))
test("aggregate step budget above 512 survives normal input completion and guarded resume", (t) => runFixture(t, { aggregateSteps: 1024 }))
test("native per-input cap checkpoints without exhausting a larger cumulative assignment budget", (t) => runFixture(t, { aggregateSteps: 1024, firstStepCount: 512 }))
test("push authority and digest persist across guarded resume without borrowing ambient permission", (t) => runFixture(t, { grantRecord: true }))
test("scoped push command reaches new and resumed native processes only from validated owner authority", (t) => runFixture(t, { grantRecord: true, gitAuthentication: true }))
test("owner assignment snapshot and exact push binding propagate to checkpoints reports sessions and child instructions", (t) => runFixture(t, { grantRecord: true, gitAuthentication: true, authorityBinding: true }))
test("guarded resume rejects grant mutation digest tampering and private assignment substitution without resetting counters", (t) => runFixture(t, { grantRecord: true, gitAuthentication: true, authorityTampering: true }))
test("legacy local-only checkpoints resume without adding authority or resetting cumulative usage", (t) => runFixture(t, { legacyLocalResume: true }))
test("explicit off and null grants remain local-only despite scoped auth and hostile ambient permission", async (t) => {
  await runFixture(t, { grantRecord: "off", gitAuthentication: true })
  await runFixture(t, { grantRecord: "null", gitAuthentication: true })
})
test("malformed or mismatched authority is rejected before any native prompt", (t) => runFixture(t, { grantRecord: true, authorityRejections: true }))
test("mismatched Git authentication blocks publication but preserves independent local execution", (t) => runFixture(t, { grantRecord: true, gitAuthentication: "mismatched" }))
test("all push URLs and configured ref effects block only publication when unauthorized", async (t) => {
  for (const pushTargetChange of ["second-url", "mirror", "follow-tags", "refspec"]) await runFixture(t, { grantRecord: true, gitAuthentication: true, pushTargetChange })
})
test("changed push target on resume removes only the native exception while preserving the exact grant", (t) => runFixture(t, { grantRecord: true, gitAuthentication: true, resumeTargetChange: true }))
test("private assignment mutation during native lookup blocks resume before prompt without rewriting its checkpoint", (t) => runFixture(t, { grantRecord: true, gitAuthentication: true, privateSnapshotRace: true }))
test("private assignment mutation during final push-target inspection blocks resume before checkpoint update or native prompt", (t) => runFixture(t, { grantRecord: true, gitAuthentication: true, pushInspectionRace: true }))
test("same-ID recreation after successful lookup is detected after exactly one inert resumed run", (t) => runFixture(t, { race: true }))
test("scripted synthetic assignment edits, runs a real test, writes docs, commits its change, checkpoints and stops", (t) => runFixture(t, { workflow: true }))
test("launcher rejects lookalike and prerelease versions before any prompt", async (t) => {
  await runFixture(t, { binaryVersion: "v2.4.30" })
  await runFixture(t, { binaryVersion: "v2.4.3-preview" })
})
test("resume refuses exhausted or unknown budgets, report symlinks and traversal without another run", (t) => runFixture(t, { pathsAndBudgets: true }))
test("child success, failure and unknown metadata never invent an exact native-step count", async (t) => {
  for (const childMode of ["succeeded", "failed", "unknown", "lookup-failed"]) await runFixture(t, { childMode })
})
test("no independent work checkpoints blocked actions and concludes without an approval retry", (t) => runFixture(t, { blockedOutcome: true }))
