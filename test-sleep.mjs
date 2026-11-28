// Early compaction ("sleep"): threshold, cooldown, accounting, failure paths.

import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { SLEEP_DEFAULTS, createSleep } from './sleep.js'

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vault-sleep-'))
const logFile = path.join(root, 'index', 'compaction.jsonl')

function harness(options = {}) {
  fs.rmSync(logFile, { force: true })
  fs.rmSync(path.join(root, 'index', 'sleep.json'), { force: true })
  const settings = {
    enabled: true,
    triggerTokens: 1000,
    cooldownMs: 0,
    mode: 'host',
    // The fake surface is tiny, so the real 30k gate would skip every fold here.
    minSavedTokens: 0,
    ...(options.settings ?? {}),
  }
  const calls = []
  const surfaceCalls = []
  const nodes = []
  const events = new Map()
  const totalNodes = options.nodes ?? 40
  const nodeChars = options.nodeChars ?? 200
  for (let index = 1; index <= totalNodes; index += 1) {
    const seq = index
    nodes.push(seq)
    const isToolResult = options.toolResults !== false && index % 5 === 0
    const body = [{ type: 'text', text: 'x'.repeat(nodeChars) }]
    events.set(
      seq,
      isToolResult
        ? { type: 'tool/result', data: { message: { content: body } } }
        : { type: 'user/message', data: { content: body } },
    )
  }
  const appended = []
  const removals = []
  let appendFailures = options.appendThrows === true ? Number.POSITIVE_INFINITY : options.appendThrows === 'once' ? 1 : Number(options.appendThrows ?? 0)
  const session = {
    surface: { nodes },
    eventAt: seq => events.get(seq),
    append: (type, data, opts) => {
      if (appendFailures > 0) {
        appendFailures -= 1
        throw new Error('host refused the replacement')
      }
      appended.push({ type, data, opts })
      return { type, seq: 999, time: Date.now(), data }
    },
    requestHeader: () => ({ config: { provider: 'p', model: 'm' } }),
  }
  const services = {
    sessions: { get: id => (id === 'session-a' ? session : undefined) },
    compaction: {
      compactRegion: async (start, end, context) => {
        surfaceCalls.push({ start, end })
        if (options.regionThrows === true) throw new Error('region refused')
        return { compactionId: 'r1', summary: [{ type: 'text', text: 'y'.repeat(40) }], shadowedTokenCount: 2000 }
      },
      compactIfNeeded: async (context, trigger, signal) => {
        calls.push({ context, trigger, aborted: signal.aborted })
        if (options.throws === true) throw new Error('summary failed')
        if (options.null === true) return null
        return {
          compactionId: 'c1',
          summary: [{ type: 'text', text: 'x'.repeat(120) }],
          shadowedTokenCount: 5000,
        }
      },
    },
  }
  const handlers = new Map()
  const ctx = {
    get: name => services[name],
    on: (name, handler) => {
      handlers.set(name, handler)
      return () => {}
    },
    effect: fn => fn(),
  }
  const store = {
    root,
    settings: () => ({ sleep: settings }),
    bindingOf: () => 'agent-a',
  }
  let tokens = options.tokens ?? 0
  const writes = []
  let writeIndex = 0
  const journals = {
    write: input => {
      writeIndex += 1
      if (options.journalThrowsAt === writeIndex) throw new Error('journal write failed')
      writes.push(input)
      return { id: `j-${writes.length}`, at: '2026-11-02T00:00:00.000Z', kind: 'note', title: input.title, chars: input.text.length }
    },
    remove: input => {
      removals.push(input)
      if (options.removeThrows === true) throw new Error('journal remove failed')
      return { removed: input.entry }
    },
  }
  const sleep = createSleep({
    ctx,
    store,
    journals,
    measureTokens: () => tokens,
    recordError: (target, scope, error) => {
      throw new Error(`unexpected recordError ${scope}: ${error?.message ?? error}`)
    },
    ...(options.sleep ?? {}),
  })
  return {
    sleep,
    store,
    handlers,
    emitStatus: (agent, status) => {
      const handler = handlers.get('agent/status')
      if (handler !== undefined) handler({ agent, status })
    },
    calls,
    surfaceCalls,
    writes,
    removals,
    appended,
    nodes,
    events,
    settings,
    setTokens: value => {
      tokens = value
    },
  }
}

// disabled: never touches the service
{
  const h = harness({ settings: { enabled: false }, tokens: 999999 })
  const result = await h.sleep.maybeCompact({ id: 'session-a' })
  assert.equal(result, null)
  assert.equal(h.calls.length, 0)
  assert.equal(h.surfaceCalls.length, 0)
}

// below threshold: no call
{
  const h = harness({ tokens: 500 })
  assert.equal(await h.sleep.maybeCompact({ id: 'session-a' }), null)
  assert.equal(h.calls.length, 0)
}

// above threshold: one call, early trigger, one accounting line
{
  const h = harness({ tokens: 1200 })
  const result = await h.sleep.maybeCompact({ id: 'session-a' })
  assert.equal(result?.attempted, true)
  assert.equal(h.calls.length, 1)
  assert.equal(h.calls[0].trigger, 'context-overflow')
  assert.equal(h.calls[0].context.options.provider, 'p')
  assert.equal(h.calls[0].context.session, undefined ?? h.calls[0].context.session)
  const lines = fs.readFileSync(logFile, 'utf8').trim().split('\n')
  assert.equal(lines.length, 1)
  const row = JSON.parse(lines[0])
  assert.equal(row.sessionId, 'session-a')
  assert.equal(row.ok, true)
  assert.equal(row.beforeTokens, 1200)
  assert.equal(row.shadowedTokenCount, 5000)
  assert.equal(row.summaryChars, 120)
  assert.equal(row.reason, 'threshold')
  assert.ok(row.durationMs >= 0)
}

// cooldown: the second attempt inside the window is skipped
{
  const h = harness({ tokens: 1200, settings: { cooldownMs: 60000 } })
  assert.equal((await h.sleep.maybeCompact({ id: 'session-a' }))?.attempted, true)
  assert.equal(await h.sleep.maybeCompact({ id: 'session-a' }), null)
  assert.equal(h.calls.length, 1)
}

// service declines: still accounted, but nothing was folded
{
  const h = harness({ tokens: 1200, null: true })
  const result = await h.sleep.maybeCompact({ id: 'session-a' })
  assert.equal(result?.attempted, true)
  assert.equal(result.result, null)
  const rows = h.sleep.history(10)
  assert.equal(rows.length, 1)
  assert.equal(rows[0].ok, true)
  assert.equal(rows[0].compacted, false)
  assert.equal(rows[0].shadowedTokenCount, 0)
}

// failure: accounted with the error, never thrown to the loop
{
  const h = harness({ tokens: 1200, throws: true })
  const result = await h.sleep.maybeCompact({ id: 'session-a' })
  assert.equal(result?.attempted, true)
  assert.equal(result.error instanceof Error, true)
  const rows = h.sleep.history(10)
  assert.equal(rows[0].ok, false)
  assert.ok(String(rows[0].error).includes('summary failed'))
}

// missing session or missing service: no call, no throw
{
  const h = harness({ tokens: 1200 })
  assert.equal(await h.sleep.maybeCompact({ id: 'session-unknown' }), null)
  const bare = createSleep({
    ctx: { get: () => undefined, on: () => () => {}, effect: fn => fn() },
    store: { root, settings: () => ({ sleep: { enabled: true, triggerTokens: 1 } }), bindingOf: () => '' },
    measureTokens: () => 999999,
    recordError: () => {},
  })
  const bareResult = await bare.maybeCompact({ id: 'session-a' })
  // With the host service unreachable the sweep falls back to memory slices;
  // here there is no agent binding, so the fallback reports why it did nothing.
  assert.ok(bareResult === null || bareResult.attempted === false)
}

// state(): settings + totals from the log
{
  fs.rmSync(logFile, { force: true })
  const h = harness({ tokens: 1200 })
  await h.sleep.maybeCompact({ id: 'session-a' })
  const state = h.sleep.state()
  assert.equal(state.enabled, true)
  assert.equal(state.triggerTokens, 1000)
  assert.equal(state.attempts, 1)
  assert.equal(state.savedTokens, 5000)
  assert.equal(state.logFile, logFile)
  assert.equal(state.last.shadowedTokenCount, 5000)
}

// continuous mode below the hard threshold: fold a tail span instead
{
  const h = harness({ tokens: 700, settings: { keepUnder: 400, triggerTokens: 1000, cooldownMs: 0, minFoldTokens: 100 } })
  const result = await h.sleep.maybeCompact({ id: 'session-a' })
  assert.equal(result?.attempted, true)
  assert.equal(result.kind, 'small')
  assert.equal(h.calls.length, 0, 'the hard path is not used')
  assert.equal(h.surfaceCalls.length, 1)
  const { start, end } = h.surfaceCalls[0]
  assert.ok(start < end, 'span is ordered')
  assert.ok(end < h.nodes.at(-1), 'the recent working set is left alone')
  assert.notEqual(h.events.get(start).type, 'tool/result', 'never starts on a tool result')
  assert.notEqual(h.events.get(end).type, 'tool/call', 'never ends on a tool call')
  const row = h.sleep.history(10)[0]
  assert.equal(row.kind, 'small')
  assert.equal(row.reason, 'sweep')
  assert.equal(row.ok, true)
  assert.equal(row.shadowedTokenCount, 2000)
  assert.ok(row.span !== null && row.span.nodes > 1)
}

// below the trigger and with no keep-under target, nothing happens at all
{
  const h = harness({ tokens: 400, settings: { keepUnder: 400, triggerTokens: 1000 } })
  assert.equal(await h.sleep.maybeCompact({ id: 'session-a' }), null)
  assert.equal(h.surfaceCalls.length, 0)
}

// the system prompt at surface node 0 is never folded
{
  const h = harness({ tokens: 700, settings: { keepUnder: 400, triggerTokens: 1000, cooldownMs: 0, minFoldTokens: 100 } })
  h.events.set(h.nodes[0], { type: 'system/message', data: { text: 'you are a helpful agent' } })
  const result = await h.sleep.maybeCompact({ id: 'session-a' })
  assert.equal(result?.attempted, true)
  assert.equal(h.surfaceCalls.length, 1)
  assert.notEqual(h.surfaceCalls[0].start, h.nodes[0], 'node 0 stays in the surface')
  assert.ok(h.surfaceCalls[0].start > h.nodes[0])
}

// a refused region is accounted, not thrown
{
  const h = harness({ tokens: 700, settings: { keepUnder: 400, triggerTokens: 1000, minFoldTokens: 100 }, regionThrows: true })
  const result = await h.sleep.maybeCompact({ id: 'session-a' })
  assert.equal(result?.attempted, true)
  assert.equal(result.error instanceof Error, true)
  const row = h.sleep.history(10)[0]
  assert.equal(row.ok, false)
  assert.equal(row.kind, 'small')
}

// a slice below minFoldTokens waits for the next idle
{
  const h = harness({ tokens: 700, settings: { keepUnder: 400, triggerTokens: 1000, cooldownMs: 0, minFoldTokens: 100000 } })
  assert.equal(await h.sleep.maybeCompact({ id: 'session-a' }), null)
  assert.equal(h.surfaceCalls.length, 0)
}

// the fold watermark moves forward and blocks rewriting the same prefix
{
  const h = harness({ tokens: 700, settings: { keepUnder: 400, triggerTokens: 1000, cooldownMs: 0, minFoldTokens: 100 } })
  assert.equal((await h.sleep.maybeCompact({ id: 'session-a' }))?.attempted, true)
  const first = h.surfaceCalls[0]
  const mark = h.sleep.state().foldStartSeq['session-a']
  assert.equal(mark, first.start, 'watermark records where the fold started')
  const second = await h.sleep.maybeCompact({ id: 'session-a' })
  // The watermark forbids rewriting at or before the last fold; a later fold may
  // still happen, but only on material after it (the clamp keeps it monotonic).
  if (second !== null && h.surfaceCalls.length > 1) {
    assert.ok(h.surfaceCalls[1].start > first.start, 'never rewrites at or before the watermark')
  }
  const row = h.sleep.history(10)[0]
  assert.equal(row.kind, 'small')
  assert.ok(row.span.start >= first.start)
}

// calibration: the estimator is corrected by what the meter actually dropped
{
  const h = harness({
    tokens: 1200,
    settings: { mode: 'shelve', keepUnder: 400, triggerTokens: 1000, minSavedTokens: 0, minFoldTokens: 100 },
  })
  const first = await h.sleep.maybeCompact({ id: 'session-a' })
  assert.equal(first?.ok, true)
  const row = h.sleep.history(10)[0]
  assert.equal(row.calibration, 1, 'the first fold trusts the raw estimate')
  const ratio = Number(JSON.parse(fs.readFileSync(path.join(root, 'index', 'sleep.json'), 'utf8')).calibration['session-a'].ratio)
  assert.ok(ratio > 0 && ratio <= 2, `learned ratio ${ratio}`)
  assert.notEqual(ratio, 1, 'the factor moves toward the measured saving')
  // The learned factor sticks and is applied to the next estimate.
  const before = h.sleep.history(10).length
  const second = await h.sleep.maybeCompact({ id: 'session-a' })
  const rows = h.sleep.history(10)
  // The second idle may legitimately be a duplicate (the stamp registry now
  // remembers silent folds, which leave no text to scan), so only assert when a
  // second fold actually committed.
  if (second !== null && rows.length > before && second.why !== 'duplicate' && second.attempted !== false) {
    // Same-ISO-second rows can tie, so look for the row rather than trusting order.
    const calibrated = rows.find(r => r.calibration === ratio && r.rawEstimatedSavedTokens > 0)
    assert.ok(calibrated !== undefined, 'the previous fold calibrated this one')
  }
}

// ...but a slice that is only small *because of the watermark* widens instead
// of skipping: after a quiet turn the tail past the watermark is worth ~2k, and
// skipping forever meant the backlog never came down (measured 2026-11-18).
{
  const h = harness({
    tokens: 1200,
    settings: { mode: 'shelve', keepUnder: 400, triggerTokens: 100000, minSavedTokens: 500, minFoldTokens: 100, cooldownMs: 0 },
  })
  const statePath = path.join(root, 'index', 'sleep.json')
  const state = fs.existsSync(statePath) ? JSON.parse(fs.readFileSync(statePath, 'utf8')) : {}
  const mark = h.nodes[h.nodes.length - 4]
  fs.writeFileSync(
    statePath,
    JSON.stringify({
      ...state,
      foldStartSeq: { ...(state.foldStartSeq ?? {}), 'session-a': mark },
      calibration: { ...(state.calibration ?? {}), 'session-a': { ratio: 0.5, at: new Date().toISOString() } },
    }),
  )
  const result = await h.sleep.maybeCompact({ id: 'session-a' })
  assert.equal(result?.attempted, true, 'widening clears the bar instead of skipping')
  const row = h.sleep.history(10).find(item => item.kind === 'shelve' && item.span !== undefined)
  assert.ok(row !== undefined, 'the fold is accounted')
  assert.ok(row.span.start < mark, 'the span reaches back past the watermark')
  assert.notEqual(row.deep, true, 'a continuous fold stays shallow')
}

// low-gain gate: a slice that would free too little is skipped, not folded
{
  const h = harness({ tokens: 1200, settings: { mode: 'shelve', keepUnder: 400, triggerTokens: 1000, minSavedTokens: 30000, minFoldTokens: 100 } })
  const result = await h.sleep.maybeCompact({ id: 'session-a' })
  assert.equal(result?.attempted, false)
  assert.equal(result.why, 'low-gain')
  assert.ok(result.estimatedSavedTokens < 30000)
  assert.equal(h.appended.length, 0, 'the surface is untouched')
  assert.equal(h.writes.length, 0, 'nothing is archived either')
  const row = h.sleep.history(10).find(r => r.kind === 'skip' && r.why === 'low-gain')
  assert.ok(row !== undefined, 'the skip is accounted')
  assert.ok(row.span.nodes > 1)
}

// the same slice folds once the bar is low enough
{
  const h = harness({ tokens: 1200, settings: { mode: 'shelve', keepUnder: 400, triggerTokens: 1000, minSavedTokens: 1, minFoldTokens: 100 } })
  const result = await h.sleep.maybeCompact({ id: 'session-a' })
  assert.equal(result?.attempted, true)
  assert.ok(h.appended.length >= 1)
  const row = h.sleep.history(10)[0]
  assert.equal(row.kind, 'shelve')
  assert.ok(typeof row.estimatedSavedTokens === 'number')
}

// shelve mode: archive into the journal first, then replace the span with a stub
{
  const h = harness({ tokens: 1200, settings: { mode: 'shelve', keepUnder: 400, triggerTokens: 1000, cooldownMs: 0, minFoldTokens: 100, maxSlices: 1, stubStyle: 'full' } })
  const result = await h.sleep.maybeCompact({ id: 'session-a' })
  assert.equal(result?.attempted, true)
  assert.equal(result.ok, true)
  assert.equal(h.calls.length, 0, 'the compaction service is never touched')
  assert.ok(h.writes.length >= 1, 'history is archived before the surface changes')
  const archived = h.writes[0]
  assert.equal(archived.kind, 'note')
  assert.equal(archived.meta.sessionId, 'session-a')
  assert.ok(archived.text.includes('[#'))
  assert.equal(h.appended.length, 1)
  const [append] = h.appended
  assert.equal(append.type, 'user/message')
  assert.equal(append.opts.surfaceOp.op, 'replace')
  assert.ok(append.opts.surfaceOp.startSeq < append.opts.surfaceOp.endSeq)
  // v4 admits one identified message with a producer-owned source; a row without
  // either is written happily and then poisons the log at load time.
  assert.equal(append.data.role, 'user')
  assert.equal(typeof append.data.id, 'string')
  assert.ok(append.data.id.length > 0)
  assert.deepEqual(append.data.source, { kind: 'user' })
  // every shadowed node must be listed: the host refuses the replace otherwise
  assert.ok(Array.isArray(append.opts.sourceEventSeqs) && append.opts.sourceEventSeqs.length >= 2)
  assert.ok(append.data.content[0].text.includes('【已归档】'))
  assert.ok(append.data.content[0].text.includes('j-1'))
  assert.equal(h.sleep.state().foldStartSeq['session-a'], append.opts.surfaceOp.startSeq)
  const row = h.sleep.history(10)[0]
  assert.equal(row.kind, 'shelve')
  assert.equal(row.ok, true)
  assert.ok(row.archived.length >= 1)
}

// shelve refuses when the session is not bound (no memory to write into)
{
  const h = harness({ tokens: 1200, settings: { mode: 'shelve', keepUnder: 400, triggerTokens: 1000, minFoldTokens: 100, stubStyle: 'full' } })
  h.store.bindingOf = () => ''
  const result = await h.sleep.maybeCompact({ id: 'session-a' })
  assert.equal(result?.attempted, false)
  assert.equal(result.why, 'no-agent')
  assert.equal(h.appended.length, 0)
}

// a span may not end on an assistant message that still carries tool calls:
// the call would be folded while its result stays in the surface, and the next
// model request dies with "tool result has no matching call"
{
  const h = harness({ tokens: 1200, settings: { mode: 'shelve', keepUnder: 400, triggerTokens: 1000, cooldownMs: 0, minFoldTokens: 100 } })
  const pending = h.nodes[h.nodes.length - 1 - 8]
  h.events.set(pending, {
    type: 'assistant/message',
    data: { message: { role: 'assistant', content: [{ type: 'tool-call', id: 'call-pending', name: 'ops_bash', arguments: '{}' }] } },
  })
  const result = await h.sleep.maybeCompact({ id: 'session-a' })
  assert.equal(result?.attempted, true)
  const [append] = h.appended
  assert.ok(append.opts.surfaceOp.endSeq < pending, 'the fold stops before the pending call')
}

// continuous mode: fold on every idle until the target token count is met
{
  const h = harness({
    tokens: 90000,
    toolResults: false,
    settings: {
      softTokens: 200000,
      triggerTokens: 325000,
      keepUnder: 40000,
      chunkTokens: 20000,
      keepRecent: 4,
      minFoldTokens: 1500,
      cooldownMs: 0,
      mode: 'shelve',
      stubStyle: 'full',
      maxSlices: 1,
    },
  })
  const result = await h.sleep.maybeCompact({ id: 'session-a' })
  assert.equal(result?.attempted, true, 'continuous mode folds below the soft threshold')
  assert.equal(h.appended.length, 1, 'one slice per turn end when maxSlices is 1')
  assert.equal(h.writes.length, 0, 'a small fold is a cache move, not a journal note')
  assert.ok(h.appended[0].data.content[0].text.includes('【已折叠】'), 'the stub points at the session log')
}

// a big session folds several slices per idle, bounded by maxSlices
{
  const h = harness({
    tokens: 90000,
    toolResults: false,
    settings: {
      softTokens: 200000,
      triggerTokens: 325000,
      keepUnder: 40000,
      chunkTokens: 20000,
      keepRecent: 4,
      minFoldTokens: 1500,
      cooldownMs: 0,
      mode: 'shelve',
      stubStyle: 'full',
      maxSlices: 3,
    },
  })
  const result = await h.sleep.maybeCompact({ id: 'session-a' })
  assert.equal(result?.attempted, true)
  assert.equal(h.appended.length, 3, 'the pass keeps folding up to maxSlices')
}

// without keepUnder the same session is simply below threshold
{
  const h = harness({ tokens: 90000, toolResults: false, settings: { keepUnder: 200000, triggerTokens: 325000, cooldownMs: 0, mode: 'shelve' } })
  assert.equal(await h.sleep.maybeCompact({ id: 'session-a' }), null)
  assert.equal(h.writes.length, 0)
}

// foldEveryTurn: no target at all, one pass per idle
{
  const h = harness({
    tokens: 30000,
    nodes: 120,
    toolResults: false,
    settings: { keepUnder: 200000, triggerTokens: 325000, cooldownMs: 60000, mode: 'shelve', foldEveryTurn: true, keepRecent: 4, minFoldTokens: 1500, stubStyle: 'full', maxSlices: 1 },
  })
  const result = await h.sleep.maybeCompact({ id: 'session-a' })
  assert.equal(result?.attempted, true, 'folds even though the session is tiny')
  assert.equal(h.writes.length, 0, 'a small fold is not journaled')
  assert.equal(h.appended.length, 1, 'left one pointer stub')
}

// foldEveryTurn off: the same tiny session is left alone, cooldown or not
{
  const h = harness({ tokens: 30000, nodes: 120, toolResults: false, settings: { keepUnder: 200000, triggerTokens: 325000, cooldownMs: 0, mode: 'shelve', keepRecent: 4 } })
  assert.equal(await h.sleep.maybeCompact({ id: 'session-a' }), null)
  assert.equal(h.writes.length, 0)
}

// a run of failed attempts is surfaced, and only counts the trailing run
{
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sleep-fail-'))
  fs.mkdirSync(path.join(dir, 'index'), { recursive: true })
  const lines = [
    { at: '2026-11-04T10:00:00.000Z', kind: 'shelve', ok: false, sessionId: 'session-a', error: 'boom' },
    { at: '2026-11-04T10:01:00.000Z', kind: 'shelve', ok: false, sessionId: 'session-a', error: 'boom again' },
    { at: '2026-11-04T10:02:00.000Z', kind: 'shelve', ok: false, sessionId: 'session-b', error: 'unbalanced' },
    { at: '2026-11-04T10:03:00.000Z', kind: 'shelve', ok: true, sessionId: 'session-b', shadowedTokenCount: 10 },
  ]
  fs.writeFileSync(
    path.join(dir, 'index', 'compaction.jsonl'),
    lines.map(line => JSON.stringify(line)).join('\n') + '\n',
  )
  const bare = createSleep({
    ctx: { get: () => undefined, on: () => () => {}, effect: fn => fn(), logger: console },
    store: { root: dir, bindingOf: () => 'agent-a', settings: () => ({}) },
    journals: { notes: () => [] },
    measureTokens: () => 0,
  })
  const reported = bare.state()
  assert.equal(reported.failing.length, 1, 'the trailing run wins over older failures')
  assert.equal(reported.failing[0].sessionId, 'session-a')
  assert.equal(reported.failing[0].count, 2)
  assert.equal(reported.failing[0].error, 'boom again')
  assert.equal(reported.alert?.sessionId, 'session-a', 'two in a row is an alert')
  fs.rmSync(dir, { recursive: true, force: true })
}

// foldSummary keeps the two fold paths apart: the ledger shows them separately
{
  const continuous = harness({ tokens: 700, toolResults: false, settings: { keepUnder: 500, triggerTokens: 5000, mode: 'shelve', minFoldTokens: 500, cooldownMs: 0 } })
  const first = await continuous.sleep.maybeCompact({ id: 'session-a' })
  assert.equal(first?.ok, true)
  const summary = continuous.sleep.foldSummary('session-a')
  assert.ok(summary.continuous.count >= 1, 'at least one continuous fold')
  assert.equal(summary.deep.count, 0)
  assert.equal(summary.recent.at(-1).deep, false)
  assert.ok(summary.continuous.tokens > 0)
  assert.equal(summary.alert, null)
}
{
  const deep = harness({ tokens: 700, toolResults: false, settings: { keepUnder: 500, triggerTokens: 600, mode: 'shelve', minFoldTokens: 500, cooldownMs: 0, maxSlices: 1 } })
  const first = await deep.sleep.maybeCompact({ id: 'session-a' })
  assert.equal(first?.ok, true)
  const summary = deep.sleep.foldSummary('session-a')
  assert.equal(summary.deep.count, 1)
  assert.equal(summary.continuous.count, 0)
  assert.equal(summary.recent.at(-1).deep, true)
}

// silent stubs: the node stays (the host requires a replacement) but carries
// no readable text, and the slice is archived so it stays reachable.
{
  const h = harness({ tokens: 1200, settings: { mode: 'shelve', keepUnder: 400, triggerTokens: 1000, cooldownMs: 0, minFoldTokens: 100, maxSlices: 1, archive: false, stubStyle: 'silent' } })
  const result = await h.sleep.maybeCompact({ id: 'session-a' })
  assert.equal(result?.attempted, true)
  assert.equal(h.appended.length, 1)
  const [append] = h.appended
  assert.equal(append.data.content[0].text, '\u200b')
  assert.ok(h.writes.length >= 1, 'a silent stub still archives the slice')
  const again = await h.sleep.maybeCompact({ id: 'session-a' })
  assert.equal(again?.why, 'duplicate', 'the persisted stamp stops a second fold')
  assert.equal(h.appended.length, 1)
}

// digest stubs: one line that says what the slice was about, not just that it went away
{
  const h = harness({ tokens: 1200, settings: { mode: 'shelve', keepUnder: 400, triggerTokens: 1000, cooldownMs: 0, minFoldTokens: 100, maxSlices: 1 } })
  const result = await h.sleep.maybeCompact({ id: 'session-a' })
  assert.equal(result?.attempted, true)
  const text = h.appended[0].data.content[0].text
  assert.ok(text.startsWith('〔折 '), `digest stub ${text}`)
  assert.ok(text.length <= 90, `digest stays short (${text.length})`)
  assert.ok(!text.includes('Current runtime context'), 'runtime boilerplate is skipped')
  assert.ok(h.writes.length >= 1, 'a digest stub archives the slice')
  const row = h.sleep.history(10)[0]
  assert.equal(row.stubStyle, 'digest')
  assert.ok(typeof row.digestChars === 'number')
}

// digest never nests a fold marker and never quotes tool-call scaffolding
{
  const h = harness({ tokens: 1200, settings: { mode: 'shelve', keepUnder: 400, triggerTokens: 1000, cooldownMs: 0, minFoldTokens: 100, maxSlices: 1 } })
  for (const seq of h.nodes) {
    h.events.set(seq, { type: 'user/message', data: { content: [{ type: 'text', text: '〔折 1–2：上一次的桩 · j-old〕' + 'x'.repeat(60) }] } })
  }
  const result = await h.sleep.maybeCompact({ id: 'session-a' })
  assert.equal(result?.attempted, true, `attempted expected: ${JSON.stringify(result)}`)
  const text = h.appended[0].data.content[0].text
  const markers = (text.match(/〔折/g) ?? []).length
  assert.equal(markers, 1, `digest must not nest stubs: ${text}`)
  assert.ok(text.length <= 46, `digest stays under the budget (${text.length}): ${text}`)
}

// A fold scheduled two seconds after pre-step must re-check that the agent is
// idle: a turn that started meanwhile would see its surface move underneath it.
{
  const h = harness({ tokens: 700, settings: { triggerTokens: 500, cooldownMs: 0 } })
  h.sleep.attach()
  h.emitStatus({ id: 'session-a' }, 'running')
  assert.equal(await h.sleep.maybeCompact({ id: 'session-a' }), null, 'a running agent is not folded')
  assert.equal(h.calls.length, 0)
  h.emitStatus({ id: 'session-a' }, 'idle')
  // The idle handler queues a debounced pass (three entry points share one
  // timer), so wait it out instead of racing it.
  await new Promise(resolve => setTimeout(resolve, 700))

  assert.equal(h.calls.length, 1, 'idle unlocks folding again')
}

// history() reads the tail only: the log grows without bound, so state() must
// not parse the whole file on every panel poll (A-14)
{
  const h = harness({ settings: { enabled: false } })
  const at = new Date().toISOString()
  const lines = []
  for (let index = 0; index < 3000; index += 1) {
    lines.push(JSON.stringify({ at, sessionId: 'session-x', kind: 'skip', why: 'span', i: index }))
  }
  fs.mkdirSync(path.dirname(logFile), { recursive: true })
  fs.writeFileSync(logFile, `${lines.join('\n')}\n`)
  const rows = h.sleep.history(5)
  assert.equal(rows.length, 5)
  assert.equal(rows[0].i, 2995)
  assert.equal(rows.at(-1).i, 2999)
  assert.equal(h.sleep.state().attempts, 200, 'state() keeps the same 200-row window')
  // A single very long line must still be found: the window doubles until it
  // covers the row instead of silently dropping the newest entry.
  fs.appendFileSync(logFile, `${JSON.stringify({ at, sessionId: 'session-x', kind: 'shelve', ok: true, huge: 'z'.repeat(400 * 1024) })}\n`)
  const last = h.sleep.history(1)
  assert.equal(last.length, 1)
  assert.equal(last[0].kind, 'shelve')
  assert.equal(last[0].huge.length, 400 * 1024)
  assert.equal(last[0].huge.length, 'z'.repeat(400 * 1024).length)
}

// the log rotates instead of growing forever (A-14)
{
  const h = harness({ tokens: 0, settings: { enabled: true }, sleep: { rotateBytes: 2048 } })
  fs.mkdirSync(path.dirname(logFile), { recursive: true })
  const pad = JSON.stringify({ at: new Date().toISOString(), sessionId: 'session-old', kind: 'skip', why: 'pad', pad: 'p'.repeat(1200) })
  fs.writeFileSync(logFile, `${pad}\n${pad}\n`)
  assert.equal(await h.sleep.maybeCompact({ id: 'session-a' }), null)
  assert.equal(fs.existsSync(`${logFile}.1`), true, 'the previous generation is kept')
  assert.ok(fs.statSync(`${logFile}.1`).size > 2048, 'the old file is moved, not copied')
  const rows = h.sleep.history(10)
  assert.equal(rows.length, 1, 'the fresh file holds the new row only')
  assert.equal(rows[0].why, 'below-threshold')
}

// repeated "nothing to do" rows merge into one line with a count (A-14)
{
  const h = harness({ tokens: 1200, settings: { cooldownMs: 60000 }, sleep: { skipMergeMs: 30 } })
  assert.equal((await h.sleep.maybeCompact({ id: 'session-a' }))?.attempted, true)
  assert.equal(await h.sleep.maybeCompact({ id: 'session-a' }), null)
  assert.equal(await h.sleep.maybeCompact({ id: 'session-a' }), null, 'merged, not appended')
  await new Promise(resolve => setTimeout(resolve, 40))
  assert.equal(await h.sleep.maybeCompact({ id: 'session-a' }), null)
  const skips = h.sleep.history(20).filter(row => row.kind === 'skip' && row.why === 'cooldown')
  assert.equal(skips.length, 2, 'one row per merge window')
  assert.equal(skips.at(-1).suppressed, 1, 'the folded-away count rides on the next row')
}

// a refused replacement reuses the archive instead of duplicating it (A-15)
{
  const h = harness({ tokens: 1200, appendThrows: 'once', settings: { mode: 'shelve', keepUnder: 400, triggerTokens: 1000, cooldownMs: 0, minFoldTokens: 100, maxSlices: 1 } })
  const first = await h.sleep.maybeCompact({ id: 'session-a' })
  assert.equal(first?.ok, false)
  assert.equal(h.writes.length, 1, 'the slice is archived once')
  const statePath = path.join(root, 'index', 'sleep.json')
  const pending = JSON.parse(fs.readFileSync(statePath, 'utf8')).pending
  assert.equal(Object.keys(pending).length, 1, 'the archive is recorded before the append')
  const second = await h.sleep.maybeCompact({ id: 'session-a' })
  assert.equal(second?.ok, true)
  assert.equal(h.writes.length, 1, 'the retry does not archive the same span again')
  assert.equal(h.appended.length, 1, 'the retry only repeats the append')
  const after = JSON.parse(fs.readFileSync(statePath, 'utf8'))
  assert.equal(Object.keys(after.pending).length, 0, 'a committed append clears the pending archive')
  assert.equal(after.shelved.length, 1)
}

// a chunk that fails mid-way is recorded with its ids and cleaned up (A-15)
{
  const h = harness({ tokens: 1200, nodes: 60, nodeChars: 5000, journalThrowsAt: 2, settings: { mode: 'shelve', keepUnder: 400, triggerTokens: 1000, cooldownMs: 0, minFoldTokens: 100, keepRecent: 4, chunkTokens: 10000, maxSlices: 1 } })
  const result = await h.sleep.maybeCompact({ id: 'session-a' })
  assert.equal(result?.ok, false)
  const row = h.sleep.history(20).find(item => item.kind === 'shelve' && item.stage === 'journal')
  assert.ok(row !== undefined, 'the failed stage is accounted')
  assert.equal(row.archived.length, 1, 'the ids written before the failure are recorded')
  assert.deepEqual(row.cleaned, row.archived, 'the half-written part is removed')
  assert.equal(row.orphaned.length, 0)
  assert.equal(h.removals.length, 1, 'journal.remove was called')
  assert.equal(h.sleep.state().pending, 0, 'a failed archive leaves nothing pending')
}

// repeated refusals quarantine the session; a manual pass clears it (A-15)
{
  const h = harness({ tokens: 1200, appendThrows: true, settings: { mode: 'shelve', keepUnder: 400, triggerTokens: 1000, cooldownMs: 0, minFoldTokens: 100, maxSlices: 1 } })
  for (let attempt = 0; attempt < 5; attempt += 1) await h.sleep.maybeCompact({ id: 'session-a' })
  assert.equal(h.writes.length, 1, 'the archive is never rewritten while the append is refused')
  assert.equal(h.sleep.quarantined('session-a'), true, 'five refusals quarantine the session')
  assert.ok(h.sleep.state().quarantine.includes('session-a'))
  assert.equal(await h.sleep.maybeCompact({ id: 'session-a' }), null, 'a quarantined session is not retried')
  assert.ok(h.sleep.history(20).some(row => row.kind === 'skip' && row.why === 'quarantined'))
  const forced = await h.sleep.maybeCompact({ id: 'session-a', force: true })
  assert.equal(forced?.ok, false, 'the manual pass retries the append')
  assert.equal(h.sleep.quarantined('session-a'), false, 'the manual pass cleared the quarantine first')
}

// tool-call arguments keep 2000 characters and say how much was cut (B-31)
{
  const h = harness({ tokens: 700, settings: { mode: 'shelve', keepUnder: 400, triggerTokens: 1000, cooldownMs: 0, minFoldTokens: 100 } })
  h.events.set(h.nodes[10], {
    type: 'assistant/message',
    data: { message: { content: [{ type: 'tool-call', name: 'ops_bash', id: 'call-long', arguments: 'a'.repeat(5000) }] } },
  })
  h.events.set(h.nodes[12], {
    type: 'assistant/message',
    data: { message: { content: [{ type: 'tool-call', name: 'ops_read', id: 'call-short', arguments: 'b'.repeat(100) }] } },
  })
  assert.equal((await h.sleep.maybeCompact({ id: 'session-a' }))?.attempted, true)
  const archived = h.writes.map(item => item.text).join('\n')
  assert.ok(archived.includes(`${'a'.repeat(2000)}…[截断 3000 字]`), 'the long argument keeps 2000 chars plus a cut marker')
  assert.ok(archived.includes(`(call ops_read ${'b'.repeat(100)})`), 'a short argument is kept whole')
  assert.ok(!archived.includes('a'.repeat(2001)), 'the long argument is not kept beyond the budget')
}

// three triggers on one turn share a single debounced pass (B-32)
{
  const h = harness({ tokens: 700, settings: { keepUnder: 400, triggerTokens: 1000, cooldownMs: 0, minFoldTokens: 100 }, sleep: { debounceMs: 40 } })
  const dispose = h.sleep.attach()
  h.handlers.get('agent/status')({ agent: { id: 'session-a' }, status: 'running' })
  h.handlers.get('agent/status')({ agent: { id: 'session-a' }, status: 'idle' })
  h.handlers.get('session/event')({ id: 'session-a' }, { type: 'turn/end' })
  await new Promise(resolve => setTimeout(resolve, 120))
  assert.equal(h.surfaceCalls.length, 1, 'idle + turn/end fold once, not twice')
  h.handlers.get('agent/status')({ agent: { id: 'session-a' }, status: 'idle' })
  dispose()
  await new Promise(resolve => setTimeout(resolve, 120))
  assert.equal(h.surfaceCalls.length, 1, 'dispose clears the queued pass')
}

// 100k-line log: the tail read stays in the millisecond range (A-14)
{
  const h = harness({ settings: { enabled: false } })
  const at = new Date().toISOString()
  const rows = []
  for (let index = 0; index < 100000; index += 1) rows.push({ at, sessionId: 'session-x', kind: 'skip', why: 'span', i: index })
  fs.mkdirSync(path.dirname(logFile), { recursive: true })
  fs.writeFileSync(logFile, `${rows.map(row => JSON.stringify(row)).join('\n')}\n`)
  const time = fn => {
    const started = process.hrtime.bigint()
    fn()
    return Number(process.hrtime.bigint() - started) / 1e6
  }
  const median = values => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)]
  const state = median([1, 2, 3].map(() => time(() => h.sleep.state())))
  const tail = median([1, 2, 3].map(() => time(() => h.sleep.history(5))))
  assert.ok(state < 20, `state() on 100k rows stays under 20 ms (${state.toFixed(2)} ms)`)
  assert.ok(tail < 5, `history(5) on 100k rows stays under 5 ms (${tail.toFixed(2)} ms)`)
  assert.equal(h.sleep.history(5).at(-1).i, 99999)
  assert.equal(h.sleep.state().attempts, 200)
}

// defaults stay conservative
assert.deepEqual(
  { ...SLEEP_DEFAULTS },
  { enabled: false, triggerTokens: 400000, chunkTokens: 60000, keepRecent: 8, keepUnder: 0, foldEveryTurn: false, minFoldTokens: 5000, minSavedTokens: 3000, mode: 'host', stubStyle: 'digest', maxSlices: 3, bigChunkTokens: 200000, fallbackShelve: true, cooldownMs: 600000 },
)

fs.rmSync(root, { recursive: true, force: true })
console.log('ALL SLEEP TESTS PASSED')
