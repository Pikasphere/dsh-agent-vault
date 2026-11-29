/**
 * Two-level conversation archive.
 *
 * The durable session archive itself lives in the Workspace registry
 * (`workspaceController.archiveSession`) and is what hides a conversation from
 * the workspace list and blocks new turns. This module only records how the
 * Agents UI presents that state:
 *
 *   weak    visible under its agent (sidebar + panel), openable for reading
 *   strong  grey and openable in the panel, hidden from the sidebar section
 *
 * @module archive
 */

import path from 'node:path'

import { isPlainObject, readJson, writeAtomic } from './fs-atomic.js'
import { withRootLock } from './fs-lock.js'
import { assertSessionId } from './safe-path.js'
import { MemoryError } from './store.js'

export const ARCHIVE_LEVELS = ['weak', 'strong']

export function createArchives(options = {}) {
  const root = path.resolve(options.rootDir || '.')
  const file = path.join(root, 'archives.json')
  const now = typeof options.now === 'function' ? options.now : () => new Date()

  function all() {
    const raw = readJson(file, {}, {
      validate: value => isPlainObject(value) && (value.sessions === undefined || isPlainObject(value.sessions)),
    })
    return isPlainObject(raw.sessions) ? raw.sessions : {}
  }

  function save(sessions) {
    writeAtomic(file, `${JSON.stringify({ version: 1, sessions }, null, 2)}\n`)
  }

  function levelOf(sessionId) {
    const entry = all()[String(sessionId ?? '')]
    return entry !== undefined && ARCHIVE_LEVELS.includes(entry.level) ? entry.level : ''
  }

  function entryOf(sessionId) {
    const entry = all()[String(sessionId ?? '')]
    return entry !== undefined && ARCHIVE_LEVELS.includes(entry.level) ? entry : undefined
  }

  /**
   * Set `weak`, `strong`, or '' to forget the level. `meta` can keep cwd/title
   * and the agent the session belonged to; an existing value survives a
   * re-level unless `meta` supplies a new one (the reset flow relies on this:
   * the session is unbound, so `agentId` is the only owner record left).
   */
  function setLevel(sessionId, level, meta = {}) {
    const key = assertSessionId(sessionId)
    if (level !== '' && level !== null && level !== undefined && !ARCHIVE_LEVELS.includes(level)) {
      throw new MemoryError('bad-level', `unknown archive level: ${String(level)}`)
    }
    return withRootLock(root, () => {
      const sessions = all()
      if (level === '' || level === null || level === undefined) {
        delete sessions[key]
      } else {
        const previous = sessions[key] ?? {}
        sessions[key] = {
          level,
          at: now().toISOString(),
          ...(typeof previous.cwd === 'string' && previous.cwd !== '' ? { cwd: previous.cwd } : {}),
          ...(typeof meta.cwd === 'string' && meta.cwd !== '' ? { cwd: meta.cwd } : {}),
          ...(typeof previous.title === 'string' && previous.title !== '' ? { title: previous.title } : {}),
          ...(typeof meta.title === 'string' && meta.title !== '' ? { title: meta.title } : {}),
          ...(typeof previous.agentId === 'string' && previous.agentId !== '' ? { agentId: previous.agentId } : {}),
          ...(typeof meta.agentId === 'string' && meta.agentId !== '' ? { agentId: meta.agentId } : {}),
        }
      }
      save(sessions)
      return levelOf(key)
    })
  }

  return { root, file, all, levelOf, entryOf, setLevel }
}
