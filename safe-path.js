/**
 * Path and id safety for values that reach the filesystem from tool or HTTP
 * input. Nothing in this module touches the data model: it decides which ids
 * are addressable and which paths are inside a root.
 *
 * The two entry points are deliberately stable because the HTTP surface, the
 * transcript index, the recall index and the archive all share them:
 *
 *   assertSessionId(id)        returns the id, or throws MemoryError bad-session
 *   safeChild(root, ...segs)   returns an absolute path inside `root`
 *   expandHome(file)           `~` / `~/x` → the user's home directory
 *
 * `safeChild` rejects `..` escapes twice: once lexically (`path.resolve` +
 * `path.relative`) and once through symlinks (the deepest existing ancestor is
 * resolved with `realpath` and must still be inside the root).
 *
 * @module safe-path
 */

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { MemoryError } from './store.js'

const SESSION_ID = /^[A-Za-z0-9._:-]{1,128}$/

/** True when `id` is safe to use as one path segment under a trusted root. */
export function isSafeSessionId(id) {
  const key = String(id ?? '')
  return SESSION_ID.test(key) && key !== '.' && key !== '..'
}

/**
 * Validate an externally supplied conversation id. This is the only shape the
 * storage layer accepts; hosts may use a different internal id, but it has to
 * be mapped to this one before it reaches a path join.
 */
export function assertSessionId(id) {
  const key = String(id ?? '')
  if (key === '') throw new MemoryError('bad-session', 'session id required')
  if (!isSafeSessionId(key)) {
    throw new MemoryError('bad-session', `invalid session id: ${JSON.stringify(key)}`)
  }
  return key
}

/**
 * Join `segments` below `root` and prove the result stays inside it. The path
 * need not exist yet (writes create it); when it does exist, symlinks are
 * followed so a link planted inside the root cannot read outside of it.
 */
export function safeChild(root, ...segments) {
  const base = path.resolve(String(root ?? ''))
  const target = path.resolve(base, ...segments.map(segment => String(segment ?? '')))
  const relative = path.relative(base, target)
  if (relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
    throw new MemoryError('bad-path', `path escapes its root: ${JSON.stringify(relative || target)}`)
  }
  try {
    const realBase = fs.realpathSync(base)
    let existing = target
    const tail = []
    while (!fs.existsSync(existing)) {
      const parent = path.dirname(existing)
      if (parent === existing) break
      tail.unshift(path.basename(existing))
      existing = parent
    }
    if (fs.existsSync(existing)) {
      const realExisting = fs.realpathSync(existing)
      const realTarget = tail.length === 0 ? realExisting : path.join(realExisting, ...tail)
      const realRelative = path.relative(realBase, realTarget)
      if (realRelative === '..' || realRelative.startsWith(`..${path.sep}`) || path.isAbsolute(realRelative)) {
        throw new MemoryError('bad-path', `path escapes its root through a link: ${JSON.stringify(target)}`)
      }
    }
  } catch (error) {
    if (error instanceof MemoryError) throw error
    /* The root does not exist yet or changed during the check: the lexical
       containment above is still valid, and the write will create the root. */
  }
  return target
}

/** Expand a leading `~` or `~/` in a configured path. */
export function expandHome(file) {
  const text = String(file ?? '')
  if (text === '~') return os.homedir()
  if (text.startsWith('~/') || text.startsWith('~\\')) return path.join(os.homedir(), text.slice(2))
  return text
}
