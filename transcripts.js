// Conversation transcripts as a recall source (2.0.0-alpha.4).
// DSH appends one zstd frame per record to <sessions>/<workspace>/<session>/session.v4.jsonl.zstd.
// We only index sessions the vault already knows about (handoff checkpoints + current bindings),
// keep the user/assistant text (never tool results or reasoning), redact secrets, and cap volume.

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { zstdDecompressSync } from 'node:zlib'

import { readFrameParts } from './zstd-frames.mjs'
import { assertSessionId, isSafeSessionId, safeChild } from './safe-path.js'

export const SESSION_FILE = 'session.v4.jsonl.zstd'
export const MAX_CHARS = 12000
const HEAD_CHARS = 2000
// Small blocks are deliberate: the vector layer re-cuts every entry into ~420
// character rows, and a block whose content changes (the open tail block does,
// on every turn) re-embeds all of its rows. 1200 keeps one turn's re-embed to
// ~3 rows instead of ~18, while still being a readable snippet.
const CHUNK_CHARS = 1200

/**
 * Decompression bounds. Measured on this vault: the largest session is 13.2 MB
 * compressed and 41.1 MB decompressed (22 515 records), so the transcript layer
 * runs a 48 MB ceiling — below any plausible bomb, above every real session
 * here. `zstd-frames` keeps the 32 MB generic default; this module raises it
 * because truncating the tail of a real conversation would cost recall. The
 * file ceiling stops us from reading a hostile file at all.
 */
export const MAX_FILE_BYTES = 64 * 1024 * 1024
export const MAX_DECOMPRESSED_BYTES = 48 * 1024 * 1024
/** Bounded parse cache: sessions are big, so keep a handful and a total budget. */
const CACHE_SESSIONS = 6
const CACHE_CHARS = 24_000_000

const SECRETS = [
  [/\bsk-[A-Za-z0-9]{16,}\b/g, '[redacted-key]'],
  [/\bghp_[A-Za-z0-9]{20,}\b/g, '[redacted-token]'],
  [/\bgh[pousr]_[A-Za-z0-9]{20,}\b/g, '[redacted-token]'],
  [/\bgithub_pat_[A-Za-z0-9_]{20,}\b/g, '[redacted-token]'],
  [/\bxox[abprs]-[A-Za-z0-9-]{10,}\b/g, '[redacted-token]'],
  [/\bAKIA[0-9A-Z]{16}\b/g, '[redacted-key]'],
  [/\bBearer\s+[A-Za-z0-9._~+/=-]{16,}/gi, 'Bearer [redacted]'],
  [/((?:api[_-]?key|secret|passw(?:or)?d|access[_-]?token)\s*[:=]\s*['"]?)[^\s'"]{8,}/gi, '$1[redacted]'],
]

/** Mask credentials that would otherwise be duplicated into the index (and the panel). */
export function redact(text) {
  let out = text
  for (const [pattern, replacement] of SECRETS) out = out.replace(pattern, replacement)
  return out
}

function statOf(file) {
  try {
    const stat = fs.statSync(file)
    return { size: stat.size, mtimeMs: stat.mtimeMs }
  } catch {
    return null
  }
}

/**
 * Read one session file with the decompression ceiling enforced per frame.
 * Returns the records plus everything a caller needs to report a partial read:
 * `truncated` + `reason` + `tail` (source bytes left) + `badLines`.
 */
export function readDetailed(file, options = {}) {
  const maxFileBytes = Number(options.maxFileBytes ?? MAX_FILE_BYTES)
  const maxOutputLength = Number(options.maxOutputLength ?? MAX_DECOMPRESSED_BYTES)
  const stat = statOf(file)
  if (stat === null) {
    return { records: [], truncated: false, reason: 'missing', frames: 0, bytes: 0, tail: 0, badLines: 0, textLength: 0 }
  }
  if (Number.isFinite(maxFileBytes) && maxFileBytes > 0 && stat.size > maxFileBytes) {
    return { records: [], truncated: true, reason: 'file-too-large', frames: 0, bytes: 0, tail: stat.size, badLines: 0, textLength: 0 }
  }
  let buf
  try {
    buf = fs.readFileSync(file)
  } catch {
    return { records: [], truncated: true, reason: 'read-error', frames: 0, bytes: 0, tail: stat.size, badLines: 0, textLength: 0 }
  }
  const detail = readFrameParts(
    buf,
    (chunk, limit) => zstdDecompressSync(chunk, { maxOutputLength: limit }),
    { maxOutputLength },
  )
  const text = detail.output.toString('utf8')
  const records = []
  let badLines = 0
  for (const line of text.split('\n')) {
    if (line.trim() === '') continue
    try {
      records.push(JSON.parse(line))
    } catch {
      // The host appends while we read: a torn tail is expected, a damaged
      // middle is not — both are counted so the caller can say so.
      badLines += 1
    }
  }
  return {
    records,
    truncated: detail.truncated,
    reason: detail.reason,
    frames: detail.frames,
    bytes: detail.bytes,
    tail: detail.tail,
    badLines,
    textLength: text.length,
  }
}

/** Read one record list; tolerates truncated tails from a session that is still being written. */
export function readRecords(file, options = {}) {
  return readDetailed(file, options).records
}

function messageText(content) {
  if (!Array.isArray(content)) return ''
  return content
    .filter(part => part && part.type === 'text' && typeof part.text === 'string')
    .map(part => part.text.trim())
    .filter(Boolean)
    .join('\n')
}

/** User/assistant messages of one record list, already redacted and noise-free. */
function messagesFrom(records) {
  const messages = []
  for (const record of records) {
    let role = ''
    let text = ''
    if (record.type === 'user/message') {
      role = 'user'
      text = messageText(record.data?.content)
    } else if (record.type === 'assistant/message') {
      role = 'assistant'
      text = messageText(record.data?.message?.content)
    } else {
      continue
    }
    if (text === '') continue
    const time = typeof record.time === 'number' ? record.time : 0
    messages.push({
      seq: typeof record.seq === 'number' ? record.seq : 0,
      role,
      at: time ? new Date(time).toISOString() : '',
      text: redact(text),
    })
  }
  return messages
}

function extract(records, sessionId, detail, messages = messagesFrom(records)) {
  let cwd = ''
  let title = ''
  let at = ''
  let toolCalls = 0
  for (const record of records) {
    if (record.type === 'session') {
      cwd = typeof record.data?.cwd === 'string' ? record.data.cwd : record.cwd ?? ''
      continue
    }
    if (record.type === 'session/title') {
      if (record.data?.title) title = String(record.data.title)
      continue
    }
    if (record.type === 'tool/call') toolCalls += 1
  }
  // The timestamp of a conversation is its last text-bearing message, not the
  // last record (a title/compaction event arrives after the final message).
  if (messages.length > 0 && messages[messages.length - 1].at !== '') {
    at = Date.parse(messages[messages.length - 1].at)
  }
  const kept = trimMessages(messages)
  const lines = kept.messages.map(message => `${message.role === 'user' ? '用户' : '助手'}：${message.text}`)
  let body = lines.join('\n')
  if (kept.truncated) body = `${lines.slice(0, kept.headCount).join('\n')}\n……\n${lines.slice(kept.headCount).join('\n')}`
  const firstUser = lines.find(line => line.startsWith('用户：')) ?? ''
  const entry = {
    sessionId,
    cwd,
    title: title || firstUser.slice(0, 60).replace(/^用户：/, '') || sessionId,
    at: at ? new Date(at).toISOString() : '',
    text: body,
    toolCalls,
    messages: kept.messages,
    // `truncated` is the character-budget trim; `readTruncated` is the file
    // itself: a torn/garbage frame, a cap hit, or a file too large to read.
    truncated: kept.truncated,
    readTruncated: detail?.truncated === true,
    readIssue: detail?.reason ?? '',
    droppedBytes: detail?.tail ?? 0,
    badLines: detail?.badLines ?? 0,
    frames: detail?.frames ?? 0,
  }
  return entry
}

/**
 * Keep the head (the task) and the tail (where the work ended) inside the
 * character budget; the middle is dropped. The kept message list is what a hit
 * points at, so it must be the same subset the body is built from.
 */
function trimMessages(messages) {
  let total = 0
  for (const message of messages) total += message.text.length + 6
  if (total <= MAX_CHARS) return { messages, truncated: false, headCount: messages.length }
  const head = []
  let used = 0
  for (const message of messages) {
    const cost = message.text.length + 6
    if (used + cost > HEAD_CHARS) break
    head.push(message)
    used += cost
  }
  const tail = []
  const limit = MAX_CHARS - HEAD_CHARS - 8
  used = 0
  for (let index = messages.length - 1; index >= head.length; index -= 1) {
    const message = messages[index]
    const cost = message.text.length + 6
    if (used + cost > limit) break
    tail.unshift(message)
    used += cost
  }
  return { messages: [...head, ...tail], truncated: true, headCount: head.length }
}

function claimOwner(map, sessionId, agentId) {
  if (typeof sessionId !== 'string' || sessionId === '') return
  if (typeof agentId !== 'string' || agentId === '') return
  if (!map.has(sessionId)) map.set(sessionId, new Set())
  map.get(sessionId).add(agentId)
}

/**
 * @param {{rootDir: string, store: {listBindings: () => {sessionId: string}[]},
 *          sessionsRoot?: string, exclude?: Function,
 *          maxFileBytes?: number, maxOutputLength?: number,
 *          maxCachedSessions?: number, maxCachedChars?: number,
 *          warn?: (sessionId: string, issue: string, detail: object) => void}} options
 */
export function createTranscripts({
  rootDir,
  store,
  sessionsRoot,
  exclude,
  maxFileBytes = MAX_FILE_BYTES,
  maxOutputLength = MAX_DECOMPRESSED_BYTES,
  maxCachedSessions = CACHE_SESSIONS,
  maxCachedChars = CACHE_CHARS,
  warn,
} = {}) {
  const dir = typeof sessionsRoot === 'string' && sessionsRoot !== '' ? sessionsRoot : path.join(os.homedir(), '.dsh', 'sessions')
  const excluded = () => {
    let list = []
    try {
      list = typeof exclude === 'function' ? exclude() : exclude ?? []
    } catch {
      list = []
    }
    return new Set(Array.isArray(list) ? list.filter(item => typeof item === 'string' && item !== '') : [])
  }
  const warnSink = typeof warn === 'function' ? warn : null
  const warned = new Set()
  const warnOnce = (sessionId, stamp, detail) => {
    if (warnSink === null) return
    const key = `${sessionId}:${stamp}`
    if (warned.has(key)) return
    warned.add(key)
    if (warned.size > 200) warned.delete(warned.values().next().value)
    try {
      warnSink(sessionId, detail.reason || 'truncated', detail)
    } catch {
      /* a reporting callback must not break the read path */
    }
  }

  // ── owner discovery: read the journal/checkpoint files only when one changes ──
  let ownersCache = { stamp: null, map: new Map() }
  function ownerFiles() {
    const files = []
    const parts = []
    for (const sub of ['journal', 'checkpoints']) {
      const target = path.join(rootDir, sub)
      let rows = []
      try {
        rows = fs.readdirSync(target, { withFileTypes: true }).filter(row => row.isFile() && row.name.endsWith('.jsonl'))
      } catch {
        parts.push(`${sub}:-`)
        continue
      }
      for (const row of rows) {
        const file = path.join(target, row.name)
        const stat = statOf(file)
        parts.push(`${sub}/${row.name}:${stat ? `${stat.size}:${stat.mtimeMs}` : '-'}`)
        if (stat !== null) files.push({ owner: row.name.replace(/\.jsonl$/, ''), file })
      }
    }
    return { stamp: parts.join('|'), files }
  }
  function owners() {
    const { stamp, files } = ownerFiles()
    if (stamp !== ownersCache.stamp) {
      const map = new Map()
      for (const { owner, file } of files) {
        let raw = ''
        try {
          raw = fs.readFileSync(file, 'utf8')
        } catch {
          continue
        }
        for (const line of raw.split('\n')) {
          if (line.trim() === '') continue
          try {
            claimOwner(map, JSON.parse(line)?.meta?.sessionId, owner)
          } catch {
            // ignore a broken line
          }
        }
      }
      ownersCache = { stamp, map }
    }
    // Bindings change without touching the files, so merge them on every call.
    const merged = new Map([...ownersCache.map].map(([sessionId, agents]) => [sessionId, new Set(agents)]))
    for (const binding of store.listBindings()) claimOwner(merged, binding?.sessionId, binding?.agentId)
    return merged
  }
  function known() {
    return new Set(owners().keys())
  }

  // ── session id → file: one directory walk per change, not per lookup ───────
  let locateCache = { stamp: null, map: new Map() }
  function sessionsListing() {
    let workspaces = []
    try {
      workspaces = fs.readdirSync(dir, { withFileTypes: true }).filter(row => row.isDirectory())
    } catch {
      return { stamp: 'missing', workspaces: [] }
    }
    const parts = []
    for (const workspace of workspaces) {
      const stat = statOf(path.join(dir, workspace.name))
      parts.push(`${workspace.name}:${stat ? stat.mtimeMs : '-'}`)
    }
    return { stamp: parts.join('|'), workspaces: workspaces.map(row => row.name) }
  }
  function locateMap() {
    const { stamp, workspaces } = sessionsListing()
    if (stamp === locateCache.stamp) return locateCache.map
    const map = new Map()
    for (const workspace of workspaces) {
      let rows = []
      try {
        rows = fs.readdirSync(path.join(dir, workspace), { withFileTypes: true }).filter(row => row.isDirectory())
      } catch {
        continue
      }
      for (const row of rows) {
        if (!isSafeSessionId(row.name)) continue
        let file
        try {
          file = safeChild(dir, workspace, row.name, SESSION_FILE)
        } catch {
          continue
        }
        if (fs.existsSync(file)) map.set(row.name, file)
      }
    }
    locateCache = { stamp, map }
    return map
  }
  /** Unknown/invalid ids resolve to '' — never to a path outside `dir`. */
  function locate(sessionId) {
    let key
    try {
      key = assertSessionId(sessionId)
    } catch {
      return ''
    }
    return locateMap().get(key) ?? ''
  }

  // ── one bounded parse cache: entry and messages come from the same read ────
  const parseCache = new Map()
  let parseChars = 0
  function dropRow(sessionId) {
    const row = parseCache.get(sessionId)
    if (row === undefined) return
    parseCache.delete(sessionId)
    parseChars -= row.chars
  }
  function rememberRow(sessionId, row) {
    dropRow(sessionId)
    parseCache.set(sessionId, row)
    parseChars += row.chars
    while (parseCache.size > maxCachedSessions || (parseChars > maxCachedChars && parseCache.size > 1)) {
      dropRow(parseCache.keys().next().value)
    }
  }
  function parse(sessionId) {
    const file = locate(sessionId)
    if (file === '') return null
    const stat = statOf(file)
    if (stat === null) return null
    const stamp = `${stat.size}:${stat.mtimeMs}`
    const cached = parseCache.get(sessionId)
    if (cached !== undefined && cached.stamp === stamp) {
      // LRU touch: move to the tail so a hot session survives eviction.
      parseCache.delete(sessionId)
      parseCache.set(sessionId, cached)
      return cached
    }
    const detail = readDetailed(file, { maxFileBytes, maxOutputLength })
    const messages = messagesFrom(detail.records)
    let entry = null
    try {
      entry = extract(detail.records, sessionId, detail, messages)
      if (entry.text.trim() === '') entry = null
    } catch {
      entry = null
    }
    const row = {
      stamp,
      entry,
      messages,
      chars: messages.reduce((sum, message) => sum + message.text.length, 0),
      // Keep only the read verdict, not the parsed records: the records are a
      // transient duplicate of `messages` and would double the cache footprint.
      detail: {
        truncated: detail.truncated,
        reason: detail.reason,
        tail: detail.tail,
        badLines: detail.badLines,
        frames: detail.frames,
      },
    }
    rememberRow(sessionId, row)
    if (detail.truncated || detail.badLines > 0) warnOnce(sessionId, stamp, detail)
    return row
  }
  function entryOf(sessionId) {
    return parse(sessionId)?.entry ?? null
  }
  function allOf(sessionId) {
    return parse(sessionId)?.messages ?? []
  }

  /** Every readable session of this agent, with its indexed state, for the panel list. */
  function list(agentId = '') {
    const skip = excluded()
    const out = []
    for (const [sessionId, agents] of owners()) {
      if (agentId !== '' && !agents.has(agentId)) continue
      const row = parse(sessionId)
      if (row === null) continue
      const entry = row.entry
      if (entry === null) {
        // A file we refused to read (too large, unreadable) still belongs in the
        // list as "present, not readable" instead of vanishing from the panel.
        if (row.detail?.truncated) {
          out.push({
            sessionId,
            title: sessionId,
            at: '',
            cwd: '',
            chars: 0,
            toolCalls: 0,
            included: !skip.has(sessionId),
            truncated: true,
            droppedBytes: row.detail.tail,
            badLines: row.detail.badLines,
            reason: row.detail.reason,
          })
        }
        continue
      }
      out.push({
        sessionId: entry.sessionId,
        title: entry.title,
        at: entry.at,
        cwd: entry.cwd,
        chars: entry.text.length,
        toolCalls: entry.toolCalls,
        included: !skip.has(sessionId),
        // A partial read is a property of the conversation, not of the search:
        // the panel must be able to say "the tail of this file is unreadable".
        truncated: entry.readTruncated,
        droppedBytes: entry.droppedBytes,
        badLines: entry.badLines,
      })
    }
    return out.sort((a, b) => String(b.at).localeCompare(String(a.at)))
  }

  /**
   * One session becomes several entries, one per ~6k characters of messages.
   *
   * A single trimmed entry per session made the middle of a long conversation
   * invisible to recall (this session: 203k chars, only 5% indexed), and the
   * whole point of keeping the log is being able to search it later.
   */
  // Injected context is not conversation: the runtime snapshot, the folded-span
  // notices and pointer stubs left by the removed early-compaction feature (kept
  // here only so legacy sessions still read cleanly), and the memory block all
  // arrive as user messages. Indexing them teaches recall to match on boilerplate
  // that says nothing about what was actually discussed.
  const NOISE = [
    'Current runtime context',
    'Time sampled while preparing turn',
    'Browser time zone for this request',
    '<agent_memory',
    '【已折叠】',
    '#am-',
    'The user loaded this memory into the session',
    '<compact',
  ]

  function isNoise(text) {
    const head = String(text ?? '').slice(0, 400)
    return NOISE.some(marker => head.includes(marker))
  }

  function chunkEntries(entry, messages) {
    messages = messages.filter(message => !isNoise(message.text))
    if (messages.length === 0) {
      return [{
        id: entry.sessionId,
        src: 'session',
        at: entry.at,
        title: entry.title,
        tags: [],
        text: entry.text,
        sessionId: entry.sessionId,
        cwd: entry.cwd,
        round: 0,
        span: messageSpan(entry.sessionId),
      }]
    }
    const chunks = []
    let bucket = []
    let chars = 0
    let round = 0
    const flush = () => {
      if (bucket.length === 0) return
      const first = bucket[0]
      const last = bucket[bucket.length - 1]
      chunks.push({
        id: `${entry.sessionId}#${first.seq}`,
        src: 'session',
        at: last.at,
        title: entry.title,
        tags: [],
        text: bucket.map(message => `${message.role === 'user' ? '用户' : '助手'}：${message.text}`).join(String.fromCharCode(10)),
        sessionId: entry.sessionId,
        cwd: entry.cwd,
        round: first.round,
        span: [first.seq, last.seq],
      })
      bucket = []
      chars = 0
    }
    for (const message of messages) {
      if (message.role === 'user') round += 1
      bucket.push({ seq: message.seq, role: message.role, at: message.at, text: message.text, round })
      chars += message.text.length + 6
      if (chars >= CHUNK_CHARS) flush()
    }
    flush()
    return chunks
  }

  function messageSpan(sessionId) {
    const messages = allOf(sessionId)
    if (messages.length === 0) return []
    return [messages[0].seq, messages[messages.length - 1].seq]
  }

  /** Recall entries for the sessions this agent owns (`''` = every agent, for reindex). */
  function entries(agentId = '') {
    const skip = excluded()
    const out = []
    for (const [sessionId, agents] of owners()) {
      if (agentId !== '' && !agents.has(agentId)) continue
      if (skip.has(sessionId)) continue
      const row = parse(sessionId)
      if (row === null || row.entry === null) continue
      out.push(...chunkEntries(row.entry, row.messages))
    }
    return out
  }

  /** Every message of one session, so a chunk hit can point at any of them. */
  function messagesOf(sessionId) {
    return allOf(sessionId)
  }

  /** One session as a single trimmed entry (panel detail, not recall). */
  function get(sessionId) {
    const entry = entryOf(sessionId)
    if (entry === null) return null
    return {
      id: entry.sessionId,
      src: 'session',
      at: entry.at,
      title: entry.title,
      text: entry.text,
      sessionId: entry.sessionId,
      cwd: entry.cwd,
      truncated: entry.readTruncated,
      droppedBytes: entry.droppedBytes,
    }
  }

  /**
   * Every user/assistant message of one session, untrimmed. The reader view
   * searches the whole conversation, so it cannot reuse the 12k recall excerpt.
   */
  function all(sessionId) {
    return allOf(sessionId)
  }

  /**
   * Read-only event ledger of one session: the record-type histogram plus any
   * compaction/summary records. Nothing is intercepted or rewritten — this is
   * what "accounting before takeover" needs to look at.
   */
  function ledger(sessionId) {
    const empty = {
      sessionId,
      available: false,
      records: 0,
      types: [],
      compactions: [],
      runs: [],
      truncated: false,
      droppedBytes: 0,
      badLines: 0,
      stats: { attempts: 0, ok: 0, failed: 0, refused: 0, prunedCount: 0, prunedTokens: 0, prunedMax: 0, summaryChars: 0, peakRequestTokens: 0 },
    }
    const file = locate(sessionId)
    if (file === '') return empty
    const detail = readDetailed(file, { maxFileBytes, maxOutputLength })
    const records = detail.records
    const counts = new Map()
    const compactions = []
    const runs = new Map()
    let prunedCount = 0
    let prunedTokens = 0
    let prunedMax = 0
    let peakRequestTokens = 0
    for (const record of records) {
      const type = typeof record.type === 'string' && record.type !== '' ? record.type : 'unknown'
      counts.set(type, (counts.get(type) ?? 0) + 1)
      if (!type.includes('compact') && !type.includes('summar')) continue
      const at = typeof record.time === 'number' ? new Date(record.time).toISOString() : ''
      const data = record.data ?? {}
      compactions.push({
        seq: typeof record.seq === 'number' ? record.seq : 0,
        at,
        type,
        preview: JSON.stringify(data).slice(0, 400),
      })
      if (type === 'compaction/prune') {
        const tokens = typeof data.shadowedTokenCount === 'number' ? data.shadowedTokenCount : 0
        prunedCount += 1
        prunedTokens += tokens
        prunedMax = Math.max(prunedMax, tokens)
        continue
      }
      const id = typeof data.compactionId === 'string' ? data.compactionId : ''
      if (id === '') continue
      if (!runs.has(id)) runs.set(id, { compactionId: id, turn: 0, startedAt: '', endedAt: '', durationMs: 0, ok: null, reason: '', summaryChars: 0 })
      const run = runs.get(id)
      if (type === 'compaction/start') {
        run.startedAt = at
        if (typeof data.turn === 'number') run.turn = data.turn
      } else if (type === 'compaction/end') {
        run.endedAt = at
        run.ok = typeof data.error === 'string' && data.error !== '' ? false : true
        if (run.ok === false) {
          const message = data.error
          run.reason = message.includes('refused by billion-context') ? 'refused-by-proxy' : message.slice(0, 200)
          for (const match of message.matchAll(/(\d{5,})/g)) {
            const tokens = Number(match[1])
            if (tokens > peakRequestTokens) peakRequestTokens = tokens
          }
        }
      } else if (type === 'compaction/summary') {
        const parts = Array.isArray(data.summary) ? data.summary : []
        run.summaryChars = parts.reduce((sum, part) => sum + (typeof part?.text === 'string' ? part.text.length : 0), 0)
      }
    }
    const ordered = [...runs.values()].sort((a, b) => String(a.startedAt).localeCompare(String(b.startedAt)))
    for (const run of ordered) {
      if (run.startedAt !== '' && run.endedAt !== '') run.durationMs = Math.max(0, Date.parse(run.endedAt) - Date.parse(run.startedAt))
    }
    const stats = {
      attempts: ordered.length,
      ok: ordered.filter(run => run.ok === true).length,
      failed: ordered.filter(run => run.ok === false).length,
      refused: ordered.filter(run => run.reason === 'refused-by-proxy').length,
      prunedCount,
      prunedTokens,
      prunedMax,
      summaryChars: ordered.reduce((sum, run) => sum + run.summaryChars, 0),
      peakRequestTokens,
    }
    const types = [...counts.entries()]
      .map(([type, count]) => ({ type, count }))
      .sort((a, b) => b.count - a.count)
    return {
      sessionId,
      available: true,
      records: records.length,
      types,
      compactions,
      runs: ordered,
      stats,
      truncated: detail.truncated,
      droppedBytes: detail.tail,
      badLines: detail.badLines,
    }
  }

  return {
    root: dir,
    known,
    owners,
    entries,
    list,
    messagesOf,
    all,
    ledger,
    get,
    read: entryOf,
    /** Cache bound (sessions/chars) for tests and the diagnostics panel. */
    cacheStats: () => ({ sessions: parseCache.size, chars: parseChars }),
  }
}
