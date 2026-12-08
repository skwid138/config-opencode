import { createHash } from "node:crypto"
import { lstat, readFile, realpath } from "node:fs/promises"
import path from "node:path"

const fail = (message) => { throw new Error(message) }
const stable = (value) => Array.isArray(value) ? value.map(stable) : value && typeof value === "object"
  ? Object.fromEntries(Object.keys(value).sort().map((key) => [key, stable(value[key])])) : value
export const authorityDigest = (value) => createHash("sha256").update(JSON.stringify(stable(value))).digest("hex")

// Small, versioned revision manifest, not an SBOM or a source deployment system.
export const AUTHORITY_SOURCE_FILES = [
  "launch.zsh", "config/opencode.jsonc", "config/AGENTS.md", "lib/launcher.mjs", "lib/runner.mjs",
  "lib/preflight.mjs", "lib/execution-state.mjs", "lib/publication.mjs", "lib/publication-gitleaks.toml",
  "lib/worktree-lock.mjs", "lib/lifecycle.mjs", "lib/authority-binding.mjs", "lib/git-identity.mjs",
]

export async function configurationBinding(profileRoot, manifest, { runtimeRoot, gitIdentity = null } = {}) {
  const names = ["AGENTS.md", "opencode.jsonc"]
  const agreementPath = path.join(path.resolve(profileRoot, "..", "..", "..", ".."), "code", "cardputer-lab", "CLAUDE.md")
  if (!runtimeRoot || JSON.stringify(Object.keys(manifest.files ?? {}).sort()) !== JSON.stringify(names) ||
    names.some((name) => manifest.files[name]?.source !== path.join(profileRoot, "config", name) ||
      manifest.files[name]?.deployed !== path.join(runtimeRoot, "config", "opencode", name)) ||
    !Array.isArray(manifest.externalInstructions) || manifest.externalInstructions.length !== 1 || manifest.externalInstructions[0]?.path !== agreementPath)
    fail("manifest authority source binding is invalid")
  const fileDigest = async (filepath) => {
    const info = await lstat(filepath)
    if (!info.isFile() || info.isSymbolicLink() || await realpath(filepath) !== filepath)
      fail("original configuration source revision must use canonical regular files")
    return createHash("sha256").update(await readFile(filepath)).digest("hex")
  }
  const sources = {}
  for (const relative of AUTHORITY_SOURCE_FILES) {
    const filepath = path.join(profileRoot, relative)
    sources[relative] = await fileDigest(filepath)
  }
  const deployed = {}
  for (const [name, file] of Object.entries(manifest.files)) {
    deployed[name] = await fileDigest(file.deployed)
    if (deployed[name] !== file.sha256 || deployed[name] !== sources[`config/${name}`]) fail("original configuration deployment changed during preflight")
  }
  const externalInstructions = []
  for (const entry of manifest.externalInstructions) {
    const sha256 = await fileDigest(entry.path)
    if (sha256 !== entry.sha256) fail("original configuration agreement changed during preflight")
    externalInstructions.push({ path: entry.path, sha256 })
  }
  return { version: 1, sources, deployed, externalInstructions, gitIdentity }
}

function select(value, keys) {
  return Object.fromEntries(keys.filter((key) => value[key] !== undefined).map((key) => [key, value[key]]))
}

export function effectiveAuthorityDigest(entries, agents, { activePushCommand = null, approvedPushCommand = null } = {}) {
  // Hash authority-bearing configuration only, not source-entry timestamps,
  // process IDs/ports or provider model catalogs. Preserve policy/rule order.
  if (activePushCommand !== null && activePushCommand !== approvedPushCommand) fail("effective publication command exceeds original assignment authority")
  const documents = entries.filter((entry) => entry.type === "document").map((entry) => ({ path: entry.path,
    info: select(entry.info, ["model", "default_agent", "shell", "permissions", "policies", "agents", "commands", "providers", "integrations",
      "mcp", "plugins", "skills", "instructions", "references", "experimental", "tools", "automation", "automations"]) }))
  // The reviewed single env-expanded publication slot may be disabled when
  // target/auth checks fail. This permitted contraction is not config drift;
  // its maximum exact command is independently bound to original push authority.
  for (const document of documents) document.info.policies = document.info.policies?.map((rule) =>
    rule.action === "tool.use" && rule.effect === "allow" && rule.resource === `shell:${activePushCommand ?? ""}`
      ? { ...rule, resource: "shell:<validated-assignment-publication-slot>" } : rule)
  const effectiveAgents = agents.map((agent) => select(agent, ["id", "name", "mode", "model", "request", "system", "instructions", "description", "steps", "permissions"]))
    .sort((a, b) => a.id.localeCompare(b.id))
  if (new Set(effectiveAgents.map((agent) => agent.id)).size !== effectiveAgents.length) fail("duplicate effective native agent metadata")
  return authorityDigest({ version: 1, sources: entries.map((entry) => select(entry, ["type", "path"])), documents, agents: effectiveAgents, approvedPushCommand })
}

export function authenticationBinding(identity) {
  return { credentialId: identity.credentialId, approvedCredentialIds: [...identity.approvedCredentialIds].sort() }
}

export function validateOriginalBinding(record, configuration, { identity, effectiveAuthoritySha256 } = {}) {
  const original = record.originalBinding
  if (original?.version !== 1 || record.originalBindingSha256 !== authorityDigest(original))
    fail("original configuration/authentication binding is missing or incompatible; owner-approved continuation required")
  if (authorityDigest(original.configuration) !== authorityDigest(configuration))
    fail("original configuration or source revision changed; owner-approved continuation required")
  if (identity && authorityDigest(original.authentication) !== authorityDigest(authenticationBinding(identity)))
    fail("original authentication credential binding changed; owner reauthorization/continuation required")
  if (effectiveAuthoritySha256 && original.effectiveAuthoritySha256 !== effectiveAuthoritySha256)
    fail("original effective configuration authority changed; owner-approved continuation required")
  for (const binding of [record.checkpoint, record.sessionBinding, record.checkpoint?.creationFingerprint].filter(Boolean))
    if (binding.originalBindingSha256 !== record.originalBindingSha256) fail("original configuration binding differs across saved checkpoints")
}
