/** Agent teams: projects, tasks, attempts, reports, persistence and stale recovery. */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const { createTeam } = await import(`file://${path.join(here, 'team', 'store.js').replace(/\\/g, '/')}`)
const { MemoryError } = await import(`file://${path.join(here, 'store.js').replace(/\\/g, '/')}`)

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-memory-team-'))
const root = path.join(scratch, 'mem')
const agents = [
  { id: 'alpha', name: 'Alpha' },
  { id: 'beta', name: 'Beta' },
  { id: 'gamma', name: 'Gamma' },
  { id: 'delta', name: 'Delta' },
]
const team = createTeam({ rootDir: root, agents: () => agents })

const code = (fn, expected) => {
  try {
    fn()
  } catch (error) {
    assert.ok(error instanceof MemoryError, `expected MemoryError, got ${error}`)
    assert.equal(error.code, expected)
    return
  }
  assert.fail(`expected ${expected}`)
}
const rejects = async (promise, expected) => {
  try {
    await promise
  } catch (error) {
    assert.ok(error instanceof MemoryError, `expected MemoryError, got ${error}`)
    assert.equal(error.code, expected)
    return
  }
  assert.fail(`expected ${expected}`)
}

// ── projects ────────────────────────────────────────────────────────────────

const project = team.createProject({ name: '搜索重写', lead: 'alpha', members: ['beta', 'beta', 'gamma'], capacity: 2 })
assert.match(project.id, /^p-[a-z0-9]{4,12}$/)
assert.equal(project.lead, 'alpha')
assert.deepEqual(project.members, ['beta', 'gamma'], 'duplicates and the lead are dropped')
assert.equal(project.capacity, 2)
assert.equal(project.roomId, '')
assert.equal(team.listProjects().length, 1)
assert.equal(team.listProjects()[0].tasks.total, 0)
assert.deepEqual(team.slots(project.id), { project: project.id, running: 0, capacity: 2 })

code(() => team.createProject({ name: 'x', lead: 'nobody' }), 'no-lead')
code(() => team.createProject({ name: '  ', lead: 'alpha' }), 'bad-project')
code(() => team.createProject({ name: 'x', lead: 'alpha', members: ['nobody'] }), 'no-member')
assert.equal(team.listProjects().length, 1, 'failed creation leaves no project')

// membership changes are lead-only and keep the roster coherent
await team.addMember({ project: project.id, member: 'delta', by: 'alpha' })
assert.deepEqual(team.project(project.id).members, ['beta', 'gamma', 'delta'])
await rejects(team.addMember({ project: project.id, member: 'beta', by: 'beta' }), 'not-lead')
await rejects(team.addMember({ project: project.id, member: 'alpha', by: 'alpha' }), 'bad-member')

// ── one agent, one active team ──────────────────────────────────────────────
// The binding model keeps one active conversation per agent, so two teams would
// wake the same conversation for both projects; the roster refuses that.
code(() => team.createProject({ name: '第二队', lead: 'alpha' }), 'agent-busy-team')
code(() => team.createProject({ name: '第二队', lead: 'beta', members: ['delta'] }), 'agent-busy-team')
assert.equal(team.listProjects().length, 1, 'a refused project leaves nothing behind')

// leaving the team frees the agent
await team.removeMember({ project: project.id, member: 'delta', by: 'alpha' })
const second = team.createProject({ name: '第二队', lead: 'delta' })
assert.match(second.id, /^p-[a-z0-9]{4,12}$/)
await rejects(team.addMember({ project: second.id, member: 'alpha', by: 'delta' }), 'agent-busy-team')

// archiving frees every member, including the lead, and freezes new work
const archived = await team.archiveProject({ project: second.id, by: 'delta' })
assert.equal(archived.status, 'archived')
assert.equal(team.listProjects().find(item => item.id === second.id).status, 'archived')
code(() => team.createTask({ project: second.id, title: 'x', brief: 'y' }), 'project-archived')
await rejects(team.addMember({ project: second.id, member: 'beta', by: 'delta' }), 'project-archived')
const third = team.createProject({ name: '第三队', lead: 'delta' })
assert.match(third.id, /^p-[a-z0-9]{4,12}$/, 'an archived project no longer occupies its members')

// ── tasks and assignment ────────────────────────────────────────────────────

const task = await team.createTask({ project: project.id, title: '重写查询层', brief: '按记录里的约束重写', createdBy: 'alpha' })
assert.match(task.id, /^t-[a-z0-9]{4,12}$/)
assert.equal(task.status, 'open')
assert.equal(task.assignee, '')

const assigned = await team.assignTask({ project: project.id, task: task.id, member: 'beta', by: 'alpha' })
assert.equal(assigned.task.status, 'assigned')
assert.equal(assigned.task.assignee, 'beta')
assert.equal(assigned.attempt.state, 'queued')

await rejects(team.assignTask({ project: project.id, task: task.id, member: 'beta', by: 'beta' }), 'not-lead')
await rejects(team.assignTask({ project: project.id, task: task.id, member: 'nobody', by: 'alpha' }), 'no-member')

// reclaiming cancels the previous open attempt
const reassigned = await team.assignTask({ project: project.id, task: task.id, member: 'gamma', by: 'alpha' })
assert.equal(reassigned.task.attempts.length, 2)
assert.equal(reassigned.task.attempts[0].state, 'cancelled')
assert.equal(reassigned.attempt.state, 'queued')

// ── claim and report ────────────────────────────────────────────────────────

await rejects(team.claimTask({ project: project.id, task: task.id, agent: 'beta' }), 'not-assignee')
const claimed = await team.claimTask({ project: project.id, task: task.id, agent: 'gamma', sessionId: 's-1' })
assert.equal(claimed.task.status, 'running')
assert.equal(claimed.attempt.state, 'running')
assert.equal(claimed.attempt.sessionId, 's-1')
assert.equal(team.slots(project.id).running, 1, 'a running attempt occupies one slot')

const progress = await team.reportTask({ project: project.id, task: task.id, agent: 'gamma', state: 'progress', summary: '改了一半' })
assert.equal(progress.task.status, 'running')
assert.equal(progress.attempt.state, 'running')
assert.equal(progress.attempt.report.state, 'progress')

await rejects(team.reportTask({ project: project.id, task: task.id, agent: 'beta', state: 'ready', summary: 'x' }), 'not-assignee')
await rejects(team.reportTask({ project: project.id, task: task.id, agent: 'gamma', state: 'finished', summary: 'x' }), 'bad-state')
await rejects(team.reportTask({ project: project.id, task: task.id, agent: 'gamma', state: 'ready', summary: '' }), 'bad-report')

const ready = await team.reportTask({
  project: project.id,
  task: task.id,
  agent: 'gamma',
  state: 'ready',
  summary: '查询层已重写，测试全绿',
  files: ['src/query.js', 'test-query.mjs'],
  knowledge: ['query-layer-notes', 'query-layer-notes'],
})
assert.equal(ready.task.status, 'review')
assert.equal(ready.attempt.state, 'ready')
assert.deepEqual(ready.attempt.report.files, ['src/query.js', 'test-query.mjs'])
assert.deepEqual(ready.attempt.report.knowledge, ['query-layer-notes'], 'task knowledge ids dedupe')
assert.equal(team.slots(project.id).running, 0, 'a finished attempt frees its slot')
assert.equal(ready.attempt.endedAt !== '', true)

// a closed task refuses further reports and assignments
const closed = await team.closeTask({ project: project.id, task: task.id, by: 'alpha', outcome: 'done', note: '验收通过' })
assert.equal(closed.status, 'done')
assert.equal(closed.closeNote, '验收通过')
await rejects(team.reportTask({ project: project.id, task: task.id, agent: 'gamma', state: 'ready', summary: 'x' }), 'task-closed')
await rejects(team.closeTask({ project: project.id, task: task.id, by: 'alpha', outcome: 'done' }), 'task-closed')
await rejects(team.closeTask({ project: project.id, task: task.id, by: 'beta', outcome: 'cancelled' }), 'not-lead')

// ── report states drive the task ────────────────────────────────────────────

const blocked = await team.createTask({ project: project.id, title: '接入上游', brief: '需要权限', assignee: 'beta', createdBy: 'alpha' })
assert.equal(blocked.status, 'assigned')
await team.claimTask({ project: project.id, task: blocked.id, agent: 'beta' })
const blockedReport = await team.reportTask({ project: project.id, task: blocked.id, agent: 'beta', state: 'blocked', summary: '缺 token', question: '能给我仓库写权限吗' })
assert.equal(blockedReport.task.status, 'blocked')
assert.equal(blockedReport.attempt.report.question, '能给我仓库写权限吗')

const cancelled = await team.createTask({ project: project.id, title: '补文档', brief: '写 README', assignee: 'gamma', createdBy: 'alpha' })
await team.claimTask({ project: project.id, task: cancelled.id, agent: 'gamma' })
const dropped = await team.reportTask({ project: project.id, task: cancelled.id, agent: 'gamma', state: 'dropped', summary: 'README 已由别人补过' })
assert.equal(dropped.task.status, 'cancelled')
assert.equal(dropped.attempt.state, 'dropped')

// a waiting report leaves the attempt open for another dispatch
const waiting = await team.createTask({ project: project.id, title: '选型', brief: '在 A/B 中选一个', assignee: 'beta', createdBy: 'alpha' })
await team.claimTask({ project: project.id, task: waiting.id, agent: 'beta' })
const waitingReport = await team.reportTask({ project: project.id, task: waiting.id, agent: 'beta', state: 'waiting', summary: '两个方案都能过', question: '优先延迟还是内存' })
assert.equal(waitingReport.task.status, 'waiting')
assert.equal(waitingReport.attempt.state, 'waiting')

// close cancels open attempts
const cancelOpen = await team.createTask({ project: project.id, title: '暂停线', brief: '先别做', assignee: 'gamma', createdBy: 'alpha' })
await team.claimTask({ project: project.id, task: cancelOpen.id, agent: 'gamma' })
const cancelledClose = await team.closeTask({ project: project.id, task: cancelOpen.id, by: 'alpha', outcome: 'cancelled' })
assert.equal(cancelledClose.status, 'cancelled')
assert.equal(cancelledClose.attempts[0].state, 'cancelled')

// ── listing and member status ───────────────────────────────────────────────

const all = team.listTasks({ project: project.id })
assert.equal(all.project.id, project.id)
assert.equal(all.tasks.length, 5)
const onlyBeta = team.listTasks({ project: project.id, agent: 'beta' })
assert.equal(onlyBeta.tasks.every(row => row.assignee === 'beta'), true)
const onlyReview = team.listTasks({ project: project.id, status: 'review' })
assert.equal(onlyReview.tasks.length, 0, 'the review task was accepted before the other tasks were created')

const status = team.memberStatus({ project: project.id, member: 'beta' })
assert.equal(status.member, 'beta')
assert.equal(status.active.some(row => row.id === blocked.id), true)
assert.equal(status.busy, false, 'beta holds no running attempt')
assert.equal(status.active.some(row => row.id === waiting.id), true, 'the waiting task shows as active')
assert.ok(status.last.report !== undefined)

// a member with an active task cannot be removed
await rejects(team.removeMember({ project: project.id, member: 'beta', by: 'alpha' }), 'member-busy')

// ── persistence, ids and events ─────────────────────────────────────────────

assert.match(task.id, /^t-[a-z0-9]{4,12}$/)
assert.match(assigned.attempt.id, /^a-[a-z0-9]{4,12}$/)
const events = fs.readFileSync(path.join(root, 'projects', project.id, 'events.jsonl'), 'utf8').trim().split('\n')
assert.equal(events.length > 5, true)
assert.equal(events.some(line => JSON.parse(line).type === 'report.recorded'), true)

const reopened = createTeam({ rootDir: root, agents: () => agents })
const persisted = reopened.project(project.id)
assert.equal(persisted.name, '搜索重写')
assert.equal(persisted.tasks.length, 5)
assert.equal(persisted.tasks.find(item => item.id === task.id).status, 'done')

// ── stale recovery ──────────────────────────────────────────────────────────

const stale = await reopened.createTask({ project: project.id, title: '中断的活', brief: '中途宿主停了', assignee: 'beta', createdBy: 'alpha' })
await reopened.claimTask({ project: project.id, task: stale.id, agent: 'beta' })
const tasksPath = path.join(root, 'projects', project.id, 'tasks.json')
const doc = JSON.parse(fs.readFileSync(tasksPath, 'utf8'))
const staleTask = doc.tasks.find(item => item.id === stale.id)
staleTask.attempts[0].startedAt = '2020-01-01T00:00:00.000Z'
fs.writeFileSync(tasksPath, JSON.stringify(doc, null, 2), 'utf8')

const afterRestart = createTeam({ rootDir: root, agents: () => agents, staleMs: 60000 })
const recovered = afterRestart.project(project.id).tasks.find(item => item.id === stale.id)
assert.equal(recovered.status, 'failed')
assert.equal(recovered.attempts[0].state, 'failed')
assert.equal(recovered.attempts[0].report.state, 'failed')

// ── stale recovery: resume policy ───────────────────────────────────────────
// `resume` puts the same attempt back in the queue with a recovery marker; the
// dispatcher turns that marker into the wake message's recovery note.
const resumeRoot = path.join(scratch, 'resume')
const resumeTeam = createTeam({ rootDir: resumeRoot, agents: () => agents, stalePolicy: 'resume' })
const resumeProject = resumeTeam.createProject({ name: '恢复队', lead: 'alpha', members: ['beta'] })
const resumeTask = await resumeTeam.createTask({
  project: resumeProject.id,
  title: '中断的活',
  brief: '宿主中途停了',
  assignee: 'beta',
  createdBy: 'alpha',
})
await resumeTeam.claimTask({ project: resumeProject.id, task: resumeTask.id, agent: 'beta' })
const resumePath = path.join(resumeRoot, 'projects', resumeProject.id, 'tasks.json')
const resumeDoc = JSON.parse(fs.readFileSync(resumePath, 'utf8'))
resumeDoc.tasks[0].attempts[0].startedAt = '2020-01-01T00:00:00.000Z'
fs.writeFileSync(resumePath, JSON.stringify(resumeDoc, null, 2), 'utf8')

const resumed = createTeam({ rootDir: resumeRoot, agents: () => agents, stalePolicy: 'resume', staleMs: 60000 })
const resumedTask = resumed.project(resumeProject.id).tasks.find(item => item.id === resumeTask.id)
assert.equal(resumedTask.status, 'assigned')
assert.equal(resumedTask.attempts[0].state, 'queued')
assert.equal(resumedTask.attempts[0].recovered, true)
const due = resumed.pendingDispatches()
assert.equal(due.length, 1)
assert.equal(due[0].recovered, true)

// ── Batch-2: state-machine invariants (A-07/A-08/A-10/A-11/A-12/B-15/B-17) ──
const invRoot = path.join(scratch, 'invariants')
const inv = createTeam({ rootDir: invRoot, agents: () => agents })

// A-07: capacity gates a manual claim, and slots count attempts, not tasks
const capP = inv.createProject({ name: '容量', lead: 'alpha', members: ['beta', 'gamma'], capacity: 1 })
const capT1 = await inv.createTask({ project: capP.id, title: 't1', brief: 'b1', assignee: 'beta', createdBy: 'alpha' })
const capT2 = await inv.createTask({ project: capP.id, title: 't2', brief: 'b2', assignee: 'gamma', createdBy: 'alpha' })
await inv.claimTask({ project: capP.id, task: capT1.id, agent: 'beta' })
assert.equal(inv.slots(capP.id).running, 1)
await rejects(inv.claimTask({ project: capP.id, task: capT2.id, agent: 'gamma' }), 'capacity')
assert.equal(inv.slots(capP.id).running, 1, 'a refused claim starts nothing')
assert.equal(inv.project(capP.id).tasks.find(item => item.id === capT2.id).status, 'assigned')
// the dispatcher already gated on slots before it woke anybody, so it passes
await inv.claimTask({ project: capP.id, task: capT2.id, agent: 'gamma', fromDispatch: true })
assert.equal(inv.slots(capP.id).running, 2, 'fromDispatch is the dispatcher path, not a tool bypass')

// free the roster for the next scenario (one active team per agent)
await inv.archiveProject({ project: capP.id, by: 'alpha' })

// A-08: a report needs a running attempt
const rptP = inv.createProject({ name: '汇报', lead: 'alpha', members: ['beta'], capacity: 3 })
const rptT = await inv.createTask({ project: rptP.id, title: 'r', brief: 'b', assignee: 'beta', createdBy: 'alpha' })
await rejects(inv.reportTask({ project: rptP.id, task: rptT.id, agent: 'beta', state: 'ready', summary: 'x' }), 'not-running')
assert.equal(inv.project(rptP.id).tasks[0].status, 'assigned', 'a refused report leaves the task alone')
assert.equal(inv.project(rptP.id).tasks[0].attempts[0].startedAt, '')
await inv.claimTask({ project: rptP.id, task: rptT.id, agent: 'beta' })
await inv.reportTask({ project: rptP.id, task: rptT.id, agent: 'beta', state: 'progress', summary: '改了一半' })
// reassigning the same member must not let the old session's report land on the
// freshly queued attempt
const reassignedSame = await inv.assignTask({ project: rptP.id, task: rptT.id, member: 'beta', by: 'alpha' })
assert.equal(reassignedSame.task.attempts[0].state, 'cancelled')
await rejects(inv.reportTask({ project: rptP.id, task: rptT.id, agent: 'beta', state: 'ready', summary: '迟到的报告' }), 'not-running')
assert.equal(inv.project(rptP.id).tasks[0].status, 'assigned', 'the late report did not touch the new attempt')

// A-10: waiting resumes through a fresh attempt carrying the lead's answer
await inv.claimTask({ project: rptP.id, task: rptT.id, agent: 'beta' })
await inv.reportTask({ project: rptP.id, task: rptT.id, agent: 'beta', state: 'waiting', summary: '两个方案', question: '优先延迟还是内存' })
const answered = await inv.assignTask({ project: rptP.id, task: rptT.id, member: 'beta', by: 'alpha', note: '优先延迟' })
assert.equal(answered.attempt.state, 'queued')
assert.equal(answered.attempt.note, '优先延迟')
assert.equal(answered.attempt.previousQuestion, '优先延迟还是内存')
const answeredRow = inv.pendingDispatches().find(item => item.attempt === answered.attempt.id)
assert.equal(answeredRow.note, '优先延迟', 'the wake message can carry the answer')
assert.equal(answeredRow.question, '优先延迟还是内存')
assert.equal(inv.pendingRelays().filter(item => item.project === rptP.id).length, 0, 'the superseded waiting report is not relayed')

await inv.archiveProject({ project: rptP.id, by: 'alpha' })

// A-12: closing or reassigning never leaves a relay behind
const relayP = inv.createProject({ name: '转达', lead: 'alpha', members: ['beta', 'gamma'], capacity: 3 })
const relayT = await inv.createTask({ project: relayP.id, title: 'r', brief: 'b', assignee: 'beta', createdBy: 'alpha' })
await inv.claimTask({ project: relayP.id, task: relayT.id, agent: 'beta' })
await inv.reportTask({ project: relayP.id, task: relayT.id, agent: 'beta', state: 'waiting', summary: 'q', question: 'q?' })
assert.equal(inv.pendingRelays().filter(item => item.project === relayP.id).length, 1)
await inv.closeTask({ project: relayP.id, task: relayT.id, by: 'alpha', outcome: 'cancelled' })
assert.equal(inv.pendingRelays().filter(item => item.project === relayP.id).length, 0, 'a closed task does not relay')
const closedAttempt = inv.project(relayP.id).tasks[0].attempts[0]
assert.equal(closedAttempt.state, 'cancelled')
assert.equal(closedAttempt.relaySkipped, 'task cancelled', 'the reason is recorded, not just dropped')
assert.equal(closedAttempt.report.state, 'waiting', 'the report stays as history')

const relayT2 = await inv.createTask({ project: relayP.id, title: 'r2', brief: 'b2', assignee: 'beta', createdBy: 'alpha' })
await inv.claimTask({ project: relayP.id, task: relayT2.id, agent: 'beta' })
await inv.reportTask({ project: relayP.id, task: relayT2.id, agent: 'beta', state: 'waiting', summary: 'q2', question: 'q2?' })
await inv.assignTask({ project: relayP.id, task: relayT2.id, member: 'gamma', by: 'alpha' })
assert.equal(inv.pendingRelays().filter(item => item.project === relayP.id).length, 0, 'a reassigned task does not relay the superseded attempt')

const relayT3 = await inv.createTask({ project: relayP.id, title: 'r3', brief: 'b3', assignee: 'beta', createdBy: 'alpha' })
await inv.claimTask({ project: relayP.id, task: relayT3.id, agent: 'beta' })
await inv.reportTask({ project: relayP.id, task: relayT3.id, agent: 'beta', state: 'ready', summary: 'done' })
assert.equal(inv.pendingRelays().filter(item => item.project === relayP.id).length, 1)
await inv.closeTask({ project: relayP.id, task: relayT3.id, by: 'alpha', outcome: 'done' })
assert.equal(inv.pendingRelays().filter(item => item.project === relayP.id).length, 0, 'an accepted task does not relay its report again')

await inv.archiveProject({ project: relayP.id, by: 'alpha' })

// A-11: archiving freezes dispatch, relay and recovery
const archP = inv.createProject({ name: '归档', lead: 'delta', members: ['beta'], capacity: 2 })
const archT = await inv.createTask({ project: archP.id, title: 'a', brief: 'b', assignee: 'beta', createdBy: 'delta' })
await inv.claimTask({ project: archP.id, task: archT.id, agent: 'beta' })
await inv.reportTask({ project: archP.id, task: archT.id, agent: 'beta', state: 'waiting', summary: 'q', question: 'q?' })
assert.equal(inv.pendingRelays().filter(item => item.project === archP.id).length, 1)
await inv.archiveProject({ project: archP.id, by: 'delta' })
assert.equal(inv.pendingDispatches().filter(item => item.project === archP.id).length, 0, 'an archived project dispatches nothing')
assert.equal(inv.pendingRelays().filter(item => item.project === archP.id).length, 0, 'an archived project relays nothing')
const archivedTask = inv.project(archP.id).tasks[0]
assert.equal(archivedTask.status, 'cancelled', 'the open task follows its attempt into a terminal state')
assert.equal(archivedTask.attempts[0].state, 'cancelled')
assert.equal(archivedTask.attempts[0].cancelledReason, 'project-archived')
assert.equal(inv.recoverStale(Date.now() + 10 * 60_000), 0, 'archived attempts are never recovered')

// A-11: creating a task while the project is being archived loses the race
const raceP = inv.createProject({ name: '竞态', lead: 'gamma', members: ['alpha'], capacity: 2 })
const race = await Promise.allSettled([
  inv.archiveProject({ project: raceP.id, by: 'gamma' }),
  inv.createTask({ project: raceP.id, title: 'late', brief: 'b', createdBy: 'user' }),
])
assert.equal(race[1].status, 'rejected')
assert.equal(race[1].reason.code, 'project-archived')
assert.equal(inv.project(raceP.id).tasks.length, 0, 'nothing was created in the archived project')

// B-17: the store refuses a task created by somebody who is not the lead
const memberP = inv.createProject({ name: '越权', lead: 'alpha', members: ['beta'], capacity: 2 })
await rejects(inv.createTask({ project: memberP.id, title: 'x', brief: 'y', createdBy: 'beta' }), 'not-lead')
assert.equal(inv.project(memberP.id).tasks.length, 0)
const asUser = await inv.createTask({ project: memberP.id, title: 'x', brief: 'y', createdBy: 'user' })
assert.equal(asUser.status, 'open', 'the panel (the user) may still create tasks')

await inv.archiveProject({ project: memberP.id, by: 'alpha' })

// B-15: a dead attempt becomes a terminal state with a report for the lead
const failP = inv.createProject({ name: '失败', lead: 'alpha', members: ['beta'], capacity: 2 })
const failT = await inv.createTask({ project: failP.id, title: 'f', brief: 'b', assignee: 'beta', createdBy: 'alpha' })
const failedAttempt = await inv.failAttempt({
  project: failP.id,
  task: failT.id,
  attempt: failT.attempts[0].id,
  reason: 'dispatch failed 3 times: no session',
})
assert.equal(failedAttempt.changed, true)
assert.equal(failedAttempt.attempt.state, 'failed')
assert.equal(failedAttempt.attempt.report.state, 'failed')
assert.match(failedAttempt.attempt.report.summary, /no session/)
assert.equal(inv.project(failP.id).tasks[0].status, 'failed')
assert.equal(inv.pendingDispatches().filter(item => item.project === failP.id).length, 0, 'a failed attempt is not dispatched again')
assert.equal(inv.pendingRelays().filter(item => item.project === failP.id).length, 1, 'the lead still hears about the failure')
// failAttempt is idempotent: an attempt that already left running is untouched
const again = await inv.failAttempt({ project: failP.id, task: failT.id, attempt: failT.attempts[0].id, reason: 'x' })
assert.equal(again.changed, false)

await inv.archiveProject({ project: failP.id, by: 'alpha' })

// A-09: the delivery marker is what a retry reads
const devP = inv.createProject({ name: '投递', lead: 'alpha', members: ['beta'], capacity: 2 })
const devT = await inv.createTask({ project: devP.id, title: 'd', brief: 'b', assignee: 'beta', createdBy: 'alpha' })
const devAttempt = devT.attempts[0].id
await inv.recordDelivery({ project: devP.id, task: devT.id, attempt: devAttempt, state: 'sending' })
assert.equal(inv.pendingDispatches()[0].delivery.state, 'sending')
await inv.recordDelivery({ project: devP.id, task: devT.id, attempt: devAttempt, state: 'sent', key: 'k' })
assert.equal(inv.pendingDispatches()[0].delivery.state, 'sent')
await inv.recordDelivery({ project: devP.id, task: devT.id, attempt: devAttempt, state: 'none' })
assert.equal(inv.pendingDispatches()[0].delivery, null, 'a transport error clears the marker so the send can retry')
await rejects(inv.recordDelivery({ project: devP.id, task: devT.id, attempt: devAttempt, state: 'bogus' }), 'bad-delivery')

fs.rmSync(scratch, { recursive: true, force: true })
console.log('ALL TEAM TESTS PASSED')
