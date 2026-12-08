import assert from "node:assert/strict"
import test from "node:test"
import { assessLifecycle, observeOwnedWork } from "../lib/lifecycle.mjs"

const root = { id: "ses_root", projectID: "prj_fixture", location: { directory: "/synthetic/worktree" },
  time: { created: 1, busy: 100, idle: 200 }, outcome: "succeeded" }
const child = (id, parentID = root.id) => ({ ...root, id, parentID, time: { created: 2, busy: 101, idle: 199 } })
const normal = { exitCode: 0, signal: null, stopReason: "completed", errorType: null }
const decide = (observation, patch = {}) => assessLifecycle({ root, observation, run: normal, admittedAt: 90, observedAt: 250, ...patch })

test("paginated parent recursion accounts for grandchildren and available jobs older than prompt admission", async () => {
  const routes = []
  const observation = await observeOwnedWork({ root, knownChildIDs: ["ses_grandchild"], query: async (route) => {
    routes.push(route)
    const url = new URL(route, "https://synthetic.invalid")
    if (url.pathname === "/api/experimental/job") return { data: [
      { id: "older-shell", sessionID: "ses_grandchild", kind: "shell", status: "running", time: { started: 3 }, command: "NEVER_RETAIN_SYNTHETIC_COMMAND", title: "NEVER_RETAIN_SYNTHETIC_TITLE" },
      { id: "done-delegation", sessionID: root.id, kind: "subagent", childSessionID: "ses_second", status: "completed", time: { started: 4, completed: 5 }, description: "NEVER_RETAIN_SYNTHETIC_DESCRIPTION" },
    ] }
    if (url.searchParams.get("parentID") === root.id) return url.searchParams.has("cursor")
      ? { data: [child("ses_second")], cursor: {} }
      : { data: [child("ses_first")], cursor: { next: "next-page" } }
    if (url.searchParams.get("parentID") === "ses_first") return { data: [child("ses_grandchild", "ses_first")], cursor: {} }
    return { data: [], cursor: {} }
  } })
  assert.equal(observation.enumerationComplete, true)
  assert.equal(observation.jobsComplete, true)
  assert.deepEqual(observation.children.ids, ["ses_first", "ses_second", "ses_grandchild"])
  assert.equal(observation.children.tokens, null, "optional telemetry is separate from known lifecycle")
  assert.ok(routes.some((route) => route.includes("cursor=next-page")))
  assert.equal(routes.filter((route) => route.includes("/job?")).length, 1)
  assert.ok(routes.at(-1).endsWith("sessionID=ses_root&descendants=true"), "all available statuses, no prompt-time or status cutoff")
  assert.doesNotMatch(JSON.stringify(observation), /NEVER_RETAIN/)
  assert.deepEqual(decide(observation).blockers, ["available-owned-job-running"])
  observation.jobs[0].status = "completed"
  assert.equal(decide(observation).status, "quiescent", "missing child steps/tokens/cost is not lifecycle uncertainty")
})

test("duplicate IDs, cursor loops, malformed pages and missing previous children fail closed without losing observed lower bounds", async () => {
  for (const mode of ["duplicate", "cursor-loop", "malformed-page", "missing-previous", "bad-parent", "query-failed"]) {
    let queries = 0
    const observation = await observeOwnedWork({ root, knownChildIDs: mode === "missing-previous" ? ["ses_missing"] : [], query: async (route) => {
      assert.ok(++queries < 10, "bounded traversal, never infinite")
      if (mode === "query-failed") throw new Error("synthetic metadata unavailable")
      const url = new URL(route, "https://synthetic.invalid")
      if (mode === "malformed-page") return { data: [], cursor: null }
      if (url.searchParams.get("parentID") !== root.id) return { data: [], cursor: {} }
      const item = { ...child("ses_seen", mode === "bad-parent" ? "ses_other" : root.id), cost: 0.02,
        tokens: { input: 4, output: 2, reasoning: 0, cache: { read: 0, write: 0 } } }
      return { data: mode === "cursor-loop" && queries > 1 ? [] : [item], cursor: mode === "cursor-loop" || mode === "duplicate" ? { next: "same" } : {} }
    } })
    assert.equal(observation.enumerationComplete, false, mode)
    assert.equal(decide(observation).status, "RECOVERY", mode)
    if (["duplicate", "cursor-loop", "missing-previous"].includes(mode)) {
      assert.equal(observation.children.observedTokensLowerBound, 6)
      assert.deepEqual(observation.children.ids, ["ses_seen"])
    }
  }
})

test("malformed or failed all-job responses and absent job/child linkage cannot establish safe release", async () => {
  for (const response of [null, { data: {} }, { data: [], cursor: { next: "unsupported-job-page" } }, { data: [null] }, { data: [{ id: "j", kind: "subagent", sessionID: root.id, childSessionID: "ses_missing", status: "completed", time: { started: 3 } }] }]) {
    const observation = await observeOwnedWork({ root, query: async (route) => route.startsWith("/api/session?") ? { data: [], cursor: {} } : response })
    assert.equal(observation.jobsComplete, false)
    assert.equal(decide(observation).status, "RECOVERY")
  }
})

test("CLI exit, last terminal outcomes and an empty fresh-process active set alone are not normal drain evidence", async () => {
  const observation = await observeOwnedWork({ root, query: async (route) => route.startsWith("/api/session?") ? { data: [], cursor: {} } : { data: [] } })
  assert.equal(decide(observation).status, "quiescent")
  for (const patch of [
    { run: { ...normal, exitCode: 1 } }, { run: { ...normal, signal: "SIGINT" } },
    { run: { ...normal, stopReason: "interrupted" } }, { run: { ...normal, errorType: "invalid-json-event" } },
    { root: { ...root, time: { ...root.time, busy: 201 } } }, { root: { ...root, time: { ...root.time, busy: 10, idle: 20 } } },
    { root: { ...root, time: { created: 1 } } }, { previousRoot: root }, { root: { ...root, id: undefined } },
  ]) assert.equal(decide(observation, patch).status, "RECOVERY")
})
