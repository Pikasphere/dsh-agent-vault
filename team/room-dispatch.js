/**
 * Room mention dispatch: a person's message in a discussion room may @ members;
 * each mention creates (or reuses) the agent's bound conversation and delivers
 * the room message there, so the room doubles as the team's task surface.
 *
 * Mentions resolve against the room's members only, by agent id or by the
 * registered display name (the longest match wins), and only when the mention
 * stands on its own: `@alpha` must not match inside `foo@alpha`, `@AlphaBeta`,
 * an e-mail address or a word that merely contains the name. A message that
 * contains `@` but resolves to nobody is *not* handed to the lead — it is
 * annotated `unresolved` so the panel can say so, because "addressed to someone
 * we do not know" is not the same as "addressed to the whole team".
 *
 * Only a person's message dispatches: an agent speaking through `agent_room`
 * never wakes another agent, so two agents cannot ping-pong mentions.
 *
 * Delivery reuses the team dispatcher's session binding and inbox API with a
 * deterministic id (`vault-room:<room>:<message>:<agent>`), so a repeated say is
 * delivered once. Targets are delivered concurrently with a per-target timeout
 * and a total budget: a room with ten members must not hold the panel request
 * for ten timeouts, and a target that timed out is reported as `uncertain`
 * (the message may still land) instead of `failed`. The result is annotated on
 * the stored message as `dispatched`, `dispatchFailed` and `dispatchUncertain`.
 *
 * An archived session is not delivered to and is not replaced by a fresh one:
 * the mention is listed in `dispatchFailed` and `dispatchArchived` (with the
 * session id and the reason), the other targets are unaffected, and unarchiving
 * the session restores delivery for the next mention. The archive state comes
 * from the team dispatcher (`archivedSessionOf`) or from an injected
 * `isArchived(sessionId)` probe — both cover the plugin's own levels and the
 * host's native archive.
 *
 * @module team/room-dispatch
 */

import { withTimeout } from './dispatch.js'

const MAX_TRANSCRIPT = 10
const MAX_LINE = 400
/** A mention must not hold the panel request forever. */
const DELIVERY_TIMEOUT_MS = 30_000
/** All targets together share this budget, however many members the room has. */
const TOTAL_BUDGET_MS = 45_000
/** What may sit directly before/after a mention token and still be a mention. */
const WORD_CHAR = /[A-Za-z0-9_-]/

function collapse(text) {
  return String(text ?? '').replace(/\s+/g, ' ').trim()
}

/** `＠name` is the same mention as `@name`; normalise before scanning. */
function normalizeMentions(text) {
  return String(text ?? '').replace(/＠/g, '@')
}

export function createRoomDispatch(options = {}) {
  const { rooms, store, dispatch, team } = options
  const isArchived = typeof options.isArchived === 'function' ? options.isArchived : undefined
  const log = typeof options.log === 'function' ? options.log : () => {}

  /** The bound session of an agent, or '' when it has none yet. */
  function boundSessionOf(agentId) {
    let sessionId = ''
    try {
      for (const row of store.listBindings()) {
        if (row.agentId === agentId) sessionId = row.sessionId
      }
    } catch {
      return ''
    }
    return sessionId
  }

  /**
   * The session that would receive this agent's message when it is archived,
   * otherwise ''. The dispatcher knows the bindings and the archive state; the
   * injected probe covers tests and any caller that builds room dispatch alone.
   */
  function archivedSessionOf(agentId) {
    if (dispatch !== undefined && dispatch !== null && typeof dispatch.archivedSessionOf === 'function') {
      try {
        const sessionId = dispatch.archivedSessionOf(agentId)
        return typeof sessionId === 'string' ? sessionId : ''
      } catch (error) {
        log(`could not check the archive state of ${agentId}: ${String(error?.message ?? error)}`)
      }
    }
    if (isArchived === undefined) return ''
    const sessionId = boundSessionOf(agentId)
    if (sessionId === '') return ''
    try {
      return isArchived(sessionId) === true ? sessionId : ''
    } catch (error) {
      log(`could not read the archive state of ${sessionId}: ${String(error?.message ?? error)}`)
      return sessionId
    }
  }
  const deliveryTimeoutMs = Number.isFinite(options.deliveryTimeoutMs) && options.deliveryTimeoutMs > 0
    ? options.deliveryTimeoutMs
    : DELIVERY_TIMEOUT_MS
  const totalBudgetMs = Number.isFinite(options.totalBudgetMs) && options.totalBudgetMs > 0
    ? options.totalBudgetMs
    : TOTAL_BUDGET_MS

  function agentRows() {
    try {
      const vaults = store.state().vaults ?? []
      return vaults
        .map(item => ({ id: String(item.id ?? ''), name: String(item.name ?? '') }))
        .filter(item => item.id !== '')
    } catch {
      return []
    }
  }

  /** Whether a token starting at `at` ends on a word boundary. */
  function endsCleanly(source, at, token) {
    const end = at + 1 + token.length
    if (end < source.length && WORD_CHAR.test(source[end])) return false
    if (at > 0 && WORD_CHAR.test(source[at - 1])) return false
    return true
  }

  /** Members mentioned in `text`, in first-mention order, without duplicates. */
  function mentions(room, text) {
    const members = Array.isArray(room.members) ? room.members : []
    if (members.length === 0) return []
    const byId = new Map(agentRows().map(row => [row.id, row]))
    const candidates = []
    for (const memberId of members) {
      const row = byId.get(memberId) ?? { id: memberId, name: memberId }
      if (row.name !== '') candidates.push({ token: row.name, row })
      candidates.push({ token: row.id, row })
    }
    const found = []
    const seen = new Set()
    const source = normalizeMentions(text)
    let at = source.indexOf('@')
    while (at !== -1) {
      let best = null
      for (const candidate of candidates) {
        if (best !== null && candidate.token.length <= best.token.length) continue
        if (!source.startsWith(`@${candidate.token}`, at)) continue
        if (!endsCleanly(source, at, candidate.token)) continue
        best = candidate
      }
      if (best === null) {
        at = source.indexOf('@', at + 1)
        continue
      }
      if (!seen.has(best.row.id)) {
        seen.add(best.row.id)
        found.push(best.row)
      }
      at = source.indexOf('@', at + best.token.length)
    }
    return found
  }

  /** The active team whose room this is, for the no-mention lead handoff. */
  function projectOfRoom(room) {
    if (team === undefined || team === null || typeof team.listProjects !== 'function') return null
    try {
      return (
        team
          .listProjects()
          .find(item => item.roomId === room.id && item.status === 'active') ?? null
      )
    } catch {
      return null
    }
  }

  function leadText(room, transcript, project, text) {
    const lines = [`[Room "${room.name}" (${room.id})]`, `[You are the lead of team "${project.name}" (${project.id}).]`]
    if (transcript.length > 0) {
      lines.push('[Recent transcript]')
      for (const item of transcript) {
        const who = item.from?.name || item.from?.id || '?'
        lines.push(`${who}: ${collapse(item.text).slice(0, MAX_LINE)}`)
      }
    }
    const members = [project.lead, ...(project.members ?? [])].filter(id => id !== '')
    lines.push(
      '',
      '[Your turn as the lead]',
      'A person posted to the whole team without addressing anyone.',
      text,
      '',
      'Triage it:',
      `- If it is work, split it into one task per deliverable with team_task_create (project=${project.id}, assignee=<member>). ` +
        'Assigning wakes the member automatically, so do not ping them in the room. ' +
        `The members are: ${members.join(', ')}.`,
      `- If it needs no work, answer with agent_room say (room=${room.id}).`,
    )
    return lines.join('\n')
  }

  function messageText(room, transcript, row, text) {
    const lines = [`[Room "${room.name}" (${room.id})]`]
    if (transcript.length > 0) {
      lines.push('[Recent transcript]')
      for (const item of transcript) {
        const who = item.from?.name || item.from?.id || '?'
        lines.push(`${who}: ${collapse(item.text).slice(0, MAX_LINE)}`)
      }
    }
    lines.push(
      '',
      `[Your turn as ${row.name || row.id}]`,
      text,
      '',
      `Reply in the room with agent_room say (room=${room.id}). ` +
        'If this belongs to a team task, use team_task_report.',
    )
    return lines.join('\n')
  }

  function isTimeout(error) {
    return error?.name === 'TimeoutError' || /did not finish within/.test(String(error?.message ?? ''))
  }

  async function runOne(job, startedAt) {
    const remaining = totalBudgetMs - (Date.now() - startedAt)
    if (remaining <= 0) return { outcome: 'uncertain', reason: 'the room dispatch budget ran out before this target' }
    const timeout = Math.min(deliveryTimeoutMs, remaining)
    try {
      const result = await withTimeout(
        dispatch.deliver(job.row.id, { id: job.id, text: job.text }),
        timeout,
        'room dispatch',
      )
      if (result?.archived === true) {
        // The dispatcher refused because the session is archived; report the
        // archive rather than a generic failure.
        return { outcome: 'archived', sessionId: String(result.sessionId ?? ''), reason: 'session archived' }
      }
      return result?.delivered === true ? { outcome: 'delivered' } : { outcome: 'failed', reason: 'the host did not deliver it' }
    } catch (error) {
      // A timeout is *not* a failure: the delivery may still be in flight or
      // already accepted. Saying "failed" would invite the user to resend it.
      return {
        outcome: isTimeout(error) ? 'uncertain' : 'failed',
        reason: String(error?.message ?? error),
      }
    }
  }

  /**
   * Post a message and wake every mentioned room member. Returns the annotated
   * message plus which agents were woken, which refused, and which timed out.
   */
  async function say({ id, text, from }) {
    const room = rooms.requireRoom(id)
    const speaker = from !== null && typeof from === 'object' ? from : { kind: 'user', id: 'user', name: '我' }
    const source = String(text ?? '')
    const targets = speaker.kind === 'user' ? mentions(room, source) : []
    // "Contains an @ but resolved to nobody" is not the same as "addresses the
    // whole team": handing it to the lead would silently invent an audience.
    const addressed = speaker.kind === 'user' && targets.length === 0 && /[@＠]/.test(source)
    // A person addressing the room as a whole hands the message to the lead,
    // who decides whether it becomes tasks; mentioning someone keeps that
    // agent the only receiver.
    const project = targets.length === 0 && speaker.kind === 'user' && !addressed ? projectOfRoom(room) : null
    const message = rooms.say({ id: room.id, text, from: speaker })
    if (targets.length === 0 && project === null) {
      if (addressed) {
        const annotated = rooms.annotate({ id: room.id, message: message.id, patch: { unresolved: true } })
        return { message: annotated ?? message, dispatched: [], failed: [], uncertain: [], archived: [], unresolved: true }
      }
      return { message, dispatched: [], failed: [], uncertain: [], archived: [] }
    }
    if (dispatch === undefined || dispatch === null || typeof dispatch.deliver !== 'function') {
      return { message, dispatched: [], failed: targets.map(row => row.id), uncertain: [], archived: [], unsupported: true }
    }
    const transcript = rooms
      .read({ id: room.id, limit: MAX_TRANSCRIPT + 1 })
      .messages.filter(item => item.id !== message.id)
      .slice(-MAX_TRANSCRIPT)
    const jobFor = (row, text) => {
      const archivedIn = archivedSessionOf(row.id)
      return archivedIn === ''
        ? { row, id: `vault-room:${room.id}:${message.id}:${row.id}`, text }
        : {
            row,
            id: `vault-room:${room.id}:${message.id}:${row.id}`,
            archived: { member: row.id, sessionId: archivedIn, reason: 'session archived; not delivered' },
          }
    }
    const jobs = targets.map(row => jobFor(row, messageText(room, transcript, row, message.text)))
    if (project !== null) {
      const leadRow = agentRows().find(item => item.id === project.lead) ?? { id: project.lead, name: project.lead }
      jobs.push(jobFor(leadRow, leadText(room, transcript, project, message.text)))
    }

    // B-22: concurrent, bounded. `Promise.allSettled` keeps one refusal from
    // cancelling the rest, and the results are collected in job order so the
    // annotation stays deterministic. Archived targets are decided before any
    // delivery and never occupy the budget.
    const started = Date.now()
    const live = jobs.map((job, index) => ({ job, index })).filter(item => item.job.archived === undefined)
    const settled = await Promise.allSettled(live.map(item => runOne(item.job, started)))
    const dispatched = []
    const failed = []
    const uncertain = []
    const archived = []
    const outcomes = new Map(live.map((item, position) => [item.index, position]))
    const record = (row, outcome) => {
      if (outcome.outcome === 'delivered') {
        dispatched.push(row)
        return
      }
      if (outcome.outcome === 'archived') {
        // A refusal we can name: the target keeps its place in `failed` so an
        // existing reader still sees "not delivered", and `archived` carries the
        // session id and the reason for the panel and for tools.
        failed.push(row)
        archived.push({
          member: row,
          sessionId: String(outcome.sessionId ?? ''),
          reason: 'session archived; not delivered',
        })
        log(`room dispatch to ${row} skipped: session archived`)
        return
      }
      if (outcome.outcome === 'uncertain') {
        uncertain.push(row)
        log(`room dispatch to ${row} is uncertain: ${outcome.reason}`)
        return
      }
      failed.push(row)
      log(`room dispatch to ${row} failed: ${outcome.reason}`)
    }
    jobs.forEach((job, index) => {
      if (job.archived !== undefined) {
        record(job.row.id, { outcome: 'archived', sessionId: job.archived.sessionId })
        return
      }
      const position = outcomes.get(index)
      const entry = settled[position]
      record(job.row.id, entry.status === 'fulfilled'
        ? entry.value
        : { outcome: 'failed', reason: String(entry.reason ?? 'unknown') })
    })
    const patch = {
      ...(dispatched.length > 0 ? { dispatched } : {}),
      ...(failed.length > 0 ? { dispatchFailed: failed } : {}),
      ...(uncertain.length > 0 ? { dispatchUncertain: uncertain } : {}),
      ...(archived.length > 0 ? { dispatchArchived: archived } : {}),
      ...(addressed ? { unresolved: true } : {}),
    }
    const annotated = Object.keys(patch).length > 0
      ? rooms.annotate({ id: room.id, message: message.id, patch })
      : undefined
    return {
      message: annotated ?? message,
      dispatched,
      failed,
      uncertain,
      archived: archived.map(item => item.member),
      ...(addressed ? { unresolved: true } : {}),
    }
  }

  return { say, mentions }
}
