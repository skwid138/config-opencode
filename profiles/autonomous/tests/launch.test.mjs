import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { mkdtemp, mkdir, readFile, readdir, rm, lstat, realpath, rename, writeFile, cp, chmod, symlink } from "node:fs/promises"
import os from "node:os"
import { execFileSync, spawnSync } from "node:child_process"
import { fileURLToPath } from "node:url"
import path from "node:path"
import test from "node:test"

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
