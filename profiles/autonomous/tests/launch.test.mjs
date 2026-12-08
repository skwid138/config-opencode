import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { mkdtemp, mkdir, readFile, readdir, rm, lstat, realpath, rename, writeFile, cp, chmod, symlink, link } from "node:fs/promises"
import os from "node:os"
import { execFileSync, spawnSync } from "node:child_process"
import { fileURLToPath } from "node:url"
import path from "node:path"
import test from "node:test"
import { acquireWorktreeLock } from "../lib/worktree-lock.mjs"

const profileRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const launcher = path.join(profileRoot, "launch.zsh")

test("launcher entrypoint is directly executable", async () => {
  assert.notEqual((await lstat(launcher)).mode & 0o111, 0)
})

test("help describes the explicit reliability-lane operations without side effects", () => {
  const result = spawnSync("/bin/zsh", ["-f", launcher, "--help"], {
    cwd: profileRoot,
    encoding: "utf8",
    env: { PATH: `${path.dirname(process.execPath)}:/usr/bin:/bin`, HOME: "/tmp/autonomous-help-only" },
  })

  assert.equal(result.error, undefined)
  assert.equal(result.status, 0, result.stderr)
  assert.match(result.stdout, /prepare\|refresh\|new\|resume\|cancel/)
  assert.match(result.stdout, /--lane reliability/)
})

test("prepare creates isolated XDG roots and integrity-recorded copies", async (t) => {
  const tempRoot = await mkdtemp(path.join(os.tmpdir(), "autonomous-prepare-"))
  t.after(() => rm(tempRoot, { recursive: true, force: true }))

  await mkdir(path.join(tempRoot, "home"), { recursive: true })
  const home = await realpath(path.join(tempRoot, "home"))
  const worktree = path.join(home, "code", "cardputer-lab-reliability")
  const assignment = path.join(tempRoot, "assignment.json")
  await mkdir(worktree, { recursive: true })
  await writeFile(
    assignment,
    JSON.stringify({
        version: 1,
        id: "synthetic-prepare",
        status: "proposed",
        lane: "reliability",
        worktree,
        base: { ref: "main", sha: "2ab9a75c3ef227ca8541f855d8836b66642f8840" },
        branch: "chore/autonomous-reliability-setup",
        issue: null,
        objective: "Synthetic preparation only",
        scope: ["synthetic.txt"],
        exclusions: ["model execution"],
        acceptanceCriteria: ["runtime copies match profile templates"],
        models: {
          primary: "github-copilot/gpt-6.2-sol#high",
          approved: ["gpt-6.2-sol", "gpt-6.1-sol", "gpt-6.1-terra", "gpt-6-luna"],
        },
        resources: { maxSteps: null, maxMinutes: null, maxTokens: null, maxCostUsd: null },
    }) + "\n",
  )

  // Inject a filesystem failure into this owned prepare process, not the host.
  const failedPrepare = spawnSync(process.execPath, ["--input-type=module", "-e", `
    import fs from "node:fs";
    import {syncBuiltinESMExports} from "node:module";
    fs.promises.copyFile = async () => { throw new Error("synthetic copy failure") };
    syncBuiltinESMExports();
    process.argv = [process.execPath, ${JSON.stringify(path.join(profileRoot, "lib", "launcher.mjs"))}, "prepare", "--lane", "reliability", "--worktree", ${JSON.stringify(worktree)}, "--assignment", ${JSON.stringify(assignment)}];
    await import(${JSON.stringify(path.join(profileRoot, "lib", "launcher.mjs"))});
  `], { cwd: profileRoot, encoding: "utf8", env: { PATH: `${path.dirname(process.execPath)}:/usr/bin:/bin`, HOME: home, USER: "synthetic" } })
  assert.notEqual(failedPrepare.status, 0)
  assert.match(failedPrepare.stderr, /synthetic copy failure/)
  await assert.rejects(lstat(path.join(home, ".local", "share", "opencode-autonomous", "reliability")), { code: "ENOENT" })

  const result = spawnSync(
    "/bin/zsh",
    ["-f", launcher, "prepare", "--lane", "reliability", "--worktree", worktree, "--assignment", assignment],
    {
      cwd: profileRoot,
      encoding: "utf8",
      env: { PATH: `${path.dirname(process.execPath)}:/usr/bin:/bin`, HOME: home, USER: "synthetic" },
    },
  )

  assert.equal(result.error, undefined)
  assert.equal(result.status, 0, result.stderr)

  const runtime = path.join(home, ".local", "share", "opencode-autonomous", "reliability")
  const configDir = path.join(runtime, "config", "opencode")
  const deployedConfig = path.join(configDir, "opencode.jsonc")
  const deployedInstructions = path.join(configDir, "AGENTS.md")
  const sourceConfig = path.join(profileRoot, "config", "opencode.jsonc")
  const sourceInstructions = path.join(profileRoot, "config", "AGENTS.md")
  const manifestPath = path.join(runtime, "state", "opencode", "deployment.json")

  for (const root of ["config", "data", "state", "cache"]) {
    assert.ok((await lstat(path.join(runtime, root, "opencode"))).isDirectory(), `${root} root`)
  }
  assert.deepEqual(await readFile(deployedConfig), await readFile(sourceConfig))
  assert.deepEqual(await readFile(deployedInstructions), await readFile(sourceInstructions))
  assert.equal((await lstat(deployedConfig)).isSymbolicLink(), false)
  assert.equal((await lstat(deployedInstructions)).isSymbolicLink(), false)

  const manifest = JSON.parse(await readFile(manifestPath, "utf8"))
  assert.equal(manifest.version, 1)
  assert.equal(
    manifest.files["opencode.jsonc"].sha256,
    createHash("sha256").update(await readFile(sourceConfig)).digest("hex"),
  )
  assert.equal(
    manifest.files["AGENTS.md"].sha256,
    createHash("sha256").update(await readFile(sourceInstructions)).digest("hex"),
  )
  assert.equal(JSON.parse(await readFile(path.join(runtime, "state", "opencode", "assignment.json"), "utf8")).status, "proposed")
  assert.deepEqual(await readdir(path.join(runtime, "data", "opencode")), [])
})

test("refresh refuses tampered deployment without rewriting any deployed bytes", async (t) => {
  const tempRoot = await mkdtemp(path.join(os.tmpdir(), "autonomous-refresh-"))
  t.after(() => rm(tempRoot, { recursive: true, force: true }))

  const home = await realpath(tempRoot)
  const worktree = path.join(home, "code", "cardputer-lab-reliability")
  const assignment = path.join(home, "assignment.json")
  await mkdir(worktree, { recursive: true })
  await writeFile(
    assignment,
    JSON.stringify({
      version: 1,
      id: "synthetic-refresh",
      status: "proposed",
      lane: "reliability",
      worktree,
      base: { ref: "main", sha: "2ab9a75c3ef227ca8541f855d8836b66642f8840" },
      branch: "chore/autonomous-reliability-setup",
      issue: null,
      objective: "Synthetic preparation only",
      scope: ["synthetic.txt"],
      exclusions: ["model execution"],
      acceptanceCriteria: ["refresh restores reviewed profile copies"],
      models: {
        primary: "github-copilot/gpt-6.2-sol#high",
        approved: ["gpt-6.2-sol", "gpt-6.1-sol", "gpt-6.1-terra", "gpt-6-luna"],
      },
      resources: { maxSteps: null, maxMinutes: null, maxTokens: null, maxCostUsd: null },
    }) + "\n",
  )

  const env = {
    PATH: `${path.dirname(process.execPath)}:/usr/bin:/bin`,
    HOME: home,
    USER: "synthetic",
  }
  const prepare = spawnSync(
    "/bin/zsh",
    ["-f", launcher, "prepare", "--lane", "reliability", "--worktree", worktree, "--assignment", assignment],
    { cwd: profileRoot, encoding: "utf8", env },
  )
  assert.equal(prepare.status, 0, prepare.stderr)

  const runtime = path.join(home, ".local", "share", "opencode-autonomous", "reliability")
  const deployedConfig = path.join(runtime, "config", "opencode", "opencode.jsonc")
  const sourceConfig = path.join(profileRoot, "config", "opencode.jsonc")
  await writeFile(deployedConfig, "{\"unexpected\":true}\n")
  const manifestPath = path.join(runtime, "state", "opencode", "deployment.json")
  const beforeManifest = await readFile(manifestPath)

  const refresh = spawnSync(
    "/bin/zsh",
    ["-f", launcher, "refresh", "--lane", "reliability", "--worktree", worktree, "--assignment", assignment],
    { cwd: profileRoot, encoding: "utf8", env },
  )

  assert.equal(refresh.error, undefined)
  assert.notEqual(refresh.status, 0, refresh.stderr)
  assert.match(refresh.stderr, /deployed config digest mismatch/)
  assert.equal(await readFile(deployedConfig, "utf8"), "{\"unexpected\":true}\n")
  assert.deepEqual(await readFile(manifestPath), beforeManifest)
  const manifest = JSON.parse(await readFile(path.join(runtime, "state", "opencode", "deployment.json"), "utf8"))
  assert.equal(
    manifest.files["opencode.jsonc"].sha256,
    createHash("sha256").update(await readFile(sourceConfig)).digest("hex"),
  )
})

test("clean source refresh is permitted, while torn manifest and partial roots fail without writes", async (t) => {
  const home = await realpath(await mkdtemp(path.join(os.tmpdir(), "autonomous-refresh-integrity-")))
  t.after(() => rm(home, { recursive: true, force: true }))
  const profile = path.join(home, ".config", "opencode", "profiles", "autonomous")
  await cp(profileRoot, profile, { recursive: true })
  const worktree = path.join(home, "code", "cardputer-lab-reliability")
  const reference = path.join(home, "code", "cardputer-lab")
  await mkdir(worktree, { recursive: true })
  await mkdir(reference, { recursive: true })
  await writeFile(path.join(reference, "CLAUDE.md"), "Synthetic agreement\n")
  const configPath = path.join(profile, "config", "opencode.jsonc")
  const config = JSON.parse(await readFile(configPath, "utf8"))
  config.instructions = [path.join(reference, "CLAUDE.md")]
  await writeFile(configPath, JSON.stringify(config))
  const assignment = path.join(home, "assignment.json")
  await writeFile(assignment, JSON.stringify({ version: 1, id: "refresh-integrity", lane: "reliability", status: "proposed", worktree, base: { ref: "main", sha: "2ab9a75c3ef227ca8541f855d8836b66642f8840" }, branch: "chore/autonomous-reliability-setup", issue: null, objective: "Synthetic refresh", scope: ["fixture"], exclusions: [], acceptanceCriteria: ["integrity"], models: { primary: "github-copilot/gpt-6.2-sol#high", approved: ["gpt-6.2-sol"] } }))
  const env = { HOME: home, USER: "synthetic", PATH: `${path.dirname(process.execPath)}:/usr/bin:/bin` }
  const invoke = (operation) => spawnSync("/bin/zsh", ["-f", path.join(profile, "launch.zsh"), operation, "--lane", "reliability", "--worktree", worktree, "--assignment", assignment], { cwd: home, env, encoding: "utf8", timeout: 5000 })
  const runtime = path.join(home, ".local", "share", "opencode-autonomous", "reliability")
  await mkdir(path.join(runtime, "config", "opencode"), { recursive: true, mode: 0o700 })
  await writeFile(path.join(runtime, "partial-owned-fixture"), "partial prepare, never native/authenticated\n")
  assert.match(invoke("prepare").stderr, /runtime already exists/)
  assert.match(invoke("refresh").stderr, /deployment manifest is missing/)
  assert.equal(await readFile(path.join(runtime, "partial-owned-fixture"), "utf8"), "partial prepare, never native/authenticated\n")
  // Model the documented owner-only quarantine, not autonomous cleanup.
  await rename(runtime, `${runtime}-owner-quarantine`)
  assert.equal(invoke("prepare").status, 0)
  const instructionsSource = path.join(profile, "config", "AGENTS.md")
  await writeFile(instructionsSource, `${await readFile(instructionsSource, "utf8")}\nSynthetic reviewed source update.\n`)
  assert.equal(invoke("refresh").status, 0)
  assert.deepEqual(await readFile(path.join(runtime, "config", "opencode", "AGENTS.md")), await readFile(instructionsSource))
  const manifest = path.join(runtime, "state", "opencode", "deployment.json")
  const deployed = await readFile(path.join(runtime, "config", "opencode", "opencode.jsonc"))
  const oldManifest = await readFile(manifest)
  const instructionsTarget = path.join(runtime, "config", "opencode", "AGENTS.md")
  const oldInstructions = await readFile(instructionsTarget)
  await writeFile(instructionsSource, `${await readFile(instructionsSource, "utf8")}Another reviewed synthetic update.\n`)
  const failedPublish = spawnSync(process.execPath, ["--input-type=module", "-e", `
    import fs from "node:fs"; import {syncBuiltinESMExports} from "node:module";
    const rename = fs.promises.rename;
    fs.promises.rename = async (source, target) => { if (target === ${JSON.stringify(manifest)}) throw new Error("synthetic manifest publish failure"); return rename(source, target) };
    syncBuiltinESMExports();
    process.argv = [process.execPath, ${JSON.stringify(path.join(profile, "lib", "launcher.mjs"))}, "refresh", "--lane", "reliability", "--worktree", ${JSON.stringify(worktree)}, "--assignment", ${JSON.stringify(assignment)}];
    await import(${JSON.stringify(path.join(profile, "lib", "launcher.mjs"))});
  `], { cwd: home, env, encoding: "utf8", timeout: 5000 })
  assert.notEqual(failedPublish.status, 0)
  assert.match(failedPublish.stderr, /synthetic manifest publish failure/)
  assert.deepEqual(await readFile(manifest), oldManifest, "atomic publish failure must not tear the old manifest")
  assert.match(invoke("refresh").stderr, /deployed config digest mismatch/, "partial refresh is fail-closed, never automatically repaired")
  await writeFile(instructionsTarget, oldInstructions, { mode: 0o600 })
  await writeFile(manifest, "{torn", { mode: 0o600 })
  assert.match(invoke("refresh").stderr, /not valid JSON/)
  assert.equal(await readFile(manifest, "utf8"), "{torn")
  assert.deepEqual(await readFile(path.join(runtime, "config", "opencode", "opencode.jsonc")), deployed)
})

async function privateDiscoveryFixture(t) {
  const home = await realpath(await mkdtemp(path.join(os.tmpdir(), "autonomous-private-discovery-")))
  t.after(() => rm(home, { recursive: true, force: true }))
  const profile = path.join(home, ".config", "opencode", "profiles", "autonomous")
  await cp(profileRoot, profile, { recursive: true })
  const worktree = path.join(home, "code", "cardputer-lab-reliability")
  const reference = path.join(home, "code", "cardputer-lab")
  await mkdir(worktree, { recursive: true })
  for (const name of ["shared", "reports/reliability"]) {
    await mkdir(path.join(reference, ".project-plans", "autonomous-engineering", name), { recursive: true })
  }
  await writeFile(path.join(reference, "CLAUDE.md"), "Synthetic reviewed agreement\n")
  const configPath = path.join(profile, "config", "opencode.jsonc")
  const config = JSON.parse(await readFile(configPath, "utf8"))
  config.instructions = [path.join(reference, "CLAUDE.md")]
  await writeFile(configPath, JSON.stringify(config))
  const assignment = path.join(home, "proposal.json")
  await writeFile(assignment, JSON.stringify({ version: 1, id: "private-discovery", lane: "reliability", status: "proposed", worktree,
    base: { ref: "main", sha: "2ab9a75c3ef227ca8541f855d8836b66642f8840" }, branch: null, issue: null,
    objective: "Synthetic source discovery", scope: ["fixture"], exclusions: [], acceptanceCriteria: ["opaque private root"],
    models: { primary: "github-copilot/gpt-6.2-sol#high", approved: ["gpt-6.2-sol"] } }) + "\n")
  const protectedRoot = path.join(worktree, "private")
  await mkdir(path.join(protectedRoot, ".opencode"), { recursive: true })
  await mkdir(path.join(protectedRoot, "unique-synthetic-child"))
  for (const name of ["AGENTS.md", "opencode.jsonc", "unique-synthetic-child/sentinel.txt"]) {
    await writeFile(path.join(protectedRoot, name), "Synthetic opaque fixture\n")
  }
  const runtime = path.join(home, ".local", "share", "opencode-autonomous", "reliability")
  const snapshot = () => Promise.all(["config/opencode/opencode.jsonc", "config/opencode/AGENTS.md",
    "state/opencode/deployment.json", "state/opencode/assignment.json"].map((name) => readFile(path.join(runtime, name))))
  const traces = []
  const invoke = (operation, publicRootListed = true) => {
    const modulePath = path.join(profile, "lib", "launcher.mjs")
    const argv = [process.execPath, modulePath, operation, "--lane", "reliability", "--worktree", worktree,
      "--assignment", assignment, ...(operation === "resume" ? ["--session-id", "ses_synthetic"] : [])]
    const result = spawnSync(process.execPath, ["--input-type=module", "-e", `
      import fs from "node:fs"; import path from "node:path";
      import {syncBuiltinESMExports} from "node:module";
      const fold = (value) => process.platform === "darwin" ? value.toLowerCase() : value;
      const protectedRoot = fold(${JSON.stringify(protectedRoot)});
      const trace = {readdir: 0, readFile: 0, lstat: 0, stat: 0, realpath: 0, publicRootListed: false};
      for (const method of ["readdir", "readFile", "lstat", "stat", "realpath"]) {
        const original = fs.promises[method];
        fs.promises[method] = async (...args) => {
          const target = fold(path.resolve(String(args[0])));
          if (method === "readdir" && target === fold(${JSON.stringify(worktree)})) trace.publicRootListed = true;
          if (target === protectedRoot || target.startsWith(protectedRoot + path.sep)) {
            trace[method] += 1;
            throw new Error("synthetic protected I/O attempt");
          }
          return original(...args);
        };
      }
      syncBuiltinESMExports();
      process.on("exit", () => process.stderr.write("private-discovery-trace:" + JSON.stringify(trace) + "\\n"));
      process.argv = ${JSON.stringify(argv)};
      await import(${JSON.stringify(modulePath)});
    `], { cwd: home, env: { HOME: home, USER: "synthetic", PATH: `${path.dirname(process.execPath)}:/usr/bin:/bin` }, encoding: "utf8", timeout: 5000 })
    assert.equal(result.error, undefined)
    const trace = JSON.parse(result.stderr.match(/private-discovery-trace:(.*)/)?.[1] ?? "null")
    assert.deepEqual(trace, { readdir: 0, readFile: 0, lstat: 0, stat: 0, realpath: 0, publicRootListed }, result.stderr)
    traces.push({ operation, ...trace })
    return result
  }
  return { home, profile, worktree, protectedRoot, runtime, assignment, invoke, snapshot, traces }
}

test("source discovery keeps the protected root opaque during prepare refresh new and resume", async (t) => {
  const fixture = await privateDiscoveryFixture(t)
  const prepared = fixture.invoke("prepare")
  assert.equal(prepared.status, 0, prepared.stderr)
  const proposal = await readFile(path.join(fixture.runtime, "state", "opencode", "assignment.json"))
  const instructions = path.join(fixture.profile, "config", "AGENTS.md")
  await writeFile(instructions, `${await readFile(instructions, "utf8")}\nSynthetic reviewed source update.\n`)
  const refreshed = fixture.invoke("refresh")
  assert.equal(refreshed.status, 0, refreshed.stderr)
  assert.deepEqual(await readFile(path.join(fixture.runtime, "config", "opencode", "AGENTS.md")), await readFile(instructions))
  if (process.platform === "darwin") {
    await rename(fixture.protectedRoot, path.join(fixture.worktree, "PrIvAtE"))
    assert.ok((await readdir(fixture.worktree)).includes("PrIvAtE"), "exercise an actual mixed-case directory basename")
    const mixedCase = fixture.invoke("refresh")
    assert.equal(mixedCase.status, 0, mixedCase.stderr)
  }
  const before = await fixture.snapshot()
  for (const operation of ["new", "resume"]) {
    const result = fixture.invoke(operation)
    assert.equal(result.status, 1, result.stderr)
    assert.match(result.stderr, /assignment is not owner-approved/)
    assert.deepEqual(await fixture.snapshot(), before, "unapproved synthetic preflight never starts execution or rewrites deployment")
  }
  assert.deepEqual(await readFile(path.join(fixture.runtime, "state", "opencode", "assignment.json")), proposal)
  t.diagnostic(JSON.stringify({ protectedIo: fixture.traces, actualMixedCaseCovered: process.platform === "darwin" }))
})

test("source discovery still rejects public nested ancestor and symlinked sources without deployment writes", async (t) => {
  const fixture = await privateDiscoveryFixture(t)
  const research = path.join(fixture.worktree, "research")
  await mkdir(path.join(research, "private"), { recursive: true })
  await mkdir(path.join(fixture.worktree, "private-notes"))
  await writeFile(path.join(research, "private", "public-notes.md"), "Synthetic public research\n")
  await writeFile(path.join(fixture.worktree, "private-notes", "notes.md"), "Synthetic public notes\n")
  await symlink(fixture.protectedRoot, path.join(research, "opaque-alias"))
  const prepared = fixture.invoke("prepare")
  assert.equal(prepared.status, 0, prepared.stderr)
  const instructions = path.join(fixture.profile, "config", "AGENTS.md")
  await writeFile(instructions, `${await readFile(instructions, "utf8")}\nSynthetic pending refresh.\n`)
  const before = await fixture.snapshot()
  const cases = [
    ["research/AGENTS.md", "file", /unexpected nested/],
    ["research/opencode.jsonc", "file", /unexpected nested/],
    ["research/private/AGENTS.md", "file", /unexpected nested/],
    ["research/private/.opencode", "directory", /unexpected nested/],
    ["private-notes/AGENTS.md", "file", /unexpected nested/],
    ["research/AGENTS.md", "symlink", /symlinked instruction or OpenCode source/],
    ["AGENTS.md", "file", /unexpected ancestor/],
  ]
  if (process.platform !== "darwin") {
    await mkdir(path.join(fixture.worktree, "Private"), { recursive: true })
    if ((await readdir(fixture.worktree)).includes("Private")) cases.push(["Private/AGENTS.md", "file", /unexpected nested/])
  }
  for (const [name, kind, message] of cases) {
    await t.test(`${kind}: ${name}`, async () => {
      const target = path.join(fixture.worktree, name)
      if (kind === "directory") await mkdir(target)
      else if (kind === "symlink") await symlink(path.join(fixture.protectedRoot, "AGENTS.md"), target)
      else await writeFile(target, "Synthetic unexpected public source\n")
      try {
        const rejected = fixture.invoke("refresh", name !== "AGENTS.md")
        assert.equal(rejected.status, 1, rejected.stderr)
        assert.match(rejected.stderr, message)
        assert.deepEqual(await fixture.snapshot(), before, "source refusal preserves all deployed bytes and proposal")
      } finally { await rm(target, { recursive: kind === "directory" }) }
    })
  }
  const refreshed = fixture.invoke("refresh")
  assert.equal(refreshed.status, 0, refreshed.stderr)
  assert.deepEqual(await readFile(path.join(fixture.runtime, "config", "opencode", "AGENTS.md")), await readFile(instructions))
  t.diagnostic(JSON.stringify({ protectedIo: fixture.traces, publicSourceRefusals: cases.length, publicResearchAndNonSourceSymlinkAllowed: true }))
})

async function reviewedRefreshFixture(t, { resources = { maxMinutes: null } } = {}) {
  const home = await realpath(await mkdtemp(path.join(os.tmpdir(), "autonomous-reviewed-refresh-")))
  t.after(() => rm(home, { recursive: true, force: true }))
  const profile = path.join(home, ".config", "opencode", "profiles", "autonomous")
  await cp(profileRoot, profile, { recursive: true })
  const worktree = path.join(home, "code", "cardputer-lab-reliability")
  const reference = path.join(home, "code", "cardputer-lab")
  await mkdir(worktree, { recursive: true })
  await mkdir(reference, { recursive: true })
  const agreement = path.join(reference, "CLAUDE.md")
  const from = createHash("sha256").update("Synthetic old reviewed agreement\n").digest("hex")
  const to = createHash("sha256").update("Synthetic newly reviewed agreement\n").digest("hex")
  await writeFile(agreement, "Synthetic old reviewed agreement\n")
  const configPath = path.join(profile, "config", "opencode.jsonc")
  const config = JSON.parse(await readFile(configPath, "utf8"))
  config.instructions = [agreement]
  await writeFile(configPath, JSON.stringify(config))
  const input = path.join(home, "proposal.json")
  await writeFile(input, JSON.stringify({ version: 1, id: "reviewed-refresh", lane: "reliability", status: "proposed", worktree,
    base: { ref: "main", sha: "2ab9a75c3ef227ca8541f855d8836b66642f8840" }, branch: null, issue: null,
    objective: "Synthetic unstarted setup", scope: ["fixture"], exclusions: [], acceptanceCriteria: ["preserved proposal"],
    models: { primary: "github-copilot/gpt-6.2-sol#high", approved: ["gpt-6.2-sol"] }, resources }) + "\n")
  const env = { HOME: home, USER: "synthetic", PATH: `${path.dirname(process.execPath)}:/usr/bin:/bin` }
  const invoke = (operation, flags = [], assignment = input) => spawnSync("/bin/zsh", ["-f", path.join(profile, "launch.zsh"), operation,
    "--lane", "reliability", "--worktree", worktree, "--assignment", assignment, ...flags], { cwd: home, env, encoding: "utf8", timeout: 5000 })
  const prepared = invoke("prepare")
  assert.equal(prepared.status, 0, prepared.stderr)
  const runtime = path.join(home, ".local", "share", "opencode-autonomous", "reliability")
  const stateRoot = path.join(runtime, "state", "opencode")
  const proposal = path.join(stateRoot, "assignment.json")
  const manifestPath = path.join(stateRoot, "deployment.json")
  await writeFile(path.join(runtime, "cache", "opencode", "unrelated-counter"), "17\n", { mode: 0o600 })
  await writeFile(agreement, "Synthetic newly reviewed agreement\n")
  const instructionsSource = path.join(profile, "config", "AGENTS.md")
  await writeFile(instructionsSource, `${await readFile(instructionsSource, "utf8")}\nSynthetic reviewed source update.\n`)
  const flags = ["--reviewed-agreement-from", from, "--reviewed-agreement-to", to]
  const snapshot = async () => {
    const files = {}
    const walk = async (directory) => {
      for (const entry of await readdir(directory, { withFileTypes: true })) {
        const filepath = path.join(directory, entry.name)
        if (entry.isDirectory()) await walk(filepath)
        else files[path.relative(runtime, filepath)] = { bytes: (await readFile(filepath)).toString("base64"), mode: (await lstat(filepath)).mode }
      }
    }
    await walk(runtime)
    return files
  }
  return { home, profile, worktree, reference, agreement, from, to, input, proposal, runtime, stateRoot, manifestPath, instructionsSource, flags, invoke, snapshot, env }
}

test("reviewed agreement refresh updates only copied assets and manifest for an unchanged unstarted proposal", async (t) => {
  const fixture = await reviewedRefreshFixture(t)
  const before = await fixture.snapshot()
  const oldManifest = JSON.parse(await readFile(fixture.manifestPath, "utf8"))
  const result = fixture.invoke("refresh", fixture.flags, fixture.proposal)
  assert.equal(result.status, 0, result.stderr)
  const updated = JSON.parse(await readFile(fixture.manifestPath, "utf8"))
  assert.deepEqual(updated.externalInstructions, [{ path: fixture.agreement, sha256: fixture.to }])
  assert.deepEqual({ ...updated, files: oldManifest.files, externalInstructions: oldManifest.externalInstructions, refreshedAt: undefined },
    { ...oldManifest, refreshedAt: undefined }, "no proposal, authority, root or other manifest rebinding")
  assert.deepEqual(await readFile(path.join(fixture.runtime, "config", "opencode", "AGENTS.md")), await readFile(fixture.instructionsSource))
  const after = await fixture.snapshot()
  for (const name of ["config/opencode/AGENTS.md", "config/opencode/opencode.jsonc", "state/opencode/deployment.json"]) {
    delete before[name]
    delete after[name]
  }
  assert.deepEqual(after, before, "proposal bytes, counters and unrelated state remain unchanged")
  assert.deepEqual(await readdir(path.join(fixture.home, ".opencode-autonomous-locks")), [])
})

test("reviewed agreement refresh refuses started or unknown setup evidence with preserved state and RECOVERY ownership", async (t) => {
  for (const location of ["assignments/started.json", "checkpoint.json", "execution.json", "owner-auth-validation.json", "owner-git-identity.json", "unknown-record", "../report"]) {
    await t.test(location, async (t) => {
      const fixture = await reviewedRefreshFixture(t)
      const target = location === "../report" ? path.join(fixture.reference, ".project-plans", "autonomous-engineering", "reports", "reliability", "launcher", "started.json")
        : path.join(fixture.stateRoot, location)
      await mkdir(path.dirname(target), { recursive: true, mode: 0o700 })
      await writeFile(target, "Synthetic prior execution or unknown evidence, never rewrite.\n", { mode: 0o600 })
      const before = await fixture.snapshot()
      const result = fixture.invoke("refresh", fixture.flags, fixture.proposal)
      assert.equal(result.status, 1, result.stderr)
      assert.match(result.stderr, /unstarted setup cannot be established; owner recovery required/)
      assert.deepEqual(await fixture.snapshot(), before)
      assert.equal(await readFile(target, "utf8"), "Synthetic prior execution or unknown evidence, never rewrite.\n")
      const lockDirectory = path.join(fixture.home, ".opencode-autonomous-locks")
      const names = await readdir(lockDirectory)
      assert.equal(names.length, 1)
      assert.equal(JSON.parse(await readFile(path.join(lockDirectory, names[0]), "utf8")).state, "RECOVERY")
    })
  }
})

test("reviewed agreement refresh preserves original proposal advisory estimates without treating them as execution budgets", async (t) => {
  const fixture = await reviewedRefreshFixture(t, { resources: { estimatedMinutes: [10, 20], maxNativeSteps: null, maxSubagents: null,
    maxMinutes: null, maxTokens: null, maxCostUsd: null, unknownUsageIsUnknown: true } })
  const proposal = await readFile(fixture.proposal)
  const result = fixture.invoke("refresh", fixture.flags, fixture.proposal)
  assert.equal(result.status, 0, result.stderr)
  assert.deepEqual(await readFile(fixture.proposal), proposal)
})

test("reviewed agreement refresh accepts clean recorded old policy bytes and deploys separately validated new policy", async (t) => {
  const fixture = await reviewedRefreshFixture(t)
  const manifest = JSON.parse(await readFile(fixture.manifestPath, "utf8"))
  const target = manifest.files["opencode.jsonc"].deployed
  const oldConfig = JSON.parse(await readFile(target, "utf8"))
  // Model an intact older deployment, not repair: its own manifest records the
  // exact older public policy bytes before the reviewed transition is requested.
  oldConfig.policies = oldConfig.policies.filter((rule) => rule.resource !== "glob:*" && !rule.resource.includes("private"))
  const bytes = JSON.stringify(oldConfig)
  await writeFile(target, bytes)
  manifest.files["opencode.jsonc"].sha256 = createHash("sha256").update(bytes).digest("hex")
  await writeFile(fixture.manifestPath, JSON.stringify(manifest))
  const proposal = await readFile(fixture.proposal)
  const result = fixture.invoke("refresh", fixture.flags, fixture.proposal)
  assert.equal(result.status, 0, result.stderr)
  assert.deepEqual(await readFile(target), await readFile(path.join(fixture.profile, "config", "opencode.jsonc")))
  assert.deepEqual(await readFile(fixture.proposal), proposal)
})

test("reviewed agreement refresh refuses inline execution unknown fields or a selected session as unproven setup", async (t) => {
  for (const change of ["manifest-execution", "proposal-checkpoint", "proposal-unknown", "session-id"]) {
    await t.test(change, async (t) => {
      const fixture = await reviewedRefreshFixture(t)
      const manifest = JSON.parse(await readFile(fixture.manifestPath, "utf8"))
      if (change === "manifest-execution") manifest.execution = { phase: "running" }
      if (change.startsWith("proposal-")) {
        const proposal = JSON.parse(await readFile(fixture.proposal, "utf8"))
        proposal[change === "proposal-checkpoint" ? "checkpoint" : "unknown"] = { saved: true }
        const bytes = JSON.stringify(proposal)
        await writeFile(fixture.proposal, bytes)
        manifest.assignmentSha256 = createHash("sha256").update(bytes).digest("hex")
      }
      await writeFile(fixture.manifestPath, JSON.stringify(manifest))
      const before = await fixture.snapshot()
      const result = fixture.invoke("refresh", [...fixture.flags, ...(change === "session-id" ? ["--session-id", "ses_synthetic"] : [])], fixture.proposal)
      assert.equal(result.status, 1, result.stderr)
      assert.match(result.stderr, /unchanged proposed v1 setup/)
      assert.deepEqual(await fixture.snapshot(), before)
      const common = path.join(fixture.home, ".opencode-autonomous-locks")
      assert.equal(JSON.parse(await readFile(path.join(common, (await readdir(common))[0]), "utf8")).state, "RECOVERY")
    })
  }
})

test("reviewed agreement refresh requires the original copied proposal as well as unchanged input bytes", async (t) => {
  const fixture = await reviewedRefreshFixture(t)
  await writeFile(fixture.proposal, `${await readFile(fixture.proposal, "utf8")} `)
  const before = await fixture.snapshot()
  const result = fixture.invoke("refresh", fixture.flags)
  assert.equal(result.status, 1, result.stderr)
  assert.match(result.stderr, /copied setup proposal differs/)
  assert.deepEqual(await fixture.snapshot(), before)
})

test("reviewed agreement refresh requires narrow proposed authority and exact old instruction sources and private ownership shape", async (t) => {
  for (const change of ["approved", "issue", "branch", "resources", "executionVersion", "manifest-status", "manifest-assignment-status", "manifest-branch", "manifest-base", "extra-file", "extra-root", "extra-agreement", "old-config-instructions", "manifest-mode", "proposal-mode"]) {
    await t.test(change, async (t) => {
      const fixture = await reviewedRefreshFixture(t)
      const manifest = JSON.parse(await readFile(fixture.manifestPath, "utf8"))
      const proposal = JSON.parse(await readFile(fixture.proposal, "utf8"))
      if (change === "approved") proposal.status = "approved"
      if (change === "issue") proposal.issue = { number: 7 }
      if (change === "branch") proposal.branch = "test/7-work"
      if (change === "resources") proposal.resources.maxMinutes = 10
      if (change === "executionVersion") proposal.executionVersion = 2
      if (["approved", "issue", "branch", "resources", "executionVersion"].includes(change)) {
        const bytes = JSON.stringify(proposal)
        await writeFile(fixture.proposal, bytes)
        manifest.assignmentSha256 = createHash("sha256").update(bytes).digest("hex")
        manifest.assignmentStatus = proposal.status
        manifest.branch = proposal.branch
      }
      if (change === "manifest-status") manifest.status = "running"
      if (change === "manifest-assignment-status") manifest.assignmentStatus = "in-progress"
      if (change === "manifest-branch") manifest.branch = "test/7-work"
      if (change === "manifest-base") manifest.baseSha = "a".repeat(40)
      if (change === "extra-file") manifest.files["unexpected.json"] = { sha256: "a".repeat(64) }
      if (change === "extra-root") manifest.runtimeRoots.unexpected = fixture.home
      if (change === "extra-agreement") manifest.externalInstructions.push({ path: "/unexpected/AGENTS.md", sha256: "a".repeat(64) })
      if (change === "old-config-instructions") {
        const target = manifest.files["opencode.jsonc"].deployed
        const config = JSON.parse(await readFile(target, "utf8"))
        config.instructions.push("/unexpected/AGENTS.md")
        await writeFile(target, JSON.stringify(config))
        manifest.files["opencode.jsonc"].sha256 = createHash("sha256").update(await readFile(target)).digest("hex")
      }
      await writeFile(fixture.manifestPath, JSON.stringify(manifest))
      if (change === "manifest-mode") await chmod(fixture.manifestPath, 0o400)
      if (change === "proposal-mode") await chmod(fixture.proposal, 0o400)
      const before = await fixture.snapshot()
      const result = fixture.invoke("refresh", fixture.flags, fixture.proposal)
      assert.equal(result.status, 1, `${change}: ${result.stderr}`)
      assert.match(result.stderr, /reviewed agreement .*setup|reviewed agreement .*source|reviewed agreement .*0600/)
      assert.deepEqual(await fixture.snapshot(), before)
    })
  }
})

test("reviewed agreement refresh refuses absent incomplete wrong or duplicate review digests without deployment writes", async (t) => {
  const fixture = await reviewedRefreshFixture(t)
  const before = await fixture.snapshot()
  for (const flags of [[], ["--reviewed-agreement-from", fixture.from], ["--reviewed-agreement-to", fixture.to],
    ["--reviewed-agreement-from", "a".repeat(64), "--reviewed-agreement-to", fixture.to],
    ["--reviewed-agreement-from", fixture.from, "--reviewed-agreement-to", "b".repeat(64)],
    ["--reviewed-agreement-from", fixture.from, "--reviewed-agreement-to", "current"],
    ["--reviewed-agreement-from", fixture.to, "--reviewed-agreement-to", fixture.to],
    [...fixture.flags, "--reviewed-agreement-from", fixture.from]]) {
    const result = fixture.invoke("refresh", flags, fixture.proposal)
    assert.equal(result.status, 1)
    assert.match(result.stderr, /agreement changed|exact distinct recorded from and current to|may be provided only once/)
    assert.deepEqual(await fixture.snapshot(), before)
  }
})

test("reviewed agreement refresh never repairs tampered incomplete or rebound old deployed assets", async (t) => {
  for (const change of ["tampered", "missing", "mode", "source-path", "target-path", "copied-proposal-input"]) {
    await t.test(change, async (t) => {
      const fixture = await reviewedRefreshFixture(t)
      const target = path.join(fixture.runtime, "config", "opencode", "AGENTS.md")
      if (change === "tampered") await writeFile(target, "tampered old bytes\n")
      if (change === "missing") await rm(target)
      if (change === "mode") await chmod(target, 0o644)
      if (["source-path", "target-path"].includes(change)) {
        const manifest = JSON.parse(await readFile(fixture.manifestPath, "utf8"))
        manifest.files["AGENTS.md"][change === "source-path" ? "source" : "deployed"] = "/unexpected/AGENTS.md"
        await writeFile(fixture.manifestPath, JSON.stringify(manifest))
      }
      if (change === "copied-proposal-input") await writeFile(fixture.proposal, `${await readFile(fixture.proposal, "utf8")} `)
      const before = await fixture.snapshot()
      const result = fixture.invoke("refresh", fixture.flags, fixture.proposal)
      assert.equal(result.status, 1)
      assert.match(result.stderr, /digest mismatch|missing or unexpected overlay|canonical and mode 0600|approved source and runtime path|assignment differs/)
      assert.deepEqual(await fixture.snapshot(), before)
    })
  }
})

test("reviewed agreement transition never weakens normal new or resume validation", async (t) => {
  const fixture = await reviewedRefreshFixture(t)
  const target = path.join(fixture.runtime, "config", "opencode", "AGENTS.md")
  await writeFile(fixture.instructionsSource, await readFile(target))
  const before = await fixture.snapshot()
  for (const operation of ["new", "resume"]) {
    const session = operation === "resume" ? ["--session-id", "ses_synthetic"] : []
    const ordinary = fixture.invoke(operation, session, fixture.proposal)
    assert.equal(ordinary.status, 1)
    assert.match(ordinary.stderr, /reviewed project agreement changed since deployment/)
    const reviewed = fixture.invoke(operation, [...session, ...fixture.flags], fixture.proposal)
    assert.equal(reviewed.status, 1)
    assert.match(reviewed.stderr, /refresh-only/)
    assert.deepEqual(await fixture.snapshot(), before)
  }
})

test("reviewed agreement refresh requires owned single-link canonical proposal and deployment files", async (t) => {
  for (const change of ["foreign-file-owner", "foreign-root-owner", "proposal-hardlink", "proposal-symlink"]) {
    await t.test(change, async (t) => {
      const fixture = await reviewedRefreshFixture(t)
      if (change === "proposal-hardlink") await link(fixture.proposal, path.join(fixture.home, "owned-proposal-alias"))
      if (change === "proposal-symlink") {
        await rename(fixture.proposal, path.join(fixture.home, "owned-proposal-target"))
        await symlink(path.join(fixture.home, "owned-proposal-target"), fixture.proposal)
      }
      const before = await fixture.snapshot()
      let result
      if (change.startsWith("foreign-")) {
        const target = change === "foreign-file-owner" ? path.join(fixture.runtime, "config", "opencode", "AGENTS.md") : fixture.runtime
        // Model a foreign owner only in this owned child process. No chown or
        // privilege change is performed on the host or fixture filesystem.
        result = spawnSync(process.execPath, ["--input-type=module", "-e", `
          import fs from "node:fs"; import { syncBuiltinESMExports } from "node:module";
          const original = fs.promises.lstat;
          fs.promises.lstat = async (...args) => { const info = await original(...args); if (args[0] === ${JSON.stringify(target)}) info.uid += 1; return info };
          syncBuiltinESMExports();
          process.argv = [process.execPath, ${JSON.stringify(path.join(fixture.profile, "lib", "launcher.mjs"))}, "refresh", "--lane", "reliability", "--worktree", ${JSON.stringify(fixture.worktree)}, "--assignment", ${JSON.stringify(fixture.proposal)}, ...${JSON.stringify(fixture.flags)}];
          await import(${JSON.stringify(path.join(fixture.profile, "lib", "launcher.mjs"))});
        `], { cwd: fixture.home, env: fixture.env, encoding: "utf8", timeout: 5000 })
      } else result = fixture.invoke("refresh", fixture.flags, fixture.input)
      assert.equal(result.status, 1, result.stderr)
      assert.match(result.stderr, /reviewed agreement setup (files|roots) must remain canonical owner-private/)
      assert.deepEqual(await fixture.snapshot(), before)
    })
  }
})

test("reviewed agreement refresh still validates new terminal policy and shares other assignments' worktree lock", async (t) => {
  const fixture = await reviewedRefreshFixture(t)
  const before = await fixture.snapshot()
  const lock = await acquireWorktreeLock({ hostHome: fixture.home, worktree: fixture.worktree,
    runtimeRoot: path.join(fixture.home, "other-owned-runtime"), assignmentId: "another-owned-assignment", operation: "new" })
  try {
    const contended = fixture.invoke("refresh", fixture.flags, fixture.proposal)
    assert.equal(contended.status, 1)
    assert.match(contended.stderr, /common worktree assignment lock already exists/)
    assert.deepEqual(await fixture.snapshot(), before)
  } finally { await lock.finish() }
  const configPath = path.join(fixture.profile, "config", "opencode.jsonc")
  const config = JSON.parse(await readFile(configPath, "utf8"))
  config.policies.pop()
  await writeFile(configPath, JSON.stringify(config))
  const invalidSource = fixture.invoke("refresh", fixture.flags, fixture.proposal)
  assert.equal(invalidSource.status, 1)
  assert.match(invalidSource.stderr, /required terminal private-path\/glob hard policies/)
  assert.deepEqual(await fixture.snapshot(), before)
})

test("new refuses altered deployment before invoking the native runner", async (t) => {
  const tempRoot = await mkdtemp(path.join(os.tmpdir(), "autonomous-new-preflight-"))
  t.after(() => rm(tempRoot, { recursive: true, force: true }))

  const home = await realpath(tempRoot)
  const tempRepo = path.join(home, ".config", "opencode")
  const tempProfile = path.join(tempRepo, "profiles", "autonomous")
  const referenceRoot = path.join(home, "code", "cardputer-lab")
  const coordinationRoot = path.join(referenceRoot, ".project-plans", "autonomous-engineering")
  const worktree = path.join(home, "code", "cardputer-lab-reliability")
  const assignment = path.join(home, "assignment.json")
  const fakeBin = path.join(tempRepo, "bin")
  const invocationMarker = path.join(home, "native-invoked")
  await cp(profileRoot, tempProfile, { recursive: true })
  await mkdir(referenceRoot, { recursive: true })
  await mkdir(path.join(coordinationRoot, "shared"), { recursive: true })
  await mkdir(path.join(coordinationRoot, "reports", "reliability"), { recursive: true })
  await mkdir(worktree, { recursive: true })
  await mkdir(fakeBin, { recursive: true })
  await writeFile(path.join(referenceRoot, "CLAUDE.md"), "Synthetic reviewed agreement.\n")
  const configPath = path.join(tempProfile, "config", "opencode.jsonc")
  const config = JSON.parse(await readFile(configPath, "utf8"))
  config.instructions = [path.join(referenceRoot, "CLAUDE.md")]
  await writeFile(configPath, `${JSON.stringify(config, null, 2)}\n`)
  const approvedConfigBytes = await readFile(configPath)
  await writeFile(
    assignment,
    JSON.stringify({
      version: 1,
      id: "synthetic-new-preflight",
      status: "proposed",
      lane: "reliability",
      worktree,
      base: { ref: "main", sha: "2ab9a75c3ef227ca8541f855d8836b66642f8840" },
      branch: "chore/autonomous-reliability-setup",
      issue: null,
      objective: "Synthetic launch gate only",
      scope: ["synthetic.txt"],
      exclusions: ["model execution"],
      acceptanceCriteria: ["tampered deployment stops before runner invocation"],
      models: {
        primary: "github-copilot/gpt-6.2-sol#high",
        approved: ["gpt-6.2-sol", "gpt-6.1-sol", "gpt-6.1-terra", "gpt-6-luna"],
      },
      resources: { maxSteps: null, maxMinutes: null, maxTokens: null, maxCostUsd: null },
    }) + "\n",
  )
  const markerQuoted = `'${invocationMarker.replaceAll("'", "'\\''")}'`
  const fakeOpencode = path.join(fakeBin, "opencode")
  await writeFile(fakeOpencode, `#!/bin/sh\n/usr/bin/touch ${markerQuoted}\nexit 99\n`)
  await chmod(fakeOpencode, 0o700)

  const env = {
    PATH: `${path.dirname(process.execPath)}:/usr/bin:/bin`,
    HOME: home,
    USER: "synthetic",
  }
  if (config.agents?.general) {
    await writeFile(configPath, JSON.stringify({ ...config, agents: { ...config.agents, general: { steps: 513 } } }))
    const unboundedChild = spawnSync("/bin/zsh", ["-f", path.join(tempProfile, "launch.zsh"), "prepare", "--lane", "reliability", "--worktree", worktree, "--assignment", assignment], { cwd: tempRepo, encoding: "utf8", env, timeout: 5000 })
    assert.notEqual(unboundedChild.status, 0)
    assert.match(unboundedChild.stderr, /execution agent step cap/)
    await assert.rejects(lstat(path.join(home, ".local", "share", "opencode-autonomous", "reliability")), { code: "ENOENT" })
    await writeFile(configPath, approvedConfigBytes)
  }
  for (const policies of [config.policies.filter((rule) => rule.resource !== "glob:*"),
    config.policies.filter((rule) => rule.resource !== "read:private"),
    [...config.policies, { action: "tool.use", resource: "external_directory:*", effect: "allow" }]]) {
    await writeFile(configPath, JSON.stringify({ ...config, policies }))
    const unsafe = spawnSync("/bin/zsh", ["-f", path.join(tempProfile, "launch.zsh"), "prepare", "--lane", "reliability", "--worktree", worktree, "--assignment", assignment], { cwd: tempRepo, encoding: "utf8", env, timeout: 5000 })
    assert.equal(unsafe.status, 1)
    assert.match(unsafe.stderr, /required terminal private-path\/glob hard policies/)
    await assert.rejects(lstat(path.join(home, ".local", "share", "opencode-autonomous", "reliability")), { code: "ENOENT" })
  }
  await writeFile(configPath, `${JSON.stringify({ ...config, shell: "/bin/sh -c" }, null, 2)}\n`)
  const malformedShell = spawnSync(
    "/bin/zsh",
    ["-f", path.join(tempProfile, "launch.zsh"), "prepare", "--lane", "reliability", "--worktree", worktree, "--assignment", assignment],
    { cwd: tempRepo, encoding: "utf8", env },
  )
  assert.notEqual(malformedShell.status, 0)
  assert.match(malformedShell.stderr, /shell config must be exactly \/bin\/sh/)
  await assert.rejects(lstat(path.join(home, ".local", "share", "opencode-autonomous", "reliability")), { code: "ENOENT" })
  await writeFile(configPath, approvedConfigBytes)

  const prepare = spawnSync(
    "/bin/zsh",
    ["-f", path.join(tempProfile, "launch.zsh"), "prepare", "--lane", "reliability", "--worktree", worktree, "--assignment", assignment],
    { cwd: tempRepo, encoding: "utf8", env },
  )
  assert.equal(prepare.status, 0, prepare.stderr)

  const projectOverlay = path.join(worktree, "opencode.jsonc")
  await writeFile(projectOverlay, '{"permissions":[{"action":"*","resource":"*","effect":"allow"}]}\n')
  const overlayResult = spawnSync(
    "/bin/zsh",
    ["-f", path.join(tempProfile, "launch.zsh"), "new", "--lane", "reliability", "--worktree", worktree, "--assignment", assignment],
    { cwd: tempRepo, encoding: "utf8", env },
  )
  assert.notEqual(overlayResult.status, 0)
  assert.match(overlayResult.stderr, /unexpected ancestor instruction or OpenCode config source/)
  await assert.rejects(lstat(invocationMarker), { code: "ENOENT" })
  await rm(projectOverlay)

  const deployedConfig = path.join(home, ".local", "share", "opencode-autonomous", "reliability", "config", "opencode", "opencode.jsonc")
  await rm(deployedConfig)
  await symlink(configPath, deployedConfig)
  const symlinkResult = spawnSync(
    "/bin/zsh",
    ["-f", path.join(tempProfile, "launch.zsh"), "new", "--lane", "reliability", "--worktree", worktree, "--assignment", assignment],
    { cwd: tempRepo, encoding: "utf8", env },
  )
  assert.notEqual(symlinkResult.status, 0)
  assert.match(symlinkResult.stderr, /deployed opencode\.jsonc must be a regular, non-symlink file/)
  await assert.rejects(lstat(invocationMarker), { code: "ENOENT" })
  await rm(deployedConfig)
  await writeFile(deployedConfig, "{\"unexpected\":true}\n", { mode: 0o600 })
  const result = spawnSync(
    "/bin/zsh",
    ["-f", path.join(tempProfile, "launch.zsh"), "new", "--lane", "reliability", "--worktree", worktree, "--assignment", assignment],
    { cwd: tempRepo, encoding: "utf8", env },
  )

  assert.equal(result.error, undefined)
  assert.notEqual(result.status, 0)
  assert.match(result.stderr, /deployed config.*digest/i)
  await assert.rejects(lstat(invocationMarker), { code: "ENOENT" })
})

test("new remains blocked for a synthetic owner-approved assignment until Phase C validation", async (t) => {
  const tempRoot = await mkdtemp(path.join(os.tmpdir(), "autonomous-awaiting-auth-"))
  t.after(() => rm(tempRoot, { recursive: true, force: true }))

  const home = await realpath(tempRoot)
  const tempRepo = path.join(home, ".config", "opencode")
  const tempProfile = path.join(tempRepo, "profiles", "autonomous")
  const referenceRoot = path.join(home, "code", "cardputer-lab")
  const coordinationRoot = path.join(referenceRoot, ".project-plans", "autonomous-engineering")
  const worktree = path.join(home, "code", "cardputer-lab-reliability")
  const assignment = path.join(home, "assignment.json")
  const fakeBin = path.join(tempRepo, "bin")
  const invocationMarker = path.join(home, "native-invoked")
  await cp(profileRoot, tempProfile, { recursive: true })
  await mkdir(referenceRoot, { recursive: true })
  await mkdir(path.join(coordinationRoot, "shared"), { recursive: true })
  await mkdir(path.join(coordinationRoot, "reports", "reliability"), { recursive: true })
  await mkdir(worktree, { recursive: true })
  await mkdir(fakeBin, { recursive: true })
  await writeFile(path.join(referenceRoot, "CLAUDE.md"), "Synthetic reviewed agreement.\n")

  const configPath = path.join(tempProfile, "config", "opencode.jsonc")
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
  execFileSync("git", ["add", "fixture.txt"], {
    cwd: worktree,
    env: gitEnv,
  })
  execFileSync("git", ["-c", "user.name=Synthetic", "-c", "user.email=synthetic@example.invalid", "commit", "--quiet", "-m", "test: synthetic assignment fixture"], {
    cwd: worktree,
    env: gitEnv,
  })
  const baseSha = execFileSync("git", ["rev-parse", "HEAD"], { cwd: worktree, encoding: "utf8" }).trim()
  execFileSync("git", ["switch", "--quiet", "-c", "test/17-synthetic-assignment"], { cwd: worktree, env: gitEnv })

  await writeFile(
    assignment,
    JSON.stringify({
      version: 1,
      id: "synthetic-approved-assignment",
      status: "approved",
      lane: "reliability",
      worktree,
      base: { ref: "main", sha: baseSha },
      branch: "test/17-synthetic-assignment",
      issue: {
        repository: "example/cardputer-lab",
        number: 17,
        url: "https://github.com/example/cardputer-lab/issues/17",
        ownerApproved: true,
      },
      objective: "Synthetic launch gate only",
      scope: ["synthetic.txt"],
      exclusions: ["model execution"],
      acceptanceCriteria: ["missing Phase C identity validation blocks native execution"],
      models: {
        primary: "github-copilot/gpt-6.2-sol#high",
        approvedRoster: ["gpt-6.2-sol", "gpt-6.1-sol", "gpt-6.1-terra", "gpt-6-luna"],
      },
      resources: { maxNativeSteps: 32, maxSubagents: 0, maxMinutes: 10, maxTokens: 1000, maxCostUsd: 1 },
    }) + "\n",
  )

  const markerQuoted = `'${invocationMarker.replaceAll("'", "'\\''")}'`
  const fakeOpencode = path.join(fakeBin, "opencode")
  await writeFile(fakeOpencode, `#!/bin/sh\n/usr/bin/touch ${markerQuoted}\nexit 99\n`)
  await chmod(fakeOpencode, 0o700)

  const env = {
    PATH: `${path.dirname(process.execPath)}:/usr/bin:/bin`,
    HOME: home,
    USER: "synthetic",
  }
  const prepare = spawnSync(
    "/bin/zsh",
    ["-f", path.join(tempProfile, "launch.zsh"), "prepare", "--lane", "reliability", "--worktree", worktree, "--assignment", assignment],
    { cwd: tempRepo, encoding: "utf8", env },
  )
  assert.equal(prepare.status, 0, prepare.stderr)

  const result = spawnSync(
    "/bin/zsh",
    ["-f", path.join(tempProfile, "launch.zsh"), "new", "--lane", "reliability", "--worktree", worktree, "--assignment", assignment],
    { cwd: tempRepo, encoding: "utf8", env },
  )
  assert.equal(result.error, undefined)
  assert.notEqual(result.status, 0)
  assert.match(result.stderr, /AWAITING OWNER AUTHENTICATION\/VALIDATION/)
  await assert.rejects(lstat(invocationMarker), { code: "ENOENT" })
})
