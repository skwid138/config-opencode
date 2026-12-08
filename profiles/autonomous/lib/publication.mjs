import { createHash } from "node:crypto"
import { spawnSync } from "node:child_process"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { lstat, readFile } from "node:fs/promises"

const fail = (message) => { throw new Error(message) }
const textList = (value) => Array.isArray(value) && value.length > 0 && value.every((item) => typeof item === "string" && item.trim())

export function validatePushAuthority(assignment) {
  const authority = assignment.pushAuthority
  if (authority === undefined || authority === null || (authority.enabled === false && Object.keys(authority).length === 1))
    return { authority: null, sha256: null, command: null }
  const fields = ["enabled", "repository", "remote", "branch", "expectedEffects", "expectedCI"]
  if (!authority || typeof authority !== "object" || Object.keys(authority).some((key) => !fields.includes(key)) ||
    authority.enabled !== true || assignment.status !== "approved" || assignment.issue?.ownerApproved !== true ||
    authority.repository !== assignment.issue.repository || !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(authority.repository ?? "") ||
    authority.branch !== assignment.branch || !/^[a-z][a-z0-9-]*\/[A-Za-z0-9._-]+$/.test(authority.branch ?? "") ||
    authority.branch.includes("..") || !/^[A-Za-z][A-Za-z0-9._-]*$/.test(authority.remote ?? "") ||
    !textList(authority.expectedEffects) || !Array.isArray(authority.expectedCI) || authority.expectedCI.some((item) =>
      !/^[A-Za-z0-9_.-]+\.ya?ml$/.test(item.workflow ?? "") || item.event !== "push" ||
      typeof item.triggersOnPush !== "boolean" || typeof item.required !== "boolean"))
    fail("push authority is invalid or does not match the owner-approved assignment")
  return {
    authority,
    sha256: createHash("sha256").update(JSON.stringify(authority)).digest("hex"),
    command: `git push --no-follow-tags ${authority.remote} HEAD:refs/heads/${authority.branch}`,
  }
}

function repositoryFromUrl(value) {
  // Never return or interpolate the raw URL, which may contain credentials.
  if (typeof value !== "string") return null
  const scp = /^git@github\.com:([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+?)(?:\.git)?$/.exec(value)
  if (scp) return scp[1]
  try {
    const url = new URL(value)
    if (url.protocol !== "https:" || url.hostname !== "github.com" || url.port || url.username || url.password || url.search || url.hash) return null
    const match = /^\/([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+?)(?:\.git)?$/.exec(url.pathname)
    return match?.[1] ?? null
  } catch { return null }
}

export function validatePushTarget(assignment, target) {
  const { authority } = validatePushAuthority(assignment)
  const refspec = authority && `HEAD:refs/heads/${authority.branch}`
  if (!authority || target.worktree !== assignment.worktree || target.branch !== assignment.branch ||
    !Array.isArray(target.pushUrls) || target.pushUrls.length === 0 ||
    target.pushUrls.some((url) => repositoryFromUrl(url) !== authority.repository) ||
    target.mirror !== false || target.followTags !== false || !Array.isArray(target.pushRefspecs) ||
    target.pushRefspecs.some((value) => value !== refspec))
    fail("push target identity, URLs or ref effects are unknown or unauthorized")
  return { repository: authority.repository, pushUrlCount: target.pushUrls.length, refspec, followTags: false, mirror: false }
}

export function selectOutgoingCommits({ head, base, remoteState, destinationCount, isAncestor, listCommits }) {
  const sha = (value) => typeof value === "string" && /^[a-f0-9]{40}$/.test(value)
  if (!sha(head) || !sha(base) || remoteState?.verified !== true ||
    !Number.isSafeInteger(destinationCount) || destinationCount < 1 ||
    !Array.isArray(remoteState.destinations) || remoteState.destinations.length !== destinationCount ||
    [...remoteState.destinations].some((state) => state?.verified !== true || state.featureTip !== remoteState.featureTip ||
      !Array.isArray(state.publishedTips) || !state.publishedTips.every(sha)) ||
    (remoteState.featureTip !== null && !sha(remoteState.featureTip))) fail("outgoing history remote state is unknown")
  let range = head
  if (remoteState.featureTip !== null) {
    if (!isAncestor(remoteState.featureTip, head)) fail("outgoing history feature tip is divergent or unavailable; no repair authorized")
    range = `${remoteState.featureTip}..${head}`
  } else if (remoteState.destinations.every((state) => state.publishedTips.some((tip) => {
    try { return isAncestor(base, tip) } catch { return false }
  }))) range = `${base}..${head}`
  const commits = listCommits(range)
  if (!Array.isArray(commits) || !commits.length || !commits.every(sha) || !commits.includes(head))
    fail("outgoing history is empty, incomplete or unavailable")
  return { range, commits }
}

export function scanOutgoingHistory({ worktree, range, commits, env }) {
  if (!/^[a-f0-9]{40}(?:\.\.[a-f0-9]{40})?$/.test(range ?? "") || !Array.isArray(commits) || !commits.length)
    fail("outgoing secret scan blocked: unknown history range")
  const config = path.join(path.dirname(fileURLToPath(import.meta.url)), "publication-gitleaks.toml")
  const result = spawnSync("/opt/homebrew/bin/gitleaks", ["git", "--config", config, "--redact=100", "--timeout", "10", "--exit-code", "1", "--no-banner", "--no-color", "--ignore-gitleaks-allow", "--gitleaks-ignore-path", "/dev/null", "--log-opts", range, worktree], {
    cwd: path.dirname(config), timeout: 12000, stdio: "ignore",
    env: Object.fromEntries(["HOME", "PATH", "TMPDIR", "GIT_CONFIG_GLOBAL", "GIT_CONFIG_SYSTEM"].filter((key) => typeof env?.[key] === "string").map((key) => [key, env[key]])),
  })
  if (result.error || result.status !== 0) fail("outgoing secret scan blocked publication; findings and raw output suppressed")
  return { status: "passed", commitsChecked: commits.length }
}

export function validatePublicationEvidence({ assignment, head, commits, checks }) {
  const grant = validatePushAuthority(assignment)
  if (!grant.authority || checks?.version !== 1 || checks.assignmentId !== assignment.id || checks.head !== head ||
    checks.authoritySha256 !== grant.sha256 || checks.commitsSha256 !== createHash("sha256").update(JSON.stringify(commits)).digest("hex") ||
    ["tests", "reviews", "privacy"].some((key) => checks[key]?.status !== "passed" || !textList(checks[key].evidence)) ||
    checks.ownerGitAuthentication?.status !== "owner-confirmed" || checks.ownerGitAuthentication.repository !== grant.authority.repository ||
    checks.ownerGitAuthentication.remote !== grant.authority.remote)
    fail("prepublication checks or scoped owner Git authentication are missing, stale or inconclusive; keep independent work local")
  return { status: "passed" }
}

export function summarizeCI({ authority, sha, runs, complete }) {
  if (!/^[a-f0-9]{40}$/.test(sha ?? "") || !Array.isArray(runs) || !Array.isArray(authority?.expectedCI))
    fail("CI observation input is invalid")
  const workflows = authority.expectedCI.map((expected) => {
    const matches = runs.filter((run) => run.workflow === expected.workflow && run.headSha === sha && run.event === expected.event)
    const status = !expected.triggersOnPush ? "not-triggered" : complete !== true ? "unknown" : !matches.length ? "expected-run-missing"
      : matches.some((run) => run.status !== "completed") ? "pending"
      : matches.every((run) => run.conclusion === "success") ? "passed" : "failed"
    return { workflow: expected.workflow, event: expected.event, required: expected.required, status, observedRuns: matches.length }
  })
  return { version: 1, sha, workflows, validated: workflows.every((item) => !item.required || item.status === "passed"),
    usage: { costUsd: null, minutes: null }, ownerPRRequired: workflows.some((item) => item.required && item.status === "not-triggered") }
}

function ownerGitConfirmed(value, authority) {
  return value?.status === "owner-confirmed" && value.repository === authority.repository && value.remote === authority.remote
}

export function preparePublication({ assignment, checks, inspect }) {
  const grant = validatePushAuthority(assignment)
  if (!grant.authority) return { version: 1, status: "local-only", command: null }
  if (!ownerGitConfirmed(checks?.ownerGitAuthentication, grant.authority))
    return { version: 1, status: "blocked", command: null, reason: "scoped owner Git authentication required" }
  const result = { version: 1, status: "blocked", command: null, authoritySha256: grant.sha256 }
  try {
    const state = inspect()
    result.target = validatePushTarget(assignment, state.target)
    result.head = state.head
    const outgoing = selectOutgoingCommits({ ...state, base: assignment.base.sha, destinationCount: result.target.pushUrlCount })
    result.outgoingRange = outgoing.range
    result.outgoingCommits = outgoing.commits
    result.commitsSha256 = createHash("sha256").update(JSON.stringify(outgoing.commits)).digest("hex")
    validatePublicationEvidence({ assignment, head: state.head, commits: outgoing.commits, checks })
    result.secretScan = scanOutgoingHistory({ worktree: assignment.worktree, ...outgoing, env: state.env })
    if (state.currentHead() !== state.head) fail("publication HEAD changed during preflight")
    result.status = "validated"
    result.command = grant.command
  } catch {
    result.reason = "prepublication identity/history/checks/scan failed or unavailable; keep independent work local"
  }
  return result
}

async function readRecord(filepath) {
  const info = await lstat(filepath)
  if (!info.isFile() || info.isSymbolicLink() || info.size > 64 * 1024) fail("publication record must be a bounded regular JSON file")
  const value = JSON.parse(await readFile(filepath, "utf8"))
  if (value?.version !== 1) fail("publication record version is invalid")
  return value
}

function gitReader(worktree, env) {
  return (args, { optional = false, ancestor = false } = {}) => {
    const result = spawnSync("git", args, { cwd: worktree, env: { ...env, GIT_TERMINAL_PROMPT: "0" }, encoding: "utf8", timeout: 10000, maxBuffer: 4 * 1024 * 1024, stdio: ["ignore", "pipe", "ignore"] })
    if (ancestor && [0, 1].includes(result.status)) return result.status === 0
    if (optional && result.status === 1) return ""
    if (result.error || result.status !== 0) fail("publication Git metadata unavailable; raw output suppressed")
    return result.stdout.trim()
  }
}

export function inspectLocalPushTarget(assignment, env) {
  const { authority } = validatePushAuthority(assignment)
  if (!authority) fail("push target requires explicit authority")
  const git = gitReader(assignment.worktree, env)
  return {
    worktree: git(["rev-parse", "--show-toplevel"]), branch: git(["branch", "--show-current"]),
    pushUrls: git(["remote", "get-url", "--push", "--all", authority.remote]).split("\n"),
    pushRefspecs: git(["config", "--get-all", `remote.${authority.remote}.push`], { optional: true }).split("\n").filter(Boolean),
    mirror: git(["config", "--type=bool", "--get", `remote.${authority.remote}.mirror`], { optional: true }) === "true",
    followTags: git(["config", "--type=bool", "--get", "push.followTags"], { optional: true }) === "true",
  }
}

export function publicationLaunchContext({ assignment, inspectTarget }) {
  const grant = validatePushAuthority(assignment)
  const result = { authority: grant.authority, sha256: grant.sha256, command: null, status: grant.authority ? "blocked" : "local-only" }
  if (!grant.authority || !ownerGitConfirmed(assignment.ownerGitAuthentication, grant.authority)) return result
  try {
    validatePushTarget(assignment, inspectTarget())
    result.command = grant.command
    result.status = "scope-validated"
  } catch {}
  // Native policy admits this command text only. Repeated all-history/check/
  // auth/side-effect preflight BEFORE EVERY push remains cooperative, not an
  // OS sandbox or a hard sequencing/branch-containment mechanism.
  return result
}

function inspectPublication(assignment, env) {
  const grant = validatePushAuthority(assignment)
  const target = inspectLocalPushTarget(assignment, env)
  validatePushTarget(assignment, target) // Validate every actual URL BEFORE any network request.
  const git = gitReader(assignment.worktree, env)
  const featureRef = `refs/heads/${grant.authority.branch}`
  const destinations = []
  let featureTip
  for (const url of target.pushUrls) {
    const rows = git(["ls-remote", "--heads", url, featureRef, "refs/heads/main"]).split("\n").filter(Boolean)
    const publishedTips = []
    let tip = null
    for (const row of rows) {
      const [sha, ref] = row.split(/\s+/)
      if (!/^[a-f0-9]{40}$/.test(sha ?? "") || ![featureRef, "refs/heads/main"].includes(ref)) fail("outgoing history remote metadata is invalid")
      if (ref === featureRef) tip = sha
      else publishedTips.push(sha)
    }
    if (featureTip !== undefined && featureTip !== tip) fail("outgoing history destinations disagree")
    featureTip = tip
    destinations.push({ verified: true, featureTip: tip, publishedTips })
  }
  return {
    target, env, head: git(["rev-parse", "HEAD"]), remoteState: { verified: true, featureTip, destinations },
    isAncestor: (a, b) => git(["merge-base", "--is-ancestor", a, b], { ancestor: true }),
    listCommits: (range) => git(["rev-list", "--reverse", range]).split("\n").filter(Boolean),
    currentHead: () => git(["rev-parse", "HEAD"]),
  }
}

async function main(argv) {
  if (argv.length === 1 && ["--help", "-h"].includes(argv[0])) {
    process.stdout.write("Usage: node publication.mjs --assignment FILE [--checks FILE]\nRead-only prepublication validation; never pushes or changes auth.\n")
    return
  }
  const args = {}
  for (let index = 0; index < argv.length; index += 2) {
    if (!["--assignment", "--checks"].includes(argv[index]) || !argv[index + 1] || args[argv[index]]) fail("invalid publication helper arguments")
    args[argv[index]] = path.resolve(argv[index + 1])
  }
  if (!args["--assignment"]) fail("publication helper requires --assignment")
  const assignment = await readRecord(args["--assignment"])
  const grant = validatePushAuthority(assignment)
  const checks = grant.authority && args["--checks"] ? await readRecord(args["--checks"]) : null
  const env = Object.fromEntries(["HOME", "USER", "PATH", "TMPDIR", "GIT_CONFIG_GLOBAL", "GIT_CONFIG_SYSTEM"].filter((key) => typeof process.env[key] === "string").map((key) => [key, process.env[key]]))
  const result = preparePublication({ assignment, checks, inspect: () => inspectPublication(assignment, env) })
  process.stdout.write(`${JSON.stringify(result)}\n`)
  if (result.status === "blocked") process.exitCode = 1
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).catch(() => {
    process.stderr.write("publication helper: invalid or unavailable preflight; no publication performed; details suppressed\n")
    process.exitCode = 1
  })
}
