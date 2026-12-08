import { createHash, randomBytes } from "node:crypto"
import { constants as fsConstants } from "node:fs"
import { execFileSync, spawn, spawnSync } from "node:child_process"
import {
  chmod,
  copyFile,
  readdir,
  lstat,
  mkdir,
  readFile,
  realpath,
  rm,
  rename,
  unlink,
  writeFile,
} from "node:fs/promises"
import { once } from "node:events"
import { createInterface } from "node:readline"
import path from "node:path"
import os from "node:os"
import { fileURLToPath } from "node:url"
import { validateAuthList, validateSessionBinding } from "./preflight.mjs"
import { runNativeCommand } from "./runner.mjs"
import { validatePushAuthority, inspectLocalPushTarget, publicationLaunchContext } from "./publication.mjs"

const PROFILE_ROOT = path.resolve(
  process.env.AUTONOMOUS_PROFILE_ROOT ?? path.join(path.dirname(fileURLToPath(import.meta.url)), ".."),
)
const CONFIG_SOURCE = path.join(PROFILE_ROOT, "config", "opencode.jsonc")
const INSTRUCTIONS_SOURCE = path.join(PROFILE_ROOT, "config", "AGENTS.md")
const EXPECTED_BASE = "2ab9a75c3ef227ca8541f855d8836b66642f8840"
const EXPECTED_BRANCH = "chore/autonomous-reliability-setup"
const SENSITIVE_FIELD = /^(?:apiKey|access|accessToken|refresh|refreshToken|secret|password|credentialValue|credentialJson|privateKey|deviceIdentity|deviceMac|authorization)$/i

function fail(message) {
  throw new Error(message)
}

function isWithin(parent, child) {
  const relative = path.relative(parent, child)
  return relative === "" || (!relative.startsWith(`..${path.sep}`) && relative !== ".." && !path.isAbsolute(relative))
}

function validateNoSensitiveFields(value, current = "assignment") {
  if (Array.isArray(value)) {
    value.forEach((item, index) => validateNoSensitiveFields(item, `${current}[${index}]`))
    return
  }
  if (!value || typeof value !== "object") return
  for (const [key, nested] of Object.entries(value)) {
    if (SENSITIVE_FIELD.test(key)) fail(`${current} contains a prohibited sensitive field`)
    validateNoSensitiveFields(nested, `${current}.${key}`)
  }
}

function validateAssignmentContent(assignment) {
  if (typeof assignment.objective !== "string" || assignment.objective.trim() === "")
    fail("assignment objective must be a non-empty string")
  for (const [field, requireEntries] of [
    ["scope", true],
    ["exclusions", false],
    ["acceptanceCriteria", true],
  ]) {
    const values = assignment[field]
    if (
      !Array.isArray(values) ||
      (requireEntries && values.length === 0) ||
      values.some((value) => typeof value !== "string" || value.trim() === "")
    )
      fail(`assignment ${field} must be ${requireEntries ? "a non-empty" : "an"} array of strings`)
  }
  if (
    assignment.reviews !== undefined &&
    (!Array.isArray(assignment.reviews) || assignment.reviews.some((review) => typeof review !== "string" || review.trim() === ""))
  )
    fail("assignment reviews must be an array of non-empty strings")
  validateModelSelection(assignment.models)
}

function ownerHomeFromProfile() {
  return path.resolve(PROFILE_ROOT, "..", "..", "..", "..")
}

async function regularFileWithoutSymlink(filepath, label) {
  let info
  try {
    info = await lstat(filepath)
  } catch (error) {
    if (error.code === "ENOENT") fail(`${label} is missing`)
    throw error
  }
  if (!info.isFile() || info.isSymbolicLink()) fail(`${label} must be a regular, non-symlink file`)
}

async function directoryWithoutSymlink(directory, label) {
  let info
  try {
    info = await lstat(directory)
  } catch (error) {
    if (error.code === "ENOENT") return false
    throw error
  }
  if (!info.isDirectory() || info.isSymbolicLink()) fail(`${label} must be a directory, not a symlink`)
  return true
}

async function ensureDirectory(directory, label, { privateMode = false, exclusive = false } = {}) {
  let created = false
  try {
    await mkdir(directory, { mode: 0o700 })
    created = true
  } catch (error) {
    if (error.code !== "EEXIST" || exclusive) throw error
  }
  const info = await lstat(directory)
  if (!info.isDirectory() || info.isSymbolicLink()) fail(`${label} must be a real directory`)
  if (privateMode && (info.mode & 0o077) !== 0) fail(`${label} has permissions broader than 0700`)
  if (created) await chmod(directory, 0o700)
  return created
}

async function readAssignment(filepath, worktree) {
  const absolute = path.resolve(filepath)
  await regularFileWithoutSymlink(absolute, "assignment file")
  const info = await lstat(absolute)
  if (info.size > 64 * 1024) fail("assignment file exceeds 64 KiB")
  const text = await readFile(absolute)
  let assignment
  try {
    assignment = JSON.parse(text)
  } catch {
    fail("assignment file is not valid JSON")
  }
  validateNoSensitiveFields(assignment)
  if (!assignment || assignment.version !== 1) fail("assignment version must be 1")
  if (assignment.lane !== "reliability") fail("assignment lane must be reliability")
  if (assignment.worktree !== worktree) fail("assignment worktree does not match the selected worktree")
  if (assignment.base?.ref !== "main" || !/^[a-f0-9]{40}$/.test(assignment.base?.sha ?? ""))
    fail("assignment base must name a verified local main commit")
  if (
    assignment.branch !== null &&
    (typeof assignment.branch !== "string" || !/^[a-z][a-z0-9-]*\/[a-zA-Z0-9._-]+$/.test(assignment.branch))
  )
    fail("assignment branch is invalid")
  if (assignment.branch === EXPECTED_BRANCH && assignment.base.sha !== EXPECTED_BASE)
    fail("the setup-only branch must retain its approved base SHA")
  if (!["proposed", "approved", "in-progress", "blocked", "complete"].includes(assignment.status))
    fail("assignment status is invalid")
  if (typeof assignment.id !== "string" || !/^[a-z0-9][a-z0-9._-]{2,100}$/.test(assignment.id))
    fail("assignment id is invalid")
  if (assignment.issue !== null && typeof assignment.issue !== "object") fail("assignment issue must be null or an object")
  validateAssignmentContent(assignment)
  validatePushAuthority(assignment)
  return { absolute, assignment, text }
}

async function readSource(filepath, label) {
  await regularFileWithoutSymlink(filepath, label)
  const canonical = await realpath(filepath)
  if (!isWithin(path.join(PROFILE_ROOT, "config"), canonical)) fail(`${label} resolves outside the reviewed config directory`)
  return await readFile(canonical)
}

async function readReviewedAgreement(config, expectedReferenceRoot) {
  const expected = path.join(expectedReferenceRoot, "CLAUDE.md")
  if (JSON.stringify(config.instructions) !== JSON.stringify([expected]))
    fail("profile must explicitly load only the reviewed Cardputer CLAUDE.md")
  await regularFileWithoutSymlink(expected, "reviewed project agreement")
  const canonical = await realpath(expected)
  if (canonical !== expected) fail("reviewed project agreement resolves through a symlink")
  return { path: expected, bytes: await readFile(expected) }
}

async function prepare(args) {
  const { lane, worktree: requestedWorktree, assignment: assignmentFile } = args
  if (lane !== "reliability") fail("only the reliability lane is activated")
  if (!requestedWorktree || !assignmentFile) fail("prepare requires --worktree and --assignment")

  const homeInput = process.env.HOME
  if (!homeInput || !path.isAbsolute(homeInput)) fail("HOME must be an absolute path")
  const home = await realpath(homeInput)
  const expectedWorktree = path.join(home, "code", "cardputer-lab-reliability")
  const worktreeInput = path.resolve(requestedWorktree)
  const worktree = await realpath(worktreeInput).catch(() => undefined)
  if (!worktree || worktree !== expectedWorktree) fail("selected worktree must be the reliability lane worktree under HOME")
  const worktreeInfo = await lstat(worktreeInput)
  if (!worktreeInfo.isDirectory() || worktreeInfo.isSymbolicLink()) fail("selected worktree must be a real directory")

  const { absolute: assignmentPath, assignment, text: assignmentBytes } = await readAssignment(assignmentFile, worktree)
  const runtimeParent = path.join(home, ".local", "share", "opencode-autonomous")
  const runtimeRoot = path.join(runtimeParent, lane)
  const isolatedHome = path.join(runtimeRoot, "state", "opencode", "home")
  const interactiveRoot = path.resolve(PROFILE_ROOT, "..", "..")
  if (isWithin(interactiveRoot, runtimeRoot) || isWithin(runtimeRoot, interactiveRoot))
    fail("runtime roots may not overlap the interactive profile")
  await assertNoUnexpectedSources(worktree, isolatedHome)
  if (await directoryWithoutSymlink(runtimeRoot, "runtime root"))
    fail("runtime already exists; use refresh only after validating the existing deployment")

  const configSource = await readSource(CONFIG_SOURCE, "profile config")
  const instructionsSource = await readSource(INSTRUCTIONS_SOURCE, "profile instructions")
  let configDocument
  try {
    configDocument = JSON.parse(configSource.toString("utf8"))
  } catch {
    fail("profile config template is not valid JSONC/JSON")
  }
  const expectedReferenceRoot = path.join(ownerHomeFromProfile(), "code", "cardputer-lab")
  verifyProfileConfig(configDocument, expectedReferenceRoot)
  const agreement = await readReviewedAgreement(configDocument, expectedReferenceRoot)

  await ensureDirectory(path.join(home, ".local"), "HOME/.local")
  await ensureDirectory(path.join(home, ".local", "share"), "HOME/.local/share")
  await ensureDirectory(runtimeParent, "autonomous runtime parent", { privateMode: true })
  await ensureDirectory(runtimeRoot, "runtime root", { privateMode: true, exclusive: true })
  // Only this newly-created, empty runtime is ours to remove on a caught
  // preparation failure. Existing runtimes are rejected above, never wiped.
  try {
  const roots = Object.fromEntries(
    ["config", "data", "state", "cache"].map((name) => [name, path.join(runtimeRoot, name)]),
  )
  for (const [name, root] of Object.entries(roots)) {
    await ensureDirectory(root, `${name} root`, { privateMode: true, exclusive: true })
    await ensureDirectory(path.join(root, "opencode"), `${name}/opencode`, { privateMode: true, exclusive: true })
  }
  await ensureDirectory(path.join(roots.state, "opencode", "home"), "isolated runtime HOME", {
    privateMode: true,
    exclusive: true,
  })
  await ensureDirectory(path.join(roots.cache, "opencode", "tmp"), "isolated runtime TMPDIR", {
    privateMode: true,
    exclusive: true,
  })

  const deployedConfig = path.join(roots.config, "opencode", "opencode.jsonc")
  const deployedInstructions = path.join(roots.config, "opencode", "AGENTS.md")
  await copyFile(CONFIG_SOURCE, deployedConfig, fsConstants.COPYFILE_EXCL)
  await copyFile(INSTRUCTIONS_SOURCE, deployedInstructions, fsConstants.COPYFILE_EXCL)
  await chmod(deployedConfig, 0o600)
  await chmod(deployedInstructions, 0o600)

  const stateRoot = path.join(roots.state, "opencode")
  const assignmentDestination = path.join(stateRoot, "assignment.json")
  await writeFile(assignmentDestination, assignmentBytes, { flag: "wx", mode: 0o600 })
  const manifest = {
    version: 1,
    profile: "autonomous",
    lane,
    status: "prepared-awaiting-owner-authentication-validation",
    preparedAt: new Date().toISOString(),
    runtimeRoots: roots,
    worktree,
    branch: assignment.branch,
    baseSha: assignment.base.sha,
    assignmentId: assignment.id,
    assignmentStatus: assignment.status,
    assignmentPath,
    assignmentSha256: createHash("sha256").update(assignmentBytes).digest("hex"),
    externalInstructions: [
      {
        path: agreement.path,
        sha256: createHash("sha256").update(agreement.bytes).digest("hex"),
      },
    ],
    files: {
      "opencode.jsonc": {
        source: CONFIG_SOURCE,
        deployed: deployedConfig,
        sha256: createHash("sha256").update(configSource).digest("hex"),
      },
      "AGENTS.md": {
        source: INSTRUCTIONS_SOURCE,
        deployed: deployedInstructions,
        sha256: createHash("sha256").update(instructionsSource).digest("hex"),
      },
    },
  }
  const stagedManifest = path.join(stateRoot, `deployment.prepare-${randomBytes(6).toString("hex")}`)
  await writeFile(stagedManifest, `${JSON.stringify(manifest, null, 2)}\n`, {
    flag: "wx",
    mode: 0o600,
  })
  await rename(stagedManifest, path.join(stateRoot, "deployment.json"))

  return { version: 1, operation: "prepare", lane, status: manifest.status, runtimeRoot, assignmentId: assignment.id }
  } catch (error) {
    await rm(runtimeRoot, { recursive: true }).catch(() => {})
    throw error
  }
}

async function loadDeployment(runtimeRoot) {
  const stateRoot = path.join(runtimeRoot, "state", "opencode")
  const manifestPath = path.join(stateRoot, "deployment.json")
  await regularFileWithoutSymlink(manifestPath, "deployment manifest")
  if ((await lstat(manifestPath)).mode & 0o077) fail("deployment manifest must remain private")
  let manifest
  try {
    manifest = JSON.parse(await readFile(manifestPath, "utf8"))
  } catch {
    fail("deployment manifest is not valid JSON")
  }
  if (manifest.version !== 1 || manifest.lane !== "reliability" || manifest.profile !== "autonomous")
    fail("deployment manifest identity is invalid")
  for (const rootName of ["config", "data", "state", "cache"]) {
    const root = path.join(runtimeRoot, rootName)
    if (manifest.runtimeRoots?.[rootName] !== root) fail("deployment manifest runtime root binding is invalid")
    if (!(await directoryWithoutSymlink(root, `${rootName} root`))) fail(`${rootName} root is missing`)
    if (!(await directoryWithoutSymlink(path.join(root, "opencode"), `${rootName}/opencode`)))
      fail(`${rootName}/opencode root is missing`)
    const rootInfo = await lstat(root)
    const nativeInfo = await lstat(path.join(root, "opencode"))
    if ((rootInfo.mode & 0o077) !== 0 || (nativeInfo.mode & 0o077) !== 0)
      fail(`${rootName} roots must remain private`)
  }
  return { manifest, manifestPath, stateRoot }
}

function policyExists(config, action, resource, effect) {
  return config.policies?.some(
    (policy) => policy.action === action && policy.resource === resource && policy.effect === effect,
  )
}

function verifyProfileConfig(config, expectedReferenceRoot) {
  if (config.default_agent !== "autonomous") fail("deployed config has an unexpected default agent")
  if (config.shell !== "/bin/sh") fail("deployed shell config must be exactly /bin/sh")
  if (JSON.stringify(config.instructions) !== JSON.stringify([path.join(expectedReferenceRoot, "CLAUDE.md")]))
    fail("deployed config does not explicitly load the reviewed project agreement")
  const agent = config.agents?.autonomous
  if (!agent || agent.mode !== "primary" || agent.steps !== 512) fail("deployed autonomous agent settings are invalid")
  if (agent.model !== "github-copilot/gpt-6.2-sol#high") fail("deployed primary model is not the approved default")
  if (config.experimental?.subagent_depth !== 1) fail("deployed delegation depth must be exactly one")
  for (const [id, steps] of [["general", 512], ["explore", 128], ["build", 512], ["plan", 512]]) {
    if (config.agents?.[id]?.steps !== steps) fail(`deployed execution agent step cap is invalid: ${id}`)
  }
  const requiredPolicies = [
    ["provider.use", "*", "deny"],
    ["provider.use", "github-copilot", "allow"],
    ["mcp.use", "*", "deny"],
    ["skill.use", "*", "deny"],
    ["tool.use", "read:*.env", "deny"],
    ["tool.use", "read:*.env.*", "deny"],
    ["tool.use", "grep:*", "deny"],
    ["tool.use", "*", "deny"],
    ["integration.use", "*", "deny"],
    ["integration.use", "github-copilot", "allow"],
    ["tool.use", "external_directory:*", "deny"],
    ["tool.use", "edit:/*", "deny"],
  ]
  for (const [action, resource, effect] of requiredPolicies) {
    if (!policyExists(config, action, resource, effect)) fail(`deployed config is missing a required policy: ${action} ${resource} ${effect}`)
  }
  const permissionRules = agent.permissions ?? []
  if (!permissionRules.some((rule) => rule.action === "read" && rule.resource === "*" && rule.effect === "allow"))
    fail("autonomous agent is missing read access")
  if (!permissionRules.some((rule) => rule.action === "edit" && rule.resource === "*" && rule.effect === "allow"))
    fail("autonomous agent is missing own-worktree edit access")
  if (!permissionRules.some((rule) => rule.action === "subagent" && rule.resource === "*" && rule.effect === "allow"))
    fail("autonomous agent is missing native delegation permission")
}

async function validateDeployedFiles(runtimeRoot, manifest, { sourceMatches = true } = {}) {
  const configDir = path.join(runtimeRoot, "config", "opencode")
  const expectedFiles = [
    { name: "opencode.jsonc", source: CONFIG_SOURCE, target: path.join(configDir, "opencode.jsonc") },
    { name: "AGENTS.md", source: INSTRUCTIONS_SOURCE, target: path.join(configDir, "AGENTS.md") },
  ]
  const entries = (await readdir(configDir)).sort()
  if (JSON.stringify(entries) !== JSON.stringify(["AGENTS.md", "opencode.jsonc"]))
    fail("runtime config directory contains missing or unexpected overlay files")
  for (const file of expectedFiles) {
    const recorded = manifest.files?.[file.name]
    if (!recorded || recorded.source !== file.source || recorded.deployed !== file.target)
      fail(`deployment manifest does not bind ${file.name} to the approved source and runtime path`)
    await regularFileWithoutSymlink(file.target, `deployed ${file.name}`)
    if ((await realpath(file.target)) !== file.target || ((await lstat(file.target)).mode & 0o777) !== 0o600)
      fail(`deployed ${file.name} must remain canonical and mode 0600`)
    const sourceBytes = await readSource(file.source, `profile source ${file.name}`)
    const targetBytes = await readFile(file.target).catch(() => undefined)
    if (!targetBytes) fail(`deployed ${file.name} is missing`)
    const sourceHash = createHash("sha256").update(sourceBytes).digest("hex")
    if (sourceMatches && sourceHash !== recorded.sha256) fail(`profile source ${file.name} changed since deployment; refresh required`)
    if (createHash("sha256").update(targetBytes).digest("hex") !== recorded.sha256)
      fail(`deployed config digest mismatch for ${file.name}`)
  }
  if (!sourceMatches) return
  let config
  try {
    config = JSON.parse(await readFile(path.join(configDir, "opencode.jsonc"), "utf8"))
  } catch {
    fail("deployed OpenCode config is not valid JSONC/JSON")
  }
  const expectedReferenceRoot = path.join(ownerHomeFromProfile(), "code", "cardputer-lab")
  verifyProfileConfig(config, expectedReferenceRoot)
  const agreement = await readReviewedAgreement(config, expectedReferenceRoot)
  const recordedAgreement = manifest.externalInstructions?.[0]
  if (
    !recordedAgreement ||
    recordedAgreement.path !== agreement.path ||
    recordedAgreement.sha256 !== createHash("sha256").update(agreement.bytes).digest("hex")
  )
    fail("reviewed project agreement changed since deployment")
  return config
}

async function validateRuntime(args) {
  if (args.lane !== "reliability") fail("only the reliability lane is activated")
  if (!args.worktree || !args.assignment) fail(`${args.operation} requires --worktree and --assignment`)
  const homeInput = process.env.HOME
  if (!homeInput || !path.isAbsolute(homeInput)) fail("HOME must be an absolute path")
  const home = await realpath(homeInput)
  const worktree = await realpath(path.resolve(args.worktree)).catch(() => undefined)
  const expectedWorktree = path.join(home, "code", "cardputer-lab-reliability")
  if (!worktree || worktree !== expectedWorktree) fail("selected worktree must be the reliability lane worktree under HOME")
  const { absolute: assignmentPath, assignment, text: assignmentBytes } = await readAssignment(args.assignment, worktree)
  const runtimeRoot = path.join(home, ".local", "share", "opencode-autonomous", "reliability")
  const canonicalRuntime = await realpath(runtimeRoot).catch(() => undefined)
  if (!canonicalRuntime || canonicalRuntime !== runtimeRoot) fail("runtime root is missing or resolves through a symlink")
  const runtimeInfo = await lstat(runtimeRoot)
  if (!runtimeInfo.isDirectory() || runtimeInfo.isSymbolicLink() || (runtimeInfo.mode & 0o077) !== 0)
    fail("runtime root must remain a private directory")
  const { manifest, stateRoot } = await loadDeployment(runtimeRoot)
  if (manifest.worktree !== worktree || manifest.lane !== "reliability")
    fail("deployment worktree or lane binding does not match")
  await validateDeployedFiles(runtimeRoot, manifest)
  await assertNoUnexpectedSources(worktree, path.join(runtimeRoot, "state", "opencode", "home"))
  const coordination = await verifyCoordinationRoots(worktree)
  return { home, worktree, assignmentPath, assignment, assignmentBytes, runtimeRoot, stateRoot, manifest, coordination }
}

async function verifyCoordinationRoots(worktree) {
  const referenceRoot = path.join(path.dirname(worktree), "cardputer-lab")
  const coordinationRoot = path.join(referenceRoot, ".project-plans", "autonomous-engineering")
  const sharedDirectory = path.join(coordinationRoot, "shared")
  const reportsDirectory = path.join(coordinationRoot, "reports")
  const reportDirectory = path.join(reportsDirectory, "reliability")
  for (const [directory, label] of [
    [referenceRoot, "Cardputer reference root"],
    [coordinationRoot, "coordination root"],
    [sharedDirectory, "owner-controlled shared directory"],
    [reportsDirectory, "lane reports directory"],
    [reportDirectory, "reliability report directory"],
  ]) {
    if (!(await directoryWithoutSymlink(directory, label))) fail(`${label} is missing`)
    if ((await realpath(directory)) !== path.resolve(directory)) fail(`${label} is not canonical`)
  }
  return { referenceRoot, coordinationRoot, sharedDirectory, reportsDirectory, reportDirectory }
}

async function existsWithoutReading(filepath) {
  try {
    await lstat(filepath)
    return true
  } catch (error) {
    if (error.code === "ENOENT") return false
    fail("configuration source path could not be verified")
  }
}

async function assertNoUnexpectedSources(worktree, isolatedHome) {
  const systemConfig = "/Library/Application Support/opencode"
  if (await directoryWithoutSymlink(systemConfig, "system OpenCode config")) {
    let entries
    try {
      entries = await readdir(systemConfig)
    } catch {
      fail("system OpenCode config directory cannot be verified")
    }
    if (entries.length > 0) fail("managed system OpenCode sources are present; review before launch")
  }

  let username
  try {
    username = os.userInfo().username
  } catch {
    fail("managed OpenCode preferences cannot be checked")
  }
  for (const preference of [
    path.join("/Library/Managed Preferences", username, "ai.opencode.managed.plist"),
    "/Library/Managed Preferences/ai.opencode.managed.plist",
  ]) {
    if (await existsWithoutReading(preference)) fail("managed OpenCode preferences are present; review before launch")
  }

  for (const directory of [".agents", ".claude"]) {
    if (await existsWithoutReading(path.join(isolatedHome, directory)))
      fail("unexpected isolated-home instruction or skill source is present")
  }

  const sourceNames = ["AGENTS.md", "opencode.json", "opencode.jsonc", ".opencode", ".agents"]
  for (let current = worktree; ; current = path.dirname(current)) {
    for (const name of sourceNames) {
      if (await existsWithoutReading(path.join(current, name)))
        fail("unexpected ancestor instruction or OpenCode config source is present")
    }
    if (current === path.dirname(current)) break
  }

  const pending = [worktree]
  while (pending.length > 0) {
    const directory = pending.pop()
    let entries
    try {
      entries = await readdir(directory, { withFileTypes: true })
    } catch {
      fail("project instruction sources cannot be enumerated")
    }
    for (const entry of entries) {
      if (entry.name === ".claude" || entry.name === ".git" || entry.name === "node_modules") continue
      if (entry.isSymbolicLink()) {
        if (sourceNames.includes(entry.name)) fail("symlinked instruction or OpenCode source is not allowed")
        continue
      }
      if ((entry.isFile() && sourceNames.slice(0, 3).includes(entry.name)) || sourceNames.slice(3).includes(entry.name))
        fail("unexpected nested instruction or OpenCode config source is present")
      if (entry.isDirectory()) pending.push(path.join(directory, entry.name))
    }
  }
}

async function atomicCopy(source, destination) {
  const temp = `${destination}.refresh-${process.pid}-${randomBytes(6).toString("hex")}`
  let created = false
  try {
    await copyFile(source, temp, fsConstants.COPYFILE_EXCL)
    created = true
    await chmod(temp, 0o600)
    await rename(temp, destination)
  } catch (error) {
    if (created) await rm(temp, { force: true }).catch(() => {})
    throw error
  }
}

async function refresh(args) {
  if (args.lane !== "reliability") fail("only the reliability lane is activated")
  if (!args.worktree || !args.assignment) fail("refresh requires --worktree and --assignment")
  const homeInput = process.env.HOME
  if (!homeInput || !path.isAbsolute(homeInput)) fail("HOME must be an absolute path")
  const home = await realpath(homeInput)
  const expectedWorktree = path.join(home, "code", "cardputer-lab-reliability")
  const worktree = await realpath(path.resolve(args.worktree)).catch(() => undefined)
  if (!worktree || worktree !== expectedWorktree) fail("selected worktree must be the reliability lane worktree under HOME")
  const { absolute: assignmentPath, assignment, text: assignmentBytes } = await readAssignment(args.assignment, worktree)
  const runtimeRoot = path.join(home, ".local", "share", "opencode-autonomous", "reliability")
  const canonicalRuntime = await realpath(runtimeRoot).catch(() => undefined)
  if (!canonicalRuntime || canonicalRuntime !== runtimeRoot) fail("runtime root is missing or resolves through a symlink")
  const runtimeInfo = await lstat(runtimeRoot)
  if (!runtimeInfo.isDirectory() || (runtimeInfo.mode & 0o077) !== 0)
    fail("runtime root must be a private directory")
  const { manifest, manifestPath, stateRoot } = await loadDeployment(runtimeRoot)
  // Validate the OLD deployment against its recorded bytes before any writes.
  // Source updates are legitimate; damaged deployed bytes are not refresh inputs.
  await validateDeployedFiles(runtimeRoot, manifest, { sourceMatches: false })
  await assertNoUnexpectedSources(worktree, path.join(stateRoot, "home"))
  if (manifest.worktree !== worktree || manifest.assignmentId !== assignment.id)
    fail("refresh assignment or worktree does not match the prepared deployment")
  if (manifest.assignmentSha256 !== createHash("sha256").update(assignmentBytes).digest("hex"))
    fail("assignment differs from the prepared deployment; do not overwrite its binding")
  const configDir = path.join(runtimeRoot, "config", "opencode")
  const deployedConfig = path.join(configDir, "opencode.jsonc")
  const deployedInstructions = path.join(configDir, "AGENTS.md")
  await regularFileWithoutSymlink(deployedConfig, "deployed OpenCode config")
  await regularFileWithoutSymlink(deployedInstructions, "deployed agent instructions")
  const configSource = await readSource(CONFIG_SOURCE, "profile config")
  const instructionsSource = await readSource(INSTRUCTIONS_SOURCE, "profile instructions")
  let configDocument
  try {
    configDocument = JSON.parse(configSource.toString("utf8"))
  } catch {
    fail("profile config template is not valid JSONC/JSON")
  }
  const expectedReferenceRoot = path.join(ownerHomeFromProfile(), "code", "cardputer-lab")
  verifyProfileConfig(configDocument, expectedReferenceRoot)
  const agreement = await readReviewedAgreement(configDocument, expectedReferenceRoot)
  const recordedAgreement = manifest.externalInstructions?.[0]
  if (
    !recordedAgreement ||
    recordedAgreement.path !== agreement.path ||
    recordedAgreement.sha256 !== createHash("sha256").update(agreement.bytes).digest("hex")
  )
    fail("reviewed project agreement changed; re-review before refresh")

  await atomicCopy(CONFIG_SOURCE, deployedConfig)
  await atomicCopy(INSTRUCTIONS_SOURCE, deployedInstructions)
  manifest.refreshedAt = new Date().toISOString()
  manifest.files = {
    "opencode.jsonc": {
      source: CONFIG_SOURCE,
      deployed: deployedConfig,
      sha256: createHash("sha256").update(configSource).digest("hex"),
    },
    "AGENTS.md": {
      source: INSTRUCTIONS_SOURCE,
      deployed: deployedInstructions,
      sha256: createHash("sha256").update(instructionsSource).digest("hex"),
    },
  }
  await replaceJson(manifestPath, manifest)
  return { version: 1, operation: "refresh", lane: "reliability", runtimeRoot, assignmentId: assignment.id }
}

function validateIssue(issue) {
  if (!issue || typeof issue !== "object") fail("assignment requires a linked, owner-approved GitHub issue")
  if (issue.ownerApproved !== true) fail("linked GitHub issue is not marked owner-approved")
  if (typeof issue.repository !== "string" || !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(issue.repository))
    fail("linked GitHub issue repository is invalid")
  if (!Number.isSafeInteger(issue.number) || issue.number < 1) fail("linked GitHub issue number is invalid")
  const expectedUrl = `https://github.com/${issue.repository}/issues/${issue.number}`
  if (issue.url !== expectedUrl) fail("linked GitHub issue URL does not match its repository and number")
}

function validateResources(resources) {
  const names = ["maxNativeSteps", "maxMinutes", "maxTokens", "maxCostUsd"]
  if (!resources || typeof resources !== "object") fail("assignment resource budgets are required")
  for (const name of names) {
    if (!Number.isFinite(resources[name]) || resources[name] <= 0)
      fail(`assignment resource budget ${name} is missing or unknown`)
  }
  if (!Number.isSafeInteger(resources.maxNativeSteps))
    fail("assignment cumulative native step budget must be a positive safe integer")
  if (!Number.isInteger(resources.maxTokens)) fail("assignment maxTokens must be a positive integer")
  if (!Number.isInteger(resources.maxSubagents) || resources.maxSubagents < 0)
    fail("assignment maxSubagents budget is missing or unknown")
}

function validateModelSelection(models) {
  const approved = models?.approvedRoster ?? models?.approved
  if (!models || typeof models.primary !== "string" || !Array.isArray(approved))
    fail("assignment model roster is missing")
  const match = /^github-copilot\/([^#]+)#(medium|high)$/.exec(models.primary)
  if (!match || !approved.includes(match[1])) fail("assignment primary model is outside the approved roster")
}

function git(worktree, args) {
  try {
    return execFileSync("git", args, {
      cwd: worktree,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      env: {
        PATH: process.env.PATH,
        HOME: process.env.HOME,
        GIT_CONFIG_GLOBAL: "/dev/null",
        GIT_CONFIG_SYSTEM: "/dev/null",
      },
    }).trim()
  } catch {
    fail("reliability worktree Git preflight failed; do not fetch or alter refs automatically")
  }
}

function validateWorktree(assignment, worktree, { allowDirty = false } = {}) {
  const top = git(worktree, ["rev-parse", "--show-toplevel"])
  if (top !== worktree) fail("selected directory is not the assigned Git worktree root")
  const currentBranch = git(worktree, ["branch", "--show-current"])
  if (currentBranch !== assignment.branch) fail("current worktree branch does not match the assignment")
  if (currentBranch === EXPECTED_BRANCH) fail("the setup-only branch cannot execute a reliability assignment")
  const mainRef = git(worktree, ["rev-parse", "--verify", "main^{commit}"])
  if (git(worktree, ["merge-base", "--is-ancestor", assignment.base.sha, "main"]) !== "")
    fail("assignment base is not an ancestor of local main")
  if (git(worktree, ["merge-base", "--is-ancestor", assignment.base.sha, "HEAD"]) !== "")
    fail("assignment base is not an ancestor of the worktree HEAD")
  const status = git(worktree, ["status", "--porcelain", "--untracked-files=all"])
  if (status && !allowDirty) fail("worktree is not clean; preserve its existing changes and stop")
  return { branch: currentBranch, head: git(worktree, ["rev-parse", "HEAD"]), main: mainRef, clean: status.length === 0 }
}

function nativeEnvironment(
  runtimeRoot,
  worktree,
  { assignmentId = "preflight", serverPassword, assignment } = {},
) {
  const referenceRoot = path.join(path.dirname(worktree), "cardputer-lab")
  const coordinator = path.join(referenceRoot, ".project-plans", "autonomous-engineering")
  const env = {
    HOME: path.join(runtimeRoot, "state", "opencode", "home"),
    USER: process.env.USER ?? "",
    PATH: process.env.PATH ?? "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin",
    TMPDIR: path.join(runtimeRoot, "cache", "opencode", "tmp"),
    XDG_CONFIG_HOME: path.join(runtimeRoot, "config"),
    XDG_DATA_HOME: path.join(runtimeRoot, "data"),
    XDG_STATE_HOME: path.join(runtimeRoot, "state"),
    XDG_CACHE_HOME: path.join(runtimeRoot, "cache"),
    OPENCODE_DISABLE_CLAUDE_CODE_PROMPT: "1",
    OPENCODE_DISABLE_CLAUDE_CODE_SKILLS: "1",
    AUTONOMOUS_WORKTREE: worktree,
    AUTONOMOUS_REFERENCE_ROOT: referenceRoot,
    AUTONOMOUS_SHARED_DIR: path.join(coordinator, "shared"),
    AUTONOMOUS_REPORTS_DIR: path.join(coordinator, "reports"),
    AUTONOMOUS_REPORT_DIR: path.join(coordinator, "reports", "reliability", "agent", assignmentId),
  }
  if (assignment) {
    const publication = publicationLaunchContext({ assignment, inspectTarget: () => inspectLocalPushTarget(assignment, env) })
    if (publication.command) env.AUTONOMOUS_PUSH_COMMAND = publication.command
  }
  if (serverPassword) env.OPENCODE_SERVER_PASSWORD = serverPassword
  return env
}

function parseJsonOutput(output, label) {
  for (let index = 0; index < output.length; index += 1) {
    if (output[index] !== "{" && output[index] !== "[") continue
    try {
      return JSON.parse(output.slice(index).trim())
    } catch {}
  }
  fail(`${label} did not return valid JSON`)
}

function nativeJsonCommand(profileRoot, worktree, runtimeRoot, args, assignmentId = "preflight") {
  const password = randomBytes(32).toString("base64url")
  const binary = path.resolve(profileRoot, "..", "..", "bin", "opencode")
  const result = spawnSync(binary, ["--standalone", ...args], {
    cwd: worktree,
    env: nativeEnvironment(runtimeRoot, worktree, { assignmentId, serverPassword: password }),
    encoding: "utf8",
    timeout: 15_000,
    maxBuffer: 2 * 1024 * 1024,
    stdio: ["ignore", "pipe", "ignore"],
  })
  if (result.error || result.status !== 0) fail(`native ${args.slice(-2).join(" ")} check failed; output was suppressed`)
  return parseJsonOutput(result.stdout, `native ${args.slice(-2).join(" ")} check`)
}

function verifyEffectiveAgent(agents) {
  if (!Array.isArray(agents)) fail("native agent list is invalid")
  const knownBuiltins = new Set(["build", "plan", "general", "explore", "title", "summary", "compaction"])
  if (agents.some((agent) => !knownBuiltins.has(agent.id) && agent.id !== "autonomous"))
    fail("unexpected native agent source is active")
  const agent = agents.find((item) => item.id === "autonomous")
  if (!agent || agent.mode !== "primary" || agent.steps !== 512) fail("effective autonomous agent settings are invalid")
  if (
    agent.model?.providerID !== "github-copilot" ||
    agent.model?.id !== "gpt-6.2-sol" ||
    agent.model?.variant !== "high"
  )
    fail("effective autonomous model differs from the approved default")
  if (!agent.permissions.some((rule) => rule.action === "edit" && rule.resource === "*" && rule.effect === "allow"))
    fail("effective autonomous agent lacks own-worktree edit permission")
  if (!agent.permissions.some((rule) => rule.action === "subagent" && rule.effect === "allow"))
    fail("effective autonomous agent lacks native delegation permission")
}

function verifyNativeConfig(entries, agents, runtimeRoot, worktree, assignmentId) {
  if (!Array.isArray(entries)) fail("native configuration source list is invalid")
  const expectedPath = path.join(runtimeRoot, "config", "opencode", "opencode.jsonc")
  const documents = entries.filter((entry) => entry.type === "document")
  if (documents.length !== 1 || documents[0].path !== expectedPath)
    fail("unexpected effective configuration source was discovered")
  const info = documents[0].info
  const referenceRoot = path.join(path.dirname(worktree), "cardputer-lab")
  if (info.default_agent !== "autonomous" || info.shell !== "/bin/sh")
    fail("effective default agent or shell differs from the reviewed profile")
  if (info.experimental?.subagent_depth !== 1) fail("effective delegation depth differs from the reviewed profile")
  for (const [id, steps] of [["general", 512], ["explore", 128], ["build", 512], ["plan", 512]]) {
    if (info.agents?.[id]?.steps !== steps) fail("effective execution agent step cap differs from the reviewed profile")
  }
  if (JSON.stringify(info.instructions) !== JSON.stringify([path.join(referenceRoot, "CLAUDE.md")]))
    fail("effective instructions differ from the reviewed project agreement")
  const policies = info.policies ?? []
  const coordinator = path.join(referenceRoot, ".project-plans", "autonomous-engineering")
  const reportDirectory = path.join(coordinator, "reports", "reliability", "agent", assignmentId)
  for (const [action, resource, effect] of [
    ["provider.use", "*", "deny"],
    ["provider.use", "github-copilot", "allow"],
    ["mcp.use", "*", "deny"],
    ["skill.use", "*", "deny"],
    ["tool.use", "read:*.env", "deny"],
    ["tool.use", "read:*.env.*", "deny"],
    ["tool.use", "grep:*", "deny"],
    ["tool.use", "*", "deny"],
    ["tool.use", "read:.claude/*", "deny"],
    ["tool.use", "read:*/.claude/*", "deny"],
    ["tool.use", "external_directory:*/.claude/*", "deny"],
    ["integration.use", "*", "deny"],
    ["integration.use", "github-copilot", "allow"],
    ["tool.use", "external_directory:*", "deny"],
    ["tool.use", `external_directory:${referenceRoot}/*`, "allow"],
    ["tool.use", `external_directory:${path.join(coordinator, "shared")}/*`, "allow"],
    ["tool.use", `external_directory:${path.join(coordinator, "reports")}/*`, "allow"],
    ["tool.use", "edit:/*", "deny"],
    ["tool.use", `edit:${reportDirectory}/*`, "allow"],
  ]) {
    if (!policies.some((item) => item.action === action && item.resource === resource && item.effect === effect))
      fail("effective native policy is missing a required hard restriction")
  }
  if (info.plugins?.length) fail("unexpected plugin sources are configured")
  if (info.skills?.length) fail("unexpected skill sources are configured")
  if (Object.keys(info.mcp?.servers ?? {}).length) fail("unexpected MCP servers are configured")
  verifyEffectiveAgent(agents)
  return {
    version: 1,
    configSource: expectedPath,
    agentId: "autonomous",
    defaultModel: "github-copilot/gpt-6.2-sol#high",
    policyCount: policies.length,
  }
}

async function readOwnerValidation(stateRoot) {
  const filepath = path.join(stateRoot, "owner-auth-validation.json")
  try {
    await regularFileWithoutSymlink(filepath, "owner authentication validation record")
  } catch (error) {
    if (error.message.includes("is missing")) fail("AWAITING OWNER AUTHENTICATION/VALIDATION")
    throw error
  }
  const info = await lstat(filepath)
  if ((info.mode & 0o077) !== 0) fail("owner authentication validation record must be private")
  let marker
  try {
    marker = JSON.parse(await readFile(filepath, "utf8"))
  } catch {
    fail("owner authentication validation record is invalid")
  }
  validateNoSensitiveFields(marker, "owner authentication validation record")
  if (
    marker.version !== 1 ||
    marker.profile !== "autonomous" ||
    marker.lane !== "reliability" ||
    marker.status !== "owner-validated" ||
    marker.ownerConfirmedIdentity !== true ||
    marker.ownerConfirmedAllRows !== true ||
    typeof marker.expectedCredentialId !== "string" ||
    !/^cred_[A-Za-z0-9_-]+$/.test(marker.expectedCredentialId) ||
    typeof marker.validatedAt !== "string" ||
    !Number.isFinite(Date.parse(marker.validatedAt))
  )
    fail("AWAITING OWNER AUTHENTICATION/VALIDATION")
  return marker
}

async function verifyOwnerAuth(marker, worktree, runtimeRoot, assignmentId) {
  const rows = nativeJsonCommand(PROFILE_ROOT, worktree, runtimeRoot, ["auth", "list", "--format", "json"], assignmentId)
  const identity = validateAuthList(rows, marker)
  return { credentialId: identity.credentialId, ownerValidatedAt: marker.validatedAt }
}

async function verifyNativeProfile(worktree, runtimeRoot, assignmentId) {
  const entries = nativeJsonCommand(PROFILE_ROOT, worktree, runtimeRoot, ["debug", "config"], assignmentId)
  const agents = nativeJsonCommand(PROFILE_ROOT, worktree, runtimeRoot, ["debug", "agents"], assignmentId)
  return verifyNativeConfig(entries, agents, runtimeRoot, worktree, assignmentId)
}

async function writeJsonExclusive(filepath, value) {
  await writeFile(filepath, `${JSON.stringify(value, null, 2)}\n`, { flag: "wx", mode: 0o600 })
}

async function replaceJson(filepath, value) {
  await regularFileWithoutSymlink(filepath, "owned checkpoint")
  const temp = `${filepath}.tmp-${process.pid}-${randomBytes(6).toString("hex")}`
  let created = false
  try {
    await writeFile(temp, `${JSON.stringify(value, null, 2)}\n`, { flag: "wx", mode: 0o600 })
    created = true
    await rename(temp, filepath)
  } catch (error) {
    if (created) await rm(temp, { force: true }).catch(() => {})
    throw error
  }
}

async function acquireAssignmentLock(stateRoot, assignmentId) {
  const lockDirectory = path.join(stateRoot, "locks")
  const cancellationDirectory = path.join(stateRoot, "cancellations")
  await ensureDirectory(lockDirectory, "assignment lock directory", { privateMode: true })
  await ensureDirectory(cancellationDirectory, "cancellation directory", { privateMode: true })
  const lockPath = path.join(lockDirectory, `${assignmentId}.json`)
  const runToken = randomBytes(16).toString("hex")
  const record = { version: 1, assignmentId, runToken, pid: process.pid, startedAt: new Date().toISOString() }
  try {
    await writeJsonExclusive(lockPath, record)
  } catch (error) {
    if (error.code === "EEXIST") fail("assignment lock already exists; owner recovery is required, never force-unlock")
    throw error
  }
  return {
    path: lockPath,
    runToken,
    cancelPath: path.join(cancellationDirectory, `${runToken}.json`),
    release: async () => {
      let existing
      try {
        existing = JSON.parse(await readFile(lockPath, "utf8"))
      } catch {
        fail("owned assignment lock became unreadable; preserve it for owner recovery")
      }
      if (existing.runToken !== runToken || existing.assignmentId !== assignmentId)
        fail("assignment lock ownership changed; preserve it for owner recovery")
      await unlink(lockPath)
      try {
        const cancel = JSON.parse(await readFile(path.join(cancellationDirectory, `${runToken}.json`), "utf8"))
        if (cancel.runToken === runToken) await unlink(path.join(cancellationDirectory, `${runToken}.json`))
      } catch (error) {
        if (error.code !== "ENOENT") fail("cancellation marker is ambiguous; preserve it for owner recovery")
      }
    },
  }
}

function verifyOpenCodeVersion(worktree, runtimeRoot) {
  const binary = path.resolve(PROFILE_ROOT, "..", "..", "bin", "opencode")
  const result = spawnSync(binary, ["--version"], {
    cwd: worktree,
    env: nativeEnvironment(runtimeRoot, worktree),
    encoding: "utf8",
    timeout: 5000,
    stdio: ["ignore", "pipe", "ignore"],
  })
  if (result.error || result.status !== 0 || !/^(?:opencode )?v2\.4\.3$/.test(result.stdout.trim()))
    fail("verified OpenCode binary is unavailable or not v2.4.3")
}

async function exists(filepath) {
  try {
    await lstat(filepath)
    return true
  } catch (error) {
    if (error.code === "ENOENT") return false
    fail("launcher state path could not be verified")
  }
}

async function writeJsonAtomic(filepath, value, { exclusive = false } = {}) {
  const contents = `${JSON.stringify(value, null, 2)}\n`
  if (exclusive) return writeFile(filepath, contents, { flag: "wx", mode: 0o600 })
  await regularFileWithoutSymlink(filepath, "owned checkpoint")
  const temp = `${filepath}.tmp-${process.pid}-${randomBytes(6).toString("hex")}`
  let created = false
  try {
    await writeFile(temp, contents, { flag: "wx", mode: 0o600 })
    created = true
    await rename(temp, filepath)
  } catch (error) {
    if (created) await rm(temp, { force: true }).catch(() => {})
    throw error
  }
}

function assignmentBinding(record) {
  return {
    assignmentSha256: record.assignmentSha256,
    pushAuthority: record.pushAuthority ?? null,
    pushAuthoritySha256: record.pushAuthoritySha256 ?? null,
  }
}

async function validatePrivateAssignment(runtime, record) {
  const grant = validatePushAuthority(runtime.assignment)
  const sourceSha256 = createHash("sha256").update(runtime.assignmentBytes).digest("hex")
  const legacyLocalOnly = !grant.authority && record.pushAuthority === undefined &&
    record.pushAuthoritySha256 === undefined && record.assignmentSnapshotPath === undefined
  for (const binding of [record, record.checkpoint, record.sessionBinding, record.checkpoint?.creationFingerprint].filter(Boolean)) {
    if (legacyLocalOnly) {
      if ((binding.pushAuthority ?? null) !== null || (binding.pushAuthoritySha256 ?? null) !== null)
        fail("saved push authority differs from the local-only owner assignment")
    } else if (binding.assignmentSha256 !== sourceSha256 || binding.pushAuthoritySha256 !== grant.sha256 ||
      JSON.stringify(binding.pushAuthority) !== JSON.stringify(grant.authority)) {
      fail("saved push authority record or digest differs from the owner assignment")
    }
  }
  if (legacyLocalOnly) return runtime.assignment
  const expected = path.join(runtime.stateRoot, "assignments", `${runtime.assignment.id}.assignment.json`)
  if (record.assignmentSnapshotPath !== expected) fail("private assignment snapshot binding is invalid")
  if (!(await directoryWithoutSymlink(path.dirname(expected), "private assignment directory")) ||
    (await realpath(path.dirname(expected))) !== path.dirname(expected)) fail("private assignment directory is not canonical")
  await regularFileWithoutSymlink(expected, "private assignment snapshot")
  if ((await realpath(expected)) !== expected || ((await lstat(expected)).mode & 0o077) !== 0)
    fail("private assignment snapshot must remain canonical and private")
  const snapshot = await readAssignment(expected, runtime.worktree)
  if (createHash("sha256").update(snapshot.text).digest("hex") !== sourceSha256)
    fail("private assignment snapshot digest differs from the owner assignment")
  return snapshot.assignment
}

function progressRecord(assignment, runtime, identity, lock) {
  const timestamp = new Date().toISOString()
  const grant = validatePushAuthority(assignment)
  const binding = {
    assignmentSha256: createHash("sha256").update(runtime.assignmentBytes).digest("hex"),
    pushAuthority: grant.authority,
    pushAuthoritySha256: grant.sha256,
  }
  return {
    version: 1,
    assignmentId: assignment.id,
    lane: "reliability",
    status: "starting",
    issue: assignment.issue,
    worktree: runtime.worktree,
    branch: assignment.branch,
    baseSha: assignment.base.sha,
    ...binding,
    publicationAvailability: grant.authority ? "blocked" : "local-only",
    credentialId: identity.credentialId,
    assignmentStartedAt: timestamp,
    sessionId: null,
    sessionBinding: null,
    checkpoint: { savedAt: timestamp, stage: "before-prompt", lastCompletedAtomicUnit: null, ...binding },
    usage: {
      nativeSteps: 0,
      completedNativeSteps: 0,
      observedTokensLowerBound: 0,
      observedCostUsdLowerBound: 0,
      accountingStatus: "not-started",
      tokens: 0,
      costUsd: 0,
      parentTokens: null,
      parentCostUsd: null,
      childTokens: 0,
      childCostUsd: 0,
      childNativeSteps: 0,
      childSessionIds: [],
      childrenUsageStatus: "not-started",
      elapsedSeconds: 0,
    },
    resourceLimits: assignment.resources,
    ownerApprovalRequests: [],
    proposals: [],
    dependencies: [],
    hardwareValidationQueue: [],
    handoff: null,
    stopReason: null,
    updatedAt: timestamp,
    lock: { path: lock.path, runToken: lock.runToken },
  }
}

function progressReport(record, assignment) {
  return {
    version: 1,
    assignmentId: record.assignmentId,
    lane: record.lane,
    status: record.status,
    issue: record.issue,
    worktree: record.worktree,
    branch: record.branch,
    baseSha: record.baseSha,
    ...assignmentBinding(record),
    publicationAvailability: record.publicationAvailability ?? "local-only",
    checkpoint: record.checkpoint,
    progress: { objective: assignment.objective, scope: assignment.scope, acceptanceCriteria: assignment.acceptanceCriteria },
    models: assignment.models,
    reviews: assignment.reviews ?? [],
    usage: record.usage,
    resourceLimits: record.resourceLimits,
    ownerApprovalRequests: record.ownerApprovalRequests,
    acceptanceCriteriaEvidence: record.acceptanceCriteriaEvidence ?? [],
    proposals: record.proposals,
    dependencies: record.dependencies,
    hardwareValidationQueue: record.hardwareValidationQueue,
    handoff: record.handoff,
    stopReason: record.stopReason,
    updatedAt: record.updatedAt,
  }
}

function assignmentPrompt(assignment, reportPath, record) {
  const grant = validatePushAuthority(assignment)
  return [
    `Execute owner-approved assignment ${assignment.id} in this session.`,
    `Owner assignment SHA256: ${record.assignmentSha256}. Use the exact validated owner assignment at ${record.assignmentSnapshotPath ?? "the owner-selected assignment input"}; do not edit its authority or replace it with agent-authored input.`,
    `Issue: ${assignment.issue.repository}#${assignment.issue.number} (${assignment.issue.url}).`,
    `Objective: ${assignment.objective}`,
    `Authorized scope: ${JSON.stringify(assignment.scope)}.`,
    `Exclusions: ${JSON.stringify(assignment.exclusions)}.`,
    `Acceptance criteria: ${JSON.stringify(assignment.acceptanceCriteria)}.`,
    `Approved model roster for primary and delegated calls: ${JSON.stringify(assignment.models)}.`,
    `Review requirements: ${JSON.stringify(assignment.reviews ?? [])}.`,
    `Push authority: ${JSON.stringify(grant.authority)}. Push authority SHA256: ${grant.sha256 ?? "none"}. Preserve this exact record and digest in delegated child instructions, checkpoints and resume; do not expand authority. Without a grant, keep all work local.`,
    "Children use this same private native process configuration. Include the exact owner assignment SHA256, push authority record/digest, scope, exclusions, reviews and remaining budgets in each child instruction. No fixed routing hierarchy is required.",
    `Before every push, obtain a new validated preflight result from the read-only helper: node ${JSON.stringify(path.join(PROFILE_ROOT, "lib", "publication.mjs"))} --assignment ${JSON.stringify(record.assignmentSnapshotPath ?? "OWNER_ASSIGNMENT_FILE")} --checks CHECKS_FILE. It never pushes or changes authentication. Bind checks to this assignment, authority digest, current HEAD and all outgoing commits. Require all actual push URLs, worktree/current feature, refspec/mirror/follow-tags effects, verified remote ancestry, complete outgoing-history secret scan, applicable local tests, risk reviews, privacy and scoped owner Git authentication. Missing, stale, divergent, unknown or failed evidence blocks publication only; continue independent work locally.`,
    "The same grant permits subsequent ordinary in-scope commits and pushes after a new preflight, plus required authorized CI inspection and in-scope fixes, without a per-push owner response. Observe expected CI events/runs and usage per pushed SHA; missing expected runs are not passed, non-feature triggers are not triggered, unknown remote usage stays unknown. A required PR remains an owner blocker; do not dispatch/rerun CI to manufacture results.",
    "Only the exact non-force feature refspec with --no-follow-tags is eligible. No PR creation, merges, releases, tags, upstream contributions, repository settings, credential operations, hardware/deployment, workflow dispatch/rerun, force/deletion/history changes, --no-verify or safeguard bypasses. Inspect hooks, scripts, Git configuration, credential and other side effects against the approved expected effects before every push. Native command patterns are not branch/effect containment or hard prepublication sequencing; these checks and indirect subprocess effects remain cooperative. A scope-validated native exception is not a passed publication preflight.",
    `Resource limits: ${JSON.stringify(assignment.resources)}. Track observed usage and stop before exceeding them.`,
    `Write sanitized progress and checkpoints only to ${reportPath}. Do not edit shared coordination records or another lane's reports.`,
    `At an atomic checkpoint, write ${path.join(path.dirname(reportPath), "outcome.json")} with version: 1, assignmentId: "${assignment.id}", status: "completed", "checkpointed", or "no-independent-work", acceptanceCriteriaEvidence (one verified non-empty string per criterion for completion), and ownerApprovalRequests (action, risk, intervention, dependencies, unmetAcceptanceCriteria). Reporting a blocked action is not an owner-response gate: continue independent authorized work.`,
    "Do not inspect or disclose credentials, service storage, logs, or .claude content. Report any approval-only action instead of attempting it.",
  ].join("\n")
}

function sessionFingerprint(session, worktree, expectedID) {
  if (session.id !== expectedID) fail("native session ID differs from the requested session")
  if (session.location?.directory !== worktree) fail("native session location does not match the assigned worktree")
  if (session.parentID) fail("assigned session unexpectedly has a parent")
  if (session.projectID === undefined || session.time?.created === undefined)
    fail("native session creation metadata is incomplete")
  return { id: session.id, projectID: session.projectID, directory: session.location.directory, parentID: null, created: session.time.created }
}

async function readAssignmentOutcome(agentReportPath, assignment) {
  const filepath = path.join(path.dirname(agentReportPath), "outcome.json")
  if (!(await exists(filepath))) return null
  await regularFileWithoutSymlink(filepath, "assignment outcome")
  if ((await realpath(filepath)) !== filepath || (await lstat(filepath)).size > 64 * 1024)
    fail("assignment outcome path or size is invalid")
  let outcome
  try { outcome = JSON.parse(await readFile(filepath, "utf8")) } catch { fail("assignment outcome is invalid JSON") }
  validateNoSensitiveFields(outcome, "assignment outcome")
  if (outcome.version !== 1 || outcome.assignmentId !== assignment.id || !["completed", "checkpointed", "no-independent-work"].includes(outcome.status))
    fail("assignment outcome binding or status is invalid")
  if (!Array.isArray(outcome.ownerApprovalRequests) || outcome.ownerApprovalRequests.some((request) =>
    ![request.action, request.risk, request.intervention].every((value) => typeof value === "string" && value.trim()) ||
    !Array.isArray(request.dependencies) || !Array.isArray(request.unmetAcceptanceCriteria)))
    fail("assignment outcome approval requests are invalid")
  if (outcome.status === "completed" && (!Array.isArray(outcome.acceptanceCriteriaEvidence) ||
    outcome.acceptanceCriteriaEvidence.length !== assignment.acceptanceCriteria.length ||
    outcome.acceptanceCriteriaEvidence.some((value) => typeof value !== "string" || !value.trim())))
    fail("assignment completion requires evidence for every acceptance criterion")
  return outcome
}

async function getNativeSession(worktree, runtimeRoot, sessionID, assignmentId) {
  if (!/^ses_[A-Za-z0-9_-]+$/.test(sessionID)) fail("native session ID is invalid")
  const response = nativeJsonCommand(PROFILE_ROOT, worktree, runtimeRoot, ["api", "get", `/api/session/${sessionID}`], assignmentId)
  if (!response?.data) fail("native session lookup failed")
  return response.data
}

async function writeAssignmentProgress(files, record, assignment, patch) {
  Object.assign(record, patch)
  record.checkpoint = { ...record.checkpoint, ...assignmentBinding(record) }
  record.updatedAt = new Date().toISOString()
  const report = progressReport(record, assignment)
  await Promise.all([replaceJson(files.recordPath, record), replaceJson(files.reportPath, report)])
}

async function createAssignmentFiles(runtime, identity, lock) {
  const { assignment, stateRoot, coordination } = runtime
  const stateAssignments = path.join(stateRoot, "assignments")
  const statePath = path.join(stateAssignments, `${assignment.id}.json`)
  const assignmentSnapshotPath = path.join(stateAssignments, `${assignment.id}.assignment.json`)
  const launcherReports = path.join(coordination.reportDirectory, "launcher")
  const launcherPath = path.join(launcherReports, `${assignment.id}.json`)
  const agentReportDirectory = path.join(coordination.reportDirectory, "agent", assignment.id)
  const agentReportPath = path.join(agentReportDirectory, "progress.md")

  await ensureDirectory(stateAssignments, "assignment state directory", { privateMode: true })
  await ensureDirectory(launcherReports, "launcher report directory", { privateMode: true })
  await ensureDirectory(path.dirname(agentReportDirectory), "agent report root", { privateMode: true })
  await ensureDirectory(agentReportDirectory, "assigned agent report directory", { privateMode: true })
  for (const filepath of [statePath, assignmentSnapshotPath, launcherPath, agentReportPath]) {
    if (await exists(filepath)) fail("assignment or report record already exists; use resume or owner recovery")
  }

  const record = progressRecord(assignment, runtime, identity, lock)
  record.assignmentSnapshotPath = assignmentSnapshotPath
  record.agentReportPath = agentReportPath
  record.launcherReportPath = launcherPath
  const report = progressReport(record, assignment)
  await writeFile(assignmentSnapshotPath, runtime.assignmentBytes, { flag: "wx", mode: 0o600 })
  await writeJsonExclusive(statePath, record)
  await writeJsonExclusive(launcherPath, report)
  await writeFile(
    agentReportPath,
    `# Assignment report: ${assignment.id}\n\nStatus: running\n\n## Checkpoint\n\nThe launcher created this report before the first prompt. Record verified progress, findings, blockers, approval requests, dependencies, and handoff details below. Do not copy secret or personal data into this report.\n`,
    { flag: "wx", mode: 0o600 },
  )
  return { recordPath: statePath, reportPath: launcherPath, agentReportPath, record, report }
}

function assignmentModel(assignment) {
  validateModelSelection(assignment.models)
  return assignment.models.primary
}

async function runAssignment(runtime, { identity, nativeProfile, gitState, resumeRecord, sessionID }) {
  const { assignment, worktree, runtimeRoot, stateRoot, coordination } = runtime
  const lock = await acquireAssignmentLock(stateRoot, assignment.id)
  let files
  let record
  let privateAssignment
  try {
    if (resumeRecord) {
      const statePath = path.join(stateRoot, "assignments", `${assignment.id}.json`)
      const launcherPath = path.join(coordination.reportDirectory, "launcher", `${assignment.id}.json`)
      const agentReportPath = resumeRecord.agentReportPath
      files = { recordPath: statePath, reportPath: launcherPath, agentReportPath }
      record = resumeRecord
      privateAssignment = await validatePrivateAssignment(runtime, record)
      record.status = "running"
      record.lock = { path: lock.path, runToken: lock.runToken }
    } else {
      files = await createAssignmentFiles(runtime, identity, lock)
      record = files.record
      privateAssignment = await validatePrivateAssignment(runtime, record)
    }
    const env = nativeEnvironment(runtimeRoot, worktree, { assignmentId: assignment.id, assignment: privateAssignment })
    await validatePrivateAssignment(runtime, record)
    record.publicationAvailability = env.AUTONOMOUS_PUSH_COMMAND ? "scope-validated" : record.pushAuthority ? "blocked" : "local-only"
    await writeAssignmentProgress(files, record, assignment, {})

    const elapsedBefore = resumeRecord ? Math.max(0, Math.round((Date.now() - Date.parse(record.assignmentStartedAt)) / 1000)) : 0
    const priorSteps = resumeRecord ? record.usage.nativeSteps : 0
    const priorTokens = resumeRecord ? record.usage.tokens : 0
    const priorCost = resumeRecord ? record.usage.costUsd : 0
    const priorCompletedSteps = resumeRecord ? record.usage.completedNativeSteps ?? priorSteps : 0
    const priorObservedTokens = resumeRecord ? record.usage.observedTokensLowerBound ?? priorTokens : 0
    const priorObservedCost = resumeRecord ? record.usage.observedCostUsdLowerBound ?? priorCost : 0
    const retainRunAccounting = (observed) => {
      record.usage.nativeSteps = observed.nativeSteps === null ? null : priorSteps + observed.nativeSteps
      record.usage.completedNativeSteps = priorCompletedSteps + observed.completedNativeSteps
      record.usage.observedTokensLowerBound = priorObservedTokens + observed.observedTokensLowerBound
      record.usage.observedCostUsdLowerBound = priorObservedCost + observed.observedCostUsdLowerBound
      record.usage.accountingStatus = observed.accountingStatus
      record.usage.tokens = observed.tokens === null ? null : priorTokens + observed.tokens
      record.usage.costUsd = observed.costUsd === null ? null : priorCost + observed.costUsd
    }
    if (resumeRecord && (priorTokens === null || priorCost === null || priorSteps === null))
      fail("assignment usage is unknown; do not reset counters or resume")
    record.usage.elapsedSeconds = Math.max(record.usage.elapsedSeconds ?? 0, elapsedBefore)
    const resourceBudget = {
      maxNativeSteps: assignment.resources.maxNativeSteps - priorSteps,
      maxMinutes: assignment.resources.maxMinutes - elapsedBefore / 60,
      maxTokens: assignment.resources.maxTokens - priorTokens,
      maxCostUsd: assignment.resources.maxCostUsd - priorCost,
    }
    const prompt = assignmentPrompt(assignment, files.agentReportPath, record)
    const commandArgs = [
      "--standalone",
      "run",
      "--auto",
      "--agent",
      "autonomous",
      "--model",
      assignmentModel(assignment),
      "--format",
      "json",
      "--title",
      `autonomous-${assignment.id}`,
    ]
    if (sessionID) commandArgs.push("--session", sessionID)
    commandArgs.push(prompt)
    const binary = path.resolve(PROFILE_ROOT, "..", "..", "bin", "opencode")
    const run = await runNativeCommand({
      binary,
      args: commandArgs,
      cwd: worktree,
      env,
      budget: resourceBudget,
      cancelFile: lock.cancelPath,
      onProgress: async (observed) => {
        record.sessionId = observed.sessionId ?? record.sessionId
        retainRunAccounting(observed)
        if (observed.tokens !== null) record.usage.lastRunTokens = observed.tokens
        if (observed.costUsd !== null) record.usage.lastRunCostUsd = observed.costUsd
        if (observed.childUsage !== "unknown") record.usage.childExecutionObserved = true
        record.usage.elapsedSeconds = elapsedBefore + observed.elapsedSeconds
        record.checkpoint = {
          savedAt: new Date().toISOString(),
          stage: "running",
          lastCompletedAtomicUnit: `observed completed native step ${record.usage.completedNativeSteps}`,
          agentReportPath: files.agentReportPath,
        }
        await writeAssignmentProgress(files, record, assignment, {})
      },
    })

    retainRunAccounting(run.usage)
    record.usage.elapsedSeconds = elapsedBefore + run.elapsedSeconds

    if (!run.sessionId) {
      record.status = "failed"
      record.stopReason = "native run produced no session ID"
      record.checkpoint = { savedAt: new Date().toISOString(), stage: "failed-before-session-binding", lastCompletedAtomicUnit: null }
      await writeAssignmentProgress(files, record, assignment, {})
      fail("native run did not return a session ID; no retry or fallback was attempted")
    }
    if (sessionID && run.sessionId !== sessionID) {
      record.status = "error"
      record.stopReason = "native run returned a different session ID; recreation may have occurred"
      record.sessionId = run.sessionId
      record.checkpoint = { savedAt: new Date().toISOString(), stage: "session-recreation-detected", lastCompletedAtomicUnit: null }
      await writeAssignmentProgress(files, record, assignment, {})
      fail("resume returned a different session ID; stop and inspect the report")
    }

    record.sessionId = run.sessionId
    let session
    try {
      session = await getNativeSession(worktree, runtimeRoot, run.sessionId, assignment.id)
      if (resumeRecord) validateSessionBinding(resumeRecord.sessionBinding, { data: session })
      else record.sessionBinding = { ...sessionFingerprint(session, worktree, run.sessionId), ...assignmentBinding(record) }
    } catch (error) {
      record.status = "error"
      record.stopReason = error?.message === "session creation fingerprint mismatch"
        ? "session creation fingerprint mismatch; one native run already ran, no retry or replacement attempted"
        : "native session binding lookup failed after run; one native run already ran, no retry or replacement attempted"
      record.checkpoint = { savedAt: new Date().toISOString(), stage: "post-run-binding-error", lastCompletedAtomicUnit: null }
      await writeAssignmentProgress(files, record, assignment, {})
      fail("native session binding could not be verified after the run; stop and inspect the report")
    }

    let children
    try {
      children = await getChildSessions(worktree, runtimeRoot, session, assignment.resources.maxSubagents, assignment.id)
    } catch {
      children = { ids: [], count: null, tokens: null, costUsd: null, status: "unknown" }
    }
    const parentTotals = parentUsage(session)
    record.usage.parentTokens = parentTotals.tokens
    record.usage.parentCostUsd = parentTotals.costUsd
    record.usage.childSessionIds = children.ids
    record.usage.childOutcomes = children.outcomes ?? []
    record.usage.children = children.count
    record.usage.childTokens = children.tokens
    record.usage.childCostUsd = children.costUsd
    record.usage.childNativeSteps = children.count === 0 ? 0 : null
    record.usage.parentNativeSteps = record.usage.nativeSteps
    if (children.count !== 0) record.usage.nativeSteps = null
    record.usage.childrenUsageStatus = children.status
    record.usage.tokens = run.usage.accountingStatus !== "incomplete" && record.usage.tokens !== null && parentTotals.tokens !== null && children.tokens !== null
      ? Math.max(record.usage.tokens, parentTotals.tokens + children.tokens) : null
    record.usage.costUsd = run.usage.accountingStatus !== "incomplete" && record.usage.costUsd !== null && parentTotals.costUsd !== null && children.costUsd !== null
      ? Math.max(record.usage.costUsd, parentTotals.costUsd + children.costUsd) : null
    record.nativeOutcome = session.outcome ?? null
    record.usage.elapsedSeconds = elapsedBefore + run.elapsedSeconds
    const accountingUnknown =
      !Number.isInteger(record.usage.nativeSteps) ||
      !Number.isFinite(record.usage.tokens) ||
      !Number.isFinite(record.usage.costUsd) ||
      children.count === null ||
      (children.count > 0 && record.usage.childNativeSteps === null)
    const cumulativeLimitReached =
      record.usage.nativeSteps >= assignment.resources.maxNativeSteps ||
      record.usage.elapsedSeconds >= assignment.resources.maxMinutes * 60 ||
      children.count > assignment.resources.maxSubagents ||
      (Number.isFinite(record.usage.tokens) && record.usage.tokens >= assignment.resources.maxTokens) ||
      (Number.isFinite(record.usage.costUsd) && record.usage.costUsd >= assignment.resources.maxCostUsd)
    record.usage.parentAccountingStatus = run.usage.accountingStatus
    record.usage.accountingStatus = accountingUnknown
      ? run.usage.accountingStatus === "incomplete" ? "incomplete" : "unknown"
      : "observed"
    record.status =
      ["resource-limit", "native-step-limit"].includes(run.stopReason)
        ? "blocked"
        : run.stopReason === "interrupted"
          ? "interrupted"
          : run.exitCode !== 0
            ? "failed"
            : accountingUnknown || cumulativeLimitReached
              ? "blocked"
              : "checkpointed"
    record.stopReason =
      run.stopReason === "completed"
        ? accountingUnknown
          ? "native-usage-unknown"
          : cumulativeLimitReached
            ? "assignment-resource-limit-reached"
            : run.usage.completedNativeSteps >= 512
              ? "native-input-step-cap-reached"
              : "run-finished-checkpointed"
        : run.stopReason
    try {
      const outcome = await readAssignmentOutcome(files.agentReportPath, assignment)
      if (outcome) {
        record.ownerApprovalRequests = outcome.ownerApprovalRequests
        record.acceptanceCriteriaEvidence = outcome.acceptanceCriteriaEvidence ?? []
        if (record.status === "checkpointed") {
          record.status = outcome.status === "no-independent-work" ? "blocked" : outcome.status
          record.stopReason = outcome.status === "completed" ? "completion" : outcome.status
        }
      }
    } catch {
      record.status = "error"
      record.stopReason = "assignment-outcome-invalid; preserve work and reports"
    }
    record.updatedAt = new Date().toISOString()
    record.checkpoint = {
      savedAt: record.updatedAt,
      stage: record.status,
      lastCompletedAtomicUnit: `observed completed native step ${record.usage.completedNativeSteps}`,
      agentReportPath: files.agentReportPath,
      nativeSessionId: run.sessionId,
      creationFingerprint: record.sessionBinding,
    }
    await writeAssignmentProgress(files, record, assignment, {})
    return {
      version: 1,
      operation: sessionID ? "resume" : "new",
      assignmentId: assignment.id,
      ...assignmentBinding(record),
      publicationAvailability: record.publicationAvailability,
      sessionId: run.sessionId,
      status: record.status,
      stopReason: record.stopReason,
      usage: record.usage,
      agentReportPath: files.agentReportPath,
      nativeProfile: nativeProfile ?? null,
      setupBranch: gitState?.branch,
    }
  } finally {
    await lock.release()
  }
}

async function getChildSessions(worktree, runtimeRoot, session, maxSubagents, assignmentId) {
  const response = nativeJsonCommand(
    PROFILE_ROOT,
    worktree,
    runtimeRoot,
    ["api", "get", `/api/session?parentID=${encodeURIComponent(session.id)}&limit=${maxSubagents + 1}`],
    assignmentId,
  )
  if (!Array.isArray(response?.data) || response.cursor?.next) fail("native child-session accounting is unavailable or incomplete")
  if (response.data.length > maxSubagents) fail("assignment child-session budget was exceeded")
  let tokens = 0
  let costUsd = 0
  let known = true
  const ids = []
  const outcomes = []
  for (const child of response.data) {
    if (child.parentID !== session.id || child.projectID !== session.projectID || child.location?.directory !== worktree)
      fail("native child session does not match the assignment")
    ids.push(child.id)
    outcomes.push({ id: child.id, outcome: ["succeeded", "failed", "interrupted"].includes(child.outcome) ? child.outcome : null })
    const childTokens = child.tokens && [child.tokens.input, child.tokens.output, child.tokens.reasoning, child.tokens.cache?.read, child.tokens.cache?.write].every(Number.isFinite)
      ? child.tokens.input + child.tokens.output + child.tokens.reasoning + child.tokens.cache.read + child.tokens.cache.write
      : undefined
    if (childTokens === undefined || !Number.isFinite(child.cost)) known = false
    if (childTokens !== undefined) tokens += childTokens
    if (Number.isFinite(child.cost)) costUsd += child.cost
  }
  return { ids, outcomes, count: response.data.length, tokens: known ? tokens : null, costUsd: known ? costUsd : null, status: known ? "observed" : "unknown" }
}

function parentUsage(session) {
  const tokens = session.tokens && [session.tokens.input, session.tokens.output, session.tokens.reasoning, session.tokens.cache?.read, session.tokens.cache?.write].every(Number.isFinite)
    ? session.tokens.input + session.tokens.output + session.tokens.reasoning + session.tokens.cache.read + session.tokens.cache.write
    : null
  return { tokens, costUsd: Number.isFinite(session.cost) ? session.cost : null }
}

function checkCumulativeBudget(assignment, record, children) {
  if (
    !Number.isInteger(record.usage?.nativeSteps) ||
    record.usage.nativeSteps < 0 ||
    !Number.isFinite(record.usage?.elapsedSeconds) ||
    record.usage.elapsedSeconds < 0 ||
    !Number.isFinite(Date.parse(record.assignmentStartedAt))
  )
    fail("assignment checkpoint accounting is invalid; preserve counters and stop")
  if (record.usage.nativeSteps >= assignment.resources.maxNativeSteps)
    fail("assignment native step budget is exhausted")
  if (record.usage.elapsedSeconds >= assignment.resources.maxMinutes * 60)
    fail("assignment time budget is exhausted")
  if (!Number.isInteger(children.count) || children.count < 0 || children.count > assignment.resources.maxSubagents)
    fail("assignment child-session count is unknown or exhausted")
  if (!Number.isFinite(record.usage.tokens) || !Number.isFinite(record.usage.costUsd))
    fail("assignment usage is unknown; do not reset counters or resume")
  if (
    children.count > 0 &&
    (!Number.isFinite(children.tokens) ||
      !Number.isFinite(children.costUsd) ||
      !Number.isInteger(record.usage.childNativeSteps) ||
      record.usage.childNativeSteps < 0)
  )
    fail("child usage is unknown; do not assume parent totals include children")
  const totalTokens = record.usage.tokens
  const totalCost = record.usage.costUsd
  if (totalTokens >= assignment.resources.maxTokens || totalCost >= assignment.resources.maxCostUsd)
    fail("assignment token or cost budget is exhausted")
}

async function newAssignment(args) {
  const runtime = await validateRuntime(args)
  const { assignment, assignmentPath, runtimeRoot, stateRoot } = runtime
  if (assignment.status !== "approved") fail("assignment is not owner-approved")
  validateIssue(assignment.issue)
  validateResources(assignment.resources)
  validateModelSelection(assignment.models)
  if (!assignment.branch || assignment.branch === EXPECTED_BRANCH)
    fail("the setup-only branch cannot execute a reliability assignment")
  const gitState = validateWorktree(assignment, runtime.worktree)
  if (assignment.branch !== gitState.branch) fail("assignment branch changed during preflight")
  const ownerValidation = await readOwnerValidation(stateRoot)
  verifyOpenCodeVersion(runtime.worktree, runtimeRoot)
  const nativeProfile = await verifyNativeProfile(runtime.worktree, runtimeRoot, assignment.id)
  const identity = await verifyOwnerAuth(ownerValidation, runtime.worktree, runtimeRoot, assignment.id)
  return runAssignment(runtime, { identity, nativeProfile, gitState })
}

async function resumeAssignment(args) {
  if (!args.sessionId) fail("resume requires --session-id; it never creates a replacement session")
  const runtime = await validateRuntime(args)
  const { assignment, assignmentBytes, runtimeRoot, stateRoot, worktree, coordination } = runtime
  if (assignment.status !== "approved") fail("resumed assignment is not owner-approved")
  validateIssue(assignment.issue)
  validateResources(assignment.resources)
  validateModelSelection(assignment.models)
  if (!assignment.branch || assignment.branch === EXPECTED_BRANCH)
    fail("the setup-only branch cannot execute a reliability assignment")
  const gitState = validateWorktree(assignment, worktree, { allowDirty: true })
  if (assignment.branch !== gitState.branch) fail("current worktree branch does not match the assignment")

  const recordPath = path.join(stateRoot, "assignments", `${assignment.id}.json`)
  await regularFileWithoutSymlink(recordPath, "assignment checkpoint")
  let record
  try {
    record = JSON.parse(await readFile(recordPath, "utf8"))
  } catch {
    fail("assignment checkpoint is invalid")
  }
  if (
    record.version !== 1 ||
    record.assignmentId !== assignment.id ||
    record.lane !== "reliability" ||
    record.worktree !== worktree ||
    record.branch !== assignment.branch ||
    record.baseSha !== assignment.base.sha
  )
    fail("assignment checkpoint binding is invalid")
  if (record.assignmentSha256 !== createHash("sha256").update(assignmentBytes).digest("hex"))
    fail("assignment changed since the saved checkpoint; create a separately approved assignment")
  if (!record.sessionBinding || !record.checkpoint?.savedAt || !record.agentReportPath)
    fail("resume checkpoint is missing; stop before prompt")
  await validatePrivateAssignment(runtime, record)
  if (!Number.isFinite(Date.parse(record.checkpoint.savedAt))) fail("resume checkpoint timestamp is invalid")
  const expectedAgentReportDirectory = path.join(coordination.reportDirectory, "agent", assignment.id)
  const expectedAgentReportPath = path.join(expectedAgentReportDirectory, "progress.md")
  const expectedLauncherReportPath = path.join(coordination.reportDirectory, "launcher", `${assignment.id}.json`)
  if (record.agentReportPath !== expectedAgentReportPath || record.launcherReportPath !== expectedLauncherReportPath)
    fail("checkpoint report path does not match the assigned reliability report directory")
  for (const directory of [
    path.dirname(expectedAgentReportDirectory),
    expectedAgentReportDirectory,
    path.dirname(expectedLauncherReportPath),
  ]) {
    if (!(await directoryWithoutSymlink(directory, "assignment report directory")))
      fail("assignment report directory is missing")
    if ((await realpath(directory)) !== directory) fail("assignment report directory is not canonical")
  }
  await regularFileWithoutSymlink(expectedAgentReportPath, "assignment agent report")
  await regularFileWithoutSymlink(expectedLauncherReportPath, "assignment launcher report")
  if (record.sessionId !== args.sessionId || record.sessionBinding.id !== args.sessionId)
    fail("resume session ID does not match the saved assignment binding")
  if (!["checkpointed", "interrupted", "blocked"].includes(record.status))
    fail("assignment is not in a resumable state")

  const ownerValidation = await readOwnerValidation(stateRoot)
  verifyOpenCodeVersion(worktree, runtimeRoot)
  const nativeProfile = await verifyNativeProfile(worktree, runtimeRoot, assignment.id)
  const identity = await verifyOwnerAuth(ownerValidation, worktree, runtimeRoot, assignment.id)

  let session
  try {
    session = await getNativeSession(worktree, runtimeRoot, args.sessionId, assignment.id)
    validateSessionBinding(record.sessionBinding, { data: session })
  } catch {
    fail("native resume lookup or binding validation failed; stop before prompt")
  }
  const children = await getChildSessions(worktree, runtimeRoot, session, assignment.resources.maxSubagents, assignment.id)
  // Native session totals cover finished observations only; they cannot repair
  // an interrupted, unobservable ledger or establish exact child step counts.
  checkCumulativeBudget(assignment, record, children)
  const parent = parentUsage(session)
  if (record.usage.parentTokens !== null && parent.tokens !== null && parent.tokens < record.usage.parentTokens)
    fail("native cumulative token usage decreased; preserve counters and stop")
  if (record.usage.parentCostUsd !== null && parent.costUsd !== null && parent.costUsd < record.usage.parentCostUsd)
    fail("native cumulative cost decreased; preserve counters and stop")
  if (record.usage.childTokens !== null && children.tokens !== null && children.tokens < record.usage.childTokens)
    fail("native child token accounting decreased; preserve counters and stop")
  if (record.usage.childCostUsd !== null && children.costUsd !== null && children.costUsd < record.usage.childCostUsd)
    fail("native child cost accounting decreased; preserve counters and stop")
  record.usage.parentTokens = parent.tokens
  record.usage.parentCostUsd = parent.costUsd
  record.usage.childSessionIds = children.ids
  record.usage.childOutcomes = children.outcomes ?? []
  record.usage.children = children.count
  record.usage.childTokens = children.tokens
  record.usage.childCostUsd = children.costUsd
  record.usage.childrenUsageStatus = children.status
  if (children.count === 0) record.usage.childNativeSteps = 0
  record.usage.tokens = parent.tokens !== null && children.tokens !== null ? Math.max(record.usage.tokens, parent.tokens + children.tokens) : null
  record.usage.costUsd = parent.costUsd !== null && children.costUsd !== null ? Math.max(record.usage.costUsd, parent.costUsd + children.costUsd) : null
  record.usage.elapsedSeconds = Math.max(
    record.usage.elapsedSeconds ?? 0,
    Math.max(0, Math.round((Date.now() - Date.parse(record.assignmentStartedAt)) / 1000)),
  )
  checkCumulativeBudget(assignment, record, children)
  return runAssignment(runtime, { identity, nativeProfile, gitState, resumeRecord: record, sessionID: args.sessionId })
}

async function cancelAssignment(args) {
  if (args.lane !== "reliability" || !args.worktree || !args.assignment)
    fail("cancel requires --lane reliability, --worktree, and --assignment")
  const home = await realpath(process.env.HOME ?? "")
  const worktree = await realpath(path.resolve(args.worktree)).catch(() => undefined)
  if (worktree !== path.join(home, "code", "cardputer-lab-reliability"))
    fail("selected worktree is not the reliability lane worktree")
  const { assignment } = await readAssignment(args.assignment, worktree)
  const stateRoot = path.join(home, ".local", "share", "opencode-autonomous", "reliability", "state", "opencode")
  const lockPath = path.join(stateRoot, "locks", `${assignment.id}.json`)
  if (!(await exists(lockPath)))
    return { version: 1, operation: "cancel", status: "no-active-launcher-run", assignmentId: assignment.id }
  await regularFileWithoutSymlink(lockPath, "assignment lock")
  let lock
  try {
    lock = JSON.parse(await readFile(lockPath, "utf8"))
  } catch {
    fail("assignment lock is ambiguous; owner recovery is required")
  }
  if (lock.assignmentId !== assignment.id || !/^[a-f0-9]{32}$/.test(lock.runToken ?? "") || !Number.isInteger(lock.pid))
    fail("assignment lock is ambiguous; owner recovery is required")
  try {
    process.kill(lock.pid, 0)
  } catch {
    fail("assignment lock appears stale; owner recovery is required, never force-unlock")
  }
  const cancellationDirectory = path.join(stateRoot, "cancellations")
  await ensureDirectory(cancellationDirectory, "cancellation directory", { privateMode: true })
  const cancellationPath = path.join(cancellationDirectory, `${lock.runToken}.json`)
  try {
    await writeJsonExclusive(cancellationPath, {
      version: 1,
      assignmentId: assignment.id,
      runToken: lock.runToken,
      requestedAt: new Date().toISOString(),
    })
  } catch (error) {
    if (error.code === "EEXIST")
      return { version: 1, operation: "cancel", status: "cancellation-already-requested", assignmentId: assignment.id }
    throw error
  }
  return { version: 1, operation: "cancel", status: "cancellation-requested", assignmentId: assignment.id }
}

function parseArgs(argv) {
  const [operation, ...rest] = argv
  if (!operation || !["prepare", "refresh", "new", "resume", "cancel"].includes(operation))
    fail("expected prepare, refresh, new, resume, or cancel")
  const args = { operation }
  for (let index = 0; index < rest.length; index += 1) {
    const option = rest[index]
    if (!["--lane", "--worktree", "--assignment", "--session-id"].includes(option))
      fail(`unknown option: ${option}`)
    const value = rest[index + 1]
    if (!value || value.startsWith("--")) fail(`${option} requires a value`)
    const key = option === "--session-id" ? "sessionId" : option.slice(2)
    if (args[key] !== undefined) fail(`${option} may be provided only once`)
    args[key] = value
    index += 1
  }
  return args
}

async function main() {
  const args = parseArgs(process.argv.slice(2))
  const handlers = { prepare, refresh, new: newAssignment, resume: resumeAssignment, cancel: cancelAssignment }
  const handler = handlers[args.operation]
  if (!handler) fail(`${args.operation} is not implemented yet`)
  const result = await handler(args)
  process.stdout.write(`${JSON.stringify(result)}\n`)
  if (["blocked", "failed", "interrupted", "error"].includes(result.status)) process.exitCode = 1
}

main().catch((error) => {
  process.stderr.write(`autonomous launcher: ${error instanceof Error ? error.message : "unexpected failure"}\n`)
  process.exitCode = 1
})
