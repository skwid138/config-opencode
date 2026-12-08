// Contracts: anomalyco/opencode@4e517ca4987fd57daffef1b47dd16c31c165b114
// Session.Info is durable metadata; outcome is LAST terminal, busy is LATEST
// start. Job.list covers available/unconsumed background jobs, not full history.
const sessionID = (id) => typeof id === "string" && /^ses_[A-Za-z0-9_-]+$/.test(id)
const terminal = (value) => ["succeeded", "failed", "interrupted"].includes(value)
const fail = () => { throw new Error("native owned-work metadata is incomplete or inconsistent") }

function projectSession(session, root, parentID) {
  if (!sessionID(session?.id) || session.parentID !== parentID || session.projectID !== root.projectID ||
    session.location?.directory !== root.location?.directory) fail()
  const { created, busy, idle } = session.time ?? {}
  const values = session.tokens && [session.tokens.input, session.tokens.output, session.tokens.reasoning, session.tokens.cache?.read, session.tokens.cache?.write]
  return { id: session.id, parentID, time: { created, busy, idle }, outcome: terminal(session.outcome) ? session.outcome : null,
    tokens: values?.every((value) => Number.isFinite(value) && value >= 0) ? values.reduce((a, b) => a + b, 0) : null,
    costUsd: Number.isFinite(session.cost) && session.cost >= 0 ? session.cost : null }
}

export async function observeOwnedWork({ root, knownChildIDs = [], query }) {
  const children = []
  const jobs = []
  let enumerationComplete = false
  let jobsComplete = false
  try {
    if (!sessionID(root?.id)) fail()
    const seen = new Set([root.id])
    const pending = [root.id]
    let requests = 0
    while (pending.length) {
      const parentID = pending.shift()
      const cursors = new Set()
      let cursor
      do {
        if (++requests > 256) fail() // Inconclusive, never an unbounded page loop.
        const response = await query(`/api/session?parentID=${encodeURIComponent(parentID)}&limit=100${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`)
        if (!Array.isArray(response?.data) || !response.cursor || typeof response.cursor !== "object" || Array.isArray(response.cursor)) fail()
        for (const raw of response.data) {
          const child = projectSession(raw, root, parentID)
          if (seen.has(child.id)) fail()
          seen.add(child.id)
          children.push(child)
          pending.push(child.id)
        }
        cursor = response.cursor.next
        if (cursor !== undefined && (typeof cursor !== "string" || !cursor || cursors.has(cursor))) fail()
        if (cursor) cursors.add(cursor)
      } while (cursor)
    }
    // A prior child cannot disappear and regain budget or ownership. Complete
    // parent recursion must still account for every previously owned child.
    if (knownChildIDs.some((id) => !sessionID(id) || !seen.has(id))) fail()
    enumerationComplete = true
    const response = await query(`/api/experimental/job?sessionID=${encodeURIComponent(root.id)}&descendants=true`)
    if (!Array.isArray(response?.data) || Object.keys(response).some((key) => key !== "data")) fail()
    const jobIDs = new Set()
    for (const row of response.data) {
      if (!row || typeof row.id !== "string" || !row.id || jobIDs.has(row.id) || !seen.has(row.sessionID) ||
        !["shell", "subagent", "image", "video", "codemode"].includes(row.kind) ||
        !["running", "completed", "error", "cancelled"].includes(row.status) || !Number.isFinite(row.time?.started) ||
        (row.time.completed !== undefined && (!Number.isFinite(row.time.completed) || row.time.completed < row.time.started)) ||
        (row.kind === "subagent" && (!sessionID(row.childSessionID) ||
          children.find((child) => child.id === row.childSessionID)?.parentID !== row.sessionID))) fail()
      jobIDs.add(row.id)
      // Discard command, description, titles and all other payload fields here.
      jobs.push({ id: row.id, sessionID: row.sessionID, kind: row.kind, status: row.status,
        time: { started: row.time.started, ...(row.time.completed === undefined ? {} : { completed: row.time.completed }) },
        ...(row.kind === "subagent" ? { childSessionID: row.childSessionID } : {}) })
    }
    jobsComplete = true
  } catch { /* Partial observations remain lower bounds, never complete proof. */ }
  const sum = (field) => children.reduce((total, child) => total + (child[field] ?? 0), 0)
  const known = (field) => enumerationComplete && children.every((child) => child[field] !== null)
  return {
    enumerationComplete, jobsComplete, sessions: children, jobs,
    children: { ids: children.map((child) => child.id), outcomes: children.map(({ id, outcome }) => ({ id, outcome })),
      count: enumerationComplete ? children.length : null, tokens: known("tokens") ? sum("tokens") : null,
      costUsd: known("costUsd") ? sum("costUsd") : null, observedTokensLowerBound: sum("tokens"), observedCostUsdLowerBound: sum("costUsd"),
      status: known("tokens") && known("costUsd") ? "observed" : "unknown" },
  }
}

export function assessLifecycle({ root, observation, run, admittedAt, previousRoot, childIdentityUnknown = false, observedAt = Date.now() }) {
  const blockers = []
  if (!run || run.exitCode !== 0 || run.signal || run.errorType || run.stopReason !== "completed") blockers.push("native-normal-drain-not-established")
  if (!observation.enumerationComplete) blockers.push("owned-session-enumeration-incomplete")
  if (childIdentityUnknown) blockers.push("observed-child-identity-missing")
  if (!observation.jobsComplete) blockers.push("available-owned-job-query-incomplete")
  if (observation.jobs.some((job) => job.status === "running")) blockers.push("available-owned-job-running")
  const idle = (session) => {
    const { created, busy, idle: ended } = session?.time ?? {}
    return sessionID(session?.id) && terminal(session.outcome) && [created, busy, ended].every(Number.isFinite) &&
      created <= busy && busy <= ended && ended <= observedAt
  }
  if (!idle(root) || !Number.isFinite(admittedAt) || root.time.busy < admittedAt ||
    (previousRoot && (root.id !== previousRoot.id || root.time.created !== previousRoot.time?.created ||
      !Number.isFinite(previousRoot.time?.busy) || !Number.isFinite(previousRoot.time?.idle) ||
      root.time.busy <= previousRoot.time.busy || root.time.idle <= previousRoot.time.idle))) blockers.push("current-root-idle-not-established")
  if (observation.sessions.some((child) => !idle(child))) blockers.push("current-child-idle-not-established")
  return { version: 1, status: blockers.length ? "RECOVERY" : "quiescent", blockers,
    basis: "native normal CLI drain corroborated by current root/descendant times and complete available-job metadata; not arbitrary OS-process absence",
    observedAt, sessions: [root, ...observation.sessions].filter(Boolean).map(({ id, time, outcome }) => ({ id, time: { created: time?.created, busy: time?.busy, idle: time?.idle }, outcome: terminal(outcome) ? outcome : null })),
    jobs: observation.jobs }
}
