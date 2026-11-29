/** Room mention dispatch: @member wakes that agent's conversation with the room context. */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const { createRooms } = await import(`file://${path.join(here, 'rooms.js').replace(/\\/g, '/')}`)
const { createRoomDispatch } = await import(`file://${path.join(here, 'team', 'room-dispatch.js').replace(/\\/g, '/')}`)

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-memory-room-dispatch-'))
const rooms = createRooms({ rootDir: path.join(scratch, 'mem') })
const agents = [
  { id: 'alpha', name: 'Alpha' },
  { id: 'beta', name: 'Beta' },
  { id: 'alphabet', name: 'Alphabet' },
  { id: 'gamma', name: 'Gamma' },
]
const store = { state: () => ({ vaults: agents }) }
const delivered = []
const dispatch = {
  deliver: async (agentId, delivery) => {
    delivered.push({ agentId, ...delivery })
    return { delivered: true, sessionId: `sess-${agentId}` }
  },
}
const roomDispatch = createRoomDispatch({ rooms, store, dispatch })

const room = rooms.create({ name: '架构评审' })
for (const member of ['alpha', 'beta', 'alphabet']) rooms.join({ id: room.id, member })
rooms.say({ id: room.id, text: '先定存储层', from: { kind: 'agent', id: 'alpha', name: 'Alpha' } })

// ── a person's message mentioning members wakes exactly those members ──────
const spoke = await roomDispatch.say({
  id: room.id,
  text: '请 @Alpha 和 @beta 看一下；@gamma 不是成员，不要叫它',
  from: { kind: 'user', id: 'user', name: '我' },
})
assert.deepEqual(spoke.dispatched, ['alpha', 'beta'])
assert.deepEqual(spoke.failed, [])
assert.equal(delivered.length, 2)
assert.equal(delivered[0].id, `vault-room:${room.id}:${spoke.message.id}:alpha`)
assert.equal(delivered[1].id, `vault-room:${room.id}:${spoke.message.id}:beta`)
assert.match(delivered[0].text, /\[Room "架构评审"/)
assert.match(delivered[0].text, /\[Recent transcript\]/, 'the earlier room message travels with the task')
assert.match(delivered[0].text, /Alpha: 先定存储层/)

// the stored message records the reach, so a reload shows it
const stored = rooms.read({ id: room.id }).messages.find(item => item.id === spoke.message.id)
assert.deepEqual(stored.dispatched, ['alpha', 'beta'])
assert.equal(stored.text.includes('@gamma'), true, 'non-members stay in the text but are not woken')

// ── mention parsing: longest name wins, quotes dedupe ───────────────────────
assert.deepEqual(
  roomDispatch.mentions(rooms.requireRoom(room.id), '给 @Alphabet 和 @alpha 的活').map(row => row.id),
  ['alphabet', 'alpha'],
)
assert.deepEqual(roomDispatch.mentions(rooms.requireRoom(room.id), '@alpha @Alpha @beta').map(row => row.id), ['alpha', 'beta'])

// ── B-16: a mention has to stand on its own, and ＠ counts ─────────────────
const parse = text => roomDispatch.mentions(rooms.requireRoom(room.id), text).map(row => row.id)
assert.deepEqual(parse('foo@alpha 请看一下'), [], 'an e-mail-shaped token is not a mention')
assert.deepEqual(parse('@AlphaBeta 你好'), [], 'a longer word is not a mention')
assert.deepEqual(parse('见 foo@beta.com'), [], 'a domain is not a mention')
assert.deepEqual(parse('＠alpha 看这里'), ['alpha'], 'the full-width marker works')
assert.deepEqual(parse('（@alpha）'), ['alpha'], 'punctuation is a boundary')
assert.deepEqual(parse('@alpha-1 不是 alpha'), [], 'a trailing word character blocks the match')
assert.deepEqual(parse('@alphabet 和 @alpha'), ['alphabet', 'alpha'], 'the longest name still wins')

// ── B-22: targets are delivered concurrently; a timeout is uncertain ───────
const concurrentRoom = rooms.create({ name: '并发派发' })
for (const member of ['alpha', 'beta', 'gamma']) rooms.join({ id: concurrentRoom.id, member })
const slowCalls = []
const startedAtByAgent = {}
const slowDispatch = {
  deliver: async (agentId, delivery) => {
    slowCalls.push(agentId)
    startedAtByAgent[agentId] = Date.now()
    if (agentId === 'gamma') {
      await new Promise(resolve => setTimeout(resolve, 300))
      return { delivered: true }
    }
    // Long enough that a serial loop would start `beta` only after `alpha` ends.
    await new Promise(resolve => setTimeout(resolve, 60))
    return { delivered: true }
  },
}
const concurrent = createRoomDispatch({
  rooms,
  store,
  dispatch: slowDispatch,
  deliveryTimeoutMs: 60,
  totalBudgetMs: 1000,
})
const startedAt = Date.now()
const concurrentSay = await concurrent.say({
  id: concurrentRoom.id,
  text: '@alpha @beta @gamma 一起看',
  from: { kind: 'user', id: 'user', name: '我' },
})
const elapsed = Date.now() - startedAt
assert.deepEqual(concurrentSay.dispatched, ['alpha', 'beta'], 'the fast targets are reported in mention order')
assert.deepEqual(concurrentSay.uncertain, ['gamma'], 'a timeout is uncertain, not failed')
assert.deepEqual(concurrentSay.failed, [])
assert.equal(slowCalls.length, 3, 'all three deliveries were started')
assert.ok(
  Math.abs(startedAtByAgent.beta - startedAtByAgent.alpha) < 30,
  `alpha and beta started together (${startedAtByAgent.beta - startedAtByAgent.alpha} ms apart)`,
)
assert.ok(elapsed < 200, `the targets ran concurrently (${elapsed} ms)`)
const concurrentStored = rooms.read({ id: concurrentRoom.id }).messages.find(item => item.id === concurrentSay.message.id)
assert.deepEqual(concurrentStored.dispatchUncertain, ['gamma'])
assert.equal(concurrentStored.dispatched !== undefined, true)

// ── an agent speaking never wakes another agent (no mention ping-pong) ─────
const before = delivered.length
const agentSpoke = await roomDispatch.say({
  id: room.id,
  text: '@beta 你觉得呢',
  from: { kind: 'agent', id: 'alpha', name: 'Alpha' },
})
assert.deepEqual(agentSpoke.dispatched, [])
assert.equal(delivered.length, before)

// ── a host without the inbox API reports failure instead of lying ──────────
const degraded = createRoomDispatch({ rooms, store, dispatch: undefined })
const degradedSay = await degraded.say({
  id: room.id,
  text: '@beta 检查一下',
  from: { kind: 'user', id: 'user', name: '我' },
})
assert.equal(degradedSay.unsupported, true)
assert.deepEqual(degradedSay.dispatched, [])
assert.deepEqual(degradedSay.failed, ['beta'])

fs.rmSync(scratch, { recursive: true, force: true })

// ── a team's room: an unaddressed message goes to the lead ────────────────
const teamRoom = rooms.create({ name: '团队讨论室' })
for (const member of ['alpha', 'beta', 'gamma']) rooms.join({ id: teamRoom.id, member })
delivered.length = 0
const leadDispatch = createRoomDispatch({
  rooms,
  store,
  dispatch,
  team: {
    listProjects: () => [
      { id: 'p-1', name: 'Alpha 队', lead: 'alpha', members: ['beta'], roomId: teamRoom.id, status: 'active' },
      { id: 'p-old', name: '旧队', lead: 'gamma', members: [], roomId: teamRoom.id, status: 'archived' },
    ],
  },
})
const handed = await leadDispatch.say({
  id: teamRoom.id,
  text: '把登录页拆一下，周末前做完',
  from: { kind: 'user', id: 'user', name: '我' },
})
assert.deepEqual(handed.dispatched, ['alpha'], 'the active project lead receives it')
assert.equal(handed.failed.length, 0)
assert.match(delivered[0].text, /You are the lead of team "Alpha 队"/)
assert.match(delivered[0].text, /team_task_create \(project=p-1/)
assert.match(delivered[0].text, /members are: alpha, beta/)

// mentioning someone still routes only to them, not to the lead
delivered.length = 0
const mentioned = await leadDispatch.say({
  id: teamRoom.id,
  text: '@beta 看一下',
  from: { kind: 'user', id: 'user', name: '我' },
})
assert.deepEqual(mentioned.dispatched, ['beta'])

// ── B-16: an unresolved mention is not "the whole team" ───────────────────
delivered.length = 0
const nobody = await leadDispatch.say({
  id: teamRoom.id,
  text: '@unknown 你看呢',
  from: { kind: 'user', id: 'user', name: '我' },
})
assert.deepEqual(nobody.dispatched, [])
assert.equal(nobody.unresolved, true, 'an @ that resolves to nobody is not an address to the lead')
assert.equal(delivered.length, 0, 'the lead is not woken by a mention we cannot resolve')
const nobodyStored = rooms.read({ id: teamRoom.id }).messages.find(item => item.id === nobody.message.id)
assert.equal(nobodyStored.unresolved, true, 'the stored message says why nothing was dispatched')

// the full-width marker reaches the member on a bound team room too
delivered.length = 0
const wide = await leadDispatch.say({
  id: teamRoom.id,
  text: '＠beta 看一下',
  from: { kind: 'user', id: 'user', name: '我' },
})
assert.deepEqual(wide.dispatched, ['beta'])

// an agent's own message never wakes anyone, lead or member
delivered.length = 0
await leadDispatch.say({
  id: teamRoom.id,
  text: '收到，拆分中',
  from: { kind: 'agent', id: 'alpha', name: 'Alpha' },
})
assert.deepEqual(delivered, [])

// ── an archived member is skipped, the live ones are still delivered ───────
{
  const archivedRoom = rooms.create({ name: '归档派发' })
  for (const member of ['alpha', 'beta']) rooms.join({ id: archivedRoom.id, member })
  const boundStore = {
    state: () => ({ vaults: agents }),
    listBindings: () => [
      { sessionId: 'sess-alpha', agentId: 'alpha' },
      { sessionId: 'sess-beta', agentId: 'beta' },
    ],
  }
  const reached = []
  const plainDispatch = {
    deliver: async agentId => {
      reached.push(agentId)
      return { delivered: true, sessionId: `sess-${agentId}` }
    },
  }
  // The host's native archive is a list of session ids (`archivedSessionIds`).
  const hostArchived = ['sess-beta']
  const guarded = createRoomDispatch({
    rooms,
    store: boundStore,
    dispatch: plainDispatch,
    isArchived: id => hostArchived.includes(String(id)),
  })
  const said = await guarded.say({
    id: archivedRoom.id,
    text: '@alpha @beta 一起看',
    from: { kind: 'user', id: 'user', name: '我' },
  })
  assert.deepEqual(said.dispatched, ['alpha'], 'the live member is delivered to')
  assert.deepEqual(said.failed, ['beta'], 'the archived member is marked failed')
  assert.deepEqual(said.archived, ['beta'])
  assert.deepEqual(reached, ['alpha'], 'the archived session is never written to')
  const stored = rooms.read({ id: archivedRoom.id }).messages.find(item => item.id === said.message.id)
  assert.deepEqual(stored.dispatchFailed, ['beta'])
  assert.equal(stored.dispatchArchived[0].sessionId, 'sess-beta', 'the annotation names the archived session')
  assert.match(stored.dispatchArchived[0].reason, /archived/, 'and says why nothing was delivered')

  // Unarchiving restores delivery for the next mention.
  hostArchived.length = 0
  const again = await guarded.say({
    id: archivedRoom.id,
    text: '@beta 再看一下',
    from: { kind: 'user', id: 'user', name: '我' },
  })
  assert.deepEqual(again.dispatched, ['beta'])
  assert.deepEqual(reached, ['alpha', 'beta'])

  // A dispatcher that refuses on its own (its own archive check) is reported
  // the same way, so callers that build room dispatch alone stay correct.
  const refusing = createRoomDispatch({
    rooms,
    store: boundStore,
    dispatch: {
      deliver: async agentId => (agentId === 'beta'
        ? { archived: true, sessionId: 'sess-beta' }
        : { delivered: true }),
    },
  })
  const refused = await refusing.say({
    id: archivedRoom.id,
    text: '@alpha @beta 看这里',
    from: { kind: 'user', id: 'user', name: '我' },
  })
  assert.deepEqual(refused.dispatched, ['alpha'])
  assert.deepEqual(refused.failed, ['beta'])
  assert.deepEqual(refused.archived, ['beta'])

  // The no-mention lead handoff is skipped the same way when the lead's own
  // session is archived, and it is not delivered anywhere else.
  const leadRoom = rooms.create({ name: '归档 lead 房' })
  for (const member of ['alpha', 'beta']) rooms.join({ id: leadRoom.id, member })
  const leadArchived = ['sess-alpha']
  const leadGuarded = createRoomDispatch({
    rooms,
    store: boundStore,
    dispatch: plainDispatch,
    isArchived: id => leadArchived.includes(String(id)),
    team: {
      listProjects: () => [
        { id: 'p-9', name: 'Lead 队', lead: 'alpha', members: ['beta'], roomId: leadRoom.id, status: 'active' },
      ],
    },
  })
  const reachedBefore = reached.length
  const handoff = await leadGuarded.say({
    id: leadRoom.id,
    text: '帮忙拆一下任务',
    from: { kind: 'user', id: 'user', name: '我' },
  })
  assert.deepEqual(handoff.dispatched, [])
  assert.deepEqual(handoff.failed, ['alpha'])
  assert.deepEqual(handoff.archived, ['alpha'])
  assert.equal(reached.length, reachedBefore, 'the archived lead session is never written to')
}

console.log('ALL ROOM DISPATCH TESTS PASSED')
