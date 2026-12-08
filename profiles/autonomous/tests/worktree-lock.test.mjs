import assert from "node:assert/strict"
import { chmod, lstat, mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises"
import path from "node:path"
import os from "node:os"
import test from "node:test"
import { acquireWorktreeLock, requestWorktreeCancellation, worktreeLockPaths } from "../lib/worktree-lock.mjs"

async function fixture(t) {
  const hostHome = await realpath(await mkdtemp(path.join(os.tmpdir(), "autonomous-common-lock-")))
  t.after(() => rm(hostHome, { recursive: true, force: true }))
  return { hostHome, worktree: path.join(hostHome, "one"), runtimeRoot: path.join(hostHome, "private-runtime"), assignmentId: "assignment-one" }
}

test("same canonical worktree contends across runtime paths while independent worktrees remain parallel", async (t) => {
  const target = await fixture(t)
  const first = await acquireWorktreeLock(target)
  assert.equal((await lstat(path.dirname(first.path))).mode & 0o777, 0o700)
  assert.equal((await lstat(first.path)).mode & 0o777, 0o600)
  await assert.rejects(acquireWorktreeLock({ ...target, runtimeRoot: path.join(target.hostHome, "another-runtime"), assignmentId: "another-assignment" }), /already exists/)
  const parallel = await acquireWorktreeLock({ ...target, worktree: path.join(target.hostHome, "two") })
  await parallel.admit()
  parallel.concludeSafely()
  await parallel.finish()
  await first.finish() // Safe refusal before any admitted execution.
  await assert.rejects(lstat(first.path), { code: "ENOENT" })
})

test("only owning assignment/runtime/token may request cooperative cancellation, never unlink another lock", async (t) => {
  const target = await fixture(t)
  const lock = await acquireWorktreeLock(target)
  await lock.admit()
  for (const patch of [{ assignmentId: "wrong-assignment" }, { runtimeRoot: "wrong-runtime" }])
    await assert.rejects(requestWorktreeCancellation({ ...target, ...patch }), /ownership/)
  await assert.rejects(lstat(lock.cancelPath), { code: "ENOENT" })
  assert.equal(await requestWorktreeCancellation(target), "cancellation-requested")
  assert.equal(await requestWorktreeCancellation(target), "cancellation-already-requested")
  const marker = JSON.parse(await readFile(lock.cancelPath))
  assert.equal(marker.runToken, lock.runToken)
  assert.equal(marker.assignmentId, target.assignmentId)
  await lock.finish() // No corroborated normal drain, even though CLI caller exists.
  assert.equal(JSON.parse(await readFile(lock.path)).state, "RECOVERY")
  await assert.rejects(acquireWorktreeLock(target), /already exists/)
  await assert.rejects(requestWorktreeCancellation(target), /RECOVERY/)
  assert.equal((await lstat(lock.cancelPath)).mode & 0o777, 0o600)
})

test("stale, ambiguous, wrong-owner and symlink lock state is never autonomously broken", async (t) => {
  const target = await fixture(t)
  const lock = await acquireWorktreeLock(target)
  const original = JSON.parse(await readFile(lock.path))
  for (const patch of [{ pid: 2147483647 }, { runToken: "invalid" }, { ownerUid: process.getuid() + 1 }]) {
    const bytes = JSON.stringify({ ...original, ...patch })
    await writeFile(lock.path, bytes)
    await assert.rejects(requestWorktreeCancellation(target), /recovery/)
    await assert.rejects(acquireWorktreeLock(target), /already exists/)
    assert.equal(await readFile(lock.path, "utf8"), bytes)
  }
  await rm(lock.path) // Test-owned fixtures only, not a recovery interface.
  const sentinel = path.join(target.hostHome, "untouched")
  await writeFile(sentinel, "synthetic untouched")
  await symlink(sentinel, lock.path)
  await assert.rejects(acquireWorktreeLock(target), /already exists/)
  await assert.rejects(requestWorktreeCancellation(target), /ambiguous/)
  assert.equal(await readFile(sentinel, "utf8"), "synthetic untouched")
})

test("common namespace rejects symlinked and nonprivate directories", async (t) => {
  const target = await fixture(t)
  const { directory } = worktreeLockPaths(target.hostHome, target.worktree)
  const other = path.join(target.hostHome, "other")
  await mkdir(other, { mode: 0o700 })
  await symlink(other, directory)
  await assert.rejects(acquireWorktreeLock(target), /owner-private/)
  await rm(directory)
  await mkdir(directory, { mode: 0o700 })
  await chmod(directory, 0o755)
  await assert.rejects(acquireWorktreeLock(target), /owner-private/)
})

test("ambiguous cancellation cleanup never advertises an admitted worktree as safely available", async (t) => {
  const target = await fixture(t)
  const lock = await acquireWorktreeLock(target)
  await lock.admit()
  await requestWorktreeCancellation(target)
  const marker = JSON.parse(await readFile(lock.cancelPath))
  await writeFile(lock.cancelPath, JSON.stringify({ ...marker, runToken: "e".repeat(32) }))
  lock.concludeSafely()
  await assert.rejects(lock.finish(), /ambiguous/)
  assert.equal(JSON.parse(await readFile(lock.path)).state, "RECOVERY")
  await assert.rejects(acquireWorktreeLock(target), /already exists/)
})

test("prepare and refresh refuse unsupported cancellation instead of creating an ignored marker", async (t) => {
  for (const operation of ["prepare", "refresh"]) {
    const target = await fixture(t)
    const lock = await acquireWorktreeLock({ ...target, operation })
    await assert.rejects(requestWorktreeCancellation(target), /not supported.*no cancellation accepted/)
    await assert.rejects(lstat(lock.cancelPath), { code: "ENOENT" })
    await lock.finish()
    await assert.rejects(lstat(lock.path), { code: "ENOENT" })
  }
})
test("malformed or unowned existing cancellation markers are never acknowledged or removed", async (t) => {
  for (const patch of [{ requestedAt: undefined }, { requestedAt: "not-a-date" }, { state: "RECOVERY" },
    { assignmentId: "another-assignment" }, { runtimeRoot: "another-runtime" }, { runToken: "f".repeat(32) }, { operation: "refresh" }]) {
    const target = await fixture(t)
    const lock = await acquireWorktreeLock(target)
    const record = JSON.parse(await readFile(lock.path))
    const bytes = JSON.stringify({ ...record, requestedAt: new Date().toISOString(), ...patch })
    await writeFile(lock.cancelPath, bytes, { mode: 0o600 })
    await assert.rejects(requestWorktreeCancellation(target), /ambiguous/)
    await assert.rejects(lock.cancellationRequested(), /ambiguous/)
    await lock.finish()
    assert.equal(JSON.parse(await readFile(lock.path)).state, "RECOVERY")
    assert.equal(await readFile(lock.cancelPath, "utf8"), bytes)
  }
})
