/**
 * Agent memory and knowledge storage.
 *
 * Plain Node file storage, no Cordis dependency, so the same functions serve
 * the browser UI (through the host's HTTP surface) and the model tools.
 *
 * Layout:
 *   <memoryRoot>/agents.json                  registry
 *   <memoryRoot>/settings.json                knowledge dir + active vault
 *   <memoryRoot>/memory/<agentId>.md          the inheritable memory (one per agent)
 *   <memoryRoot>/memory/<agentId>.log.md      append-only audit of memory saves
 *   <knowledgeDir>/<entryId>.md               the shared knowledge base
 *
 * Memory is per agent and short enough to inherit. Knowledge is one shared
 * library: every agent reads and writes the same entries, and each entry records
 * which agent contributed it.
 *
 * @module store
 */

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { isPlainObject, readJson, writeAtomic } from './fs-atomic.js'
import { withRootLock } from './fs-lock.js'
import { assertSessionId, expandHome } from './safe-path.js'

/** Default memory ceiling. Long enough for a real handoff, short enough to inherit. */
export const MEMORY_LIMIT = 4000
/** One knowledge entry can be much longer; this only stops runaway writes. */
export const ENTRY_LIMIT = 48000

const AGENT_ID = /^[a-z0-9][a-z0-9-]{0,63}$/
const PROJECT_ID = /^p-[a-z0-9]{4,12}$/
const ENTRY_ID = /^[a-z0-9][a-z0-9-]{0,79}$/

export function defaultRoot() {
  return path.join(os.homedir(), '.dsh', 'agent-memory')
}

function latin(text) {
  return String(text ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
}

function randomId() {
  return Math.random().toString(36).slice(2, 6)
}

function soon() {
  return new Date().toISOString()
}

function collapse(text) {
  return String(text ?? '').replace(/\s+/g, ' ').trim()
}

function clamp(value, low, high, fallback) {
  const number = Number(value)
  if (!Number.isFinite(number)) return fallback
  return Math.min(Math.max(Math.round(number), low), high)
}

/** Weights and the cosine floor live in [0, 1]; anything else falls back. */
function clampWeight(value, fallback) {
  const number = Number(value)
  if (!Number.isFinite(number)) return fallback
  return Math.min(Math.max(number, 0), 1)
}

/**
 * RRF's k is a rank-offset, not a weight: it decides how quickly the reward
 * decays with rank. Integer in [1, 200]; anything else falls back.
 */
function clampRrfK(value, fallback) {
  const number = Number(value)
  if (!Number.isFinite(number)) return fallback
  return Math.min(Math.max(Math.round(number), 1), 200)
}

function snippet(body, length = 180) {
  const text = collapse(String(body ?? '').replace(/^---[\s\S]*?---/, ''))
  return text.length > length ? `${text.slice(0, length - 1)}…` : text
}

function parseEntry(id, raw) {
  const text = String(raw ?? '')
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(text)
  const meta = {}
  let body = text
  if (match) {
    body = text.slice(match[0].length)
    for (const line of match[1].split(/\r?\n/)) {
      const at = line.indexOf(':')
      if (at <= 0) continue
      meta[line.slice(0, at).trim()] = line.slice(at + 1).trim()
    }
  }
  return {
    id,
    title: meta.title || id,
    tags: (meta.tags ?? '').split(',').map(item => item.trim()).filter(Boolean),
    agent: meta.agent ?? '',
    project: meta.project ?? '',
    created: meta.created ?? '',
    updated: meta.updated ?? '',
    source: meta.source ?? '',
    body,
  }
}

function renderEntry(entry) {
  const tags = entry.tags.join(', ')
  return [
    '---',
    `title: ${entry.title.replace(/\r?\n/g, ' ')}`,
    `tags: ${tags}`,
    `agent: ${entry.agent ?? ''}`,
    `project: ${entry.project ?? ''}`,
    `created: ${entry.created}`,
    `updated: ${entry.updated}`,
    `source: ${entry.source.replace(/\r?\n/g, ' ')}`,
    '---',
    '',
    entry.body.replace(/\r\n/g, '\n').replace(/\s+$/, ''),
    '',
  ].join('\n')
}

function score(entry, tokens) {
  if (tokens.length === 0) return 1
  const title = entry.title.toLowerCase()
  const tags = entry.tags.join(' ').toLowerCase()
  const body = entry.body.toLowerCase()
  let total = 0
  for (const token of tokens) {
    let hit = 0
    if (title.includes(token)) hit += 6
    if (tags.includes(token)) hit += 4
    let from = 0
    while (hit < 40) {
      const at = body.indexOf(token, from)
      if (at < 0) break
      hit += 1
      from = at + token.length
    }
    if (hit === 0) return 0
    total += hit
  }
  return total
}

/**
 * One store bound to one memory root.
 * Every mutating method returns the new state the callers render.
 */
export function createStore(options = {}) {
  const root = path.resolve(expandHome(options.rootDir || defaultRoot()))
  const fallbackKnowledge = path.resolve(expandHome(options.knowledgeDir || path.join(root, 'knowledge')))
  const memoryLimit = clamp(options.memoryLimit, 500, 20000, MEMORY_LIMIT)
  const entryLimit = clamp(options.entryLimit, 2000, 200000, ENTRY_LIMIT)
  const resolveTitle = typeof options.resolveTitle === 'function' ? options.resolveTitle : () => ''
  const titleCache = new Map()

  /** A conversation title is presentation only: never let it fail a read. */
  function titleOf(sessionId) {
    const now = Date.now()
    const cached = titleCache.get(sessionId)
    if (cached !== undefined && now - cached.at < 10000) return cached.title
    let title = ''
    try {
      title = String(resolveTitle(sessionId) ?? '').trim()
    } catch {
      title = ''
    }
    titleCache.set(sessionId, { title, at: now })
    return title
  }

  const files = {
    agents: path.join(root, 'agents.json'),
    settings: path.join(root, 'settings.json'),
    bindings: path.join(root, 'bindings.json'),
  }

  const migrated = new Set()

  /** Early-compaction settings; disabled until the user opts in. */
  function sleepSettings(raw) {
    const value = raw !== null && typeof raw === 'object' ? raw : {}
    const trigger = Number(value.triggerTokens)
    const cooldown = Number(value.cooldownMs)
    const chunk = Number(value.chunkTokens)
    const keep = Number(value.keepRecent)
    const under = Number(value.keepUnder)
    const minFold = Number(value.minFoldTokens)
    return {
      enabled: value.enabled === true,
      triggerTokens: Number.isFinite(trigger) && trigger > 0 ? Math.trunc(trigger) : 400000,
      chunkTokens: Number.isFinite(chunk) && chunk >= 2000 ? Math.trunc(chunk) : 20000,
      keepRecent: Number.isFinite(keep) && keep >= 2 ? Math.trunc(keep) : 8,
      foldEveryTurn: value.foldEveryTurn === true,
      keepUnder: Number.isFinite(under) && under > 0 ? Math.trunc(under) : 0,
      minFoldTokens: Number.isFinite(minFold) && minFold > 0 ? Math.trunc(minFold) : 5000,
      mode: value.mode === 'shelve' ? 'shelve' : 'host',
      stubStyle: ['full', 'compact', 'digest', 'silent'].includes(value.stubStyle) ? value.stubStyle : 'digest',
      maxSlices: Number.isFinite(Number(value.maxSlices)) && Number(value.maxSlices) >= 1 ? Math.min(Math.trunc(Number(value.maxSlices)), 8) : 3,
      bigChunkTokens: Number.isFinite(Number(value.bigChunkTokens)) && Number(value.bigChunkTokens) >= 5000 ? Math.trunc(Number(value.bigChunkTokens)) : 200000,
      fallbackShelve: value.fallbackShelve !== false,
      cooldownMs: Number.isFinite(cooldown) && cooldown >= 0 ? Math.trunc(cooldown) : 600000,
    }
  }

  /** Which layers the vector index covers; conversations are opt-in. */
  function vectorSourcesOf(value) {
    // Session originals are no longer embedded (RAG isolation, 2026-12-02);
    // an old settings.json that still names 'session' normalizes here.
    const allowed = ['journal', 'log']
    const list = Array.isArray(value) ? [...new Set(value.filter(src => allowed.includes(src)))] : []
    return list.length === 0 ? ['journal', 'log'] : list
  }

  function settings() {
    const raw = readJson(files.settings, {}, { validate: isPlainObject })
    const recallRaw = raw.recall && typeof raw.recall === 'object' ? raw.recall : {}
    const recall = {
      mode: recallRaw.mode === 'lexical' ? 'lexical' : 'hybrid',
      lexicalWeight: clampWeight(recallRaw.lexicalWeight, 0.6),
      semanticWeight: clampWeight(recallRaw.semanticWeight, 0.4),
      minCosine: clampWeight(recallRaw.minCosine, 0.45),
      sessionMinCosine: clampWeight(recallRaw.sessionMinCosine, 0.55),
      vectorSources: vectorSourcesOf(recallRaw.vectorSources),
      rrfK: clampRrfK(recallRaw.rrfK, 20),
      // Upper bound 0.5 on purpose: past the midpoint the title outvotes the
      // body, and the measured evidence (one interval just above zero on 45
      // queries) does not support going that far.
      titleWeight: clampWeight(recallRaw.titleWeight, 0) > 0.5 ? 0.5 : clampWeight(recallRaw.titleWeight, 0),
      // heat is bounded at 0.5 for the same reason: the term exists to break
      // ties, and above +50 % it starts deciding matches on its own.
      heat: clampWeight(recallRaw.heat, 0.25) > 0.5 ? 0.5 : clampWeight(recallRaw.heat, 0.25),
      dedupe: clampWeight(recallRaw.dedupe, 0),
      mmr: clampWeight(recallRaw.mmr, 0),
      // Conversation originals in the *mixed* search: opt-in, default off.
      sessions: recallRaw.sessions === true,
    }
    return {
      version: 1,
      knowledgeDir: typeof raw.knowledgeDir === 'string' ? raw.knowledgeDir : '',
      activeVault: typeof raw.activeVault === 'string' ? raw.activeVault : '',
      hideBoundSessions: raw.hideBoundSessions !== false,
      transcripts: raw.transcripts !== false,
      sessionsRoot: typeof raw.sessionsRoot === 'string' ? raw.sessionsRoot : '',
      transcriptExclude: Array.isArray(raw.transcriptExclude)
        ? raw.transcriptExclude.filter(item => typeof item === 'string' && item !== '')
        : [],
      sleep: sleepSettings(raw.sleep),
      recall,
    }
  }

  function resolveKnowledgeRoot(current = settings()) {
    const configured = current.knowledgeDir.trim()
    return configured === '' ? fallbackKnowledge : path.resolve(expandHome(configured))
  }

  function registry() {
    const raw = readJson(files.agents, {}, {
      validate: value => isPlainObject(value) && (value.agents === undefined || Array.isArray(value.agents)),
    })
    const list = Array.isArray(raw.agents) ? raw.agents : []
    return list.filter(item => item && AGENT_ID.test(String(item.id ?? '')))
  }

  function saveRegistry(list) {
    writeAtomic(files.agents, `${JSON.stringify({ version: 1, agents: list }, null, 2)}\n`)
  }

  // ── session ↔ agent binding ────────────────────────────────────────────────
  // Several conversations can run at the same time under different agents, so
  // the binding is per session. `settings.activeVault` remains the default for a
  // session that has no binding of its own.

  function readBindings() {
    const raw = readJson(files.bindings, {}, {
      validate: value => isPlainObject(value) && (value.sessions === undefined || isPlainObject(value.sessions)),
    })
    const sessions = isPlainObject(raw.sessions) ? raw.sessions : {}
    return { version: 1, sessions }
  }

  function saveBindings(next) {
    writeAtomic(files.bindings, `${JSON.stringify({ version: 1, sessions: next.sessions }, null, 2)}\n`)
  }

  function bindingOf(sessionId) {
    const key = String(sessionId ?? '')
    if (key === '') return ''
    const bound = readBindings().sessions[key]
    if (typeof bound !== 'string' || bound === '') return ''
    return registry().some(item => item.id === bound) ? bound : ''
  }

  function setBinding(input = {}) {
    const sessionId = assertSessionId(input.sessionId)
    return withRootLock(root, () => {
      const next = readBindings()
      const agentId = String(input.agentId ?? '')
      if (agentId === '') delete next.sessions[sessionId]
      else next.sessions[sessionId] = requireAgent(agentId).id
      saveBindings(next)
      return { sessionId, agentId: bindingOf(sessionId) }
    })
  }

  /**
   * Every binding, newest last. Callers that answer a question about ownership
   * (transcripts' owner map, session lookups) need the whole set — a truncated
   * list silently orphans the oldest conversations, which then vanish from
   * recall and from `agent.sessions` even though their binding still resolves.
   * The panel asks for `limit` instead.
   */
  function listBindings(options = {}) {
    const limit = Number(options.limit)
    const agents = new Map(registry().map(item => [item.id, item.name]))
    const sessions = readBindings().sessions
    const rows = Object.keys(sessions)
      .map(sessionId => ({
        sessionId,
        agentId: sessions[sessionId],
        name: agents.get(sessions[sessionId]) ?? '',
        title: titleOf(sessionId),
      }))
      .filter(item => item.name !== '')
    return Number.isFinite(limit) && limit > 0 ? rows.slice(-limit) : rows
  }

  function requireAgent(id) {
    const key = String(id ?? '')
    if (!AGENT_ID.test(key)) throw new MemoryError('bad-vault', `invalid agent id: ${key || '(empty)'}`)
    const found = registry().find(item => item.id === key)
    if (!found) throw new MemoryError('no-vault', `unknown agent: ${key}`)
    return found
  }

  function memoryFile(id) {
    return path.join(root, 'memory', `${id}.md`)
  }

  function logFile(id) {
    return path.join(root, 'memory', `${id}.log.md`)
  }

  function readMemory(id) {
    try {
      return fs.readFileSync(memoryFile(id), 'utf8')
    } catch {
      return ''
    }
  }

  /** Cheap lookup for the handoff watcher, which runs on every step. */
  function memoryUpdatedAt(id) {
    const found = registry().find(item => item.id === String(id ?? ''))
    return found?.memoryUpdatedAt ?? ''
  }

  /**
   * Fold the pre-shared layout (`<knowledgeDir>/<agentId>/<entry>.md`) into the
   * single shared directory, once per knowledge directory, keeping the old
   * folder name as the entry's contributing agent. Runs only for subdirectories
   * that are registered agents, so an unrelated folder is never touched.
   */
  function ensureShared(dir) {
    if (migrated.has(dir)) return
    let directoryEntries
    try {
      directoryEntries = fs.readdirSync(dir, { withFileTypes: true })
    } catch {
      // Not created yet: leave it unmarked so the first real read retries.
      return
    }
    // A legacy folder is named after a registered agent, so an empty registry
    // cannot migrate anything yet. Marking it migrated here used to mean the
    // migration never ran again once the registry was restored.
    const ids = new Set(registry().map(item => item.id))
    if (ids.size === 0) return
    migrated.add(dir)
    for (const entry of directoryEntries) {
      if (!entry.isDirectory() || !ids.has(entry.name)) continue
      const from = path.join(dir, entry.name)
      let names
      try {
        names = fs.readdirSync(from).filter(name => name.endsWith('.md'))
      } catch {
        continue
      }
      for (const name of names) {
        const entryId = name.slice(0, -3)
        if (!ENTRY_ID.test(entryId)) continue
        try {
          const parsed = parseEntry(entryId, fs.readFileSync(path.join(from, name), 'utf8'))
          parsed.agent = parsed.agent || entry.name
          let target = path.join(dir, `${entryId}.md`)
          if (fs.existsSync(target)) {
            let suffix = 2
            while (fs.existsSync(path.join(dir, `${entryId}-${suffix}.md`))) suffix += 1
            target = path.join(dir, `${entryId}-${suffix}.md`)
          }
          writeAtomic(target, renderEntry(parsed))
          fs.rmSync(path.join(from, name), { force: true })
        } catch {
          /* leave an unreadable file alone */
        }
      }
      try {
        fs.rmdirSync(from)
      } catch {
        /* not empty: keep it */
      }
    }
  }

  function knowledgeRoot() {
    const dir = resolveKnowledgeRoot()
    ensureShared(dir)
    return dir
  }

  /**
   * Parse every entry file in `dir`. `entries()` resolves the root itself;
   * `state()` already holds the settings snapshot and passes the directory in,
   * so the whole knowledge base is parsed once per state() instead of once per
   * vault (62 vaults × 326 files was the 315 ms in docs/PERF.md).
   */
  function readEntries(dir) {
    let names = []
    try {
      names = fs.readdirSync(dir)
    } catch {
      return []
    }
    const list = []
    for (const name of names) {
      if (!name.endsWith('.md')) continue
      const entryId = name.slice(0, -3)
      if (!ENTRY_ID.test(entryId)) continue
      try {
        list.push(parseEntry(entryId, fs.readFileSync(path.join(dir, name), 'utf8')))
      } catch {
        /* unreadable entry is skipped rather than failing the list */
      }
    }
    list.sort((a, b) => String(b.updated).localeCompare(String(a.updated)))
    return list
  }

  function entries() {
    return readEntries(knowledgeRoot())
  }

  /** agentId -> number of entries contributed by that agent. */
  function countByAgent(list) {
    const counts = new Map()
    for (const entry of list) {
      if (entry.agent === '') continue
      counts.set(entry.agent, (counts.get(entry.agent) ?? 0) + 1)
    }
    return counts
  }

  function knowledgeCount(id) {
    try {
      return entries().filter(entry => entry.agent === id).length
    } catch {
      return 0
    }
  }

  function view(agent, knowledgeCountValue) {
    const memory = readMemory(agent.id)
    return {
      id: agent.id,
      name: agent.name,
      description: agent.description ?? '',
      createdAt: agent.createdAt ?? '',
      updatedAt: agent.updatedAt ?? '',
      memory: memory,
      memoryChars: memory.trim().length,
      memoryUpdatedAt: agent.memoryUpdatedAt ?? '',
      knowledgeCount: knowledgeCountValue === undefined ? knowledgeCount(agent.id) : knowledgeCountValue,
    }
  }

  function state() {
    const current = settings()
    const dir = resolveKnowledgeRoot(current)
    ensureShared(dir)
    const all = readEntries(dir)
    const counts = countByAgent(all)
    const vaults = registry().map(agent => view(agent, counts.get(agent.id) ?? 0))
    const active = vaults.find(item => item.id === current.activeVault)
    const rows = listBindings()
    return {
      root: root,
      knowledgeDir: dir,
      knowledgeDirConfigured: current.knowledgeDir,
      memoryLimit: memoryLimit,
      entryLimit: entryLimit,
      knowledgeShared: true,
      knowledgeCount: all.length,
      activeVault: active === undefined ? '' : active.id,
      hideBoundSessions: current.hideBoundSessions,
      transcripts: current.transcripts,
      sessionsRoot: current.sessionsRoot,
      transcriptExclude: current.transcriptExclude,
      sleep: current.sleep,
      recall: current.recall,
      bindings: rows.slice(-50),
      bindingCount: rows.length,
      vaults: vaults,
    }
  }

  function createAgent(input = {}) {
    return withRootLock(root, () => {
      const name = collapse(input.name) || 'New agent'
      const list = registry()
      const base = latin(name) || 'agent'
      let id = `${base}-${randomId()}`
      while (list.some(item => item.id === id)) id = `${base}-${randomId()}`
      const now = soon()
      const agent = {
        id,
        name: name.slice(0, 80),
        description: collapse(input.description).slice(0, 400),
        createdAt: now,
        updatedAt: now,
        memoryUpdatedAt: '',
      }
      list.push(agent)
      saveRegistry(list)
      return view(agent)
    })
  }

  function updateAgent(input = {}) {
    return withRootLock(root, () => {
      const agent = requireAgent(input.id)
      const list = registry()
      const at = list.findIndex(item => item.id === agent.id)
      const now = soon()
      if (typeof input.name === 'string' && collapse(input.name) !== '') {
        list[at] = { ...list[at], name: collapse(input.name).slice(0, 80) }
      }
      if (typeof input.description === 'string') {
        list[at] = { ...list[at], description: collapse(input.description).slice(0, 400) }
      }
      list[at] = { ...list[at], updatedAt: now }
      saveRegistry(list)
      return view(list[at])
    })
  }

  function deleteAgent(input = {}) {
    return withRootLock(root, () => {
      const agent = requireAgent(input.id)
      const list = registry().filter(item => item.id !== agent.id)
      saveRegistry(list)
      try {
        fs.rmSync(memoryFile(agent.id), { force: true })
        fs.rmSync(logFile(agent.id), { force: true })
      } catch {
        /* memory already gone */
      }
      let removedEntries = 0
      if (input.deleteKnowledge === true) {
        for (const entry of entries()) {
          if (entry.agent !== agent.id) continue
          try {
            fs.rmSync(path.join(knowledgeRoot(), `${entry.id}.md`), { force: true })
            removedEntries += 1
          } catch {
            /* already gone */
          }
        }
      }
      const current = settings()
      if (current.activeVault === agent.id) saveSettings({ activeVault: '' })
      const bindings = readBindings()
      let unbound = 0
      for (const sessionId of Object.keys(bindings.sessions)) {
        if (bindings.sessions[sessionId] !== agent.id) continue
        delete bindings.sessions[sessionId]
        unbound += 1
      }
      if (unbound > 0) saveBindings(bindings)
      return { removed: agent.id, knowledgeRemoved: removedEntries, unbound: unbound }
    })
  }

  function saveSettings(patch = {}) {
    return withRootLock(root, () => {
      const current = settings()
      const next = { ...current }
    if (typeof patch.knowledgeDir === 'string') next.knowledgeDir = patch.knowledgeDir.trim()
    if (typeof patch.activeVault === 'string') next.activeVault = patch.activeVault
    if (typeof patch.hideBoundSessions === 'boolean') next.hideBoundSessions = patch.hideBoundSessions
    if (typeof patch.transcripts === 'boolean') next.transcripts = patch.transcripts
    if (Array.isArray(patch.transcriptExclude)) {
      next.transcriptExclude = [...new Set(patch.transcriptExclude.filter(item => typeof item === 'string' && item !== ''))].slice(0, 500)
    }
    if (typeof patch.sessionsRoot === 'string') next.sessionsRoot = patch.sessionsRoot.trim()
    if (patch.sleep !== null && typeof patch.sleep === 'object') {
      const merged = { ...next.sleep }
      if (typeof patch.sleep.enabled === 'boolean') merged.enabled = patch.sleep.enabled
      const trigger = Number(patch.sleep.triggerTokens)
      if (Number.isFinite(trigger) && trigger > 0) merged.triggerTokens = Math.trunc(trigger)
      const chunk = Number(patch.sleep.chunkTokens)
      if (Number.isFinite(chunk) && chunk >= 2000) merged.chunkTokens = Math.trunc(chunk)
      const keep = Number(patch.sleep.keepRecent)
      if (Number.isFinite(keep) && keep >= 2) merged.keepRecent = Math.trunc(keep)
      if (typeof patch.sleep.foldEveryTurn === 'boolean') merged.foldEveryTurn = patch.sleep.foldEveryTurn
      const under = Number(patch.sleep.keepUnder)
      if (Number.isFinite(under) && under >= 20000) merged.keepUnder = Math.trunc(under)
      if (under === 0) merged.keepUnder = 0
      const minFold = Number(patch.sleep.minFoldTokens)
      if (Number.isFinite(minFold) && minFold > 0) merged.minFoldTokens = Math.trunc(minFold)
      if (patch.sleep.mode === 'host' || patch.sleep.mode === 'shelve') merged.mode = patch.sleep.mode
      if (['full', 'compact', 'digest', 'silent'].includes(patch.sleep.stubStyle)) merged.stubStyle = patch.sleep.stubStyle
      const slices = Number(patch.sleep.maxSlices)
      if (Number.isFinite(slices) && slices >= 1) merged.maxSlices = Math.min(Math.trunc(slices), 8)
      if (typeof patch.sleep.fallbackShelve === 'boolean') merged.fallbackShelve = patch.sleep.fallbackShelve
      const cooldown = Number(patch.sleep.cooldownMs)
      if (Number.isFinite(cooldown) && cooldown >= 0) merged.cooldownMs = Math.trunc(cooldown)
      next.sleep = merged
    }
    if (patch.recall && typeof patch.recall === 'object') {
      const merged = { ...next.recall }
      if (patch.recall.mode === 'hybrid' || patch.recall.mode === 'lexical') merged.mode = patch.recall.mode
      if (patch.recall.lexicalWeight !== undefined) merged.lexicalWeight = clampWeight(patch.recall.lexicalWeight, merged.lexicalWeight)
      if (patch.recall.semanticWeight !== undefined) merged.semanticWeight = clampWeight(patch.recall.semanticWeight, merged.semanticWeight)
      if (patch.recall.minCosine !== undefined) merged.minCosine = clampWeight(patch.recall.minCosine, merged.minCosine)
      if (patch.recall.sessionMinCosine !== undefined) {
        merged.sessionMinCosine = clampWeight(patch.recall.sessionMinCosine, merged.sessionMinCosine)
      }
      if (patch.recall.vectorSources !== undefined) merged.vectorSources = vectorSourcesOf(patch.recall.vectorSources)
      if (patch.recall.rrfK !== undefined) merged.rrfK = clampRrfK(patch.recall.rrfK, merged.rrfK)
      if (patch.recall.titleWeight !== undefined) {
        const weight = clampWeight(patch.recall.titleWeight, merged.titleWeight)
        merged.titleWeight = weight > 0.5 ? 0.5 : weight
      }
      if (patch.recall.heat !== undefined) {
        const value = clampWeight(patch.recall.heat, merged.heat)
        merged.heat = value > 0.5 ? 0.5 : value
      }
      if (patch.recall.dedupe !== undefined) merged.dedupe = clampWeight(patch.recall.dedupe, merged.dedupe)
      if (patch.recall.mmr !== undefined) merged.mmr = clampWeight(patch.recall.mmr, merged.mmr)
      if (typeof patch.recall.sessions === 'boolean') merged.sessions = patch.recall.sessions
      next.recall = merged
    }
    if (next.activeVault !== '' && !registry().some(item => item.id === next.activeVault)) {
      next.activeVault = ''
    }
      writeAtomic(files.settings, `${JSON.stringify(next, null, 2)}\n`)
      return next
    })
  }

  function writeMemory(input = {}) {
    return withRootLock(root, () => {
      const agent = requireAgent(input.id)
      const text = String(input.content ?? '').replace(/\r\n/g, '\n').trim()
      if (text.length > memoryLimit) {
        throw new MemoryError(
          'memory-too-long',
          `memory is ${text.length} characters; the limit is ${memoryLimit}. Compress it, keeping only what the next run must know.`,
        )
      }
      writeAtomic(memoryFile(agent.id), text === '' ? '' : `${text}\n`)
      const list = registry()
      const at = list.findIndex(item => item.id === agent.id)
      const now = soon()
      list[at] = { ...list[at], memoryUpdatedAt: now, updatedAt: now }
      saveRegistry(list)
      const note = collapse(input.note)
      const sessionId = String(input.sessionId ?? '').trim()
      const tag = sessionId === '' ? '' : ` [session: ${sessionId}]`
      const line = `\n## ${now}${note === '' ? '' : ` — ${note}`}${tag}\n\n${text === '' ? '(cleared)' : text}\n`
      try {
        fs.appendFileSync(logFile(agent.id), line, 'utf8')
      } catch {
        /* audit log is best effort */
      }
      return { id: agent.id, chars: text.length, updatedAt: now, limit: memoryLimit }
    })
  }

  function listKnowledge(input = {}) {
    const filter = typeof input.id === 'string' && input.id !== '' ? requireAgent(input.id).id : ''
    const project = collapse(input.project).slice(0, 40)
    const all = entries()
    const rows = all
      .filter(entry => filter === '' || entry.agent === filter)
      .filter(entry => project === '' || entry.project === project)
      .map(entry => ({
        id: entry.id,
        title: entry.title,
        tags: entry.tags,
        agent: entry.agent,
        project: entry.project,
        updated: entry.updated,
        snippet: snippet(entry.body),
      }))
    return {
      knowledgeDir: knowledgeRoot(),
      shared: true,
      filter: filter,
      project: project,
      entries: rows,
      total: rows.length,
    }
  }

  function searchKnowledge(input = {}) {
    const filter = typeof input.id === 'string' && input.id !== '' ? requireAgent(input.id).id : ''
    const project = collapse(input.project).slice(0, 40)
    const query = collapse(input.query).toLowerCase()
    const tokens = query.split(' ').filter(token => token.length > 0)
    const limit = Math.min(Math.max(Number(input.limit) || 8, 1), 25)
    const ranked = entries()
      .filter(entry => filter === '' || entry.agent === filter)
      .filter(entry => project === '' || entry.project === project)
      .map(entry => ({ entry, score: score(entry, tokens) }))
      .filter(item => item.score > 0)
      .sort((a, b) => b.score - a.score)
      .slice(0, limit)
      .map(item => ({
        id: item.entry.id,
        title: item.entry.title,
        tags: item.entry.tags,
        agent: item.entry.agent,
        project: item.entry.project,
        updated: item.entry.updated,
        snippet: snippet(item.entry.body),
      }))
    return { query: query, total: ranked.length, shared: true, project: project, entries: ranked }
  }

  function readKnowledge(input = {}) {
    const entryId = String(input.entry ?? '')
    if (!ENTRY_ID.test(entryId)) throw new MemoryError('bad-entry', `invalid entry id: ${entryId || '(empty)'}`)
    const dir = knowledgeRoot()
    let raw
    try {
      raw = fs.readFileSync(path.join(dir, `${entryId}.md`), 'utf8')
    } catch {
      throw new MemoryError('no-entry', `no knowledge entry "${entryId}"`)
    }
    const entry = parseEntry(entryId, raw)
    return {
      id: entry.id,
      title: entry.title,
      tags: entry.tags,
      agent: entry.agent,
      created: entry.created,
      updated: entry.updated,
      content: entry.body.trim(),
    }
  }

  function saveKnowledge(input = {}) {
    return withRootLock(root, () => {
      const contributor = typeof input.id === 'string' && input.id !== '' ? requireAgent(input.id).id : ''
      const requested = typeof input.entry === 'string' && input.entry !== '' ? String(input.entry) : ''
      const content = String(input.content ?? '').replace(/\r\n/g, '\n').trim()
      if (content === '') throw new MemoryError('empty-entry', 'content must not be empty')
      if (content.length > entryLimit) {
        throw new MemoryError('entry-too-long', `content is ${content.length} characters; the limit is ${entryLimit}`)
      }
      const title = collapse(input.title) || collapse(content.split('\n')[0]).slice(0, 80) || 'Untitled'
      const tags = Array.isArray(input.tags)
        ? input.tags.map(item => collapse(item)).filter(Boolean).slice(0, 12)
        : collapse(input.tags).split(',').map(item => collapse(item)).filter(Boolean).slice(0, 12)
      const wantedProject = collapse(input.project).slice(0, 40)
      if (wantedProject !== '' && !PROJECT_ID.test(wantedProject)) {
        throw new MemoryError('bad-project', `invalid project id: ${wantedProject}`)
      }
      const dir = knowledgeRoot()
      const existingEntries = entries()
      const existing = requested === '' ? undefined : existingEntries.find(item => item.id === requested)
      let entryId = requested
      let created = soon()
      if (existing) {
        created = existing.created || created
      } else if (requested === '') {
        const base = latin(title) || `note-${randomId()}`
        entryId = base
        const taken = new Set(existingEntries.map(item => item.id))
        let suffix = 2
        while (taken.has(entryId)) {
          entryId = `${base}-${suffix}`
          suffix += 1
        }
      }
      if (!ENTRY_ID.test(entryId)) throw new MemoryError('bad-entry', `invalid entry id: ${entryId}`)
      const updated = soon()
      const entry = {
        id: entryId,
        title: title.slice(0, 120),
        tags: tags,
        agent: contributor !== '' ? contributor : existing?.agent ?? '',
        project: wantedProject !== '' ? wantedProject : existing?.project ?? '',
        created: created,
        updated: updated,
        source: collapse(input.source).slice(0, 120),
        body: content,
      }
      writeAtomic(path.join(dir, `${entryId}.md`), renderEntry(entry))
      return { entry: entryId, created: existing === undefined, updated: updated, title: entry.title, agent: entry.agent, project: entry.project }
    })
  }

  function deleteKnowledge(input = {}) {
    const entryId = String(input.entry ?? '')
    if (!ENTRY_ID.test(entryId)) throw new MemoryError('bad-entry', `invalid entry id: ${entryId || '(empty)'}`)
    const file = path.join(knowledgeRoot(), `${entryId}.md`)
    if (!fs.existsSync(file)) throw new MemoryError('no-entry', `no knowledge entry "${entryId}"`)
    fs.rmSync(file, { force: true })
    return { removed: entryId }
  }

  /** Resolve which agent a tool call or a UI action is about. */
  function resolveVault(input = {}) {
    const explicit = typeof input.id === 'string' ? input.id.trim() : ''
    const sessionId = typeof input.sessionId === 'string' ? input.sessionId : ''
    const bound = sessionId === '' ? '' : bindingOf(sessionId)
    const current = settings()
    const wanted = explicit !== '' ? explicit : bound !== '' ? bound : current.activeVault
    if (wanted === '') {
      const names = registry().map(item => `${item.id} (${item.name})`).join(', ')
      throw new MemoryError(
        'no-active-vault',
        `no agent selected. Pass "id", or pick one in the Agents panel. Available: ${names || '(none created yet)'}`,
      )
    }
    return requireAgent(wanted)
  }

  return {
    root,
    files,
    memoryLimit,
    entryLimit,
    state,
    settings,
    knowledgeRoot,
    createAgent,
    updateAgent,
    deleteAgent,
    saveSettings,
    writeMemory,
    readMemory,
    memoryUpdatedAt,
    listKnowledge,
    searchKnowledge,
    readKnowledge,
    saveKnowledge,
    deleteKnowledge,
    /** Raw parsed entries, for the recall index; the tools use the views above. */
    allKnowledge: entries,
    resolveVault,
    bindingOf,
    setBinding,
    listBindings,
  }
}

export class MemoryError extends Error {
  constructor(code, message) {
    super(message)
    this.name = 'MemoryError'
    this.code = code
  }
}
