/**
 * A per-root advisory file lock for multi-process writers.
 *
 * The stores are "read the whole JSON → edit → write it back". Two processes
 * sharing a root will otherwise overwrite each other's edits; measured on the
 * registry: 16 processes creating 8 agents each reported 128 successes and
 * persisted between 42 and 71. The lock is the smallest change that closes
 * that window: one lock file per root, `O_EXCL` create, pid + token + timestamp
 * in the body, and a bounded retry loop.
 *
 * Lock-file create, reclaim and release each guard against a race that an
 * earlier version got wrong: treating a lock file that is *already gone*
 * (`ENOENT`) as stale. Between another process's release and our stat, the path
 * can be free — and deleting it then would tear down the lock a different
 * process just acquired, letting two writers into the critical section.
 *
 *   1. release   only unlinks a file whose body carries our own token;
 *   2. reclaim   moves the lock aside with an atomic rename (only one process
 *                can win that rename) and re-checks the inode/token it actually
 *                moved; if it turns out the path was replaced by a live lock in
 *                the meantime, the lock is put back and nothing is deleted;
 *   3. inspection never reports a missing file as stale, and a fresh but
 *                not-yet-written body is treated as live until it ages.
 *
 * Reentrancy is per process: a locked function may call another locked
 * function on the same root (deleteAgent → saveSettings, for example) without
 * deadlocking. The API is synchronous because every store mutation is.
 *
 * Limitation: advisory only. It protects writers that go through this module;
 * it does not stop a process from editing the files directly, and it is not a
 * distributed lock for network filesystems.
 *
 * @module fs-lock
 */

import fs from 'node:fs'
import path from 'node:path'

import { MemoryError } from './store.js'

const LOCK_NAME = '.agent-vault.lock'
const STALE_MS = 30000
const TIMEOUT_MS = 15000
const RETRY_MS = 10
/** Roots this process currently owns (reentrancy). */
const held = new Set()
/** root -> token of the lock file this process wrote. */
const owned = new Map()

function freshToken() {
  return `${process.pid}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
}

function sleepSync(ms) {
  try {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
  } catch {
    const end = Date.now() + ms
    while (Date.now() < end) {
      /* SharedArrayBuffer unavailable: a short spin is still bounded by the deadline */
    }
  }
}

function processAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return error.code === 'EPERM'
  }
}

/**
 * Snapshot the lock file through one open fd. A missing file is reported as
 * `{ missing: true }` — never as stale.
 */
function inspect(file) {
  let fd
  try {
    fd = fs.openSync(file, 'r')
  } catch {
    return { missing: true }
  }
  try {
    const stat = fs.fstatSync(fd)
    let info = null
    try {
      info = JSON.parse(fs.readFileSync(fd, 'utf8'))
    } catch {
      info = null
    }
    return { info, ino: stat.ino, mtimeMs: stat.mtimeMs, size: stat.size }
  } finally {
    try {
      fs.closeSync(fd)
    } catch {
      /* fd already closed */
    }
  }
}

function isStale(snapshot, staleMs) {
  const info = snapshot.info
  if (info !== null && Number.isInteger(info.pid) && info.pid > 0) {
    // A lock owned by this pid and not in `held` is a leftover from a crashed
    // earlier run; otherwise a live owner is not stale no matter its age.
    if (info.pid === process.pid) return true
    return !processAlive(info.pid)
  }
  // The body is empty or unreadable: the creator may have died between the
  // O_EXCL create and the write, or another process is still writing. Only an
  // old file is reclaimable; a fresh one is a live writer's lock.
  return Date.now() - snapshot.mtimeMs > staleMs
}

function sameLock(moved, snapshot) {
  const before = snapshot.info?.token
  const after = moved.info?.token
  if (typeof before === 'string' && typeof after === 'string') return before === after
  return moved.ino === snapshot.ino
}

/**
 * Reclaim a lock judged stale. The rename is the claim: exactly one process
 * can move a given path. The moved file is then checked again (the path may
 * have been replaced between inspect and rename); if the inode or token is not
 * the one we judged stale, it is linked back and nothing is deleted.
 *
 * Returns true when the caller should retry the acquire (the path is free or
 * was already reclaimed), false when it should keep waiting.
 */
function reclaim(file, snapshot, staleMs) {
  const aside = `${file}.stale-${freshToken()}`
  try {
    fs.renameSync(file, aside)
  } catch (error) {
    // ENOENT: someone else reclaimed or released it first — just retry.
    return error.code === 'ENOENT'
  }
  let moved
  try {
    const stat = fs.statSync(aside)
    let info = null
    try {
      info = JSON.parse(fs.readFileSync(aside, 'utf8'))
    } catch {
      info = null
    }
    moved = { info, ino: stat.ino, mtimeMs: stat.mtimeMs }
  } catch {
    moved = undefined
  }
  if (moved === undefined) return true
  if (!sameLock(moved, snapshot) || !isStale(moved, staleMs)) {
    // We moved a lock that is not the one we judged stale (or it is fresh):
    // put it back before touching anything else.
    try {
      fs.linkSync(aside, file)
    } catch {
      /* a new lock already took the path; the stale copy stays aside */
    }
    try {
      fs.rmSync(aside, { force: true })
    } catch {
      /* already gone */
    }
    return false
  }
  try {
    fs.rmSync(aside, { force: true })
  } catch {
    /* already gone */
  }
  return true
}

/** Unlink the lock only when its body is still the one this process wrote. */
function release(file, myToken) {
  if (typeof myToken !== 'string') return
  const snapshot = inspect(file)
  if (snapshot.missing || snapshot.info === null || snapshot.info.token !== myToken) return
  try {
    fs.rmSync(file, { force: true })
  } catch {
    /* the lock is advisory; a leftover file is reclaimed as stale */
  }
}

/**
 * Run `fn` while holding the lock for `root`. Returns `fn`'s result; throws
 * `MemoryError('lock-timeout')` when another live process holds it too long.
 */
export function withRootLock(root, fn, options = {}) {
  const key = path.resolve(String(root ?? '.'))
  if (held.has(key)) return fn()
  const file = path.join(key, LOCK_NAME)
  const timeoutMs = Number(options.timeoutMs ?? TIMEOUT_MS)
  const staleMs = Number(options.staleMs ?? STALE_MS)
  fs.mkdirSync(key, { recursive: true })
  const deadline = Date.now() + timeoutMs
  const myToken = freshToken()
  for (;;) {
    try {
      fs.writeFileSync(file, JSON.stringify({ pid: process.pid, token: myToken, at: new Date().toISOString() }), {
        flag: 'wx',
        mode: 0o600,
      })
      break
    } catch (error) {
      if (error.code !== 'EEXIST') throw error
    }
    if (Date.now() >= deadline) {
      throw new MemoryError('lock-timeout', `could not acquire the storage lock under ${key}`)
    }
    const snapshot = inspect(file)
    // The path is free: another process released between our EEXIST and the
    // read. Retry the create; NEVER delete what is no longer there.
    if (snapshot.missing) {
      sleepSync(RETRY_MS)
      continue
    }
    if (isStale(snapshot, staleMs) && reclaim(file, snapshot, staleMs)) continue
    sleepSync(RETRY_MS)
  }
  held.add(key)
  owned.set(key, myToken)
  try {
    return fn()
  } finally {
    held.delete(key)
    const token = owned.get(key)
    owned.delete(key)
    release(file, token)
  }
}

/** True while this process holds the lock for `root` (diagnostics). */
export function holdsRootLock(root) {
  return held.has(path.resolve(String(root ?? '.')))
}
