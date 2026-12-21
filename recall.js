/**
 * Recall over the journal layer.
 *
 * Three sources feed one index:
 *   - `journal`   — the calling agent's own notes (`journal/<id>.jsonl`);
 *   - `log`       — that agent's memory audit trail (`memory/<id>.log.md`);
 *   - `knowledge` — the shared knowledge library;
 *   - `session`   — conversation transcripts of the sessions this vault already
 *                   knows (handoff checkpoints and current bindings), redacted
 *                   and capped; tool results and reasoning never enter the index.
 *
 * Checkpoints are deliberately absent: they are authoritative state that is
 * injected whole into the prompt, and an old checkpoint surfaced next to the
 * current one is exactly the kind of stale instruction that misleads a model.
 * `room` is absent too (2.0 leaves the discussion rooms out of recall).
 *
 * The index is a per-process cache keyed on `(size, mtimeMs)` of each file.
 * That is enough for this corpus — a cold rebuild of everything takes a few
 * milliseconds — and it makes `journal.delete` correct without any incremental
 * bookkeeping. `index/state.json` records what was last built, for the panel and
 * for `memory.reindex` diagnostics.
 *
 * @module recall
 */

import fs from 'node:fs'
import path from 'node:path'

import { rank, round, scoreEntry, snippet, tokenize } from './rank.js'
import { SEED_COUNT, createAliases, entryKey, expand as expandGraph, extractEntities } from './graph.js'
import { createTranscripts } from './transcripts.js'
import { createEmbedder } from './embed.js'
import { createVectors } from './vectors.js'
import { createAccess } from './access.js'
import { assertSessionId, safeChild } from './safe-path.js'
import { MemoryError } from './store.js'
import { writeAtomic } from './fs-atomic.js'

export const SOURCES = ['journal', 'log', 'knowledge', 'session']
export const DEFAULT_BOOST = { journal: 1, log: 1, knowledge: 0.8, session: 0.9, room: 0.7, checkpoint: 0 }
export const DEFAULT_MODEL = 'bge-small-zh-v1.5'
/**
 * Defaults that survived `eval/recall-grid.mjs` in 2.0.0-alpha.12, i.e. the
 * values whose alternative could **not** be shown to be better. The grid walks
 * one axis at a time at the current choice (weights, then k, then the floor) and
 * only moves a value when the paired, note-clustered 95 % interval against the
 * default excludes zero.
 *
 * - weights 0.6/0.4: every candidate sat inside the interval (best: 0.4/0.6,
 *   +0.007). Keep the default.
 * - k = 20: k never mattered (all deltas exactly 0.000); the only requirement is
 *   the keyword path being untouched, which holds.
 * - minCosine 0.45: this is the *revert* of alpha.11's 0.40. On the 45-query set
 *   the difference is +0.006 [-0.047, +0.056] — not evidence — and the off-topic
 *   probe still peaks at 0.361, so 0.40 buys nothing it can prove and sits closer
 *   to the junk level than 0.45 does. alpha.11 moved it on a point estimate of an
 *   underpowered set; that was the wrong call, not a wrong direction.
 *
 * `heat` / `dedupe` / `mmr` are the three knobs added in 2.0.0-beta.4 (docs
 * §7.4/§7.5). Only `heat` is on: it is inert until an entry has been read or
 * exposed at all, and it is bounded at +25 %. `dedupe` and `mmr` default to 0
 * because the measurement said so — on 59 labelled queries the worst top-3
 * Jaccard was 0.19, i.e. there was nothing to de-duplicate (`eval/dupe-rate.mjs`).
 */
export const RECALL_DEFAULTS = {
  mode: 'hybrid',
  lexicalWeight: 0.6,
  semanticWeight: 0.4,
  minCosine: 0.45,
  // Conversation rows are long, chatty and often off-topic for a query that is
  // really about the agent's own notes, so they clear a higher bar before a
  // semantic-only hit is allowed in (docs/embedding-conversations.md).
  sessionMinCosine: 0.55,
  // Which layers the vector index covers. Conversations are opt-in: embedding
  // them multiplies the row count and adds noise (measured in the same doc).
  vectorSources: ['journal', 'log'],
  // Conversation originals are *not* part of the default mixed search: an agent
  // that worked in several projects would otherwise leak an old project's
  // transcript into the current one (2026-12-02). Explicit `source:'session'`
  // and this opt-in switch are the only ways in; both are scoped to the
  // caller's own sessions.
  sessions: false,
  rrfK: 20,
  titleWeight: 0,
  heat: 0.25,
  dedupe: 0,
  mmr: 0,
}
/**
 * `hybrid` fuses both channels by rank; `lexical` never loads the model;
 * `fallback` asks lexical first and only reaches for semantics when lexical has
 * nothing to offer. The third one exists because the round-2 held-out set
 * measured hybrid trading top-1 for tail recall (58.4 % vs 66.2 % top-1, but
 * 80.5 % vs 76.6 % hit@5): fallback keeps the lexical order untouched and still
 * recovers the cross-lingual questions lexical cannot answer at all.
 */
export const MODES = ['hybrid', 'lexical', 'fallback']

const clamp = (value, low, high) => Math.min(Math.max(value, low), high)

/** One tool/panel row; `why` only exists for expanded hits. */
/** How old a hit is, in whole days; undefined when the timestamp is unusable. */
function ageDaysOf(at) {
  const time = Date.parse(String(at ?? ''))
  if (Number.isNaN(time)) return undefined
  return Math.max(0, Math.floor((Date.now() - time) / 86400000))
}

function resultOf(entry, score, via, why, tokens) {
  const row = {
    id: entry.id,
    src: entry.src,
    at: entry.at,
    title: entry.title,
    preview: snippet(entry.text, tokens ?? []),
    score: round(score),
    via,
  }
  // Recency is part of the meaning of a record: a 6-day-old note that says
  // "compaction is failing" describes a state that may be long gone. Stating
  // the age on the row makes that hard to miss — reading `at` was not enough.
  const age = ageDaysOf(entry.at)
  if (age !== undefined) {
    row.ageDays = age
    if (age >= 30) row.stale = true
  }
  if (typeof entry.sessionId === 'string' && entry.sessionId !== '') row.sessionId = entry.sessionId
  if (why !== undefined) row.why = why
  return row
}

function statOf(file) {
  try {
    const stat = fs.statSync(file)
    return { size: stat.size, mtimeMs: stat.mtimeMs }
  } catch {
    return null
  }
}

export function createRecall(options = {}) {
  const root = path.resolve(options.rootDir || '.')
  const store = options.store
  const journals = options.journals
  const indexDir = path.join(root, 'index')
  const statePath = path.join(indexDir, 'state.json')
  const cache = new Map()
  const aliases = createAliases({ rootDir: root })
  /**
   * Access counters power the heat term (§7.4). They live under `index/`, so
   * deleting the index resets them along with everything else, and they are
   * optional: `access: false` (tests, evals) keeps a search side-effect free.
   */
  const access = options.access === false ? null : (options.access ?? createAccess({ rootDir: root }))
  const transcripts =
    options.transcripts === false
      ? null
      : typeof options.transcripts === 'object' && options.transcripts !== null
        ? options.transcripts
        : createTranscripts({
            rootDir: root,
            store,
            sessionsRoot: options.sessionsRoot,
            exclude: options.exclude ?? (() => store.settings().transcriptExclude ?? []),
          })

  /**
   * The local embedder is optional by construction: a missing model directory or
   * a native-loading failure leaves `embedder` null and the whole recall layer
   * falls back to lexical ranking. `embedderError` explains why in the panel.
   */
  let embedderError = ''
  let embedder = null
  let vectors = null

  /** (Re)build the local embedder; a missing model keeps it null on purpose. */
  function buildEmbedder() {
    if (options.embedder === null) return null
    if (options.embedder !== undefined) return options.embedder
    try {
      embedderError = ''
      return createEmbedder({ modelDir: path.join(root, 'models', options.model ?? DEFAULT_MODEL) })
    } catch (error) {
      embedderError = String(error?.message ?? error)
      return null
    }
  }

  function buildVectors() {
    if (options.vectors === false) return null
    if (options.vectors !== undefined && options.vectors !== null) return options.vectors
    if (embedder === null) return null
    return createVectors({
      // `vectorsDir` exists for the A/B eval scripts: they build several stores
      // (whole-note vs chunked) over the same corpus without touching the real index.
      rootDir: options.vectorsDir ?? root,
      embedder,
      model: options.model ?? DEFAULT_MODEL,
      chunkChars: options.chunkChars,
    })
  }

  /** What the panel shows in the semantic card. */
  function semanticStatus() {
    if (vectors === null) {
      const error = embedderError || 'model-missing'
      return {
        available: false,
        model: '',
        error,
        // The model files and the native runtime are two different gaps; the
        // panel words the fix differently.
        reason: /onnxruntime|Cannot find module/i.test(error) ? 'runtime-missing' : 'model-missing',
      }
    }
    return { available: true, embedderError, ...vectors.status() }
  }

  /** Pick up a model that appeared after startup (the panel's download button). */
  function reloadModel() {
    embedder = buildEmbedder()
    vectors = buildVectors()
    return semanticStatus()
  }

  embedder = buildEmbedder()
  vectors = buildVectors()

  function recallSettings() {
    const raw = store.settings().recall
    const merged = { ...RECALL_DEFAULTS, ...(typeof raw === 'object' && raw !== null ? raw : {}) }
    if (!MODES.includes(merged.mode)) merged.mode = RECALL_DEFAULTS.mode
    const minCosine = Number(merged.minCosine)
    merged.minCosine = Number.isFinite(minCosine) ? Math.min(Math.max(minCosine, 0), 1) : RECALL_DEFAULTS.minCosine
    const sessionFloor = Number(merged.sessionMinCosine)
    merged.sessionMinCosine = Number.isFinite(sessionFloor)
      ? Math.min(Math.max(sessionFloor, 0), 1)
      : RECALL_DEFAULTS.sessionMinCosine
    // Session vectors are gone (V4/RAG isolation): old indexes are ignored,
    // never migrated. Keeping 'session' out of this list is what makes an
    // existing settings.json with it quietly normalize on the next read.
    const allowed = ['journal', 'log']
    const sources = Array.isArray(merged.vectorSources)
      ? [...new Set(merged.vectorSources.filter(src => allowed.includes(src)))]
      : [...RECALL_DEFAULTS.vectorSources]
    // journal and log are always embedded: they are the agent's own record and
    // cost little. A config that names neither keeps the default pair.
    merged.vectorSources = sources.length === 0 ? [...RECALL_DEFAULTS.vectorSources] : sources
    merged.sessions = merged.sessions === true
    const rrfK = Number(merged.rrfK)
    merged.rrfK = Number.isFinite(rrfK) ? Math.min(Math.max(Math.round(rrfK), 1), 200) : RECALL_DEFAULTS.rrfK
    const titleWeight = Number(merged.titleWeight)
    merged.titleWeight = Number.isFinite(titleWeight) ? Math.min(Math.max(titleWeight, 0), 0.5) : RECALL_DEFAULTS.titleWeight
    const heat = Number(merged.heat)
    merged.heat = Number.isFinite(heat) ? Math.min(Math.max(heat, 0), 0.5) : RECALL_DEFAULTS.heat
    const dedupe = Number(merged.dedupe)
    merged.dedupe = Number.isFinite(dedupe) ? Math.min(Math.max(dedupe, 0), 1) : RECALL_DEFAULTS.dedupe
    const mmr = Number(merged.mmr)
    merged.mmr = Number.isFinite(mmr) ? Math.min(Math.max(mmr, 0), 1) : RECALL_DEFAULTS.mmr
    return merged
  }

  /**
   * How often each id is cited by *other* entries: one regex sweep over the
   * corpus instead of the O(n²) `cites()` pair test. The ref edge in `graph.js`
   * is exactly "one text literally contains the other's id", so counting which
   * texts mention an id gives its in-degree for free.
   */
  const CITE_ID = /(?:agent|j)-[a-z0-9]{4,16}/g
  function citeCounts(entries) {
    const counts = new Map()
    for (const entry of entries) {
      const text = String(entry?.text ?? '')
      if (text === '') continue
      const own = String(entry?.id ?? '')
      const seen = new Set()
      for (const match of text.matchAll(CITE_ID)) {
        const id = match[0]
        if (id === own || seen.has(id)) continue
        seen.add(id)
        counts.set(id, (counts.get(id) ?? 0) + 1)
      }
    }
    return counts
  }

  /**
   * Heat: `1 + heatMax × (½·φ(refs,10) + ½·φ(reads+¼·exposures,20))`.
   * The log ratio keeps the first few uses valuable and later ones cheap — going
   * from 1 to 3 reads says more than from 31 to 33 — and the cap keeps the whole
   * term inside ±25 %, i.e. a tie-breaker, never a way for a bad match to win.
   */
  const heatOf = (entry, settings, refs) => {
    if (settings.heat <= 0 || access === null) return 1
    const stat = access.stats(entryKey(entry))
    const reads = Number(stat?.opens ?? 0)
    const exposed = Number(stat?.exposed ?? 0)
    const evidence = reads + 0.25 * exposed
    const phi = (value, cap) => Math.min(1, Math.log1p(Math.max(0, value)) / Math.log1p(cap))
    const heat = 0.5 * phi(refs, 10) + 0.5 * phi(evidence, 20)
    return 1 + settings.heat * heat
  }

  /**
   * Decay uses the write time, unless the entry was *read* later: a note opened
   * yesterday is fresher than its date claims. The read time may pull the
   * reference time forward by at most 180 days, so a five-year-old note opened
   * once today cannot outrank everything written this month.
   */
  const READ_EXTENDS_DAYS = 180
  function referenceTime(entry) {
    const source = entry?.at
    const own = Date.parse(String(source ?? ''))
    if (!Number.isFinite(own) || access === null) return source
    const read = Date.parse(String(access.stats(entryKey(entry))?.lastRead ?? ''))
    if (!Number.isFinite(read) || read <= own) return source
    return new Date(Math.min(read, own + READ_EXTENDS_DAYS * 86400000)).toISOString()
  }

  /**
   * Reorder — never drop — near-duplicate rows (§7.5).
   *
   * `dedupe > 0` demotes a row that overlaps an already-chosen row above the
   * threshold to the end of the list, which leaves the first row (the answer most
   * queries are judged on) untouched. `mmr > 0` is full maximal marginal
   * relevance, which does trade top-1 accuracy for spread; it ships off because
   * the measurement in `eval/dupe-rate.mjs` found nothing to spread out.
   */
  /**
   * One row per conversation. A long session is many entries (1200-character
   * blocks), so the same title repeats with different snippets — the reader
   * sees "several conversations" that are one, and the model is tempted to
   * treat each snippet as a separate fact. Rows arrive score-sorted, so the
   * first row of a conversation is its best chunk; the rest are counted.
   */
  function groupSessions(rows) {
    const seen = new Map()
    const out = []
    for (const row of rows) {
      // Only conversation entries repeat; a journal note that happens to carry a
      // `sessionId` is still its own document and must stay visible.
      const sessionId = row?.entry?.src === 'session' ? row?.entry?.sessionId : undefined
      if (typeof sessionId !== 'string' || sessionId === '') {
        out.push(row)
        continue
      }
      const known = seen.get(sessionId)
      if (known === undefined) {
        const grouped = { ...row, chunks: 1 }
        seen.set(sessionId, grouped)
        out.push(grouped)
        continue
      }
      known.chunks += 1
    }
    return out
  }

  /** Tell the reader that a session hit stands for several folded blocks. */
  function withChunks(result, chunks) {
    if (typeof chunks !== 'number' || chunks < 2) return result
    return { ...result, chunks }
  }

  function diversify(rows, settings) {
    if (rows.length < 3) return rows
    const threshold = settings.dedupe
    const lambda = settings.mmr
    if (threshold <= 0 && lambda <= 0) return rows
    const bags = rows.map(row => new Set(tokenize(`${row.entry?.title ?? ''} ${String(row.entry?.text ?? '').slice(0, 400)}`)))
    const sim = (left, right) => {
      const a = bags[left]
      const b = bags[right]
      if (a.size === 0 || b.size === 0) return 0
      let shared = 0
      for (const token of a) if (b.has(token)) shared += 1
      return shared / (a.size + b.size - shared)
    }
    if (lambda > 0) {
      const scores = rows.map(row => Number(row.score) || 0)
      const low = Math.min(...scores)
      const high = Math.max(...scores)
      const norm = value => (high > low ? (value - low) / (high - low) : 1)
      const chosen = []
      const rest = rows.map((row, index) => ({ row, index }))
      while (rest.length > 0) {
        let best = 0
        let bestValue = -Infinity
        for (let index = 0; index < rest.length; index += 1) {
          const { row, index: source } = rest[index]
          let overlap = 0
          for (const picked of chosen) overlap = Math.max(overlap, sim(source, picked.index))
          const value = lambda * norm(row.score) - (1 - lambda) * overlap
          if (value > bestValue) {
            bestValue = value
            best = index
          }
        }
        chosen.push(rest[best])
        rest.splice(best, 1)
      }
      return chosen.map(item => item.row)
    }
    const kept = []
    const deferred = []
    for (const row of rows) {
      const source = rows.indexOf(row)
      const duplicate = kept.some(item => sim(source, item.source) >= threshold)
      if (duplicate) deferred.push({ row, source })
      else kept.push({ row, source })
    }
    return [...kept, ...deferred].map(item => item.row)
  }

  /**
   * Exposure counters: a row that reached the caller is worth a quarter of a
   * read (see `access.js`). Recorded only for what is returned, never for the
   * whole candidate list — otherwise a broad query would heat everything.
   */
  function recordExposure(rows) {
    if (access === null) return
    for (const row of rows) access.record(entryKey(row.entry), 'exposed')
  }

  /** Load the model ahead of the first query so a search does not pay the 150 ms. */
  async function warm() {
    if (embedder === null) return { ok: false, error: embedderError || 'model-missing' }
    try {
      await embedder.load()
      return { ok: true, dim: embedder.dim }
    } catch (error) {
      embedderError = String(error?.message ?? error)
      return { ok: false, error: embedderError }
    }
  }

  /** Entities are derived once per rebuild, never stored: graph edges cannot rot. */
  function decorate(entry) {
    const tags = Array.isArray(entry.tags) ? entry.tags : []
    const text = `${entry.title ?? ''}\n${tags.join(' ')}\n${entry.text ?? ''}`
    return { ...entry, entities: extractEntities(text) }
  }

  const logFileOf = agentId => path.join(root, 'memory', `${agentId}.log.md`)

  /** Notes of one agent, rebuilt only when the journal file actually changed. */
  function journalEntries(agentId) {
    const file = journals.fileOf(agentId)
    const key = `journal:${agentId}`
    const stat = statOf(file)
    const known = cache.get(key)
    if (stat === null) {
      cache.delete(key)
      return []
    }
    if (known !== undefined && known.size === stat.size && known.mtimeMs === stat.mtimeMs) return known.entries
    const entries = journals.notes(agentId).map(entry =>
      decorate({
        id: entry.id,
        src: 'journal',
        at: String(entry.at ?? ''),
        title: String(entry.title ?? ''),
        text: String(entry.text ?? ''),
        tags: [],
        // `archive`/`span` mark legacy folded notes from the removed early
        // compaction; keep them lexically searchable but out of the vector
        // layer, or one long conversation adds megabytes of chunks to every
        // rebuild. Older records carry only `meta.span`, later ones `archive`.
        archive: entry.meta?.archive === true || entry.meta?.span !== undefined,
        sessionId: String(entry.meta?.sessionId ?? ''),
      }),
    )
    cache.set(key, { ...stat, entries })
    return entries
  }

  /** Parse the append-only memory audit log: `## <iso> — <note>` blocks. */
  function parseLog(raw) {
    const entries = []
    for (const chunk of String(raw).split(/^## /m)) {
      const text = chunk.trim()
      if (text === '') continue
      const newline = text.indexOf('\n')
      const head = (newline === -1 ? text : text.slice(0, newline)).trim()
      const body = newline === -1 ? '' : text.slice(newline + 1).trim()
      const tagged = head.match(/\[session:\s*([^\]]+)\]\s*$/)
      const sessionId = tagged === null ? '' : tagged[1].trim()
      const clean = tagged === null ? head : head.slice(0, tagged.index).trim()
      const [stamp, ...rest] = clean.split(' — ')
      const time = Date.parse(stamp.trim())
      entries.push({
        id: `m-${entries.length}`,
        src: 'log',
        at: Number.isFinite(time) ? new Date(time).toISOString() : '',
        title: rest.join(' — ').trim() || 'memory save',
        text: body === '(cleared)' ? '' : body,
        tags: [],
        sessionId,
      })
    }
    return entries
  }

  function logEntries(agentId) {
    const file = logFileOf(agentId)
    const key = `log:${agentId}`
    const stat = statOf(file)
    const known = cache.get(key)
    if (stat === null) {
      cache.delete(key)
      return []
    }
    if (known !== undefined && known.size === stat.size && known.mtimeMs === stat.mtimeMs) return known.entries
    let parsed = []
    try {
      parsed = parseLog(fs.readFileSync(file, 'utf8'))
    } catch {
      parsed = []
    }
    // The agent has to be stamped before anything keyed on the entry: log ids
    // (`m-3`) are positional per file, so without it every agent collides in the
    // vector store. Return the stamped rows too — returning `parsed` here made
    // the first read after an edit use unqualified keys while the cache held
    // qualified ones, re-embedding dozens of rows on every other query.
    const entries = parsed.map(item => decorate({ sessionId: '', ...item, agent: agentId }))
    cache.set(key, { ...stat, entries })
    return entries
  }

  /**
   * Fingerprint of every knowledge file, not of the directory: editing an
   * existing entry in place changes the file's mtime but never the folder's,
   * so a directory stamp served the old body forever in a long-running process.
   */
  function knowledgeStamp(dir) {
    let names = []
    try {
      names = fs.readdirSync(dir).filter(name => name.endsWith('.md')).sort()
    } catch {
      return ''
    }
    const parts = []
    for (const name of names) {
      const stat = statOf(path.join(dir, name))
      if (stat === null) continue
      parts.push(`${name}:${stat.size}:${stat.mtimeMs}`)
    }
    return parts.join('|')
  }

  function knowledgeEntries() {
    const dir = store.knowledgeRoot()
    const stamp = knowledgeStamp(dir)
    const known = cache.get('knowledge')
    if (stamp === '') {
      cache.delete('knowledge')
      return []
    }
    if (known !== undefined && known.stamp === stamp) return known.entries
    const entries = store.allKnowledge().map(entry =>
      decorate({
        id: entry.id,
        src: 'knowledge',
        at: String(entry.updated ?? entry.created ?? ''),
        title: String(entry.title ?? ''),
        text: String(entry.body ?? ''),
        tags: Array.isArray(entry.tags) ? entry.tags : [],
        sessionId: '',
      }),
    )
    cache.set('knowledge', { stamp, entries })
    return entries
  }

  /**
   * Normalise a workspace path for comparison. Sessions record `cwd`; the same
   * directory on Windows is case-insensitive, on Linux it is not. Trailing and
   * doubled separators are cosmetic.
   */
  function normalizeWorkspace(cwd) {
    let text = String(cwd ?? '').trim()
    if (text === '') return ''
    text = text.replace(/\\/g, '/').replace(/\/+$/, '')
    if (text.length > 1 && /^[A-Za-z]:$/.test(text.slice(0, 2))) text = text.toLowerCase()
    return process.platform === 'win32' ? text.toLowerCase() : text
  }

  /** One decorated recall entry for a transcript chunk. */
  function sessionEntry(entry) {
    return decorate({
      id: entry.id,
      src: 'session',
      at: entry.at,
      title: entry.title,
      text: entry.text,
      tags: [],
      sessionId: entry.sessionId,
      // Kept so a hit can be pinned to the block it came from instead of the
      // best-matching message anywhere in the session.
      ...(Array.isArray(entry.span) ? { span: entry.span } : {}),
      ...(Number.isFinite(Number(entry.round)) ? { round: Number(entry.round) } : {}),
    })
  }

  /** Legacy path for `open()`: own sessions, no workspace filter (panel detail). */
  function sessionEntries(agentId) {
    if (transcripts === null) return []
    return transcripts.entries(agentId).map(sessionEntry)
  }

  /**
   * Which own sessions may enter a search (2026-12-02 isolation rules).
   *
   * Ownership is `transcripts.entries(agentId)` — journal/checkpoint
   * `meta.sessionId` plus `bindings.json`, never a directory guess. The project
   * key is the transcript header's `cwd`: it is the only per-session field that
   * exists for every conversation. Team projects store lead/members only and
   * archive entries carry `cwd` + `agentId` but no project id, so neither can
   * answer "same project?" for sessions that were never dispatched as attempts.
   *
   * Rules:
   *   - mixed search: sessions only when `recall.sessions === true`, and only
   *     own sessions in the *current* session's workspace;
   *   - `source:'session'` without an id: own sessions in the current
   *     workspace (same rule);
   *   - `source:'session'` with an id: exactly that own session (explicit read),
   *     never combined with others;
   *   - no current session / unknown workspace -> nothing is allowed.
   */
  function sessionScope(agentId, source, sessionId, settings, candidates) {
    const explicit = source === 'session'
    const enabled = explicit || (source === '' && settings.sessions === true)
    const base = { enabled: false, basis: '', workspace: '', reason: 'disabled', allowed: 0, currentSession: String(sessionId ?? ''), ids: null }
    if (!enabled) return base
    if (transcripts === null) {
      if (explicit) throw new MemoryError('transcripts-disabled', 'conversation transcripts are disabled in settings')
      return { ...base, reason: 'transcripts-disabled' }
    }
    const own = new Map()
    for (const row of candidates ?? []) {
      const id = String(row?.sessionId ?? '')
      if (id === '' || own.has(id)) continue
      own.set(id, normalizeWorkspace(row?.cwd))
    }
    if (explicit && sessionId !== '') {
      if (!own.has(sessionId)) throw new MemoryError('not-owned', `session ${sessionId} is not owned by this agent`)
      return { enabled: true, basis: 'explicit-session', workspace: own.get(sessionId), reason: 'ok', allowed: 1, currentSession: sessionId, ids: new Set([sessionId]) }
    }
    if (sessionId === '') return { ...base, reason: 'no-current-session' }
    if (!own.has(sessionId)) {
      if (explicit) throw new MemoryError('not-owned', `session ${sessionId} is not owned by this agent`)
      return { ...base, reason: 'not-owned' }
    }
    const workspace = own.get(sessionId)
    if (workspace === '') {
      if (explicit) throw new MemoryError('workspace-unknown', 'this conversation has no recorded workspace, so session recall is disabled')
      return { ...base, reason: 'workspace-unknown' }
    }
    const ids = new Set()
    for (const [id, cwd] of own) if (cwd !== '' && cwd === workspace) ids.add(id)
    return { enabled: true, basis: 'workspace', workspace, reason: 'ok', allowed: ids.size, currentSession: sessionId, ids }
  }

  /**
   * Session text is scoped to the conversation it came from: a journal note
   * belongs to the agent and is readable from any of its conversations, but a
   * transcript belongs to exactly one. `sessionRows` is the already-scoped and
   * decorated set from `sessionScope`; `null` is the legacy panel-open path
   * (own sessions, no search).
   */
  function collect(agentId, source, sessionId = '', sessionRows = null) {
    const entries = []
    if (source === '' || source === 'journal') entries.push(...journalEntries(agentId))
    if (source === '' || source === 'log') entries.push(...logEntries(agentId))
    if (source === '' || source === 'knowledge') entries.push(...knowledgeEntries())
    if (source === '' || source === 'session') {
      if (sessionRows !== null) {
        entries.push(...(sessionId === '' ? sessionRows : sessionRows.filter(entry => entry.sessionId === sessionId)))
      } else {
        const sessions = sessionEntries(agentId)
        entries.push(...(sessionId === '' ? sessions : sessions.filter(entry => entry.sessionId === sessionId)))
      }
    }
    return entries
  }

  /**
   * The vector store is one global file: the log layer of every agent, embedded
   * with the same model. Syncing only the querying agent would rewrite the file
   * per agent (and re-embed ~100 rows whenever two agents alternate), so callers
   * sync this union first and then score a single agent's rows from it.
   */
  function vectorEntries() {
    const entries = []
    for (const vault of store.state().vaults) {
      entries.push(...journalEntries(vault.id), ...logEntries(vault.id))
    }
    return entries
  }

  /**
   * Cheap "has the vector corpus changed?" stamp: the size+mtime of every
   * journal and log file, plus the two settings that change the row layout.
   * Search used to re-read and sha256 all 28 MB of text on every query; a few
   * stat calls answer the same question (V4-B3).
   */
  let lastVectorStamp = ''
  function vectorCorpusStamp(settings) {
    const parts = []
    for (const vault of store.state().vaults) {
      const journal = statOf(journals.fileOf(vault.id))
      const log = statOf(logFileOf(vault.id))
      parts.push(`${vault.id}:${journal ? `${journal.size}:${journal.mtimeMs}` : '-'}:${log ? `${log.size}:${log.mtimeMs}` : '-'}`)
    }
    parts.push(`tw:${settings.titleWeight}`)
    parts.push(`src:${settings.vectorSources.join(',')}`)
    return parts.join('|')
  }

  async function syncVectors(force = false, settings = recallSettings()) {
    if (vectors === null) return { skipped: true, present: false }
    const stamp = vectorCorpusStamp(settings)
    const status = vectors.status()
    if (!force && status.present === true && stamp === lastVectorStamp) {
      return { skipped: 'unchanged', ...status }
    }
    const result = await vectors.sync(vectorEntries())
    lastVectorStamp = stamp
    return result
  }

  /**
   * Drop a conversation's vectors. Called when the conversation is strongly
   * archived: the transcript is gone from the workspace, so keeping a
   * second, searchable copy of it would quietly outlive the archive itself.
   * Only the index is deleted — the session log and journal stay untouched.
   */
  function forgetSession(sessionId) {
    const raw = String(sessionId ?? '')
    if (raw === '') return { removed: false }
    // The id reaches `rmSync(recursive)`: validate its shape *and* prove the
    // resolved path is inside the index before touching the disk (V4-A1).
    let key
    try {
      key = assertSessionId(raw)
    } catch {
      return { removed: false }
    }
    let dir
    try {
      dir = safeChild(root, 'index', 'sessions', key)
    } catch {
      return { removed: false }
    }
    let removed = false
    try {
      if (fs.existsSync(dir)) {
        fs.rmSync(dir, { recursive: true, force: true })
        removed = true
      }
    } catch {
      return { removed: false }
    }
    return { removed }
  }

  /**
   * The single message a session hit actually came from. `uiWorkspace` cannot
   * scroll to a message, so a hit carries the message's role/seq/preview and the
   * caller decides what to do with it — never the message's whole session.
   */
  function bestMessage(sessionId, tokens, span, since) {
    const messages = transcripts === null ? [] : transcripts.messagesOf(sessionId)
    const low = Array.isArray(span) && Number.isFinite(Number(span[0])) ? Number(span[0]) : -Infinity
    const high = Array.isArray(span) && Number.isFinite(Number(span[1])) ? Number(span[1]) : Infinity
    let best = null
    for (const message of messages) {
      // The evidence must come from the block that matched, not from anywhere
      // in the session: a hit quoted from an older turn reads as if it were
      // part of the hit, and `since` would be violated by the attachment.
      if (message.seq < low || message.seq > high) continue
      if (since > 0 && !(Date.parse(message.at) >= since)) continue
      const score = scoreEntry({ title: '', text: message.text, tags: [] }, tokens)
      if (score > 0 && (best === null || score > best.score)) best = { message, score }
    }
    return best
  }

  /**
   * A block can span several turns: its `at` is the newest message while older
   * text sits inside it. Filtering the block by that newest stamp lets a query
   * match May's conclusion after the caller asked for June. Rebuild the block
   * from the messages actually in range, and drop it when none are.
   */
  function trimToSince(entry, since) {
    if (entry.src === 'session' && transcripts !== null && Array.isArray(entry.span)) {
      const low = Number(entry.span[0])
      const high = Number(entry.span[1])
      const kept = transcripts
        .messagesOf(entry.sessionId)
        .filter(message => message.seq >= low && message.seq <= high && Date.parse(message.at) >= since)
      if (kept.length === 0) return null
      return {
        ...entry,
        at: String(kept[kept.length - 1].at ?? entry.at),
        text: kept
          .map(message => `${message.role === 'user' ? '用户' : '助手'}：${message.text}`)
          .join(String.fromCharCode(10)),
      }
    }
    const time = Date.parse(entry.at)
    return Number.isFinite(time) && time >= since ? entry : null
  }

  /** Attach `hit` to a session row so a big session can be traced to one message. */
  function withHit(row, entry, tokens, since = 0) {
    if (entry.src !== 'session' || transcripts === null || tokens.length === 0) return row
    if (typeof entry.sessionId !== 'string' || entry.sessionId === '') return row
    const best = bestMessage(entry.sessionId, tokens, entry.span, since)
    if (best === null) return row
    return {
      ...row,
      hit: {
        seq: best.message.seq,
        role: best.message.role,
        at: best.message.at,
        text: snippet(best.message.text, tokens, 240),
      },
    }
  }

  /** The alias table behind `expand:1`, readable and writable through ops. */
  function aliasTable() {
    return { file: aliases.file, table: aliases.map() }
  }

  function aliasSet(input = {}) {
    const key = String(input.key ?? '')
    const raw = Array.isArray(input.targets) ? input.targets : typeof input.targets === 'string' ? input.targets.split(/[,，\s]+/) : []
    if (key.trim() === '') throw new Error('an alias key is required')
    const written = aliases.set(key, raw)
    return { ...written, file: aliases.file, table: aliases.map() }
  }

  function aliasRemove(input = {}) {
    const removed = aliases.remove(String(input.key ?? ''))
    return { key: String(input.key ?? '').trim(), removed, file: aliases.file, table: aliases.map() }
  }

  /** Every session this agent may read, with its indexed state (panel list). */
  /** Indexed messages of one session, for a message-level open. */
  function messagesOf(sessionId) {
    return transcripts === null ? [] : transcripts.messagesOf(sessionId)
  }

  function sessions(agentId = '') {
    if (transcripts === null) return []
    return transcripts.list(agentId)
  }

  /**
   * Search the calling agent's recallable material.
   *
   * `expand` defaults to 1: aliases from `index/aliases.json` are folded into
   * the query and the lexical seeds get one graph hop (docs §6.5). Pass
   * `expand: 0` for the pure lexical ranking — the baseline numbers in the
   * design doc were measured that way.
   */
  async function search(input = {}) {
    const agentId = String(input.id ?? '')
    const query = String(input.query ?? '').trim()
    const limit = clamp(Number(input.limit) || 8, 1, 25)
    const source = SOURCES.includes(input.source) ? input.source : ''
    const since = Number.isFinite(Date.parse(String(input.since ?? ''))) ? Date.parse(String(input.since)) : 0
    const graph = !(input.expand === 0 || input.expand === '0' || input.expand === false)
    const settings = recallSettings()
    // Per-call overrides exist for the tuning harness (`eval/recall-paraphrase.mjs`):
    // the weights are a calibration knob, and hard-coding them into the store
    // would make every experiment rewrite the user's settings file.
    if (input.minCosine !== undefined) {
      const value = Number(input.minCosine)
      if (Number.isFinite(value) && value >= 0 && value <= 1) settings.minCosine = value
    }
    if (typeof input.weights === 'object' && input.weights !== null) {
      const lexical = Number(input.weights.lexicalWeight)
      const semantic = Number(input.weights.semanticWeight)
      if (Number.isFinite(lexical) && lexical >= 0) settings.lexicalWeight = lexical
      if (Number.isFinite(semantic) && semantic >= 0) settings.semanticWeight = semantic
    }
    if (input.rrfK !== undefined) {
      const value = Number(input.rrfK)
      if (Number.isFinite(value) && value >= 1) settings.rrfK = Math.min(Math.round(value), 200)
    }
    if (input.titleWeight !== undefined) {
      const value = Number(input.titleWeight)
      if (Number.isFinite(value) && value >= 0 && value <= 0.5) settings.titleWeight = value
    }
    const mode = MODES.includes(input.mode) ? input.mode : settings.mode
    const hybrid = mode === 'hybrid' && vectors !== null
    const tokens = tokenize(query)
    // Alias keys are query scaffolding, not evidence: counting them towards
    // coverage made a note that matched every *real* term score 1/7.5 just
    // because the query also named a synonym (V4-B5). Expand first, then rank
    // the query without the keys the alias table contributed.
    const aliasRows = aliases.expandQuery(query)
    const aliasTokens = new Set()
    for (const alias of aliasRows) {
      for (const token of tokenize(alias.key)) aliasTokens.add(token)
    }
    const scoringTokens = aliasTokens.size === 0 ? tokens : tokens.filter(token => !aliasTokens.has(token))
    // Folded archives are verbatim conversation spans, and the session layer
    // already indexes those spans end to end. Returning both shows the same
    // material twice — once as a raw dump — so archives stay out of recall
    // unless the caller asks for them (the panel's "read the raw fold" view).
    const withArchives = input.includeArchives === true
    const sessionId = String(input.sessionId ?? '')
    // Reject a hostile/typo id once, at the entry point: every downstream sink
    // (session filter, per-session vectors) must only ever see a legal segment.
    if (sessionId !== '') assertSessionId(sessionId)
    // Conversation originals are opt-in and workspace-scoped (2026-12-02). The
    // scope is computed before collection so a disabled/unknown scope cannot
    // accidentally fall back to "all own sessions".
    const wantsSessions = source === 'session' || (source === '' && settings.sessions === true)
    let sessionRows = []
    let sessionScopeInfo = { enabled: false, basis: '', workspace: '', reason: 'disabled', allowed: 0, currentSession: sessionId }
    if (wantsSessions) {
      const candidates = transcripts === null ? [] : transcripts.entries(agentId)
      sessionScopeInfo = sessionScope(agentId, source, sessionId, settings, candidates)
      if (sessionScopeInfo.ids !== null && sessionScopeInfo.ids.size > 0) {
        sessionRows = candidates.filter(entry => sessionScopeInfo.ids.has(entry.sessionId)).map(sessionEntry)
      }
      sessionScopeInfo = { ...sessionScopeInfo, ids: undefined }
    }
    const collected = collect(agentId, source, source === 'session' ? sessionId : '', sessionRows).filter(
      entry => withArchives || entry.archive !== true,
    )
    const entries = since === 0 ? collected : collected.map(entry => trimToSince(entry, since)).filter(entry => entry !== null)
    // Heat is computed over the entries in play, so a source filter changes the
    // citation counts of what it returns (a filtered search sees fewer citers).
    // That is honest: in-degree is a property of the corpus you are searching.
    const refs = settings.heat > 0 ? citeCounts(entries) : null
    // A folded archive is a verbatim copy of a conversation span, and the
    // session layer already indexes that span end to end: ranking both equally
    // shows the same material twice and invites quoting a raw dump as a fact.
    const ARCHIVE_BOOST = 0.55
    const boost = (src, entry) =>
      (DEFAULT_BOOST[src] ?? 1) *
      (entry?.archive === true ? ARCHIVE_BOOST : 1) *
      (refs === null ? 1 : heatOf(entry, settings, refs.get(String(entry?.id ?? '')) ?? 0))
    const when = entry => (settings.heat > 0 ? referenceTime(entry) : entry?.at)
    const rows = rank(entries, query, { boost, at: when, tokens: scoringTokens })

    const byKey = new Map(entries.map(entry => [entryKey(entry), entry]))
    const scores = new Map()
    const reason = new Map()
    for (const row of rows) {
      const key = entryKey(row.entry)
      scores.set(key, row.score)
      reason.set(key, { via: 'lexical' })
    }
    // An alias is a hand-written equivalence: "vault 插件" means `dsh-agent-vault`.
    // Entries it turns up enter as weaker seeds, and lexical hits it confirms
    // get a nudge, mirroring §6.5's "seed weight ×1.2".
    // One target is expanded once and one entry is nudged at most once: the old
    // loop multiplied per alias *row*, so three keys pointing at the same note
    // scored ×1.2³ = 1.728 (V4-B5).
    const expandedTargets = new Set()
    const nudged = new Set()
    for (const alias of aliasRows) {
      if (expandedTargets.has(alias.target)) continue
      expandedTargets.add(alias.target)
      for (const row of rank(entries, alias.target, { boost, at: when })) {
        const key = entryKey(row.entry)
        const known = scores.get(key)
        if (known === undefined) {
          scores.set(key, row.score * 0.5)
          reason.set(key, { via: 'alias', why: { hub: alias.key, edge: 'alias', weight: 1.2 } })
        } else if (reason.get(key).via === 'lexical' && !nudged.has(key)) {
          scores.set(key, known * 1.2)
          nudged.add(key)
        }
      }
    }

    /**
     * Hybrid fusion is rank-based (reciprocal rank fusion), not score-based.
     *
     * Score fusion was tried first and measurably lost: lexical scores are
     * unbounded and get normalised to their own best hit (1.0 × 0.6), while a
     * cosine sits around 0.5–0.65 (≈0.24 after the 0.4 prior), so *any* lexical
     * hit outranked a better semantic one — the paraphrase eval sat at top-1
     * 33.3 % with weights 0.6/0.4 and at 50 % when semantics ranked alone. RRF
     * compares ranks per channel and cannot have that scale mismatch.
     *
     * `minCosine` still gates semantic-only rows: below it a document may be a
     * lexical hit but never enters on similarity alone.
     */
    // One channel at a time in fallback: a lexical or alias hit means the
    // ranking is already decided, so the model is never loaded for a query the
    // keywords can answer. Hybrid always runs both.
    const useSemantic = vectors !== null && (hybrid || (mode === 'fallback' && scores.size === 0))

    /**
     * Semantic similarity is computed over the agent's whole journal layer (not
     * the current filter), then looked up per candidate: filtering must not
     * change a vector, only which rows show up.
     */
    let sims = new Map()
    if (useSemantic && query !== '') {
      vectors.setTitleWeight(settings.titleWeight)
      await syncVectors(false, settings)
      // Sessions are never embedded: the vector store covers journal/log only,
      // so scoring the already-filtered candidate set cannot surface an
      // `index/sessions/**` row from an old project.
      sims = await vectors.score(entries, query)
    }

    const RRF_K = settings.rrfK
    let fusedCache = null
    function fuse() {
      if (fusedCache !== null) return fusedCache
      const lexicalRank = new Map()
      ;[...scores.entries()]
        .sort((a, b) => b[1] - a[1])
        .forEach(([key], index) => lexicalRank.set(key, index + 1))
      const semanticRank = new Map()
      if (useSemantic) {
        ;[...entries]
          .map(entry => ({
            key: entryKey(entry),
            cosine: cosineOf(entryKey(entry)),
            floor: entry.src === 'session' ? settings.sessionMinCosine : settings.minCosine,
          }))
          .filter(item => item.cosine >= item.floor)
          .sort((a, b) => b.cosine - a.cosine)
          .forEach((item, index) => semanticRank.set(item.key, index + 1))
      }
      const fused = new Map()
      const fusedReason = new Map()
      for (const key of new Set([...lexicalRank.keys(), ...semanticRank.keys()])) {
        const lexical = lexicalRank.get(key)
        const semantic = semanticRank.get(key)
        const value =
          (lexical === undefined ? 0 : settings.lexicalWeight / (RRF_K + lexical)) +
          (semantic === undefined ? 0 : settings.semanticWeight / (RRF_K + semantic))
        if (value === 0) continue
        fused.set(key, value)
        const base = reason.get(key) ?? null
        if (lexical !== undefined && base !== null) {
          const cosine = cosineOf(key)
          const floor = byKey.get(key)?.src === 'session' ? settings.sessionMinCosine : settings.minCosine
          fusedReason.set(key, cosine >= floor ? { ...base, why: { ...(base.why ?? {}), cosine: round(cosine) } } : base)
        } else if (semantic !== undefined) {
          fusedReason.set(key, { via: 'semantic', why: { cosine: round(cosineOf(key)) } })
        } else {
          fusedReason.set(key, { via: 'lexical' })
        }
      }
      fusedCache = { scores: fused, reason: fusedReason }
      return fusedCache
    }
    function cosineOf(key) {
      const value = sims.get(key)
      return typeof value === 'number' ? value : 0
    }

    const effective = useSemantic ? fuse() : { scores, reason }
    const ranked = [...effective.scores.entries()]
      .map(([key, score]) => ({ entry: byKey.get(key), score, ...(effective.reason.get(key) ?? { via: 'lexical' }) }))
      .filter(row => row.entry !== undefined)
      .sort((a, b) => b.score - a.score)

    const annotate = rows => rows.map(row => (
      row.src === 'session'
        ? { ...row, ownerBasis: sessionScopeInfo.basis, workspace: sessionScopeInfo.workspace }
        : row
    ))
    const scopeOut = {
      enabled: sessionScopeInfo.enabled === true,
      basis: sessionScopeInfo.basis,
      workspace: sessionScopeInfo.workspace,
      reason: sessionScopeInfo.reason,
      currentSession: sessionScopeInfo.currentSession,
      sessions: sessionScopeInfo.allowed,
    }
    if (!graph) {
      const page = diversify(groupSessions(ranked), settings).slice(0, limit)
      recordExposure(page)
      return {
        query,
        mode,
        total: ranked.length,
        expand: 0,
        sessionScope: scopeOut,
        results: annotate(page.map(row => withChunks(withHit(resultOf(row.entry, row.score, row.via, row.why, tokens), row.entry, tokens, since), row.chunks))),
      }
    }

    // Graph expansion reads only lexical seeds: a neighbour of a semantic-only
    // hit has no textual link to the query, so the two extensions would stack
    // two independent sources of drift (§6.5 keeps them separate on purpose).
    const seeds = ranked.filter(row => row.via !== 'semantic').slice(0, SEED_COUNT)
    const extras = expandGraph(seeds, entries).filter(row => !effective.scores.has(entryKey(row.entry)))
    const final = [...ranked, ...extras].sort((a, b) => b.score - a.score)
    const page = diversify(groupSessions(final), settings).slice(0, limit)
    recordExposure(page)
    return {
      query,
      mode,
      total: final.length,
      expand: 1,
      sessionScope: scopeOut,
      results: annotate(page.map(row => withChunks(withHit(resultOf(row.entry, row.score, row.via, row.why, tokens), row.entry, tokens, since), row.chunks))),
    }
  }

  /**
   * One full record behind a search hit, for the panel's expand view. The id is
   * only unique inside its own source (the log uses positional ids), so `src`
   * is required alongside it.
   */
  function open(input = {}) {
    const agentId = String(input.id ?? '')
    const src = SOURCES.includes(input.src) ? input.src : ''
    const entry = String(input.entry ?? '')
    if (src === '' || entry === '') return null
    const found = collect(agentId, src).find(item => item.id === entry)
    if (found === undefined) return null
    // An explicit open is the strongest "this was useful" signal we have, so it
    // counts fully (and may even pull the entry's decay forward).
    if (access !== null) access.record(entryKey(found), 'read')
    const entryOut = { id: found.id, src: found.src, at: found.at, title: found.title, text: found.text, tags: found.tags }
    if (typeof found.sessionId === 'string' && found.sessionId !== '') entryOut.sessionId = found.sessionId
    return entryOut
  }

  function writeState(state) {
    writeAtomic(statePath, `${JSON.stringify(state, null, 2)}\n`)
  }

  function readState() {
    try {
      return JSON.parse(fs.readFileSync(statePath, 'utf8'))
    } catch {
      return null
    }
  }

  /** Drop every cache and rebuild from disk, recording what was built. */
  async function reindex() {
    cache.clear()
    const sources = {}
    let total = 0
    const all = []
    for (const vault of store.state().vaults) {
      const journal = journalEntries(vault.id)
      const log = logEntries(vault.id)
      sources[`journal:${vault.id}`] = journal.length
      sources[`log:${vault.id}`] = log.length
      total += journal.length + log.length
      all.push(...journal, ...log)
    }
    const knowledge = knowledgeEntries().length
    sources.knowledge = knowledge
    total += knowledge
    // Reading every session is expensive and, by default, pointless: the mixed
    // index no longer contains conversation originals. Only the explicit
    // opt-in counts them (and even then they stay lexical — no session vectors).
    const settings = recallSettings()
    const sessions = transcripts !== null && settings.sessions === true ? sessionEntries('') : []
    sources.session = sessions.length
    total += sessions.length
    aliases.ensure()
    let semantic = null
    if (vectors !== null) {
      try {
        const built = await vectors.rebuild(all)
        lastVectorStamp = vectorCorpusStamp(recallSettings())
        semantic = { model: vectors.status().model, dim: built.dim, count: built.count, builtAt: built.builtAt }
      } catch (error) {
        semantic = { model: vectors.status().model, error: String(error?.message ?? error) }
      }
    }
    const state = {
      version: 1,
      builtAt: new Date().toISOString(),
      total,
      sources,
      aliases: aliases.read().length,
      expand: 1,
      transcripts: transcripts !== null,
      semantic,
    }
    writeState(state)
    return state
  }

  function state() {
    const persisted = readState()
    const cached = [...cache.entries()].map(([key, value]) => ({ key, entries: value.entries.length, size: value.size }))
    const settings = recallSettings()
    return {
      indexFile: statePath,
      aliasFile: aliases.file,
      expand: 1,
      aliases: aliases.read().length,
      transcripts: transcripts !== null,
      sessionsRoot: transcripts?.root ?? '',
      builtAt: persisted?.builtAt ?? '',
      total: persisted?.total ?? null,
      sources: persisted?.sources ?? {},
      cached,
      mode: settings.mode,
      // The panel edits these in place (§7.4/§7.5); reporting them keeps the UI
      // from carrying a second copy of the defaults. `sessions` is the
      // conversation-original switch (default false, 2026-12-02).
      settings: {
        heat: settings.heat,
        dedupe: settings.dedupe,
        mmr: settings.mmr,
        titleWeight: settings.titleWeight,
        sessions: settings.sessions === true,
        vectorSources: settings.vectorSources,
      },
      // What the isolation layer is doing right now: originals only enter the
      // mixed index when `settings.sessions` is on, always scoped by workspace.
      sessionScope: {
        enabled: settings.sessions === true,
        basis: 'workspace',
        vectors: false,
        transcripts: transcripts !== null,
      },
      semantic: semanticStatus(),
    }
  }

  let touchTimer = null
  /**
   * Vectorise soon, off the write path: writes stay instant and the embedding
   * runs once the agent falls quiet, so the next search usually finds the index
   * already warm and pays nothing for the new material.
   */
  function touch() {
    if (vectors === null) return
    if (touchTimer !== null) return
    touchTimer = setTimeout(() => {
      touchTimer = null
      syncVectors().catch(error => {
        embedderError = String(error?.message ?? error)
      })
    }, 1200)
    if (typeof touchTimer.unref === 'function') touchTimer.unref()
  }

  /** Load the local model ahead of the first search (called from plugin startup). */
  async function prepare() {
    const result = await warm()
    if (!result.ok) return result
    try {
      await syncVectors(true)
      return { ok: true, dim: result.dim, ...vectors.status() }
    } catch (error) {
      return { ok: false, error: String(error?.message ?? error) }
    }
  }

  /** The session's messages, or none when the parse fails. */
  function allMessagesOf(sessionId) {
    const reader = typeof transcripts.all === 'function' ? transcripts.all : null
    if (reader === null) return []
    try {
      return reader(sessionId)
    } catch {
      return []
    }
  }

  /** One readable line per user turn: a 2000-step session still scans as ~70 rows. */
  function sessionMap(sessionId) {
    const messages = allMessagesOf(sessionId)
    const turns = []
    let round = 0
    for (const message of messages) {
      if (message.role !== 'user') continue
      round += 1
      turns.push({
        round,
        seq: message.seq,
        at: message.at,
        text: String(message.text).slice(0, 160),
      })
    }
    const chars = messages.reduce((sum, message) => sum + String(message.text).length, 0)
    return { sessionId, turns, messages: messages.length, chars }
  }

  /** Full-text hits over the whole session, scored by matched terms. */
  function sessionFind(input) {
    const sessionId = String(input.sessionId ?? '')
    const query = String(input.query ?? '').trim()
    const limit = Math.max(1, Math.min(50, Number.isFinite(input.limit) ? Math.trunc(input.limit) : 40))
    if (query === '') return { sessionId, query, total: 0, turns: 0, results: [] }
    const tokens = tokenize(query)
    const messages = allMessagesOf(sessionId)
    const results = []
    let round = 0
    for (const message of messages) {
      if (message.role === 'user') round += 1
      const body = String(message.text).toLowerCase()
      let score = 0
      for (const token of tokens) if (token !== '' && body.includes(token)) score += 1
      if (score === 0) continue
      results.push({
        seq: message.seq,
        round,
        role: message.role,
        at: message.at,
        score,
        text: String(message.text).slice(0, 800),
      })
    }
    results.sort((a, b) => b.score - a.score || b.seq - a.seq)
    return {
      sessionId,
      query,
      total: results.length,
      turns: round,
      results: results.slice(0, limit),
    }
  }

  /** The session's raw event ledger, read-only. */
  function sessionLedger(sessionId) {
    const reader = typeof transcripts.ledger === 'function' ? transcripts.ledger : null
    if (reader === null) return { sessionId, available: false, records: 0, types: [], compactions: [] }
    try {
      return reader(sessionId)
    } catch {
      return { sessionId, available: false, records: 0, types: [], compactions: [] }
    }
  }

  return {
    search,
    reloadModel,
    open,
    sessions,
    sessionMap,
    sessionFind,
    sessionLedger,
    messages: messagesOf,
    aliases: aliasTable,
    aliasSet,
    aliasRemove,
    reindex,
    state,
    prepare,
    touch,
    forgetSession,
    SOURCES,
  }
}
