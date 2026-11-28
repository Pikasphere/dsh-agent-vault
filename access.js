/**
 * Access counters behind the heat term in lexical ranking (docs §7.4).
 *
 * Two numbers are kept per entry: how often it was *opened* (the panel drew its
 * full record — an unambiguous read) and how often it merely *appeared* in a
 * result list. Exposure is worth a quarter of a read because it is not a signal
 * that the entry helped: the model saw a preview and moved on. Counting both is
 * what lets a genuinely useful old note age slower than a noisy recent one,
 * without letting the ranking feed on its own output too hard.
 *
 * Writes are debounced: a search triggers at most a few counter bumps, and an
 * atomic rewrite of a small JSON file per query would be a silly price to pay.
 *
 * The counters are also shared: two panel windows (or two hosts) on the same
 * root each keep their own cache, so `flush` merges the deltas this instance
 * accumulated into the freshest file on disk under the root lock. A failed
 * write keeps the deltas pending instead of dropping them.
 */
import path from 'node:path'

import { isPlainObject, readJson, writeAtomic } from './fs-atomic.js'
import { withRootLock } from './fs-lock.js'

const FILE = 'access.json'
const VERSION = 1
const FLUSH_MS = 2000
const MAX_KEYS = 5000
const KEEP_DAYS = 365

function normalize(value) {
  const opens = Number(value?.opens)
  const exposed = Number(value?.exposed)
  if (!Number.isFinite(opens) && !Number.isFinite(exposed)) return null
  const entry = {
    opens: Number.isFinite(opens) ? Math.max(0, Math.round(opens)) : 0,
    exposed: Number.isFinite(exposed) ? Math.max(0, Math.round(exposed)) : 0,
  }
  if (typeof value?.lastRead === 'string') entry.lastRead = value.lastRead
  if (typeof value?.lastExposed === 'string') entry.lastExposed = value.lastExposed
  return entry
}

function readFile(file, fallback) {
  return readJson(file, fallback, {
    validate: value => isPlainObject(value) && (value.entries === undefined || isPlainObject(value.entries)),
  })
}

export function createAccess(options = {}) {
  const root = path.resolve(options.rootDir || '.')
  const file = options.file ?? path.join(root, 'index', FILE)
  const now = options.now ?? (() => Date.now())
  const flushMs = Number(options.flushMs ?? FLUSH_MS)

  let loaded = null
  let timer = null
  let dirty = false
  /** Increments not yet written: `key -> {opens, exposed, at stamps}`. */
  const pending = new Map()

  function blank() {
    return { version: VERSION, entries: {} }
  }

  function load() {
    if (loaded !== null) return loaded
    loaded = blank()
    const raw = readFile(file, null)
    if (raw !== null && isPlainObject(raw.entries)) {
      for (const [key, value] of Object.entries(raw.entries)) {
        const entry = normalize(value)
        if (entry !== null) loaded.entries[key] = entry
      }
    }
    return loaded
  }

  function stats(key) {
    return load().entries[String(key ?? '')] ?? null
  }

  function bump(key, kind) {
    const id = String(key ?? '')
    if (id === '') return null
    const db = load()
    const entry = db.entries[id] ?? { opens: 0, exposed: 0 }
    const delta = pending.get(id) ?? { opens: 0, exposed: 0 }
    const stamp = new Date(now()).toISOString()
    if (kind === 'read') {
      entry.opens += 1
      entry.lastRead = stamp
      delta.opens += 1
      delta.lastRead = stamp
    } else {
      entry.exposed += 1
      entry.lastExposed = stamp
      delta.exposed += 1
      delta.lastExposed = stamp
    }
    db.entries[id] = entry
    pending.set(id, delta)
    dirty = true
    schedule()
    return entry
  }

  function record(key, kind = 'exposed') {
    return bump(key, kind === 'read' ? 'read' : 'exposed')
  }

  function schedule() {
    if (timer !== null) return
    timer = setTimeout(() => {
      timer = null
      flush()
    }, flushMs)
    // The process may exit (a test, a CLI eval) before the debounce fires; the
    // counters are allowed to be lost, the handle must not keep Node alive.
    if (typeof timer.unref === 'function') timer.unref()
  }

  function prune(db) {
    const cutoff = now() - KEEP_DAYS * 86400000
    const parse = input => {
      const time = Date.parse(String(input ?? ''))
      return Number.isFinite(time) ? time : 0
    }
    const rows = Object.entries(db.entries)
      .map(([key, value]) => ({ key, value, last: Math.max(parse(value.lastRead), parse(value.lastExposed)) }))
      .filter(row => row.last === 0 || row.last >= cutoff)
      .sort((left, right) => right.last - left.last)
      .slice(0, MAX_KEYS)
    db.entries = Object.fromEntries(rows.map(row => [row.key, row.value]))
  }

  function mergeDelta(target, delta) {
    const base = target ?? { opens: 0, exposed: 0 }
    const next = {
      opens: base.opens + (delta.opens ?? 0),
      exposed: base.exposed + (delta.exposed ?? 0),
    }
    const lastRead = [base.lastRead, delta.lastRead].filter(Boolean).sort().pop()
    const lastExposed = [base.lastExposed, delta.lastExposed].filter(Boolean).sort().pop()
    if (lastRead !== undefined) next.lastRead = lastRead
    if (lastExposed !== undefined) next.lastExposed = lastExposed
    return next
  }

  function flush() {
    if (!dirty) return file
    return withRootLock(root, () => {
      const local = load()
      prune(local)
      const disk = readFile(file, blank())
      const merged = blank()
      for (const [key, value] of Object.entries(disk.entries ?? {})) {
        const entry = normalize(value)
        if (entry !== null) merged.entries[key] = entry
      }
      for (const [key, delta] of pending) {
        merged.entries[key] = mergeDelta(merged.entries[key], delta)
      }
      // Entries this instance loaded but never touched stay on disk; the prune
      // above already bounded them.
      for (const [key, value] of Object.entries(local.entries)) {
        if (!(key in merged.entries)) merged.entries[key] = value
      }
      prune(merged)
      try {
        writeAtomic(file, `${JSON.stringify(merged, null, 2)}\n`)
        loaded = merged
        pending.clear()
        dirty = false
      } catch {
        // Keep `pending` and `dirty`: a later flush retries with the same deltas.
      }
      return file
    })
  }

  return { file, record, stats, flush, get size() { return Object.keys(load().entries).length } }
}
