/** Rank, recall, checkpoint isolation and the index cursor. */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const load = name => import(`file://${path.join(here, name).replace(/\\/g, '/')}`)
const { tokenize, scoreEntry, decay, rank, snippet } = await load('rank.js')
const { createStore } = await load('store.js')
const { createJournals } = await load('journal.js')
const { createRecall } = await load('recall.js')
const { extractEntities } = await load('graph.js')

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-memory-recall-'))
const knowledgeDir = path.join(scratch, 'kb')
const store = createStore({ rootDir: path.join(scratch, 'mem'), knowledgeDir })
const agent = store.createAgent({ name: 'Recall' })
const journals = createJournals({ rootDir: store.root })
const recall = createRecall({ rootDir: store.root, store, journals })

// ── tokenizer ───────────────────────────────────────────────────────────────
assert.deepEqual(tokenize('归档与取消归档'), ['归档', '档与', '与取', '取消', '消归'])
assert.deepEqual(tokenize('dsh-agent-vault 的 RAG'), ['dsh-agent-vault', 'rag'])
assert.deepEqual(tokenize('   '), [])
assert.ok(!tokenize('the and 的').includes('the'), 'stopwords are dropped')

// ── scoring ─────────────────────────────────────────────────────────────────
const tokens = tokenize('archive')
const titleHit = scoreEntry({ title: 'archive notes', text: '' }, tokens)
const bodyHit = scoreEntry({ title: 'notes', text: 'archive archive archive' }, tokens)
assert.ok(titleHit > bodyHit, `a title hit outweighs repeated body hits (${titleHit} vs ${bodyHit})`)
const oneOfThree = scoreEntry({ title: 'alpha', text: 'alpha beta' }, tokenize('alpha beta gamma'))
const allThree = scoreEntry({ title: 'alpha', text: 'alpha beta gamma' }, tokenize('alpha beta gamma'))
assert.ok(allThree > oneOfThree, 'covering every query term wins')
assert.equal(scoreEntry({ title: 'unrelated', text: 'nothing' }, tokens), 0)
assert.equal(scoreEntry({ title: 'x', text: 'archive' }, []), 0)

// ── decay ───────────────────────────────────────────────────────────────────
const now = Date.parse('2026-06-01T00:00:00.000Z')
assert.equal(decay('2026-06-01T00:00:00.000Z', now), 1)
assert.equal(decay('2026-05-02T00:00:00.000Z', now), 0.5)
assert.ok(decay('not-a-date', now) === 0.5)

// ── rank ────────────────────────────────────────────────────────────────────
const rows = rank(
  [
    { id: 'a', at: '2026-05-31T00:00:00.000Z', title: 'kv cache', text: 'system prompt ordering' },
    { id: 'b', at: '2026-01-01T00:00:00.000Z', title: 'kv cache', text: 'system prompt ordering' },
    { id: 'c', at: '2026-05-31T00:00:00.000Z', title: 'unrelated', text: 'nothing here' },
  ],
  'kv cache',
)
assert.deepEqual(rows.map(row => row.entry.id), ['a', 'b'], 'fresh beats stale, non-matches dropped')
assert.ok(rows[0].score > rows[1].score)

// ── journal: checkpoints live in their own file ─────────────────────────────
journals.write({ id: agent.id, title: 'note one', text: 'right-click menu: archive and unarchive shipped' })
journals.write({ id: agent.id, kind: 'checkpoint', title: 'checkpoint', text: 'authoritative state' })
assert.equal(fs.existsSync(path.join(store.root, 'checkpoints', `${agent.id}.jsonl`)), true)
assert.equal(journals.notes(agent.id).length, 1, 'notes exclude checkpoints')
assert.equal(journals.count(agent.id), 2, 'count still sees both')

// A pre-2.0 file mixing kinds is migrated on first touch, without duplication.
const legacyRoot = path.join(scratch, 'legacy')
fs.mkdirSync(path.join(legacyRoot, 'journal'), { recursive: true })
const legacy = [
  { id: 'j-aaaa1', at: '2026-01-01T00:00:00.000Z', kind: 'note', title: 'old note', text: 'kept' },
  { id: 'j-aaaa2', at: '2026-01-02T00:00:00.000Z', kind: 'checkpoint', title: 'old checkpoint', text: 'moved' },
  { id: 'j-aaaa3', at: '2026-01-03T00:00:00.000Z', kind: 'note', title: 'new note', text: 'kept too' },
]
fs.writeFileSync(
  path.join(legacyRoot, 'journal', `${agent.id}.jsonl`),
  legacy.map(entry => `${JSON.stringify(entry)}\n`).join(''),
  'utf8',
)
const legacyJournals = createJournals({ rootDir: legacyRoot })
assert.equal(legacyJournals.count(agent.id), 3)
assert.equal(legacyJournals.notes(agent.id).length, 2, 'migration keeps notes in place')
const moved = fs
  .readFileSync(path.join(legacyRoot, 'checkpoints', `${agent.id}.jsonl`), 'utf8')
  .trim()
  .split('\n')
  .map(line => JSON.parse(line).id)
assert.deepEqual(moved, ['j-aaaa2'], 'exactly the checkpoint moved, once')
// Idempotent: asking twice does not duplicate.
legacyJournals.notes(agent.id)
const again = fs.readFileSync(path.join(legacyRoot, 'checkpoints', `${agent.id}.jsonl`), 'utf8').trim().split('\n')
assert.equal(again.length, 1, 'second touch does not duplicate the checkpoint')

// ── recall over journal + log + knowledge ───────────────────────────────────
store.writeMemory({ id: agent.id, content: 'archived the sidebar row menu today', note: 'progress' })
store.saveKnowledge({ id: agent.id, title: 'Sidebar context menu', content: 'right-click selection archives rows', tags: ['ui'] })

const hits = await recall.search({ id: agent.id, query: 'archive' })
assert.ok(hits.total >= 3, `query hits every source (got ${hits.total})`)
assert.deepEqual(hits.results.map(item => item.src).sort(), ['journal', 'knowledge', 'log'])
assert.equal(hits.results[0].via, 'lexical')
assert.ok(hits.results.every(item => item.score > 0))

const journalOnly = await recall.search({ id: agent.id, query: 'right-click', source: 'journal' })
assert.deepEqual(journalOnly.results.map(item => item.src), ['journal'])
assert.equal(journalOnly.results[0].preview.includes('right-click'), true)

const checkpointHit = await recall.search({ id: agent.id, query: 'authoritative state' })
assert.equal(checkpointHit.results.some(item => item.title === 'checkpoint'), false, 'a checkpoint is never recalled')

const knowledgeOnly = await recall.search({ id: agent.id, query: 'right-click', source: 'knowledge' })
assert.deepEqual(knowledgeOnly.results.map(item => item.src), ['knowledge'])
assert.equal(knowledgeOnly.results[0].id.startsWith('side'), true)

const limited = await recall.search({ id: agent.id, query: 'archive', limit: 1 })
assert.equal(limited.results.length, 1)
assert.ok(limited.total > 1, 'total reports every match, not the page')

const since = await recall.search({ id: agent.id, query: 'archive', since: '2000-01-01T00:00:00.000Z' })
assert.ok(since.total > 0)
const future = await recall.search({ id: agent.id, query: 'archive', since: '2999-01-01T00:00:00.000Z' })
assert.equal(future.total, 0)
// V4-A1: a session id that would escape the index is rejected at the entry.
await assert.rejects(
  () => recall.search({ id: agent.id, query: 'archive', sessionId: '../../etc' }),
  /invalid session id/,
)

// Deleting a note invalidates the cache on the next search.
const doomed = journals.write({ id: agent.id, title: 'temporary', text: 'obsolete archive wording' })
assert.ok((await recall.search({ id: agent.id, query: 'obsolete' })).total > 0)
journals.remove({ id: agent.id, entry: doomed.id })
assert.equal((await recall.search({ id: agent.id, query: 'obsolete' })).total, 0, 'removal is visible immediately')

// ── open: the full record behind a hit (panel expand view) ──────────────────
const openedKnowledge = recall.open({ id: agent.id, src: 'knowledge', entry: knowledgeOnly.results[0].id })
assert.equal(openedKnowledge.src, 'knowledge')
assert.equal(openedKnowledge.text.includes('right-click'), true)
assert.equal(openedKnowledge.title, 'Sidebar context menu')
const openedLog = recall.open({ id: agent.id, src: 'log', entry: hits.results.find(item => item.src === 'log').id })
assert.ok(openedLog.text.length > 0)
assert.equal(recall.open({ id: agent.id, src: 'log', entry: 'm-999' }), null, 'unknown id returns null')
assert.equal(recall.open({ id: agent.id, src: 'nope', entry: 'x' }), null, 'unknown source returns null')

// ── index state ─────────────────────────────────────────────────────────────
const built = await recall.reindex()
assert.ok(built.total >= 3)
assert.ok(fs.existsSync(path.join(store.root, 'index', 'state.json')))
assert.equal(built.sources[`journal:${agent.id}`], 1)
const state = recall.state()
assert.equal(state.builtAt, built.builtAt)
assert.ok(state.cached.length > 0)
assert.equal(state.expand, 1, 'graph expansion is on by default')
assert.equal(fs.existsSync(path.join(store.root, 'index', 'aliases.json')), true, 'reindex creates the alias map')

// ── graph expansion (§6.5) ──────────────────────────────────────────────────
// Entity extraction is by shape, and generic shapes are dropped so the graph
// does not fuse into one blob.
assert.equal(extractEntities('json node windows true').size, 0, 'generic words are not entities')
const shapes = extractEntities('see E:\\Projects\\dsh-agent-vault\\index.js and j-ab12, agent-6sbx')
assert.equal(shapes.has('e:/projects/dsh-agent-vault/index.js'), true, 'windows path is an entity')
assert.equal(shapes.has('j-ab12'), true, 'journal id is an entity')
assert.equal(shapes.has('agent-6sbx'), true, 'agent id is an entity')

// Entity bridge: the query only speaks A's language; B shares the repo name.
const bridgeA = journals.write({ id: agent.id, title: 'widget memory', text: 'the widget writes dsh-agent-vault notes' })
const bridgeB = journals.write({ id: agent.id, title: 'clone day', text: 'cloned dsh-agent-vault again' })
const lexicalOnly = await recall.search({ id: agent.id, query: 'widget', expand: 0 })
assert.equal(lexicalOnly.expand, 0)
assert.ok(lexicalOnly.results.every(item => item.via === 'lexical'))
assert.equal(lexicalOnly.results.some(item => item.id === bridgeB.id), false, 'expand:0 stays lexical')
const bridged = await recall.search({ id: agent.id, query: 'widget' })
assert.equal(bridged.expand, 1)
const bridgeRow = bridged.results.find(item => item.id === bridgeB.id)
assert.ok(bridgeRow, 'the shared repo name pulls the other note in')
assert.equal(bridgeRow.via, 'entity')
assert.equal(bridgeRow.why.hub, 'dsh-agent-vault')
assert.ok(bridgeRow.score < bridged.results.find(item => item.id === bridgeA.id).score, 'a neighbour ranks under its seed')

// Reference bridge: a knowledge entry cites a journal id.
const cited = journals.write({ id: agent.id, title: 'cited target', text: 'the plugin manager path is the junction' })
store.saveKnowledge({ id: agent.id, title: 'Install citation', content: `follow ${cited.id} before changing the path` })
const refHit = await recall.search({ id: agent.id, query: 'citation' })
const refRow = refHit.results.find(item => item.id === cited.id)
assert.ok(refRow, 'a cited note is pulled in')
assert.equal(refRow.via, 'ref')
assert.equal(refRow.why.hub, cited.id)

// Alias: hand-written equivalence, the whole query is Chinese and matches nothing lexically.
fs.writeFileSync(
  path.join(store.root, 'index', 'aliases.json'),
  JSON.stringify({ 小鲸鱼: ['dsh-whale-widget'] }),
  'utf8',
)
const whale = journals.write({ id: agent.id, title: 'whale widget pet', text: 'dsh-whale-widget release 0.6.8 ships the pet' })
journals.write({ id: agent.id, kind: 'checkpoint', title: 'checkpoint', text: 'dsh-whale-widget is authoritative state' })
const aliasHit = await recall.search({ id: agent.id, query: '小鲸鱼' })
assert.equal(aliasHit.results[0]?.id, whale.id, 'the alias turns the target into a hit')
assert.equal(aliasHit.results[0].via, 'alias')
assert.equal(aliasHit.results[0].why.hub, '小鲸鱼')
assert.equal(
  aliasHit.results.some(item => item.title === 'checkpoint'),
  false,
  'a checkpoint never joins the graph',
)

// The alias table is writable through recall's own ops (panel + agent_alias).
const tableBefore = recall.aliases()
assert.equal(tableBefore.table['小鲸鱼'][0], 'dsh-whale-widget')
const aliasSet = recall.aliasSet({ key: '小鲸鱼', targets: ['dsh-whale-widget', 'pet'] })
assert.deepEqual(aliasSet.targets, ['dsh-whale-widget', 'pet'])
assert.deepEqual(recall.aliases().table['小鲸鱼'], ['dsh-whale-widget', 'pet'])
const aliasAgain = await recall.search({ id: agent.id, query: '小鲸鱼' })
assert.equal(aliasAgain.results[0]?.id, whale.id, 'the written alias is live without a reindex')
assert.equal(recall.aliasRemove({ key: '小鲸鱼' }).removed, true)
assert.equal(recall.aliases().table['小鲸鱼'], undefined)
assert.equal(recall.aliasRemove({ key: '小鲸鱼' }).removed, false)
assert.equal(recall.aliasSet({ key: '小鲸鱼', targets: [] }).targets.length, 0, 'an empty target list deletes')

// V4-B5: three alias rows pointing at one target used to multiply the boost
// (1.2^3 = 1.728). One target expands once and one entry is nudged once.
{
  const aliasFile = path.join(store.root, 'index', 'aliases.json')
  const writeAliases = (table, bump) => {
    fs.writeFileSync(aliasFile, JSON.stringify(table), 'utf8')
    const stamp = new Date(Date.now() + 10_000 + bump * 1000)
    fs.utimesSync(aliasFile, stamp, stamp)
  }
  // Heat is off here: exposure boosts make three consecutive searches differ
  // for a reason unrelated to aliases.
  const aliasRecall = createRecall({ rootDir: store.root, store, journals, access: false })
  const target = journals.write({ id: agent.id, title: 'alias math', text: 'zqtoken 洪水 评估' })
  writeAliases({}, 1)
  const plain = await aliasRecall.search({ id: agent.id, query: 'zqtoken', expand: 0 })
  const plainScore = plain.results.find(item => item.id === target.id)?.score
  writeAliases({ 小鲸鱼: ['zqtoken'] }, 2)
  const one = await aliasRecall.search({ id: agent.id, query: '小鲸鱼 zqtoken' })
  const oneScore = one.results.find(item => item.id === target.id)?.score
  writeAliases({ 小鲸鱼: ['zqtoken'], 鲸鱼: ['zqtoken'], 鲸: ['zqtoken'] }, 3)
  const many = await aliasRecall.search({ id: agent.id, query: '小鲸鱼 鲸鱼 鲸 zqtoken' })
  const manyScore = many.results.find(item => item.id === target.id)?.score
  assert.ok(plainScore > 0 && oneScore > 0 && manyScore > 0, 'the target is found every time')
  assert.ok(Math.abs(oneScore / plainScore - 1.2) < 0.0001, `one alias nudges by exactly 1.2 (${oneScore} / ${plainScore})`)
  assert.equal(manyScore, oneScore, 'duplicate alias targets do not multiply')
  writeAliases({}, 4)
}

// A memory save records the conversation it came from, so a log hit can jump back.
store.writeMemory({ id: agent.id, content: 'the log entry remembers its session', sessionId: 'session-abcdef01' })
const logged = await recall.search({ id: agent.id, query: 'remembers its session', source: 'log' })
assert.equal(logged.results[0]?.src, 'log')
assert.equal(logged.results[0]?.sessionId, 'session-abcdef01', 'log rows carry the session id')
assert.equal(recall.open({ id: agent.id, src: 'log', entry: logged.results[0].id })?.sessionId, 'session-abcdef01')

// Expansion is capped and every extra carries a reason.
for (const row of (await recall.search({ id: agent.id, query: 'dsh-agent-vault', limit: 25 })).results) {
  if (row.via === 'lexical') continue
  assert.ok(Number.isFinite(row.why?.weight) && row.why.weight >= 0.35, 'edge weight is reported and above the floor')
}

// A long body previews the window around the match, not its first 160 chars.
{
  const body = `${'无关内容 '.repeat(40)}这里提到 zstd 帧与压缩${' 后续无关内容'.repeat(40)}`
  const cut = snippet(body, ['zstd'])
  assert.ok(cut.includes('zstd'), 'snippet keeps the match')
  assert.ok(cut.startsWith('…') && cut.endsWith('…'), 'both sides elided')
  assert.ok(cut.length <= 165, `snippet size ${cut.length}`)
  assert.equal(snippet('短文本', ['x']), '短文本')
  const hits = snippet(body, ['zstd', '压缩'])
  assert.ok(hits.includes('压缩'), 'densest window keeps both tokens')
  assert.ok(snippet(body, []).length <= 162, 'no tokens falls back to the head')
}

// ── message-level hits ──────────────────────────────────────────────────────
{
  const messages = [
    { seq: 1, role: 'user', at: '2026-10-20T10:00:00.000Z', text: '先跑一下测试' },
    { seq: 2, role: 'assistant', at: '2026-10-20T10:01:00.000Z', text: 'zstd 帧的尾巴被截断了，我补一个解析器' },
    { seq: 3, role: 'user', at: '2026-10-20T10:02:00.000Z', text: '好' },
  ]
  const stub = {
    entries: () => [{ id: 'session-x', sessionId: 'session-x', at: '2026-10-20T10:01:00.000Z', title: '会话 X', cwd: '/tmp/proj-a', text: messages.map(item => item.text).join(' ') }],
    messagesOf: sessionId => (sessionId === 'session-x' ? messages : []),
    all: sessionId => (sessionId === 'session-x' ? messages : []),
    list: () => [],
    root: '',
  }
  const scoped = createRecall({ rootDir: store.root, store, journals, transcripts: stub })
  const found = await scoped.search({ id: 'demo-agent', query: 'zstd 解析器', source: 'session', sessionId: 'session-x' })
  assert.equal(found.results.length, 1)
  assert.equal(found.results[0].hit?.seq, 2, 'hit points at the matching message')
  assert.equal(found.results[0].hit?.role, 'assistant')
  assert.ok(found.results[0].hit.text.includes('zstd'))
  const missed = await scoped.search({ id: 'demo-agent', query: '完全不存在的词', source: 'session', sessionId: 'session-x' })
  assert.equal(missed.results.length, 0)
  assert.deepEqual(scoped.messages('session-x').map(item => item.seq), [1, 2, 3])

  const map = scoped.sessionMap('session-x')
  assert.equal(map.turns.length, 2, 'one row per user turn')
  assert.equal(map.messages, 3)
  assert.equal(map.turns[1].round, 2)
  assert.ok(map.turns[1].text.startsWith('好'))

  const hits = scoped.sessionFind({ sessionId: 'session-x', query: 'zstd 解析器', limit: 10 })
  assert.equal(hits.total, 1)
  assert.equal(hits.results[0].seq, 2)
  assert.equal(hits.results[0].round, 1)
  assert.equal(hits.results[0].role, 'assistant')
  assert.equal(scoped.sessionFind({ sessionId: 'session-x', query: '   ' }).total, 0)
  assert.equal(scoped.sessionMap('session-unknown').turns.length, 0)
}

// ── since: a mixed-date block must not resurrect older text ─────────────────
{
  const messages = [
    { seq: 10, role: 'user', at: '2026-05-20T10:00:00.000Z', text: '五月的结论：琥珀色是缓存没刷新' },
    { seq: 11, role: 'assistant', at: '2026-05-20T10:01:00.000Z', text: '对，琥珀色就是缓存里的旧值' },
    { seq: 12, role: 'user', at: '2026-06-02T10:00:00.000Z', text: '六月又出现了，这次是杜松盒子的问题' },
    { seq: 13, role: 'assistant', at: '2026-06-02T10:01:00.000Z', text: '杜松盒子这次是别的原因' },
  ]
  const stub = {
    entries: () => [{
      id: 'session-y',
      src: 'session',
      sessionId: 'session-y',
      cwd: '/tmp/proj-b',
      at: '2026-06-02T10:01:00.000Z',
      title: '混合日期块',
      text: messages.map(item => `${item.role === 'user' ? '用户' : '助手'}：${item.text}`).join('\n'),
      span: [10, 13],
    }],
    messagesOf: () => messages,
    all: () => messages,
    list: () => [],
    root: '',
  }
  const mixed = createRecall({ rootDir: store.root, store, journals, vectors: false, transcripts: stub })
  const mayOnly = await mixed.search({ id: 'demo-agent', query: '琥珀色 缓存', source: 'session', sessionId: 'session-y', since: '2026-06-01T00:00:00.000Z' })
  assert.equal(mayOnly.results.length, 0, 'may text inside a june block is not resurrected')
  const june = await mixed.search({ id: 'demo-agent', query: '杜松盒子', source: 'session', sessionId: 'session-y', since: '2026-06-01T00:00:00.000Z' })
  assert.equal(june.results.length, 1, 'the june message still matches')
  assert.equal(june.results[0].hit?.seq, 12, 'the hit stays inside the filtered range')
  const may = await mixed.search({ id: 'demo-agent', query: '琥珀色', source: 'session', sessionId: 'session-y', since: '2026-05-01T00:00:00.000Z' })
  assert.equal(may.results.length, 1, 'a may floor still finds the may text')
}

// ── knowledge edited in place is re-read ────────────────────────────────────
{
  const file = path.join(knowledgeDir, 'inplace.md')
  const body = (text) => `# 原地编辑\n\n${text}\n`
  fs.writeFileSync(file, body('旧内容：琥珀色来自缓存'))
  const first = await recall.search({ id: agent.id, query: '琥珀色', source: 'knowledge' })
  assert.equal(first.results.length, 1)
  // Same directory, same filename, same size: only the file's mtime and text
  // change, which a directory stamp would not notice.
  fs.writeFileSync(file, body('新内容：杜松盒子来自别名'))
  const fresh = await recall.search({ id: agent.id, query: '杜松盒子', source: 'knowledge' })
  assert.equal(fresh.results.length, 1, 'in-place edit is visible to a running instance')
  const stale = await recall.search({ id: agent.id, query: '琥珀色', source: 'knowledge' })
  assert.equal(stale.results.length, 0, 'the old body is gone')
}

// ── ranking mode: settings are the default, an explicit argument wins ───────
{
  assert.equal(recall.state().mode, 'hybrid', 'defaults to hybrid')
  store.saveSettings({ recall: { mode: 'lexical' } })
  assert.equal(recall.state().mode, 'lexical', 'the panel switch is persisted in settings.json')
  const fromSettings = await recall.search({ id: agent.id, query: 'anything' })
  assert.equal(fromSettings.mode, 'lexical', 'search follows the persisted mode')
  const explicit = await recall.search({ id: agent.id, query: 'anything', mode: 'hybrid' })
  assert.equal(explicit.mode, 'hybrid', 'an explicit mode overrides the setting')
  store.saveSettings({ recall: { mode: 'hybrid' } })
  assert.deepEqual(store.state().recall, { mode: 'hybrid', lexicalWeight: 0.6, semanticWeight: 0.4, minCosine: 0.45, sessionMinCosine: 0.55, vectorSources: ['journal', 'log'], rrfK: 20, titleWeight: 0, heat: 0.25, dedupe: 0, mmr: 0, sessions: false })
}

// ── access counters (2.0.0-beta.4) ──────────────────────────────────────────
{
  const { createAccess } = await load('access.js')
  const accessRoot = path.join(scratch, 'access-unit')
  const first = createAccess({ rootDir: accessRoot, flushMs: 5 })
  first.record('journal:j-x', 'read')
  first.record('journal:j-x', 'exposed')
  assert.equal(first.stats('journal:j-x').opens, 1)
  assert.equal(first.stats('journal:j-x').exposed, 1)
  first.flush()
  const second = createAccess({ rootDir: accessRoot })
  assert.deepEqual(second.stats('journal:j-x')?.opens, 1, 'counters survive a reload')
  assert.equal(second.stats('journal:j-x')?.exposed, 1)
  assert.equal(second.stats('journal:unknown'), null)
}

// ── heat: a cited entry breaks a tie, a read breaks it back ─────────────────
{
  const heatRoot = path.join(scratch, 'heat')
  const heatStore = createStore({ rootDir: heatRoot })
  const heatAgent = heatStore.createAgent({ name: 'Heat' })
  const heatJournals = createJournals({ rootDir: heatStore.root })
  const stamp = new Date(Date.now() - 90 * 86400000).toISOString()
  // Written peer-first on purpose: with equal scores the file order decides, so
  // without heat the peer wins and only the heat term can move the cited one up.
  const lines = [
    { id: 'j-heat0002', at: stamp, kind: 'note', title: 'kv cache', text: 'kv cache policy' },
    { id: 'j-heat0001', at: stamp, kind: 'note', title: 'kv cache', text: 'kv cache policy' },
    { id: 'j-heat0003', at: stamp, kind: 'note', title: '引用', text: 'see j-heat0001 for the cache decision' },
  ]
  fs.mkdirSync(path.dirname(heatJournals.fileOf(heatAgent.id)), { recursive: true })
  fs.writeFileSync(heatJournals.fileOf(heatAgent.id), lines.map(line => `${JSON.stringify(line)}\n`).join(''), 'utf8')
  const heatRecall = createRecall({ rootDir: heatStore.root, store: heatStore, journals: heatJournals, vectors: false, transcripts: false })

  heatStore.saveSettings({ recall: { heat: 0 } })
  const cold = await heatRecall.search({ id: heatAgent.id, query: 'kv cache', expand: 0 })
  assert.deepEqual(cold.results.slice(0, 2).map(row => row.id), ['j-heat0002', 'j-heat0001'], 'with heat off the peer first in the file wins the tie')

  heatStore.saveSettings({ recall: { heat: 0.25 } })
  const hot = await heatRecall.search({ id: heatAgent.id, query: 'kv cache', expand: 0 })
  assert.deepEqual(hot.results.slice(0, 2).map(row => row.id), ['j-heat0001', 'j-heat0002'], 'a cited entry wins the tie')

  heatRecall.open({ id: heatAgent.id, src: 'journal', entry: 'j-heat0002' })
  heatRecall.open({ id: heatAgent.id, src: 'journal', entry: 'j-heat0002' })
  const read = await heatRecall.search({ id: heatAgent.id, query: 'kv cache', expand: 0 })
  assert.deepEqual(read.results.slice(0, 2).map(row => row.id), ['j-heat0002', 'j-heat0001'], 'two reads outweigh one citation')

  heatStore.saveSettings({ recall: { heat: 0 } })
  const off = await heatRecall.search({ id: heatAgent.id, query: 'kv cache', expand: 0 })
  assert.deepEqual(off.results.slice(0, 2).map(row => row.id), ['j-heat0002', 'j-heat0001'], 'heat: 0 restores the plain tie-break')

  // Drift guard: the exposure counter must not let repeated identical queries
  // reorder their own results.
  const stable = []
  for (let round = 0; round < 20; round += 1) {
    const page = await heatRecall.search({ id: heatAgent.id, query: 'kv cache', expand: 0 })
    stable.push(page.results[0].id)
  }
  assert.equal(new Set(stable).size, 1, 'twenty identical searches keep the same top-1')
}

// ── a read pulls the decay reference time forward, bounded at 180 days ──────
{
  const readRoot = path.join(scratch, 'read-decay')
  const readStore = createStore({ rootDir: readRoot })
  const readAgent = readStore.createAgent({ name: 'Read' })
  const readJournals = createJournals({ rootDir: readStore.root })
  const ancient = new Date(Date.now() - 400 * 86400000).toISOString()
  fs.mkdirSync(path.dirname(readJournals.fileOf(readAgent.id)), { recursive: true })
  fs.writeFileSync(
    readJournals.fileOf(readAgent.id),
    `${JSON.stringify({ id: 'j-old0001', at: ancient, kind: 'note', title: 'zstd', text: 'zstd dictionary' })}\n`,
    'utf8',
  )
  const readRecall = createRecall({ rootDir: readStore.root, store: readStore, journals: readJournals, vectors: false, transcripts: false })
  const before = await readRecall.search({ id: readAgent.id, query: 'zstd', expand: 0 })
  assert.equal(before.results[0]?.id, 'j-old0001')
  readRecall.open({ id: readAgent.id, src: 'journal', entry: 'j-old0001' })
  const after = await readRecall.search({ id: readAgent.id, query: 'zstd', expand: 0 })
  assert.ok(after.results[0].score > before.results[0].score * 5, `reading an old note revives it (${before.results[0].score} → ${after.results[0].score})`)
}

// ── dedupe / mmr reorder, never drop ────────────────────────────────────────
{
  const dupRoot = path.join(scratch, 'dedupe')
  const dupStore = createStore({ rootDir: dupRoot })
  const dupAgent = dupStore.createAgent({ name: 'Dup' })
  const dupJournals = createJournals({ rootDir: dupStore.root })
  const base = Date.now()
  const lines = [
    { id: 'j-dup0001', at: new Date(base).toISOString(), kind: 'note', title: 'kv cache', text: 'kv cache policy notes about prompt ordering' },
    { id: 'j-dup0002', at: new Date(base - 60000).toISOString(), kind: 'note', title: 'kv cache', text: 'kv cache policy notes about prompt ordering' },
    { id: 'j-dup0003', at: new Date(base - 120000).toISOString(), kind: 'note', title: 'kv cache 的另一面', text: 'kv cache eviction and capacity' },
  ]
  fs.mkdirSync(path.dirname(dupJournals.fileOf(dupAgent.id)), { recursive: true })
  fs.writeFileSync(dupJournals.fileOf(dupAgent.id), lines.map(line => `${JSON.stringify(line)}\n`).join(''), 'utf8')
  const dupRecall = createRecall({ rootDir: dupStore.root, store: dupStore, journals: dupJournals, vectors: false, transcripts: false })
  const plain = await dupRecall.search({ id: dupAgent.id, query: 'kv cache', expand: 0, limit: 3 })
  assert.deepEqual(plain.results.map(row => row.id), ['j-dup0001', 'j-dup0002', 'j-dup0003'])
  assert.equal(plain.total, 3, 'total is the pre-slice count')

  dupStore.saveSettings({ recall: { dedupe: 0.75 } })
  const deduped = await dupRecall.search({ id: dupAgent.id, query: 'kv cache', expand: 0, limit: 3 })
  assert.deepEqual(deduped.results.map(row => row.id), ['j-dup0001', 'j-dup0003', 'j-dup0002'], 'the duplicate is demoted, not dropped')
  assert.equal(deduped.total, 3, 'dedupe keeps total unchanged')
  assert.equal(deduped.results[0].id, 'j-dup0001', 'dedupe never touches rank 1')

  dupStore.saveSettings({ recall: { dedupe: 0, mmr: 0.2 } })
  const spread = await dupRecall.search({ id: dupAgent.id, query: 'kv cache', expand: 0, limit: 3 })
  assert.deepEqual(spread.results.map(row => row.id), ['j-dup0001', 'j-dup0003', 'j-dup0002'], 'MMR also prefers the distinct row')
  assert.equal(spread.results.length, 3, 'MMR reorders, it does not drop')
}


// Recency is stated on the row: a hit's age must travel with it.
{
  journals.write({ id: agent.id, title: '新鲜笔记', text: '归档信号 昨天刚测过' })
  const fresh = await recall.search({ id: agent.id, query: '归档信号' })
  assert.equal(typeof fresh.results[0]?.ageDays, 'number', 'every row carries ageDays')
  assert.equal(fresh.results[0].ageDays, 0, 'a note written now is zero days old')
  assert.equal(fresh.results[0].stale, undefined, 'fresh rows are not marked stale')
}

// A strong archive must take the conversation's vectors with it: the
// transcript is hidden from the workspace, so a searchable copy would outlive
// the thing it mirrors.
{
  const dir = path.join(store.root, 'index', 'sessions', 'session-gone')
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, 'vectors.bin'), Buffer.alloc(8))
  const removed = recall.forgetSession('session-gone')
  assert.equal(removed.removed, true)
  assert.equal(fs.existsSync(dir), false, 'vector dir deleted')
  assert.equal(recall.forgetSession('session-gone').removed, false, 'second call is a no-op')
  assert.equal(recall.forgetSession('').removed, false, 'empty id is a no-op')
}

// V4-A1: an id that escapes the index must never reach rmSync(recursive).
{
  const victim = path.join(scratch, 'victim')
  fs.mkdirSync(victim, { recursive: true })
  fs.writeFileSync(path.join(victim, 'important.txt'), 'precious')
  assert.deepEqual(recall.forgetSession('../../../victim'), { removed: false })
  assert.equal(fs.existsSync(path.join(victim, 'important.txt')), true, 'the escape target survives')
  assert.deepEqual(recall.forgetSession('..'), { removed: false })
}

// A hit's evidence must come from the block that matched, and must respect a
// `since` filter. Scanning the whole session attached an answer from years ago
// to a hit about today, which reads as a citation of something it is not.
{
  const messages = [
    { seq: 1, role: 'assistant', at: '2020-01-01T00:00:00.000Z', text: '上下文 归档 旧结论' },
    { seq: 900, role: 'user', at: '2026-06-01T00:00:00.000Z', text: '上下文 归档 新结论' },
  ]
  const scoped = createRecall({
    rootDir: store.root,
    store,
    journals,
    transcripts: {
      entries: () => [
        { id: 'session-1#900', src: 'session', at: '2026-06-01T00:00:00.000Z', title: '会话', tags: [], cwd: '/tmp/proj-c', text: '上下文 归档 新结论', sessionId: 'session-1', span: [900, 900] },
      ],
      messagesOf: () => messages,
    },
    vectors: false,
    embedder: null,
  })
  const found = await scoped.search({ id: agent.id, query: '上下文 归档', source: 'session', sessionId: 'session-1' })
  assert.equal(found.results[0]?.hit?.seq, 900, 'evidence stays inside the matched block')
  const cut = await scoped.search({ id: agent.id, query: '上下文 归档', source: 'session', sessionId: 'session-1', since: '2026-01-01T00:00:00.000Z' })
  assert.equal(cut.results[0]?.hit?.seq, 900, 'recent evidence survives the since filter')
}

// ── RAG 会话隔离（2026-12-02）──────────────────────────────────────────────
// Default mixed search must not contain conversation originals even when the
// transcript source is enabled. Opt-in mixed recall and explicit `source:
// 'session'` are scoped to the caller's own sessions in the *same workspace*.
{
  const rows = [
    { id: 'session-own-old#1', src: 'session', sessionId: 'session-own-old', cwd: '/tmp/old-project', at: '2026-01-01T00:00:00.000Z', title: '旧项目会话', text: '旧项目专属标记 OLDPROJECT', span: [1, 1] },
    { id: 'session-own-new#1', src: 'session', sessionId: 'session-own-new', cwd: '/tmp/new-project', at: '2026-06-01T00:00:00.000Z', title: '新项目会话', text: '新项目专属标记 NEWPROJECT', span: [1, 1] },
    { id: 'session-own-new2#1', src: 'session', sessionId: 'session-own-new2', cwd: '/tmp/new-project/', at: '2026-05-01T00:00:00.000Z', title: '同工作区旧会话', text: '同工作区标记 SAMEPROJECT', span: [1, 1] },
    { id: 'session-own-nows#1', src: 'session', sessionId: 'session-own-nows', cwd: '', at: '2026-05-01T00:00:00.000Z', title: '无工作区', text: '无工作区标记 UNKNOWNWS', span: [1, 1] },
    { id: 'session-foreign#1', src: 'session', sessionId: 'session-foreign', cwd: '/tmp/new-project', at: '2026-05-01T00:00:00.000Z', title: '别人的会话', text: '别的智能体标记 FOREIGNONLY', span: [1, 1] },
  ]
  const owners = {
    'session-own-old': 'demo-agent',
    'session-own-new': 'demo-agent',
    'session-own-new2': 'demo-agent',
    'session-own-nows': 'demo-agent',
    'session-foreign': 'other-agent',
  }
  const stub = {
    entries: agentId => rows.filter(row => (agentId === '' ? true : owners[row.sessionId] === agentId)),
    messagesOf: () => [],
    all: () => [],
    list: () => [],
    root: '',
  }
  const isolated = createRecall({ rootDir: store.root, store, journals, vectors: false, transcripts: stub })
  const sessionRowsOf = result => result.results.filter(row => row.src === 'session')

  // Default: no conversation originals, with or without a current session.
  store.saveSettings({ recall: { sessions: false } })
  const mixedDefault = await isolated.search({ id: 'demo-agent', query: 'OLDPROJECT', sessionId: 'session-own-new' })
  assert.equal(sessionRowsOf(mixedDefault).length, 0, 'mixed search excludes sessions by default')
  assert.equal(mixedDefault.sessionScope.enabled, false)
  assert.equal(mixedDefault.sessionScope.reason, 'disabled')
  const mixedNoSession = await isolated.search({ id: 'demo-agent', query: 'OLDPROJECT' })
  assert.equal(sessionRowsOf(mixedNoSession).length, 0, 'no current session cannot pull sessions in')
  assert.equal(mixedNoSession.sessionScope.reason, 'disabled')

  // Explicit targeted read: own session, exactly that one.
  const targeted = await isolated.search({ id: 'demo-agent', query: 'NEWPROJECT', source: 'session', sessionId: 'session-own-new' })
  assert.equal(sessionRowsOf(targeted).length, 1)
  assert.equal(sessionRowsOf(targeted)[0].sessionId, 'session-own-new')
  assert.equal(sessionRowsOf(targeted)[0].ownerBasis, 'explicit-session')
  // Own session in another workspace: explicit single-session read is allowed,
  // but it can never bring a second session or another project's text with it.
  const oldOwn = await isolated.search({ id: 'demo-agent', query: 'OLDPROJECT', source: 'session', sessionId: 'session-own-old' })
  assert.deepEqual(sessionRowsOf(oldOwn).map(row => row.sessionId), ['session-own-old'])
  // Another agent's session id is an explicit error, not a silent empty list.
  await assert.rejects(
    () => isolated.search({ id: 'demo-agent', query: 'FOREIGNONLY', source: 'session', sessionId: 'session-foreign' }),
    error => error?.code === 'not-owned',
  )
  // Explicit source without a current session: nothing can be attributed.
  const noCurrent = await isolated.search({ id: 'demo-agent', query: 'NEWPROJECT', source: 'session' })
  assert.equal(sessionRowsOf(noCurrent).length, 0)
  assert.equal(noCurrent.sessionScope.reason, 'no-current-session')

  // Opt-in mixed recall: only same-workspace own sessions, annotated.
  store.saveSettings({ recall: { sessions: true } })
  const enabled = await isolated.search({ id: 'demo-agent', query: 'SAMEPROJECT', sessionId: 'session-own-new' })
  assert.equal(enabled.sessionScope.enabled, true)
  assert.equal(enabled.sessionScope.basis, 'workspace')
  assert.equal(enabled.sessionScope.workspace, '/tmp/new-project')
  assert.ok(sessionRowsOf(enabled).length >= 1)
  assert.ok(sessionRowsOf(enabled).every(row => ['session-own-new', 'session-own-new2'].includes(row.sessionId)))
  assert.ok(sessionRowsOf(enabled).every(row => row.ownerBasis === 'workspace' && row.workspace === '/tmp/new-project'))
  const stillNoOld = await isolated.search({ id: 'demo-agent', query: 'OLDPROJECT', sessionId: 'session-own-new' })
  assert.equal(sessionRowsOf(stillNoOld).length, 0, 'an old project is never mixed into the current one')
  const unknownWorkspace = await isolated.search({ id: 'demo-agent', query: 'UNKNOWNWS', sessionId: 'session-own-nows' })
  assert.equal(sessionRowsOf(unknownWorkspace).length, 0)
  assert.equal(unknownWorkspace.sessionScope.reason, 'workspace-unknown')
  const panelMixed = await isolated.search({ id: 'demo-agent', query: 'SAMEPROJECT' })
  assert.equal(sessionRowsOf(panelMixed).length, 0, 'agent-level panel search has no workspace to compare')
  assert.equal(panelMixed.sessionScope.reason, 'no-current-session')
  store.saveSettings({ recall: { sessions: false } })

  // Diagnostics: the switch and the "no session vectors" guarantee are visible.
  const state = isolated.state()
  assert.equal(state.settings.sessions, false)
  assert.equal(state.sessionScope.vectors, false)
  assert.deepEqual(state.settings.vectorSources, ['journal', 'log'])
}

console.log('ALL RECALL TESTS PASSED')
