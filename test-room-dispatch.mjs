/** Room mention dispatch: @member wakes that agent's conversation with the room context. */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const { createRooms } = await import(`file://${path.join(here, 'rooms.js').replace(/\\/g, '/')}`)
const { createRoomDispatch } = await import(`file://${path.join(here, 'team', 'room-dispatch.js').replace(/\\/g, '/')}`)
const { createTeam } = await import(`file://${path.join(here, 'team', 'store.js').replace(/\\/g, '/')}`)
const { createTeamDispatch } = await import(`file://${path.join(here, 'team', 'dispatch.js').replace(/\\/g, '/')}`)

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

// ── an archived member is revived by the dispatcher, not skipped here ──────
// Room dispatch hands each mention to the team dispatcher, and the dispatcher
// retires an archived binding and delivers into a fresh session (2026-11-30).
// The room therefore never decides "archived" itself: no `dispatchFailed`, no
// `dispatchArchived`, and the parked conversation is never written to.
{
  const archivedRoom = rooms.create({ name: '归档派发' })
  for (const member of ['alpha', 'beta']) rooms.join({ id: archivedRoom.id, member })
  const bindings = new Map([['sess-alpha', 'alpha'], ['sess-beta', 'beta']])
  const deliveries = []
  const created = []
  const sessions = new Map()
  const agentOf = sessionId => {
    if (!sessions.has(sessionId)) {
      const agent = {
        id: sessionId,
        inbox: { nextTurn: [], nextStep: [] },
        followup(message) {
          deliveries.push({ sessionId, id: message.id, text: message.content[0].text })
          agent.inbox.nextTurn.push(message)
        },
      }
      sessions.set(sessionId, agent)
    }
    return sessions.get(sessionId)
  }
  const ctx = {
    get: name => (name === 'sessionController'
      ? {
          resolveAgent: async id => ({ agent: agentOf(id) }),
          create: async () => {
            const sessionId = `sess-created-${created.length + 1}`
            created.push(sessionId)
            return { sessionId }
          },
        }
      : name === 'sessionPersistence' ? { flush: async () => {} } : undefined),
  }
  const team = createTeam({ rootDir: path.join(scratch, 'room-team'), agents: () => agents })
  const boundStore = {
    state: () => ({ vaults: agents }),
    listBindings: () => [...bindings].map(([sessionId, agentId]) => ({ sessionId, agentId })),
    setBinding: ({ sessionId, agentId }) => {
      if (agentId === '') bindings.delete(sessionId)
      else bindings.set(sessionId, agentId)
    },
  }
  const archived = new Set(['sess-beta'])
  const archives = { levelOf: id => (archived.has(String(id)) ? 'weak' : ''), setLevel: () => {} }
  const dispatcher = createTeamDispatch({ ctx, store: boundStore, team, archives, log: () => {}, retryMs: 1 })
  const guarded = createRoomDispatch({
    rooms,
    store: boundStore,
    dispatch: dispatcher,
    // Still accepted, never consulted: the room does not second-guess the
    // dispatcher about archive state.
    isArchived: id => archived.has(String(id)),
  })
  const said = await guarded.say({
    id: archivedRoom.id,
    text: '@alpha @beta 一起看',
    from: { kind: 'user', id: 'user', name: '我' },
  })
  assert.deepEqual(said.dispatched, ['alpha', 'beta'], 'both members receive the mention')
  assert.deepEqual(said.failed, [])
  assert.deepEqual(said.archived, [], 'an archived target is no longer reported as skipped')
  assert.equal(deliveries.filter(item => item.sessionId === 'sess-beta').length, 0, 'the parked session is never written to')
  assert.deepEqual(created, ['sess-created-1'], 'exactly one replacement session')
  assert.equal(bindings.get('sess-created-1'), 'beta', 'the replacement is bound to the member')
  assert.equal(bindings.has('sess-beta'), false, 'the parked session is unbound')
  assert.equal(deliveries.filter(item => item.sessionId === 'sess-created-1').length, 1, 'the mention reaches the fresh session')
  assert.match(deliveries.find(item => item.sessionId === 'sess-created-1').text, /\[Room "归档派发"/)

  const stored = rooms.read({ id: archivedRoom.id }).messages.find(item => item.id === said.message.id)
  assert.deepEqual(stored.dispatched, ['alpha', 'beta'])
  assert.equal(stored.dispatchArchived, undefined, 'nothing is annotated as archived')
  assert.equal(stored.dispatchFailed, undefined)

  // A second mention reuses the revived session: no second session, and the
  // parked conversation still receives nothing.
  const again = await guarded.say({
    id: archivedRoom.id,
    text: '@beta 再看一下',
    from: { kind: 'user', id: 'user', name: '我' },
  })
  assert.deepEqual(again.dispatched, ['beta'])
  assert.equal(created.length, 1, 'the revived binding is reused')
  assert.equal(deliveries.filter(item => item.sessionId === 'sess-created-1').length, 2)
  assert.equal(deliveries.filter(item => item.sessionId === 'sess-beta').length, 0)

  // A host that cannot open a session keeps the failure honest: the target is
  // `failed` with a reason, and the archived conversation is still not written.
  const noCreate = createTeamDispatch({
    ctx: { get: name => (name === 'sessionPersistence' ? { flush: async () => {} } : undefined) },
    store: boundStore,
    team,
    archives: { levelOf: id => (archived.has(String(id)) ? 'weak' : ''), setLevel: () => {} },
    log: () => {},
    retryMs: 1,
  })
  const blocked = createRoomDispatch({ rooms, store: boundStore, dispatch: noCreate })
  const refused = await blocked.say({
    id: archivedRoom.id,
    text: '@beta 再试一次',
    from: { kind: 'user', id: 'user', name: '我' },
  })
  assert.deepEqual(refused.dispatched, [])
  assert.deepEqual(refused.failed, ['beta'], 'a mention that cannot be revived is an honest failure')
  assert.deepEqual(refused.archived, [])
  assert.equal(deliveries.filter(item => item.sessionId === 'sess-beta').length, 0, 'still no write into the archived session')

  // The no-mention lead handoff goes through the same path: an archived lead is
  // revived rather than skipped.
  const leadRoom = rooms.create({ name: '归档 lead 房' })
  for (const member of ['alpha', 'beta']) rooms.join({ id: leadRoom.id, member })
  const leadArchived = new Set(['sess-alpha'])
  const leadBindings = new Map([['sess-alpha', 'alpha'], ['sess-beta', 'beta']])
  const leadStore = {
    ...boundStore,
    listBindings: () => [...leadBindings].map(([sessionId, agentId]) => ({ sessionId, agentId })),
    setBinding: ({ sessionId, agentId }) => {
      if (agentId === '') leadBindings.delete(sessionId)
      else leadBindings.set(sessionId, agentId)
    },
  }
  const leadDispatcher = createTeamDispatch({
    ctx,
    store: leadStore,
    team,
    archives: { levelOf: id => (leadArchived.has(String(id)) ? 'strong' : ''), setLevel: () => {} },
    log: () => {},
    retryMs: 1,
  })
  const leadGuarded = createRoomDispatch({
    rooms,
    store: leadStore,
    dispatch: leadDispatcher,
    team: {
      listProjects: () => [
        { id: 'p-9', name: 'Lead 队', lead: 'alpha', members: ['beta'], roomId: leadRoom.id, status: 'active' },
      ],
    },
  })
  const createdBefore = created.length
  // `@alpha` above already delivered to sess-alpha for the live member case.
  const alphaBefore = deliveries.filter(item => item.sessionId === 'sess-alpha').length
  const handoff = await leadGuarded.say({
    id: leadRoom.id,
    text: '帮忙拆一下任务',
    from: { kind: 'user', id: 'user', name: '我' },
  })
  assert.deepEqual(handoff.dispatched, ['alpha'], 'the lead is reached through a fresh conversation')
  assert.deepEqual(handoff.failed, [])
  assert.equal(created.length, createdBefore + 1, 'one replacement for the archived lead')
  assert.equal(deliveries.filter(item => item.sessionId === 'sess-alpha').length, alphaBefore,
    'the archived lead session is never written to')
  assert.match(deliveries.at(-1).text, /You are the lead of team "Lead 队"/)
}

console.log('ALL ROOM DISPATCH TESTS PASSED')
