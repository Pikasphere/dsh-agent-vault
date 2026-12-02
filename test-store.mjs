import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const { createStore, MemoryError, MEMORY_LIMIT } = await import(`file://${path.join(here, 'store.js').replace(/\\/g, '/')}`)

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-memory-test-'))
const memoryRoot = path.join(scratch, 'mem')
const knowledgeDir = path.join(scratch, 'kb')
const store = createStore({ rootDir: memoryRoot, knowledgeDir })

// registry
const agent = store.createAgent({ name: 'Refactor Assistant', description: 'keeps the tree clean' })
assert.match(agent.id, /^[a-z0-9][a-z0-9-]{0,63}$/)
assert.equal(agent.name, 'Refactor Assistant')
assert.equal(store.state().vaults.length, 1)
console.log('registry ok', agent.id)

// memory
const saved = store.writeMemory({ id: agent.id, content: 'Goal: split store. Done: memory layer. Next: UI.' })
assert.equal(saved.chars, 48)
assert.equal(store.state().vaults[0].memoryChars, 48)
assert.ok(store.state().vaults[0].memoryUpdatedAt !== '')
let tooLong = false
try {
  store.writeMemory({ id: agent.id, content: 'x'.repeat(MEMORY_LIMIT + 1) })
} catch (error) {
  tooLong = error instanceof MemoryError && error.code === 'memory-too-long'
}
assert.ok(tooLong, 'memory limit enforced')
assert.ok(fs.readFileSync(path.join(memoryRoot, 'memory', `${agent.id}.log.md`), 'utf8').includes('Next: UI'))
const withSession = store.writeMemory({ id: agent.id, content: 'session tagged save', sessionId: 'session-0123456789' })
const logNow = fs.readFileSync(path.join(memoryRoot, 'memory', `${agent.id}.log.md`), 'utf8')
assert.ok(logNow.includes('[session: session-0123456789]'), 'the audit log records the conversation')
assert.equal(withSession.chars, 'session tagged save'.length)
console.log('memory ok')

// knowledge create
const first = store.saveKnowledge({
  id: agent.id,
  title: 'Windows 沙箱 ACL 修复',
  content: 'icacls 需要先授予目录遍历权限，否则写入被拒绝。',
  tags: ['acl', 'windows'],
})
assert.equal(first.created, true)
assert.match(first.entry, /^[a-z0-9-]+$/)

const second = store.saveKnowledge({ id: agent.id, title: 'Bundle install', content: 'pnpm 链接目录，改完要重启宿主。' })
assert.equal(second.created, true)
assert.notEqual(second.entry, first.entry)
console.log('knowledge create ok', first.entry, second.entry)

// search / read
const hits = store.searchKnowledge({ id: agent.id, query: 'acl' })
assert.equal(hits.entries.length, 1)
assert.equal(hits.entries[0].id, first.entry)
assert.equal(store.searchKnowledge({ id: agent.id, query: 'nothing-here' }).entries.length, 0)
assert.equal(store.listKnowledge({ id: agent.id }).entries.length, 2)

const full = store.readKnowledge({ id: agent.id, entry: first.entry })
assert.equal(full.title, 'Windows 沙箱 ACL 修复')
assert.ok(full.content.includes('icacls'))
assert.deepEqual(full.tags, ['acl', 'windows'])
console.log('search/read ok')

// refine keeps created
const refined = store.saveKnowledge({
  id: agent.id,
  entry: first.entry,
  title: 'Windows 沙箱 ACL 修复',
  content: 'icacls 需要先授予目录遍历权限；随后用 dsh 的 diagnose 技能复核。',
  tags: ['acl', 'windows', 'sandbox'],
})
assert.equal(refined.created, false)
const after = store.readKnowledge({ id: agent.id, entry: first.entry })
assert.ok(after.content.includes('diagnose'))
assert.equal(after.created, full.created)
console.log('refine ok')

// settings: custom directory takes effect immediately, content is not moved
const other = path.join(scratch, 'kb2')
store.saveSettings({ knowledgeDir: other })
assert.equal(store.state().knowledgeDir, path.resolve(other))
assert.equal(store.listKnowledge({ id: agent.id }).entries.length, 0)
store.saveSettings({ knowledgeDir })
assert.equal(store.listKnowledge({ id: agent.id }).entries.length, 2)

// project-scoped knowledge: an explicit tag on write, an explicit filter on read
const projectEntry = store.saveKnowledge({
  id: agent.id,
  title: '项目作用域笔记',
  content: '只属于某个团队项目的经验。',
  project: 'p-abcd1234',
})
assert.equal(projectEntry.project, 'p-abcd1234')
const scoped = store.listKnowledge({ id: agent.id, project: 'p-abcd1234' })
assert.equal(scoped.entries.length, 1)
assert.equal(scoped.entries[0].id, projectEntry.entry)
assert.equal(store.listKnowledge({ id: agent.id }).entries.length, 3)
assert.equal(store.searchKnowledge({ id: agent.id, query: '项目作用域', project: 'p-abcd1234' }).entries.length, 1)
assert.equal(store.searchKnowledge({ id: agent.id, query: '项目作用域', project: 'p-zzzz9999' }).entries.length, 0)
assert.throws(
  () => store.saveKnowledge({ id: agent.id, content: 'x', project: 'nope' }),
  error => error instanceof MemoryError && error.code === 'bad-project',
)

// recall defaults survive an empty file, and a partial patch keeps the rest
assert.deepEqual(store.state().recall, { mode: 'hybrid', lexicalWeight: 0.6, semanticWeight: 0.4, minCosine: 0.45, sessionMinCosine: 0.55, vectorSources: ['journal', 'log'], rrfK: 20, titleWeight: 0, heat: 0.25, dedupe: 0, mmr: 0, sessions: false })
store.saveSettings({ recall: { mode: 'lexical' } })
assert.deepEqual(store.state().recall, { mode: 'lexical', lexicalWeight: 0.6, semanticWeight: 0.4, minCosine: 0.45, sessionMinCosine: 0.55, vectorSources: ['journal', 'log'], rrfK: 20, titleWeight: 0, heat: 0.25, dedupe: 0, mmr: 0, sessions: false })
store.saveSettings({ recall: { mode: 'sideways', minCosine: 9, lexicalWeight: -3 } })
assert.deepEqual(store.state().recall, { mode: 'lexical', lexicalWeight: 0, semanticWeight: 0.4, minCosine: 1, sessionMinCosine: 0.55, vectorSources: ['journal', 'log'], rrfK: 20, titleWeight: 0, heat: 0.25, dedupe: 0, mmr: 0, sessions: false })
store.saveSettings({ recall: { rrfK: 0 } })
assert.equal(store.state().recall.rrfK, 1)
store.saveSettings({ recall: { rrfK: 9999 } })
assert.equal(store.state().recall.rrfK, 200)
// the title blend is capped at 0.5: above that it stops being a blend and just
// re-embeds the title as the whole document
store.saveSettings({ recall: { titleWeight: 0.9 } })
assert.equal(store.state().recall.titleWeight, 0.5)
store.saveSettings({ recall: { titleWeight: -1 } })
assert.equal(store.state().recall.titleWeight, 0)
// heat is a tie-breaker, so it is capped at 0.5 for the same reason title blend is
store.saveSettings({ recall: { heat: 9 } })
assert.equal(store.state().recall.heat, 0.5)
store.saveSettings({ recall: { heat: -1 } })
assert.equal(store.state().recall.heat, 0)
store.saveSettings({ recall: { dedupe: 2, mmr: -3 } })
assert.equal(store.state().recall.dedupe, 1)
assert.equal(store.state().recall.mmr, 0)
store.saveSettings({ recall: { heat: 0.25, dedupe: 0, mmr: 0 } })
store.saveSettings({ recall: { mode: 'hybrid' } })
console.log('settings ok')

// selection
store.saveSettings({ activeVault: agent.id })
assert.equal(store.state().activeVault, agent.id)
assert.equal(store.resolveVault({}).id, agent.id)
store.saveSettings({ activeVault: '' })
let noActive = false
try {
  store.resolveVault({})
} catch (error) {
  noActive = error instanceof MemoryError && error.code === 'no-active-vault'
}
assert.ok(noActive)
console.log('selection ok')

// validation
let traversal = false
try {
  store.readKnowledge({ id: agent.id, entry: '../../agents' })
} catch (error) {
  traversal = error instanceof MemoryError && error.code === 'bad-entry'
}
assert.ok(traversal, 'entry id traversal rejected')
let unknown = false
try {
  store.writeMemory({ id: 'nope', content: 'x' })
} catch (error) {
  unknown = error instanceof MemoryError && error.code === 'no-vault'
}
assert.ok(unknown)
console.log('validation ok')

// delete
store.deleteAgent({ id: agent.id, deleteKnowledge: true })
assert.equal(store.state().vaults.length, 0)
assert.equal(fs.existsSync(path.join(knowledgeDir, agent.id)), false)
assert.equal(fs.existsSync(path.join(memoryRoot, 'memory', `${agent.id}.md`)), false)
console.log('delete ok')

// A truncated binding list is how the oldest conversations get orphaned: their
// binding still resolves, but the owner map built from the list no longer has
// them, so they drop out of recall. The internal default must be the full set.
{
  const wide = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-bindings-'))
  const bound = createStore({ rootDir: wide })
  const made = bound.createAgent({ name: 'binder' })
  for (let index = 0; index < 51; index += 1) {
    bound.setBinding({ sessionId: `session-${String(index).padStart(3, '0')}`, agentId: made.id })
  }
  const all = bound.listBindings()
  assert.equal(all.length, 51, `internal list returns every binding, got ${all.length}`)
  assert.equal(bound.listBindings({ limit: 50 }).length, 50)
  assert.equal(all[0].sessionId, 'session-000', 'the oldest binding is still listed')
  assert.equal(bound.state().bindings.length, 50, 'the panel payload stays paginated')
  assert.equal(bound.bindingOf('session-000'), made.id, 'and the old session still resolves')
  fs.rmSync(wide, { recursive: true, force: true })
}

// A corrupted registry is set aside instead of being silently replaced by the
// next write, and the store keeps working on an empty registry afterwards.
{
  const corruptRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-corrupt-'))
  fs.writeFileSync(path.join(corruptRoot, 'agents.json'), '{"version":1,"agents":[', 'utf8')
  const damaged = createStore({ rootDir: corruptRoot, knowledgeDir: path.join(corruptRoot, 'kb') })
  let noAgent = false
  try {
    damaged.resolveVault({})
  } catch (error) {
    noAgent = error instanceof MemoryError && error.code === 'no-active-vault'
  }
  assert.ok(noAgent)
  const quarantined = fs.readdirSync(corruptRoot).filter(name => name.startsWith('agents.json.corrupt-'))
  assert.equal(quarantined.length, 1, 'damaged registry is quarantined, not overwritten')
  const afterCorrupt = damaged.createAgent({ name: 'After corrupt' })
  assert.equal(damaged.state().vaults.length, 1)
  assert.equal(damaged.state().vaults[0].id, afterCorrupt.id)
  fs.rmSync(corruptRoot, { recursive: true, force: true })
}

// Array-shaped bindings used to be accepted and then silently dropped: `[]` is
// an object, so setBinding attached a property that JSON.stringify never wrote.
{
  const shapeRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-shape-'))
  fs.writeFileSync(path.join(shapeRoot, 'bindings.json'), JSON.stringify({ version: 1, sessions: [] }), 'utf8')
  const shaped = createStore({ rootDir: shapeRoot, knowledgeDir: path.join(shapeRoot, 'kb') })
  const made = shaped.createAgent({ name: 'Shape' })
  const bound = shaped.setBinding({ sessionId: 's-shape-1', agentId: made.id })
  assert.equal(bound.agentId, made.id, 'setBinding reports the id it actually persisted')
  const raw = JSON.parse(fs.readFileSync(path.join(shapeRoot, 'bindings.json'), 'utf8'))
  assert.equal(Array.isArray(raw.sessions), false, 'bindings are stored as an object again')
  assert.equal(raw.sessions['s-shape-1'], made.id)
  assert.ok(
    fs.readdirSync(shapeRoot).some(name => name.startsWith('bindings.json.corrupt-')),
    'the array-shaped file is quarantined',
  )
  fs.rmSync(shapeRoot, { recursive: true, force: true })
}

// session ids that reach a path join are validated before any file is touched
{
  const idRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-ids-'))
  const guarded = createStore({ rootDir: idRoot, knowledgeDir: path.join(idRoot, 'kb') })
  const owner = guarded.createAgent({ name: 'Owner' })
  for (const bad of ['../../victim', '..', '.', 'a/b', 'a\\b', 'a\u0000b', 'x'.repeat(129)]) {
    assert.throws(
      () => guarded.setBinding({ sessionId: bad, agentId: owner.id }),
      error => error instanceof MemoryError && error.code === 'bad-session',
      `rejected session id ${JSON.stringify(bad)}`,
    )
  }
  assert.equal(fs.existsSync(path.join(idRoot, '.agent-vault.lock')), false, 'a rejected id does not take the lock')
  const good = guarded.setBinding({ sessionId: 'session-ok.1:2_x', agentId: owner.id })
  assert.equal(good.agentId, owner.id)
  fs.rmSync(idRoot, { recursive: true, force: true })
}

// `~` in a configured path means the home directory, not a literal folder
{
  const tilde = createStore({ rootDir: '~/dsh-batch1-tilde', knowledgeDir: '~/dsh-batch1-kb' })
  assert.equal(tilde.root, path.join(os.homedir(), 'dsh-batch1-tilde'))
  assert.equal(tilde.state().knowledgeDir, path.join(os.homedir(), 'dsh-batch1-kb'))
}

// state() builds every vault's knowledge count from ONE scan of the knowledge
// directory: the counts must match a per-agent filter of allKnowledge(), and
// adding/deleting an entry must be visible on the next state().
{
  const countRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-counts-'))
  const countStore = createStore({ rootDir: countRoot, knowledgeDir: path.join(countRoot, 'kb') })
  const makers = []
  for (let index = 0; index < 6; index += 1) makers.push(countStore.createAgent({ name: `Counter ${index}` }))
  for (let index = 0; index < 20; index += 1) {
    countStore.saveKnowledge({ id: makers[index % makers.length].id, title: `entry ${index}`, content: `body ${index}` })
  }
  const snapshot = countStore.state()
  const all = countStore.allKnowledge()
  assert.equal(snapshot.vaults.length, 6)
  assert.equal(snapshot.knowledgeCount, all.length, 'the total comes from the same scan')
  for (const vault of snapshot.vaults) {
    const expected = all.filter(entry => entry.agent === vault.id).length
    assert.equal(vault.knowledgeCount, expected, `${vault.id} count matches a per-agent filter`)
  }
  // random sample of 5 vaults, same assertion
  const sample = snapshot.vaults.slice().sort(() => Math.random() - 0.5).slice(0, 5)
  for (const vault of sample) {
    assert.equal(vault.knowledgeCount, all.filter(entry => entry.agent === vault.id).length)
  }
  const owner = makers[0].id
  const before = countStore.state().vaults.find(vault => vault.id === owner).knowledgeCount
  const extra = countStore.saveKnowledge({ id: owner, title: 'late entry', content: 'written after the snapshot' })
  assert.equal(countStore.state().vaults.find(vault => vault.id === owner).knowledgeCount, before + 1)
  assert.equal(countStore.state().knowledgeCount, all.length + 1)
  countStore.deleteKnowledge({ entry: extra.entry })
  assert.equal(countStore.state().vaults.find(vault => vault.id === owner).knowledgeCount, before)
  assert.equal(countStore.state().knowledgeCount, all.length)
  fs.rmSync(countRoot, { recursive: true, force: true })
}

fs.rmSync(scratch, { recursive: true, force: true })
console.log('ALL STORE TESTS PASSED')
