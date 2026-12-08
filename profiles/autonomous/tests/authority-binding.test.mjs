import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import test from "node:test"
import { AUTHORITY_SOURCE_FILES, configurationBinding, effectiveAuthorityDigest } from "../lib/authority-binding.mjs"

test("revision fingerprints never follow extra manifest-supplied files or instruction paths", async (t) => {
  const home = await realpath(await mkdtemp(path.join(os.tmpdir(), "autonomous-binding-")))
  t.after(() => rm(home, { recursive: true, force: true }))
  const profile = path.join(home, ".config", "opencode", "profiles", "autonomous")
  const runtimeRoot = path.join(home, "private-runtime")
  const bytes = "Synthetic public authority source.\n"
  const sha256 = createHash("sha256").update(bytes).digest("hex")
  for (const relative of AUTHORITY_SOURCE_FILES) {
    const file = path.join(profile, relative)
    await mkdir(path.dirname(file), { recursive: true })
    await writeFile(file, bytes)
  }
  const files = {}
  for (const name of ["opencode.jsonc", "AGENTS.md"]) {
    const deployed = path.join(runtimeRoot, "config", "opencode", name)
    await mkdir(path.dirname(deployed), { recursive: true })
    await writeFile(deployed, bytes)
    files[name] = { source: path.join(profile, "config", name), deployed, sha256 }
  }
  const agreement = path.join(home, "code", "cardputer-lab", "CLAUDE.md")
  await mkdir(path.dirname(agreement), { recursive: true })
  await writeFile(agreement, bytes)
  const manifest = { files, externalInstructions: [{ path: agreement, sha256 }] }
  assert.equal((await configurationBinding(profile, manifest, { runtimeRoot })).externalInstructions[0].sha256, sha256)
  const unapproved = path.join(home, "never-read-unapproved-path")
  for (const changed of [
    { ...manifest, files: { ...files, extra: { deployed: unapproved, sha256 } } },
    { ...manifest, externalInstructions: [...manifest.externalInstructions, { path: unapproved, sha256 }] },
    { ...manifest, files: { ...files, "AGENTS.md": { ...files["AGENTS.md"], deployed: unapproved } } },
  ]) await assert.rejects(configurationBinding(profile, changed, { runtimeRoot }), /manifest authority source binding is invalid/)
})

test("effective authority ignores process/catalog decoration, not selected agent instructions models limits or permissions", () => {
  const entries = [{ type: "document", path: "/synthetic/config", info: { shell: "/bin/sh", policies: [
    { action: "provider.use", resource: "*", effect: "deny" }, { action: "provider.use", resource: "github-copilot", effect: "allow" },
  ], instructions: ["/synthetic/agreement"], commands: {} } }]
  const agents = [{ id: "autonomous", mode: "primary", steps: 512, model: { providerID: "github-copilot", id: "approved", variant: "high" },
    permissions: [{ action: "read", resource: "*", effect: "allow" }], instructions: "Original instructions", request: { settings: {}, headers: {}, body: {} } }]
  const original = effectiveAuthorityDigest(entries, agents)
  assert.equal(effectiveAuthorityDigest(entries.map((entry) => ({ ...entry, pid: 123, port: 4321, timestamp: 99, catalog: ["changing"] })), agents), original)
  for (const patch of [{ model: { ...agents[0].model, id: "unapproved" } }, { steps: 1024 }, { instructions: "Changed instructions" },
    { permissions: [{ action: "*", resource: "*", effect: "allow" }] }, { request: { settings: { reasoning: "other" } } }])
    assert.notEqual(effectiveAuthorityDigest(entries, [{ ...agents[0], ...patch }]), original)
  const reordered = structuredClone(entries)
  reordered[0].info.policies.reverse()
  assert.notEqual(effectiveAuthorityDigest(reordered, agents), original)
})

test("publication slot normalization permits only the exact approved maximum or its empty contraction", () => {
  const command = "git push --no-follow-tags fixture HEAD:refs/heads/test/synthetic-feature"
  const entries = [{ type: "document", path: "/synthetic/config", info: { policies: [
    { action: "tool.use", resource: "shell:git push *", effect: "deny" },
    { action: "tool.use", resource: "shell:node --test owned.test.mjs", effect: "allow" },
    { action: "tool.use", resource: `shell:${command}`, effect: "allow" },
  ] } }]
  const active = { activePushCommand: command, approvedPushCommand: command }
  const original = effectiveAuthorityDigest(entries, [], active)
  const contracted = structuredClone(entries)
  contracted[0].info.policies[2].resource = "shell:"
  assert.equal(effectiveAuthorityDigest(contracted, [], { activePushCommand: null, approvedPushCommand: command }), original)
  for (const context of [
    { activePushCommand: `${command}-other`, approvedPushCommand: command },
    { activePushCommand: command, approvedPushCommand: null },
  ]) assert.throws(() => effectiveAuthorityDigest(entries, [], context), /exceeds original assignment authority/)
  assert.notEqual(effectiveAuthorityDigest(contracted, [], { activePushCommand: null, approvedPushCommand: null }), original,
    "normalization must still bind the immutable exact approved maximum")
  for (const resource of ["shell:node other-owned-script.mjs", "shell:*"]) {
    const changed = structuredClone(entries)
    changed[0].info.policies[1].resource = resource
    assert.notEqual(effectiveAuthorityDigest(changed, [], active), original, "unrelated shell permission changes remain authority drift")
  }
  const broad = structuredClone(entries)
  broad[0].info.policies.push({ action: "tool.use", resource: "shell:*", effect: "allow" })
  assert.notEqual(effectiveAuthorityDigest(broad, [], active), original)
  const reordered = structuredClone(entries)
  reordered[0].info.policies.reverse()
  assert.notEqual(effectiveAuthorityDigest(reordered, [], active), original, "last-match policy order is not normalized away")
})
