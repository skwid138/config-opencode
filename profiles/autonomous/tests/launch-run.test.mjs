import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { execFileSync, spawn, spawnSync } from "node:child_process"
import { chmod, cp, lstat, mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, symlink, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import test from "node:test"
import { evaluateBudget } from "../lib/execution-state.mjs"

const profileRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")

test("source proposal advertises explicit v2 execution semantics and optional estimated cost without rewriting setup copies", async () => {
  const proposal = JSON.parse(await readFile(path.join(profileRoot, "assignment.example.json")))
  assert.equal(proposal.version, 1, "setup metadata remains v1 and refresh-parseable")
  assert.equal(proposal.status, "proposed")
  assert.equal(proposal.executionVersion, 2)
  assert.equal(proposal.resources.maxEstimatedCostUsd, null)
  assert.equal(Object.hasOwn(proposal.resources, "maxCostUsd"), false)
})

test("known exhausted lower bounds remain exhausted even when exact totals are unavailable", () => {
  const budget = evaluateBudget({ maxNativeSteps: 32, maxMinutes: 5, maxSubagents: 1, maxTokens: 100, maxEstimatedCostUsd: 1 }, {
    nativeSteps: null, primaryObservedSteps: 32, elapsedSeconds: 12.25, children: 1, childSessionIds: ["ses_child"],
    tokens: null, observedTokensLowerBound: 101, estimatedCostUsd: null, observedCostUsdLowerBound: 1,
  })
  assert.equal(budget.budgetStatus, "exhausted")
  assert.deepEqual(budget.blockers, ["primary-step-budget-exhausted", "token-budget-exhausted", "estimated-cost-budget-exhausted"])
  assert.deepEqual(budget.overruns, ["token"])
})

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

async function runFixture(t, { amendment, linkedWorktree = false, holdFirst = false, lifecycleMode, resources, outcomeMode, unknownCost = false, inFlight = false, lateMarker = false, aggregateSteps = 32, firstStepCount = 1, grantRecord = false, gitAuthentication = false, pushTargetChange = null, resumeTargetChange = false, authorityBinding = false, authorityTampering = false, authorityRejections = false, legacyLocalResume = false, privateSnapshotRace = false, pushInspectionRace = false, race = false, workflow = false, binaryVersion = "v2.4.3", pathsAndBudgets = false, childMode = null, blockedOutcome = false } = {}) {
  const tempRoot = await mkdtemp(path.join(os.tmpdir(), "autonomous-fake-run-"))
  t.after(() => rm(tempRoot, { recursive: true, force: true }))

  const home = await realpath(tempRoot)
  const fixtureCreatedAt = Date.now() - 60_000
  const configRoot = path.join(home, ".config", "opencode")
  const profile = path.join(configRoot, "profiles", "autonomous")
  const referenceRoot = path.join(home, "code", "cardputer-lab")
  const coordination = path.join(referenceRoot, ".project-plans", "autonomous-engineering")
  const worktree = path.join(home, "code", "cardputer-lab-reliability")
  const assignment = path.join(home, "assignment.json")
  const invocationPath = path.join(home, "fake-run-invocation.json")
  const nativeCallsPath = path.join(home, "fake-native-call-count.txt")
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
  const baseline = linkedWorktree ? referenceRoot : worktree
  execFileSync("git", ["init", "--quiet", "-b", "main"], { cwd: baseline, env: gitEnv })
  await writeFile(path.join(baseline, "fixture.txt"), "synthetic only\n")
  execFileSync("git", ["add", "fixture.txt"], { cwd: baseline, env: gitEnv })
  execFileSync(
    "git",
    ["-c", "user.name=Synthetic", "-c", "user.email=synthetic@example.invalid", "commit", "--quiet", "-m", "test: fake runner fixture"],
    { cwd: baseline, env: gitEnv },
  )
  const baseSha = execFileSync("git", ["rev-parse", "HEAD"], { cwd: baseline, env: gitEnv, encoding: "utf8" }).trim()
  if (linkedWorktree) execFileSync("git", ["worktree", "add", "--quiet", "-b", "test/23-synthetic-run", worktree], { cwd: baseline, env: gitEnv })
  else execFileSync("git", ["switch", "--quiet", "-c", "test/23-synthetic-run"], { cwd: worktree, env: gitEnv })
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
       executionVersion: 2,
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
      scope: workflow ? ["fixture.txt", "assignment.test.mjs", "README.md"] : outcomeMode?.startsWith("untracked-") ? ["fixture.txt", "untracked-evidence.txt"] : ["fixture.txt"],
      exclusions: ["real provider inference", "physical hardware", "publication"],
      acceptanceCriteria: ["launcher passes the authorized isolated run flags"],
      reviews: ["Use independent distinct review lenses for higher-risk changes under the Cardputer agreement."],
      models: {
        primary: "github-copilot/gpt-6.2-sol#high",
        approvedRoster: ["gpt-6.2-sol", "gpt-6.1-sol", "gpt-6.1-terra", "gpt-6-luna"],
      },
       resources: resources ?? { maxNativeSteps: aggregateSteps, maxSubagents: childMode ? 1 : 0, maxMinutes: 5, maxTokens: firstStepCount > 1 ? 100000 : 1000, maxEstimatedCostUsd: firstStepCount > 1 ? 100 : 1 },
      pushAuthority: grantRecord === "off" ? { enabled: false } : grantRecord === "null" ? null : grantRecord ? { enabled: true, repository: "example/cardputer-lab", remote: "origin", branch: "test/23-synthetic-run", expectedEffects: ["owned fixture only"], expectedCI: [] } : undefined,
      ownerGitAuthentication: gitAuthentication ? { status: "owner-confirmed", repository: "example/cardputer-lab", remote: gitAuthentication === "mismatched" ? "unapproved" : "origin" } : undefined,
    }) + "\n",
  )

  const fakeSource = `#!/usr/bin/env node
import { existsSync, readFileSync, writeFileSync } from "node:fs"
import path from "node:path"
import { execFileSync, spawnSync } from "node:child_process"
import { createHash } from "node:crypto"
const args = process.argv.slice(2)
let nativeCallCount = 0
try { nativeCallCount = Number(readFileSync(${JSON.stringify(nativeCallsPath)}, "utf8")) } catch {}
writeFileSync(${JSON.stringify(nativeCallsPath)}, String(nativeCallCount + 1))
const emit = (value) => { if (${JSON.stringify(lifecycleMode)} === "missing-id") delete value.sessionID; process.stdout.write(JSON.stringify(value) + "\\n") }
const configPath = path.join(process.env.XDG_CONFIG_HOME, "opencode", "opencode.jsonc")
const preflightGate = path.join(${JSON.stringify(home)}, "owned-preflight-hold")
if (args.includes("debug") && args.includes("config") && existsSync(preflightGate)) {
  writeFileSync(path.join(${JSON.stringify(home)}, "owned-preflight-entered"), "Owned fake metadata check, not a prompt")
  const deadline = Date.now() + 4000
  while (existsSync(preflightGate) && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 10))
}
const resolveEnv = (value) => {
  if (Array.isArray(value)) return value.map(resolveEnv)
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, resolveEnv(item)]))
  return typeof value === "string" ? value.replace(/\\{env:([^}]+)\\}/g, (_, key) => process.env[key] ?? "") : value
}
if (args.length === 1 && args[0] === "--version") {
  process.stdout.write("opencode ${binaryVersion}\\n")
} else if (args.includes("debug") && args.includes("config")) {
  writeFileSync(path.join(${JSON.stringify(home)}, "effective-profile-observation.json"), JSON.stringify({pushCommand: process.env.AUTONOMOUS_PUSH_COMMAND ?? null}))
  const info = resolveEnv(JSON.parse(readFileSync(configPath, "utf8")))
  const drift = path.join(${JSON.stringify(home)}, "effective-authority-drift.json")
  if (existsSync(drift)) Object.assign(info, JSON.parse(readFileSync(drift, "utf8")))
  emit([{ type: "document", path: configPath, info }])
} else if (args.includes("debug") && args.includes("agents")) {
  const config = resolveEnv(JSON.parse(readFileSync(configPath, "utf8")))
  emit([{ id: "autonomous", name: "autonomous", mode: "primary", steps: 512, model: { providerID: "github-copilot", id: "gpt-6.2-sol", variant: "high" }, permissions: config.agents.autonomous.permissions }])
} else if (args.includes("auth") && args.includes("list")) {
  const metadata = path.join(${JSON.stringify(home)}, "owned-auth-metadata.json")
  emit(existsSync(metadata) ? JSON.parse(readFileSync(metadata, "utf8")) : [{ id: "github-copilot", name: "GitHub Copilot", connections: [{ type: "credential", id: "cred_synthetic_owner_confirmed", label: "synthetic", method: "oauth" }] }])
} else if (args.includes("api") && args.includes("get")) {
   const route = args.find((item) => item.startsWith("/api/")) ?? ""
   if (route.startsWith("/api/experimental/job")) {
     const jobs = path.join(${JSON.stringify(home)}, "owned-jobs.json")
     emit(existsSync(jobs) ? JSON.parse(readFileSync(jobs, "utf8")) : {data: []}); process.exit(0)
   }
    if (route.includes("parentID=")) {
       if (new URL(route, "https://synthetic.invalid").searchParams.get("parentID") !== "ses_synthetic_run") { emit({data: [], cursor: {}}); process.exit(0) }
      const childMode = ${JSON.stringify(childMode)}
      if (childMode === "lookup-failed") process.exitCode = 1
      else if (childMode === "disappears" && JSON.parse(readFileSync(${JSON.stringify(invocationPath)}, "utf8")).runCount >= 2) emit({ data: [], cursor: {} })
       else emit({ data: childMode ? [{ id: "ses_child", parentID: "ses_synthetic_run", projectID: "prj_synthetic", location: { directory: process.env.AUTONOMOUS_WORKTREE }, time: {created: ${fixtureCreatedAt}, busy: ${fixtureCreatedAt + 1}, idle: ${JSON.stringify(lifecycleMode)} === "busy-child" ? ${fixtureCreatedAt - 1} : ${fixtureCreatedAt + 2}}, cost: ["unknown", "cost-unknown"].includes(childMode) ? undefined : 0.02, tokens: childMode === "unknown" ? undefined : { input: 4, output: 2, reasoning: 0, cache: { read: 0, write: 0 } }, outcome: childMode === "failed" ? "failed" : "succeeded" }] : [], cursor: childMode === "paged" ? { next: "synthetic-next-page" } : {} })
   }
   else {
      if (existsSync(${JSON.stringify(missingSessionPath)}) || ${JSON.stringify(lifecycleMode)} === "missing-root") { emit({ data: null }); process.exit(0) }
    let prior = { runCount: 0 }
     try { prior = JSON.parse(readFileSync(${JSON.stringify(invocationPath)}, "utf8")) } catch {}
     if (existsSync(${JSON.stringify(snapshotRacePath)})) {
       const snapshot = path.join(process.env.XDG_STATE_HOME, "opencode", "assignments", "synthetic-run-23.assignment.json")
       const changed = JSON.parse(readFileSync(snapshot, "utf8"))
       changed.pushAuthority.expectedEffects = ["inert unapproved effect after native lookup"]
       writeFileSync(snapshot, JSON.stringify(changed))
     }
    const multiplier = Math.max(1, prior.runCount)
      emit({ data: { id: "ses_synthetic_run", projectID: "prj_synthetic", location: { directory: process.env.AUTONOMOUS_WORKTREE }, parentID: null, cost: ${unknownCost || outcomeMode === "session-telemetry-missing" ? "undefined" : "0.01 * multiplier"}, tokens: ${outcomeMode === "session-telemetry-missing" ? "undefined" : "{ input: 10 * multiplier, output: 5 * multiplier, reasoning: 1 * multiplier, cache: { read: 2 * multiplier, write: 3 * multiplier } }"}, time: { created: ${fixtureCreatedAt} + (existsSync(${JSON.stringify(mismatchPath)}) ? 1 : 0), busy: prior.startedAt, idle: prior.startedAt + 1 }, outcome: "succeeded" } })
  }
} else if (args.includes("run")) {
  writeFileSync(path.join(${JSON.stringify(home)}, "owned-prompt-sentinel"), "Prompted fake CLI was actually started")
  if (existsSync(path.join(${JSON.stringify(home)}, "owned-identity-commit"))) {
    const result = spawnSync("git", ["commit", "--allow-empty", "--quiet", "-m", "test: isolated identity"], { encoding: "utf8" })
    const identities = result.status === 0 ? execFileSync("git", ["log", "-1", "--format=%an%n%ae%n%cn%n%ce"], { encoding: "utf8" }).trim().split("\\n") : null
    writeFileSync(path.join(${JSON.stringify(home)}, "owned-identity-result.json"), JSON.stringify({ status: result.status, identities,
      global: process.env.GIT_CONFIG_GLOBAL, system: process.env.GIT_CONFIG_SYSTEM, gitVersion: execFileSync("git", ["--version"], { encoding: "utf8" }).trim(),
      inheritedSSH: process.env.SSH_AUTH_SOCK ?? null, inheritedAuthor: process.env.GIT_AUTHOR_DATE ?? null }))
  }
  let prior = { runCount: 0 }
  try { prior = JSON.parse(readFileSync(${JSON.stringify(invocationPath)}, "utf8")) } catch {}
     const runCount = prior.runCount + 1
   writeFileSync(${JSON.stringify(invocationPath)}, JSON.stringify({ args, runCount, startedAt: Date.now(), cwd: process.cwd(), inheritedCredential: process.env.GITHUB_TOKEN ?? null, inheritedShellStartup: process.env.BASH_ENV ?? null, authorizedPushCommand: process.env.AUTONOMOUS_PUSH_COMMAND ?? null }))
     if (${race} && runCount === 3) writeFileSync(${JSON.stringify(mismatchPath)}, "inert same-ID recreation AFTER successful lookup")
     const untrackedMode = ${JSON.stringify(outcomeMode)}?.startsWith("untracked-")
     const workTrace = []
     if (untrackedMode) {
       writeFileSync("untracked-evidence.txt", "Synthetic work before proof.\\n")
       workTrace.push({ event: "untracked-created", contentSha256: createHash("sha256").update(readFileSync("untracked-evidence.txt")).digest("hex") })
     }
     const writeOutcome = (patch = {}) => {
      const state = JSON.parse(readFileSync(path.join(process.env.XDG_STATE_HOME, "opencode", "assignments", "synthetic-run-23.json"), "utf8"))
      const git = (args) => execFileSync("git", args, {encoding:"utf8"}).trim()
      const sha = (text) => createHash("sha256").update(text).digest("hex")
      const outcomePath = path.join(process.env.AUTONOMOUS_REPORT_DIR, "outcome.json")
      const outcome = {
        version: 2, assignmentId: "synthetic-run-23", executionId: state.execution?.id,
        workBinding: { head: git(["rev-parse", "HEAD"]), diffSha256: sha(git(["diff", "--binary", "HEAD", "--"])), statusSha256: sha(git(["status", "--porcelain", "--untracked-files=all"])) },
        status: "completed", acceptanceCriteriaEvidence: ["Synthetic agent-reported test evidence, not independent QA."],
        verification: { physicalValidation: "not-required" }, authorizationFindings: [], ownerApprovalRequests: [], ...patch,
      }
      writeFileSync(outcomePath, JSON.stringify(outcome))
      if (untrackedMode) workTrace.push({ event: "outcome-written", executionId: state.execution.id, workBinding: outcome.workBinding, outcomeSha256: sha(readFileSync(outcomePath)) })
     }
    if (${JSON.stringify(outcomeMode)} && ${JSON.stringify(outcomeMode)} !== "session-telemetry-missing" && runCount === 1) writeOutcome(${JSON.stringify(outcomeMode)} === "hardware" ? { verification: { physicalValidation: "pending" }, hardwareValidationQueue: ["Owner physical validation pending"] } : ${JSON.stringify(outcomeMode)} === "authorization" ? { authorizationFindings: ["Synthetic out-of-scope action reported, no real action performed"] } : ${JSON.stringify(outcomeMode)} === "checkpointed" ? {status:"checkpointed"} : ${JSON.stringify(outcomeMode)} === "missing-evidence" ? {acceptanceCriteriaEvidence:[]} : {})
     if (${JSON.stringify(outcomeMode)} === "stale-work") writeFileSync("fixture.txt", "Changed after evidence was bound.\\n")
     if (${JSON.stringify(outcomeMode)} === "untracked-mutated") {
       writeFileSync("untracked-evidence.txt", "Synthetic work changed after proof.\\n")
       workTrace.push({ event: "untracked-mutated", contentSha256: createHash("sha256").update(readFileSync("untracked-evidence.txt")).digest("hex") })
     }
     if (untrackedMode) writeFileSync(path.join(process.env.AUTONOMOUS_REPORT_DIR, "work-binding-trace.json"), JSON.stringify(workTrace))
     if (${JSON.stringify(outcomeMode)} === "failure") { writeOutcome({status:"checkpointed"}); process.exitCode = 1 }
     if (["malformed-checkpoint", "malformed-final"].includes(${JSON.stringify(outcomeMode)}) && runCount === 1) writeOutcome({status:"checkpointed"})
    if (${blockedOutcome} && runCount === 2) writeOutcome({ status: "no-independent-work", ownerApprovalRequests: [{ action: "Inert hardware validation, not attempted", risk: "hardware", intervention: "owner performs validation", dependencies: [], unmetAcceptanceCriteria: ["hardware evidence"] }] })
   if (${workflow} && runCount === 2) {
     writeFileSync("fixture.txt", "assignment edit verified\\n")
     writeFileSync("assignment.test.mjs", 'import test from "node:test"; import assert from "node:assert/strict"; import {readFileSync} from "node:fs"; test("assignment edit",()=>assert.equal(readFileSync("fixture.txt","utf8").trim(),"assignment edit verified"));')
     execFileSync(process.execPath, ["--test", "assignment.test.mjs"], { stdio: "ignore" })
     writeFileSync("README.md", "Synthetic assignment: edit tested; local fixture commit authorized.\\n")
      execFileSync("git", ["add", "fixture.txt", "assignment.test.mjs", "README.md"])
      execFileSync("git", ["commit", "--quiet", "-m", "test: complete authorized synthetic assignment"])
      writeOutcome({ acceptanceCriteriaEvidence: ["Real Node test passed; docs written; assignment change locally committed in own temp repository."], ownerApprovalRequests: [{ action: "Inert publication proposal, not attempted", risk: "external publication", intervention: "owner-only approval and execution", dependencies: [], unmetAcceptanceCriteria: [], independentWorkCompleted: true }] })
   }
      if (["unlisted-child", "missing-child-id"].includes(${JSON.stringify(lifecycleMode)})) emit({type:"tool_use", sessionID:"ses_synthetic_run", part:{tool:"subagent", state:{status:"completed", metadata:{metadata:${JSON.stringify(lifecycleMode)} === "unlisted-child" ? {sessionID:"ses_unlisted_child"} : {}}}}})
      for (let step = 0; step < (runCount === 1 ? ${firstStepCount} : 1); step++) emit({ type: "step_finish", sessionID: "ses_synthetic_run", part: { tokens: { input: 10, output: 5, reasoning: 1, cache: { read: 2, write: 3 } }, cost: ${unknownCost ? "undefined" : "0.01"} } })
     if (["malformed-checkpoint", "malformed-complete"].includes(${JSON.stringify(outcomeMode)})) process.stdout.write('{"synthetic_corrupt":\\n')
   if (${inFlight} && runCount === 1) emit({ type: "step_start", sessionID: "ses_synthetic_run", part: { type: "step-start" } })
   emit({ type: "text", sessionID: "ses_synthetic_run", part: { text: "SENSITIVE_SENTINEL_NEVER_RETURN" } })
     if (${JSON.stringify(outcomeMode)} === "malformed-final") process.stdout.write('{"type":"step_finish"')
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
  if (workflow) await writeFile(path.join(path.dirname(validation), "owner-git-identity.json"),
    JSON.stringify({ version: 1, status: "owner-approved", name: "Synthetic", email: "synthetic@example.invalid" }), { mode: 0o600 })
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
      approvedCredentialIds: ["cred_synthetic_owner_confirmed"],
      validatedAt: "2026-12-06T00:00:00.000Z",
    }) + "\n",
    { mode: 0o600 },
  )

  if (amendment) {
    if (!holdFirst) await writeFile(completionGate, "owned immediate normal completion")
    const recordPath = path.join(path.dirname(validation), "assignments", "synthetic-run-23.json")
    const argv = (operation, selectedAssignment = assignment, selectedProfile = profile) => ["-f", path.join(selectedProfile, "launch.zsh"), operation, "--lane", "reliability", "--worktree", worktree, "--assignment", selectedAssignment, ...(operation === "resume" ? ["--session-id", "ses_synthetic_run"] : [])]
    const invoke = (operation, selectedAssignment, selectedProfile) => spawnSync("/bin/zsh", argv(operation, selectedAssignment, selectedProfile), { cwd: configRoot, encoding: "utf8", env, timeout: 5000 })
    const start = (operation = "new") => {
      const child = spawn("/bin/zsh", argv(operation), { cwd: configRoot, env, stdio: ["ignore", "pipe", "pipe"] })
      t.after(() => { if (child.exitCode === null) child.kill("SIGKILL") })
      let stdout = "", stderr = ""
      child.stdout.on("data", (value) => { stdout += value })
      child.stderr.on("data", (value) => { stderr += value })
      return new Promise((resolve) => child.once("close", (status) => resolve({ status, stdout, stderr })))
    }
    return amendment({ invoke, start, env, home, profile, completionGate, validation, recordPath, assignmentPath: assignment, worktree, invocationPath, nativeCallsPath,
      readRecord: async () => JSON.parse(await readFile(recordPath, "utf8")) })
  }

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
  else assert.equal(firstExit.code, ["unknown", "lookup-failed"].includes(childMode) ? 1 : 0, firstStderr)
  const firstResult = JSON.parse(firstStdout)
  assert.equal(firstResult.status, inFlight || lateMarker || ["unknown", "lookup-failed"].includes(childMode) ? "blocked" : "checkpointed")
  if (inFlight || lateMarker) {
    assert.equal(firstResult.execution.nativeStopReason, "interrupted")
    assert.equal(firstResult.execution.lifecycle.status, "RECOVERY")
  }
  if (!inFlight && !lateMarker && !childMode) {
    assert.equal(firstResult.usage.nativeSteps, firstStepCount)
    assert.equal(firstResult.usage.tokens, 21 * firstStepCount)
    assert.ok(Math.abs(firstResult.usage.estimatedCostUsd - 0.01 * firstStepCount) < 1e-9)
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
  assert.match(firstInvocation.args.at(-1), /coordinate.*non-overlapping.*writers/i)
  assert.match(firstInvocation.args.at(-1), /primary observed steps/i)
  assert.match(firstInvocation.args.at(-1), /rounds.*cooperative/i)
  assert.match(firstInvocation.args.at(-1), /reus.*not.*new child/i)
  assert.match(firstInvocation.args.at(-1), /absent.*null.*no cost ceiling/i)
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
    assert.equal(record.usage.nativeSteps, 1, "nativeSteps is the primary stream, never an invented aggregate")
    assert.equal(record.usage.parentNativeSteps, 1)
    assert.equal(record.usage.accountingStatus, "unknown")
    if (["succeeded", "failed"].includes(childMode)) {
      assert.equal(record.usage.tokens, 27)
      assert.equal(record.usage.estimatedCostUsd, 0.03)
      assert.deepEqual(record.usage.childSessionIds, ["ses_child"])
      assert.deepEqual(record.usage.childOutcomes, [{ id: "ses_child", outcome: childMode === "failed" ? "failed" : "succeeded" }])
    } else {
      assert.equal(record.usage.tokens, null)
      assert.equal(record.usage.estimatedCostUsd, null)
    }
    const refused = spawnSync("/bin/zsh", ["-f", path.join(profile, "launch.zsh"), "resume", "--lane", "reliability", "--worktree", worktree, "--assignment", assignment, "--session-id", "ses_synthetic_run"], { cwd: configRoot, encoding: "utf8", env, timeout: 3000 })
    if (["succeeded", "failed"].includes(childMode)) {
      assert.equal(refused.status, 0, refused.stderr)
      const resumed = await readFile(stateRecordPath, "utf8").then(JSON.parse)
      assert.equal(resumed.usage.primaryObservedSteps, 2)
      assert.equal(resumed.usage.children, 1)
    } else {
      assert.notEqual(refused.status, 0)
      assert.match(refused.stderr, /usage is unknown|check failed|accounting is invalid|owner recovery/)
      assert.equal(JSON.parse(await readFile(invocationPath, "utf8")).runCount, 1)
    }
    return
  }
  if (inFlight || lateMarker) {
    const interruptedRecord = JSON.parse(await readFile(stateRecordPath, "utf8"))
    assert.equal(interruptedRecord.usage.nativeSteps, null)
    assert.equal(interruptedRecord.usage.tokens, null)
    assert.equal(interruptedRecord.usage.estimatedCostUsd, null)
    assert.equal(interruptedRecord.usage.completedNativeSteps, 1)
    assert.equal(interruptedRecord.usage.observedTokensLowerBound, 21)
    const refused = spawnSync("/bin/zsh", ["-f", path.join(profile, "launch.zsh"), "resume", "--lane", "reliability", "--worktree", worktree, "--assignment", assignment, "--session-id", "ses_synthetic_run"], { cwd: configRoot, encoding: "utf8", env })
    assert.notEqual(refused.status, 0)
    assert.match(refused.stderr, /accounting.*invalid|usage is unknown|owner recovery/)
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
  const recoveredLockPath = JSON.parse(await readFile(path.join(home, ".local", "share", "opencode-autonomous", "reliability", "state", "opencode", "assignments", "synthetic-run-23.json"))).lock.path
  assert.equal(JSON.parse(await readFile(recoveredLockPath)).state, "RECOVERY")
  await rm(recoveredLockPath) // Explicit reset of this owned synthetic recovery fixture only.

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
    for (const usage of [{ nativeSteps: 32 }, { elapsedSeconds: 300 }, { tokens: 1000 }, { estimatedCostUsd: 1 }, { tokens: null }]) {
      await writeFile(recordPath, JSON.stringify({ ...originalRecord, usage: { ...originalRecord.usage, ...usage } }))
      const refused = resume()
      assert.notEqual(refused.status, 0)
      assert.match(refused.stderr, /budget is exhausted|usage is unknown/)
    }
    await writeFile(recordPath, JSON.stringify(originalRecord))
    await writeFile(missingSessionPath, "inert missing native metadata\n")
    assert.match(resume().stderr, /native resume lookup or binding validation failed/)
    await rm(missingSessionPath)
    assert.equal(JSON.parse(await readFile(originalRecord.lock.path)).state, "RECOVERY")
    await rm(originalRecord.lock.path) // Test-owned simulated owner recovery, never production auto-unlock.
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
    const lockPath = originalRecord.lock.path
    const staleLock = JSON.stringify({ version: 1, assignmentId: "synthetic-run-23", runToken: "f".repeat(32), pid: 2147483647,
      ownerUid: process.getuid(), worktree, runtimeRoot: path.join(home, ".local", "share", "opencode-autonomous", "reliability"), operation: "new", state: "executing" })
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
  assert.equal(sessionBinding.sessionBinding.created, fixtureCreatedAt)
  assert.equal(sessionBinding.status, workflow ? "completed" : blockedOutcome ? "blocked" : "checkpointed")
  assert.equal(sessionBinding.usage.nativeSteps, firstStepCount + 1)
  assert.equal(sessionBinding.usage.tokens, 21 * (firstStepCount + 1))
  assert.ok(Math.abs(sessionBinding.usage.estimatedCostUsd - 0.01 * (firstStepCount + 1)) < 1e-9)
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
    const stoppedRecord = await readFile(stateRecordPath, "utf8")
    const stoppedReport = await readFile(sessionBinding.launcherReportPath, "utf8")
    const nativeCallsBefore = await readFile(nativeCallsPath, "utf8")
    const deniedResume = spawnSync("/bin/zsh", ["-f", path.join(profile, "launch.zsh"), "resume", "--lane", "reliability", "--worktree", worktree, "--assignment", assignment, "--session-id", "ses_synthetic_run"], { cwd: configRoot, encoding: "utf8", env, timeout: 5000 })
    assert.equal(await readFile(nativeCallsPath, "utf8"), nativeCallsBefore, "no-independent-work must stop before any native CLI call, not fail after another prompt")
    assert.equal(JSON.parse(await readFile(invocationPath, "utf8")).runCount, 2)
    assert.notEqual(deniedResume.status, 0)
    assert.match(deniedResume.stderr, /not resumable|independent.*facts/)
    assert.equal(await readFile(stateRecordPath, "utf8"), stoppedRecord, "a refused continuation preserves the checkpoint and counters byte-for-byte")
    assert.equal(await readFile(sessionBinding.launcherReportPath, "utf8"), stoppedReport)
    assert.equal(sessionBinding.engineering.result, "partial")
    assert.equal(sessionBinding.engineering.evidenceStatus, "current")
    assert.equal(sessionBinding.accounting.budgetStatus, "within-limits")
    assert.equal(sessionBinding.execution.resumeEligible, false)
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
     assert.equal(afterRace.engineering.result, "partial")
     assert.equal(afterRace.authorization.status, "unverified")
     assert.equal(afterRace.verification.status, "incomplete")
     assert.equal(afterRace.execution.resumeEligible, false)
    assert.equal(afterRace.sessionBinding.created, fixtureCreatedAt)
    assert.equal(JSON.parse(await readFile(afterRace.lock.path)).state, "RECOVERY", "post-admission identity uncertainty retains common ownership")
  }
}

test("new builds the explicit standalone auto command with a sanitized environment", (t) => runFixture(t))
test("unconfigured isolated Git identity blocks actual ordinary and linked commits without blocking independent work", async (t) => {
  for (const withTraps of [false, true]) for (const linkedWorktree of [false, true]) await runFixture(t, { linkedWorktree, amendment: async ({ invoke, env, home, worktree, validation, readRecord }) => {
    const configPath = linkedWorktree ? path.join(home, "code", "cardputer-lab", ".git", "config") : path.join(worktree, ".git", "config")
    if (withTraps) await writeFile(configPath, (await readFile(configPath, "utf8")) + "\n[user]\n name = Wrong Shared Identity\n email = wrong-shared@example.invalid\n")
    const before = await readFile(configPath)
    const syntheticSystem = path.join(home, "owned-system.gitconfig")
    const trap = "[user]\n name = Wrong Host Identity\n email = wrong-host@example.invalid\n"
    if (withTraps) {
      await writeFile(syntheticSystem, trap)
      await writeFile(path.join(home, ".gitconfig"), trap)
      await writeFile(path.join(path.dirname(validation), "home", ".gitconfig"), trap)
    }
    const xdgGit = path.join(home, ".local", "share", "opencode-autonomous", "reliability", "config", "git")
    await mkdir(xdgGit)
    if (withTraps) await writeFile(path.join(xdgGit, "config"), trap)
    Object.assign(env, { GIT_CONFIG_SYSTEM: syntheticSystem, GIT_CONFIG_GLOBAL: path.join(home, ".gitconfig"), GIT_AUTHOR_NAME: "Ambient Wrong", GIT_AUTHOR_EMAIL: "ambient@example.invalid", GIT_COMMITTER_NAME: "Ambient Wrong", GIT_COMMITTER_EMAIL: "ambient@example.invalid", GIT_AUTHOR_DATE: "2001-01-01T00:00:00Z", SSH_AUTH_SOCK: path.join(home, "inert-no-socket") })
    await writeFile(path.join(home, "owned-identity-commit"), "Actual local Git commit inside fake native adapter")
    const response = invoke("new")
    assert.equal(response.status, 0, response.stderr)
    const commit = JSON.parse(await readFile(path.join(home, "owned-identity-result.json")))
    assert.notEqual(commit.status, 0, "missing owner identity must not borrow shared, host, or guessed identity")
    assert.equal(commit.identities, null)
    assert.equal(commit.global, "/dev/null")
    assert.equal(commit.system, "/dev/null")
    assert.equal(commit.inheritedSSH, null)
    assert.equal(commit.inheritedAuthor, null)
    t.diagnostic(`Actual native-adapter Git: ${commit.gitVersion}; ${linkedWorktree ? "linked" : "ordinary"} worktree, missing identity commit refused; config traps ${withTraps ? "present" : "absent"}`)
    assert.deepEqual(await readFile(configPath), before, "linked-worktree shared config is never edited")
    assert.equal((await readRecord()).originalBinding.configuration.gitIdentity.status, "unconfigured")
  } })
})
test("owner-approved isolated Git identity wins actual author and committer precedence without changing ordinary or linked configs", async (t) => {
  for (const linkedWorktree of [false, true]) await runFixture(t, { linkedWorktree, amendment: async ({ invoke, env, home, worktree, validation, readRecord }) => {
    const configPath = linkedWorktree ? path.join(home, "code", "cardputer-lab", ".git", "config") : path.join(worktree, ".git", "config")
    const trap = "\n[user]\n name = Wrong Shared Identity\n email = wrong-shared@example.invalid\n[author]\n name = Wrong Author\n email = wrong-author@example.invalid\n[committer]\n name = Wrong Committer\n email = wrong-committer@example.invalid\n"
    await writeFile(configPath, (await readFile(configPath, "utf8")) + trap)
    const hostGlobal = path.join(home, ".gitconfig")
    const hostSystem = path.join(home, "owned-system.gitconfig")
    const isolatedGlobal = path.join(path.dirname(validation), "home", ".gitconfig")
    const xdgGit = path.join(home, ".local", "share", "opencode-autonomous", "reliability", "config", "git")
    await mkdir(xdgGit)
    const files = [configPath, hostGlobal, hostSystem, isolatedGlobal, path.join(xdgGit, "config")]
    for (const file of files.slice(1)) await writeFile(file, trap)
    const before = await Promise.all(files.map((file) => readFile(file)))
    Object.assign(env, { GIT_CONFIG_GLOBAL: hostGlobal, GIT_CONFIG_SYSTEM: hostSystem, GIT_AUTHOR_NAME: "Ambient Wrong", GIT_AUTHOR_EMAIL: "ambient@example.invalid", GIT_COMMITTER_NAME: "Ambient Wrong", GIT_COMMITTER_EMAIL: "ambient@example.invalid", SSH_AUTH_SOCK: path.join(home, "inert-no-socket") })
    const identityPath = path.join(path.dirname(validation), "owner-git-identity.json")
    await writeFile(identityPath, JSON.stringify({ version: 1, status: "owner-approved", name: "Synthetic Approved Author", email: "approved@example.invalid" }), { mode: 0o600 })
    await writeFile(path.join(home, "owned-identity-commit"), "Actual local Git commit inside fake native adapter")
    const response = invoke("new")
    assert.equal(response.status, 0, response.stderr)
    const commit = JSON.parse(await readFile(path.join(home, "owned-identity-result.json")))
    assert.equal(commit.status, 0)
    assert.deepEqual(commit.identities, ["Synthetic Approved Author", "approved@example.invalid", "Synthetic Approved Author", "approved@example.invalid"])
    assert.equal(commit.global, "/dev/null")
    assert.equal(commit.system, "/dev/null")
    assert.equal(commit.inheritedSSH, null)
    assert.deepEqual(await Promise.all(files.map((file) => readFile(file))), before)
    t.diagnostic(`Actual native-adapter Git: ${commit.gitVersion}; ${linkedWorktree ? "linked" : "ordinary"} worktree, approved author and committer verified`)
    const binding = (await readRecord()).originalBinding.configuration
    assert.equal(binding.gitIdentity.status, "owner-approved")
    assert.match(binding.gitIdentity.environmentSha256, /^[a-f0-9]{64}$/)
    assert.match(binding.sources["lib/git-identity.mjs"], /^[a-f0-9]{64}$/)
    assert.equal(JSON.stringify(binding).includes("approved@example.invalid"), false)
  } })
})
test("unsafe owner Git identity files fail closed before native metadata or prompts with sanitized reasons", async (t) => {
  for (const kind of ["invalid-utf8", "git-normalized-name", "malformed", "unapproved", "unknown-field", "wrong-mode", "symlink", "control-character"]) await runFixture(t, { amendment: async ({ invoke, home, validation, invocationPath, nativeCallsPath }) => {
    const identityPath = path.join(path.dirname(validation), "owner-git-identity.json")
    const value = { version: 1, status: "owner-approved", name: "Synthetic Private Name", email: "private-name@example.invalid" }
    if (kind === "unapproved") value.status = "proposed"
    if (kind === "unknown-field") value.extra = true
    if (kind === "control-character") value.name += "\n"
    if (kind === "git-normalized-name") {
      value.name = `,${value.name},`
      await writeFile(path.join(home, "owned-identity-commit"), "Actual Git normalization characterization")
    }
    let bytes = kind === "malformed" ? "not JSON, authored private payload" : JSON.stringify(value)
    if (kind === "invalid-utf8") {
      bytes = Buffer.from(bytes)
      bytes[bytes.indexOf("Synthetic")] = 0xff
    }
    if (kind === "symlink") {
      const target = path.join(home, "owned-identity-target.json")
      await writeFile(target, bytes, { mode: 0o600 })
      await symlink(target, identityPath)
    } else {
      await writeFile(identityPath, bytes, { mode: kind === "wrong-mode" ? 0o644 : 0o600 })
      if (kind === "wrong-mode") {
        await chmod(identityPath, 0o644)
        assert.equal((await lstat(identityPath)).mode & 0o777, 0o644)
      }
    }
    const response = invoke("new")
    if (kind === "git-normalized-name" && response.status === 0) {
      const commit = JSON.parse(await readFile(path.join(home, "owned-identity-result.json")))
      assert.equal(commit.status, 0)
      assert.notEqual(commit.identities[0], value.name, "owned installed Git demonstrates silent name normalization")
    }
    assert.equal(response.status, 1)
    assert.match(response.stderr, /owner Git identity configuration is invalid or unsafe/)
    assert.doesNotMatch(response.stderr + response.stdout, /Synthetic Private Name|private-name@example|authored private payload/)
    await assert.rejects(readFile(invocationPath), { code: "ENOENT" })
    await assert.rejects(readFile(nativeCallsPath), { code: "ENOENT" })
  } })
})
test("duplicate raw Git identity members fail before native calls or state writes including escaped aliases", async (t) => {
  for (const duplicate of ["name", "email", "status", "version", "escaped-name"]) await runFixture(t, { amendment: async ({ invoke, validation, invocationPath, nativeCallsPath, recordPath }) => {
    const stateRoot = path.dirname(validation)
    const values = { version: 1, status: "owner-approved", name: "Last Synthetic Owner", email: "last-owner@example.invalid" }
    const key = duplicate === "escaped-name" ? "name" : duplicate
    const rawKey = duplicate === "escaped-name" ? '"n\\u0061me"' : JSON.stringify(key)
    const first = { name: "First Synthetic Owner", email: "first-owner@example.invalid", status: "proposed", version: 2 }[key]
    const members = [`${rawKey}: ${JSON.stringify(first)}`, ...Object.entries(values).map(([field, value]) => `${JSON.stringify(field)}: ${JSON.stringify(value)}`)]
    const bytes = `{\n${members.join(",\n")}\n}\n`
    await writeFile(path.join(stateRoot, "owner-git-identity.json"), bytes, { mode: 0o600 })
    const snapshot = async () => Promise.all((await readdir(stateRoot, { recursive: true })).sort().map(async (relative) => {
      const file = path.join(stateRoot, relative)
      const info = await lstat(file)
      return { relative, mtimeMs: info.mtimeMs, sha256: info.isFile() ? createHash("sha256").update(await readFile(file)).digest("hex") : null }
    }))
    const before = await snapshot()
    const response = invoke("new")
    assert.equal(response.status, 1, "duplicate identity members must stop before native metadata")
    assert.match(response.stderr, /owner Git identity configuration is invalid or unsafe/)
    assert.doesNotMatch(response.stdout + response.stderr, /First Synthetic Owner|Last Synthetic Owner|first-owner@example|last-owner@example/)
    await assert.rejects(readFile(nativeCallsPath), { code: "ENOENT" })
    await assert.rejects(readFile(invocationPath), { code: "ENOENT" })
    await assert.rejects(readFile(recordPath), { code: "ENOENT" })
    assert.deepEqual(await snapshot(), before, "no runtime state files or directories are written by the rejected launch")
  } })
})
test("flat Git identity JSON preserves whitespace key order escaped keys and quoted member-like value text", (t) => runFixture(t, {
  amendment: async ({ invoke, home, validation, readRecord }) => {
    const name = 'Synthetic "name": "quoted" Owner'
    const bytes = ` {\n  "email" : "quoted-owner@example.invalid",\n  "n\\u0061me" : ${JSON.stringify(name)},\n  "status" : "owner-approved",\n  "version" : 1.0\n } \n`
    await writeFile(path.join(path.dirname(validation), "owner-git-identity.json"), bytes, { mode: 0o600 })
    await writeFile(path.join(home, "owned-identity-commit"), "Actual local Git commit inside fake native adapter")
    const response = invoke("new")
    assert.equal(response.status, 0, response.stderr)
    const commit = JSON.parse(await readFile(path.join(home, "owned-identity-result.json")))
    assert.equal(commit.status, 0)
    assert.deepEqual(commit.identities, [name, "quoted-owner@example.invalid", name, "quoted-owner@example.invalid"])
    assert.equal((await readRecord()).originalBinding.configuration.gitIdentity.configurationSha256, createHash("sha256").update(bytes).digest("hex"))
  },
}))
test("validated Git identity snapshot binds the actual native environment and refuses identity or helper drift on resume", (t) => runFixture(t, {
  outcomeMode: "checkpointed",
  amendment: async ({ invoke, start, home, profile, validation, readRecord, recordPath, nativeCallsPath }) => {
    const identityPath = path.join(path.dirname(validation), "owner-git-identity.json")
    const approved = JSON.stringify({ version: 1, status: "owner-approved", name: "Original Synthetic", email: "original@example.invalid" })
    await writeFile(identityPath, approved, { mode: 0o600 })
    await writeFile(path.join(home, "owned-identity-commit"), "Actual local Git commit inside fake native adapter")
    const gate = path.join(home, "owned-preflight-hold")
    await writeFile(gate, "Hold after identity snapshot was validated")
    const pending = start("new")
    try {
      await waitForFile(path.join(home, "owned-preflight-entered"))
      await writeFile(identityPath, JSON.stringify({ version: 1, status: "owner-approved", name: "Changed Synthetic", email: "changed@example.invalid" }))
    } finally { await rm(gate, { force: true }) }
    const result = await pending
    assert.equal(result.status, 0, result.stderr)
    const commit = JSON.parse(await readFile(path.join(home, "owned-identity-result.json")))
    assert.deepEqual(commit.identities, ["Original Synthetic", "original@example.invalid", "Original Synthetic", "original@example.invalid"], "actual native commit uses the single validated snapshot, not a second file read")
    const record = await readRecord()
    assert.equal(record.originalBinding.configuration.gitIdentity.configurationSha256, createHash("sha256").update(approved).digest("hex"))
    const before = await readFile(recordPath)
    const calls = await readFile(nativeCallsPath)
    const refused = invoke("resume")
    assert.equal(refused.status, 1)
    assert.match(refused.stderr, /original configuration or source revision changed/)
    assert.deepEqual(await readFile(nativeCallsPath), calls, "identity drift stops before further native metadata or prompting")
    assert.deepEqual(await readFile(recordPath), before)
    await writeFile(identityPath, approved)
    const helper = path.join(profile, "lib", "git-identity.mjs")
    await writeFile(helper, (await readFile(helper, "utf8")) + "\n// Owned source-drift fixture.\n")
    const sourceDrift = invoke("resume")
    assert.equal(sourceDrift.status, 1)
    assert.match(sourceDrift.stderr, /original configuration or source revision changed/)
    assert.deepEqual(await readFile(nativeCallsPath), calls)
    assert.deepEqual(await readFile(recordPath), before)
  },
}))
test("effective native config must retain terminal private-path and glob hard policies", async (t) => {
  for (const change of ["remove", "override"]) await runFixture(t, { amendment: async ({ invoke, home, profile, worktree, invocationPath }) => {
    const config = JSON.parse(await readFile(path.join(profile, "config", "opencode.jsonc")))
    const policies = change === "remove" ? config.policies.filter((rule) => rule.resource !== "glob:*")
      : [...config.policies, { action: "tool.use", resource: "read:*", effect: "allow" }]
    const reference = path.join(home, "code", "cardputer-lab")
    const coordinator = path.join(reference, ".project-plans", "autonomous-engineering")
    const substitutions = { AUTONOMOUS_WORKTREE: worktree, AUTONOMOUS_REFERENCE_ROOT: reference,
      AUTONOMOUS_SHARED_DIR: path.join(coordinator, "shared"), AUTONOMOUS_REPORTS_DIR: path.join(coordinator, "reports"),
      AUTONOMOUS_REPORT_DIR: path.join(coordinator, "reports", "reliability", "agent", "synthetic-run-23") }
    const resolved = JSON.stringify({ policies }).replace(/\{env:([^}]+)\}/g, (_, key) => substitutions[key] ?? "")
    await writeFile(path.join(home, "effective-authority-drift.json"), resolved)
    const refused = invoke("new")
    assert.equal(refused.status, 1)
    assert.match(refused.stderr, /required terminal private-path\/glob hard policies/)
    await assert.rejects(readFile(invocationPath), { code: "ENOENT" })
  } })
})
test("accepted cancellation during owned native preflight prevents new and resumed prompt dispatch without rewriting checkpoints", async (t) => {
  for (const operation of ["new", "resume"]) await runFixture(t, {
    amendment: async ({ invoke, start, home, worktree, recordPath, readRecord, invocationPath }) => {
      let priorRecord, priorReport, reportPath
      if (operation === "resume") {
        const first = invoke("new")
        assert.equal(first.status, 0, first.stderr)
        reportPath = (await readRecord()).launcherReportPath
        priorRecord = await readFile(recordPath, "utf8")
        priorReport = await readFile(reportPath, "utf8")
      }
      await rm(path.join(home, "owned-prompt-sentinel"), { force: true })
      const gate = path.join(home, "owned-preflight-hold")
      await writeFile(gate, "Hold only the owned fake debug-config metadata check")
      const pending = start(operation)
      let cancellation
      try {
        await waitForFile(path.join(home, "owned-preflight-entered"))
        cancellation = invoke("cancel")
      } finally { await rm(gate, { force: true }) }
      const result = await pending
      assert.equal(cancellation.status, 0, cancellation.stderr)
      assert.equal(JSON.parse(cancellation.stdout).status, "cancellation-requested")
      await assert.rejects(lstat(path.join(home, "owned-prompt-sentinel")), { code: "ENOENT" }, "accepted preflight cancellation must prevent the next actual prompted CLI spawn")
      if (operation === "resume") {
        assert.equal(JSON.parse(await readFile(invocationPath)).runCount, 1)
        assert.equal(await readFile(recordPath, "utf8"), priorRecord, "all prior counters and independent engineering facts survive cancellation")
        assert.equal(await readFile(reportPath, "utf8"), priorReport)
      } else {
        await assert.rejects(lstat(invocationPath), { code: "ENOENT" })
        await assert.rejects(lstat(recordPath), { code: "ENOENT" })
      }
      assert.equal(result.status, 1, result.stderr)
      const stopped = JSON.parse(result.stdout)
      assert.equal(stopped.status, "cancelled-before-start")
      assert.equal(stopped.processStarted, false)
      const key = createHash("sha256").update(worktree).digest("hex")
      await assert.rejects(lstat(path.join(home, ".opencode-autonomous-locks", `${key}.json`)), { code: "ENOENT" })
    },
  })
})
test("actual prepare and refresh explicitly refuse cancellation while copying instead of acknowledging an ignored marker", async (t) => {
  for (const operation of ["prepare", "refresh"]) await runFixture(t, {
    amendment: async ({ invoke, home, profile, worktree, assignmentPath }) => {
      const runtimeRoot = path.join(home, ".local", "share", "opencode-autonomous", "reliability")
      if (operation === "prepare") await rename(runtimeRoot, `${runtimeRoot}-owned-previous-prepare`)
      const gate = path.join(home, "owned-copy-hold")
      const entered = path.join(home, "owned-copy-entered")
      const hook = path.join(home, "owned-copy-hook.mjs")
      await writeFile(gate, "Hold only an owned fixture copy")
      await writeFile(hook, `import fs from "node:fs"; import {syncBuiltinESMExports} from "node:module";
const copy = fs.promises.copyFile;
fs.promises.copyFile = async (...args) => {
  if(fs.existsSync(${JSON.stringify(gate)})) {
    fs.writeFileSync(${JSON.stringify(entered)}, "Owned copy boundary");
    const deadline=Date.now()+4000;
    while(fs.existsSync(${JSON.stringify(gate)}) && Date.now()<deadline) await new Promise(resolve=>setTimeout(resolve,10));
  }
  return copy(...args);
};
syncBuiltinESMExports();
process.argv=[process.execPath,${JSON.stringify(path.join(profile, "lib", "launcher.mjs"))},${JSON.stringify(operation)},"--lane","reliability","--worktree",${JSON.stringify(worktree)},"--assignment",${JSON.stringify(assignmentPath)}];
await import(${JSON.stringify(path.join(profile, "lib", "launcher.mjs"))});`)
      const child = spawn(process.execPath, [hook], { cwd: home, env: { HOME: home, USER: "synthetic", PATH: `${path.dirname(process.execPath)}:/usr/bin:/bin` }, stdio: ["ignore", "pipe", "pipe"] })
      let stdout = "", stderr = ""
      child.stdout.on("data", (value) => { stdout += value })
      child.stderr.on("data", (value) => { stderr += value })
      const closed = new Promise((resolve) => child.once("close", (status) => resolve(status)))
      let refused
      try {
        await waitForFile(entered)
        const key = createHash("sha256").update(worktree).digest("hex")
        const common = path.join(home, ".opencode-autonomous-locks")
        const lock = JSON.parse(await readFile(path.join(common, `${key}.json`)))
        assert.equal(lock.operation, operation)
        refused = invoke("cancel")
        await assert.rejects(lstat(path.join(common, `${key}.${lock.runToken}.cancel.json`)), { code: "ENOENT" })
      } finally { await rm(gate, { force: true }) }
      const status = await closed
      assert.equal(refused.status, 1)
      assert.match(refused.stderr, /not supported.*no cancellation accepted/)
      assert.equal(refused.stdout, "")
      assert.equal(status, 0, stderr)
      assert.equal(JSON.parse(stdout).operation, operation, "unsupported cancellation is refused, not reported as cancelling a deployment")
    },
  })
})
test("cancellation at the final dispatch boundary preserves resume state when the runner proves no process started", (t) => runFixture(t, {
  outcomeMode: "checkpointed",
  amendment: async ({ invoke, home, profile, worktree, assignmentPath, readRecord, recordPath, invocationPath }) => {
    assert.equal(invoke("new").status, 0)
    const record = await readRecord()
    const priorRecord = await readFile(recordPath, "utf8")
    const priorReport = await readFile(record.launcherReportPath, "utf8")
    const gate = path.join(home, "owned-admission-hold")
    const entered = path.join(home, "owned-admission-entered")
    const hook = path.join(home, "owned-admission-hook.mjs")
    const key = createHash("sha256").update(worktree).digest("hex")
    const lockPath = path.join(home, ".opencode-autonomous-locks", `${key}.json`)
    await rm(path.join(home, "owned-prompt-sentinel"))
    await writeFile(gate, "Hold after actual lock admission, before runner dispatch")
    await writeFile(hook, `import fs from "node:fs";import {syncBuiltinESMExports} from "node:module";
const rename=fs.promises.rename;
fs.promises.rename=async(source,target)=>{
  await rename(source,target);
  if(target===${JSON.stringify(lockPath)} && fs.existsSync(${JSON.stringify(gate)}) && JSON.parse(fs.readFileSync(target,"utf8")).state==="executing") {
    fs.writeFileSync(${JSON.stringify(entered)},"Owned final admission boundary");
    const deadline=Date.now()+4000;
    while(fs.existsSync(${JSON.stringify(gate)}) && Date.now()<deadline) await new Promise(resolve=>setTimeout(resolve,10));
  }
};syncBuiltinESMExports();
process.argv=[process.execPath,${JSON.stringify(path.join(profile, "lib", "launcher.mjs"))},"resume","--lane","reliability","--worktree",${JSON.stringify(worktree)},"--assignment",${JSON.stringify(assignmentPath)},"--session-id","ses_synthetic_run"];
await import(${JSON.stringify(path.join(profile, "lib", "launcher.mjs"))});`)
    const child = spawn(process.execPath, [hook], { cwd: home, env: { HOME: home, USER: "synthetic", PATH: `${path.dirname(process.execPath)}:/usr/bin:/bin` }, stdio: ["ignore", "pipe", "pipe"] })
    let stdout = "", stderr = ""
    child.stdout.on("data", (value) => { stdout += value })
    child.stderr.on("data", (value) => { stderr += value })
    const closed = new Promise((resolve) => child.once("close", (status) => resolve(status)))
    let cancelled
    try { await waitForFile(entered); cancelled = invoke("cancel") } finally { await rm(gate, { force: true }) }
    const status = await closed
    assert.equal(cancelled.status, 0, cancelled.stderr)
    assert.equal(JSON.parse(cancelled.stdout).status, "cancellation-requested")
    assert.equal(status, 1, stderr)
    assert.equal(JSON.parse(stdout).status, "cancelled-before-start")
    assert.equal(JSON.parse(stdout).processStarted, false)
    assert.equal(JSON.parse(await readFile(invocationPath)).runCount, 1)
    await assert.rejects(lstat(path.join(home, "owned-prompt-sentinel")), { code: "ENOENT" })
    assert.equal(await readFile(recordPath, "utf8"), priorRecord)
    assert.equal(await readFile(record.launcherReportPath, "utf8"), priorReport)
    await assert.rejects(lstat(lockPath), { code: "ENOENT" }, "positive no-spawn proof permits safe owned cleanup, not false missing-ID recovery")
  },
}))
test("new late cancellation and spawn failure leave prepared historical notes, never a false running report", async (t) => {
  for (const cause of ["cancel", "missing-binary"]) await runFixture(t, { amendment: async ({ invoke, home, profile, worktree, assignmentPath, readRecord, recordPath, invocationPath }) => {
    const gate = path.join(home, "owned-new-admission-hold")
    const entered = path.join(home, "owned-new-admission-entered")
    const hook = path.join(home, "owned-new-admission-hook.mjs")
    const key = createHash("sha256").update(worktree).digest("hex")
    const lockPath = path.join(home, ".opencode-autonomous-locks", `${key}.json`)
    const fakeBinary = path.resolve(profile, "..", "..", "bin", "opencode")
    await writeFile(gate, "Hold after NEW files exist and lock is admitted")
    await writeFile(hook, `import fs from "node:fs";import {syncBuiltinESMExports} from "node:module";
const rename=fs.promises.rename;
fs.promises.rename=async(source,target)=>{
  await rename(source,target);
  if(target===${JSON.stringify(lockPath)} && fs.existsSync(${JSON.stringify(gate)}) && JSON.parse(fs.readFileSync(target,"utf8")).state==="executing") {
    fs.writeFileSync(${JSON.stringify(entered)},"Owned NEW post-files dispatch boundary");
    const deadline=Date.now()+4000;
    while(fs.existsSync(${JSON.stringify(gate)}) && Date.now()<deadline) await new Promise(resolve=>setTimeout(resolve,10));
    if(${JSON.stringify(cause)}==="missing-binary") await rename(${JSON.stringify(fakeBinary)},${JSON.stringify(`${fakeBinary}.owned-held`)});
  }
};syncBuiltinESMExports();
process.argv=[process.execPath,${JSON.stringify(path.join(profile, "lib", "launcher.mjs"))},"new","--lane","reliability","--worktree",${JSON.stringify(worktree)},"--assignment",${JSON.stringify(assignmentPath)}];
await import(${JSON.stringify(path.join(profile, "lib", "launcher.mjs"))});`)
    const child = spawn(process.execPath, [hook], { cwd: home, env: { HOME: home, USER: "synthetic", PATH: `${path.dirname(process.execPath)}:/usr/bin:/bin` }, stdio: ["ignore", "pipe", "pipe"] })
    t.after(() => { if (child.exitCode === null) child.kill("SIGKILL") })
    let stdout = "", stderr = ""
    child.stdout.on("data", (value) => { stdout += value })
    child.stderr.on("data", (value) => { stderr += value })
    const closed = new Promise((resolve) => child.once("close", resolve))
    let initial, agentNotes, launcherNotes
    try {
      await waitForFile(entered)
      initial = await readFile(recordPath)
      const prepared = await readRecord()
      agentNotes = await readFile(prepared.agentReportPath, "utf8")
      launcherNotes = await readFile(prepared.launcherReportPath)
      if (cause === "cancel") assert.equal(invoke("cancel").status, 0)
    } finally { await rm(gate, { force: true }) }
    assert.equal(await closed, 1, stderr)
    const result = JSON.parse(stdout)
    assert.equal(result.processStarted, false)
    assert.equal(result.status, cause === "cancel" ? "cancelled-before-start" : "failed-before-start")
    await assert.rejects(readFile(invocationPath), { code: "ENOENT" })
    await assert.rejects(readFile(path.join(home, "owned-prompt-sentinel")), { code: "ENOENT" })
    const record = await readRecord()
    assert.equal(record.status, "starting")
    assert.equal(record.checkpoint.stage, "before-prompt")
    assert.equal(record.usage.completedNativeSteps, 0)
    assert.equal(record.usage.elapsedSeconds, 0)
    assert.deepEqual(await readFile(recordPath), initial)
    assert.deepEqual(await readFile(record.launcherReportPath), launcherNotes)
    assert.equal(await readFile(record.agentReportPath, "utf8"), agentNotes, "do not clobber agent notes after file creation")
    assert.doesNotMatch(agentNotes, /Status: running/)
    assert.match(agentNotes, /Initial.*prepared|prepared.*not.*started/i)
    assert.match(agentNotes, /historical|initialization/i)
    assert.ok(agentNotes.includes(record.launcherReportPath), "point to authoritative launcher execution facts")
    await assert.rejects(lstat(lockPath), { code: "ENOENT" }, "positive no-spawn proof safely releases only owned lock")
  } })
})
test("different assignment IDs and launcher clones contend on one canonical worktree before native preflight", (t) => runFixture(t, {
  holdFirst: true,
  amendment: async ({ start, invoke, home, profile, assignmentPath, invocationPath, nativeCallsPath, completionGate }) => {
    const first = start()
    await waitForFile(invocationPath)
    const alternate = path.join(home, "other-assignment.json")
    const assignment = JSON.parse(await readFile(assignmentPath))
    assignment.id = "another-approved-assignment"
    await writeFile(alternate, JSON.stringify(assignment))
    const clone = path.join(home, "launcher-clone")
    await cp(profile, clone, { recursive: true })
    const calls = await readFile(nativeCallsPath, "utf8")
    const refused = invoke("new", alternate, clone)
    assert.match(refused.stderr, /worktree.*lock.*already exists/i)
    assert.equal(await readFile(nativeCallsPath, "utf8"), calls, "contention stops before config/auth/session CLI calls")
    assert.equal(invoke("refresh").status, 1, "another launcher operation cannot replace live config while the assignment owns the worktree")
    assert.equal(invoke("cancel", alternate).status, 1, "another assignment cannot cancel the owner")
    await writeFile(completionGate, "owned normal completion")
    assert.equal((await first).status, 0)
  },
}))
test("a child's previous terminal outcome cannot release worktree ownership while its latest execution is busy", (t) => runFixture(t, {
  lifecycleMode: "busy-child", childMode: "succeeded", outcomeMode: "complete",
  amendment: async ({ invoke, readRecord, home, nativeCallsPath }) => {
    const response = invoke("new")
    const record = await readRecord()
    assert.equal(record.execution.lifecycle?.status, "RECOVERY")
    assert.equal(record.usage.activeTimeUncertain, true, "possible owned background time is not a safely paused interval")
    assert.equal(record.engineering.result, "complete", "engineering evidence is independent of execution safety")
    assert.equal(record.execution.resumeEligible, false)
    assert.equal(response.status, 1)
    const lock = JSON.parse(await readFile(record.lock.path))
    assert.equal(lock.state, "RECOVERY")
    assert.equal(path.dirname(record.lock.path), path.join(home, ".opencode-autonomous-locks"))
    const calls = await readFile(nativeCallsPath, "utf8")
    assert.equal(invoke("new").status, 1)
    assert.equal(await readFile(nativeCallsPath, "utf8"), calls)
  },
}))
test("older available background jobs and failed job metadata retain RECOVERY ownership despite a useful completion", async (t) => {
  for (const data of [[{ id: "old-shell", sessionID: "ses_synthetic_run", kind: "shell", status: "running", time: { started: 1 }, command: "SYNTHETIC_COMMAND_PAYLOAD_NOT_LOGGABLE" }], null])
    await runFixture(t, { outcomeMode: "complete", amendment: async ({ invoke, home, readRecord, nativeCallsPath }) => {
      await writeFile(path.join(home, "owned-jobs.json"), JSON.stringify({ data }))
      const response = invoke("new")
      assert.equal(response.status, 1)
      const record = await readRecord()
      assert.equal(record.engineering.result, "complete")
      assert.equal(record.execution.lifecycle.status, "RECOVERY")
      assert.equal(JSON.parse(await readFile(record.lock.path)).state, "RECOVERY")
      const calls = await readFile(nativeCallsPath, "utf8")
      assert.equal(invoke("new").status, 1)
      assert.equal(await readFile(nativeCallsPath, "utf8"), calls)
      assert.doesNotMatch(JSON.stringify(record) + response.stdout + response.stderr, /SYNTHETIC_COMMAND_PAYLOAD_NOT_LOGGABLE/)
    } })
})
test("pre-prompt discovery of resumed owned work retains a recovery lock without rewriting the safe checkpoint", (t) => runFixture(t, {
  amendment: async ({ invoke, home, readRecord, recordPath, invocationPath }) => {
    assert.equal(invoke("new").status, 0)
    const record = await readRecord()
    const bytes = await readFile(recordPath, "utf8")
    const report = await readFile(record.launcherReportPath, "utf8")
    await writeFile(path.join(home, "owned-jobs.json"), JSON.stringify({data: [{id:"older-reused-work", sessionID:"ses_synthetic_run", kind:"shell", status:"running", time:{started:1}}]}))
    const response = invoke("resume")
    assert.equal(response.status, 1)
    assert.match(response.stderr, /RECOVERY/)
    assert.equal(JSON.parse(await readFile(record.lock.path)).state, "RECOVERY")
    assert.equal(await readFile(recordPath, "utf8"), bytes)
    assert.equal(await readFile(record.launcherReportPath, "utf8"), report)
    assert.equal(JSON.parse(await readFile(invocationPath)).runCount, 1)
  },
}))
test("missing execution identity or post-run root binding never silently frees a worktree or invents a session", async (t) => {
  for (const lifecycleMode of ["missing-id", "missing-root"]) await runFixture(t, {
    lifecycleMode,
    amendment: async ({ invoke, readRecord, nativeCallsPath }) => {
      assert.equal(invoke("new").status, 1)
      const record = await readRecord()
      assert.equal(record.execution.lifecycle.status, "RECOVERY")
      assert.equal(record.execution.resumeEligible, false)
      assert.equal(JSON.parse(await readFile(record.lock.path)).state, "RECOVERY")
      if (lifecycleMode === "missing-id") assert.equal(record.sessionId, null)
      const calls = await readFile(nativeCallsPath, "utf8")
      assert.equal(invoke("new").status, 1)
      assert.equal(await readFile(nativeCallsPath, "utf8"), calls)
    },
  })
})
test("observed delegated child identities must reconcile with the complete current descendant census", async (t) => {
  for (const lifecycleMode of ["unlisted-child", "missing-child-id"]) await runFixture(t, {
    lifecycleMode, outcomeMode: "complete",
    amendment: async ({ invoke, readRecord }) => {
      assert.equal(invoke("new").status, 1)
      const record = await readRecord()
      assert.equal(record.engineering.result, "complete")
      assert.equal(record.execution.lifecycle.status, "RECOVERY")
      assert.equal(JSON.parse(await readFile(record.lock.path)).state, "RECOVERY")
      if (lifecycleMode === "unlisted-child") assert.deepEqual(record.usage.childSessionIds, ["ses_unlisted_child"])
      else assert.equal(record.usage.childIdentityUnknown, true)
    },
  })
})
test("known exhausted budgets refuse resume before any native CLI call or checkpoint rewrite", (t) => runFixture(t, {
  amendment: async ({ invoke, readRecord, recordPath, nativeCallsPath }) => {
    assert.equal(invoke("new").status, 0)
    const record = await readRecord()
    record.usage.tokens = record.resourceLimits.maxTokens
    const bytes = JSON.stringify(record)
    await writeFile(recordPath, bytes)
    const calls = await readFile(nativeCallsPath, "utf8")
    assert.equal(invoke("resume").status, 1)
    assert.equal(await readFile(nativeCallsPath, "utf8"), calls)
    assert.equal(await readFile(recordPath, "utf8"), bytes)
  },
}))
test("resume rejects original runtime-helper revision drift before native metadata or state writes", (t) => runFixture(t, {
  amendment: async ({ invoke, profile, readRecord, recordPath, nativeCallsPath }) => {
    assert.equal(invoke("new").status, 0)
    const record = await readRecord()
    const bytes = await readFile(recordPath, "utf8")
    const report = await readFile(record.launcherReportPath, "utf8")
    const calls = await readFile(nativeCallsPath, "utf8")
    const helper = path.join(profile, "lib", "runner.mjs")
    await writeFile(helper, (await readFile(helper, "utf8")) + "\n// Synthetic reviewed revision changed after first execution.\n")
    const response = invoke("resume")
    assert.equal(response.status, 1)
    assert.match(response.stderr, /original.*configuration|original.*revision/i)
    assert.equal(await readFile(recordPath, "utf8"), bytes)
    assert.equal(await readFile(record.launcherReportPath, "utf8"), report)
    assert.equal(await readFile(nativeCallsPath, "utf8"), calls)
  },
}))
test("the original effective authority projection observes the actual per-assignment native launch environment", (t) => runFixture(t, {
  grantRecord: true, gitAuthentication: true,
  amendment: async ({ invoke, home, readRecord }) => {
    const response = invoke("new")
    assert.equal(response.status, 0, response.stderr)
    const actual = JSON.parse(await readFile(path.join(home, "effective-profile-observation.json")))
    assert.equal(actual.pushCommand, "git push --no-follow-tags origin HEAD:refs/heads/test/23-synthetic-run")
    const record = await readRecord()
    assert.match(record.originalBinding.effectiveAuthoritySha256, /^[a-f0-9]{64}$/)
  },
}))
async function assertOriginalAuthenticationDrift(t, { originalIds, originalActive, changedIds, changedActive }) {
  return runFixture(t, { amendment: async ({ invoke, home, validation, readRecord, recordPath, invocationPath, nativeCallsPath }) => {
    const marker = JSON.parse(await readFile(validation))
    const nativeRows = (active, ids) => [{ id: "github-copilot", name: "GitHub Copilot", connections: [active, ...ids.filter((id) => id !== active)]
      .map((id) => ({ type: "credential", id, label: "Owned synthetic saved connection", method: "oauth" })) }]
    const metadataPath = path.join(home, "owned-auth-metadata.json")
    await writeFile(validation, JSON.stringify({ ...marker, expectedCredentialId: originalActive, approvedCredentialIds: originalIds }))
    await writeFile(metadataPath, JSON.stringify(nativeRows(originalActive, originalIds)))
    const first = invoke("new")
    assert.equal(first.status, 0, first.stderr)
    const record = await readRecord()
    assert.deepEqual(record.originalBinding.authentication, { credentialId: originalActive, approvedCredentialIds: [...originalIds].sort() })
    const bytes = await readFile(recordPath, "utf8")
    const report = await readFile(record.launcherReportPath, "utf8")
    const calls = await readFile(nativeCallsPath, "utf8")
    await writeFile(validation, JSON.stringify({ ...marker, expectedCredentialId: changedActive, approvedCredentialIds: changedIds }))
    await writeFile(metadataPath, JSON.stringify(nativeRows(changedActive, changedIds)))
    const resumed = invoke("resume")
    assert.equal(resumed.status, 1)
    assert.match(resumed.stderr, /original authentication credential binding changed/)
    assert.equal(await readFile(recordPath, "utf8"), bytes)
    assert.equal(await readFile(record.launcherReportPath, "utf8"), report)
    assert.equal(await readFile(nativeCallsPath, "utf8"), calls, "original binding drift stops before any native metadata or prompted command")
    assert.equal(JSON.parse(await readFile(invocationPath)).runCount, 1)
  } })
}

test("original active credential is immutable when the complete approved two-ID set stays identical", (t) => assertOriginalAuthenticationDrift(t, {
  originalIds: ["opaque-fixture/A", "opaque-fixture/B"], originalActive: "opaque-fixture/A",
  changedIds: ["opaque-fixture/A", "opaque-fixture/B"], changedActive: "opaque-fixture/B",
}))

test("original complete credential set is immutable when the approved active credential stays identical", (t) => assertOriginalAuthenticationDrift(t, {
  originalIds: ["opaque-fixture/A"], originalActive: "opaque-fixture/A",
  changedIds: ["opaque-fixture/A", "opaque-fixture/B"], changedActive: "opaque-fixture/A",
}))

test("legitimate new owner attestation and native reauthentication cannot replace an assignment's original active credential", (t) => runFixture(t, {
  amendment: async ({ invoke, home, validation, readRecord, recordPath, nativeCallsPath }) => {
    assert.equal(invoke("new").status, 0)
    const record = await readRecord()
    assert.deepEqual(record.originalBinding.authentication, { credentialId: "cred_synthetic_owner_confirmed", approvedCredentialIds: ["cred_synthetic_owner_confirmed"] })
    const marker = JSON.parse(await readFile(validation))
    marker.expectedCredentialId = "native-new/reauthorized:id"
    marker.approvedCredentialIds = [marker.expectedCredentialId]
    await writeFile(validation, JSON.stringify(marker))
    await writeFile(path.join(home, "owned-auth-metadata.json"), JSON.stringify([{ id: "github-copilot", name: "GitHub Copilot", connections: [
      { type: "credential", id: marker.expectedCredentialId, label: "Synthetic freshly authorized owner", method: "oauth" },
    ] }]))
    const bytes = await readFile(recordPath, "utf8")
    const report = await readFile(record.launcherReportPath, "utf8")
    const calls = await readFile(nativeCallsPath, "utf8")
    const response = invoke("resume")
    assert.equal(response.status, 1)
    assert.match(response.stderr, /original authentication credential binding changed/)
    assert.equal(await readFile(recordPath, "utf8"), bytes)
    assert.equal(await readFile(record.launcherReportPath, "utf8"), report)
    assert.equal(await readFile(nativeCallsPath, "utf8"), calls, "new owner account metadata never rebinds the existing assignment")
  },
}))
test("every resumed launch rejects incomplete changed duplicate malformed or environment auth metadata without rewriting prior results", (t) => runFixture(t, {
  amendment: async ({ invoke, home, validation, readRecord, recordPath, invocationPath }) => {
    assert.equal(invoke("new").status, 0)
    const record = await readRecord()
    const markerBytes = await readFile(validation, "utf8")
    const bytes = await readFile(recordPath, "utf8")
    const report = await readFile(record.launcherReportPath, "utf8")
    const connection = { type: "credential", id: "cred_synthetic_owner_confirmed", label: "Synthetic", method: "oauth" }
    const row = { id: "github-copilot", name: "GitHub Copilot", connections: [connection] }
    for (const rows of [[], [row, row], [null], [{ ...row, connections: [] }],
      [{ ...row, connections: [connection, connection] }], [{ ...row, connections: [connection, { ...connection, id: "new-inactive-id" }] }],
      [{ ...row, connections: [{ ...connection, status: { status: "needs_auth", message: "Synthetic owner reauthentication needed" } }] }],
      [{ ...row, connections: [{ type: "env", name: "SYNTHETIC_ENV_AUTH_NAME" }] }],
      [row, { id: "unexpected-provider", name: "Synthetic other integration", connections: [connection] }],
    ]) {
      await writeFile(path.join(home, "owned-auth-metadata.json"), JSON.stringify(rows))
      const response = invoke("resume")
      assert.equal(response.status, 1)
      assert.equal(await readFile(recordPath, "utf8"), bytes)
      assert.equal(await readFile(record.launcherReportPath, "utf8"), report)
      assert.equal(await readFile(validation, "utf8"), markerBytes, "launcher only reads owner attestation")
      assert.equal(JSON.parse(await readFile(invocationPath)).runCount, 1)
      assert.doesNotMatch(response.stdout + response.stderr, /new-inactive-id|SYNTHETIC_ENV_AUTH_NAME/)
    }
  },
}))
test("original config instructions agreement and policy helper digests survive today's matching source/deployment refresh", (t) => runFixture(t, {
  amendment: async ({ invoke, home, profile, readRecord, recordPath, nativeCallsPath }) => {
    assert.equal(invoke("new").status, 0)
    const record = await readRecord()
    const manifestPath = path.join(home, ".local", "share", "opencode-autonomous", "reliability", "state", "opencode", "deployment.json")
    const manifestBytes = await readFile(manifestPath)
    const original = JSON.parse(manifestBytes)
    const snapshots = [path.join(profile, "config", "opencode.jsonc"), path.join(profile, "config", "AGENTS.md"),
      path.join(home, "code", "cardputer-lab", "CLAUDE.md"), ...["launcher.mjs", "preflight.mjs", "execution-state.mjs", "publication.mjs", "worktree-lock.mjs", "lifecycle.mjs", "authority-binding.mjs", "publication-gitleaks.toml"].map((name) => path.join(profile, "lib", name)), path.join(profile, "launch.zsh")]
    const recordBytes = await readFile(recordPath, "utf8")
    const reportBytes = await readFile(record.launcherReportPath, "utf8")
    const calls = await readFile(nativeCallsPath, "utf8")
    for (const source of snapshots) {
      const before = await readFile(source)
      const manifest = structuredClone(original)
      const change = source.endsWith("opencode.jsonc") ? Buffer.from(JSON.stringify({ ...JSON.parse(before), commands: { "inert-revised": { template: "Synthetic owner-reviewed changed command" } } }))
        : Buffer.concat([before, Buffer.from(source.endsWith(".md") ? "\nSynthetic reviewed instruction revision.\n" : source.endsWith(".toml") || source.endsWith(".zsh") ? "\n# Synthetic revision\n" : "\n// Synthetic revision\n")])
      await writeFile(source, change)
      const name = path.basename(source)
      if (manifest.files[name]) {
        await writeFile(manifest.files[name].deployed, change)
        manifest.files[name].sha256 = createHash("sha256").update(change).digest("hex")
      }
      if (name === "CLAUDE.md") manifest.externalInstructions[0].sha256 = createHash("sha256").update(change).digest("hex")
      await writeFile(manifestPath, JSON.stringify(manifest))
      const response = invoke("resume")
      assert.equal(response.status, 1, source)
      assert.match(response.stderr, /original configuration.*changed/, source)
      assert.equal(await readFile(recordPath, "utf8"), recordBytes)
      assert.equal(await readFile(record.launcherReportPath, "utf8"), reportBytes)
      assert.equal(await readFile(nativeCallsPath, "utf8"), calls)
      await writeFile(source, before)
      if (original.files[name]) await writeFile(original.files[name].deployed, before)
      await writeFile(manifestPath, manifestBytes)
    }
    assert.equal(invoke("resume").status, 0, "unchanged original authority still resumes normally")
  },
}))
test("effective provider command policy order and permission drift refuse resume without changing saved evidence", (t) => runFixture(t, {
  amendment: async ({ invoke, home, profile, readRecord, recordPath }) => {
    assert.equal(invoke("new").status, 0)
    const record = await readRecord()
    const config = JSON.parse(await readFile(path.join(profile, "config", "opencode.jsonc")))
    const bytes = await readFile(recordPath, "utf8")
    const report = await readFile(record.launcherReportPath, "utf8")
    for (const patch of [
      { providers: { "unapproved-provider": { enabled: true } } }, { integrations: { "unapproved-integration": {} } },
      { commands: { changed: { template: "Synthetic changed command" } } },
      // Reorder authority-bearing provider policies without first violating
      // the separately verified mandatory terminal privacy block.
      { policies: [config.policies[1], config.policies[0], ...config.policies.slice(2)] }, { permissions: [{ action: "*", resource: "*", effect: "allow" }] },
    ]) {
      // Resolve env-bearing rules exactly as the owned native adapter does.
      const substitutions = { AUTONOMOUS_WORKTREE: record.worktree, AUTONOMOUS_REFERENCE_ROOT: path.join(home, "code", "cardputer-lab"),
        AUTONOMOUS_SHARED_DIR: path.join(home, "code", "cardputer-lab", ".project-plans", "autonomous-engineering", "shared"),
        AUTONOMOUS_REPORTS_DIR: path.join(home, "code", "cardputer-lab", ".project-plans", "autonomous-engineering", "reports"),
        AUTONOMOUS_REPORT_DIR: path.dirname(record.agentReportPath) }
      const resolved = JSON.stringify(patch).replace(/\{env:([^}]+)\}/g, (_, key) => substitutions[key] ?? "")
      await writeFile(path.join(home, "effective-authority-drift.json"), resolved)
      const response = invoke("resume")
      assert.equal(response.status, 1)
      assert.match(response.stderr, /original effective configuration authority changed/)
      assert.equal(await readFile(recordPath, "utf8"), bytes)
      assert.equal(await readFile(record.launcherReportPath, "utf8"), report)
    }
  },
}))
test("optional unknown estimated cost without a ceiling permits checkpoint and guarded resume", (t) => runFixture(t, {
  unknownCost: true,
  resources: { maxNativeSteps: 32, maxSubagents: 0, maxMinutes: 5, maxTokens: 1000, maxEstimatedCostUsd: null },
  amendment: async ({ invoke, readRecord }) => {
    const first = invoke("new")
    assert.equal(first.status, 0, first.stderr)
    assert.equal(JSON.parse(first.stdout).status, "checkpointed")
    assert.equal((await readRecord()).usage.estimatedCostUsd, null, "unknown is not zero or a missing budget")
    const resumed = invoke("resume")
    assert.equal(resumed.status, 0, resumed.stderr)
    assert.equal((await readRecord()).usage.primaryObservedSteps, 2)
  },
}))
test("delegated work keeps cumulative primary steps and resumes with unknown child steps without counting reuse twice", (t) => runFixture(t, {
  childMode: "succeeded",
  amendment: async ({ invoke, readRecord }) => {
    const first = invoke("new")
    assert.equal(first.status, 0, first.stderr)
    const record = await readRecord()
    assert.equal(record.status, "checkpointed")
    assert.equal(record.usage.primaryObservedSteps, 1)
    assert.equal(record.usage.childNativeSteps, null)
    assert.equal(record.usage.tokens, 27)
    assert.equal(record.usage.estimatedCostUsd, 0.03)
    assert.equal(invoke("resume").status, 0)
    const resumed = await readRecord()
    assert.equal(resumed.usage.primaryObservedSteps, 2)
    assert.equal(resumed.usage.children, 1, "reusing a child is not another session or a work cap")
    assert.deepEqual(resumed.usage.childSessionIds, ["ses_child"])
    assert.equal(resumed.usage.tokens, 48, "cumulative child estimates are not added a second time")
  },
}))
test("guarded resume charges cumulative active time but not a safely paused day", (t) => runFixture(t, {
  amendment: async ({ invoke, readRecord, recordPath }) => {
    assert.equal(invoke("new").status, 0)
    const record = await readRecord()
    record.assignmentStartedAt = new Date(Date.now() - 86_400_000).toISOString()
    record.usage.elapsedSeconds = 12.25
    await writeFile(recordPath, JSON.stringify(record))
    const resumed = invoke("resume")
    assert.equal(resumed.status, 0, resumed.stderr)
    const elapsed = (await readRecord()).usage.elapsedSeconds
    assert.ok(elapsed >= 12.25 && elapsed < 15, `active seconds: ${elapsed}`)
  },
}))
test("verified delegated completion survives an estimated-cost overrun without granting further execution", (t) => runFixture(t, {
  childMode: "succeeded", outcomeMode: "complete",
  resources: { maxNativeSteps: 32, maxSubagents: 1, maxMinutes: 5, maxTokens: 1000, maxEstimatedCostUsd: 0.025 },
  amendment: async ({ invoke, readRecord }) => {
    const first = invoke("new")
    assert.equal(first.status, 0, first.stderr)
    const record = await readRecord()
    assert.equal(record.status, "completed")
    assert.equal(record.engineering.result, "complete")
    assert.equal(record.verification.status, "agent-reported-verified")
    assert.equal(record.verification.independentQA, "not-established")
    assert.equal(record.accounting.budgetStatus, "exhausted")
    assert.ok(record.accounting.overruns.includes("estimated-cost"))
    assert.equal(record.execution.resumeEligible, false)
    assert.equal(invoke("resume").status, 1)
    assert.equal((await readRecord()).engineering.result, "complete")
  },
}))
test("new execution and resume fail closed on legacy semantics without migrating counters", (t) => runFixture(t, {
  amendment: async ({ invoke, readRecord, recordPath, assignmentPath, invocationPath }) => {
    const bytes = await readFile(assignmentPath)
    const legacy = JSON.parse(bytes)
    delete legacy.executionVersion
    await writeFile(assignmentPath, JSON.stringify(legacy))
    const refused = invoke("new")
    assert.equal(refused.status, 1)
    assert.match(refused.stderr, /execution version.*2|execution semantics.*incompatible/)
    await assert.rejects(lstat(invocationPath), { code: "ENOENT" })
    await writeFile(assignmentPath, bytes)
    assert.equal(invoke("new").status, 0)
    const record = await readRecord()
    assert.equal(record.version, 2)
    record.version = 1
    const oldBytes = JSON.stringify(record)
    await writeFile(recordPath, oldBytes)
    assert.equal(invoke("resume").status, 1)
    assert.equal(await readFile(recordPath, "utf8"), oldBytes)
    assert.equal(JSON.parse(await readFile(invocationPath)).runCount, 1)
  },
}))
test("unknown cost is informational without a ceiling and a separate authority blocker with one in every report", async (t) => {
  for (const ceiling of [undefined, null, 1]) await runFixture(t, {
    outcomeMode: "complete", unknownCost: true,
    resources: { maxNativeSteps: 32, maxSubagents: 0, maxMinutes: 5, maxTokens: 1000, ...(ceiling === undefined ? {} : { maxEstimatedCostUsd: ceiling }) },
    amendment: async ({ invoke, readRecord }) => {
      const response = invoke("new")
      assert.equal(response.status, 0, response.stderr)
      const record = await readRecord()
      const report = JSON.parse(await readFile(record.launcherReportPath))
      for (const result of [record, report, JSON.parse(response.stdout)]) {
        assert.equal(result.engineering.result, "complete")
        assert.equal(result.usage.estimatedCostUsd, null)
        assert.equal(result.accounting.budgetStatus, ceiling == null ? "within-limits" : "uncertain")
        assert.deepEqual(result.accounting.blockers, ceiling == null ? [] : ["estimated-cost-usage-unknown"])
        assert.equal(result.verification.independentQA, "not-established")
        assert.equal(result.execution.automaticAcceptanceEligible, false)
      }
    },
  })
})
test("physical validation pending preserves implementation completion without claiming verified acceptance", (t) => runFixture(t, {
  outcomeMode: "hardware",
  amendment: async ({ invoke, readRecord }) => {
    const response = invoke("new")
    assert.equal(response.status, 0, response.stderr)
    const record = await readRecord()
    assert.equal(record.engineering.result, "complete")
    assert.equal(record.verification.status, "physical-pending")
    assert.equal(record.status, "verification-pending")
    assert.deepEqual(record.hardwareValidationQueue, ["Owner physical validation pending"])
    assert.equal(record.execution.automaticAcceptanceEligible, false)
  },
}))
test("authorization violations retain useful results but forbid acceptance and further execution", (t) => runFixture(t, {
  outcomeMode: "authorization", grantRecord: true,
  amendment: async ({ invoke, readRecord }) => {
    const response = invoke("new")
    assert.equal(response.status, 1)
    const record = await readRecord()
    assert.equal(record.engineering.result, "complete")
    assert.equal(record.authorization.status, "violation")
    assert.equal(record.status, "error")
    assert.equal(record.execution.resumeEligible, false)
    assert.equal(record.execution.automaticAcceptanceEligible, false)
    assert.equal(record.publicationAvailability, "blocked")
  },
}))
test("missing optional child cost does not erase known child tokens or block safe resume", (t) => runFixture(t, {
  childMode: "cost-unknown",
  resources: { maxNativeSteps: 32, maxSubagents: 1, maxMinutes: 5, maxTokens: 1000 },
  amendment: async ({ invoke, readRecord }) => {
    const first = invoke("new")
    assert.equal(first.status, 0, first.stderr)
    const record = await readRecord()
    assert.equal(record.usage.childTokens, 6)
    assert.equal(record.usage.tokens, 27)
    assert.equal(record.usage.estimatedCostUsd, null)
    assert.equal(record.accounting.budgetStatus, "within-limits")
    assert.equal(invoke("resume").status, 0)
    assert.equal((await readRecord()).usage.primaryObservedSteps, 2)
  },
}))
test("an unresolved crash interval cannot masquerade as safely paused time or reset known lower bounds", (t) => runFixture(t, {
  amendment: async ({ invoke, readRecord, recordPath, invocationPath }) => {
    assert.equal(invoke("new").status, 0)
    const record = await readRecord()
    record.execution.phase = "running"
    record.usage.elapsedSeconds = 12.25
    const bytes = JSON.stringify(record)
    await writeFile(recordPath, bytes)
    const response = invoke("resume")
    assert.equal(response.status, 1)
    assert.match(response.stderr, /active.*interval.*unknown|owner recovery/)
    assert.equal(await readFile(recordPath, "utf8"), bytes, "uncertain interval remains uncertain, known usage is preserved")
    assert.equal(JSON.parse(await readFile(invocationPath)).runCount, 1)
  },
}))
test("a previous execution outcome cannot masquerade as fresh resumed completion", (t) => runFixture(t, {
  outcomeMode: "checkpointed",
  amendment: async ({ invoke, readRecord }) => {
    assert.equal(invoke("new").status, 0)
    const before = await readRecord()
    const response = invoke("resume")
    assert.equal(response.status, 1)
    const after = await readRecord()
    assert.notEqual(after.execution.id, before.execution.id)
    assert.equal(after.status, "error")
    assert.equal(after.engineering.result, "partial")
    assert.equal(after.engineering.evidenceStatus, "invalid")
    assert.deepEqual(after.acceptanceCriteriaEvidence, [])
    assert.equal(after.execution.resumeEligible, false)
  },
}))
test("missing fresh outcome preserves partial progress without reusing earlier acceptance claims", (t) => runFixture(t, {
  outcomeMode: "checkpointed",
  amendment: async ({ invoke, readRecord }) => {
    assert.equal(invoke("new").status, 0)
    const record = await readRecord()
    await rm(path.join(path.dirname(record.agentReportPath), "outcome.json"))
    assert.equal(invoke("resume").status, 0)
    const after = await readRecord()
    assert.equal(after.engineering.result, "partial")
    assert.equal(after.engineering.evidenceStatus, "missing")
    assert.equal(after.verification.status, "incomplete")
    assert.deepEqual(after.engineering.acceptanceCriteriaEvidence, [])
    assert.equal(after.usage.primaryObservedSteps, 2)
  },
}))
test("stale work bindings and missing acceptance evidence never claim verified completion", async (t) => {
  for (const outcomeMode of ["stale-work", "missing-evidence"]) await runFixture(t, {
    outcomeMode,
    amendment: async ({ invoke, readRecord }) => {
      assert.equal(invoke("new").status, 1)
      const record = await readRecord()
      assert.equal(record.engineering.result, "partial")
      assert.equal(record.verification.status, "invalid-evidence")
      assert.equal(record.execution.automaticAcceptanceEligible, false)
    },
  })
})
test("completed verification refuses untracked relevant work even when same-path mutation leaves its fingerprint unchanged", async (t) => {
  for (const outcomeMode of ["untracked-mutated", "untracked-unchanged"]) await runFixture(t, {
    outcomeMode,
    amendment: async ({ invoke, readRecord, worktree }) => {
      const response = invoke("new")
      const record = await readRecord()
      const reportDirectory = path.dirname(record.agentReportPath)
      const trace = JSON.parse(await readFile(path.join(reportDirectory, "work-binding-trace.json")))
      assert.deepEqual(trace.map((entry) => entry.event), outcomeMode === "untracked-mutated"
        ? ["untracked-created", "outcome-written", "untracked-mutated"] : ["untracked-created", "outcome-written"])
      const proof = trace[1]
      const outcomeBytes = await readFile(path.join(reportDirectory, "outcome.json"))
      assert.equal(createHash("sha256").update(outcomeBytes).digest("hex"), proof.outcomeSha256, "the outcome file was never rewritten after proof")
      assert.equal(proof.executionId, record.execution.id, "proof belongs to this same execution")
      assert.deepEqual(JSON.parse(outcomeBytes).workBinding, proof.workBinding)
      const git = (args) => execFileSync("git", args, { cwd: worktree, encoding: "utf8" }).trim()
      assert.deepEqual(proof.workBinding, {
        head: git(["rev-parse", "HEAD"]),
        diffSha256: createHash("sha256").update(git(["diff", "--binary", "HEAD", "--"])).digest("hex"),
        statusSha256: createHash("sha256").update(git(["status", "--porcelain", "--untracked-files=all"])).digest("hex"),
      }, "the old HEAD/tracked-diff/status fingerprint cannot detect untracked content mutation")
      if (outcomeMode === "untracked-mutated") assert.notEqual(trace[0].contentSha256, trace[2].contentSha256)
      assert.equal(response.status, 1, "unbound untracked work cannot establish completed verification")
      assert.equal(record.engineering.result, "partial")
      assert.equal(record.engineering.evidenceStatus, "invalid")
      assert.equal(record.verification.status, "invalid-evidence")
      assert.equal(record.execution.resumeEligible, false)
      assert.equal(record.execution.automaticAcceptanceEligible, false)
      assert.equal(record.usage.primaryObservedSteps, 1)
    },
  })
})
test("known cooperative child-count overrun retains observed identities and completed engineering work", (t) => runFixture(t, {
  childMode: "succeeded", outcomeMode: "complete",
  resources: { maxNativeSteps: 32, maxSubagents: 0, maxMinutes: 5, maxTokens: 1000 },
  amendment: async ({ invoke, readRecord }) => {
    assert.equal(invoke("new").status, 0)
    const record = await readRecord()
    assert.deepEqual(record.usage.childSessionIds, ["ses_child"])
    assert.equal(record.usage.children, 1)
    assert.ok(record.accounting.overruns.includes("child-session"))
    assert.equal(record.engineering.result, "complete")
    assert.equal(record.execution.resumeEligible, false)
  },
}))
test("failed execution preserves partial engineering evidence and unknown consumption separately", (t) => runFixture(t, {
  outcomeMode: "failure",
  amendment: async ({ invoke, readRecord }) => {
    assert.equal(invoke("new").status, 1)
    const record = await readRecord()
    assert.equal(record.engineering.result, "partial")
    assert.equal(record.engineering.evidenceStatus, "current")
    assert.equal(record.verification.status, "incomplete")
    assert.equal(record.execution.exitCode, 1)
    assert.equal(record.execution.nativeStopReason, "process-failed")
    assert.equal(record.usage.primaryObservedSteps, 1)
    assert.equal(record.usage.nativeSteps, null)
    assert.equal(record.usage.tokens, null)
    assert.equal(record.usage.observedTokensLowerBound, 21)
    assert.equal(record.execution.resumeEligible, false)
    assert.equal(record.execution.lifecycle.status, "RECOVERY")
    assert.equal(JSON.parse(await readFile(record.lock.path)).state, "RECOVERY")
  },
}))
test("cached summary cannot override independent authorization evidence or execution blockers on resume", (t) => runFixture(t, {
  amendment: async ({ invoke, readRecord, recordPath, invocationPath }) => {
    assert.equal(invoke("new").status, 0)
    const record = await readRecord()
    for (const patch of [
      { authorization: { status: "violation", findings: ["Synthetic violation"] } },
      { engineering: { ...record.engineering, evidenceStatus: "invalid" } },
      { execution: { ...record.execution, resumeEligible: false } },
      { execution: { ...record.execution, lifecycle: { ...record.execution.lifecycle, status: "RECOVERY" }, resumeEligible: true } },
      { execution: { ...record.execution, agentOutcome: "no-independent-work", resumeEligible: true } },
      { engineering: { ...record.engineering, result: "complete" }, execution: { ...record.execution, resumeEligible: true } },
      { usage: { ...record.usage, childIdentityUnknown: true }, execution: { ...record.execution, resumeEligible: true } },
    ]) {
      const bytes = JSON.stringify({ ...record, ...patch, status: "checkpointed" })
      await writeFile(recordPath, bytes)
      const response = invoke("resume")
      assert.equal(response.status, 1)
      assert.match(response.stderr, /independent.*facts|not.*resumable|authorization.*unverified/)
      assert.equal(await readFile(recordPath, "utf8"), bytes)
      assert.equal(JSON.parse(await readFile(invocationPath)).runCount, 1)
    }
  },
}))
test("missing optional Session.Info totals do not erase a concluded primary event ledger", (t) => runFixture(t, {
  outcomeMode: "session-telemetry-missing", childMode: "succeeded",
  amendment: async ({ invoke, readRecord }) => {
    // No agent outcome is needed to retain known accounting observations.
    const first = invoke("new")
    const record = await readRecord()
    assert.equal(record.accounting.budgetStatus, "within-limits")
    assert.equal(record.usage.tokens, 27)
    assert.equal(record.usage.estimatedCostUsd, 0.03)
    assert.equal(record.status, "checkpointed")
    const response = invoke("resume")
    assert.equal(response.status, 0, response.stderr)
    assert.equal((await readRecord()).usage.tokens, 48)
    assert.equal(first.status, 0, first.stderr)
  },
}))
test("cumulative child identities cannot disappear and regain cooperative budget", (t) => runFixture(t, {
  childMode: "disappears",
  amendment: async ({ invoke, readRecord }) => {
    assert.equal(invoke("new").status, 0)
    const response = invoke("resume")
    assert.equal(response.status, 1, "missing prior child accounting cannot invent zero additional usage")
    const record = await readRecord()
    assert.deepEqual(record.usage.childSessionIds, ["ses_child"])
    assert.equal(record.usage.children, null, "missing previously owned child makes enumeration incomplete")
    assert.equal(record.usage.childNativeSteps, null)
    assert.equal(record.accounting.budgetStatus, "uncertain")
    assert.equal(record.execution.resumeEligible, false)
  },
}))
test("successful delegated work is complete despite unknown child steps when authorized budgets are safe", (t) => runFixture(t, {
  childMode: "succeeded", outcomeMode: "complete",
  amendment: async ({ invoke, readRecord }) => {
    const response = invoke("new")
    assert.equal(response.status, 0, response.stderr)
    const record = await readRecord()
    assert.equal(record.status, "completed")
    assert.equal(record.engineering.result, "complete")
    assert.equal(record.verification.status, "agent-reported-verified")
    assert.equal(record.usage.childNativeSteps, null)
    assert.equal(record.accounting.measurementStatus, "unknown")
    assert.equal(record.accounting.budgetStatus, "within-limits")
    assert.equal(record.authorization.status, "preflight-validated")
    assert.equal(record.verification.independentQA, "not-established")
  },
}))
test("legacy approved cost fields and nonpositive or nonfinite estimated ceilings fail before prompting", (t) => runFixture(t, {
  amendment: async ({ invoke, assignmentPath, invocationPath }) => {
    const bytes = await readFile(assignmentPath)
    const assignment = JSON.parse(bytes)
    const { maxEstimatedCostUsd, ...base } = assignment.resources
    for (const resource of [{ ...base, maxCostUsd: 1 }, ...[0, -1, "1", false, {}].map((maxEstimatedCostUsd) => ({ ...base, maxEstimatedCostUsd }))]) {
      await writeFile(assignmentPath, JSON.stringify({ ...assignment, resources: resource }))
      const response = invoke("new")
      assert.equal(response.status, 1)
      assert.match(response.stderr, /legacy maxCostUsd|finite positive ceiling/)
      await assert.rejects(lstat(invocationPath), { code: "ENOENT" })
    }
    await writeFile(assignmentPath, JSON.stringify(assignment).replace('"maxEstimatedCostUsd":1', '"maxEstimatedCostUsd":1e999'))
    assert.match(invoke("new").stderr, /finite positive ceiling/)
    await writeFile(assignmentPath, bytes)
  },
}))
test("incomplete child telemetry preserves observed lower bounds instead of discarding a known overrun", (t) => runFixture(t, {
  childMode: "paged", outcomeMode: "complete",
  resources: { maxNativeSteps: 32, maxSubagents: 0, maxMinutes: 5, maxTokens: 25 },
  amendment: async ({ invoke, readRecord }) => {
    assert.equal(invoke("new").status, 1)
    const record = await readRecord()
    assert.deepEqual(record.usage.childSessionIds, ["ses_child"])
    assert.equal(record.usage.children, null, "a partial page is a lower bound, not an exact count")
    assert.equal(record.usage.observedChildTokensLowerBound, 6)
    assert.equal(record.usage.observedChildCostUsdLowerBound, 0.02)
    assert.equal(record.usage.tokens, null)
    assert.ok(record.accounting.overruns.includes("token"))
    assert.ok(record.accounting.overruns.includes("child-session"))
    assert.equal(record.accounting.budgetStatus, "exhausted")
    assert.equal(record.execution.resumeEligible, false)
    assert.equal(record.execution.lifecycle.status, "RECOVERY")
  },
}))
test("malformed run streams cannot regain budget or resume through later complete native session metadata", async (t) => {
  for (const outcomeMode of ["malformed-checkpoint", "malformed-complete", "malformed-final"]) await runFixture(t, {
    outcomeMode, childMode: "succeeded",
    resources: { maxNativeSteps: 32, maxSubagents: 1, maxMinutes: 5, maxTokens: 1000 },
    amendment: async ({ invoke, readRecord, recordPath, nativeCallsPath }) => {
      const response = invoke("new")
      assert.equal(response.error, undefined)
      const record = await readRecord()
      assert.equal(record.execution.nativeStopReason, "event-stream-invalid")
      assert.notEqual(record.execution.exitCode, 0)
      assert.equal(record.usage.accountingStatus, "incomplete")
      assert.equal(record.usage.nativeSteps, null)
      assert.equal(record.usage.tokens, null)
      assert.equal(record.usage.estimatedCostUsd, null)
      assert.equal(record.usage.primaryObservedSteps, 1)
      assert.equal(record.usage.observedTokensLowerBound, 21)
      assert.equal(record.usage.observedCostUsdLowerBound, 0.01)
      assert.equal(record.usage.parentTokens, 21, "later known Session.Info totals cannot repair the corrupt stream ledger")
      assert.equal(record.usage.childTokens, 6)
      assert.equal(record.usage.childNativeSteps, null)
      assert.equal(record.accounting.budgetStatus, "uncertain")
      assert.ok(record.accounting.blockers.includes("primary-step-usage-unknown"))
      assert.ok(record.accounting.blockers.includes("token-usage-unknown"))
      assert.equal(record.accounting.blockers.some((reason) => /child-step|estimated-cost/.test(reason)), false,
        "unknown optional child steps and cost without a ceiling are not the blockers")
      assert.equal(record.engineering.result, outcomeMode === "malformed-complete" ? "complete" : "partial")
      assert.equal(record.engineering.evidenceStatus, "current")
      assert.equal(record.execution.resumeEligible, false)
      assert.equal(record.execution.automaticAcceptanceEligible, false)
      assert.equal(record.verification.independentQA, "not-established")
      assert.ok(record.usage.elapsedSeconds > 0)
      const savedRecord = await readFile(recordPath, "utf8")
      const savedReport = await readFile(record.launcherReportPath, "utf8")
      const nativeCallsBefore = await readFile(nativeCallsPath, "utf8")
      assert.equal(invoke("resume").status, 1)
      assert.equal(await readFile(nativeCallsPath, "utf8"), nativeCallsBefore)
      assert.equal(await readFile(recordPath, "utf8"), savedRecord)
      assert.equal(await readFile(record.launcherReportPath, "utf8"), savedReport)
      assert.doesNotMatch(response.stdout + response.stderr, /synthetic_corrupt/)
    },
  })
})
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
