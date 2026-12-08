import assert from "node:assert/strict"
import test from "node:test"
import { createHash } from "node:crypto"
import { execFileSync, spawnSync } from "node:child_process"
import { chmod, mkdir, mkdtemp, readFile, writeFile, rm, realpath } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { validatePushAuthority, validatePushTarget, selectOutgoingCommits, scanOutgoingHistory, validatePublicationEvidence, summarizeCI, preparePublication, publicationLaunchContext } from "../lib/publication.mjs"

test("absent or disabled per-assignment push authority remains local-only", () => {
  assert.deepEqual(validatePushAuthority({}), { authority: null, sha256: null, command: null })
  assert.deepEqual(validatePushAuthority({ pushAuthority: { enabled: false } }), { authority: null, sha256: null, command: null })
})

const approved = {
  status: "approved", branch: "feat/17-fixture", worktree: "/owned/fixture", issue: { ownerApproved: true, repository: "example/fixture" },
  pushAuthority: { enabled: true, repository: "example/fixture", remote: "origin", branch: "feat/17-fixture", expectedEffects: ["ordinary feature branch update; no deployment"], expectedCI: [{ workflow: "ci.yml", event: "push", triggersOnPush: false, required: true }] },
}

test("only an explicit matching feature-push grant yields exact authority and command", () => {
  const result = validatePushAuthority(approved)
  assert.deepEqual(result.authority, approved.pushAuthority)
  assert.equal(result.sha256, createHash("sha256").update(JSON.stringify(approved.pushAuthority)).digest("hex"))
  assert.equal(result.command, "git push --no-follow-tags origin HEAD:refs/heads/feat/17-fixture")
  for (const changes of [{ branch: "main" }, { repository: "other/fixture" }, { remote: "--all" }, { enabled: "yes" }, { extraGrant: true }]) {
    assert.throws(() => validatePushAuthority({ ...approved, pushAuthority: { ...approved.pushAuthority, ...changes } }), /push authority/)
  }
  assert.throws(() => validatePushAuthority({ ...approved, status: "proposed" }), /push authority/)
})

test("every actual push URL and ref effect must match without exposing URL userinfo", () => {
  const target = { worktree: approved.worktree, branch: approved.branch, pushUrls: ["https://github.com/example/fixture.git", "git@github.com:example/fixture.git"], pushRefspecs: [], mirror: false, followTags: false }
  assert.deepEqual(validatePushTarget(approved, target), { repository: "example/fixture", pushUrlCount: 2, refspec: "HEAD:refs/heads/feat/17-fixture", followTags: false, mirror: false })
  for (const change of [{ pushUrls: [] }, { pushUrls: [...target.pushUrls, "https://github.com/other/fixture.git"] }, { pushUrls: ["https://synthetic-user:SYNTHETIC_URL_SECRET@github.com/example/fixture.git"] }, { mirror: true }, { followTags: true }, { pushRefspecs: ["refs/heads/*:refs/heads/*"] }, { branch: "main" }, { worktree: "/other" }]) {
    assert.throws(() => validatePushTarget(approved, { ...target, ...change }), (error) => /push target/.test(error.message) && !error.message.includes("SYNTHETIC_URL_SECRET"))
  }
})

async function scratchHistory(t, { secret = false } = {}) {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), "autonomous-outgoing-history-")))
  t.after(() => rm(root, { recursive: true, force: true }))
  const env = { HOME: root, PATH: "/usr/bin:/bin", GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_SYSTEM: "/dev/null", GIT_TERMINAL_PROMPT: "0" }
  const git = (args) => execFileSync("git", args, { cwd: root, env, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim()
  git(["init", "--quiet", "-b", "main"])
  const commit = (message) => { git(["add", "."]); git(["-c", "user.name=Synthetic", "-c", "user.email=synthetic@example.invalid", "commit", "--quiet", "-m", message]); return git(["rev-parse", "HEAD"]) }
  await writeFile(path.join(root, "assignment.txt"), "public base\n")
  const base = commit("test: owned base")
  // Assemble authored synthetic canaries; runtime bytes and negative checks stay unchanged.
  await writeFile(path.join(root, "assignment.txt"), secret ? ["github_t", "oken=ghp", "_4e83d91", "f67c2a05", "b98e731f", "09c684db", "215ae\n"].join("") : "public assignment addition\n")
  const added = commit("test: owned assignment addition")
  await writeFile(path.join(root, "assignment.txt"), "public final tree\n")
  const head = commit("test: owned assignment removal")
  const isAncestor = (a, b) => spawnSync("git", ["merge-base", "--is-ancestor", a, b], { cwd: root, env, stdio: "ignore" }).status === 0
  const listCommits = (range) => git(["rev-list", "--reverse", range]).split("\n").filter(Boolean)
  return { root, env, git, base, added, head, isAncestor, listCommits, destinationCount: 1 }
}

const verifiedRemoteState = (featureTip, publishedTips = [], count = 1) => ({ verified: true, featureTip,
  destinations: Array.from({ length: count }, () => ({ verified: true, featureTip, publishedTips })) })

test("outgoing history uses verified feature ancestry or conservatively includes unpublished base history", async (t) => {
  const h = await scratchHistory(t)
  const existing = selectOutgoingCommits({ ...h, remoteState: verifiedRemoteState(h.base) })
  assert.deepEqual(existing.commits, [h.added, h.head])
  assert.equal(existing.range, `${h.base}..${h.head}`)
  const absentUnpublished = selectOutgoingCommits({ ...h, remoteState: verifiedRemoteState(null) })
  assert.deepEqual(absentUnpublished.commits, [h.base, h.added, h.head])
  const absentPublished = selectOutgoingCommits({ ...h, remoteState: verifiedRemoteState(null, [h.base]) })
  assert.deepEqual(absentPublished.commits, [h.added, h.head])
  assert.throws(() => selectOutgoingCommits({ ...h, remoteState: { ...verifiedRemoteState(null), verified: false } }), /outgoing history/)
  assert.throws(() => selectOutgoingCommits({ ...h, isAncestor: () => false, remoteState: verifiedRemoteState(h.added) }), /outgoing history/)
  assert.throws(() => selectOutgoingCommits({ ...h, remoteState: verifiedRemoteState(h.head) }), /outgoing history/)
})

test("local outgoing-history scan catches an introduced-then-deleted synthetic secret", async (t) => {
  const bad = await scratchHistory(t, { secret: true })
  const range = selectOutgoingCommits({ ...bad, remoteState: verifiedRemoteState(bad.base) })
  assert.equal(await bad.git(["show", "HEAD:assignment.txt"]), "public final tree")
  assert.throws(() => scanOutgoingHistory({ worktree: bad.root, ...range, env: bad.env }), (error) => /secret scan.*blocked/.test(error.message) && !error.message.includes("ghp_"))
  const clean = await scratchHistory(t)
  const all = selectOutgoingCommits({ ...clean, remoteState: verifiedRemoteState(null) })
  assert.deepEqual(scanOutgoingHistory({ worktree: clean.root, ...all, env: clean.env }), { status: "passed", commitsChecked: 3 })
})

test("prepublication tests/reviews/privacy and owner Git auth evidence bind every outgoing commit", () => {
  const head = "a".repeat(40), commits = ["b".repeat(40), head]
  const checks = { version: 1, assignmentId: "fixture", head, authoritySha256: validatePushAuthority(approved).sha256,
    commitsSha256: createHash("sha256").update(JSON.stringify(commits)).digest("hex"),
    tests: { status: "passed", evidence: ["required local checks passed"] }, reviews: { status: "passed", evidence: ["applicable risk reviews passed"] }, privacy: { status: "passed", evidence: ["all outgoing commits reviewed; existing safeguards passed"] },
    ownerGitAuthentication: { status: "owner-confirmed", repository: "example/fixture", remote: "origin" } }
  const assignment = { ...approved, id: "fixture" }
  assert.equal(validatePublicationEvidence({ assignment, head, commits, checks }).status, "passed")
  for (const change of [{ head: "c".repeat(40) }, { authoritySha256: "changed" }, { commitsSha256: "unknown" }, { tests: { status: "unknown" } }, { reviews: { status: "failed" } }, { privacy: null }, { ownerGitAuthentication: null }]) {
    assert.throws(() => validatePublicationEvidence({ assignment, head, commits, checks: { ...checks, ...change } }), /prepublication/)
  }
})

test("CI distinguishes exact-SHA success, missing expected runs and workflows not triggered by feature push", () => {
  const sha = "a".repeat(40)
  const authority = { ...approved.pushAuthority, expectedCI: [
    { workflow: "ci.yml", event: "push", triggersOnPush: true, required: true },
    { workflow: "secret-scan.yml", event: "push", triggersOnPush: false, required: true },
  ] }
  const wrongSha = summarizeCI({ authority, sha, complete: true, runs: [{ workflow: "ci.yml", headSha: "b".repeat(40), event: "push", status: "completed", conclusion: "success" }] })
  assert.equal(wrongSha.workflows[0].status, "expected-run-missing")
  assert.equal(wrongSha.workflows[1].status, "not-triggered")
  assert.equal(wrongSha.validated, false)
  assert.equal(wrongSha.usage.costUsd, null)
  const success = summarizeCI({ authority: { ...authority, expectedCI: [authority.expectedCI[0]] }, sha, complete: true, runs: [{ workflow: "ci.yml", headSha: sha, event: "push", status: "completed", conclusion: "success" }] })
  assert.equal(success.validated, true)
  assert.equal(success.workflows[0].status, "passed")
  assert.equal(summarizeCI({ authority, sha, complete: false, runs: [] }).workflows[0].status, "unknown")
})

test("publication preflight does not inspect Git URLs/auth/remotes without explicit authority and owner auth", () => {
  let inspections = 0
  const inspect = () => { inspections++; throw new Error("must not inspect") }
  assert.equal(preparePublication({ assignment: {}, inspect }).status, "local-only")
  assert.equal(preparePublication({ assignment: approved, checks: null, inspect }).status, "blocked")
  assert.equal(inspections, 0)
})

test("complete publication preflight releases only a canonical command after all-history checks", async (t) => {
  const h = await scratchHistory(t)
  h.git(["switch", "--quiet", "-c", approved.branch])
  h.git(["remote", "add", "origin", "https://github.com/example/fixture.git"])
  h.git(["config", "--add", "remote.origin.pushurl", "https://github.com/example/fixture.git"])
  h.git(["config", "--add", "remote.origin.pushurl", "git@github.com:example/fixture.git"])
  const assignment = { ...approved, id: "fixture", worktree: h.root, base: { ref: "main", sha: h.base } }
  const commits = [h.added, h.head]
  const checks = { version: 1, assignmentId: assignment.id, head: h.head, authoritySha256: validatePushAuthority(assignment).sha256,
    commitsSha256: createHash("sha256").update(JSON.stringify(commits)).digest("hex"),
    tests: { status: "passed", evidence: ["local tests"] }, reviews: { status: "passed", evidence: ["risk reviews"] }, privacy: { status: "passed", evidence: ["every outgoing commit and existing gates"] },
    ownerGitAuthentication: { status: "owner-confirmed", repository: "example/fixture", remote: "origin" } }
  const inspect = () => ({ ...h, target: { worktree: h.root, branch: h.git(["branch", "--show-current"]), pushUrls: h.git(["remote", "get-url", "--push", "--all", "origin"]).split("\n"), pushRefspecs: [], mirror: false, followTags: false }, remoteState: verifiedRemoteState(h.base, [], 2), currentHead: () => h.git(["rev-parse", "HEAD"]) })
  const result = preparePublication({ assignment, checks, inspect })
  assert.equal(result.status, "validated")
  assert.equal(result.command, "git push --no-follow-tags origin HEAD:refs/heads/feat/17-fixture")
  assert.deepEqual(result.outgoingCommits, commits)
  assert.equal(result.target.pushUrlCount, 2)
  const blocked = preparePublication({ assignment, checks: { ...checks, privacy: { status: "unknown" } }, inspect })
  assert.equal(blocked.status, "blocked")
  assert.equal(blocked.command, null)
  assert.deepEqual(blocked.outgoingCommits, commits)
})

test("publication helper CLI is read-only and local-only for a legacy proposal without a grant", async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), "autonomous-publication-cli-"))
  t.after(() => rm(root, { recursive: true, force: true }))
  const input = path.join(root, "assignment.json")
  await writeFile(input, JSON.stringify({ version: 1, id: "legacy", status: "proposed", worktree: "/must-not-inspect" }))
  const helper = fileURLToPath(new URL("../lib/publication.mjs", import.meta.url))
  const result = spawnSync(process.execPath, [helper, "--assignment", input], { cwd: root, env: { HOME: root, PATH: "/usr/bin:/bin" }, encoding: "utf8", timeout: 3000 })
  assert.equal(result.status, 0)
  assert.match(result.stdout, /local-only/)
  assert.deepEqual(JSON.parse(result.stdout), { version: 1, status: "local-only", command: null })
})

test("publication helper CLI validates owned Git metadata and inert remote state without publishing", async (t) => {
  const h = await scratchHistory(t)
  h.git(["switch", "--quiet", "-c", approved.branch])
  h.git(["remote", "add", "origin", "https://github.com/example/fixture.git"])
  const bin = path.join(h.root, "inert-bin")
  await mkdir(bin)
  const gitStub = path.join(bin, "git")
  await writeFile(gitStub, `#!/bin/sh\nif [ "$1" = ls-remote ]; then printf '%s\\t%s\\n' '${h.base}' 'refs/heads/${approved.branch}'; exit 0; fi\nif [ "$1" = push ]; then exit 99; fi\nexec /usr/bin/git "$@"\n`)
  await chmod(gitStub, 0o700)
  const assignment = { ...approved, version: 1, id: "fixture", worktree: h.root, base: { ref: "main", sha: h.base } }
  const commits = [h.added, h.head]
  const checks = { version: 1, assignmentId: assignment.id, head: h.head, authoritySha256: validatePushAuthority(assignment).sha256,
    commitsSha256: createHash("sha256").update(JSON.stringify(commits)).digest("hex"),
    tests: { status: "passed", evidence: ["local tests"] }, reviews: { status: "passed", evidence: ["applicable review"] }, privacy: { status: "passed", evidence: ["all outgoing commits and safeguards"] },
    ownerGitAuthentication: { status: "owner-confirmed", repository: "example/fixture", remote: "origin" } }
  const assignmentPath = path.join(h.root, "owner-assignment.json"), checksPath = path.join(h.root, "checks.json")
  await writeFile(assignmentPath, JSON.stringify(assignment))
  await writeFile(checksPath, JSON.stringify(checks))
  const result = spawnSync(process.execPath, [fileURLToPath(new URL("../lib/publication.mjs", import.meta.url)), "--assignment", assignmentPath, "--checks", checksPath], { cwd: h.root, env: { ...h.env, PATH: `${bin}:/usr/bin:/bin` }, encoding: "utf8", timeout: 5000 })
  assert.equal(result.status, 0, result.stderr)
  assert.equal(JSON.parse(result.stdout).status, "validated")
  assert.deepEqual(JSON.parse(result.stdout).outgoingCommits, commits)
  assert.equal(h.git(["rev-parse", "HEAD"]), h.head)
})

async function destinationCLI(t, { preBaseSecret = false } = {}) {
  const h = await scratchHistory(t, { secret: preBaseSecret })
  const base = h.head // The synthetic secret was introduced AND removed before this assignment base.
  h.git(["switch", "--quiet", "-c", approved.branch])
  await writeFile(path.join(h.root, "assignment.txt"), "public post-base assignment change\n")
  h.git(["add", "assignment.txt"])
  h.git(["-c", "user.name=Synthetic", "-c", "user.email=synthetic@example.invalid", "commit", "--quiet", "-m", "test: owned post-base change"])
  const head = h.git(["rev-parse", "HEAD"])
  h.git(["remote", "add", "origin", "https://github.com/example/fixture.git"])
  h.git(["config", "--add", "remote.origin.pushurl", "https://github.com/example/fixture.git"])
  h.git(["config", "--add", "remote.origin.pushurl", "git@github.com:example/fixture.git"])
  const bin = path.join(h.root, "inert-bin")
  const control = path.join(h.root, "inert-destination-state.json")
  const trace = path.join(h.root, "inert-destination-trace.json")
  await mkdir(bin)
  await writeFile(path.join(bin, "git"), `#!/usr/bin/env node
import { readFileSync, writeFileSync } from "node:fs"
import { spawnSync } from "node:child_process"
const args = process.argv.slice(2)
if (args[0] === "ls-remote") {
  const name = args[2] === "https://github.com/example/fixture.git" ? "https" : args[2] === "git@github.com:example/fixture.git" ? "scp" : null
  if (!name) process.exit(98)
  const calls = JSON.parse(readFileSync(${JSON.stringify(trace)}, "utf8"))
  calls.push(name)
  writeFileSync(${JSON.stringify(trace)}, JSON.stringify(calls))
  const state = JSON.parse(readFileSync(${JSON.stringify(control)}, "utf8"))[name]
  if (state.unavailable) process.exit(1)
  for (const [tip, ref] of [[state.feature, "refs/heads/${approved.branch}"], [state.main, "refs/heads/main"]]) {
    if (tip !== null) process.stdout.write(tip + "\\t" + ref + "\\n")
  }
  process.exit(0)
}
if (args[0] === "push") process.exit(99)
const result = spawnSync("/usr/bin/git", args, { stdio: "inherit" })
process.exit(result.status ?? 1)
`)
  await chmod(path.join(bin, "git"), 0o700)
  const assignment = { ...approved, version: 1, id: "fixture", worktree: h.root, base: { ref: "main", sha: base } }
  const assignmentPath = path.join(h.root, "owner-assignment.json"), checksPath = path.join(h.root, "checks.json")
  await writeFile(assignmentPath, JSON.stringify(assignment))
  const run = async (destinations, commits) => {
    await writeFile(control, JSON.stringify(destinations))
    await writeFile(trace, "[]")
    await writeFile(checksPath, JSON.stringify({ version: 1, assignmentId: assignment.id, head,
      authoritySha256: validatePushAuthority(assignment).sha256,
      commitsSha256: createHash("sha256").update(JSON.stringify(commits)).digest("hex"),
      tests: { status: "passed", evidence: ["owned local tests"] }, reviews: { status: "passed", evidence: ["owned risk review"] }, privacy: { status: "passed", evidence: ["owned outgoing-history review"] },
      ownerGitAuthentication: { status: "owner-confirmed", repository: "example/fixture", remote: "origin" } }))
    const result = spawnSync(process.execPath, [fileURLToPath(new URL("../lib/publication.mjs", import.meta.url)), "--assignment", assignmentPath, "--checks", checksPath], {
      cwd: h.root, env: { ...h.env, PATH: `${bin}:${path.dirname(process.execPath)}:/usr/bin:/bin` }, encoding: "utf8", timeout: 5000,
    })
    assert.equal(result.error, undefined)
    assert.doesNotMatch(result.stdout + result.stderr, /ghp_|https:\/\/github\.com|git@github\.com/)
    assert.deepEqual(JSON.parse(await readFile(trace, "utf8")), ["https", "scp"], "full CLI inspected each owned destination separately")
    return { ...JSON.parse(result.stdout), exitCode: result.status }
  }
  return { ...h, base, head, allCommits: [h.base, h.added, h.head, head], run }
}

test("helper CLI cannot pool one destination's base proof to hide pre-base introduced-then-deleted secrets", async (t) => {
  const h = await destinationCLI(t, { preBaseSecret: true })
  assert.equal(h.git(["show", "HEAD:assignment.txt"]), "public post-base assignment change")
  const destinations = { https: { feature: null, main: h.base }, scp: { feature: null, main: h.allCommits[0] } }
  // Old pooled proof scans only the clean tail and incorrectly validates.
  const staleTailChecks = await h.run(destinations, [h.head])
  assert.equal(staleTailChecks.status, "blocked")
  assert.equal(staleTailChecks.outgoingRange, h.head)
  assert.deepEqual(staleTailChecks.outgoingCommits, h.allCommits)
  // Fresh all-history evidence reaches the real local scanner, which must block.
  const scanned = await h.run(destinations, h.allCommits)
  assert.equal(scanned.status, "blocked")
  assert.equal(scanned.exitCode, 1)
  assert.equal(scanned.command, null)
  assert.deepEqual(scanned.outgoingCommits, h.allCommits)
  assert.equal(scanned.secretScan, undefined, "introduced-then-deleted pre-base secret is not a passed scan")
})

test("helper CLI excludes published base history only with independent proof from both destinations", async (t) => {
  const published = await destinationCLI(t, { preBaseSecret: true })
  const bothProof = await published.run({ https: { feature: null, main: published.base }, scp: { feature: null, main: published.head } }, [published.head])
  assert.equal(bothProof.status, "validated", "different main tips may each independently prove base reachability")
  assert.equal(bothProof.outgoingRange, `${published.base}..${published.head}`)
  assert.deepEqual(bothProof.outgoingCommits, [published.head])
  assert.deepEqual(bothProof.secretScan, { status: "passed", commitsChecked: 1 })
  const unpublished = await destinationCLI(t)
  const neitherProof = await unpublished.run({ https: { feature: null, main: null }, scp: { feature: null, main: unpublished.allCommits[0] } }, unpublished.allCommits)
  assert.equal(neitherProof.status, "validated")
  assert.equal(neitherProof.outgoingRange, unpublished.head)
  assert.deepEqual(neitherProof.outgoingCommits, unpublished.allCommits)
  assert.deepEqual(neitherProof.secretScan, { status: "passed", commitsChecked: 4 })
})

test("helper CLI preserves exact feature-tip agreement and blocks unknown or unavailable destination metadata", async (t) => {
  const h = await destinationCLI(t)
  const agreement = await h.run({ https: { feature: h.base, main: null }, scp: { feature: h.base, main: null } }, [h.head])
  assert.equal(agreement.status, "validated")
  assert.equal(agreement.outgoingRange, `${h.base}..${h.head}`)
  for (const scp of [
    { feature: null, main: null },
    { feature: h.allCommits[0], main: null },
    { feature: h.base, main: "not-a-verified-sha" },
    { unavailable: true },
  ]) {
    const blocked = await h.run({ https: { feature: h.base, main: null }, scp }, [h.head])
    assert.equal(blocked.status, "blocked")
    assert.equal(blocked.command, null)
    assert.equal(blocked.outgoingRange, undefined)
  }
  for (const tip of ["c".repeat(40), h.head]) {
    const blocked = await h.run({ https: { feature: tip, main: null }, scp: { feature: tip, main: null } }, [h.head])
    assert.equal(blocked.status, "blocked", "unknown ancestry or empty outgoing range must not validate")
    assert.equal(blocked.command, null)
  }
})

test("publication rejects pooled legacy or incomplete destination proof for the actual push URL count", async (t) => {
  const h = await scratchHistory(t)
  for (const remoteState of [
    { verified: true, featureTip: null, publishedTips: [h.base] },
    { verified: true, featureTip: null, destinations: Array(2) },
    verifiedRemoteState(null, [h.base]),
    { ...verifiedRemoteState(null, [h.base], 2), destinations: [{ verified: true, featureTip: null, publishedTips: [h.base] }, { verified: false, featureTip: null, publishedTips: [h.base] }] },
  ]) assert.throws(() => selectOutgoingCommits({ ...h, destinationCount: 2, remoteState }), /outgoing history remote state is unknown/)
  const assignment = { ...approved, id: "fixture", worktree: h.root, base: { ref: "main", sha: h.base } }
  const result = preparePublication({ assignment, checks: { ownerGitAuthentication: { status: "owner-confirmed", repository: "example/fixture", remote: "origin" } }, inspect: () => ({
    ...h, destinationCount: 1, remoteState: verifiedRemoteState(null, [h.base]),
    target: { worktree: h.root, branch: approved.branch, pushUrls: ["https://github.com/example/fixture.git", "git@github.com:example/fixture.git"], pushRefspecs: [], mirror: false, followTags: false },
  }) })
  assert.equal(result.status, "blocked")
  assert.equal(result.target.pushUrlCount, 2)
  assert.equal(result.outgoingRange, undefined, "validated URL count overrides an inspector's incomplete destination count")
})

test("native launch exception is default-off and requires explicit grant, scoped owner auth and target validation", () => {
  let inspections = 0
  const target = { worktree: approved.worktree, branch: approved.branch, pushUrls: ["https://github.com/example/fixture.git"], pushRefspecs: [], mirror: false, followTags: false }
  const inspectTarget = () => { inspections++; return target }
  assert.equal(publicationLaunchContext({ assignment: {}, inspectTarget }).command, null)
  assert.equal(publicationLaunchContext({ assignment: approved, inspectTarget }).command, null)
  assert.equal(inspections, 0)
  const assignment = { ...approved, ownerGitAuthentication: { status: "owner-confirmed", repository: "example/fixture", remote: "origin" } }
  const result = publicationLaunchContext({ assignment, inspectTarget })
  assert.equal(result.command, validatePushAuthority(assignment).command)
  assert.equal(result.sha256, validatePushAuthority(assignment).sha256)
  assert.equal(publicationLaunchContext({ assignment, inspectTarget: () => ({ ...target, mirror: true }) }).command, null)
})
