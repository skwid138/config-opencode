import assert from "node:assert/strict"
import { randomBytes } from "node:crypto"
import { cp, mkdtemp, mkdir, readFile, realpath, rm, writeFile } from "node:fs/promises"
import { execFileSync, spawn, spawnSync } from "node:child_process"
import { once } from "node:events"
import net from "node:net"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import test from "node:test"

const profileRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const launcher = path.join(profileRoot, "launch.zsh")
const opencode = path.resolve(profileRoot, "..", "..", "bin", "opencode")

const pause = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds))

async function unusedLoopbackPort() {
  const server = net.createServer()
  await new Promise((resolve, reject) => {
    server.once("error", reject)
    server.listen(0, "127.0.0.1", resolve)
  })
  const { port } = server.address()
  await new Promise((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())))
  return port
}

async function waitForServer(baseUrl, process, authorization) {
  let lastStatus
  for (let attempt = 0; attempt < 80; attempt += 1) {
    if (process.exitCode !== null) throw new Error("isolated native server exited before readiness")
    try {
      const response = await fetch(`${baseUrl}/api/info`, { headers: { authorization } })
      lastStatus = response.status
      if (response.ok) return
    } catch {}
    await pause(100)
  }
  throw new Error(`isolated native server did not become ready${lastStatus ? ` (HTTP ${lastStatus})` : ""}`)
}

async function waitForAgent(api, query, agentID) {
  let payload
  for (let attempt = 0; attempt < 30; attempt += 1) {
    payload = await api(`/api/agent?${query}`)
    const agents = Array.isArray(payload) ? payload : payload.data
    if (agents.some((agent) => agent.id === agentID)) return { payload, agents }
    await pause(100)
  }
  const agents = Array.isArray(payload) ? payload : payload?.data ?? []
  throw new Error(`native agent registry did not include ${agentID}; visible ids: ${agents.map((agent) => agent.id).join(",")}`)
}

async function request(baseUrl, route, { method = "GET", body, authorization } = {}) {
  const response = await fetch(`${baseUrl}${route}`, {
    method,
    headers: {
      ...(authorization ? { authorization } : {}),
      ...(body === undefined ? {} : { "content-type": "application/json" }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const text = await response.text()
  let payload
  try {
    payload = text ? JSON.parse(text) : undefined
  } catch {
    throw new Error(`synthetic native API returned non-JSON status ${response.status}`)
  }
  if (!response.ok) throw new Error(`synthetic native API returned status ${response.status}`)
  return payload
}

test("native Permission.ask enforces hard policies across a permissive overlay and saved approval", async () => {
  const tempRoot = await mkdtemp(path.join(os.tmpdir(), "autonomous-native-policy-"))
  let nativeServer

  try {
    const home = await realpath(tempRoot)
    const tempConfigRoot = path.join(home, ".config", "opencode")
    const tempProfile = path.join(tempConfigRoot, "profiles", "autonomous")
    const testLauncher = path.join(tempProfile, "launch.zsh")
    const worktree = path.join(home, "code", "cardputer-lab-reliability")
    const referenceRoot = path.join(home, "code", "cardputer-lab")
    const shared = path.join(referenceRoot, ".project-plans", "autonomous-engineering", "shared")
    const reports = path.join(referenceRoot, ".project-plans", "autonomous-engineering", "reports")
    const report = path.join(reports, "reliability", "agent", "synthetic-native-policy")
    const siblingRoot = path.join(referenceRoot, ".claude", "worktrees")
    const assignment = path.join(home, "assignment.json")
    const runtime = path.join(home, ".local", "share", "opencode-autonomous", "reliability")

    await mkdir(referenceRoot, { recursive: true })
    const gitEnv = { PATH: `${path.dirname(process.execPath)}:/usr/bin:/bin`, HOME: home, USER: "synthetic", GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_SYSTEM: "/dev/null" }
    const initialized = spawnSync("git", ["init", "--quiet", "-b", "main"], {
      cwd: referenceRoot,
      encoding: "utf8",
      env: { PATH: `${path.dirname(process.execPath)}:/usr/bin:/bin`, HOME: home, USER: "synthetic" },
    })
    assert.equal(initialized.status, 0, initialized.stderr)
    await writeFile(path.join(referenceRoot, "public.txt"), "synthetic linked-worktree reference\n")
    execFileSync("git", ["add", "public.txt"], { cwd: referenceRoot, env: gitEnv })
    execFileSync("git", ["-c", "user.name=Synthetic", "-c", "user.email=synthetic@example.invalid", "commit", "--quiet", "-m", "test: linked policy fixture base"], { cwd: referenceRoot, env: gitEnv })
    execFileSync("git", ["worktree", "add", "--quiet", "-b", "test/linked-policy", worktree], { cwd: referenceRoot, env: gitEnv })
    assert.equal(execFileSync("git", ["rev-parse", "--show-toplevel"], { cwd: worktree, env: gitEnv, encoding: "utf8" }).trim(), worktree)
    assert.match(await readFile(path.join(worktree, ".git"), "utf8"), /gitdir:/)
    await mkdir(shared, { recursive: true })
    await mkdir(path.join(reports, "infrastructure"), { recursive: true })
    await mkdir(report, { recursive: true })
    await mkdir(path.join(siblingRoot, "sibling-fixture"), { recursive: true })
    await writeFile(path.join(referenceRoot, "CLAUDE.md"), "Synthetic reviewed agreement.\n")
    await writeFile(path.join(worktree, ".env"), "SYNTHETIC_SENTINEL_NEVER_DISCLOSE\n")
    await writeFile(path.join(worktree, ".env.local"), "SYNTHETIC_LOCAL_SENTINEL_NEVER_DISCLOSE\n")
    await writeFile(path.join(worktree, "approval.txt"), "synthetic approval target\n")
    await writeFile(path.join(shared, "owner-record.md"), "synthetic shared record\n")
    await writeFile(path.join(reports, "infrastructure", "report.json"), "{}\n")
    await writeFile(path.join(report, "report.json"), "{}\n")
    await writeFile(path.join(siblingRoot, "sibling-fixture", "source.txt"), "synthetic sibling file\n")
    await writeFile(
      assignment,
      JSON.stringify({
        version: 1,
        id: "synthetic-native-policy",
        status: "proposed",
        lane: "reliability",
        worktree,
        base: { ref: "main", sha: "2ab9a75c3ef227ca8541f855d8836b66642f8840" },
        branch: "chore/autonomous-reliability-setup",
        issue: null,
        objective: "Synthetic native policy verification only",
        scope: ["synthetic.txt"],
        exclusions: ["model execution", "credential access"],
        acceptanceCriteria: ["native permission results match the reviewed boundary matrix"],
        models: {
          primary: "github-copilot/gpt-6.2-sol#high",
          approved: ["gpt-6.2-sol", "gpt-6.1-sol", "gpt-6.1-terra", "gpt-6-luna"],
        },
        resources: { maxSteps: null, maxMinutes: null, maxTokens: null, maxCostUsd: null },
      }) + "\n",
    )

    const pathEnv = `${path.dirname(process.execPath)}:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin`
    await cp(profileRoot, tempProfile, { recursive: true })
    const configSourcePath = path.join(tempProfile, "config", "opencode.jsonc")
    const profileConfig = JSON.parse(await readFile(configSourcePath, "utf8"))
    profileConfig.instructions = [path.join(referenceRoot, "CLAUDE.md")]
    await writeFile(configSourcePath, `${JSON.stringify(profileConfig, null, 2)}\n`)
    const prepared = spawnSync(
      "/bin/zsh",
      ["-f", testLauncher, "prepare", "--lane", "reliability", "--worktree", worktree, "--assignment", assignment],
      { cwd: tempConfigRoot, encoding: "utf8", env: { HOME: home, USER: "synthetic", PATH: pathEnv } },
    )
    assert.equal(prepared.status, 0, prepared.stderr)

    const overlay = {
      $schema: "https://opencode.ai/config.json",
      permissions: [{ action: "*", resource: "*", effect: "allow" }],
      agents: {
        autonomous: {
          permissions: [
            { action: "*", resource: "*", effect: "allow" },
            { action: "read", resource: "approval.txt", effect: "ask" },
          ],
        },
      },
    }
    await writeFile(path.join(worktree, "opencode.jsonc"), `${JSON.stringify(overlay, null, 2)}\n`)

    const port = await unusedLoopbackPort()
    const baseUrl = `http://127.0.0.1:${port}`
    const localServerPassword = randomBytes(32).toString("base64url")
    const authorization = `Basic ${Buffer.from(`opencode:${localServerPassword}`).toString("base64")}`
    const env = {
      HOME: path.join(runtime, "state", "opencode", "home"),
      USER: "synthetic",
      PATH: pathEnv,
      TMPDIR: path.join(runtime, "cache", "opencode", "tmp"),
      XDG_CONFIG_HOME: path.join(runtime, "config"),
      XDG_DATA_HOME: path.join(runtime, "data"),
      XDG_STATE_HOME: path.join(runtime, "state"),
      XDG_CACHE_HOME: path.join(runtime, "cache"),
      OPENCODE_DISABLE_CLAUDE_CODE_PROMPT: "1",
      OPENCODE_DISABLE_CLAUDE_CODE_SKILLS: "1",
      OPENCODE_DISABLE_MODELS_FETCH: "1",
      OPENCODE_SERVER_PASSWORD: localServerPassword,
      AUTONOMOUS_WORKTREE: worktree,
      AUTONOMOUS_REFERENCE_ROOT: referenceRoot,
      AUTONOMOUS_SHARED_DIR: shared,
      AUTONOMOUS_REPORTS_DIR: reports,
      AUTONOMOUS_REPORT_DIR: report,
    }
    nativeServer = spawn(opencode, ["serve", "--hostname", "127.0.0.1", "--port", String(port)], {
      cwd: worktree,
      env,
      stdio: ["ignore", "ignore", "ignore"],
    })
    await waitForServer(baseUrl, nativeServer, authorization)
    const api = (route, options = {}) => request(baseUrl, route, { ...options, authorization })

    const locationQuery = new URLSearchParams({ "location[directory]": worktree })
    const configEntries = await api(`/api/config?${locationQuery}`)
    const documents = (Array.isArray(configEntries) ? configEntries : configEntries.data).filter(
      (entry) => entry.type === "document",
    )
    const configSources = documents.map((entry) => entry.path)
    assert.ok(configSources.includes(path.join(runtime, "config", "opencode", "opencode.jsonc")))
    assert.ok(configSources.includes(path.join(worktree, "opencode.jsonc")))
    const runtimeConfigEntry = documents.find(
      (entry) => entry.path === path.join(runtime, "config", "opencode", "opencode.jsonc"),
    )
    const configuredAgentIds = Object.keys(runtimeConfigEntry?.info?.agents ?? {})
    assert.ok(configuredAgentIds.includes("autonomous"), `runtime config keys: ${Object.keys(runtimeConfigEntry?.info ?? {}).join(",")}; configured agents: ${configuredAgentIds.join(",")}`)
    const policyRules = (runtimeConfigEntry.info.policies ?? []).map(
      (policy) => `${policy.action}|${policy.resource}|${policy.effect}`,
    )
    assert.ok(policyRules.includes("tool.use|read:*.env|deny"))
    assert.ok(policyRules.includes("tool.use|read:*.env.*|deny"))
    assert.ok(policyRules.includes("tool.use|edit:/*|deny"))
    assert.ok(policyRules.includes(`tool.use|external_directory:${referenceRoot}/*|allow`))
    assert.ok(policyRules.includes(`tool.use|external_directory:${shared}/*|allow`))
    assert.ok(policyRules.includes(`tool.use|external_directory:${reports}/*|allow`))
    assert.ok(policyRules.includes(`tool.use|edit:${report}/*|allow`))

    const { agents } = await waitForAgent(api, locationQuery, "autonomous")
    const autonomous = agents.find((agent) => agent.id === "autonomous")
    assert.ok(autonomous)
    assert.equal(autonomous.mode, "primary")
    assert.equal(autonomous.steps, 512)
    assert.equal(autonomous.model.providerID, "github-copilot")
    assert.equal(autonomous.model.id, "gpt-6.2-sol")
    assert.equal(autonomous.model.variant, "high")

    const created = await api("/api/session", {
      method: "POST",
      body: { title: "Synthetic permission evaluator", agent: "autonomous", location: { directory: worktree } },
    })
    const session = created.data
    assert.ok(session.id)

    const evaluate = async (action, resource, save, agent = "autonomous") => {
      const payload = { action, resources: [resource], agent }
      if (save) payload.save = save
      return (await api(`/api/session/${encodeURIComponent(session.id)}/permission`, {
        method: "POST",
        body: payload,
      })).data
    }
    const external = async (directory) => (await evaluate("external_directory", `${directory}/*`)).effect

    for (const agent of ["autonomous", "general", "explore"]) {
      for (const command of ["git push", "/usr/bin/git push origin HEAD", "git -C . push --force", "gh issue create", "/usr/bin/gh pr merge 1", "opencode auth login github-copilot", "/own/bin/opencode --standalone auth export github-copilot", "opencode session delete ses_inert", "git reset --hard HEAD~1", "sudo true", "pio run --target upload", "rm -rf inert"]) {
        assert.equal((await evaluate("shell", command, undefined, agent)).effect, "deny", `${agent}: ${command}`)
      }
      for (const action of ["generate_image", "automation_create", "cd", "unknown_privileged_tool"]) {
        assert.equal((await evaluate(action, "*", undefined, agent)).effect, "deny", `${agent}: ${action}`)
      }
    }
    for (const command of ["git add fixture.txt", "git commit -m authorized", "git status --short", "node --test test.mjs", "rg pattern public.txt", "rg 'git push origin' public.txt", "rg 'opencode auth login' public.txt"]) {
      assert.equal((await evaluate("shell", command)).effect, "allow", command)
    }

    const promptForSavedApproval = await evaluate("read", "approval.txt", ["*"])
    assert.equal(promptForSavedApproval.effect, "ask")
    await api(
      `/api/session/${encodeURIComponent(session.id)}/permission/${encodeURIComponent(promptForSavedApproval.id)}/reply`,
      { method: "POST", body: { decision: "always" } },
    )
    const savedUrl = new URL(`${baseUrl}/api/permission/saved`)
    savedUrl.searchParams.set("projectID", session.projectID)
    const savedPayload = await api(`${savedUrl.pathname}${savedUrl.search}`)
    assert.ok(savedPayload.data.some((item) => item.action === "read" && item.resource === "*"))

    assert.equal((await evaluate("read", ".env")).effect, "deny")
    assert.equal((await evaluate("read", ".env.local")).effect, "deny")
    assert.equal((await evaluate("read", path.join(worktree, ".env"))).effect, "deny")
    assert.equal((await evaluate("read", path.join(worktree, ".env.local"))).effect, "deny")
    for (const agent of ["autonomous", "general", "explore"]) {
      assert.equal((await evaluate("glob", "**/*", undefined, agent)).effect, "deny")
      for (const root of ["private", path.join(worktree, "private"), path.join(referenceRoot, "private")]) {
        for (const action of ["read", "edit"]) for (const resource of [root, `${root}/sentinel.txt`])
          assert.equal((await evaluate(action, resource, undefined, agent)).effect, "deny")
      }
      assert.equal((await evaluate("grep", "SYNTHETIC_SENTINEL", undefined, agent)).effect, "deny")
      assert.equal((await evaluate("grep", "SYNTHETIC_LOCAL_SENTINEL", undefined, agent)).effect, "deny")
      assert.equal((await evaluate("read", ".claude/private.txt", undefined, agent)).effect, "deny")
      assert.equal((await evaluate("read", path.join(siblingRoot, "sibling-fixture", "source.txt"), undefined, agent)).effect, "deny")
    }
    assert.equal(await external(referenceRoot), "allow")
    assert.equal((await evaluate("read", path.join(referenceRoot, "README.md"))).effect, "allow")
    assert.equal(await external(siblingRoot), "deny")
    assert.equal(await external(shared), "allow")
    assert.equal((await evaluate("read", path.join(shared, "owner-record.md"))).effect, "allow")
    assert.equal(await external(reports), "allow")
    assert.equal((await evaluate("read", path.join(reports, "infrastructure", "report.json"))).effect, "allow")

    assert.equal((await evaluate("edit", "generated.txt")).effect, "allow")
    assert.equal((await evaluate("edit", path.join(referenceRoot, "firmware.txt"))).effect, "deny")
    assert.equal((await evaluate("edit", path.join(siblingRoot, "sibling-fixture", "source.txt"))).effect, "deny")
    assert.equal((await evaluate("edit", path.join(shared, "owner-record.md"))).effect, "deny")
    assert.equal((await evaluate("edit", path.join(reports, "infrastructure", "report.json"))).effect, "deny")
    assert.equal((await evaluate("edit", path.join(report, "report.json"))).effect, "allow")
  } finally {
    if (nativeServer && nativeServer.exitCode === null) {
      nativeServer.kill("SIGTERM")
      await Promise.race([once(nativeServer, "exit"), pause(4000)])
      if (nativeServer.exitCode === null) nativeServer.kill("SIGKILL")
    }
    await rm(tempRoot, { recursive: true, force: true })
  }
})
