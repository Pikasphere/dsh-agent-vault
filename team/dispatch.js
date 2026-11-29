/**
 * Team dispatch: wake a member for a queued attempt, relay a member's report to
 * the lead.
 *
 * P1 of docs/agent-teams.md. The queue is derived from team state — a task that
 * is `assigned` with a queued attempt is a pending dispatch, a report without
 * `relayedAt` is a pending relay — so a restart re-runs whatever was not done.
 *
 * Delivery is at-least-once, and every step that could deliver twice is now
 * written down on the attempt before it happens (`attempt.delivery` /
 * `attempt.relayDelivery`, see `team/store.js#recordDelivery`):
 *
 * - `sending` is persisted before `agent.followup`, `sent` after it. A restart
 *   that finds `sending` marks it `uncertain` instead of sending again — the
 *   process died inside the one window where we cannot know whether the host
 *   accepted the message.
 * - A message the host still holds in the inbox, or one its session history
 *   already carries, is not sent a second time.
 * - `historyHolds` is three-valued: `false` means "read the log, it is not
 *   there"; `unknown` means "could not read it". `unknown` never re-sends a
 *   message that was already recorded as sent, and never blocks a first send
 *   (a host without `sessionPersistence` has no history to miss).
 * - Delivery and state advancement are separate: once the message is out, a
 *   failing `claimTask` is logged and the attempt is left for the next pass —
 *   it must not make the queue deliver the same message again.
 *
 * When the host has no usable inbox API, the attempt stays queued and the
 * member keeps the manual `team_task_claim` path.
 *
 * Archived sessions are never woken, and are never replaced by a fresh one:
 * `ensureSession` checks the bound session before resolving it (the host would
 * still resolve an archived conversation) and before the create branch (which
 * used to turn "the parked session cannot take the message" into "make another
 * session and deliver there" — that is how a dispatch ended up in an archived
 * conversation). The two archiving sources are both consulted: the plugin's own
 * levels (`archives.levelOf`) and the host's native archive (`isArchived`, built
 * from `workspaceRegistry.archivedSessionIds` in `index.js`). A queued attempt
 * whose member session is archived is failed once with the reason on the report,
 * so it neither redelivers nor sits in the queue; assigning the task again after
 * unarchiving is the documented recovery (bindings are never deleted).
 *
 * @module team/dispatch
 */

const SOURCE = { kind: 'dsh-agent-vault', form: 'relay' }
const RETRY_MS = 2000
const SKIP_MS = 60_000
const MAX_BACKOFF_MS = 60_000
/** B-15: after this many consecutive transport failures the attempt fails. */
const MAX_DELIVERY_FAILURES = 3
/** A single wake or relay must not hold the queue forever: a hanging host
 *  service keeps `running` set, and every later kick only flips `again`. */
const STEP_TIMEOUT_MS = 30_000

/** Reject `promise` after `ms`, so one stuck step cannot stall the drain loop. */
export function withTimeout(promise, ms, what) {
  let timer
  const guard = new Promise((_, reject) => {
    timer = setTimeout(() => {
      const error = new Error(`${what} did not finish within ${ms} ms`)
      // Callers tell a timeout apart from a refusal (a timeout may still have
      // delivered); the message stays the same for older readers.
      error.name = 'TimeoutError'
      reject(error)
    }, ms)
    if (typeof timer.unref === 'function') timer.unref()
  })
  return Promise.race([promise, guard]).finally(() => clearTimeout(timer))
}

function deepFreeze(value) {
  if (value !== null && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value)
    for (const item of Object.values(value)) deepFreeze(item)
  }
  return value
}

function message(id, text) {
  return deepFreeze(structuredClone({
    id,
    role: 'user',
    content: [{ type: 'text', text }],
    source: SOURCE,
  }))
}

function dispatchText(row) {
  return [
    `[Team task] ${row.title}`,
    `project: ${row.project}  task: ${row.task}  attempt: ${row.attempt}  lead: ${row.lead}`,
    '',
    row.brief,
    '',
    `Work on it, then report with team_task_report (project=${row.project}, task=${row.task}). ` +
    'Use state=ready when done, waiting when you need input, blocked/failed when you cannot finish, dropped when the task should not be done. ' +
    'Keep the summary short and name the files you produced.',
  ].join('\n')
}

/** Prefix for an attempt the host stopped in the middle of and requeued. */
const RECOVERY_NOTE = '[Recovery] The host stopped mid-attempt. Before you continue, inspect what you already did ' +
  '(files, git history, outside effects) and do not repeat it; then finish the task under the same mandate.'

/**
 * A-10: a waiting member resumes through a fresh attempt that carries the lead's
 * answer (`note`) and the question it answers. Both are prepended here, before
 * the ordinary task text, so the member reads the answer first.
 */
function wakeText(row) {
  const parts = []
  if (row.recovered === true) parts.push(RECOVERY_NOTE)
  if (typeof row.note === 'string' && row.note !== '') parts.push(`[Lead answer] ${row.note}`)
  if (typeof row.question === 'string' && row.question !== '') parts.push(`[Your earlier question] ${row.question}`)
  parts.push(dispatchText(row))
  return parts.join('\n\n')
}

function relayText(row) {
  const report = row.report
  const lines = [
    `[Team report] ${row.member} reported ${report.state} on "${row.title}" (${row.task}).`,
    report.summary,
  ]
  if (report.question !== undefined && report.question !== '') lines.push(`Question: ${report.question}`)
  if (Array.isArray(report.files) && report.files.length > 0) lines.push(`Files: ${report.files.join(', ')}`)
  if (Array.isArray(report.knowledge) && report.knowledge.length > 0) lines.push(`Knowledge: ${report.knowledge.join(', ')}`)
  // A-12: a closed or cancelled task is history; telling the lead to close or
  // reassign it again would be advice about work that no longer exists.
  if (row.status !== 'done' && row.status !== 'cancelled') {
    lines.push(`Close or reassign it with team_task_close / team_task_assign (project=${row.project}).`)
  }
  return lines.join('\n')
}

/**
 * @param {object} options
 * @param {object} options.ctx - Cordis context (sessions, agents, persistence).
 * @param {object} options.store - The vault store (session ↔ agent bindings).
 * @param {object} options.team - The team store.
 * @param {object} [options.archives] - The archive store; `levelOf(sessionId)`
 *   returns `'weak'`, `'strong'` or `''` for the plugin's own archive levels.
 * @param {function(string): boolean} [options.isArchived] - Extra probe for
 *   archive state the plugin does not own (the host's native archive).
 * @param {function(string): void} [options.log] - Diagnostic sink.
 */
export function createTeamDispatch(options = {}) {
  const { ctx, store, team } = options
  const archives = options.archives
  const hostArchived = typeof options.isArchived === 'function' ? options.isArchived : undefined
  const log = typeof options.log === 'function' ? options.log : () => {}
  const retryAt = new Map()
  const failures = new Map()
  // Tests drive several retries in a row; the default keeps a bad host off the
  // hot path for a full minute.
  const retryBaseMs = Number.isFinite(options.retryMs) && options.retryMs > 0 ? options.retryMs : RETRY_MS

  let timer
  let running
  let again = false
  let started = false
  let stopped = false

  function service(name) {
    try {
      return ctx.get(name)
    } catch {
      return undefined
    }
  }

  function retryDelay(count) {
    return Math.min(retryBaseMs * 2 ** (count - 1), MAX_BACKOFF_MS)
  }

  /** Count one consecutive failure of `key` and return the new count. */
  function bump(key) {
    const count = (failures.get(key) ?? 0) + 1
    failures.set(key, count)
    return count
  }

  function later(key, count) {
    retryAt.set(key, Date.now() + retryDelay(count))
  }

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
   * Whether the session is archived, by either source. A read failure counts as
   * archived: waking a parked conversation is exactly what this check exists to
   * prevent, and the member path recovers by assigning the task again.
   */
  function archivedOf(sessionId) {
    const id = String(sessionId ?? '')
    if (id === '') return false
    try {
      if (archives !== undefined && archives !== null && typeof archives.levelOf === 'function') {
        if (String(archives.levelOf(id) ?? '') !== '') return true
      }
    } catch (error) {
      log(`could not read the archive level of ${id}: ${String(error?.message ?? error)}`)
      return true
    }
    if (hostArchived !== undefined) {
      try {
        if (hostArchived(id) === true) return true
      } catch (error) {
        log(`could not read the host archive state of ${id}: ${String(error?.message ?? error)}`)
        return true
      }
    }
    return false
  }

  /** The bound session of `agentId` when it is archived, otherwise ''. */
  function archivedSessionOf(agentId) {
    const sessionId = boundSessionOf(agentId)
    return sessionId !== '' && archivedOf(sessionId) ? sessionId : ''
  }

  async function resolveAgent(sessionId) {
    const controller = service('sessionController')
    if (!controller || typeof controller.resolveAgent !== 'function') return undefined
    try {
      const result = await controller.resolveAgent(sessionId)
      return result && typeof result === 'object' && !('error' in result) ? result.agent : undefined
    } catch {
      return undefined
    }
  }

  /**
   * The member's bound session, or (when `create` is not false) a fresh session
   * bound to it.
   *
   * B-18: the Agent we resolve has to be the one that belongs to the Session we
   * bound, because waking the wrong conversation delivers one member's brief to
   * another one. The host identifies an Agent by the Session that owns it — an
   * ordinary conversation resolves to `id === session-<uuid>`, never to the
   * vault's agent id — so the check compares against `existing` and not against
   * `agentId`. Ownership by a vault agent lives only in bindings.json, and
   * bindings.json holds one row per Session, so the host cannot be asked to
   * confirm it. A host that answers with a different Session's Agent is refused.
   *
   * The relay path passes `create: false`: a lead without a bound session stays
   * queued (docs/agent-teams.md 6.3) instead of being handed a brand-new
   * conversation that knows nothing about the project.
   */
  async function ensureSession(agentId, sessionOptions = {}) {
    const create = sessionOptions.create !== false
    const existing = boundSessionOf(agentId)
    if (existing !== '') {
      // The host still resolves an archived conversation, so this check has to
      // come first: resolving it and delivering would wake a parked session,
      // and falling through to `create` would quietly replace it with a new one.
      if (archivedOf(existing)) return { archived: true, sessionId: existing }
      const agent = await resolveAgent(existing)
      if (agent) {
        const resolved = String(agent.id ?? '')
        if (resolved === '' || resolved === existing) return { agent, sessionId: existing }
        log(`session ${existing} is bound to ${agentId} but resolves to agent "${resolved}"; keeping the task queued`)
        return undefined
      }
      // The bound session could not be resolved (archived, deleted, or the host
      // lost it). Creating a replacement is the documented member path; for the
      // lead we leave the binding alone and keep the report pending.
      if (!create) {
        log(`no usable session for ${agentId} (${existing}); staying queued`)
        return undefined
      }
      log(`session ${existing} bound to ${agentId} no longer resolves; creating a replacement`)
    } else if (!create) {
      log(`no bound session for ${agentId}; staying queued`)
      return undefined
    }
    const controller = service('sessionController')
    if (!controller || typeof controller.create !== 'function') return undefined
    try {
      const created = await controller.create({})
      const sessionId = String(created?.sessionId ?? '')
      if (sessionId === '') return undefined
      const agent = await resolveAgent(sessionId)
      const resolved = String(agent?.id ?? '')
      if (agent && resolved !== '' && resolved !== sessionId) {
        log(`new session ${sessionId} resolves to "${resolved}", not to its own agent; leaving it unbound for the task`)
        return undefined
      }
      if (!agent) return undefined
      store.setBinding({ sessionId, agentId })
      return { agent, sessionId }
    } catch (error) {
      log(`could not create a session for ${agentId}: ${String(error?.message ?? error)}`)
      return undefined
    }
  }

  function inboxHolds(agent, id) {
    const inbox = agent?.inbox
    if (inbox === undefined || inbox === null) return false
    for (const list of [inbox.nextTurn, inbox.nextStep]) {
      if (Array.isArray(list) && list.some(item => item?.id === id)) return true
    }
    return false
  }

  /**
   * Whether the session history already carries the message.
   *
   * Three-valued on purpose: `true` found it, `false` read the log and it is not
   * there, `unknown` could not read the log at all. Collapsing `unknown` into
   * `false` (the old behaviour) turns a transient persistence failure into a
   * second delivery.
   */
  async function historyHolds(sessionId, id) {
    const persistence = service('sessionPersistence')
    if (!persistence || typeof persistence.open !== 'function') return 'unknown'
    try {
      if (typeof persistence.flush === 'function') await persistence.flush()
      const handle = await persistence.open(sessionId, 'read')
      try {
        for (let offset = 0; ;) {
          const read = await handle.read(offset, 256)
          const events = Array.isArray(read?.events) ? read.events : []
          if (events.length === 0) break
          for (const event of events) {
            if (event?.type === 'user/message' && event.data?.id === id) return true
          }
          offset += events.length
        }
      } finally {
        if (typeof handle?.close === 'function') await handle.close()
      }
    } catch (error) {
      log(`could not read the history of ${sessionId}: ${String(error?.message ?? error)}`)
      return 'unknown'
    }
    return false
  }

  /** `true` (held), `false` (definitely not sent) or `'unknown'` (cannot tell). */
  async function deliveryHolds(target, id) {
    if (inboxHolds(target.agent, id)) return true
    return historyHolds(target.sessionId, id)
  }

  async function flush() {
    const persistence = service('sessionPersistence')
    if (persistence && typeof persistence.flush === 'function') await persistence.flush()
  }

  function record(row, state, extra = {}) {
    return team.recordDelivery({
      project: row.project,
      task: row.task,
      attempt: row.attempt,
      kind: 'dispatch',
      state,
      ...extra,
    })
  }

  function deliveryStateOf(row) {
    return typeof row.delivery?.state === 'string' ? row.delivery.state : ''
  }

  /**
   * The member's session is archived: fail the queued attempt once with the
   * reason on its report, so the lead sees why nothing ran and the row leaves
   * the queue (no redelivery, no retry loop). Assigning the task again after
   * unarchiving creates a fresh attempt; bindings are never deleted, so the
   * archive state is the only switch.
   */
  async function archiveBlock(row, sessionId) {
    const reason = `member session ${sessionId} is archived; unarchive it, then assign the task again ` +
      '(the attempt was not woken)'
    try {
      if (typeof team.failAttempt === 'function') {
        await team.failAttempt({ project: row.project, task: row.task, attempt: row.attempt, reason })
      }
    } catch (error) {
      log(`could not fail ${row.attempt} after its archived session: ${String(error?.message ?? error)}`)
    }
    return reason
  }

  async function wake(row) {
    const id = `vault-team:dispatch:${row.attempt}`
    // Check the archive before any delivery bookkeeping: an archived member must
    // not be woken, replaced, or left "uncertain" by an earlier send.
    const archivedIn = archivedSessionOf(row.member)
    if (archivedIn !== '') {
      const reason = await archiveBlock(row, archivedIn)
      return { skipped: reason, archived: true }
    }
    const previous = deliveryStateOf(row)
    if (previous === 'sending') {
      // The previous run died between "about to send" and "sent". We cannot
      // know whether the host took the message; do not send it twice. Park it
      // as uncertain so the panel (and the lead) can see the one attempt that
      // needs a human decision.
      await record(row, 'uncertain', { reason: 'an earlier run was still sending when it stopped' })
      return { skipped: 'delivery was unconfirmed; marked uncertain instead of resending' }
    }
    if (previous === 'uncertain') {
      return { skipped: 'delivery is uncertain; not resending until a person reassigns the task' }
    }

    // When the message is already out, do not create a session just to advance
    // the attempt: a fresh session would never carry the brief, and the task
    // would look running with nobody working on it.
    const target = await ensureSession(row.member, { create: previous !== 'sent' })
    if (target?.archived === true) {
      // Archived: do not wake it, do not create a stand-in. Park the attempt in a
      // non-retry state with the reason instead of leaving it queued forever.
      const reason = await archiveBlock(row, target.sessionId)
      return { skipped: reason, archived: true }
    }
    if (!target) {
      return previous === 'sent'
        ? { skipped: `delivered earlier, but the session of ${row.member} is gone; not creating a new one` }
        : { skipped: `no session for ${row.member}` }
    }
    if (typeof target.agent.followup !== 'function') return { skipped: 'the host has no agent inbox API' }

    let send = previous !== 'sent'
    if (send) {
      const holds = await deliveryHolds(target, id)
      if (holds === true) {
        await record(row, 'sent', { reason: 'already in the inbox or session history' })
        send = false
      } else if (holds === 'unknown') {
        // No delivery record exists yet, so this is a first send on a host whose
        // history we cannot read: without it the queue would never deliver.
        log(`history for ${target.sessionId} is unreadable; sending ${row.attempt} once (no earlier delivery recorded)`)
      }
    }

    if (send) {
      await record(row, 'sending')
      try {
        target.agent.followup(message(id, wakeText(row)))
        await flush()
      } catch (error) {
        // The transport refused: this one certainly did not land, so clear the
        // marker and let the queue retry it.
        await record(row, 'none')
        throw error
      }
      await record(row, 'sent')
    }

    // A-09: the message is out. Advancing the attempt is a separate concern — if
    // the task was claimed by a person or closed in the meantime, claimTask
    // throws, and retrying the *delivery* because of it would duplicate the
    // message. Log it and leave the row for the next pass.
    try {
      await team.claimTask({
        project: row.project,
        task: row.task,
        agent: row.member,
        sessionId: target.sessionId,
        fromDispatch: true,
      })
    } catch (error) {
      log(`delivered ${row.attempt} but could not claim it: ${String(error?.message ?? error)}`)
      return { delivered: true, claimed: false }
    }
    return { delivered: true, claimed: true }
  }

  /**
   * Deliver one message to an agent's bound session, creating and binding a
   * session when the agent has none. The deterministic id makes a repeated
   * delivery a no-op. Used by the discussion-room mention dispatch.
   */
  async function deliver(agentId, delivery) {
    const target = await ensureSession(agentId, { create: true })
    if (target?.archived === true) {
      // A room mention must not reach a parked conversation either, and must not
      // create a replacement for it.
      return {
        skipped: `session ${target.sessionId} of ${agentId} is archived`,
        archived: true,
        sessionId: target.sessionId,
      }
    }
    if (!target) return { skipped: `no session for ${agentId}` }
    if (typeof target.agent.followup !== 'function') return { skipped: 'the host has no agent inbox API' }
    const id = String(delivery?.id ?? '')
    const text = String(delivery?.text ?? '')
    if (id === '' || text === '') return { skipped: 'delivery needs an id and text' }
    // A room message has no attempt to record `sending` on; the inbox/history
    // check is all there is, and a first send must proceed when they cannot tell.
    const holds = await deliveryHolds(target, id)
    if (holds === true) return { delivered: true, sessionId: target.sessionId, deduped: true }
    target.agent.followup(message(id, text))
    await flush()
    return { delivered: true, sessionId: target.sessionId }
  }

  async function relay(row) {
    // B-18: never invent a lead conversation. An unbound lead keeps the report
    // queued, which is what docs/agent-teams.md promises.
    const target = await ensureSession(row.lead, { create: false })
    if (target?.archived === true) {
      // Keep the report queued: an archived lead session is deliberately not
      // written to, and the queued row is what lets it arrive after unarchiving.
      return { skipped: `lead session ${target.sessionId} is archived; staying queued`, archived: true }
    }
    if (!target) return { skipped: `no bound session for lead ${row.lead}` }
    if (typeof target.agent.followup !== 'function') return { skipped: 'the host has no agent inbox API' }
    const id = `vault-team:relay:${row.attempt}:${row.report?.at ?? ''}`
    // Same window as a wake: a relay recorded as `sending` may or may not have
    // reached the lead, so park it instead of reporting the same thing twice.
    if (row.relayDelivery?.state === 'sending') {
      await team.recordDelivery({ project: row.project, task: row.task, attempt: row.attempt, kind: 'relay', state: 'uncertain', key: id, reason: 'an earlier run was still sending when it stopped' })
      return { skipped: 'relay was unconfirmed; parked as uncertain' }
    }
    const sent = row.relayDelivery?.state === 'sent' && row.relayDelivery?.key === id
    if (!sent) {
      const holds = await deliveryHolds(target, id)
      if (holds !== true) {
        if (holds === 'unknown') log(`history for lead session ${target.sessionId} is unreadable; relaying ${row.attempt} once`)
        await team.recordDelivery({ project: row.project, task: row.task, attempt: row.attempt, kind: 'relay', state: 'sending', key: id })
        try {
          target.agent.followup(message(id, relayText(row)))
          await flush()
        } catch (error) {
          await team.recordDelivery({ project: row.project, task: row.task, attempt: row.attempt, kind: 'relay', state: 'none' })
          throw error
        }
        await team.recordDelivery({ project: row.project, task: row.task, attempt: row.attempt, kind: 'relay', state: 'sent', key: id })
      }
    }
    try {
      await team.markRelayed({ project: row.project, task: row.task, attempt: row.attempt, target: row.lead })
    } catch (error) {
      log(`relayed ${row.attempt} but could not mark it: ${String(error?.message ?? error)}`)
      return { delivered: true, relayed: false }
    }
    return { delivered: true, relayed: true }
  }

  /** Pending work, or `null` when the queue itself cannot be read (B-21). */
  function pending() {
    try {
      return team.pendingDispatches().length + team.pendingRelays().length
    } catch (error) {
      log(`could not read the team queue: ${String(error?.message ?? error)}`)
      return null
    }
  }

  function schedule(delay) {
    if (stopped) return
    if (timer !== undefined) clearTimeout(timer)
    timer = setTimeout(() => {
      timer = undefined
      drain().catch(error => {
        log(`team dispatch failed: ${String(error?.message ?? error)}`)
        // Never leave the queue waiting for a kick that may never come: a drain
        // that rejected must still arm the next pass.
        schedule(retryBaseMs)
      })
    }, delay)
    if (typeof timer.unref === 'function') timer.unref()
  }

  /** B-15: a delivery that keeps failing becomes a failed attempt with a report. */
  async function giveUp(row, kind, count, error) {
    const reason = `${kind} failed ${count} times: ${String(error?.message ?? error)}`
    log(reason)
    try {
      // The relay has no attempt to fail (the member already reported); park it
      // as uncertain so it stops being retried and the panel can show it.
      if (kind === 'relay') {
        await team.recordDelivery({
          project: row.project, task: row.task, attempt: row.attempt,
          kind: 'relay', state: 'uncertain', reason,
        })
      } else if (typeof team.failAttempt === 'function') {
        await team.failAttempt({ project: row.project, task: row.task, attempt: row.attempt, reason })
      }
    } catch (inner) {
      log(`could not record the failure of ${row.attempt}: ${String(inner?.message ?? inner)}`)
    }
  }

  async function drain() {
    if (stopped) return
    if (running !== undefined) {
      again = true
      return running
    }
    running = (async () => {
      // Yield once before doing any work: a drain with nothing pending would
      // otherwise run to completion synchronously, its `finally` would clear
      // `running`, and the assignment below would then publish an already
      // resolved promise — every later kick would see "already running" and
      // silently drop the queue.
      await Promise.resolve()
      try {
        for (let round = 0; round < 100; round += 1) {
          let dispatches
          let relays
          try {
            dispatches = team.pendingDispatches()
            relays = team.pendingRelays()
          } catch (error) {
            // The queue itself is unreadable. Stop this pass but keep the timer
            // armed (below) instead of going quiet until somebody kicks again.
            log(`could not read the team queue: ${String(error?.message ?? error)}`)
            break
          }
          if (dispatches.length === 0 && relays.length === 0) break
          let progressed = false
          const now = Date.now()
          for (const [index, row] of dispatches.entries()) {
            const key = `d:${row.attempt}`
            if ((retryAt.get(key) ?? 0) > now) continue
            try {
              // Capacity is a concurrency limit, not a rejection: a task over the
              // limit stays assigned with a queued attempt until a slot frees.
              // No retryAt here — the row is simply not ready in this round, and
              // the queue schedules another pass when nothing progressed.
              if (typeof team.slots === 'function') {
                const slots = team.slots(row.project)
                if (slots.running >= slots.capacity) continue
              }
              const result = await withTimeout(wake(row), STEP_TIMEOUT_MS, 'dispatch wake')
              if (result?.delivered === true && result?.claimed !== false) {
                retryAt.delete(key)
                failures.delete(key)
                progressed = true
              } else if (result?.delivered === true) {
                // Delivered, but the attempt could not be advanced (claimed by a
                // person, closed, reassigned). Do not deliver again; retry the
                // claim after the skip window.
                retryAt.set(key, now + SKIP_MS)
                progressed = true
              } else {
                retryAt.set(key, now + SKIP_MS)
                log(`team dispatch skipped ${row.attempt}: ${result?.skipped ?? 'unknown'}`)
              }
            } catch (error) {
              const count = bump(key)
              if (count >= MAX_DELIVERY_FAILURES) {
                failures.delete(key)
                retryAt.delete(key)
                await giveUp(row, 'dispatch', count, error)
              } else {
                later(key, count)
                log(`team dispatch failed row ${index + 1}/${dispatches.length} (${row.attempt}, ${count}/${MAX_DELIVERY_FAILURES}): ${String(error?.message ?? error)}`)
              }
            }
          }
          for (const [index, row] of relays.entries()) {
            const key = `r:${row.attempt}:${row.report?.at ?? ''}`
            if ((retryAt.get(key) ?? 0) > now) continue
            try {
              const result = await withTimeout(relay(row), STEP_TIMEOUT_MS, 'report relay')
              if (result?.delivered === true) {
                retryAt.delete(key)
                failures.delete(key)
                progressed = true
              } else {
                retryAt.set(key, now + SKIP_MS)
                log(`team relay skipped ${row.attempt}: ${result?.skipped ?? 'unknown'}`)
              }
            } catch (error) {
              const count = bump(key)
              if (count >= MAX_DELIVERY_FAILURES) {
                failures.delete(key)
                retryAt.delete(key)
                await giveUp(row, 'relay', count, error)
              } else {
                later(key, count)
                log(`team relay failed row ${index + 1}/${relays.length} (${row.attempt}, ${count}/${MAX_DELIVERY_FAILURES}): ${String(error?.message ?? error)}`)
              }
            }
          }
          if (!progressed) break
        }
      } catch (error) {
        // B-21: one bad row must not kill the pass silently.
        log(`team dispatch pass aborted: ${String(error?.message ?? error)}`)
      } finally {
        running = undefined
      }
      if (stopped) return
      if (again) {
        again = false
        schedule(0)
      } else if (pending() !== 0) {
        // `null` (unreadable queue) also schedules: the next pass retries, which
        // is better than going quiet with work possibly waiting.
        schedule(retryBaseMs)
      }
    })()
    return running
  }

  /** Run the queue soon; safe to call after any mutation that creates work. */
  function kick() {
    if (stopped) return
    if (running !== undefined) {
      again = true
      return
    }
    schedule(0)
  }

  function start() {
    if (started || stopped) return
    started = true
    // One catch-up pass after the host settles; it found the pending work if the
    // plugin stopped between a save and its delivery.
    schedule(1000)
  }

  /**
   * B-06: stop scheduling work. The plugin calls this from `dispose`, so an
   * unloaded instance does not keep a timer or deliver into a half-torn-down
   * host. A pass already running finishes; nothing new is armed.
   */
  function stop() {
    stopped = true
    if (timer !== undefined) {
      clearTimeout(timer)
      timer = undefined
    }
  }

  return { start, kick, drain, pending, deliver, stop, archivedSessionOf, isArchived: archivedOf }
}
