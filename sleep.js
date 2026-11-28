// Voluntary early compaction ("sleep").
//
// The host already compacts on its own, but only when the request is close to the
// window — by then generation quality has already degraded for several turns, and
// a session that overshoots far enough cannot even be summarised (that is exactly
// how this conversation once reached 1.9M tokens against a 1M window).
//
// This module does not replace the host implementation. It watches the token
// meter at turn boundaries and asks the public `compaction` service for a
// balanced reduction earlier than the host would. Every attempt is accounted to
// index/compaction.jsonl so the threshold can be tuned against real data.

import fs from 'node:fs'
import { createHash, randomUUID } from 'node:crypto'
import path from 'node:path'

export const SLEEP_DEFAULTS = Object.freeze({
  enabled: false,
  // Hard threshold: ask the host for its own balanced reduction.
  triggerTokens: 400000,
  // Target size of one tail slice, and how much recent work never to touch.
  // Bigger slices amortise the cache re-pay: at 20k a fold freed ~3k of what
  // the model actually reads and cost ~1k of cache miss, a wash within a turn.
  chunkTokens: 60000,
  keepRecent: 8,
  // Below this a fold costs more (one summary call + a cache re-pay) than it
  // saves, so small slices wait for the next idle.
  minFoldTokens: 5000,
  // How many tokens a slice must actually free, after calibration. Measured
  // 2026-11-05 over 297 folds: median saving 2.7k, p75 3.8k, and 60% of folds
  // fell under 3k — the gate is what removed those. Every fold also re-bills
  // the tail after the stub (~540 uncached tokens at the median), so the bar
  // cannot go near zero; and it must not go far above the median or folding
  // stops happening at all.
  minSavedTokens: 3000,
  // What the folded span is replaced with. 'silent' leaves a zero-width marker
  // so the model sees a shorter conversation instead of a wall of notices, and
  // folds are archived so `agent_recall` can still reach the原文.
  stubStyle: 'digest',
  // 'host' asks the compaction service (unreachable from a profile plugin);
  // 'shelve' archives the slice into the agent's journal and replaces it with
  // a pointer stub, which needs no service and cannot fail on size.
  mode: 'host',
  // One idle can fold several slices: a single 30k slice cannot keep up with a
  // session that grows faster than the cooldown.
  maxSlices: 3,
  // Above the hard threshold one slice should be BIG: many small slices cannot
  // catch up with a session that keeps growing, and the cache is lost anyway.
  bigChunkTokens: 200000,
  // Continuous mode: fold on every idle until the session is back under this
  // many tokens, instead of waiting for the soft threshold to be crossed.
  // 0 disables it. This is what keeps a long session from ever approaching the
  // window — the folds are small and near the tail, so the cache survives.
  keepUnder: 0,
  // Fold on every idle with no size target at all: whatever is past the
  // recent-working-set window gets archived, so the context never accumulates
  // between turns. `keepRecent` is the only thing that stays in the window.
  foldEveryTurn: false,
  // When the host compaction service is unreachable (it lives in the preset's
  // isolate scope), fall back to memory-backed slices instead of doing nothing.
  fallbackShelve: true,
  cooldownMs: 10 * 60 * 1000,
})

/** The compaction service is asked for `context-overflow`: the documented way to
 *  request a useful balanced reduction below the implementation's own threshold. */
export const SLEEP_TRIGGER = 'context-overflow'

export function createSleep({
  ctx,
  store,
  journals,
  measureTokens,
  recordError = () => {},
  // The log is append-only: rotate before it gets large enough to make the
  // panel's `state()` (which reads its tail every 5 s) expensive.
  rotateBytes = 5 * 1024 * 1024,
  // Same (session, reason) skip rows inside this window merge into a count.
  skipMergeMs = 10 * 60 * 1000,
  // Three entry points (pre-step, idle, turn/end) schedule the same pass; one
  // timer per session keeps a burst of them down to a single attempt.
  debounceMs = 500,
}) {
  const logFile = path.join(store.root, 'index', 'compaction.jsonl')
  const inFlight = new Set()
  const lastAttempt = new Map()
  const lastProbe = new Map()
  /** Tail window for `history()`: never parse the whole log to read its end. */
  const TAIL_BYTES = 256 * 1024
  /** Merged skip rows, keyed by `${sessionId}\0${why}`. */
  const skipMemo = new Map()
  /** One debounced pass per session, shared by all three entry points. */
  const queued = new Map()
  /** When each session's last queued pass actually ran (debounce floor). */
  const lastPassAt = new Map()

  function settings() {
    let raw = {}
    try {
      const all = store.settings()
      if (all && typeof all.sleep === 'object' && all.sleep !== null) raw = all.sleep
    } catch {
      raw = {}
    }
    const trigger = Number(raw.triggerTokens)
    const cooldown = Number(raw.cooldownMs)
    const chunk = Number(raw.chunkTokens)
    const keep = Number(raw.keepRecent)
    const under = Number(raw.keepUnder)
    const minFold = Number(raw.minFoldTokens)
    const minSaved = Number(raw.minSavedTokens)
    const maxSlices = Number(raw.maxSlices)
    const bigChunk = Number(raw.bigChunkTokens)
    return {
      enabled: raw.enabled === true,
      debug: raw.debug === true,
      triggerTokens: Number.isFinite(trigger) && trigger > 0 ? Math.trunc(trigger) : SLEEP_DEFAULTS.triggerTokens,
      chunkTokens: Number.isFinite(chunk) && chunk >= 2000 ? Math.trunc(chunk) : SLEEP_DEFAULTS.chunkTokens,
      keepRecent: Number.isFinite(keep) && keep >= 2 ? Math.trunc(keep) : SLEEP_DEFAULTS.keepRecent,
      keepUnder: Number.isFinite(under) && under > 0 ? Math.trunc(under) : SLEEP_DEFAULTS.keepUnder,
      foldEveryTurn: raw.foldEveryTurn === true,
      minFoldTokens: Number.isFinite(minFold) && minFold > 0 ? Math.trunc(minFold) : SLEEP_DEFAULTS.minFoldTokens,
      minSavedTokens: Number.isFinite(minSaved) && minSaved >= 0 ? Math.trunc(minSaved) : SLEEP_DEFAULTS.minSavedTokens,
      mode: raw.mode === 'shelve' ? 'shelve' : raw.mode === 'host' ? 'host' : SLEEP_DEFAULTS.mode,
      stubStyle: ['full', 'compact', 'digest', 'silent'].includes(raw.stubStyle) ? raw.stubStyle : SLEEP_DEFAULTS.stubStyle,
      maxSlices: Number.isFinite(maxSlices) && maxSlices >= 1 ? Math.min(Math.trunc(maxSlices), 8) : SLEEP_DEFAULTS.maxSlices,
      bigChunkTokens: Number.isFinite(bigChunk) && bigChunk >= 5000 ? Math.trunc(bigChunk) : SLEEP_DEFAULTS.bigChunkTokens,
      fallbackShelve: raw.fallbackShelve !== false,
      cooldownMs: Number.isFinite(cooldown) && cooldown >= 0 ? Math.trunc(cooldown) : SLEEP_DEFAULTS.cooldownMs,
    }
  }

  /** Keep one previous generation: `compaction.jsonl.1`, then start fresh. */
  function rotateLog(nextBytes) {
    if (!Number.isFinite(rotateBytes) || rotateBytes <= 0) return
    try {
      // Stat on every row: another process may be appending too, and a cached
      // size would drift away from the file on disk.
      const size = fs.statSync(logFile).size
      if (size === 0 || size + nextBytes <= rotateBytes) return
      const rotated = `${logFile}.1`
      try {
        fs.rmSync(rotated, { force: true })
      } catch {
        /* keep going: the append is what matters */
      }
      try {
        fs.renameSync(logFile, rotated)
      } catch {
        /* another process may hold it; appending still works */
      }
    } catch {
      /* rotation is best effort and must never break accounting */
    }
  }

  function record(entry) {
    try {
      // "Nothing to do" used to be 98.5% of the log: one line per session per
      // sweep. Count repeats inside the window instead, and let the next real
      // row carry how many were folded away.
      if (entry.kind === 'skip' && skipMergeMs > 0) {
        const key = `${String(entry.sessionId ?? '')}\u0000${String(entry.why ?? '')}`
        const now = Date.now()
        const seen = skipMemo.get(key)
        if (seen !== undefined && now - seen.at < skipMergeMs) {
          seen.count += 1
          return false
        }
        if (seen !== undefined && seen.count > 0) entry = { ...entry, suppressed: seen.count }
        skipMemo.set(key, { at: now, count: 0 })
      }
      const line = `${JSON.stringify(entry)}\n`
      const bytes = Buffer.byteLength(line)
      fs.mkdirSync(path.dirname(logFile), { recursive: true })
      rotateLog(bytes)
      fs.appendFileSync(logFile, line)
      return true
    } catch (error) {
      recordError(store, 'sleep/record', error)
      return false
    }
  }

  /**
   * Where the last fold started, per session. bili sweeps orphans only at or
   * after this mark ("cache-neutrally") because rewriting anything before it
   * re-bills the still-cached prefix; we use the same rule to pick slices.
   */
  function watermarkFile() {
    return path.join(store.root, 'index', 'sleep.json')
  }

  function readState() {
    try {
      const parsed = JSON.parse(fs.readFileSync(watermarkFile(), 'utf8'))
      return parsed !== null && typeof parsed === 'object' ? parsed : {}
    } catch {
      return {}
    }
  }

  function writeState(patch) {
    try {
      const next = { version: 1, ...readState(), ...patch }
      fs.mkdirSync(path.dirname(watermarkFile()), { recursive: true })
      // The pid keeps two host processes from renaming each other's temp file
      // (store.js/journal.js already do this; sleep was the only omission).
      const tmp = `${watermarkFile()}.${process.pid}.tmp`
      fs.writeFileSync(tmp, JSON.stringify(next, null, 2))
      fs.renameSync(tmp, watermarkFile())
      return true
    } catch (error) {
      recordError(store, 'sleep/watermark', error)
      return false
    }
  }

  function watermarks() {
    const table = readState().foldStartSeq
    return table !== null && typeof table === 'object' ? table : {}
  }

  /** Stamps of every fold this profile committed, newest last. */
  function shelvedStamps() {
    const list = readState().shelved
    return Array.isArray(list) ? list.filter(item => typeof item === 'string') : []
  }

  function markShelved(stamp) {
    const list = shelvedStamps().filter(item => item !== stamp)
    list.push(stamp)
    writeState({ shelved: list.slice(-400) })
  }

  function foldStartOf(sessionId) {
    const value = watermarks()[sessionId]
    return Number.isFinite(value) ? value : null
  }

  function setFoldStart(sessionId, seq) {
    if (!Number.isFinite(seq)) return
    writeState({ foldStartSeq: { ...watermarks(), [sessionId]: seq } })
  }

  /**
   * Archives that were written but whose surface replacement was not yet
   * committed. A retry must reuse these ids instead of archiving the same span
   * again: the journal is append-only, so a second pass would leave a duplicate
   * note for every retry (measured: 3 attempts → 3 identical notes).
   */
  function pendingArchives() {
    const table = readState().pending
    return table !== null && typeof table === 'object' ? table : {}
  }

  function pendingOf(stamp) {
    const entry = pendingArchives()[stamp]
    if (entry === null || typeof entry !== 'object' || !Array.isArray(entry.ids)) return null
    return entry
  }

  function prunePending(table) {
    const now = Date.now()
    const entries = Object.entries(table)
      .filter(([, entry]) => entry !== null && typeof entry === 'object' && Number.isFinite(Date.parse(String(entry.at ?? ''))) && now - Date.parse(entry.at) < 24 * 60 * 60 * 1000)
      .sort((a, b) => Date.parse(String(a[1].at ?? '')) - Date.parse(String(b[1].at ?? '')))
    return Object.fromEntries(entries.slice(-200))
  }

  function setPending(stamp, ids, sessionId) {
    writeState({ pending: prunePending({ ...pendingArchives(), [stamp]: { ids, sessionId, at: new Date().toISOString() } }) })
  }

  function clearPending(stamp) {
    const table = pendingArchives()
    if (!(stamp in table)) return
    delete table[stamp]
    writeState({ pending: table })
  }

  /**
   * Consecutive fold failures per session. A host that keeps refusing the
   * replacement (or a journal that keeps failing) must not be retried forever:
   * every retry writes another archive. Five in a row quarantine the session
   * until someone asks for it explicitly.
   */
  const QUARANTINE_AFTER = 5

  function failureTable() {
    const table = readState().failures
    return table !== null && typeof table === 'object' ? table : {}
  }

  function quarantineTable() {
    const table = readState().quarantine
    return table !== null && typeof table === 'object' ? table : {}
  }

  function quarantined(sessionId) {
    return quarantineTable()[sessionId] !== undefined
  }

  function bumpFailure(sessionId, stage, error) {
    const table = failureTable()
    const count = Number(table[sessionId]?.count ?? 0) + 1
    const detail = {
      count,
      at: new Date().toISOString(),
      stage: String(stage ?? ''),
      error: String(error?.message ?? error ?? '').slice(0, 200),
    }
    const patch = { failures: { ...table, [sessionId]: detail } }
    if (count >= QUARANTINE_AFTER) {
      patch.quarantine = { ...quarantineTable(), [sessionId]: detail }
    }
    writeState(patch)
    return count
  }

  function clearFailures(sessionId) {
    const table = failureTable()
    const known = sessionId in table
    const q = quarantineTable()
    if (!known && !(sessionId in q)) return
    if (known) delete table[sessionId]
    if (sessionId in q) delete q[sessionId]
    writeState({ failures: table, quarantine: q })
  }

  function clearQuarantine(sessionId) {
    clearFailures(sessionId)
  }

  /**
   * How much the estimator over-predicts, learned per session.
   *
   * Measured 2026-11-05: raw estimates ran ~4.5x the token count the meter
   * actually dropped (a 33k-char slice that looked like 12k tokens freed 2.7k),
   * so the 30k gate let almost everything through. The ratio is smoothed toward
   * `savedTokens / rawEstimate` after every successful fold.
   */
  function calibrations() {
    const table = readState().calibration
    return table !== null && typeof table === 'object' ? table : {}
  }

  function calibrationOf(sessionId) {
    const ratio = Number(calibrations()[sessionId]?.ratio)
    if (!Number.isFinite(ratio) || ratio <= 0) return 1
    return Math.min(2, Math.max(0.05, ratio))
  }

  function learnCalibration(sessionId, rawEstimate, actual) {
    if (!Number.isFinite(rawEstimate) || rawEstimate <= 0) return
    if (!Number.isFinite(actual) || actual < 0) return
    const observed = Math.min(2, Math.max(0.05, actual / rawEstimate))
    const previous = calibrationOf(sessionId)
    // Half-and-half: one odd fold (a huge tool result, a resumed session) must
    // move the factor, but not reset it.
    const next = Math.round((previous * 0.5 + observed * 0.5) * 1000) / 1000
    writeState({ calibration: { ...calibrations(), [sessionId]: { ratio: next, at: new Date().toISOString() } } })
  }

  /** One line per idle when `sleep.debug` is on: where the decision stopped. */
  function probe(sessionId, detail) {
    if (!settings().debug) return
    record({
      at: new Date().toISOString(),
      sessionId,
      kind: 'probe',
      ...detail,
    })
  }

  function sessionOf(sessionId) {
    try {
      const sessions = ctx.get('sessions')
      if (sessions === undefined || typeof sessions.get !== 'function') return null
      return sessions.get(sessionId) ?? null
    } catch {
      return null
    }
  }

  function optionsOf(session) {
    try {
      const header = typeof session?.requestHeader === 'function' ? session.requestHeader() : undefined
      const config = header?.config ?? {}
      return {
        provider: typeof config.provider === 'string' ? config.provider : undefined,
        model: typeof config.model === 'string' ? config.model : undefined,
      }
    } catch {
      return {}
    }
  }

  /** Cost of one surface node, in characters of its serialized event. */
  function nodeCost(session, seq) {
    try {
      const event = typeof session?.eventAt === 'function' ? session.eventAt(seq) : undefined
      return JSON.stringify(event?.data ?? {}).length
    } catch {
      return 0
    }
  }

  /** What the model actually reads for one node: tool results are pruned to a
   *  head and tail before they reach the prompt, so their raw size overstates
   *  the saving by an order of magnitude. */
  const PRUNED_TOOL_CHARS = 5120

  function visibleChars(session, seq) {
    const chars = nodeCost(session, seq)
    return nodeType(session, seq) === 'tool/result' ? Math.min(chars, PRUNED_TOOL_CHARS) : chars
  }

  /** Tokens a slice is expected to free, in the same units `measureTokens` uses. */
  function estimateSavedTokens(session, seqs) {
    let chars = 0
    for (const seq of seqs) chars += visibleChars(session, seq)
    // The stub that replaces the slice is ~100 CJK characters.
    return Math.max(0, Math.round(chars / 3) - 40)
  }

  function nodeType(session, seq) {
    try {
      const event = typeof session?.eventAt === 'function' ? session.eventAt(seq) : undefined
      return String(event?.type ?? '')
    } catch {
      return ''
    }
  }

  /** Tool-call ids carried by one surface node (only assistant messages carry them). */
  function toolCallIds(session, seq) {
    try {
      const event = typeof session?.eventAt === 'function' ? session.eventAt(seq) : undefined
      if (event?.type !== 'assistant/message') return []
      const content = event?.data?.message?.content
      if (!Array.isArray(content)) return []
      return content
        .filter(block => block !== null && typeof block === 'object' && block.type === 'tool-call' && typeof block.id === 'string' && block.id !== '')
        .map(block => block.id)
    } catch {
      return []
    }
  }

  /** Call id a tool/result node answers, or '' when the log does not record it. */
  function resultCallIds(session, seq) {
    try {
      const event = typeof session?.eventAt === 'function' ? session.eventAt(seq) : undefined
      if (event?.type !== 'tool/result') return []
      const id = event?.data?.message?.toolCallId
      return typeof id === 'string' && id !== '' ? [id] : []
    } catch {
      return []
    }
  }

  /**
   * Would folding this slice leave a call without its result (or the reverse)?
   * Deletions are the only thing that can break pairing: both nodes stay if
   * both are kept, both vanish if both are folded. So compare membership —
   * never trust the slice's edges to be the only place a pair can be cut.
   *
   * This is the guard that was missing when a fold of 16558–16579 dropped an
   * assistant message at 16580 whose call the provider still expected: the
   * session loaded fine and only the next request died with "tool result has
   * no matching call".
   */
  function pairingProblem(session, slice) {
    const nodes = Array.isArray(session?.surface?.nodes) ? session.surface.nodes : []
    if (nodes.length === 0) return null
    const removed = new Set(slice)
    const callAt = new Map()
    const resultAt = new Map()
    for (const seq of nodes) {
      for (const id of toolCallIds(session, seq)) callAt.set(id, seq)
      for (const id of resultCallIds(session, seq)) resultAt.set(id, seq)
    }
    for (const [id, resultSeq] of resultAt) {
      const callSeq = callAt.get(id)
      // A pair that was already broken before this fold is not ours to judge.
      if (callSeq === undefined) continue
      const callRemoved = removed.has(callSeq)
      const resultRemoved = removed.has(resultSeq)
      if (callRemoved === resultRemoved) continue
      return callRemoved
        ? `call ${id} (seq ${callSeq}) would be folded while its result (seq ${resultSeq}) stays`
        : `result ${id} (seq ${resultSeq}) would be folded while its call (seq ${callSeq}) stays`
    }
    return null
  }

  /**
   * Pick a slice near the tail, leaving the recent working set alone. Position
   * matters more than size: replacing a span at P invalidates every cached
   * prefix after P, so folding near the tail keeps the re-pay small, while
   * folding the oldest span (what the host does on pressure) re-bills almost
   * the whole conversation.
   */
  function selectSpan(session, chunkTokens, keepRecent, minFoldTokens, watermark) {
    const nodes = Array.isArray(session?.surface?.nodes) ? session.surface.nodes : []
    if (nodes.length <= keepRecent + 2) return null
    const budgetChars = Math.max(2000, Math.trunc(chunkTokens) * 3)
    let endIndex = nodes.length - 1 - keepRecent
    let startIndex = endIndex
    let cost = nodeCost(session, nodes[endIndex])
    while (startIndex > 0 && cost < budgetChars) {
      startIndex -= 1
      cost += nodeCost(session, nodes[startIndex])
    }
    // Never split a tool call from its results. A span may not start on a
    // result, and it may not end on a node that still owes results — a
    // tool/result, or an assistant message carrying tool calls. Cutting such a
    // pair replaces the call but leaves its result in the surface; the log then
    // loads fine and only the *next* model request dies, far away from here:
    // "DeepSeek Messages tool result has no matching call".
    while (startIndex <= endIndex && nodeType(session, nodes[startIndex]) === 'tool/result') startIndex += 1
    while (endIndex >= startIndex && (nodeType(session, nodes[endIndex]) === 'tool/result' || toolCallIds(session, nodes[endIndex]).length > 0)) endIndex -= 1
    if (endIndex - startIndex < 1) return null
    const start = nodes[startIndex]
    // Never rewrite at or before the last fold: that prefix is still cached and
    // replacing it would re-bill everything after it for no gain. Clamp the
    // start forward instead of giving up — the tail past the watermark is new
    // material and stays foldable even when the budget reaches further back.
    let startSeq = start
    let startAt = startIndex
    if (watermark !== null) {
      const markAt = nodes.indexOf(watermark)
      if (markAt >= 0) {
        if (startAt <= markAt) startAt = markAt + 1
      } else {
        while (startAt <= endIndex && nodes[startAt] <= watermark) startAt += 1
      }
      if (startAt > endIndex) return null
    }
    if (cost < Math.max(2000, Math.trunc(minFoldTokens) * 3)) return null
    // Surface POSITION is the unit the host uses: after a replacement the visible
    // seqs stop being monotonic, so a span is an index slice and its
    // sourceEventSeqs are exactly those nodes in surface order. Filtering by
    // numeric seq (the first implementation) dropped nodes the host still
    // considered "inside" the span and got the replacement refused.
    // Surface node 0 is the system prompt, and the host lets only a
    // `system/message` over exactly that node rewrite it: a fold that starts
    // there is refused with "node 0 holds the system prompt". Leave it alone and
    // start after it — a session smaller than one budget used to fail forever
    // (48 refusals on the same session).
    const firstFoldable = nodeType(session, nodes[0]) === 'system/message' ? 1 : 0
    const startIndexFinal = Math.max(startAt, firstFoldable)
    if (startIndexFinal > endIndex) return null
    let seqs = nodes.slice(startIndexFinal, endIndex + 1)
    // Shrink rather than refuse: dropping from the tail keeps the (watermark
    // clamped) start, and the loop always terminates because the slice shrinks.
    let cut = null
    while (seqs.length >= 2) {
      const problem = pairingProblem(session, seqs)
      if (problem === null) {
        cut = null
        break
      }
      cut = problem
      seqs = seqs.slice(0, -1)
    }
    if (seqs.length < 2) return null
    return {
      start: seqs[0],
      end: seqs[seqs.length - 1],
      nodes: seqs.length,
      chars: cost,
      seqs,
    }
  }

  /**
   * Ask for one compaction: a tail fold when the session is above the keep-under
   * target (or on every turn), or the host's balanced reduction above the hard
   * host's balanced reduction above the hard one. Returns null when nothing was
   * attempted, or `{ attempted, kind, result }` so callers can tell "below
   * threshold" from "the service declined".
   */
  /**
   * The compaction service lives inside the agent preset's isolate scope, so a
   * profile-level plugin cannot see it through `ctx.get('compaction')`. The
   * agent object handed to us by a scoped event carries its own context, and
   * `agentPresets.serviceFor` resolves a service for that agent — try those
   * before concluding the service is unreachable.
   */
  function resolveCompaction(agent) {
    const tried = []
    const pick = (candidate, name) => {
      tried.push(name)
      try {
        if (candidate !== undefined && candidate !== null && typeof candidate === 'object' && typeof candidate.get === 'function') {
          const service = candidate.get('compaction')
          if (service !== undefined && service !== null) return service
        }
      } catch {
        /* not visible from this scope */
      }
      return undefined
    }
    const direct = pick(agent?.ctx, 'agent.ctx')
    if (direct !== undefined) return { service: direct, source: 'agent.ctx', tried }
    try {
      const presets = ctx.get('agentPresets')
      if (presets !== undefined && presets !== null && typeof presets.serviceFor === 'function' && agent !== undefined && agent !== null) {
        tried.push('agentPresets.serviceFor')
        const resolved = presets.serviceFor(agent, 'compaction')
        if (resolved !== undefined && resolved !== null) return { service: resolved, source: 'agentPresets', tried }
      }
    } catch {
      /* keep trying */
    }
    const scoped = pick(ctx, 'ctx')
    if (scoped !== undefined) return { service: scoped, source: 'root', tried }
    try {
      const root = ctx.root ?? ctx.scope ?? null
      if (root !== null) {
        const fromRoot = pick(root, 'ctx.root')
        if (fromRoot !== undefined) return { service: fromRoot, source: 'ctx.root', tried }
      }
    } catch {
      /* keep trying */
    }
    return { service: undefined, source: tried, tried }
  }

  /**
   * Memory-backed compaction: archive the slice into the agent's journal first,
   * then replace it in the session with a pointer stub.
   *
   * This is the answer to "压不住": the replacement is a few hundred characters
   * of text that we already have — no summarizer call, no token ceiling, so it
   * cannot fail because the payload is too large (the failure that killed the
   * 1.9M-token session). The archive is written before the surface changes, so
   * an interrupted run leaves the history untouched rather than half-lost.
   */
  /** Lines that repeat in every session and say nothing about the work. */
  const BOILERPLATE = [
    'Current runtime context',
    'Current working directory',
    'Current DSH file policy',
    'Current DeepSeek Harness',
    'Approval prompts are disabled',
    'Browser time zone',
    'Tokens prefixed with @',
    'Time sampled while preparing',
    'Elapsed since the preceding',
    '【已归档】',
    '【已折叠】',
    '[#',
    '#am-',
    '<agent_memory',
  ]

  function isBoilerplate(text) {
    const head = String(text ?? '').trimStart()
    if (head === '') return true
    return BOILERPLATE.some(mark => head.startsWith(mark))
  }

  /** Text that is itself a fold marker: summarising it again nests stubs. */
  function isStubText(text) {
    const head = String(text ?? '').trimStart()
    return head.startsWith('〔折') || head.startsWith('#am-')
  }

  /** One readable line: skip tool-call scaffolding, drop markup, cut at a budget. */
  function oneLine(text, max) {
    const lines = String(text ?? '').split(String.fromCharCode(10))
    const line = lines
      .map(part => part.trim())
      .find(part => part !== '' && !part.startsWith('(call ') && !part.startsWith('(result ') && !isStubText(part))
    if (line === undefined) return ''
    const collapsed = line.replace(/[`*_#>]/g, ' ').replace(/\s+/g, ' ').trim()
    if (collapsed === '') return ''
    return collapsed.length > max ? `${collapsed.slice(0, max - 1).trimEnd()}…` : collapsed
  }

  /** What the folded slice did, in the fewest words that still identify it. */
  function digestOf(session, seqs) {
    const items = []
    for (const seq of seqs) {
      const event = typeof session?.eventAt === 'function' ? session.eventAt(seq) : undefined
      const text = eventText(event)
      if (text === '' || isBoilerplate(text) || isStubText(text)) continue
      items.push({ type: String(event?.type ?? ''), text })
    }
    const user = items.find(item => item.type === 'user/message')
    const assistant = [...items].reverse().find(item => item.type === 'assistant/message')
    if (assistant === undefined && user === undefined) {
      const counts = new Map()
      for (const item of items) {
        const name = item.type === 'tool/result' || item.type === 'tool/call' ? 'tool' : item.type || 'event'
        counts.set(name, (counts.get(name) ?? 0) + 1)
      }
      const summary = [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 2).map(([name, count]) => `${name}×${count}`).join('、')
      return { intent: '', result: '', fallback: summary, kind: 'counts' }
    }
    return {
      intent: oneLine(user?.text, 22),
      result: oneLine(assistant?.text, 26),
      fallback: '',
      kind: assistant === undefined ? 'intent' : user === undefined ? 'result' : 'intent+result',
    }
  }

  function formatDigest(digest, span, ids) {
    const body = [digest.intent, digest.result].filter(part => part !== '')
    const label = body.length > 0 ? body.join(' → ') : digest.fallback || `${span.nodes} 个节点`
    const note = ids.length > 0 ? ` · ${ids[0]}${ids.length > 1 ? `+${ids.length - 1}` : ''}` : ''
    const head = `〔折 ${span.start}–${span.end}：`
    const tail = `${note}〕`
    // A stub is a signpost, not a summary: cap the whole line so a long slice
    // cannot push it back over the 40-character budget it exists to respect.
    const room = Math.max(8, 46 - head.length - tail.length)
    const clipped = label.length > room ? `${label.slice(0, room - 1).trimEnd()}…` : label
    return `${head}${clipped}${tail}`
  }

  /** Archives the folded slice. A chunk that fails mid-way is reported with the
   *  ids already written, so the caller can record them and clean up. */
  function shelveMessages(session, span, agentId, sessionId, seqs) {
    const parts = []
    for (const seq of seqs) {
      const event = typeof session?.eventAt === 'function' ? session.eventAt(seq) : undefined
      const text = eventText(event)
      if (text !== '') parts.push(`[#${seq}] ${text}`)
    }
    const body = parts.join(String.fromCharCode(10) + String.fromCharCode(10))
    if (body === '') return { written: [], error: null, body: '' }
    const CHUNK = 15000
    const written = []
    for (let offset = 0; offset < body.length; offset += CHUNK) {
      const slice = body.slice(offset, offset + CHUNK)
      const part = Math.floor(offset / CHUNK) + 1
      const total = Math.ceil(body.length / CHUNK)
      try {
        written.push(
          journals.write({
            id: agentId,
            kind: 'note',
            title: `${total > 1 ? `归档(${part}/${total}) ` : '归档 '}${sessionId.slice(0, 12)} seq ${span.start}-${span.end}`,
            text: slice,
            meta: { sessionId, span: { start: span.start, end: span.end }, part, total, archive: true },
          }),
        )
      } catch (error) {
        return { written, error, body }
      }
    }
    return { written, error: null, body }
  }

  function nodesBetween(session, start, end) {
    const nodes = Array.isArray(session?.surface?.nodes) ? session.surface.nodes : []
    return nodes.filter(seq => seq >= start && seq <= end)
  }

  function eventText(event) {
    const data = event?.data ?? {}
    if (event?.type === 'user/message') return blocksText(data.content)
    if (event?.type === 'assistant/message') return blocksText(data?.message?.content)
    if (event?.type === 'tool/result') return blocksText(data?.message?.content)
    return ''
  }

  /** Clipped tool-call arguments stay usable: commands and file paths used to
   *  be cut at 400 characters, which hid the actual command far more often. */
  const TOOL_ARGUMENT_CHARS = 2000

  function blocksText(content) {
    if (!Array.isArray(content)) return ''
    const parts = []
    for (const block of content) {
      if (block === null || typeof block !== 'object') continue
      if (block.type === 'text' && typeof block.text === 'string') parts.push(block.text)
      else if (block.type === 'tool-call') {
        const args = String(block.arguments ?? '')
        const clipped = args.length > TOOL_ARGUMENT_CHARS
          ? `${args.slice(0, TOOL_ARGUMENT_CHARS)}…[截断 ${args.length - TOOL_ARGUMENT_CHARS} 字]`
          : args
        parts.push(`(call ${block.name ?? ''} ${clipped})`)
      }
    }
    return parts.join(String.fromCharCode(10)).trim()
  }

  /** Deterministic marker for one (session, slice) pair, so a retry can see it. */
  function spanStamp(sessionId, seqs) {
    return createHash('sha256').update(`${sessionId}:${seqs.join(',')}`).digest('hex').slice(0, 12)
  }

  /**
   * Has this exact slice already been replaced? A retry that appends a second
   * stub for the same span would archive it twice and — worse — replace nodes
   * that are no longer there. Check the durable log, not our own bookkeeping:
   * the log is what survived the crash.
   */
  function alreadyShelved(session, stamp) {
    // A silent stub leaves no text to find, so the persisted stamp list is what
    // keeps a retry from archiving and replacing the same slice twice.
    if (shelvedStamps().includes(stamp)) return true
    let events = []
    try {
      if (typeof session?.snapshotEvents === 'function') events = session.snapshotEvents()
      else if (typeof session?.ownEvents === 'function') events = session.ownEvents()
      else if (typeof session?.eventAt === 'function') events = []
    } catch {
      events = []
    }
    const needle = `#am-${stamp}`
    for (const event of events) {
      if (event?.type !== 'user/message') continue
      const content = event?.data?.content
      if (!Array.isArray(content)) continue
      for (const block of content) {
        if (block !== null && typeof block === 'object' && block.type === 'text' && typeof block.text === 'string' && block.text.includes(needle)) return true
      }
    }
    return false
  }

  async function shelve(sessionId, agent, config) {
    const agentId = store.bindingOf(sessionId) || ''
    if (agentId === '') return { attempted: false, why: 'no-agent' }
    const session = sessionOf(sessionId)
    if (session === null) return { attempted: false, why: 'no-session' }
    const tokensBefore = measureTokens(sessionId)
    // A "deep" fold deliberately ignores the watermark: it is the cache-breaking
    // big compression, run rarely, and it must reach back past earlier folds or
    // the backlog can never come down.
    let span = selectSpan(
      session,
      config.chunkTokens,
      config.keepRecent,
      config.minFoldTokens,
      config.deep === true ? null : foldStartOf(sessionId),
    )
    if (span === null && config.deep !== true && foldStartOf(sessionId) !== null) {
      // The watermark sits past the working set: the whole foldable tail was
      // already folded this turn, so the clamp leaves nothing. Reach further
      // back rather than idling — that material is older but still inside the
      // window, and leaving it is what makes the backlog grow without bound.
      span = selectSpan(session, config.chunkTokens, config.keepRecent, config.minFoldTokens, null)
    }
    if (span === null) {
      record({
        at: new Date().toISOString(),
        kind: 'skip',
        sessionId,
        why: 'no-span',
        tokens: tokensBefore,
        deep: config.deep === true,
        nodes: Array.isArray(session?.surface?.nodes) ? session.surface.nodes.length : 0,
        watermark: foldStartOf(sessionId),
      })
      return { attempted: false, why: 'no-span' }
    }
    const startedAt = Date.now()
    let seqs = Array.isArray(span.seqs) ? span.seqs : nodesBetween(session, span.start, span.end)
    let rawEstimate = estimateSavedTokens(session, seqs)
    let calibration = calibrationOf(sessionId)
    let estimatedSavedTokens = Math.round(rawEstimate * calibration)
    if (config.minSavedTokens > 0 && estimatedSavedTokens < config.minSavedTokens && config.deep !== true) {
      // The watermark keeps the cached prefix intact, but it also caps how much
      // one turn can free — and after a few quiet turns the only foldable slice
      // is a handful of nodes worth ~2k calibrated tokens, so every turn skips
      // and the backlog never comes down. Widen past the watermark instead of
      // giving up: a bigger slice is the only way to clear the bar, and at this
      // size the cache re-pay is the smaller cost.
      const wider = selectSpan(
        session,
        Math.max(config.chunkTokens, config.minSavedTokens > 0 ? Math.ceil(config.minSavedTokens / Math.max(0.1, calibration)) : config.chunkTokens),
        config.keepRecent,
        config.minFoldTokens,
        null,
      )
      if (wider !== null) {
        const widerSeqs = Array.isArray(wider.seqs) ? wider.seqs : nodesBetween(session, wider.start, wider.end)
        const widerRaw = estimateSavedTokens(session, widerSeqs)
        const widerEstimated = Math.round(widerRaw * calibration)
        if (widerEstimated > estimatedSavedTokens) {
          span = wider
          seqs = widerSeqs
          rawEstimate = widerRaw
          estimatedSavedTokens = widerEstimated
        }
      }
    }
    if (config.minSavedTokens > 0 && estimatedSavedTokens < config.minSavedTokens) {
      record({
        at: new Date().toISOString(),
        kind: 'skip',
        why: 'low-gain',
        sessionId,
        estimatedSavedTokens,
        rawEstimatedSavedTokens: rawEstimate,
        calibration,
        span: { start: span.start, end: span.end, nodes: span.nodes },
      })
      return { attempted: false, why: 'low-gain', estimatedSavedTokens }
    }
    const stamp = spanStamp(sessionId, seqs)
    if (alreadyShelved(session, stamp)) {
      clearFailures(sessionId)
      record({ at: new Date().toISOString(), kind: 'shelve', ok: true, skipped: 'duplicate', sessionId, stage: 'duplicate', span: { start: span.start, end: span.end, nodes: span.nodes } })
      return { attempted: false, why: 'duplicate' }
    }
    // A 'full' or 'compact' stub quotes the slice and names where it went, so it
    // can stand alone: for those styles archiving is opt-in (`archive: true`,
    // used by the deep fold). 'digest' and 'silent' stubs carry no readable copy
    // — digest keeps a short label plus note ids, silent keeps nothing at all —
    // so those two always archive; asking them not to would leave a pointer to
    // nothing.
    // The raw events also stay in the session log — `surfaceOp replace` rewrites
    // the projection only — so a journal copy is a convenience, not the only
    // way back to what was folded.
    const stubStyle = ['full', 'compact', 'digest'].includes(config.stubStyle) ? config.stubStyle : 'silent'
    const archive = config.archive === true || stubStyle === 'silent' || stubStyle === 'digest'
    // A retry after a refused replacement must reuse the notes already written
    // for this exact span: the journal is append-only, so archiving again would
    // leave a duplicate note on every attempt.
    const pending = pendingOf(stamp)
    let ids = pending === null ? [] : pending.ids.filter(id => typeof id === 'string' && id !== '')
    if (pending !== null) probe(sessionId, { seen: 'retry-append', stamp, archived: ids.length })
    if (pending === null && archive) {
      const written = shelveMessages(session, span, agentId, sessionId, seqs)
      if (written.error !== null && written.error !== undefined) {
        // Record what was already written, then remove those parts so the next
        // attempt does not archive the same text twice.
        const cleaned = []
        if (typeof journals?.remove === 'function') {
          for (const item of written.written) {
            try {
              journals.remove({ id: agentId, entry: item.id })
              cleaned.push(item.id)
            } catch {
              /* leave it behind; the ledger says which ids escaped */
            }
          }
        }
        const orphaned = written.written.map(item => item.id).filter(id => !cleaned.includes(id))
        if (orphaned.length > 0) setPending(stamp, orphaned, sessionId)
        record({
          at: new Date().toISOString(), kind: 'shelve', ok: false, sessionId, stage: 'journal',
          archived: written.written.map(item => item.id), cleaned, orphaned,
          error: String(written.error?.message ?? written.error).slice(0, 400),
        })
        bumpFailure(sessionId, 'journal', written.error)
        return { attempted: true, ok: false, error: written.error }
      }
      ids = written.written.map(item => item.id)
      if (ids.length === 0) {
        record({
          at: new Date().toISOString(),
          kind: 'skip',
          sessionId,
          why: 'empty',
          tokens: tokensBefore,
          span: { start: span.start, end: span.end, nodes: span.nodes },
        })
        return { attempted: false, why: 'empty' }
      }
      // Persist the archive before touching the surface: a crash or a refused
      // replacement then finds these ids and retries only the append.
      setPending(stamp, ids, sessionId)
    }
    // A notice per fold costs a line for every slice the session ever folded
    // (136 of them in one 25k-event conversation) and drags the model's
    // attention to the gap instead of the work. 'silent' keeps the node the
    // host requires but leaves it empty; the pointer lives in the system
    // prompt once, and the details in the journal.
    const digest = stubStyle === 'digest' ? digestOf(session, seqs) : null
    const stub = stubStyle === 'silent'
      ? '\u200b'
      : stubStyle === 'digest'
        ? formatDigest(digest, span, ids)
        : stubStyle === 'compact'
        ? `〔归档 ${span.start}–${span.end}${ids.length > 0 ? ` → ${ids.join('、')}` : ''} #am-${stamp}〕`
        : archive
          ? `【已归档】第 ${span.start}–${span.end} 段（${span.nodes} 个节点）已存入记忆：${ids.join('、')}。要原始细节请用 agent_recall 检索这些编号或关键词；不要凭印象补写。 #am-${stamp}`
          : `【已折叠】第 ${span.start}–${span.end} 段（${span.nodes} 个节点）已移出上下文。原文仍在会话 ${sessionId} 的 seq ${span.start}–${span.end}，需要细节时用 agent_recall 的 session 来源检索，不要凭印象补写。 #am-${stamp}`
    try {
      session.append(
        'user/message',
        // Session format v4 admits one identified message with a
        // producer-owned source in every durable message slot. The host's
        // append path does not fill these in: without them the write succeeds
        // and the log only fails later, at load ("format v4 message requires a
        // producer-owned source kind" / "lacks an identified message").
        {
          id: randomUUID(),
          role: 'user',
          // `user` is the same producer kind the host uses for a real prompt; a
          // stub that stands in for a prompt must look like one to every reader.
          source: { kind: 'user' },
          content: [{ type: 'text', text: stub }],
        },
        // The host requires every shadowed surface node to be accounted for;
        // without this it refuses the replacement (and tells us which seqs are
        // missing, which is how this contract was discovered).
        { surfaceOp: { op: 'replace', startSeq: span.start, endSeq: span.end }, sourceEventSeqs: seqs },
      )
    } catch (error) {
      record({
        at: new Date().toISOString(), kind: 'shelve', ok: false, sessionId, stage: 'append',
        archived: ids, span: { start: span.start, end: span.end, nodes: span.nodes },
        error: String(error?.message ?? error).slice(0, 400), durationMs: Date.now() - startedAt,
      })
      // The archive (and its pending stamp) stays: the retry reuses it and only
      // repeats the append. Repeated refusals quarantine the session instead of
      // hammering the journal every cooldown.
      bumpFailure(sessionId, 'append', error)
      return { attempted: true, ok: false, error }
    }
    clearPending(stamp)
    clearFailures(sessionId)
    setFoldStart(sessionId, span.start)
    markShelved(stamp)
    // Two independent numbers on purpose: `shadowedTokenCount` is what the fold
    // archived (content side), `tokensBefore/After` is what the meter reports on
    // the rebuilt surface. They do not agree, so record both — tuning the
    // threshold needs the meter, judging the archive needs the shadow.
    const tokensAfter = measureTokens(sessionId)
    const savedTokens = tokensBefore > 0 && tokensAfter > 0 ? Math.max(0, tokensBefore - tokensAfter) : null
    learnCalibration(sessionId, rawEstimate, savedTokens)
    record({
      at: new Date().toISOString(), kind: 'shelve', ok: true, sessionId, agentId,
      deep: config.deep === true,
      stubStyle,
      ...(digest === null ? {} : { digestKind: digest.kind, digestChars: stub.length }),
      span: { start: span.start, end: span.end, nodes: span.nodes },
      archived: ids,
      stubChars: stub.length,
      estimatedSavedTokens,
      rawEstimatedSavedTokens: rawEstimate,
      calibration,
      shadowedTokenCount: Math.round((span.chars ?? 0) / 3),
      tokensBefore: tokensBefore > 0 ? tokensBefore : null,
      tokensAfter: tokensAfter > 0 ? tokensAfter : null,
      savedTokens,
      durationMs: Date.now() - startedAt,
    })
    return { attempted: true, ok: true, archived: ids }
  }

  /**
   * Sessions with a turn in flight. The pre-step hook schedules a fold a couple
   * of seconds later, and by then the agent may be running again — folding a
   * live surface moves messages under the turn that is reading them. The status
   * stream is the only reliable signal, so it is tracked here and re-checked at
   * the moment of the change, not only when the job was scheduled.
   */
  const busy = new Set()

  async function maybeCompact(agent) {
    // `measureTokens` is injected as a ONE-argument function (sessionId).
    const sessionId = String(agent?.id ?? '')
    if (sessionId === '') return null
    if (busy.has(sessionId)) return null
    const config = settings()
    if (config.debug) record({ at: new Date().toISOString(), kind: 'enter-maybe', sessionId, enabled: config.enabled })
    if (!config.enabled) return null
    if (inFlight.has(sessionId)) return null
    const tokens = measureTokens(sessionId)
    const big = tokens >= config.triggerTokens
    // Two ways to fold, and no third: continuous tail folding (`keepUnder`
    // target, or every turn with no target at all), or the emergency fold once
    // the hard threshold is crossed. A mid-sized "soft threshold" fold was
    // redundant — it fired on the same idle as the continuous pass and only
    // split one job across two settings.
    const always = config.foldEveryTurn === true
    const continuous = always || (config.keepUnder > 0 && tokens > config.keepUnder)
    if (!big && !continuous) {
      record({ at: new Date().toISOString(), kind: 'skip', sessionId, why: 'below-threshold', tokens, keepUnder: config.keepUnder, trigger: config.triggerTokens })
      return null
    }
    if (!always && Date.now() - (lastAttempt.get(sessionId) ?? 0) < config.cooldownMs) {
      record({ at: new Date().toISOString(), kind: 'skip', sessionId, why: 'cooldown', tokens })
      return null
    }
    if (config.mode === 'shelve') {
      // A session whose replacements keep being refused is quarantined instead
      // of being retried on every trigger. `force` (the manual probe path) is
      // the way back in.
      if (quarantined(sessionId)) {
        if (agent?.force !== true) {
          record({ at: new Date().toISOString(), kind: 'skip', sessionId, why: 'quarantined', tokens })
          return null
        }
        clearQuarantine(sessionId)
      }
      inFlight.add(sessionId)
      try {
        let last = null
        let done = null
        let pressure = tokens
        // A deep fold is a one-shot per idle: it already reaches back past the
        // watermark, so repeating it archives overlapping spans (the second
        // pass would fold the pointer the first one just wrote).
        // Continuous mode lowers the stopping line from the soft threshold to
        // `keepUnder`: the session is pulled back to a working size on every
        // idle, so it never has to be rescued by a big fold.
        // `foldEveryTurn` has no line to cross: with target 0 the loop runs
        // until nothing foldable is left (the watermark and the working set stop
        // it), which is exactly "archive last turn's material now".
        // `keepUnder` is the stopping line in both modes: with `foldEveryTurn`
        // it bounds how far one turn's pass goes, and 0 means "no line at all,
        // fold until nothing foldable is left".
        // Enough slices per idle to reach the target, and no more: with one
        // slice an idle could not keep up with a session that grows faster than
        // it shrinks, so every pass stayed above the hard threshold and every
        // pass was a deep fold — the continuous mode never got a turn.
        const slices = Math.max(1, Math.min(config.maxSlices > 0 ? config.maxSlices : 1, 5))
        for (let slice = 0; slice < slices; slice += 1) {
          if (!always && config.keepUnder > 0 && pressure <= config.keepUnder) break
          // Deep only while the session is still over the hard threshold: it
          // ignores the watermark and reaches back, which is exactly what the
          // cache cannot afford once the session is already back at a working
          // size.
          const deep = pressure >= config.triggerTokens
          const sliceConfig = deep
            ? {
                ...config,
                // Enough to come back under the soft threshold, capped so one
                // summary never becomes an unbounded archive job.
                chunkTokens: Math.min(Math.max(pressure - (config.keepUnder > 0 ? config.keepUnder : Math.trunc(config.triggerTokens / 2)), config.chunkTokens), config.bigChunkTokens),
                maxSlices: 1,
                deep: true,
                archive: true,
              }
            : { ...config, maxSlices: 1 }
          last = await shelve(sessionId, agent, sliceConfig)
          if (last && last.attempted === true) done = last
          pressure = measureTokens(sessionId)
          if (!last || last.attempted !== true) {
            // Silence is the worst failure mode: a fold that keeps declining
            // looks exactly like folding that never runs. Record why.
            record({
              at: new Date().toISOString(),
              kind: 'skip',
              sessionId,
              why: String(last?.why ?? 'no-span'),
              tokens,
              deep: sliceConfig.deep === true,
              estimatedSavedTokens: last?.estimatedSavedTokens,
            })
            break
          }
        }
        // Only a real attempt earns the cooldown: resetting it on "no span"
        // starved every later attempt for a full minute at a time.
        if (last && last.attempted === true) lastAttempt.set(sessionId, Date.now())
        return done ?? last
      } catch (error) {
        record({ at: new Date().toISOString(), kind: 'shelve', ok: false, sessionId, error: String(error?.message ?? error).slice(0, 300) })
        bumpFailure(sessionId, 'fold', error)
        return { attempted: true, ok: false, error }
      } finally {
        inFlight.delete(sessionId)
      }
    }
    const { service: compaction, source } = resolveCompaction(agent)
    if (compaction === undefined || compaction === null) {
      record({ at: new Date().toISOString(), kind: 'skip', sessionId, why: 'no-compaction-service', tokens, tried: source, fallback: config.fallbackShelve })
      if (!config.fallbackShelve) return null
      // The service lives in the preset's isolate scope; folding into memory is
      // the only thing a profile-level plugin can do, and doing nothing is worse.
      inFlight.add(sessionId)
      try {
        let last = null
        let done = null
        // Same rule as the service path: one slice per turn end, and only a
        // slice big enough to cross the hard threshold is archived.
        last = await shelve(sessionId, agent, { ...config, maxSlices: 1, archive: tokens >= config.triggerTokens })
        if (last && last.attempted === true) done = last
        if (last && last.attempted === true) lastAttempt.set(sessionId, Date.now())
        return done ?? last
      } finally {
        inFlight.delete(sessionId)
      }
    }
    if (source !== 'root') record({ at: new Date().toISOString(), kind: 'acquired', sessionId, source })
    if (big && typeof compaction.compactIfNeeded !== 'function') {
      record({ at: new Date().toISOString(), kind: 'skip', sessionId, why: 'compactIfNeeded-missing', tokens })
      return null
    }
    if (!big && typeof compaction.compactRegion !== 'function') {
      record({ at: new Date().toISOString(), kind: 'skip', sessionId, why: 'compactRegion-missing', tokens })
      return null
    }
    const session = sessionOf(sessionId)
    if (session === null) {
      record({ at: new Date().toISOString(), kind: 'skip', sessionId, why: 'no-session', tokens })
      return null
    }
    const span = big
      ? null
      : selectSpan(session, config.chunkTokens, config.keepRecent, config.minFoldTokens, foldStartOf(sessionId))
    if (!big && span === null) {
      record({ at: new Date().toISOString(), kind: 'skip', sessionId, why: 'no-span',
        tokens,
        nodes: Array.isArray(session?.surface?.nodes) ? session.surface.nodes.length : 0,
        watermark: foldStartOf(sessionId),
      })
      return null
    }

    inFlight.add(sessionId)
    const startedAt = Date.now()
    const controller = new AbortController()
    const guard = setTimeout(() => controller.abort(), 120000)
    if (typeof guard.unref === 'function') guard.unref()
    const base = {
      at: new Date().toISOString(),
      sessionId,
      agentId: store.bindingOf(sessionId) || '',
      kind: big ? 'big' : 'small',
      reason: big ? 'threshold' : 'sweep',
      beforeTokens: tokens,
    }
    try {
      const context = { session, options: optionsOf(session) }
      const result = big
        ? await compaction.compactIfNeeded(context, SLEEP_TRIGGER, controller.signal)
        : await compaction.compactRegion(span.start, span.end, context, controller.signal)
      const summary = Array.isArray(result?.summary) ? result.summary : []
      if (!big && span !== null) setFoldStart(sessionId, Number.isFinite(result?.startSeq) ? result.startSeq : span.start)
      record({
        ...base,
        ok: true,
        compacted: result !== null && result !== undefined,
        span: span === null ? null : { start: span.start, end: span.end, nodes: span.nodes },
        shadowedTokenCount: result?.shadowedTokenCount ?? 0,
        summaryChars: summary.reduce((sum, block) => sum + (typeof block?.text === 'string' ? block.text.length : 0), 0),
        durationMs: Date.now() - startedAt,
      })
      return { attempted: true, kind: big ? 'big' : 'small', result }
    } catch (error) {
      record({
        ...base,
        ok: false,
        span: span === null ? null : { start: span.start, end: span.end, nodes: span.nodes },
        error: String(error?.message ?? error).slice(0, 400),
        durationMs: Date.now() - startedAt,
      })
      return { attempted: true, kind: big ? 'big' : 'small', result: null, error }
    } finally {
      clearTimeout(guard)
      inFlight.delete(sessionId)
      lastAttempt.set(sessionId, Date.now())
    }
  }

  /** Turn boundaries only: `compactNow` needs an idle agent, and idle is the one
   *  moment where spending a few seconds on a summary costs the user nothing. */
  function attach() {
    // Three entry points on purpose. `agent/status` is the precise one (idle is
    // when compactNow wants the agent), but it is a scoped event and may not
    // reach a root-level listener on every host build. `session/event` is the
    // post-commit feed and always reaches us, so a committed `turn/end` also
    // schedules a check just after the turn settles. `agent/pre-step` doubles as
    // a liveness probe: if neither scoped event arrives, it still tells us the
    // plugin is receiving anything at all.
    //
    // All three can fire for the same settled turn; one debounced pass per
    // session keeps a burst from folding the same tail several times over.
    const disposers = []
    const queuePass = (sessionId, agent, delayMs = 0) => {
      if (sessionId === '') return
      const now = Date.now()
      // Never two passes inside the debounce window: a trigger right after a
      // pass waits it out instead of folding the fresh stub.
      const due = Math.max(now + Math.max(0, delayMs), (lastPassAt.get(sessionId) ?? 0) + debounceMs)
      const previous = queued.get(sessionId)
      if (previous !== undefined) {
        // Prefer the rich agent object (it carries the preset scope the host
        // compaction service is resolved from); a bare { id } is enough.
        if (agent !== undefined && agent !== null && (previous.agent === undefined || agent?.ctx !== undefined)) previous.agent = agent
        if (previous.due <= due) return // an earlier pass is already queued
        clearTimeout(previous.timer)
      }
      const entry = previous ?? { agent: undefined }
      entry.due = due
      entry.timer = setTimeout(() => {
        queued.delete(sessionId)
        lastPassAt.set(sessionId, Date.now())
        void maybeCompact(entry.agent ?? { id: sessionId })
      }, Math.max(0, due - now))
      if (typeof entry.timer.unref === 'function') entry.timer.unref()
      queued.set(sessionId, entry)
    }
    disposers.push(
      ctx.effect(
        () =>
          ctx.on('agent/pre-step', (payload, next) => {
            const sessionId = String(payload?.agent?.id ?? '')
            if (sessionId !== '') {
              const seenAt = lastProbe.get(sessionId) ?? 0
              if (Date.now() - seenAt > 60000) {
                lastProbe.set(sessionId, Date.now())
                probe(sessionId, { seen: 'pre-step', tokens: measureTokens(sessionId) })
              }
              queuePass(sessionId, payload?.agent, 2000)
            }
            return next()
          }),
        'agent-memory: sleep pre-step',
      ),
    )
    disposers.push(
      ctx.effect(
        () =>
          ctx.on('agent/status', payload => {
            const status = payload?.status
            const which = String(payload?.agent?.id ?? '')
            if (which !== '') {
              if (status === 'idle') busy.delete(which)
              else busy.add(which)
            }
            if (status !== 'idle') return
            probe(which, { seen: 'status-idle' })
            queuePass(which, payload?.agent)
          }),
        'agent-memory: sleep status',
      ),
    )
    disposers.push(
      ctx.effect(
        () =>
          ctx.on('session/event', (session, event) => {
            if (event?.type !== 'turn/end') return
            const sessionId = String(session?.id ?? '')
            if (sessionId === '') return
            probe(sessionId, { seen: 'turn-end' })
            queuePass(sessionId, session, 800)
          }),
        'agent-memory: sleep turn-end',
      ),
    )
    // Polling is the fallback that cannot be scope-filtered away: the store's
    // `list()` hands us every live session, so the check does not depend on
    // receiving an event at all.
    const sweep = async () => {
      // Diagnostics are verbose on purpose, so they belong behind the debug
      // switch now that the pipeline works; real outcomes (`shelve`, `skip`)
      // are recorded unconditionally below.
      let verbose = false
      try {
        verbose = settings().debug
      } catch {
        verbose = false
      }
      const mark = detail => {
        if (verbose) record({ at: new Date().toISOString(), kind: 'tick', ...detail })
      }
      mark({ step: 'enter' })
      let sessions
      try {
        sessions = ctx.get('sessions')
      } catch (error) {
        mark({ step: 'get-threw', error: String(error?.message ?? error).slice(0, 300) })
        return
      }
      mark({ step: 'got', hasSessions: sessions !== undefined && sessions !== null, canList: typeof sessions?.list === 'function' })
      if (sessions === undefined || sessions === null || typeof sessions.list !== 'function') return
      let live = []
      try {
        live = sessions.list()
      } catch (error) {
        mark({ step: 'list-threw', error: String(error?.message ?? error).slice(0, 300) })
        return
      }
      mark({ step: 'listed', sessions: live.length })
      for (const session of live) {
        const id = String(session?.id ?? '')
        if (id === '') continue
        try {
          const config = settings()
          if (!config.enabled) {
            mark({ step: 'disabled', sessionId: id, tokens: measureTokens(id) })
            continue
          }
          let tokens = measureTokens(id)
          const session = (() => {
            try {
              return ctx.get('sessions')?.get?.(id) ?? null
            } catch {
              return null
            }
          })()
          if (tokens === 0 && session !== null) {
            // Why is a 674-message session priced at zero? Walk the same steps
            // and record what each one actually answered.
            let meterOk = false
            let meterValue = null
            let meterError = ''
            try {
              const meter = ctx.get('tokenMeter')
              meterOk = meter !== undefined && meter !== null && typeof meter.measure === 'function'
              if (meterOk) {
                const measuredValue = meter.measure(session)
                meterValue = measuredValue?.totalTokens ?? null
              }
            } catch (error) {
              meterError = String(error?.message ?? error).slice(0, 200)
            }
            let chars = 0
            let jsonError = ''
            try {
              const messages = typeof session.deriveMessages === 'function' ? session.deriveMessages() : []
              for (const message of messages) {
                try {
                  chars += JSON.stringify(message).length
                } catch (error) {
                  jsonError = jsonError === '' ? String(error?.message ?? error).slice(0, 200) : jsonError
                }
              }
            } catch (error) {
              jsonError = String(error?.message ?? error).slice(0, 200)
            }
            if (tokens === 0 && (meterValue > 0 || chars > 0)) {
              tokens = meterValue > 0 ? Number(meterValue) : Math.round(chars / 3)
              mark({ step: 'measure-recovered', sessionId: id, tokens })
            }
            mark({
              step: 'measure-debug',
              sessionId: id,
              meterOk,
              meterValue,
              meterError,
              chars,
              jsonError,
              estimate: Math.round(chars / 3),
            })
          }
          mark({
            step: 'measured',
            sessionId: id,
            tokens,
            keepUnder: config.keepUnder,
            trigger: config.triggerTokens,
            hasSession: session !== null,
            nodes: Array.isArray(session?.surface?.nodes) ? session.surface.nodes.length : -1,
            derived: typeof session?.deriveMessages === 'function' ? (() => { try { return session.deriveMessages().length } catch { return -2 } })() : -1,
          })
          mark({ step: 'pre-call', sessionId: id })
          const outcome = await maybeCompact({ id })
          mark({ step: 'post-call', sessionId: id, attempted: outcome?.attempted === true, kind: outcome?.kind ?? '' })
        } catch (error) {
          mark({ step: 'session-threw', sessionId: id, error: String(error?.message ?? error).slice(0, 300) })
        }
      }
    }
    const selfTest = setTimeout(() => record({ at: new Date().toISOString(), kind: 'timer-fired' }), 6000)
    if (typeof selfTest.unref === 'function') selfTest.unref()
    const first = setTimeout(() => void sweep(), 5000)
    if (typeof first.unref === 'function') first.unref()
    const timer = setInterval(() => void sweep(), 60000)
    if (typeof timer.unref === 'function') timer.unref()
    record({ at: new Date().toISOString(), kind: 'attached', hooks: disposers.length })

    return () => {
      clearTimeout(selfTest)
      clearTimeout(first)
      clearInterval(timer)
      for (const entry of queued.values()) {
        try {
          clearTimeout(entry.timer)
        } catch {
          // best effort
        }
      }
      queued.clear()
      for (const dispose of disposers) {
        try {
          if (typeof dispose === 'function') dispose()
        } catch {
          // best effort
        }
      }
    }
  }

  /**
   * The last `limit` rows, read from the tail of the file.
   *
   * This log is append-only and grows by ~6 MB a day, and `state()` reads it on
   * every panel poll; parsing the whole file twice per poll made the panel slower
   * the longer the plugin ran (measured: 37 ms for a 200-row read at 17 MB). The
   * window doubles only when a very long line or a large `limit` needs it.
   */
  function tailLines(limit) {
    const want = Math.max(1, Math.trunc(limit))
    let size = 0
    try {
      size = fs.statSync(logFile).size
    } catch {
      return []
    }
    if (size === 0) return []
    let windowBytes = Math.min(TAIL_BYTES, size)
    for (;;) {
      const start = Math.max(0, size - windowBytes)
      const fd = fs.openSync(logFile, 'r')
      let text = ''
      try {
        const buffer = Buffer.alloc(size - start)
        let filled = 0
        while (filled < buffer.length) {
          const read = fs.readSync(fd, buffer, filled, buffer.length - filled, start + filled)
          if (read <= 0) break
          filled += read
        }
        text = buffer.subarray(0, filled).toString('utf8')
      } finally {
        fs.closeSync(fd)
      }
      // A window that starts mid-file starts mid-line: drop the torn first line.
      if (start > 0) {
        const newline = text.indexOf('\n')
        text = newline < 0 ? '' : text.slice(newline + 1)
      }
      const lines = text.split('\n').filter(Boolean)
      if (lines.length >= want || start === 0) {
        const rows = []
        for (const line of lines.slice(-want)) {
          try {
            rows.push(JSON.parse(line))
          } catch {
            // a torn tail while another process appends
          }
        }
        return rows
      }
      windowBytes *= 2
    }
  }

  function history(limit = 50) {
    try {
      return tailLines(limit)
    } catch {
      return []
    }
  }

  /**
   * Fold accounting for one session, split by the two paths: the continuous
   * tail folds that keep the prefix cached, and the deep fold that reaches past
   * the watermark once the hard threshold is crossed. The panel shows them as
   * separate numbers on purpose — they have different costs and different
   * failure modes, and a session that only ever deep-folds is being neglected.
   */
  function foldSummary(sessionId) {
    const rows = history(2000).filter(row => String(row.sessionId ?? '') === sessionId && row.kind === 'shelve')
    const blank = () => ({ count: 0, tokens: 0, nodes: 0, lastAt: '', lastRun: null })
    const continuous = blank()
    const deep = blank()
    const recent = []
    const failures = []
    let streak = { count: 0, at: '', stage: '', error: '' }
    for (const row of rows) {
      const bucket = row.deep === true || (Number(row.shadowedTokenCount) || 0) >= 120000 ? deep : continuous
      if (row.ok === true) {
        bucket.count += 1
        bucket.tokens += Number(row.shadowedTokenCount) || 0
        bucket.nodes += Number(row.span?.nodes) || 0
        bucket.lastAt = row.at ?? ''
        bucket.lastRun = row
        streak = { count: 0, at: '', stage: '', error: '' }
      } else {
        failures.push({ at: row.at ?? '', stage: row.stage ?? '', error: String(row.error ?? '').slice(0, 300) })
        streak = { count: streak.count + 1, at: row.at ?? '', stage: row.stage ?? '', error: String(row.error ?? '').slice(0, 300) }
      }
      recent.push({
        at: row.at ?? '',
        ok: row.ok === true,
        deep: row.deep === true || (Number(row.shadowedTokenCount) || 0) >= 120000,
        nodes: Number(row.span?.nodes) || 0,
        tokens: Number(row.shadowedTokenCount) || 0,
        saved: Number(row.savedTokens) || 0,
        ms: Number(row.durationMs) || 0,
        stage: row.stage ?? '',
        error: String(row.error ?? '').slice(0, 200),
      })
    }
    return {
      continuous,
      deep,
      recent: recent.slice(-12),
      failures: failures.slice(-5),
      alert: streak.count >= 2 ? streak : null,
      totalTokens: continuous.tokens + deep.tokens,
    }
  }

  /**
   * Sessions whose last attempts all failed. The host treats a refused
   * compaction as a warning and carries on, so a session can sit over its
   * window with nothing but a warn line in a log nobody reads — this run count
   * is what the panel turns into a red row. `preloaded` lets `state()` reuse the
   * rows it already read instead of reading the file a second time.
   */
  function failures(window = 200, preloaded = null) {
    const rows = (Array.isArray(preloaded) ? preloaded : history(window)).filter(row => row.ok === true || row.ok === false)
    const runs = new Map()
    for (const row of rows) {
      const sessionId = String(row.sessionId ?? '')
      if (sessionId === '') continue
      if (row.ok === true) {
        runs.delete(sessionId)
        continue
      }
      const previous = runs.get(sessionId)
      runs.set(sessionId, {
        sessionId,
        count: (previous?.count ?? 0) + 1,
        at: row.at ?? '',
        kind: row.kind ?? '',
        error: String(row.error ?? '').slice(0, 400),
      })
    }
    return [...runs.values()].sort((a, b) => b.count - a.count)
  }

  function state() {
    const rows = history(200)
    const failing = failures(200, rows)
    return {
      ...settings(),
      logFile,
      foldStartSeq: watermarks(),
      attempts: rows.length,
      last: rows.length === 0 ? null : rows[rows.length - 1],
      savedTokens: rows.reduce((sum, row) => sum + (Number(row.shadowedTokenCount) || 0), 0),
      failing,
      quarantine: Object.keys(quarantineTable()),
      pending: Object.keys(pendingArchives()).length,
      alert: failing.length > 0 && failing[0].count >= 2 ? failing[0] : null,
    }
  }

  return {
    attach,
    maybeCompact,
    settings,
    state,
    history,
    failures,
    foldSummary,
    logFile,
    clearQuarantine,
    quarantined,
  }
}
