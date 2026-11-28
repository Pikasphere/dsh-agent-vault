/**
 * Agent teams: projects, tasks, attempts and reports, stored as files.
 *
 * A team is a project with one lead and several members; every member is an
 * agent from the vault registry — the unit of a team is the agent, never a
 * session. Tasks are assigned to members; each hand-over is an attempt, and a
 * member reports through a small, fixed state machine:
 *
 *   Task:    open → assigned → running → (waiting | review | blocked) → done | failed | cancelled
 *   Attempt: queued → running → (running | waiting | ready | blocked | failed | dropped | cancelled)
 *
 * Invariants the state machine enforces here (each one used to be a comment):
 *
 * - only a `running` attempt may report, so a report cannot skip the claim and a
 *   late report from a superseded attempt cannot land on the new one;
 * - `claimTask` honours the project capacity, except when the dispatcher (which
 *   already gated on `slots`) passes `fromDispatch: true`;
 * - queued work never leaves an archived project: pending queues and stale
 *   recovery skip it, and archiving cancels the attempts that were open;
 * - a report is relayed only while its task is still live and its attempt was not
 *   cancelled; cancelling records `relaySkipped`, the reason it will never go out;
 * - delivery is recorded on the attempt (`delivery` / `relayDelivery`) before the
 *   send, so a restart can tell "never sent" from "sent but unconfirmed".
 *
 * Plain Node file storage, no Cordis dependency, so the model tools, the panel
 * and the tests all use the same functions.
 *
 * Layout:
 *   <root>/team/projects/<projectId>/project.json   members, lead, capacity
 *   <root>/team/projects/<projectId>/tasks.json     materialized tasks + attempts (source of truth)
 *   <root>/team/projects/<projectId>/events.jsonl   append-only audit log
 *
 * `events.jsonl` is an audit log, not a recovery source: it never carried the
 * task text (`task.created` has no title/brief), the report bodies or the attempt
 * cancellations, so `tasks.json` cannot be rebuilt from it. Recovery reads
 * `tasks.json`; the event stream is for people reading history.
 *
 * @module team/store
 */

import fs from 'node:fs'
import path from 'node:path'

import { MemoryError } from '../store.js'

const ID_RE = /^[pt]-[a-z0-9]{4,12}$/
const ATTEMPT_RE = /^a-[a-z0-9]{4,12}$/
const AGENT_ID = /^[a-z0-9][a-z0-9-]{0,63}$/

const TASK_STATES = new Set(['open', 'assigned', 'running', 'waiting', 'review', 'blocked', 'failed', 'done', 'cancelled'])
const TERMINAL_TASK = new Set(['done', 'cancelled'])
const ACTIVE_TASK = new Set(['open', 'assigned', 'running', 'waiting', 'review', 'blocked'])
const REPORT_STATES = new Set(['progress', 'waiting', 'ready', 'blocked', 'failed', 'dropped'])
const ACTIVE_ATTEMPT = new Set(['queued', 'running', 'waiting'])

/** How a report moves its task. `progress` keeps the task running. */
const TASK_BY_REPORT = {
  progress: 'running',
  waiting: 'waiting',
  ready: 'review',
  blocked: 'blocked',
  failed: 'failed',
  dropped: 'cancelled',
}

const LIMITS = {
  name: 80,
  title: 200,
  brief: 4000,
  acceptance: 1000,
  summary: 600,
  question: 500,
  answer: 500,
  note: 1000,
  files: 20,
  filePath: 300,
  members: 20,
  capacity: [1, 10],
}

function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch {
    return fallback
  }
}

function writeAtomic(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const temp = `${file}.${process.pid}.tmp`
  fs.writeFileSync(temp, text, 'utf8')
  fs.renameSync(temp, file)
}

function collapse(text) {
  return String(text ?? '').replace(/\s+/g, ' ').trim()
}

function soon() {
  return new Date().toISOString()
}

function newId(prefix) {
  return `${prefix}-${Math.random().toString(36).slice(2).padEnd(8, '0').slice(0, 8)}`
}

function clampInt(value, low, high, fallback) {
  const number = Number(value)
  if (!Number.isFinite(number)) return fallback
  return Math.min(Math.max(Math.trunc(number), low), high)
}

function textOf(value, limit, code) {
  const text = collapse(value).slice(0, limit)
  if (text === '') throw new MemoryError(code, 'text is required')
  return text
}

/**
 * Create the team store rooted at `<memoryDir>/team`.
 * `agents()` returns the registered agents (`{id, name}`), so the team layer
 * never keeps its own copy of the roster.
 */
export function createTeam(options = {}) {
  const root = path.resolve(options.rootDir || '.')
  const projectsDir = path.join(root, 'projects')
  const knownAgents = typeof options.agents === 'function' ? options.agents : () => []
  const staleMs = Number.isFinite(options.staleMs) && options.staleMs > 0 ? options.staleMs : 30 * 60 * 1000
  // How an attempt left `running` by a stopped host comes back: `fail` asks a
  // person to reassign it; `resume` requeues the same attempt and the wake
  // message carries a recovery note.
  const stalePolicy = options.stalePolicy === 'resume' ? 'resume' : 'fail'

  /** One promise chain per project: every mutation reads, changes and writes under the same lock. */
  const locks = new Map()

  fs.mkdirSync(projectsDir, { recursive: true })

  function dirOf(id) {
    return path.join(projectsDir, id)
  }
  function projectFile(id) {
    return path.join(dirOf(id), 'project.json')
  }
  function tasksFile(id) {
    return path.join(dirOf(id), 'tasks.json')
  }
  function eventsFile(id) {
    return path.join(dirOf(id), 'events.jsonl')
  }

  function agentMap() {
    return new Map(knownAgents().map(agent => [agent.id, agent]))
  }

  function requireKnownAgent(id, code = 'no-agent') {
    const key = String(id ?? '')
    if (!AGENT_ID.test(key)) throw new MemoryError(code, `invalid agent id: ${key || '(empty)'}`)
    if (!agentMap().has(key)) throw new MemoryError(code, `unknown agent: ${key}`)
    return key
  }

  function projectIdOf(value) {
    const id = String(value ?? '')
    if (!/^p-[a-z0-9]{4,12}$/.test(id)) throw new MemoryError('bad-project', `invalid project id: ${id || '(empty)'}`)
    return id
  }

  function taskIdOf(value) {
    const id = String(value ?? '')
    if (!/^t-[a-z0-9]{4,12}$/.test(id)) throw new MemoryError('bad-task', `invalid task id: ${id || '(empty)'}`)
    return id
  }

  function withLock(id, run) {
    const previous = locks.get(id) ?? Promise.resolve()
    const next = previous.then(run, run)
    locks.set(id, next.then(() => undefined, () => undefined))
    return next
  }

  function event(project, type, payload = {}) {
    fs.appendFileSync(eventsFile(project), `${JSON.stringify({ at: soon(), type, project, ...payload })}\n`)
  }

  function readProject(id) {
    const project = readJson(projectFile(id), undefined)
    if (project === undefined || project === null) throw new MemoryError('no-project', `unknown project: ${id}`)
    return project
  }

  function saveProject(project) {
    project.updatedAt = soon()
    writeAtomic(projectFile(project.id), `${JSON.stringify(project, null, 2)}\n`)
  }

  function readTasks(id) {
    const doc = readJson(tasksFile(id), { version: 1, tasks: [] })
    return Array.isArray(doc.tasks) ? doc : { version: 1, tasks: [] }
  }

  function saveTasks(projectId, doc) {
    doc.updatedAt = soon()
    writeAtomic(tasksFile(projectId), `${JSON.stringify(doc, null, 2)}\n`)
  }

  function findTask(doc, taskId) {
    const task = doc.tasks.find(item => item.id === taskId)
    if (task === undefined) throw new MemoryError('no-task', `unknown task: ${taskId}`)
    return task
  }

  function activeAttemptOf(task) {
    for (let index = task.attempts.length - 1; index >= 0; index -= 1) {
      if (ACTIVE_ATTEMPT.has(task.attempts[index].state)) return task.attempts[index]
    }
    return undefined
  }

  /**
   * Cancel an open attempt. A report it already wrote is deliberately *not*
   * deleted (it is the record of what the member said) but it must never be
   * relayed: `relaySkipped` is the durable reason, checked by `pendingRelays`.
   */
  function cancelActiveAttempt(attempt, reason) {
    if (!ACTIVE_ATTEMPT.has(attempt.state)) return
    attempt.state = 'cancelled'
    attempt.endedAt = soon()
    attempt.cancelledReason = reason
    attempt.relaySkipped = reason
  }

  function newAttempt(task, assignee, extra = {}) {
    return {
      id: newId('a'),
      task: task.id,
      assignee,
      sessionId: '',
      state: 'queued',
      createdAt: soon(),
      startedAt: '',
      endedAt: '',
      ...extra,
    }
  }

  /** Running attempts in one project (the dispatcher's concurrency unit). */
  function runningAttempts(doc) {
    let running = 0
    for (const task of doc.tasks) {
      for (const attempt of task.attempts) {
        if (attempt.state === 'running') running += 1
      }
    }
    return running
  }

  function attemptOf(task, attemptId) {
    const attempt = task.attempts.find(item => item.id === attemptId)
    if (attempt === undefined) throw new MemoryError('no-attempt', `unknown attempt: ${attemptId}`)
    return attempt
  }

  function requireEditor(project, editor) {
    // The panel acts as the user, who owns every project.
    if (editor !== project.lead && editor !== 'user') {
      throw new MemoryError('not-lead', `only the lead (${project.lead}) or the user may do this`)
    }
    return editor
  }

  function requireMember(project, id) {
    if (!project.members.includes(id)) throw new MemoryError('not-member', `${id} is not a member of this project`)
    return id
  }

  function requireActive(project) {
    if (project.status === 'archived') throw new MemoryError('project-archived', `project ${project.id} is archived; create a new one`)
    return project
  }

  /** The active project an agent already belongs to, if any. One agent, one team. */
  function projectOfAgent(agentId, exceptId = '') {
    for (const summary of listProjects()) {
      if (summary.id === exceptId || summary.status !== 'active') continue
      const project = readProject(summary.id)
      if (project.lead === agentId || project.members.includes(agentId)) return project
    }
    return undefined
  }

  function requireSoloAgent(agentId, exceptId = '') {
    const other = projectOfAgent(agentId, exceptId)
    if (other !== undefined) {
      throw new MemoryError(
        'agent-busy-team',
        `${agentId} already belongs to project "${other.name}" (${other.id}); an agent may join one active team at a time`,
      )
    }
    return agentId
  }

  // ── projects ───────────────────────────────────────────────────────────────

  function createProject(input = {}) {
    const name = textOf(input.name, LIMITS.name, 'bad-project')
    const lead = requireKnownAgent(input.lead, 'no-lead')
    const rawMembers = Array.isArray(input.members) ? input.members : []
    const members = []
    for (const item of rawMembers) {
      const member = requireKnownAgent(item, 'no-member')
      if (member === lead || members.includes(member)) continue
      members.push(member)
    }
    if (members.length > LIMITS.members) throw new MemoryError('bad-members', `at most ${LIMITS.members} members`)
    requireSoloAgent(lead)
    for (const member of members) requireSoloAgent(member)
    const roomId = typeof input.roomId === 'string' ? input.roomId.trim().slice(0, 40) : ''
    const now = soon()
    let id = newId('p')
    while (fs.existsSync(dirOf(id))) id = newId('p')
    const project = {
      version: 1,
      id,
      name,
      lead,
      members,
      roomId,
      capacity: clampInt(input.capacity, LIMITS.capacity[0], LIMITS.capacity[1], 3),
      status: 'active',
      createdAt: now,
      updatedAt: now,
    }
    saveProject(project)
    event(id, 'project.created', { lead, members })
    return project
  }

  function listProjects() {
    let names = []
    try {
      names = fs.readdirSync(projectsDir).filter(name => /^p-[a-z0-9]{4,12}$/.test(name))
    } catch {
      return []
    }
    const rows = []
    for (const id of names) {
      try {
        const project = readProject(id)
        const doc = readTasks(id)
        const total = doc.tasks.length
        const active = doc.tasks.filter(task => ACTIVE_TASK.has(task.status)).length
        const running = runningAttempts(doc)
        rows.push({
          id: project.id,
          name: project.name,
          lead: project.lead,
          members: project.members,
          capacity: project.capacity,
          roomId: typeof project.roomId === 'string' ? project.roomId : '',
          status: project.status,
          running,
          createdAt: project.createdAt,
          updatedAt: project.updatedAt,
          tasks: { total, active, done: total - active },
        })
      } catch {
        /* a broken project directory is skipped, never fatal */
      }
    }
    rows.sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)))
    return rows
  }

  function project(id) {
    const project = readProject(projectIdOf(id))
    const tasks = readTasks(project.id).tasks
    const running = runningAttempts({ tasks })
    return { ...project, tasks, running }
  }

  /** How many attempts run in a project, and how many may run at once. */
  function slots(projectId) {
    const id = projectIdOf(projectId)
    const project = readProject(id)
    const doc = readTasks(id)
    return { project: id, running: runningAttempts(doc), capacity: project.capacity }
  }

  function addMember(input = {}) {
    const id = projectIdOf(input.project)
    return withLock(id, () => {
      const project = readProject(id)
      requireEditor(project, input.by)
      requireActive(project)
      const member = requireKnownAgent(input.member, 'no-member')
      if (member === project.lead) throw new MemoryError('bad-member', 'the lead is not a member')
      if (project.members.includes(member)) throw new MemoryError('bad-member', `${member} is already a member`)
      if (project.members.length >= LIMITS.members) throw new MemoryError('bad-members', `at most ${LIMITS.members} members`)
      requireSoloAgent(member, id)
      project.members.push(member)
      saveProject(project)
      event(id, 'member.added', { member })
      return project
    })
  }

  function removeMember(input = {}) {
    const id = projectIdOf(input.project)
    return withLock(id, () => {
      const project = readProject(id)
      requireEditor(project, input.by)
      const member = requireMember(project, requireKnownAgent(input.member, 'no-member'))
      const doc = readTasks(id)
      const held = doc.tasks.filter(task => task.assignee === member && ACTIVE_TASK.has(task.status))
      if (held.length > 0) {
        throw new MemoryError('member-busy', `${member} still holds ${held.length} active task(s): ${held.map(task => task.id).join(', ')}`)
      }
      project.members = project.members.filter(item => item !== member)
      saveProject(project)
      event(id, 'member.removed', { member })
      return project
    })
  }

  /** Point the project at a discussion room; a project binds one room at a time. */
  function bindRoom(input = {}) {
    const id = projectIdOf(input.project)
    return withLock(id, () => {
      const project = readProject(id)
      requireEditor(project, input.by)
      requireActive(project)
      const roomId = String(input.roomId ?? '').trim().slice(0, 40)
      if (roomId === '') throw new MemoryError('bad-room', 'room id required')
      if (project.roomId === roomId) return project
      project.roomId = roomId
      saveProject(project)
      event(id, 'project.room', { roomId })
      return project
    })
  }

  /**
   * Park a project: it keeps its history but frees every member, including the
   * lead, to join another active team. Archived projects are never reopened;
   * create a new one instead.
   */
  function archiveProject(input = {}) {
    const id = projectIdOf(input.project)
    return withLock(id, () => {
      const project = readProject(id)
      requireEditor(project, input.by)
      if (project.status === 'archived') return project
      project.status = 'archived'
      saveProject(project)
      // A frozen project must not leave work that can still be woken or
      // recovered. Cancel the open attempts here, in the same lock and before
      // anything can read the new status, and let the task follow them into a
      // terminal state: "assigned with no open attempt" is not a state the
      // dispatcher or the panel can act on.
      const doc = readTasks(id)
      let cancelled = 0
      for (const task of doc.tasks) {
        if (TERMINAL_TASK.has(task.status)) continue
        const active = activeAttemptOf(task)
        if (active === undefined) continue
        cancelActiveAttempt(active, 'project-archived')
        if (task.status === 'assigned' || task.status === 'running' || task.status === 'waiting') {
          task.status = 'cancelled'
          task.closedAt = soon()
          task.closedBy = input.by
          task.closeNote = 'project archived'
          task.updatedAt = task.closedAt
        }
        cancelled += 1
      }
      if (cancelled > 0) saveTasks(id, doc)
      event(id, 'project.archived', { by: input.by, cancelled })
      return project
    })
  }

  // ── tasks ──────────────────────────────────────────────────────────────────

  function createTask(input = {}) {
    // Read once outside the lock so a bad project id / an archived project is a
    // synchronous error for callers (the tools and the panel rely on that), then
    // read again inside the lock: the project may be archived between the two.
    const initial = readProject(projectIdOf(input.project))
    requireActive(initial)
    const title = textOf(input.title, LIMITS.title, 'bad-task')
    const brief = textOf(input.brief, LIMITS.brief, 'bad-task')
    const acceptance = collapse(input.acceptance).slice(0, LIMITS.acceptance)
    const createdBy = String(input.createdBy ?? 'user')
    if (createdBy !== 'user') requireKnownAgent(createdBy, 'no-agent')
    return withLock(initial.id, () => {
      const project = requireActive(readProject(initial.id))
      requireEditor(project, createdBy)
      const assignee = input.assignee === undefined || input.assignee === null || input.assignee === ''
        ? ''
        : requireMember(project, requireKnownAgent(input.assignee, 'no-member'))
      const now = soon()
      const task = {
        id: newId('t'),
        project: project.id,
        title,
        brief,
        acceptance,
        assignee,
        status: 'open',
        createdBy,
        attempts: [],
        knowledge: [],
        createdAt: now,
        updatedAt: now,
        closedAt: '',
        closedBy: '',
        closeNote: '',
      }
      if (assignee !== '') {
        task.status = 'assigned'
        task.attempts.push(newAttempt(task, assignee))
      }
      const doc = readTasks(project.id)
      doc.tasks.push(task)
      saveTasks(project.id, doc)
      event(project.id, 'task.created', { task: task.id, assignee })
      return task
    })
  }

  function assignTask(input = {}) {
    const id = projectIdOf(input.project)
    return withLock(id, () => {
      const project = readProject(id)
      requireEditor(project, input.by)
      requireActive(project)
      const member = requireMember(project, requireKnownAgent(input.member, 'no-member'))
      const doc = readTasks(id)
      const task = findTask(doc, taskIdOf(input.task))
      if (TERMINAL_TASK.has(task.status)) throw new MemoryError('task-closed', `task ${task.id} is ${task.status}`)
      const previous = activeAttemptOf(task)
      // A waiting member resumes through a fresh attempt: the deterministic
      // delivery id is bound to an attempt, so "wake the same attempt again"
      // would be swallowed by the dispatcher's own dedupe. The lead's answer
      // and the question it answers travel on the new attempt instead.
      const note = collapse(input.note).slice(0, LIMITS.answer)
      const question = typeof previous?.report?.question === 'string' ? previous.report.question : ''
      if (previous) cancelActiveAttempt(previous, 'reassigned')
      const attempt = newAttempt(task, member, {
        ...(note === '' ? {} : { note }),
        ...(question === '' ? {} : { previousQuestion: question }),
      })
      task.attempts.push(attempt)
      task.assignee = member
      task.status = 'assigned'
      task.updatedAt = soon()
      saveTasks(id, doc)
      event(id, 'task.assigned', { task: task.id, member, attempt: attempt.id, ...(note === '' ? {} : { note }) })
      return { task, attempt }
    })
  }

  function claimTask(input = {}) {
    const id = projectIdOf(input.project)
    return withLock(id, () => {
      const project = readProject(id)
      const agent = requireKnownAgent(input.agent, 'no-agent')
      const doc = readTasks(id)
      const task = findTask(doc, taskIdOf(input.task))
      if (task.assignee !== agent) throw new MemoryError('not-assignee', `task ${task.id} is assigned to ${task.assignee || '(nobody)'}`)
      if (TERMINAL_TASK.has(task.status)) throw new MemoryError('task-closed', `task ${task.id} is ${task.status}`)
      if (task.status !== 'assigned') throw new MemoryError('bad-state', `task ${task.id} is ${task.status}, not assigned`)
      const attempt = activeAttemptOf(task)
      if (!attempt || attempt.state !== 'queued') throw new MemoryError('bad-state', `task ${task.id} has no queued attempt`)
      // A-07: the capacity is a concurrency limit, not a suggestion. The
      // dispatcher already skipped rows over the limit before it woke anybody,
      // so it passes `fromDispatch` to avoid failing *after* the message went
      // out (which would look like an undelivered attempt and be retried).
      if (input.fromDispatch !== true) {
        const running = runningAttempts(doc)
        if (running >= project.capacity) {
          throw new MemoryError(
            'capacity',
            `project ${project.id} already runs ${running} attempt(s) at capacity ${project.capacity}; ` +
            'wait for a slot or ask the lead to reassign',
          )
        }
      }
      attempt.state = 'running'
      attempt.startedAt = soon()
      attempt.sessionId = typeof input.sessionId === 'string' ? input.sessionId.slice(0, 120) : ''
      task.status = 'running'
      task.updatedAt = soon()
      saveTasks(id, doc)
      event(id, 'attempt.started', { task: task.id, attempt: attempt.id, member: agent })
      return { task, attempt }
    })
  }

  function reportTask(input = {}) {
    const id = projectIdOf(input.project)
    return withLock(id, () => {
      const agent = requireKnownAgent(input.agent, 'no-agent')
      const doc = readTasks(id)
      const task = findTask(doc, taskIdOf(input.task))
      if (task.assignee !== agent) throw new MemoryError('not-assignee', `task ${task.id} is assigned to ${task.assignee || '(nobody)'}`)
      if (TERMINAL_TASK.has(task.status)) throw new MemoryError('task-closed', `task ${task.id} is ${task.status}`)
      const state = String(input.state ?? '')
      if (!REPORT_STATES.has(state)) throw new MemoryError('bad-state', `report state must be one of ${[...REPORT_STATES].join(', ')}`)
      const summary = textOf(input.summary, LIMITS.summary, 'bad-report')
      const question = collapse(input.question).slice(0, LIMITS.question)
      const files = Array.isArray(input.files)
        ? input.files.filter(item => typeof item === 'string' && item.trim() !== '').slice(0, LIMITS.files).map(item => item.trim().slice(0, LIMITS.filePath))
        : []
      const knowledge = Array.isArray(input.knowledge)
        ? [...new Set(input.knowledge.filter(item => typeof item === 'string' && item.trim() !== '').map(item => item.trim().slice(0, 80)))].slice(0, LIMITS.files)
        : []
      const attempt = activeAttemptOf(task)
      if (!attempt) throw new MemoryError('no-attempt', `task ${task.id} has no active attempt`)
      // A-08: a report belongs to the attempt that is actually running. Without
      // this, a report could skip the claim (task → review with nobody working)
      // and a late report from a superseded attempt could land on the fresh
      // queued attempt created by a reassignment.
      if (attempt.state !== 'running') {
        throw new MemoryError(
          'not-running',
          `task ${task.id} attempt ${attempt.id} is ${attempt.state}; claim the task (team_task_claim) ` +
          'so the report belongs to a running attempt',
        )
      }
      const at = soon()
      attempt.report = {
        state,
        summary,
        ...(question === '' ? {} : { question }),
        ...(files.length === 0 ? {} : { files }),
        ...(knowledge.length === 0 ? {} : { knowledge }),
        at,
      }
      if (state === 'progress') {
        // Still working: the task keeps running and the attempt stays open.
      } else {
        attempt.state = state
        attempt.endedAt = at
      }
      task.status = TASK_BY_REPORT[state]
      task.updatedAt = at
      saveTasks(id, doc)
      event(id, 'report.recorded', { task: task.id, attempt: attempt.id, member: agent, state })
      return { task, attempt }
    })
  }

  function closeTask(input = {}) {
    const id = projectIdOf(input.project)
    return withLock(id, () => {
      const project = readProject(id)
      if (input.by !== project.lead && input.by !== 'user') {
        throw new MemoryError('not-lead', `only the lead (${project.lead}) or the user may close a task`)
      }
      const outcome = String(input.outcome ?? '')
      if (outcome !== 'done' && outcome !== 'cancelled') {
        throw new MemoryError('bad-outcome', 'outcome must be done or cancelled')
      }
      const doc = readTasks(id)
      const task = findTask(doc, taskIdOf(input.task))
      if (TERMINAL_TASK.has(task.status)) throw new MemoryError('task-closed', `task ${task.id} is already ${task.status}`)
      const at = soon()
      const active = activeAttemptOf(task)
      if (active) cancelActiveAttempt(active, `task ${outcome}`)
      task.status = outcome
      task.closedAt = at
      task.closedBy = input.by
      task.closeNote = collapse(input.note).slice(0, LIMITS.note)
      task.updatedAt = at
      saveTasks(id, doc)
      event(id, 'task.closed', { task: task.id, outcome, by: input.by })
      return task
    })
  }

  function listTasks(input = {}) {
    const project = readProject(projectIdOf(input.project))
    const doc = readTasks(project.id)
    const status = typeof input.status === 'string' && input.status !== '' ? input.status : ''
    const only = typeof input.agent === 'string' && input.agent !== '' ? input.agent : ''
    let tasks = doc.tasks
    if (only !== '') tasks = tasks.filter(task => task.assignee === only)
    if (status !== '') {
      if (!TASK_STATES.has(status)) throw new MemoryError('bad-status', `unknown status: ${status}`)
      tasks = tasks.filter(task => task.status === status)
    }
    const rows = tasks.slice().sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)))
    return {
      project: { id: project.id, name: project.name, lead: project.lead, members: project.members },
      // A row must stay lossless JSON: an absent report is omitted, never `report: undefined`
      // (the harness rejects tool output carrying undefined-valued properties).
      tasks: rows.map(task => {
        const report = task.attempts.length > 0 ? task.attempts[task.attempts.length - 1].report : undefined
        return {
          id: task.id,
          title: task.title,
          status: task.status,
          assignee: task.assignee,
          updatedAt: task.updatedAt,
          ...report === undefined ? {} : { report },
        }
      }),
    }
  }

  function memberStatus(input = {}) {
    const project = readProject(projectIdOf(input.project))
    const member = requireMember(project, requireKnownAgent(input.member, 'no-member'))
    const doc = readTasks(project.id)
    const own = doc.tasks.filter(task => task.assignee === member)
    const active = own.filter(task => ACTIVE_TASK.has(task.status))
    const last = own
      .slice()
      .sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)))
      .find(task => task.attempts.length > 0)
    return {
      member,
      busy: active.some(task => task.status === 'running'),
      active: active.map(task => ({ id: task.id, title: task.title, status: task.status })),
      finished: own.filter(task => TERMINAL_TASK.has(task.status)).length,
      // Omitted rather than `undefined`: the tool output must survive a JSON round trip.
      ...last === undefined ? {} : {
        last: {
          task: last.id,
          status: last.status,
          ...last.attempts[last.attempts.length - 1].report === undefined
            ? {}
            : { report: last.attempts[last.attempts.length - 1].report },
        },
      },
    }
  }

  /**
   * Work the dispatcher must wake members for: tasks assigned with a queued
   * attempt. Derived from state, so a restart re-runs whatever was not done.
   */
  function pendingDispatches() {
    const rows = []
    for (const summary of listProjects()) {
      // A-11: an archived project is frozen — it must not wake anybody, even
      // though its members may already have joined a different active team.
      if (summary.status !== 'active') continue
      const project = readProject(summary.id)
      const doc = readTasks(summary.id)
      for (const task of doc.tasks) {
        if (task.status !== 'assigned' || task.assignee === '') continue
        const attempt = activeAttemptOf(task)
        if (!attempt || attempt.state !== 'queued') continue
        rows.push({
          project: project.id,
          task: task.id,
          title: task.title,
          brief: task.brief,
          attempt: attempt.id,
          member: task.assignee,
          lead: project.lead,
          recovered: attempt.recovered === true,
          // A-10: the lead's answer and the question it answers ride along.
          note: typeof attempt.note === 'string' ? attempt.note : '',
          question: typeof attempt.previousQuestion === 'string' ? attempt.previousQuestion : '',
          // A-09: what an earlier run recorded about this delivery, if anything.
          delivery: attempt.delivery ?? null,
        })
      }
    }
    return rows
  }

  /**
   * Reports the lead has not seen yet. A report is relayed once its attempt has
   * a `relayedAt`; restarting re-reads the missing ones from the same state.
   */
  function pendingRelays() {
    const relayStates = new Set(['waiting', 'ready', 'blocked', 'failed', 'dropped'])
    const rows = []
    for (const summary of listProjects()) {
      // A-11: frozen projects do not report to anybody.
      if (summary.status !== 'active') continue
      const project = readProject(summary.id)
      const doc = readTasks(summary.id)
      for (const task of doc.tasks) {
        // A-12: a closed task has nothing left to accept, and its report would
        // reach the lead *after* the lead decided; it is history, not a queue row.
        // `failed`/`blocked` tasks still relay — that is how the lead learns.
        if (TERMINAL_TASK.has(task.status)) continue
        for (const attempt of task.attempts) {
          if (!attempt.report || !relayStates.has(attempt.report.state)) continue
          if (typeof attempt.relayedAt === 'string' && attempt.relayedAt !== '') continue
          // A-12: an attempt cancelled by close/reassign keeps its report as a
          // record, but its report was superseded — never relay it.
          if (attempt.state === 'cancelled') continue
          if (typeof attempt.relaySkipped === 'string' && attempt.relaySkipped !== '') continue
          // A relay that exhausted its retries is parked, not retried forever.
          if (attempt.relayDelivery?.state === 'uncertain') continue
          rows.push({
            project: project.id,
            task: task.id,
            title: task.title,
            status: task.status,
            attempt: attempt.id,
            member: attempt.assignee,
            lead: project.lead,
            report: attempt.report,
            relayDelivery: attempt.relayDelivery ?? null,
          })
        }
      }
    }
    return rows
  }

  /** Record that the lead saw a report, so the relay is not sent again. */
  function markRelayed(input = {}) {
    const id = projectIdOf(input.project)
    return withLock(id, () => {
      const doc = readTasks(id)
      const task = findTask(doc, taskIdOf(input.task))
      const attempt = attemptOf(task, input.attempt)
      attempt.relayedAt = soon()
      saveTasks(id, doc)
      event(id, 'report.relayed', { task: task.id, attempt: attempt.id, target: String(input.target ?? '') })
      return { task: task.id, attempt: attempt.id, relayedAt: attempt.relayedAt }
    })
  }

  const DELIVERY_FIELD = { dispatch: 'delivery', relay: 'relayDelivery' }
  const DELIVERY_STATES = new Set(['sending', 'sent', 'uncertain'])

  /**
   * A-09: persist what we know about one outgoing message *before* sending it.
   *
   * `sending` is written first, `sent` after the host accepted the message, and
   * `uncertain` when the two cannot be told apart (the process died in between,
   * or the channel threw after the send). `none` clears the marker again so a
   * transport error that certainly did not deliver can be retried.
   *
   * The record is the only durable evidence: the host's inbox dedupes pending
   * message ids, not consumed ones, and its history cannot distinguish "not
   * sent" from "unreadable".
   */
  function recordDelivery(input = {}) {
    const id = projectIdOf(input.project)
    return withLock(id, () => {
      const doc = readTasks(id)
      const task = findTask(doc, taskIdOf(input.task))
      const attempt = attemptOf(task, input.attempt)
      const field = DELIVERY_FIELD[String(input.kind ?? 'dispatch')]
      if (field === undefined) throw new MemoryError('bad-delivery', 'kind must be dispatch or relay')
      const state = String(input.state ?? '')
      if (state === 'none') {
        delete attempt[field]
        saveTasks(id, doc)
        return { task: task.id, attempt: attempt.id, delivery: null }
      }
      if (!DELIVERY_STATES.has(state)) throw new MemoryError('bad-delivery', `unknown delivery state: ${state}`)
      attempt[field] = {
        state,
        at: soon(),
        ...(typeof input.key === 'string' && input.key !== '' ? { key: input.key.slice(0, 160) } : {}),
        ...(typeof input.reason === 'string' && input.reason !== '' ? { reason: collapse(input.reason).slice(0, 200) } : {}),
      }
      saveTasks(id, doc)
      event(id, 'delivery.recorded', { task: task.id, attempt: attempt.id, kind: field, state })
      return { task: task.id, attempt: attempt.id, delivery: attempt[field] }
    })
  }

  /**
   * B-15: the dispatcher gave up on this attempt. A permanent failure has to
   * become a terminal state with a report, otherwise the queue retries it
   * forever and the lead never hears about it.
   */
  function failAttempt(input = {}) {
    const id = projectIdOf(input.project)
    return withLock(id, () => {
      const doc = readTasks(id)
      const task = findTask(doc, taskIdOf(input.task))
      const attempt = attemptOf(task, input.attempt)
      if (attempt.state !== 'queued' && attempt.state !== 'running' && attempt.state !== 'waiting') {
        return { task, attempt, changed: false }
      }
      const at = soon()
      const summary = collapse(input.reason).slice(0, LIMITS.summary) || 'the dispatcher could not reach this member'
      attempt.state = 'failed'
      attempt.endedAt = at
      attempt.report = { state: 'failed', summary, at }
      task.status = 'failed'
      task.updatedAt = at
      saveTasks(id, doc)
      event(id, 'attempt.failed', { task: task.id, attempt: attempt.id, reason: summary })
      return { task, attempt, changed: true }
    })
  }

  /**
   * Attempts left `running` by a stopped host. `fail` (default) records a failed
   * report and asks a person to reassign; `resume` puts the same attempt back
   * in the queue with `recovered`, and its wake message carries a recovery note
   * telling the worker to inspect what it already did before repeating it.
   * Called once when the plugin starts.
   */
  function recoverStale(now = Date.now()) {
    let recovered = 0
    for (const row of listProjects()) {
      // A-11: an archived project is frozen; restarting must not rewrite it.
      if (row.status !== 'active') continue
      const doc = readTasks(row.id)
      let changed = false
      for (const task of doc.tasks) {
        if (TERMINAL_TASK.has(task.status)) continue
        for (const attempt of task.attempts) {
          if (attempt.state !== 'running') continue
          const started = Date.parse(attempt.startedAt || attempt.createdAt || '')
          if (!Number.isFinite(started) || now - started < staleMs) continue
          if (stalePolicy === 'resume') {
            attempt.state = 'queued'
            attempt.startedAt = ''
            attempt.endedAt = ''
            attempt.recovered = true
            if (attempt.report !== undefined) delete attempt.report
            task.status = 'assigned'
            task.updatedAt = soon()
          } else {
            attempt.state = 'failed'
            attempt.endedAt = soon()
            attempt.report = {
              state: 'failed',
              summary: 'Recovered after the host stopped mid-attempt; assign this task again to continue.',
              at: soon(),
            }
            task.status = 'failed'
            task.updatedAt = soon()
          }
          changed = true
          recovered += 1
          event(row.id, stalePolicy === 'resume' ? 'attempt.recovered' : 'attempt.stale', { task: task.id, attempt: attempt.id })
        }
      }
      if (changed) saveTasks(row.id, doc)
    }
    return recovered
  }

  recoverStale()

  return {
    root,
    projectsDir,
    LIMITS,
    createProject,
    listProjects,
    project,
    slots,
    addMember,
    removeMember,
    archiveProject,
    bindRoom,
    createTask,
    assignTask,
    claimTask,
    reportTask,
    closeTask,
    listTasks,
    memberStatus,
    pendingDispatches,
    pendingRelays,
    markRelayed,
    recordDelivery,
    failAttempt,
    recoverStale,
  }
}
