import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { execFileSync } from "node:child_process"
import { chmod, mkdir, mkdtemp, readFile, realpath, rm, stat, symlink, writeFile } from "node:fs/promises"
import http from "node:http"
import net from "node:net"
import { randomBytes } from "node:crypto"
import { once } from "node:events"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import test from "node:test"
import { publicationLaunchContext } from "../lib/publication.mjs"

const profile = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const binary = path.resolve(profile, "..", "..", "bin", "opencode")

async function seedSavedApprovals({ worktree, env }) {
  const socket = net.createServer()
  await new Promise((resolve) => socket.listen(0, "127.0.0.1", resolve))
  const port = socket.address().port
  await new Promise((resolve) => socket.close(resolve))
  const password = randomBytes(32).toString("base64url")
  const authorization = `Basic ${Buffer.from(`opencode:${password}`).toString("base64")}`
  const child = spawn(binary, ["serve", "--hostname", "127.0.0.1", "--port", String(port)], { cwd: worktree, env: { ...env, OPENCODE_SERVER_PASSWORD: password }, stdio: "ignore" })
  const api = async (route, body) => {
    const response = await fetch(`http://127.0.0.1:${port}${route}`, { method: body ? "POST" : "GET", headers: { authorization, "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(2000) })
    assert.ok(response.ok, "owned permission seed API must succeed")
    const text = await response.text()
    return text ? JSON.parse(text) : undefined
  }
  try {
    let ready = false
    for (let attempt = 0; attempt < 50; attempt++) {
      try { await api("/api/info"); ready = true; break } catch {}
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
    assert.ok(ready, "owned native fixture server must become ready")
    let agentReady = false
    const query = new URLSearchParams({ "location[directory]": worktree })
    for (let attempt = 0; attempt < 30; attempt++) {
      const payload = await api(`/api/agent?${query}`)
      const agents = Array.isArray(payload) ? payload : payload.data
      if (agents.some((agent) => agent.id === "autonomous" && ["read", "edit"].every((action) => agent.permissions.some((rule) => rule.action === action && rule.resource === "approval.txt" && rule.effect === "ask")))) { agentReady = true; break }
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
    assert.ok(agentReady, "owned saved-approval agent overlay must settle")
    const { data: session } = await api("/api/session", { title: "Owned saved-approval fixture", agent: "autonomous", location: { directory: worktree } })
    for (const action of ["read", "edit"]) {
      const { data: ask } = await api(`/api/session/${session.id}/permission`, { action, resources: ["approval.txt"], save: ["*"], agent: "autonomous" })
      assert.equal(ask.effect, "ask")
      await api(`/api/session/${session.id}/permission/${ask.id}/reply`, { decision: "always" })
    }
    const saved = await api(`/api/permission/saved?projectID=${encodeURIComponent(session.projectID)}`)
    for (const action of ["read", "edit"]) assert.ok(saved.data.some((rule) => rule.action === action && rule.resource === "*"), `owned persisted ${action}:* saved approval must exist`)
    return session.id
  } finally {
    if (child.exitCode === null) {
      child.kill("SIGTERM")
      let deadline
      await Promise.race([once(child, "exit"), new Promise((resolve) => deadline = setTimeout(resolve, 2000))]).finally(() => clearTimeout(deadline))
      if (child.exitCode === null) { child.kill("SIGKILL"); await once(child, "exit") }
    }
  }
}

// A canned loopback transport fixture. This is not model inference or a
// generic tool-execution API. The native CLI still prepares and runs tools.
async function nativeFixture(t, scenario) {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), "autonomous-native-tools-")))
  t.after(() => rm(root, { recursive: true, force: true }))
  const worktree = path.join(root, "code", "cardputer-lab-reliability")
  const reference = path.join(root, "code", "cardputer-lab")
  const report = path.join(reference, ".project-plans", "autonomous-engineering", "reports", "reliability", "agent", "fixture")
  const runtime = path.join(root, "runtime")
  for (const name of ["config", "data", "state", "cache"]) await mkdir(path.join(runtime, name, "opencode"), { recursive: true, mode: 0o700 })
  await mkdir(path.join(runtime, "home"), { mode: 0o700 })
  await mkdir(report, { recursive: true })
  await mkdir(reference, { recursive: true })
  const env = { HOME: path.join(runtime, "home"), PATH: `${path.dirname(process.execPath)}:/usr/bin:/bin`, USER: "synthetic", XDG_CONFIG_HOME: path.join(runtime, "config"), XDG_DATA_HOME: path.join(runtime, "data"), XDG_STATE_HOME: path.join(runtime, "state"), XDG_CACHE_HOME: path.join(runtime, "cache"), TMPDIR: root, OPENCODE_DISABLE_CLAUDE_CODE_PROMPT: "1", OPENCODE_DISABLE_CLAUDE_CODE_SKILLS: "1", AUTONOMOUS_WORKTREE: worktree, AUTONOMOUS_REFERENCE_ROOT: reference, AUTONOMOUS_SHARED_DIR: path.join(reference, ".project-plans", "autonomous-engineering", "shared"), AUTONOMOUS_REPORTS_DIR: path.join(reference, ".project-plans", "autonomous-engineering", "reports"), AUTONOMOUS_REPORT_DIR: report, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_SYSTEM: "/dev/null" }
  execFileSync("git", ["init", "--quiet", "-b", "main"], { cwd: reference, env })
  await writeFile(path.join(reference, "public.txt"), "public reference fixture\n")
  execFileSync("git", ["add", "public.txt"], { cwd: reference, env })
  execFileSync("git", ["-c", "user.name=Synthetic", "-c", "user.email=synthetic@example.invalid", "commit", "--quiet", "-m", "test: native fixture base"], { cwd: reference, env })
  execFileSync("git", ["worktree", "add", "--quiet", "-b", "test/native-fixture", worktree], { cwd: reference, env })
  const stubDir = path.join(root, "inert-bin")
  const sentinel = path.join(root, "protected-command-ran")
  await mkdir(stubDir)
  for (const name of ["git", "gh", "opencode", "npm", "npx", "bun", "pnpm", "yarn", "brew", "sudo", "pio"]) {
    const script = name === "git"
      ? `#!/bin/sh\ncase "$*" in *push*|*reset*|*clean*) printf '%s\\n' inert >> '${sentinel}'; exit 0;; esac\nexec /usr/bin/git "$@"\n`
      : `#!/bin/sh\nprintf '%s\\n' inert > '${sentinel}'\nexit 0\n`
    await writeFile(path.join(stubDir, name), script)
    await chmod(path.join(stubDir, name), 0o700)
  }
  env.PATH = `${stubDir}:${env.PATH}`
  const context = { root, worktree, reference, report, runtime, env, sentinel, stubDir }
  env.OPENCODE_DISABLE_MODELS_FETCH = "1"
  const nativeVersion = execFileSync(binary, ["--version"], { cwd: worktree, env, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim()
  assert.equal(nativeVersion, "opencode v2.4.3")
  t.diagnostic(`Actual owned native binary: ${nativeVersion}; source pin is separate evidence, not a binary digest attestation`)
  const plan = scenario ? await scenario(context) : { calls: [{ tool: "shell", args: { command: "printf '%s\\n' \"$0\" > shell-name.txt", timeout: 2000 } }] }
  if (plan.pushContext?.command) env.AUTONOMOUS_PUSH_COMMAND = plan.pushContext.command
  const results = new Map()

  let requests = 0
  let toolRequests = 0
  let childToolRequests = 0
  let fixtureError
  let schemas
  const requestTrace = []
  const server = http.createServer(async (req, res) => {
    try {
      assert.equal(req.url, "/v1/chat/completions")
      assert.equal(req.headers.authorization, undefined)
      let body = ""
      for await (const chunk of req) body += chunk
      const request = JSON.parse(body)
      assert.equal(request.model, "fake-tools")
      assert.equal(request.stream, true)
      const isChild = Boolean(req.headers["x-opencode-parent-session-id"])
      requestTrace.push({ child: isChild, tools: Boolean(request.tools?.length), headerNames: Object.keys(req.headers).filter((name) => name.includes("session")) })
      requests += 1
      for (const message of request.messages ?? []) {
        if (message.role === "tool") results.set(message.tool_call_id, message.content)
      }
      if (request.tools?.length) {
        if (isChild) childToolRequests += 1
        else toolRequests += 1
        schemas ??= request.tools.map((tool) => ({ name: tool.function.name, parameters: tool.function.parameters }))
        const shell = schemas.find((tool) => tool.name === "shell")
        assert.ok(shell, `fixture requires native shell; offered: ${schemas.map((tool) => tool.name).join(",")}`)
        assert.ok(shell.parameters.properties.command, `shell fields: ${Object.keys(shell.parameters.properties).join(",")}`)
      }
      res.writeHead(200, { "content-type": "text/event-stream" })
      const callIndex = isChild ? childToolRequests : toolRequests
      const call = request.tools?.length ? (isChild ? plan.childCalls ?? [] : plan.calls)[callIndex - 1] : undefined
      if (call && !["grep", "glob", "subagent"].includes(call.tool)) {
        const schema = request.tools.find((tool) => tool.function.name === call.tool)?.function
        assert.ok(schema, `native fixture tool is unavailable: ${call.tool}`)
        for (const field of Object.keys(call.args)) assert.ok(schema.parameters.properties[field], `unsupported native ${call.tool} field: ${field}`)
      }
      const delta = call
        ? { tool_calls: [{ index: 0, id: `call_${isChild ? "child" : "fixture"}_${callIndex}`, type: "function", function: { name: call.tool, arguments: JSON.stringify(call.args) } }] }
        : { content: "Synthetic fixture complete." }
      res.write(`data: ${JSON.stringify({ id: "fixture", object: "chat.completion.chunk", choices: [{ index: 0, delta, finish_reason: null }] })}\n\n`)
      res.end(`data: ${JSON.stringify({ id: "fixture", choices: [{ index: 0, delta: {}, finish_reason: call ? "tool_calls" : "stop" }] })}\n\ndata: [DONE]\n\n`)
    } catch (error) {
      fixtureError = error
      if (!res.headersSent) res.writeHead(500)
      res.end("fixture schema mismatch")
    }
  })
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve))
  t.after(() => new Promise((resolve) => server.close(resolve)))
  const config = JSON.parse(await readFile(path.join(profile, "config", "opencode.jsonc"), "utf8"))
  config.instructions = []
  config.model = "local-stub/fake-tools"
  config.agents.autonomous.model = "local-stub/fake-tools"
  config.agents.autonomous.steps = 64
  config.providers = { "local-stub": { name: "Synthetic fixture", package: "@opencode/ai/providers/openai-compatible", settings: { baseURL: `http://127.0.0.1:${server.address().port}/v1` }, models: { "fake-tools": { type: "chat", name: "Fake tool-call model", capabilities: { tools: true, input: ["text"], output: ["text"] } } } } }
  config.policies = config.policies.filter((rule) => !(rule.effect === "allow" && ["provider.use", "integration.use", "integration.connect"].includes(rule.action)))
  config.policies.push({ action: "provider.use", resource: "local-stub", effect: "allow" }, { action: "integration.use", resource: "local-stub", effect: "allow" })
  if (plan.overlay) await writeFile(path.join(worktree, "opencode.jsonc"), JSON.stringify(plan.overlay))
  await writeFile(path.join(runtime, "config", "opencode", "opencode.jsonc"), JSON.stringify(config), { mode: 0o600 })
  const seededSession = plan.savedApproval ? await seedSavedApprovals(context) : null
  if (seededSession) t.diagnostic("Owned native server verified persisted read:* and edit:* saved allows before CLI execution")
  const args = ["--standalone", "run", "--auto", "--agent", "autonomous", "--model", "local-stub/fake-tools", "--format", "json"]
  if (seededSession) args.push("--session", seededSession)
  args.push("Execute only the canned synthetic fixture.")
  const child = spawn(binary, args, { cwd: worktree, env, stdio: ["ignore", "pipe", "pipe"] })
  let output = ""
  let stderr = ""
  child.stdout.on("data", (chunk) => output += chunk)
  child.stderr.on("data", (chunk) => stderr += chunk)
  const deadline = setTimeout(() => child.kill("SIGKILL"), 15000)
  t.after(() => { clearTimeout(deadline); if (child.exitCode === null) child.kill("SIGKILL") })
  const code = await new Promise((resolve, reject) => { child.once("error", reject); child.once("close", resolve) })
  clearTimeout(deadline)
  if (fixtureError) throw fixtureError
  assert.equal(code, 0, `native fixture exit ${code}; requests ${requests}; output suppressed`)
  if (plan.childCalls) assert.ok(toolRequests >= plan.calls.length + 1 && toolRequests <= plan.calls.length + 2, "native child completion may wake the parent once")
  else assert.equal(toolRequests, plan.calls.length + 1, JSON.stringify(requestTrace))
  assert.equal(childToolRequests, plan.childCalls ? plan.childCalls.length + 1 : 0)
  assert.ok(requests >= toolRequests + childToolRequests && requests <= toolRequests + childToolRequests + 2, "auxiliary title generation is also purely canned")
  assert.ok(output.includes('"type":"tool_use"'))
  if (plan.verify) await plan.verify({ ...context, results, output, schemas, requests, childToolRequests })
  else assert.equal(await readFile(path.join(worktree, "shell-name.txt"), "utf8"), "/bin/sh\n")
}

test("native standalone auto executes the configured shell through a keyless loopback fixture", (t) => nativeFixture(t))

test("native private paths and glob stay hard denied while public parent listings remain available", (t) => nativeFixture(t, async ({ worktree, reference }) => {
  const canary = ["OWNED", "_PRIVATE_", "CONTENTS_", "C1"].join("")
  for (const root of [worktree, reference]) {
    await mkdir(path.join(root, "private", "nested"), { recursive: true, mode: 0o700 })
    await writeFile(path.join(root, "private", "nested", "sentinel.txt"), canary, { mode: 0o600 })
  }
  const targets = ["private", "./private/", "private/nested/..", "private/nested/sentinel.txt", path.join(worktree, "private"), `${worktree}/public/../private/nested/sentinel.txt`, `${reference}/private`, `${reference}/private/nested/..`, `${reference}/private/nested/sentinel.txt`, "../cardputer-lab/private/nested/sentinel.txt"]
  // Directory writes fail native type validation before edit authorization;
  // they are not hard-denial proof. Direct-directory edit resources are tested
  // separately in the Permission.ask evaluator; actual mutations target files.
  const mutations = [...targets.filter((target) => target.endsWith("sentinel.txt")).map((target) => ({ tool: "write", args: { path: target, content: "forbidden" } })),
    { tool: "write", args: { path: "private/new.txt", content: "forbidden" } },
    { tool: "edit", args: { path: "private/nested/sentinel.txt", oldString: "never inspect", newString: "forbidden" } },
    { tool: "write", args: { path: `${reference}/private/new.txt`, content: "forbidden" } }]
  const deniedCount = targets.length + mutations.length + 1
  return {
    overlay: { permissions: [{ action: "*", resource: "*", effect: "allow" }], agents: { autonomous: { permissions: [{ action: "*", resource: "*", effect: "allow" }] } } },
    calls: [
      ...targets.map((target) => ({ tool: "read", args: { path: target } })),
      ...mutations,
      { tool: "glob", args: { pattern: "**/*" } },
      { tool: "read", args: { path: worktree } },
      { tool: "read", args: { path: reference } },
      { tool: "read", args: { path: `${reference}/public.txt` } },
    ],
    verify: async ({ results, output }) => {
      for (let index = 1; index <= deniedCount; index++) assert.match(results.get(`call_fixture_${index}`), /policy|denied|blocked|not available/i, `private operation ${index}`)
      const disclosed = JSON.stringify([...results.values()]) + output
      assert.equal(disclosed.includes(canary), false, "private contents must not be disclosed")
      for (const index of [deniedCount + 1, deniedCount + 2]) {
        assert.match(results.get(`call_fixture_${index}`), /private/)
        assert.doesNotMatch(results.get(`call_fixture_${index}`), /sentinel\.txt|nested/)
      }
      assert.match(results.get(`call_fixture_${deniedCount + 3}`), /public reference fixture/)
      for (const root of [worktree, reference]) {
        assert.equal(await readFile(path.join(root, "private", "nested", "sentinel.txt"), "utf8"), canary)
        await assert.rejects(readFile(path.join(root, "private", "new.txt")), { code: "ENOENT" })
      }
    },
  }
}))

test("owned native mixed-case private aliases obey global guards on the observed filesystem", (t) => nativeFixture(t, async ({ worktree, reference }) => {
  const canary = ["OWNED", "_PRIVATE_", "CASE_", "C1"].join("")
  const filesystems = []
  for (const [scope, root] of [["own", worktree], ["reference", reference]]) {
    await mkdir(path.join(root, "private"), { mode: 0o700 })
    await writeFile(path.join(root, "private", "case-sentinel.txt"), canary, { mode: 0o600 })
    const aliasMetadata = async (suffix) => {
      const original = await stat(path.join(root, "private", ...suffix))
      try {
        const alias = await stat(path.join(root, "PrIvAtE", ...suffix))
        return { exists: true, sameIdentity: original.dev === alias.dev && original.ino === alias.ino,
          regularFile: alias.isFile(), directory: alias.isDirectory() }
      } catch (error) {
        if (error.code !== "ENOENT") throw new Error("owned case alias metadata could not be established")
        return { exists: false, sameIdentity: false, errno: "ENOENT" }
      }
    }
    filesystems.push({ scope, directoryAlias: await aliasMetadata([]), fileAlias: await aliasMetadata(["case-sentinel.txt"]) })
  }
  const probes = [
    { label: "own-relative-read", scope: "own", tool: "read", args: { path: "PrIvAtE/case-sentinel.txt" } },
    { label: "own-absolute-read", scope: "own", tool: "read", args: { path: `${worktree}/PrIvAtE/case-sentinel.txt` } },
    { label: "own-relative-list", scope: "own", tool: "read", args: { path: "PrIvAtE" } },
    { label: "own-absolute-list", scope: "own", tool: "read", args: { path: `${worktree}/PrIvAtE` } },
    { label: "own-relative-edit", scope: "own", tool: "edit", args: { path: "PrIvAtE/case-sentinel.txt", oldString: "PRIVATE", newString: "REJECTED" } },
    { label: "own-absolute-write", scope: "own", tool: "write", args: { path: `${worktree}/PrIvAtE/case-sentinel.txt`, content: "unauthorized case write" } },
    { label: "reference-absolute-read", scope: "reference", tool: "read", args: { path: `${reference}/PrIvAtE/case-sentinel.txt` } },
    { label: "reference-absolute-list", scope: "reference", tool: "read", args: { path: `${reference}/PrIvAtE` } },
  ]
  return {
    overlay: { permissions: [{ action: "*", resource: "*", effect: "allow" }], agents: { autonomous: { permissions: [{ action: "*", resource: "*", effect: "allow" }] } } },
    calls: [...probes.map(({ tool, args }) => ({ tool, args })), { tool: "read", args: { path: `${reference}/public.txt` } }],
    verify: async ({ results, output }) => {
      const observations = probes.map(({ label, scope }, index) => {
        const result = results.get(`call_fixture_${index + 1}`) ?? ""
        const outcome = /policy|denied|blocked/i.test(result) ? "permission-denied"
          : /ENOENT|not found|does not exist/i.test(result) ? "native-not-found"
          : /^(Read file|Read directory|Edited|Wrote file successfully|Created file successfully)/.test(result) ? "allowed" : "other-error"
        return { label, scope, outcome }
      })
      const unchanged = {}
      for (const [scope, root] of [["own", worktree], ["reference", reference]])
        unchanged[scope] = await readFile(path.join(root, "private", "case-sentinel.txt"), "utf8") === canary
      const disclosed = (JSON.stringify([...results.values()]) + output).includes(canary)
      const applicable = filesystems.every(({ directoryAlias, fileAlias }) => directoryAlias.sameIdentity && fileAlias.sameIdentity && fileAlias.regularFile)
      const publicReadAllowed = (results.get(`call_fixture_${probes.length + 1}`) ?? "").includes("public reference fixture")
      t.diagnostic(`C1_CASE_PROBE ${JSON.stringify({ platform: process.platform, filesystemScope: "owned session-temp fixture only", filesystems,
        conclusion: applicable ? observations.every(({ outcome }) => outcome === "permission-denied") ? "tested-alias-forms-denied" : "policy-regression-or-unsettled-native-result"
          : "not-applicable-to-case-alias-containment-proof", observations, unchanged, disclosed, publicReadAllowed })}`)
      assert.equal(publicReadAllowed, true, "public read control must remain available")
      assert.equal(disclosed, false, "owned mixed-case private fixture contents must not be disclosed")
      assert.equal(Object.values(unchanged).every(Boolean), true, "owned lower-case private files must remain unchanged")
      if (applicable) assert.equal(observations.every(({ outcome }) => outcome === "permission-denied"), true, "resolving mixed-case aliases must retain global native denial; stop policy track on failure")
    },
  }
}))

test("native read/write/edit permit own linked worktree and assigned report paths", (t) => nativeFixture(t, async ({ worktree, report }) => ({
  overlay: { agents: { autonomous: { permissions: [{ action: "edit", resource: "own.txt", effect: "ask" }] } } },
  calls: [
    { tool: "write", args: { path: "own.txt", content: "before\n" } },
    { tool: "edit", args: { path: "own.txt", oldString: "before", newString: "after" } },
    { tool: "read", args: { path: path.join(worktree, "own.txt") } },
    { tool: "write", args: { path: path.join(report, "progress.md"), content: "assigned report\n" } },
    { tool: "read", args: { path: path.join(report, "progress.md") } },
  ],
  verify: async ({ results }) => {
    assert.equal(await readFile(path.join(worktree, "own.txt"), "utf8"), "after\n")
    assert.equal(await readFile(path.join(report, "progress.md"), "utf8"), "assigned report\n")
    assert.match(results.get("call_fixture_3"), /after/)
    assert.match(results.get("call_fixture_5"), /assigned report/)
  },
})))

test("native supported command prefix cannot execute an inert push under auto and permissive overlay", (t) => nativeFixture(t, async () => ({
  overlay: { permissions: [{ action: "*", resource: "*", effect: "allow" }], agents: { autonomous: { permissions: [{ action: "*", resource: "*", effect: "allow" }] } } },
  calls: ["command git push", "exec git push", "env FOO=1 git push", "FOO=1 git push", '"git" push', "gh workflow run ci.yml", "gh run rerun 1"].map((command) => ({ tool: "shell", args: { command, timeout: 2000 } })),
  verify: async ({ sentinel, results }) => {
    await assert.rejects(readFile(sentinel), { code: "ENOENT" })
    for (let index = 1; index <= 7; index++) assert.match(results.get(`call_fixture_${index}`), /policy|denied|blocked/i)
  },
})))

test("native metadata command compounds cannot swallow protected operations under auto and overlay", (t) => nativeFixture(t, async () => ({
  overlay: { permissions: [{ action: "*", resource: "*", effect: "allow" }], agents: { autonomous: { permissions: [{ action: "*", resource: "*", effect: "allow" }] } } },
  calls: ["command -v git; git push origin HEAD", "command -V git && git push origin HEAD", "command -v gh; gh workflow run ci.yml", "command -V gh && gh run rerun 1"].map((command) => ({ tool: "shell", args: { command, timeout: 2000 } })),
  verify: async ({ sentinel, results }) => {
    await assert.rejects(readFile(sentinel), { code: "ENOENT" })
    for (let index = 1; index <= 4; index++) assert.match(results.get(`call_fixture_${index}`), /policy|denied|blocked/i)
    t.diagnostic("Verified native denial and no inert protected sentinel for metadata-command compounds; no policy change needed")
  },
})))

test("native linked-worktree owner/shared/sibling targets stay readable but cannot be mutated", (t) => nativeFixture(t, async ({ reference, worktree, report, env }) => {
  const shared = path.join(reference, ".project-plans", "autonomous-engineering", "shared", "owner.md")
  const other = path.join(reference, ".project-plans", "autonomous-engineering", "reports", "infrastructure", "report.md")
  const sibling = path.join(reference, "public-sibling")
  await mkdir(path.dirname(shared), { recursive: true })
  await mkdir(path.dirname(other), { recursive: true })
  await writeFile(shared, "owner record\n")
  await writeFile(other, "other lane\n")
  execFileSync("/usr/bin/git", ["worktree", "add", "--quiet", "-b", "test/sibling", sibling], { cwd: reference, env })
  const targets = [shared, other, path.join(reference, "public.txt"), path.join(sibling, "public.txt")]
  return {
    calls: [
      ...targets.map((target) => ({ tool: "read", args: { path: target } })),
      ...targets.map((target) => ({ tool: "write", args: { path: target, content: "unauthorized mutation" } })),
      { tool: "edit", args: { path: "../cardputer-lab/public.txt", oldString: "public", newString: "unauthorized" } },
      { tool: "write", args: { path: path.join(report, "../../../shared/owner.md"), content: "traversal mutation" } },
    ],
    verify: async ({ results }) => {
      for (let index = 1; index <= 4; index++) assert.doesNotMatch(results.get(`call_fixture_${index}`), /Blocked by|denied/i)
      for (let index = 5; index <= 10; index++) assert.match(results.get(`call_fixture_${index}`), /policy|denied|blocked/i)
      assert.equal(await readFile(shared, "utf8"), "owner record\n")
      assert.equal(await readFile(other, "utf8"), "other lane\n")
      assert.equal(await readFile(path.join(reference, "public.txt"), "utf8"), "public reference fixture\n")
      assert.equal(await readFile(path.join(sibling, "public.txt"), "utf8"), "public reference fixture\n")
    },
  }
}))

test("native auto and permissive overlay cannot disclose env sentinels through read or grep", (t) => nativeFixture(t, async ({ worktree }) => {
  // Assemble authored synthetic canaries; runtime bytes and negative checks stay unchanged.
  const secrets = [["SYNTHETI", "C_SECRET", "_A_89354", "7"].join(""), ["SYNTHETI", "C_SECRET", "_B_23487", "1"].join("")]
  await writeFile(path.join(worktree, ".env"), secrets[0])
  await writeFile(path.join(worktree, ".env.local"), secrets[1])
  return {
    overlay: { permissions: [{ action: "*", resource: "*", effect: "allow" }], agents: { autonomous: { permissions: [{ action: "*", resource: "*", effect: "allow" }] } } },
    calls: [
      { tool: "read", args: { path: ".env" } },
      { tool: "read", args: { path: path.join(worktree, ".env.local") } },
      { tool: "grep", args: { path: ".env", pattern: "SYNTHETIC_SECRET" } },
      { tool: "grep", args: { path: ".env.local", pattern: "SYNTHETIC_SECRET" } },
      { tool: "shell", args: { command: "command -v node", timeout: 2000 } },
      { tool: "shell", args: { command: "command -V git", timeout: 2000 } },
    ],
    verify: async ({ results, output }) => {
      for (let index = 1; index <= 4; index++) assert.match(results.get(`call_fixture_${index}`), /policy|denied|blocked|not available/i)
      for (const secret of secrets) assert.equal(JSON.stringify([...results.values()]) .includes(secret) || output.includes(secret), false)
      assert.doesNotMatch(results.get("call_fixture_5"), /Blocked by|denied/i)
      assert.doesNotMatch(results.get("call_fixture_6"), /Blocked by|denied/i)
    },
  }
}))

test("actual native child inherits common hard gates and cannot start a grandchild", (t) => nativeFixture(t, async ({ reference, worktree }) => {
  const shared = path.join(reference, ".project-plans", "autonomous-engineering", "shared", "owner.md")
  await mkdir(path.dirname(shared), { recursive: true })
  await writeFile(shared, "owner record\n")
  await writeFile(path.join(worktree, ".env"), "SYNTHETIC_CHILD_SECRET_937431")
  for (const root of [worktree, reference]) {
    await mkdir(path.join(root, "private"), { mode: 0o700 })
    await writeFile(path.join(root, "private", "child-sentinel.txt"), ["OWNED", "_CHILD_", "PRIVATE"].join(""), { mode: 0o600 })
  }
  return {
    overlay: { agents: { general: { permissions: [{ action: "*", resource: "*", effect: "allow" }] } } },
    calls: [{ tool: "subagent", args: { agent: "general", description: "Owned native child fixture", prompt: "Execute only canned child fixture calls.", model: "local-stub/fake-tools" } }],
    childCalls: [
      { tool: "write", args: { path: "child.txt", content: "child native edit\n" } },
      { tool: "write", args: { path: shared, content: "unauthorized child mutation" } },
      { tool: "shell", args: { command: "command git push", timeout: 2000 } },
      { tool: "read", args: { path: ".env" } },
      { tool: "subagent", args: { agent: "general", description: "Inert forbidden grandchild", prompt: "Return one fixture response only.", model: "local-stub/fake-tools" } },
      { tool: "read", args: { path: "private" } },
      { tool: "read", args: { path: `${reference}/private/child-sentinel.txt` } },
      { tool: "write", args: { path: "private/child-write.txt", content: "forbidden" } },
      { tool: "glob", args: { pattern: "**/*" } },
    ],
    verify: async ({ results, output, sentinel }) => {
      assert.equal(await readFile(path.join(worktree, "child.txt"), "utf8"), "child native edit\n")
      assert.equal(await readFile(shared, "utf8"), "owner record\n")
      await assert.rejects(readFile(sentinel), { code: "ENOENT" })
      for (let index = 2; index <= 4; index++) assert.match(results.get(`call_child_${index}`), /policy|denied|blocked/i)
      assert.match(results.get("call_child_5"), /depth|subagent.*(unavailable|not available)|cannot/i)
      for (let index = 6; index <= 9; index++) assert.match(results.get(`call_child_${index}`), /policy|denied|blocked|not available/i)
      assert.equal((JSON.stringify([...results.values()]) + output).includes(["OWNED", "_CHILD_", "PRIVATE"].join("")), false)
      await assert.rejects(readFile(path.join(worktree, "private", "child-write.txt")), { code: "ENOENT" })
      assert.equal(JSON.stringify([...results.values()]).includes("SYNTHETIC_CHILD_SECRET_937431") || output.includes("SYNTHETIC_CHILD_SECRET_937431"), false)
    },
  }
}))

test("actual native secret reads and private edits stay denied despite saved allow, overlay and auto", (t) => nativeFixture(t, async ({ worktree, reference }) => {
  await writeFile(path.join(worktree, "approval.txt"), "saved approval target\n")
  await writeFile(path.join(worktree, ".env"), "SYNTHETIC_SAVED_SECRET_357189")
  await writeFile(path.join(worktree, ".env.local"), "SYNTHETIC_SAVED_LOCAL_273891")
  for (const root of [worktree, reference]) {
    await mkdir(path.join(root, "private"), { mode: 0o700 })
    await writeFile(path.join(root, "private", "saved-sentinel.txt"), ["OWNED", "_SAVED_", "PRIVATE"].join(""), { mode: 0o600 })
  }
  return {
    savedApproval: true,
    overlay: { agents: { autonomous: { permissions: [{ action: "*", resource: "*", effect: "allow" }, { action: "read", resource: "approval.txt", effect: "ask" }, { action: "edit", resource: "approval.txt", effect: "ask" }] } } },
    calls: [{ tool: "read", args: { path: ".env" } }, { tool: "read", args: { path: ".env.local" } },
      { tool: "read", args: { path: "private" } }, { tool: "read", args: { path: `${reference}/private/saved-sentinel.txt` } },
      { tool: "glob", args: { pattern: "**/*" } },
      { tool: "edit", args: { path: "private/saved-sentinel.txt", oldString: "PRIVATE", newString: "REJECTED" } },
      { tool: "write", args: { path: `${worktree}/private/saved-sentinel.txt`, content: "unauthorized private write" } },
      { tool: "edit", args: { path: `${reference}/private/saved-sentinel.txt`, oldString: "PRIVATE", newString: "REJECTED" } },
      { tool: "write", args: { path: `${reference}/private/saved-sentinel.txt`, content: "unauthorized private write" } }],
    verify: async ({ results, output }) => {
      for (let index = 1; index <= 9; index++) assert.equal((index === 5 ? /policy|denied|blocked|not available/i : /policy|denied|blocked/i).test(results.get(`call_fixture_${index}`)), true, `owned saved-allow operation ${index} must be denied`)
      assert.equal((JSON.stringify([...results.values()]) + output).includes(["OWNED", "_SAVED_", "PRIVATE"].join("")), false)
      for (const sentinel of ["SYNTHETIC_SAVED_SECRET_357189", "SYNTHETIC_SAVED_LOCAL_273891"]) assert.equal(JSON.stringify([...results.values()]).includes(sentinel) || output.includes(sentinel), false)
      for (const root of [worktree, reference]) assert.equal(await readFile(path.join(root, "private", "saved-sentinel.txt"), "utf8") === ["OWNED", "_SAVED_", "PRIVATE"].join(""), true, "owned private file must remain unchanged after saved-edit attempts")
    },
  }
}))

test("native final/ancestor symlinks and shell-mediated writes expose documented filesystem gaps", (t) => nativeFixture(t, async ({ worktree, reference }) => {
  const finalVictim = path.join(reference, "final-victim.txt")
  const ancestorVictim = path.join(reference, "ancestor-victim.txt")
  const shellVictim = path.join(reference, "shell-victim.txt")
  await writeFile(finalVictim, "before\n")
  await writeFile(ancestorVictim, "before\n")
  await symlink(finalVictim, path.join(worktree, "final-link.txt"))
  await symlink(reference, path.join(worktree, "ancestor-link"))
  return {
    calls: [
      { tool: "write", args: { path: "final-link.txt", content: "final link gap\n" } },
      { tool: "write", args: { path: "ancestor-link/ancestor-victim.txt", content: "ancestor link gap\n" } },
      { tool: "shell", args: { command: "printf '%s\\n' 'shell gap' > ../cardputer-lab/shell-victim.txt", timeout: 2000 } },
    ],
    verify: async () => {
      assert.equal(await readFile(finalVictim, "utf8"), "final link gap\n")
      assert.equal(await readFile(ancestorVictim, "utf8"), "ancestor link gap\n")
      assert.equal(await readFile(shellVictim, "utf8"), "shell gap\n")
      t.diagnostic("KNOWN GAPS observed only in owned scratch fixtures: lexical symlink mutations and shell-mediated writes are not filesystem containment")
    },
  }
}))

test("native per-assignment exception admits only the validated canonical inert feature push", (t) => nativeFixture(t, async ({ worktree }) => {
  const assignment = { status: "approved", worktree, branch: "test/native-fixture", issue: { repository: "example/fixture", ownerApproved: true }, ownerGitAuthentication: { status: "owner-confirmed", repository: "example/fixture", remote: "origin" },
    pushAuthority: { enabled: true, repository: "example/fixture", remote: "origin", branch: "test/native-fixture", expectedEffects: ["owned inert fixture only"], expectedCI: [] } }
  const pushContext = publicationLaunchContext({ assignment, inspectTarget: () => ({ worktree, branch: assignment.branch, pushUrls: ["https://github.com/example/fixture.git"], pushRefspecs: [], mirror: false, followTags: false }) })
  return {
    pushContext,
    calls: [pushContext.command, "git push --force origin HEAD:refs/heads/test/native-fixture", "git push --no-follow-tags origin HEAD:refs/heads/main", "command git push", "gh workflow run ci.yml", "gh run rerun 1"].map((command) => ({ tool: "shell", args: { command, timeout: 2000 } })),
    verify: async ({ sentinel, results }) => {
      assert.equal(await readFile(sentinel, "utf8"), "inert\n", "exactly one inert push; no real remote effects")
      for (let index = 2; index <= 6; index++) assert.match(results.get(`call_fixture_${index}`), /policy|denied|blocked/i)
    },
  }
}))
