import { createHash, randomBytes } from "node:crypto"
import { constants } from "node:fs"
import { lstat, mkdir, open, realpath, rename, unlink } from "node:fs/promises"
import path from "node:path"

const fail = (message) => { throw new Error(message) }
const uid = () => process.getuid()

// hostHome is the canonical launcher HOME, not the isolated native HOME or
// ownerHomeFromProfile (which locates reviewed sources). All currently validated
// worktree paths bind the same canonical host HOME for a given worktree.
export function worktreeLockPaths(hostHome, worktree) {
  const directory = path.join(hostHome, ".opencode-autonomous-locks")
  const key = createHash("sha256").update(worktree).digest("hex")
  return { directory, lockPath: path.join(directory, `${key}.json`), key }
}

async function privateDirectory(directory, create = false) {
  if (create) await mkdir(directory, { mode: 0o700 }).catch((error) => { if (error.code !== "EEXIST") throw error })
  const info = await lstat(directory)
  if (!info.isDirectory() || info.isSymbolicLink() || info.uid !== uid() || (info.mode & 0o777) !== 0o700 ||
    await realpath(directory) !== directory) fail("common worktree lock directory is not canonical, owner-private 0700")
}

async function readRecord(filepath) {
  const file = await open(filepath, constants.O_RDONLY | constants.O_NOFOLLOW)
  try {
    const info = await file.stat()
    if (!info.isFile() || info.uid !== uid() || (info.mode & 0o777) !== 0o600 || info.nlink !== 1 || info.size > 16 * 1024)
      fail("worktree lock record is not an owner-private regular 0600 file")
    return JSON.parse(await file.readFile("utf8"))
  } finally { await file.close() }
}

function matches(record, expected) {
  return record?.version === 1 && ["assignmentId", "runtimeRoot", "worktree", "ownerUid", "runToken", "pid", "operation"].every((key) => record[key] === expected[key])
}

function validCancellation(record, owner) {
  return matches(record, owner) && ["preflight", "executing"].includes(record.state) &&
    typeof record.requestedAt === "string" && Number.isFinite(Date.parse(record.requestedAt))
}

async function writeExclusive(filepath, value) {
  const file = await open(filepath, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600)
  try { await file.writeFile(`${JSON.stringify(value, null, 2)}\n`) } finally { await file.close() }
}

export async function acquireWorktreeLock({ hostHome, worktree, runtimeRoot, assignmentId, operation = "new" }) {
  const { directory, lockPath, key } = worktreeLockPaths(hostHome, worktree)
  await privateDirectory(directory, true)
  const record = { version: 1, assignmentId, worktree, runtimeRoot, operation, ownerUid: uid(), runToken: randomBytes(16).toString("hex"),
    pid: process.pid, state: "preflight", startedAt: new Date().toISOString() }
  try { await writeExclusive(lockPath, record) } catch (error) {
    if (error.code === "EEXIST") fail("common worktree assignment lock already exists; owner recovery is required, never force-unlock")
    throw error
  }
  const cancelPath = path.join(directory, `${key}.${record.runToken}.cancel.json`)
  let admitted = false
  let recoveryRequired = false
  let safe = false
  const verify = async () => {
    await privateDirectory(directory)
    const current = await readRecord(lockPath)
    if (!matches(current, record) || current.state !== record.state) fail("common worktree lock ownership changed; preserve for owner recovery")
  }
  const update = async (state) => {
    await verify()
    const temporary = `${lockPath}.${record.runToken}.tmp`
    await writeExclusive(temporary, { ...record, state })
    await verify()
    await rename(temporary, lockPath)
    record.state = state
  }
  const cancellationRequested = async () => {
    await verify()
    try {
      const cancel = await readRecord(cancelPath)
      if (!validCancellation(cancel, record)) fail("invalid cancellation ownership")
      return true
    } catch (error) {
      if (error.code === "ENOENT") return false
      recoveryRequired = true
      fail("cancellation marker ownership is ambiguous; owner recovery required")
    }
  }
  return {
    path: lockPath, cancelPath, runToken: record.runToken,
    get admitted() { return admitted },
    cancellationRequested,
    admit: async () => {
      if (await cancellationRequested()) return false
      admitted = true
      await update("executing")
      return true
    },
    // Only the runner's positive no-process-started result permits this reset.
    // Ambiguous ownership still retains recoveryRequired independently.
    processNotStarted: () => { admitted = false },
    requireRecovery: () => { recoveryRequired = true },
    concludeSafely: () => { safe = true },
    finish: async () => {
      if (recoveryRequired || (admitted && !safe)) { await update("RECOVERY"); return }
      try {
        await verify()
        if (await cancellationRequested()) await unlink(cancelPath)
        await verify()
        await unlink(lockPath)
      } catch (error) {
        await update("RECOVERY").catch(() => {})
        throw error
      }
    },
  }
}

export async function requestWorktreeCancellation({ hostHome, worktree, runtimeRoot, assignmentId }) {
  const { directory, lockPath, key } = worktreeLockPaths(hostHome, worktree)
  let record
  try { await privateDirectory(directory); record = await readRecord(lockPath) } catch (error) {
    if (error.code === "ENOENT") return "no-active-launcher-run"
    fail("worktree lock is ambiguous; owner recovery is required")
  }
  if (record?.version !== 1 || record.assignmentId !== assignmentId || record.worktree !== worktree || record.runtimeRoot !== runtimeRoot ||
    record.ownerUid !== uid() || !/^[a-f0-9]{32}$/.test(record.runToken ?? "") || !Number.isSafeInteger(record.pid) || record.pid <= 0 ||
    !["preflight", "executing"].includes(record.state)) fail("worktree lock cancellation ownership is ambiguous or RECOVERY; owner recovery is required")
  if (["prepare", "refresh"].includes(record.operation)) fail("cancellation is not supported during prepare or refresh; no cancellation accepted")
  if (!["new", "resume"].includes(record.operation)) fail("worktree lock cancellation operation is ambiguous; owner recovery is required")
  try { process.kill(record.pid, 0) } catch { fail("worktree lock appears stale; owner recovery is required, never force-unlock") }
  const cancelPath = path.join(directory, `${key}.${record.runToken}.cancel.json`)
  await privateDirectory(directory)
  const current = await readRecord(lockPath)
  if (!matches(current, record) || !["preflight", "executing"].includes(current.state)) fail("worktree lock ownership changed before cancellation")
  try { await writeExclusive(cancelPath, { ...record, requestedAt: new Date().toISOString() }) } catch (error) {
    if (error.code !== "EEXIST") throw error
    try {
      if (!validCancellation(await readRecord(cancelPath), record)) fail("invalid cancellation ownership")
    } catch { fail("existing cancellation marker ownership is ambiguous; owner recovery is required") }
    return "cancellation-already-requested"
  }
  return "cancellation-requested"
}
