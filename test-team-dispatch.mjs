/** Team dispatch: wake a member for a queued attempt, relay reports, skip duplicates, degrade without the inbox API. */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const { createTeam } = await import(`file://${path.join(here, 'team', 'store.js').replace(/\\/g, '/')}`)
const { createTeamDispatch } = await import(`file://${path.join(here, 'team', 'dispatch.js').replace(/\\/g, '/')}`)

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-memory-team-dispatch-'))
const root = path.join(scratch, 'mem')
const agents = [
  { id: 'alpha', name: 'Alpha' },
  { id: 'beta', name: 'Beta' },
]
const team = createTeam({ rootDir: root, agents: () => agents })

// A fake host: bindings map, a session per binding, agents that record deliveries and keep them in the inbox.
const bindings = new Map([['sess-alpha', 'alpha'], ['sess-beta', 'beta']])
const fakeStore = {
  listBindings: () => [...bindings].map(([sessionId, agentId]) => ({ sessionId, agentId })),
  setBinding: ({ sessionId, agentId }) => bindings.set(sessionId, agentId),
}
const delivered = []
function makeHost(withInbox) {
  const sessions = new Map()
  function agentOf(sessionId) {
    if (!sessions.has(sessionId)) {
      // A real host identifies an Agent by the Session that owns it: the id is
      // the session id, not the vault's agent id.
      const agent = {
        id: sessionId,
        inbox: { nextTurn: [], nextStep: [] },
        deliver(message) {
          delivered.push({ sessionId, id: message.id, text: message.content[0].text })
          agent.inbox.nextTurn.push(message)
        },
      }
      if (withInbox) agent.followup = message => agent.deliver(message)
      sessions.set(sessionId, agent)
    }
    return sessions.get(sessionId)
  }
  return {
    controller: {
      create: async () => ({ sessionId: `sess-created-${sessions.size + 1}` }),
      resolveAgent: async id => ({ agent: agentOf(id) }),
    },
    persistence: { flush: async () => {} },
  }
}
const ctxFor = mock => ({ get: name => (name === 'sessionController' ? mock.controller : name === 'sessionPersistence' ? mock.persistence : undefined) })
const logs = []
const ctx = ctxFor(makeHost(true))
const dispatch = createTeamDispatch({ ctx, store: fakeStore, team, log: message => logs.push(message) })

const project = team.createProject({ name: '调度测试', lead: 'alpha', members: ['beta'] })
const task = await team.createTask({ project: project.id, title: '唤醒成员', brief: '看到这条就 claim 并汇报', createdBy: 'alpha' })
await team.assignTask({ project: project.id, task: task.id, member: 'beta', by: 'alpha' })

// ── wake ────────────────────────────────────────────────────────────────────
await dispatch.drain()
assert.equal(delivered.length, 1)
assert.equal(delivered[0].sessionId, 'sess-beta')
assert.match(delivered[0].text, /\[Team task\]/)
assert.match(delivered[0].text, new RegExp(`task: ${task.id}`))
assert.match(delivered[0].text, /team_task_report/)
assert.equal(delivered[0].id, `vault-team:dispatch:${team.project(project.id).tasks[0].attempts[0].id}`)

const afterWake = team.project(project.id).tasks[0]
assert.equal(afterWake.status, 'running')
assert.equal(afterWake.attempts[0].state, 'running')
assert.equal(afterWake.attempts[0].sessionId, 'sess-beta')

// ── a crash between wake and claim does not send twice ─────────────────────
const tasksPath = path.join(root, 'projects', project.id, 'tasks.json')
const rewrite = change => {
  const doc = JSON.parse(fs.readFileSync(tasksPath, 'utf8'))
  change(doc)
  fs.writeFileSync(tasksPath, JSON.stringify(doc, null, 2))
}
rewrite(doc => {
  doc.tasks[0].status = 'assigned'
  doc.tasks[0].attempts[0].state = 'queued'
  doc.tasks[0].attempts[0].sessionId = ''
})
await dispatch.drain()
assert.equal(delivered.length, 1, 'the message is already in the inbox')
assert.equal(team.project(project.id).tasks[0].status, 'running')

// ── report relayed to the lead ─────────────────────────────────────────────
await team.reportTask({ project: project.id, task: task.id, agent: 'beta', state: 'ready', summary: '成员写好了', files: ['src/x.js'] })
assert.equal(team.pendingRelays().length, 1)
await dispatch.drain()
const leadDelivery = delivered.find(item => item.sessionId === 'sess-alpha')
assert.ok(leadDelivery !== undefined)
assert.match(leadDelivery.text, /\[Team report\]/)
assert.match(leadDelivery.text, /成员写好了/)
assert.match(leadDelivery.text, /src\/x\.js/)
const relayed = team.project(project.id).tasks[0].attempts[0]
assert.equal(typeof relayed.relayedAt, 'string')
assert.equal(relayed.relayedAt !== '', true)

// a relay retried after a crash is skipped by its inbox id
rewrite(doc => { delete doc.tasks[0].attempts[0].relayedAt })
await dispatch.drain()
assert.equal(delivered.filter(item => item.sessionId === 'sess-alpha').length, 1)

// ── degraded hosts leave the attempt queued instead of failing ─────────────
const degradedTeam = createTeam({ rootDir: path.join(scratch, 'degraded'), agents: () => agents })
const degradedProject = degradedTeam.createProject({ name: '降级', lead: 'alpha', members: ['beta'] })
const degradedTask = await degradedTeam.createTask({ project: degradedProject.id, title: '没有 inbox', brief: 'x', assignee: 'beta', createdBy: 'alpha' })
const degradedDispatch = createTeamDispatch({ ctx: { get: () => undefined }, store: fakeStore, team: degradedTeam, log: () => {} })
await degradedDispatch.drain()
assert.equal(degradedTeam.pendingDispatches().length, 1, 'stays queued for the manual claim path')
assert.equal(degradedTeam.project(degradedProject.id).tasks[0].status, 'assigned')

// an agent without followup is skipped the same way
const noInboxTeam = createTeam({ rootDir: path.join(scratch, 'no-inbox'), agents: () => agents })
const noInboxProject = noInboxTeam.createProject({ name: '无 inbox', lead: 'alpha', members: ['beta'] })
await noInboxTeam.createTask({ project: noInboxProject.id, title: 'y', brief: 'y', assignee: 'beta', createdBy: 'alpha' })
const noInboxDispatch = createTeamDispatch({ ctx: ctxFor(makeHost(false)), store: fakeStore, team: noInboxTeam, log: () => {} })
await noInboxDispatch.drain()
assert.equal(noInboxTeam.pendingDispatches().length, 1)

// ── an empty drain must not wedge the queue ─────────────────────────────────
// A drain with nothing pending used to run to completion synchronously and then
// publish `running` as an already-resolved promise; every later kick then saw
// "already running" and silently dropped the queue.
const idleRoot = path.join(scratch, 'idle')
const idleTeam = createTeam({ rootDir: idleRoot, agents: () => agents })
const idleProject = idleTeam.createProject({ name: '空转', lead: 'alpha', members: ['beta'] })
const idleDispatch = createTeamDispatch({ ctx: ctxFor(makeHost(true)), store: fakeStore, team: idleTeam, log: () => {} })
await idleDispatch.drain()
await idleTeam.createTask({ project: idleProject.id, title: '空转后唤醒', brief: 'x', assignee: 'beta', createdBy: 'alpha' })
await idleDispatch.drain()
assert.equal(idleTeam.project(idleProject.id).tasks[0].status, 'running', 'the queue still works after an empty drain')

// ── a resumed stale attempt carries the recovery note ───────────────────────
const recoverRoot = path.join(scratch, 'recover')
const recoverTeam = createTeam({ rootDir: recoverRoot, agents: () => agents, stalePolicy: 'resume', staleMs: 60000 })
const recoverProject = recoverTeam.createProject({ name: '恢复', lead: 'alpha', members: ['beta'] })
const recoverTask = await recoverTeam.createTask({ project: recoverProject.id, title: '中断', brief: '中途停了', assignee: 'beta', createdBy: 'alpha' })
await recoverTeam.claimTask({ project: recoverProject.id, task: recoverTask.id, agent: 'beta' })
const recoverTasks = path.join(recoverRoot, 'projects', recoverProject.id, 'tasks.json')
const recoverDoc = JSON.parse(fs.readFileSync(recoverTasks, 'utf8'))
recoverDoc.tasks[0].attempts[0].startedAt = '2020-01-01T00:00:00.000Z'
fs.writeFileSync(recoverTasks, JSON.stringify(recoverDoc, null, 2), 'utf8')

const reopened = createTeam({ rootDir: recoverRoot, agents: () => agents, stalePolicy: 'resume', staleMs: 60000 })
const beforeRecovery = delivered.length
const recoverDispatch = createTeamDispatch({ ctx: ctxFor(makeHost(true)), store: fakeStore, team: reopened, log: () => {} })
await recoverDispatch.drain()
const recovery = delivered.slice(beforeRecovery).find(item => item.sessionId === 'sess-beta')
assert.ok(recovery !== undefined, 'the recovered attempt wakes its member')
assert.match(recovery.text, /\[Recovery\]/)
assert.match(recovery.text, /inspect what you already did/)
assert.match(recovery.text, /\[Team task\]/, 'the note precedes the ordinary task text')
assert.equal(reopened.project(recoverProject.id).tasks[0].attempts[0].state, 'running')

// ── capacity: a project runs at most `capacity` attempts ────────────────────
const capRoot = path.join(scratch, 'capacity')
const capTeam = createTeam({ rootDir: capRoot, agents: () => agents })
const capProject = capTeam.createProject({ name: '限量', lead: 'alpha', members: ['beta'], capacity: 1 })
const capFirst = await capTeam.createTask({ project: capProject.id, title: '先跑', brief: 'a', assignee: 'beta', createdBy: 'alpha' })
await capTeam.createTask({ project: capProject.id, title: '排队', brief: 'b', assignee: 'beta', createdBy: 'alpha' })
const capHost = makeHost(true)
const capDispatch = createTeamDispatch({ ctx: ctxFor(capHost), store: fakeStore, team: capTeam, log: () => {} })
const capStart = delivered.length
// Relays also flow through drain; capacity speaks only for task dispatches.
const taskDeliveries = () => delivered.slice(capStart).filter(item => item.text.startsWith('[Team task]')).length
await capDispatch.drain()
assert.equal(taskDeliveries(), 1, 'only one attempt starts at capacity 1')
assert.equal(capTeam.slots(capProject.id).running, 1)
assert.equal(capTeam.pendingDispatches().length, 1, 'the second task waits queued')

await capDispatch.drain()
assert.equal(taskDeliveries(), 1, 'a full project starts nothing new')
await capTeam.reportTask({ project: capProject.id, task: capFirst.id, agent: 'beta', state: 'ready', summary: 'first done' })
await capDispatch.drain()
assert.equal(taskDeliveries(), 2, 'the queued task starts when a slot frees')
assert.equal(capTeam.slots(capProject.id).running, 1)

// ── Batch-2: delivery records, answers, identity, retry limits, drain, stop ──

/** A team store plus a host whose sessions are bound to real agent ids. */
function scenario(name, options = {}) {
  const rootDir = path.join(scratch, name)
  const bindings = new Map([['sess-alpha', 'alpha'], ['sess-beta', 'beta']])
  const deliveries = []
  const sessions = new Map()
  const behaviour = {}
  const created = []
  const logs = []
  // Session ids the plugin-level archive store reports as weak/strong.
  const archived = new Set(options.archived ?? [])
  const setLevels = []
  const agentOf = sessionId => {
    if (!sessions.has(sessionId)) {
      const agentId = bindings.get(sessionId) ?? sessionId
      const agent = {
        // The host names an Agent after its Session; the vault's agent id is
        // only ever known to bindings.json.
        id: sessionId,
        inbox: { nextTurn: [], nextStep: [] },
        followup(message) {
          if (typeof behaviour.onFollowup === 'function') behaviour.onFollowup(agentId, message)
          deliveries.push({ agentId, sessionId, id: message.id, text: message.content[0].text })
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
  return {
    team: createTeam({ rootDir, agents: () => agents }),
    store: {
      listBindings: () => [...bindings].map(([sessionId, agentId]) => ({ sessionId, agentId })),
      // Real semantics: an empty agentId unbinds (store.js deletes the row).
      setBinding: ({ sessionId, agentId }) => {
        if (agentId === '') bindings.delete(sessionId)
        else bindings.set(sessionId, agentId)
      },
    },
    bindings,
    deliveries,
    sessions,
    created,
    archived,
    setLevels,
    logs,
    behaviour,
    ctx,
    log: message => logs.push(message),
    rootDir,
    // Real semantics: `levelOf` answers 'weak' for an archived session and ''
    // for a live one, exactly like archive.js. `setLevel` records the owner the
    // dispatcher stamps on a parked session and keeps `levelOf` in step.
    archives: {
      levelOf: sessionId => (archived.has(String(sessionId)) ? 'weak' : ''),
      setLevel: (sessionId, level, meta = {}) => {
        setLevels.push({ sessionId: String(sessionId), level, meta })
        if (level === '' || level === null || level === undefined) archived.delete(String(sessionId))
        else archived.add(String(sessionId))
        return level
      },
    },
  }
}

/**
 * Let an autonomous dispatcher reach its terminal state: the queue retries on
 * its own timer, so a test that only calls `drain()` counts a different number
 * of passes depending on how long the event loop took.
 */
async function settle(dispatch, rounds = 10) {
  for (let index = 0; index < rounds; index += 1) {
    await dispatch.drain()
    await new Promise(resolve => setTimeout(resolve, 15))
  }
}

// A-09: a claim that fails *after* the message went out must not re-send it.
{
  const s = scenario('claim-failure')
  const p = s.team.createProject({ name: '领取竞态', lead: 'alpha', members: ['beta'], capacity: 2 })
  const task = await s.team.createTask({ project: p.id, title: 'x', brief: 'b', assignee: 'beta', createdBy: 'alpha' })
  const dispatch = createTeamDispatch({ ctx: s.ctx, store: s.store, team: s.team, log: () => {}, retryMs: 1 })
  // A person claims the task in the window between "pending" and "claim".
  const claim = s.team.claimTask
  let raced = 0
  s.team.claimTask = async (...args) => {
    if (raced === 0) {
      raced += 1
      throw Object.assign(new Error('the task moved'), { code: 'bad-state' })
    }
    return claim(...args)
  }
  await dispatch.drain()
  assert.equal(s.deliveries.filter(item => item.agentId === 'beta').length, 1, 'the wake still goes out')
  const attemptRow = s.team.project(p.id).tasks[0].attempts[0]
  assert.equal(attemptRow.delivery.state, 'sent', 'the delivery is recorded although the claim failed')
  assert.equal(attemptRow.state, 'queued', 'the attempt stays queued for the next pass')
  await dispatch.drain()
  assert.equal(s.deliveries.filter(item => item.agentId === 'beta').length, 1, 'the failed claim did not re-deliver')
  dispatch.stop()
}

// A-09: a send that was still `sending` when the process died is not repeated.
{
  const s = scenario('sending-restart')
  const p = s.team.createProject({ name: '未确认', lead: 'alpha', members: ['beta'], capacity: 2 })
  const task = await s.team.createTask({ project: p.id, title: 's', brief: 'b', assignee: 'beta', createdBy: 'alpha' })
  const file = path.join(s.rootDir, 'projects', p.id, 'tasks.json')
  const doc = JSON.parse(fs.readFileSync(file, 'utf8'))
  doc.tasks[0].attempts[0].delivery = { state: 'sending', at: new Date().toISOString() }
  fs.writeFileSync(file, JSON.stringify(doc, null, 2), 'utf8')
  const dispatch = createTeamDispatch({ ctx: s.ctx, store: s.store, team: s.team, log: () => {}, retryMs: 1 })
  await dispatch.drain()
  assert.equal(s.deliveries.length, 0, 'an unconfirmed send is never repeated')
  const attemptRow = s.team.project(p.id).tasks[0].attempts[0]
  assert.equal(attemptRow.delivery.state, 'uncertain', 'it is parked as uncertain for a person to decide')
  await dispatch.drain()
  assert.equal(s.deliveries.length, 0, 'uncertain stays parked')
  assert.equal(attemptRow.state, 'queued')
}

// A-10: the lead's answer and the original question travel with the wake.
{
  const s = scenario('answer')
  const p = s.team.createProject({ name: '回答', lead: 'alpha', members: ['beta'], capacity: 2 })
  const task = await s.team.createTask({ project: p.id, title: '选型', brief: '在 A/B 里选', assignee: 'beta', createdBy: 'alpha' })
  await s.team.claimTask({ project: p.id, task: task.id, agent: 'beta' })
  await s.team.reportTask({ project: p.id, task: task.id, agent: 'beta', state: 'waiting', summary: '都能过', question: '优先延迟还是内存' })
  await s.team.assignTask({ project: p.id, task: task.id, member: 'beta', by: 'alpha', note: '优先延迟' })
  const dispatch = createTeamDispatch({ ctx: s.ctx, store: s.store, team: s.team, log: () => {}, retryMs: 1 })
  await dispatch.drain()
  const wake = s.deliveries.find(item => item.agentId === 'beta')
  assert.ok(wake !== undefined)
  assert.match(wake.text, /\[Lead answer\] 优先延迟/, 'the answer comes first')
  assert.match(wake.text, /\[Your earlier question\] 优先延迟还是内存/)
  assert.match(wake.text, /\[Team task\]/)
  assert.equal(s.team.project(p.id).tasks[0].status, 'running')
}

// B-18: the relay never invents a lead conversation.
{
  const s = scenario('relay-no-lead')
  const p = s.team.createProject({ name: '无 lead 会话', lead: 'alpha', members: ['beta'], capacity: 2 })
  const task = await s.team.createTask({ project: p.id, title: 'r', brief: 'b', assignee: 'beta', createdBy: 'alpha' })
  await s.team.claimTask({ project: p.id, task: task.id, agent: 'beta' })
  await s.team.reportTask({ project: p.id, task: task.id, agent: 'beta', state: 'ready', summary: '好了' })
  s.bindings.delete('sess-alpha')
  const dispatch = createTeamDispatch({ ctx: s.ctx, store: s.store, team: s.team, log: () => {}, retryMs: 1 })
  await dispatch.drain()
  assert.equal(s.deliveries.filter(item => item.agentId === 'alpha').length, 0, 'the lead is not woken through a made-up session')
  assert.equal(s.team.pendingRelays().length, 1, 'the report stays queued for the lead')
  assert.equal([...s.bindings.keys()].some(key => key.startsWith('sess-created')), false, 'no session was created or bound')
}

// B-18: a host that answers with another Session's Agent is not used.
// (An Agent's id is its Session id — comparing it with the vault's agent id
// would refuse every real host and is what kept 2.2.1 deliveries queued.)
{
  const s = scenario('binding-drift')
  const p = s.team.createProject({ name: '绑定漂移', lead: 'alpha', members: ['beta'], capacity: 2 })
  await s.team.createTask({ project: p.id, title: 'd', brief: 'beta 的简报', assignee: 'beta', createdBy: 'alpha' })
  const driftCtx = {
    get: name => (name === 'sessionController'
      ? {
          // The host answers beta's bound session with a foreign Agent: exactly
          // the drift the dispatcher has to refuse.
          resolveAgent: async () => ({ agent: { id: 'alpha', inbox: { nextTurn: [], nextStep: [] }, followup: () => {} } }),
          create: async () => ({ sessionId: 'sess-should-not-be-created' }),
        }
      : undefined),
  }
  const dispatch = createTeamDispatch({ ctx: driftCtx, store: s.store, team: s.team, log: () => {}, retryMs: 1 })
  await dispatch.drain()
  assert.equal(s.team.pendingDispatches().length, 1, 'the wake stays pending instead of reaching the wrong agent')
  assert.equal(s.team.project(p.id).tasks[0].status, 'assigned')
  assert.equal(s.bindings.has('sess-should-not-be-created'), false, 'the existing binding was not overwritten')
}

// A real host resolves an ordinary Session to an Agent whose id *is* the session
// id; that must deliver. Anchoring the check on the vault's agent id instead
// left every 2.2.1 room/team delivery queued ("the host did not deliver it").
{
  const s = scenario('host-identity')
  const p = s.team.createProject({ name: '真实身份', lead: 'alpha', members: ['beta'], capacity: 2 })
  await s.team.createTask({ project: p.id, title: 'h', brief: 'b', assignee: 'beta', createdBy: 'alpha' })
  const dispatch = createTeamDispatch({ ctx: s.ctx, store: s.store, team: s.team, log: () => {}, retryMs: 1 })
  await dispatch.drain()
  assert.equal(s.deliveries.length, 1, 'an agent named after its own session is woken')
  assert.equal(s.deliveries[0].sessionId, 'sess-beta')
  assert.equal(s.team.pendingDispatches().length, 0)
}

// B-15: three consecutive transport failures become a failed attempt.
{
  const s = scenario('give-up')
  s.behaviour.onFollowup = agentId => { if (agentId === 'beta') throw new Error('host is down') }
  const p = s.team.createProject({ name: '一直失败', lead: 'alpha', members: ['beta'], capacity: 2 })
  const task = await s.team.createTask({ project: p.id, title: 'f', brief: 'b', assignee: 'beta', createdBy: 'alpha' })
  const dispatch = createTeamDispatch({ ctx: s.ctx, store: s.store, team: s.team, log: () => {}, retryMs: 1 })
  await settle(dispatch)
  const taskRow = s.team.project(p.id).tasks[0]
  assert.equal(taskRow.status, 'failed', 'a permanent failure is terminal')
  assert.equal(taskRow.attempts[0].state, 'failed')
  assert.equal(taskRow.attempts[0].report.state, 'failed')
  assert.match(taskRow.attempts[0].report.summary, /host is down/)
  assert.equal(s.team.pendingDispatches().length, 0, 'a failed attempt is not retried')
  assert.equal(s.team.pendingRelays().length, 0, 'the failure report was relayed to the lead')
  assert.ok(s.deliveries.some(item => item.agentId === 'alpha' && /host is down/.test(item.text)))
  assert.equal(dispatch.pending(), 0, 'nothing is left to retry')
}

// B-15: a relay that keeps failing is parked as uncertain, not retried forever.
{
  const s = scenario('relay-give-up')
  s.behaviour.onFollowup = agentId => { if (agentId === 'alpha') throw new Error('lead host is down') }
  const p = s.team.createProject({ name: '转达失败', lead: 'alpha', members: ['beta'], capacity: 2 })
  const task = await s.team.createTask({ project: p.id, title: 'r', brief: 'b', assignee: 'beta', createdBy: 'alpha' })
  await s.team.claimTask({ project: p.id, task: task.id, agent: 'beta' })
  await s.team.reportTask({ project: p.id, task: task.id, agent: 'beta', state: 'ready', summary: '好了' })
  const dispatch = createTeamDispatch({ ctx: s.ctx, store: s.store, team: s.team, log: () => {}, retryMs: 1 })
  await settle(dispatch)
  assert.equal(s.team.pendingRelays().length, 0, 'an undeliverable relay stops being a queue row')
  assert.equal(s.team.project(p.id).tasks[0].attempts[0].relayDelivery.state, 'uncertain')
  assert.equal(s.team.project(p.id).tasks[0].attempts[0].relayedAt === undefined, true)
}

// A-09: a relay that was still `sending` when the process died is parked, not resent.
{
  const s = scenario('relay-sending')
  const p = s.team.createProject({ name: '转达未确认', lead: 'alpha', members: ['beta'], capacity: 2 })
  const task = await s.team.createTask({ project: p.id, title: 'r', brief: 'b', assignee: 'beta', createdBy: 'alpha' })
  await s.team.claimTask({ project: p.id, task: task.id, agent: 'beta' })
  await s.team.reportTask({ project: p.id, task: task.id, agent: 'beta', state: 'ready', summary: '好了' })
  const file = path.join(s.rootDir, 'projects', p.id, 'tasks.json')
  const doc = JSON.parse(fs.readFileSync(file, 'utf8'))
  doc.tasks[0].attempts[0].relayDelivery = { state: 'sending', at: new Date().toISOString() }
  fs.writeFileSync(file, JSON.stringify(doc, null, 2), 'utf8')
  const dispatch = createTeamDispatch({ ctx: s.ctx, store: s.store, team: s.team, log: () => {}, retryMs: 1 })
  await dispatch.drain()
  assert.equal(s.deliveries.filter(item => item.agentId === 'alpha').length, 0, 'an unconfirmed relay is not repeated')
  assert.equal(s.team.project(p.id).tasks[0].attempts[0].relayDelivery.state, 'uncertain')
  assert.equal(s.team.pendingRelays().length, 0, 'it is parked instead of retried forever')
  dispatch.stop()
}

// B-21: an unreadable queue is "unknown", never "nothing to do".
{
  const brokenTeam = {
    pendingDispatches() { throw new Error('project.json is unreadable') },
    pendingRelays() { return [] },
  }
  const dispatch = createTeamDispatch({ ctx: { get: () => undefined }, store: fakeStore, team: brokenTeam, log: () => {}, retryMs: 1 })
  assert.equal(dispatch.pending(), null, 'unknown, not zero')
  await dispatch.drain()
  assert.equal(dispatch.pending(), null)
}

// B-21: one row that throws does not kill the pass for the next row.
{
  const s = scenario('bad-row')
  const p = s.team.createProject({ name: '坏行', lead: 'alpha', members: ['beta'], capacity: 3 })
  const first = await s.team.createTask({ project: p.id, title: '一', brief: 'b1', assignee: 'beta', createdBy: 'alpha' })
  await s.team.createTask({ project: p.id, title: '二', brief: 'b2', assignee: 'beta', createdBy: 'alpha' })
  const slots = s.team.slots
  let boom = 0
  s.team.slots = id => {
    if (boom === 0) {
      boom += 1
      throw new Error('slots exploded')
    }
    return slots(id)
  }
  // A retry inside the same pass would deliver the first row too: keep the
  // backoff long enough that the measured pass is the only one that runs.
  const dispatch = createTeamDispatch({ ctx: s.ctx, store: s.store, team: s.team, log: () => {}, retryMs: 500 })
  await dispatch.drain()
  assert.equal(boom, 1)
  assert.equal(s.deliveries.filter(item => item.agentId === 'beta').length, 1, 'the second row was still delivered')
  assert.equal(s.team.project(p.id).tasks.filter(item => item.status === 'running').length, 1, 'only the healthy row advanced')
  assert.equal(s.team.project(p.id).tasks.find(item => item.id === first.id).attempts[0].state, 'queued')
}

// B-06 prep: stop() clears the timer and stops arming new work.
{
  const s = scenario('stop')
  const p = s.team.createProject({ name: '停止', lead: 'alpha', members: ['beta'], capacity: 2 })
  await s.team.createTask({ project: p.id, title: 'x', brief: 'b', assignee: 'beta', createdBy: 'alpha' })
  const dispatch = createTeamDispatch({ ctx: s.ctx, store: s.store, team: s.team, log: () => {}, retryMs: 1 })
  dispatch.stop()
  dispatch.kick()
  await dispatch.drain()
  assert.equal(s.deliveries.length, 0, 'a stopped dispatcher delivers nothing')
  assert.equal(s.team.pendingDispatches().length, 1)
}

// ── an archived member session is parked and revived, never written to ──────
// Rule changed 2026-11-30: parking the conversation and failing the attempt left
// a project stuck whenever a member's session was archived out from under it.
// The dispatcher now keeps the parked conversation (with its owner stamped on
// the archive entry), unbinds it, opens one fresh session and delivers the same
// brief there; the attempt runs.
{
  const s = scenario('archived-member', { archived: ['sess-beta'] })
  const p = s.team.createProject({ name: '归档成员', lead: 'alpha', members: ['beta'], capacity: 2 })
  const task = await s.team.createTask({ project: p.id, title: 'x', brief: 'b', assignee: 'beta', createdBy: 'alpha' })
  const dispatch = createTeamDispatch({
    ctx: s.ctx,
    store: s.store,
    team: s.team,
    archives: s.archives,
    log: s.log,
    retryMs: 1,
  })
  await settle(dispatch)

  assert.equal(s.deliveries.filter(item => item.sessionId === 'sess-beta').length, 0, 'the archived session is never written to')
  assert.deepEqual(s.created, ['sess-created-1'], 'exactly one replacement session is created')
  assert.equal(s.bindings.get('sess-created-1'), 'beta', 'the replacement is bound to the member')
  assert.equal(s.bindings.has('sess-beta'), false, 'the archived session is unbound so it cannot be picked again')
  assert.deepEqual(s.setLevels, [{ sessionId: 'sess-beta', level: 'weak', meta: { agentId: 'beta' } }],
    'the parked conversation keeps its level and gains its owner')
  assert.match(s.logs.join('\n'), /retiring it and creating a replacement/)

  const row = s.team.project(p.id).tasks[0]
  assert.equal(row.status, 'running', 'the attempt runs instead of failing')
  assert.equal(row.attempts[0].state, 'running')
  assert.equal(row.attempts[0].sessionId, 'sess-created-1', 'the attempt records the fresh session')
  assert.equal(row.attempts[0].report, undefined, 'no failed report is written')
  assert.equal(s.team.pendingDispatches().length, 0, 'nothing stays queued')
  assert.equal(s.deliveries.filter(item => item.sessionId === 'sess-created-1').length, 1, 'the brief reached the fresh session')
  assert.match(s.deliveries.find(item => item.sessionId === 'sess-created-1').text, /\[Team task\]/)

  // The new binding is the member's session from now on: a second task reuses
  // it and creates nothing, and the parked conversation still gets nothing.
  const second = await s.team.createTask({ project: p.id, title: '第二个', brief: 'c', assignee: 'beta', createdBy: 'alpha' })
  await s.team.assignTask({ project: p.id, task: second.id, member: 'beta', by: 'alpha' })
  await settle(dispatch)
  assert.equal(s.created.length, 1, 'the revived binding is reused')
  assert.equal(s.deliveries.filter(item => item.sessionId === 'sess-created-1').length, 2, 'the second task reaches the same session')
  assert.equal(s.deliveries.filter(item => item.sessionId === 'sess-beta').length, 0, 'the archived session still gets nothing')
  assert.equal(s.setLevels.length, 1, 'the archive entry is stamped once, not on every pass')
  dispatch.stop()
}

// ── a reset (weak archive + unbind) lets the next assign create a session ───
// This is the explicit user reset, not a change to the archived-session rule:
// after the unbind there is no binding left, so ensureSession takes its create
// branch. The old conversation stays archived and receives nothing.
{
  const s = scenario('reset-unbind')
  const p = s.team.createProject({ name: '重置会话', lead: 'alpha', members: ['beta'], capacity: 2 })
  // Exactly what team.sessions.archive does: park the old session and unbind.
  s.archived.add('sess-beta')
  s.bindings.delete('sess-beta')
  const task = await s.team.createTask({ project: p.id, title: '重置后派单', brief: 'b', assignee: 'beta', createdBy: 'alpha' })
  const dispatch = createTeamDispatch({
    ctx: s.ctx,
    store: s.store,
    team: s.team,
    archives: s.archives,
    log: () => {},
    retryMs: 1,
  })
  await settle(dispatch, 5)
  assert.equal(s.deliveries.filter(item => item.sessionId === 'sess-beta').length, 0, 'the parked session is not woken')
  assert.deepEqual(s.created, ['sess-created-1'], 'the unbound member gets a fresh session')
  assert.equal(s.bindings.get('sess-created-1'), 'beta', 'the fresh session is bound to the member')
  assert.equal(s.archived.has('sess-beta'), true, 'the old conversation stays archived')
  const first = s.deliveries.filter(item => item.sessionId === 'sess-created-1')
  assert.equal(first.length, 1, 'the task reaches the new session')
  assert.match(first[0].text, /\[Team task\]/)
  assert.equal(s.team.project(p.id).tasks[0].status, 'running', 'the attempt starts normally')

  // Once bound, that session is reused: no second create, no delivery to the
  // archived one.
  const second = await s.team.createTask({ project: p.id, title: '第二次', brief: 'c', assignee: 'beta', createdBy: 'alpha' })
  await s.team.assignTask({ project: p.id, task: second.id, member: 'beta', by: 'alpha' })
  await settle(dispatch, 5)
  assert.equal(s.created.length, 1, 'the live binding is reused')
  assert.equal(s.deliveries.filter(item => item.sessionId === 'sess-created-1').length, 2, 'the second task reaches the same session')
  assert.equal(s.deliveries.filter(item => item.sessionId === 'sess-beta').length, 0, 'the archived session still gets nothing')
  dispatch.stop()
}

// ── a brief that already went out is not re-sent after the session is archived
// The edge case the revival must not "fix" by inventing a session: the message
// landed in the old conversation long ago, so the attempt is skipped, not failed.
{
  const s = scenario('sent-then-archived')
  const p = s.team.createProject({ name: '已发出后归档', lead: 'alpha', members: ['beta'], capacity: 2 })
  const task = await s.team.createTask({ project: p.id, title: 'x', brief: 'b', assignee: 'beta', createdBy: 'alpha' })
  const file = path.join(s.rootDir, 'projects', p.id, 'tasks.json')
  const doc = JSON.parse(fs.readFileSync(file, 'utf8'))
  doc.tasks[0].attempts[0].delivery = { state: 'sent', at: new Date().toISOString() }
  fs.writeFileSync(file, JSON.stringify(doc, null, 2), 'utf8')
  s.archived.add('sess-beta')
  const dispatch = createTeamDispatch({ ctx: s.ctx, store: s.store, team: s.team, archives: s.archives, log: s.log, retryMs: 1 })
  await dispatch.drain()
  assert.equal(s.created.length, 0, 'no session is invented for a brief that already went out')
  assert.equal(s.bindings.get('sess-beta'), 'beta', 'the archived binding is left alone')
  assert.deepEqual(s.setLevels, [], 'the parked entry is not touched either')
  const row = s.team.project(p.id).tasks[0]
  assert.equal(row.status, 'assigned', 'the task stays queued instead of failing')
  assert.equal(row.attempts[0].report, undefined, 'no failed report')
  assert.equal(row.attempts[0].delivery.state, 'sent', 'the delivery record is untouched')
  dispatch.stop()
}

// ── concurrent deliveries for one archived member create one session ───────
// A wake and a room mention can race on the same archived binding; the in-flight
// map keeps them on one replacement instead of two conversations.
{
  const s = scenario('archived-concurrent', { archived: ['sess-beta'] })
  const p = s.team.createProject({ name: '并发复活', lead: 'alpha', members: ['beta'], capacity: 2 })
  await s.team.createTask({ project: p.id, title: 'x', brief: 'b', createdBy: 'alpha' })
  const dispatch = createTeamDispatch({ ctx: s.ctx, store: s.store, team: s.team, archives: s.archives, log: s.log, retryMs: 1 })
  const [one, two] = await Promise.all([
    dispatch.deliver('beta', { id: 'vault-room:r:m:1:beta', text: 'one' }),
    dispatch.deliver('beta', { id: 'vault-room:r:m:2:beta', text: 'two' }),
  ])
  assert.equal(s.created.length, 1, 'one replacement session for one member')
  assert.equal(one.sessionId, two.sessionId, 'both deliveries share it')
  assert.equal(s.bindings.get('sess-created-1'), 'beta')
  assert.equal(s.deliveries.filter(item => item.sessionId === 'sess-beta').length, 0, 'the archived session is never written to')
  assert.equal(s.setLevels.length, 1, 'the archive entry is stamped once')
  dispatch.stop()
}

// ── the host's native archive (registry array) is revived the same way ─────
{
  const s = scenario('host-archived')
  const p = s.team.createProject({ name: '宿主归档', lead: 'alpha', members: ['beta'], capacity: 2 })
  const task = await s.team.createTask({ project: p.id, title: 'h', brief: 'b', assignee: 'beta', createdBy: 'alpha' })
  const hostArchived = ['sess-beta']
  const dispatch = createTeamDispatch({
    ctx: s.ctx,
    store: s.store,
    team: s.team,
    isArchived: sessionId => hostArchived.includes(String(sessionId)),
    log: s.log,
    retryMs: 1,
  })
  await settle(dispatch)
  assert.equal(s.deliveries.filter(item => item.sessionId === 'sess-beta').length, 0, 'the host-archived session is never written to')
  assert.deepEqual(s.created, ['sess-created-1'], 'a replacement session carries the brief')
  assert.equal(s.team.project(p.id).tasks[0].status, 'running', 'the attempt runs instead of failing')
  assert.equal(s.team.project(p.id).tasks[0].attempts[0].sessionId, 'sess-created-1')
  assert.equal(s.bindings.has('sess-beta'), false, 'the host-archived session is unbound')
  assert.equal(s.setLevels.length, 0, 'no plugin archive store was passed, so no level is invented')
  const second = await s.team.createTask({ project: p.id, title: 'h2', brief: 'b2', assignee: 'beta', createdBy: 'alpha' })
  await s.team.assignTask({ project: p.id, task: second.id, member: 'beta', by: 'alpha' })
  await settle(dispatch)
  assert.equal(s.created.length, 1, 'the revived binding is reused')
  dispatch.stop()
}

// ── an archived member on a host that cannot create: queue, never write ────
// Reviving is only possible when the host can open a session. Without a
// sessionController the task stays queued for the manual claim path — it is
// still not written into the parked conversation and not failed.
{
  const s = scenario('archived-no-create', { archived: ['sess-beta'] })
  const p = s.team.createProject({ name: '无法新建', lead: 'alpha', members: ['beta'], capacity: 2 })
  await s.team.createTask({ project: p.id, title: 'c', brief: 'b', assignee: 'beta', createdBy: 'alpha' })
  const noCreateCtx = { get: name => (name === 'sessionPersistence' ? { flush: async () => {} } : undefined) }
  const dispatch = createTeamDispatch({ ctx: noCreateCtx, store: s.store, team: s.team, archives: s.archives, log: s.log, retryMs: 1 })
  await dispatch.drain()
  assert.equal(s.deliveries.length, 0, 'nothing is delivered')
  assert.equal(s.bindings.get('sess-beta'), 'beta', 'the binding is kept when the replacement cannot be created')
  const row = s.team.project(p.id).tasks[0]
  assert.equal(row.status, 'assigned', 'the task stays queued for the claim path')
  assert.equal(row.attempts[0].state, 'queued')
  assert.equal(row.attempts[0].report, undefined, 'nothing is failed')
  dispatch.stop()
}

// ── when an agent has several bindings, a live one beats the archived one ──
// The panel can create a second conversation under an agent that already has
// one, and a revide adds another; picking the archived row would open a third
// conversation and leave the live one unusable.
{
  const s = scenario('archived-plus-live', { archived: ['sess-beta'] })
  s.bindings.set('sess-beta-live', 'beta')
  const p = s.team.createProject({ name: '双绑定', lead: 'alpha', members: ['beta'], capacity: 2 })
  await s.team.createTask({ project: p.id, title: 'v', brief: 'b', assignee: 'beta', createdBy: 'alpha' })
  const dispatch = createTeamDispatch({ ctx: s.ctx, store: s.store, team: s.team, archives: s.archives, log: s.log, retryMs: 1 })
  await dispatch.drain()
  dispatch.stop()
  assert.deepEqual(s.created, [], 'the live binding is reused, no session is created')
  assert.equal(s.deliveries.filter(item => item.sessionId === 'sess-beta').length, 0, 'the archived binding is not written to')
  assert.equal(s.deliveries.filter(item => item.sessionId === 'sess-beta-live').length, 1, 'the brief lands in the live binding')
  assert.equal(s.bindings.has('sess-beta'), true, 'the archived binding is left alone while a live one exists')
  assert.equal(s.team.project(p.id).tasks[0].status, 'running')
}

// ── an archived lead session is revived so the report reaches a live one ───
// The relay may not invent a lead conversation out of nothing (B-18, tested
// above), but a lead whose bound session was archived gets a replacement — the
// report must not wait for a person to unarchive the old conversation.
{
  const s = scenario('archived-lead', { archived: ['sess-alpha'] })
  const p = s.team.createProject({ name: '归档 lead', lead: 'alpha', members: ['beta'], capacity: 2 })
  const task = await s.team.createTask({ project: p.id, title: 'r', brief: 'b', assignee: 'beta', createdBy: 'alpha' })
  await s.team.claimTask({ project: p.id, task: task.id, agent: 'beta' })
  await s.team.reportTask({ project: p.id, task: task.id, agent: 'beta', state: 'ready', summary: '好了' })
  const dispatch = createTeamDispatch({ ctx: s.ctx, store: s.store, team: s.team, archives: s.archives, log: s.log, retryMs: 1 })
  await dispatch.drain()
  assert.equal(s.deliveries.filter(item => item.sessionId === 'sess-alpha').length, 0, 'the archived lead session is never written to')
  assert.deepEqual(s.created, ['sess-created-1'], 'the lead gets one replacement conversation')
  const leadDelivery = s.deliveries.find(item => item.sessionId === 'sess-created-1')
  assert.ok(leadDelivery !== undefined, 'the report reaches the replacement')
  assert.match(leadDelivery.text, /\[Team report\]/)
  assert.deepEqual(s.setLevels, [{ sessionId: 'sess-alpha', level: 'weak', meta: { agentId: 'alpha' } }],
    'the parked lead conversation keeps its owner')
  assert.equal(s.team.pendingRelays().length, 0, 'the report is no longer queued')
  assert.equal(typeof s.team.project(p.id).tasks[0].attempts[0].relayedAt, 'string')
  dispatch.stop()
}

fs.rmSync(scratch, { recursive: true, force: true })
console.log('ALL TEAM DISPATCH TESTS PASSED')
