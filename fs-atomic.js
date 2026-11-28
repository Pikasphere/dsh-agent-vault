/**
 * Shared filesystem primitives for the storage layer.
 *
 * Before this module existed every store (memory, journal, rooms, archive,
 * access) carried its own copy of `writeAtomic`, all of them "tmp + rename"
 * only. They were identical until one of them was fixed. This is the one copy:
 *
 *   - tmp name carries the pid and a random suffix, so two processes can never
 *     collide on the same temp file;
 *   - the temp file is fsynced before the rename, and the parent directory is
 *     fsynced after it, so a power cut cannot leave a renamed-but-empty file;
 *   - a failed write or rename removes the temp file instead of leaving it
 *     behind;
 *   - `readJson` quarantines a file whose JSON is unreadable or whose shape the
 *     caller rejects (`<file>.corrupt-<timestamp>`), so the next write cannot
 *     silently overwrite the only copy of the damaged data.
 *
 * @module fs-atomic
 */

import fs from 'node:fs'
import path from 'node:path'

/** True for objects created by `{}` / `JSON.parse('{}')` — not arrays, not null. */
export function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/**
 * Write `text` to `file` atomically. The caller passes a complete document;
 * partial updates are the caller's problem (see `fs-lock.js`).
 */
export function writeAtomic(file, text) {
  const directory = path.dirname(file)
  fs.mkdirSync(directory, { recursive: true })
  const temp = `${file}.${process.pid}.${Math.random().toString(36).slice(2, 8)}.tmp`
  try {
    const fd = fs.openSync(temp, 'w')
    try {
      fs.writeSync(fd, String(text ?? ''), null, 'utf8')
      fs.fsyncSync(fd)
    } finally {
      fs.closeSync(fd)
    }
    fs.renameSync(temp, file)
    syncDirectory(directory)
    return file
  } catch (error) {
    try {
      fs.rmSync(temp, { force: true })
    } catch {
      /* the temp file may already be gone */
    }
    throw error
  }
}

/**
 * Read and parse a JSON file. A missing file returns the fallback silently; a
 * file that does not parse, or whose parsed shape fails `validate`, is moved
 * aside as `<file>.corrupt-<timestamp>` and the fallback is returned.
 */
export function readJson(file, fallback, options = {}) {
  let text
  try {
    text = fs.readFileSync(file, 'utf8')
  } catch {
    return fallback
  }
  let value
  try {
    value = JSON.parse(text)
  } catch {
    quarantine(file)
    return fallback
  }
  if (typeof options.validate === 'function' && !options.validate(value)) {
    quarantine(file)
    return fallback
  }
  return value
}

/** Move a damaged file aside so the next write cannot destroy it silently. */
export function quarantine(file) {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-')
  try {
    fs.renameSync(file, `${file}.corrupt-${stamp}`)
    return `${file}.corrupt-${stamp}`
  } catch {
    return ''
  }
}

/**
 * True when `value` serializes within `maxBytes` and nests no deeper than
 * `maxDepth`. Used to bound free-form blobs (journal meta, room extra) that
 * would otherwise bypass the text quota.
 */
export function jsonWithin(value, maxBytes = 4096, maxDepth = 8) {
  try {
    if (Buffer.byteLength(JSON.stringify(value) ?? '', 'utf8') > maxBytes) return false
  } catch {
    return false
  }
  const walk = (item, depth) => {
    if (depth > maxDepth) return false
    if (item === null || typeof item !== 'object') return true
    return Object.values(item).every(child => walk(child, depth + 1))
  }
  return walk(value, 0)
}

function syncDirectory(directory) {
  try {
    const fd = fs.openSync(directory, 'r')
    try {
      fs.fsyncSync(fd)
    } finally {
      fs.closeSync(fd)
    }
  } catch {
    /* Not every platform allows fsync on a directory; the file itself is synced. */
  }
}
