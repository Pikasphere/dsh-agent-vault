/**
 * Client-side guard.
 *
 * 1. `window.confirm()` is silently dropped inside some mobile webviews and
 *    embedded frames: the call returns false without showing anything, so a
 *    destructive button just looks dead (that is exactly how "删除智能体" broke
 *    on phones). The panel must ask with its own dialog instead.
 * 2. Every `t('key')` lookup must exist in both locale dictionaries; a missing
 *    key renders as `undefined` in the UI and is easy to ship unnoticed.
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const raw = fs.readFileSync(path.join(here, 'client.js'), 'utf8')

// strip comments so the explanatory notes about window.confirm() do not count
const source = raw.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`])\/\/[^\n]*/g, '$1')

const confirmCalls = source.match(/window\.confirm\s*\(/g) ?? []
assert.equal(confirmCalls.length, 0, 'client.js must not call window.confirm(); use askConfirm() so phones see the dialog')

assert.match(raw, /am-modal-mask/, 'the in-panel confirmation dialog markup is missing')

const keys = new Set()
for (const match of source.matchAll(/\bt\('([A-Za-z0-9_]+)'\)/g)) keys.add(match[1])
assert.ok(keys.size > 100, `expected many locale lookups, found ${keys.size}`)

const missing = []
for (const key of keys) {
  // multi-line values put the string on the next line, so only match "key:"
  const hits = source.match(new RegExp(`^\\s{8}${key}:`, 'gm')) ?? []
  if (hits.length < 2) missing.push(`${key} (${hits.length} definition${hits.length === 1 ? '' : 's'})`)
}
assert.deepEqual(missing, [], `locale keys used by t() but missing in zh/en: ${missing.join(', ')}`)

// 3. The room transcript must land on the newest message when it is opened or
//    switched, and an appended message must only follow while the reader is
//    near the bottom. The follow decision is a pure function, so it can be
//    exercised here without a DOM or React: extracting it also keeps a refactor
//    from silently dropping the "reading history is never yanked back" rule.
const nearBottomSource = raw.match(/function roomNearBottom\(el[^)]*\) \{[\s\S]*?\n    \}/)
assert.ok(nearBottomSource, 'client.js must define roomNearBottom() for the scroll-follow decision')
const roomNearBottom = new Function(`${nearBottomSource[0]}; return roomNearBottom`)()
assert.equal(roomNearBottom({ scrollHeight: 1200, scrollTop: 1030, clientHeight: 100 }), true, 'within 96px of the bottom must keep following')
assert.equal(roomNearBottom({ scrollHeight: 1200, scrollTop: 900, clientHeight: 100 }), false, 'reading history must not be pulled back')
assert.equal(roomNearBottom(null), true, 'without a mounted container there is nothing to preserve')

// 4. The open/switch/append decision itself: opening or switching a room always
//    pins to the bottom, an append follows only when the reader was at the
//    bottom, and re-reading unchanged data never moves the scroll position.
const planSource = raw.match(/function roomScrollPlan\([^)]*\) \{[\s\S]*?\n    \}/)
assert.ok(planSource, 'client.js must define roomScrollPlan() for the open/append decision')
const roomScrollPlan = new Function(`${planSource[0]}; return roomScrollPlan`)()
const seen = (roomId, count, tail) => ({ roomId, count, tail })
assert.equal(roomScrollPlan(seen('', -1, ''), 'r-a', 0, '', false), 'pin', 'first load must pin to the newest message')
assert.equal(roomScrollPlan(seen('r-a', 3, 'm3'), 'r-b', 1, 'm1', false), 'pin', 'switching rooms must pin even when the reader had scrolled up')
assert.equal(roomScrollPlan(seen('r-a', 3, 'm3'), 'r-a', 4, 'm4', true), 'follow', 'an append at the bottom must follow')
assert.equal(roomScrollPlan(seen('r-a', 3, 'm3'), 'r-a', 4, 'm4', false), '', 'an append while reading history must not move')
assert.equal(roomScrollPlan(seen('r-a', 3, 'm3'), 'r-a', 3, 'm3', true), '', 'unchanged data must not move')
assert.equal(roomScrollPlan(seen('r-a', 3, 'm3'), 'r-a', 0, '', true), 'pin', 'a cleared room jumps back to the empty state')

// 5. The room poll must notice new content, but keep the previous object when
//    nothing changed so it does not re-render the panel (and recheck scrolling)
//    every few seconds.
const sameSource = raw.match(/function roomDataSame\([^)]*\) \{[\s\S]*?\n    \}/)
assert.ok(sameSource, 'client.js must define roomDataSame() for the room poll')
const roomDataSame = new Function(`${sameSource[0]}; return roomDataSame`)()
const payload = (tailId, members = ['a']) => ({
  room: { id: 'r-a', name: 'Room', members },
  total: 1,
  messages: [{ id: tailId, text: 'hello' }],
})
assert.equal(roomDataSame(payload('m1'), payload('m1')), true, 'an unchanged poll result must not replace the object')
assert.equal(roomDataSame(payload('m1'), payload('m2')), false, 'a new tail message must update the room')
assert.equal(roomDataSame(payload('m1'), payload('m1', ['a', 'b'])), false, 'a member change must update the room')
const annotated = payload('m1')
annotated.messages[0].dispatched = ['a']
assert.equal(roomDataSame(payload('m1'), annotated), false, 'a dispatch badge patched onto an old message must update the room')
assert.equal(roomDataSame(null, payload('m1')), false, 'first load must install the room data')

// 6. The team lead badge is derived from the active project bound to the room,
//    not stored on the room. The pure function keeps "unbound rooms have no
//    lead" and "paused projects stop granting it" testable without a DOM.
const leadSource = raw.match(/function roomLeadOf\([^)]*\) \{[\s\S]*?\n    \}/)
assert.ok(leadSource, 'client.js must define roomLeadOf() for the automatic lead badge')
const roomLeadOf = new Function(`${leadSource[0]}; return roomLeadOf`)()
assert.equal(
  roomLeadOf([{ status: 'active', roomId: 'r-a', lead: 'a-lead' }], 'r-a'),
  'a-lead',
  'an active project bound to the room must return its lead',
)
assert.equal(
  roomLeadOf([
    { status: 'paused', roomId: 'r-a', lead: 'a-old' },
    { status: 'active', roomId: 'r-a', lead: 'a-live' },
  ], 'r-a'),
  'a-live',
  'only active projects grant the badge',
)
assert.equal(roomLeadOf([{ status: 'active', roomId: 'r-b', lead: 'a-lead' }], 'r-a'), '', 'a project bound to another room must not leak the badge')
assert.equal(roomLeadOf([], 'r-a'), '', 'a room without a team project has no lead')
assert.equal(roomLeadOf([{ status: 'active', roomId: 'r-a', lead: 'a-lead' }], ''), '', 'no room means no lead')

// 7. Both sidebar entries and the lead badge need their own locale keys: the
//    generic scan above catches a missing definition, but an explicit guard
//    names the two new user-visible strings when they disappear.
for (const key of ['navRooms', 'roomLead']) {
  const definitions = source.match(new RegExp(`^\\s{8}${key}:`, 'gm')) ?? []
  assert.equal(definitions.length, 2, `${key} must exist in both zh and en dictionaries`)
}
assert.match(raw, /id: 'agent-rooms'/, 'the rooms sidebar entry must register as agent-rooms')
assert.match(raw, /key: 'agent-rooms'/, 'the main slot must render a panel for agent-rooms')
assert.match(raw, /mode: 'rooms'/, 'the rooms panel must be mounted in rooms-only mode')
assert.match(raw, /className: 'am-room-lead'/, 'the lead badge markup is missing')
assert.match(raw, /roomLeadOf\(teamProjects, roomData\.room\.id\)/, 'the room must derive its lead from the active team project')

// 8. Membership changes are a draft: the member strip only opens a dialog, the
//    dialog computes a diff, and nothing is written until Confirm. The diff is
//    pure, so all three shapes (add / remove / unchanged) stay testable.
const memberDiffSource = raw.match(/function roomMemberDiff\([^)]*\) \{[\s\S]*?\n    \}/)
assert.ok(memberDiffSource, 'client.js must define roomMemberDiff() for the member dialog')
const roomMemberDiff = new Function(`${memberDiffSource[0]}; return roomMemberDiff`)()
assert.deepEqual(roomMemberDiff(['a'], ['a', 'b']), { join: ['b'], leave: [] }, 'a newly ticked agent is a join')
assert.deepEqual(roomMemberDiff(['a', 'b'], ['a']), { join: [], leave: ['b'] }, 'an unticked agent is a leave')
assert.deepEqual(roomMemberDiff(['a', 'b'], ['b', 'a']), { join: [], leave: [] }, 'reordering the draft is not a membership change')
assert.deepEqual(roomMemberDiff(undefined, ['a']), { join: ['a'], leave: [] }, 'a missing member list means nobody is in the room')
assert.deepEqual(roomMemberDiff(['a'], ['a']), { join: [], leave: [] }, 'a member who joined after the opening snapshot must not be removed')

for (const key of ['manageMembers', 'manageMembersHint', 'manageConfirm', 'manageCancel', 'manageFailed']) {
  const definitions = source.match(new RegExp(`^\\s{8}${key}:`, 'gm')) ?? []
  assert.equal(definitions.length, 2, `${key} must exist in both zh and en dictionaries`)
}
assert.match(raw, /confirmMemberDraft/, 'member changes must go through confirmMemberDraft()')
assert.match(raw, /className: 'am-modal am-member-modal'/, 'the member management dialog markup is missing')
assert.match(raw, /onClick: openMemberManager/, 'the member strip must open the management dialog')
assert.match(raw, /applyMemberOp\('room\.join'/, 'confirmed joins must call room.join')
assert.match(raw, /applyMemberOp\('room\.leave'/, 'confirmed leaves must call room.leave')
assert.doesNotMatch(raw, /onClick: \(\) => void toggleMember\(/, 'the old one-click membership toggle must be gone')

assert.match(raw, /useLayoutEffect\(/, 'the initial jump must be a layout effect, not a guessed timeout')
assert.match(raw, /ref: roomFlowRef/, 'the transcript container needs a ref so opening a room can scroll it')
assert.match(raw, /onScroll: trackRoomScroll/, 'the transcript must track whether the reader is near the bottom')
assert.match(raw, /className: `am-msg is-\$\{kind\}`/, 'message bubbles must be classified as self / agent / other')

// 9. The member strip is read-only: only agents already in the room are listed,
//    and an empty room still keeps the "Choose agents" entry point above the
//    list. The old +/✓ chip for non-members must not come back.
const joinedSource = raw.match(/const joinedMemberVaults =\s*roomData === null[\s\S]*?\.includes\(item\.id\)\)/)
assert.ok(joinedSource, 'client.js must filter roomMemberVaults down to joinedMemberVaults')
assert.match(raw, /joinedMemberVaults\.map\(item =>/, 'the member strip must render joinedMemberVaults, not every vault')
assert.doesNotMatch(raw, /joined \? '✓' : '\+'/, 'the old "non-member shows +" chip logic must be gone')
assert.match(raw, /className: 'am-room-members-head'/, 'the member label row needs a head wrapper for the right-aligned entry')
assert.match(raw, /className: 'am-btn am-btn-sm am-btn-ghost am-choose-agents'[\s\S]{0,160}t\('chooseAgents'\)/, 'the Choose agents button must stay outside the member list condition')
assert.match(raw, /className: 'am-members-empty'[\s\S]{0,80}t\('noRoomMembers'\)/, 'an empty room must show the no-members hint')

for (const key of ['chooseAgents', 'noRoomMembers']) {
  const definitions = source.match(new RegExp(`^\\s{8}${key}:`, 'gm')) ?? []
  assert.equal(definitions.length, 2, `${key} must exist in both zh and en dictionaries`)
}
assert.ok(keys.size >= 282, `expected at least 282 locale keys after removing the sleep card, found ${keys.size}`)

// 10. The member dialog must diff against the snapshot taken when it opened,
// not the live room.members: a member who joins elsewhere while the dialog is
// open is absent from both snapshot and draft, so Confirm must not remove them.
assert.match(raw, /const \[memberBase, setMemberBase\] = useState\(\[\]\)/, 'the member dialog needs a base snapshot state')
assert.match(raw, /setMemberBase\(members\)/, 'opening the member dialog must snapshot the current members')
assert.match(raw, /roomMemberDiff\(memberBase, memberDraft\)/, 'Confirm must diff against the opening snapshot, not live room.members')
assert.doesNotMatch(raw, /roomMemberDiff\(room\.members, memberDraft\)/, 'Confirm must not use live room.members as the diff base')

// 11. B-36: label punctuation belongs to the locale dictionary. The seven
// `${t('label')}：` sites made English render "Teams：…"; `labelSep` fixes it.
const labelSepUses = raw.match(/t\('labelSep'\)/g) ?? []
assert.equal(labelSepUses.length, 9, `expected 9 labelSep interpolations across the 8 punctuation sites, found ${labelSepUses.length}`)
for (const key of ['labelSep']) {
  const definitions = source.match(new RegExp(`^\\s{8}${key}:`, 'gm')) ?? []
  assert.equal(definitions.length, 2, `${key} must exist in both zh and en dictionaries`)
}
assert.match(raw, /labelSep: '：'/, 'the Chinese separator must be a full-width colon')
assert.match(raw, /labelSep: ': '/, 'the English separator must be a colon followed by a space')
const hardcodedLabelColonLines = raw.split('\n').filter(line => line.includes('：') && /\bt\('/.test(line))
assert.deepEqual(hardcodedLabelColonLines, [], 'interpolated labels must use labelSep, not a hardcoded full-width colon')

// 12. B-37/C4: session ids entering a CSS selector are whitelisted, and the
// HTML escape helper covers single quotes too (defense in depth; attributes are
// currently double-quoted, so this is not an exploit today).
const cssSessionIdSource = raw.match(/function cssSessionId\(value\) \{[\s\S]*?\n    \}/)
assert.ok(cssSessionIdSource, 'client.js must define cssSessionId() for the hidden-session stylesheet')
const cssSessionId = new Function(`${cssSessionIdSource[0]}; return cssSessionId`)()
assert.equal(cssSessionId('abc-123_DEF:ghi'), 'abc-123_DEF:ghi', 'UUID-shaped ids must pass the whitelist')
assert.equal(cssSessionId('a"b'), '', 'a quote must not reach style.textContent')
assert.equal(cssSessionId('a b'), '', 'whitespace must not reach style.textContent')
assert.equal(cssSessionId('a]b'), '', 'a bracket must not reach style.textContent')
assert.equal(cssSessionId(null), '', 'a missing id must not turn into a selector')

// 12b. The hidden-session stylesheet must cover *every* bound session. The
// `/state` payload paginates bindings at 50 (test-store asserts it stays
// paginated), so driving the stylesheet from it left the oldest team-agent
// conversations in the workspace list. It is built from bound.list instead.
const hiddenIdsSource = raw.match(/function hiddenBoundSessionIds\(agents, hideBound, mounted\) \{[\s\S]*?\n    \}/)
assert.ok(hiddenIdsSource, 'client.js must define hiddenBoundSessionIds()')
const hiddenRowsCssSource = raw.match(/function hiddenRowsCss\(ids\) \{[\s\S]*?\n    \}/)
assert.ok(hiddenRowsCssSource, 'client.js must define hiddenRowsCss()')
const hiddenHelpers = new Function(`${cssSessionIdSource[0]}${hiddenIdsSource[0]}${hiddenRowsCssSource[0]}; return { hiddenBoundSessionIds, hiddenRowsCss }`)()
const manyAgents = Array.from({ length: 60 }, (_, index) => ({
  id: `agent-${index}`,
  sessions: [{ sessionId: `session-${index}` }],
}))
const manyIds = hiddenHelpers.hiddenBoundSessionIds(manyAgents, true, true)
assert.equal(manyIds.length, 60, 'more than 50 bound sessions must all be hidden')
assert.equal(manyIds.at(-1), 'session-59', 'the oldest binding (first in bound.list) must be included too')
assert.deepEqual(hiddenHelpers.hiddenBoundSessionIds(manyAgents, false, true), [], 'the setting must still disable hiding')
assert.deepEqual(hiddenHelpers.hiddenBoundSessionIds(manyAgents, true, false), [], 'an unmounted section must not hide anything')
assert.deepEqual(
  hiddenHelpers.hiddenBoundSessionIds([{ sessions: [{ sessionId: 'session-a' }, { sessionId: 'session-a' }, { sessionId: 'bad id' }] }, { sessions: [{ sessionId: 'session-b' }] }], true, true),
  ['session-a', 'session-b'],
  'duplicates and unsafe ids must be dropped before the selector',
)
assert.equal(
  hiddenHelpers.hiddenRowsCss(['session-a', '', 'session-b']),
  '[data-row-key="session:session-a"]{display:none!important}[data-row-key="session:session-b"]{display:none!important}',
  'every hidden id becomes one display:none rule',
)
assert.match(raw, /applyHiddenRows\(lastAgents\)/, 'sync() must build the stylesheet from the complete bound.list payload')
assert.doesNotMatch(raw, /state\?\.bindings \?\? \[\]\)\.map\(item => cssSessionId\(item\.sessionId\)\)/, 'the paginated state.bindings must not drive hiding')

const escapeSource = raw.match(/function escape\(value\) \{[\s\S]*?\n    \}/)
assert.ok(escapeSource, 'client.js must define the escape() helper')
const escapeHtml = new Function(`${escapeSource[0]}; return escape`)()
assert.equal(escapeHtml("'"), '&#39;', 'single quotes must be escaped')
assert.equal(escapeHtml('"'), '&quot;', 'double quotes must stay escaped')
assert.equal(escapeHtml('<&>'), '&lt;&amp;&gt;', 'HTML punctuation must stay escaped')

// 13. B-33/C1: the 5s sync may not overlap itself, and repeated failures use
// the same backoff curve for diagnostics instead of writing every 5 seconds.
assert.match(raw, /if \(syncing\) return/, 'sync() must return while another round is in flight')
assert.match(raw, /finally \{\s*syncing = false\s*\}/, 'sync() must release its in-flight guard in finally')
assert.match(raw, /diagDelayMs\(syncFailures\)/, 'sync failures must go through the diagnostic backoff')
const diagDelaySource = raw.match(/function diagDelayMs\(failures\) \{[\s\S]*?\n    \}/)
assert.ok(diagDelaySource, 'client.js must define diagDelayMs() for diagnostic backoff')
const diagDelayMs = new Function(`${diagDelaySource[0]}; return diagDelayMs`)()
assert.equal(diagDelayMs(1), 5000, 'the first diagnostic may fire after one interval')
assert.equal(diagDelayMs(2), 10000, 'the second failure doubles the wait')
assert.equal(diagDelayMs(3), 20000, 'the third failure doubles again')
assert.equal(diagDelayMs(99), 300000, 'the backoff is capped at five minutes')

// 14. B-34: focus restore across an innerHTML rebuild. The key uses a JSON
// tuple, so a session row inside an agent block and one inside a project block
// cannot collide; the fake DOM below covers session, agent and project rows.
const focusKeySource = raw.match(/function focusKeyOf\(el\) \{[\s\S]*?\n    \}/)
assert.ok(focusKeySource, 'client.js must define focusKeyOf() for list rebuilds')
const restoreFocusSource = raw.match(/function restoreFocus\(root, key\) \{[\s\S]*?\n    \}/)
assert.ok(restoreFocusSource, 'client.js must define restoreFocus() for list rebuilds')
const focusKeyOf = new Function(`${focusKeySource[0]}; return focusKeyOf`)()
const restoreFocus = new Function(`${focusKeySource[0]}\n${restoreFocusSource[0]}; return restoreFocus`)()
let focused = null
const fakeElement = (attrs, parent = null) => {
  const el = {
    attrs,
    parent,
    getAttribute(name) {
      return Object.prototype.hasOwnProperty.call(attrs, name) ? attrs[name] : null
    },
    closest(selector) {
      const names = selector
        .split(',')
        .map(part => part.trim().match(/^\[(data-[a-z]+)\]$/)?.[1])
        .filter(Boolean)
      let current = el
      while (current !== null) {
        if (names.some(name => Object.prototype.hasOwnProperty.call(current.attrs ?? {}, name))) return current
        current = current.parent
      }
      return null
    },
    focus() {
      focused = el
    },
  }
  return el
}
const agentEl = fakeElement({ 'data-agent': 'a1' })
const sessionEl = fakeElement({ 'data-action': 'open', 'data-session': 's1' }, agentEl)
const agentToggleEl = fakeElement({ 'data-action': 'toggle-agent' }, agentEl)
const projectEl = fakeElement({ 'data-project': 'p1' })
const projectHeadEl = fakeElement({ 'data-action': 'toggle-project', 'data-project': 'p1' }, projectEl)
assert.deepEqual(JSON.parse(focusKeyOf(sessionEl)), ['open', 's1', 'a1', ''], 'a session row must keep its agent block identity')
assert.deepEqual(JSON.parse(focusKeyOf(agentToggleEl)), ['toggle-agent', '', 'a1', ''], 'an agent toggle must keep its agent identity')
assert.deepEqual(JSON.parse(focusKeyOf(projectHeadEl)), ['toggle-project', '', '', 'p1'], 'a project header must keep its project identity')
assert.equal(focusKeyOf(null), '', 'no active element has no focus key')
assert.equal(restoreFocus({ querySelectorAll: () => [sessionEl] }, focusKeyOf(sessionEl)), true, 'the rebuilt list must restore the matching row')
assert.equal(focused, sessionEl, 'restoreFocus must call focus() on the matching row')
assert.equal(restoreFocus({ querySelectorAll: () => [sessionEl] }, focusKeyOf(agentToggleEl)), false, 'a missing row must not throw or focus the wrong node')
assert.equal(restoreFocus({ querySelectorAll: () => [] }, 'not-json'), false, 'an invalid key must be ignored')

// 15. The sidebar 5s sync rebuilds two lists; both must capture focus before
// the innerHTML write and restore it afterwards.
assert.match(raw, /const focusKey = focusKeyOf\(document\.activeElement\)/, 'both sidebar lists must capture the active row before rebuilding')
assert.equal((raw.match(/restoreFocus\(list, focusKey\)/g) ?? []).length, 3, 'agent-empty, agent and team list rebuild paths must restore focus')


// 9. The sidebar team block is rebuilt by an imperative 5s sync, outside React.
//    Two regressions used to reset its scroll: the mount anchor became one of
//    the plugin's own sections (so every sync re-inserted both hosts), and only
//    the agent list's scrollTop was captured around that move. Keep the anchor
//    picker and the scroll snapshot/restore pure enough to test here.
const anchorSource = raw.match(/function sidebarAnchorOf\(children\) \{[\s\S]*?\n    \}/)
assert.ok(anchorSource, 'client.js must define sidebarAnchorOf() so mount() does not anchor to its own sections')
const sidebarAnchorOf = new Function(`${anchorSource[0]}; return sidebarAnchorOf`)()
assert.equal(
  sidebarAnchorOf([{ id: 'am-side-teams' }, { id: 'am-sidebar-agents' }, { id: 'shell-row' }])?.id,
  'shell-row',
  'the mount anchor must skip the plugin\'s own team and agent sections',
)
assert.equal(sidebarAnchorOf([{ id: 'am-sidebar-agents' }]), null, 'a region holding only our sections has no external anchor')
assert.equal(sidebarAnchorOf([]), null, 'an empty region has no anchor')

const scrollTopSource = raw.match(/function listScrollTop\(node\) \{[\s\S]*?\n    \}/)
assert.ok(scrollTopSource, 'client.js must define listScrollTop() for the sidebar lists')
const listScrollTop = new Function(`${scrollTopSource[0]}; return listScrollTop`)()
assert.equal(listScrollTop({ querySelector: () => ({ scrollTop: 140 }) }), 140, 'a list scroll offset must be readable')
assert.equal(listScrollTop(null), 0, 'a missing host has no scroll offset')
assert.equal(listScrollTop({}), 0, 'a host without the list has no scroll offset')

const restoreSource = raw.match(/function restoreListScroll\(node, value\) \{[\s\S]*?\n    \}/)
assert.ok(restoreSource, 'client.js must define restoreListScroll() for the sidebar lists')
const restoreListScroll = new Function(`${restoreSource[0]}; return restoreListScroll`)()
const scrollList = { scrollTop: 0 }
const scrollHost = { querySelector: () => scrollList }
assert.equal(restoreListScroll(scrollHost, 140), true, 'a captured offset must be restorable')
assert.equal(scrollList.scrollTop, 140, 'restoreListScroll must write the captured offset')
assert.equal(restoreListScroll(scrollHost, 0), false, 'zero needs no restore')
assert.equal(restoreListScroll(null, 140), false, 'a missing host must not throw')

assert.match(raw, /sidebarAnchorOf\(area\.children\)/, 'anchorCandidates must use the own-section-skipping anchor')
assert.match(raw, /const agentScroll = listScrollTop\(host\)/, 'mount() must capture the agent list scroll before moving hosts')
assert.match(raw, /const teamScroll = listScrollTop\(teamsHost\)/, 'mount() must capture the team list scroll before moving hosts')
assert.match(raw, /restoreListScroll\(teamsHost, teamScroll\)/, 'mount() must restore the team list scroll after moving hosts')
assert.doesNotMatch(raw, /keepListScroll/, 'the old agent-only scroll snapshot must be gone')

// 12. Team sidebar: project/member rows archive their member sessions, while
// the compact toggle has a three-state contract. Both decisions are pure.
for (const key of [
  'teamSessionsArchiveProject',
  'teamSessionsArchiveProjectHint',
  'teamSessionsArchiveMember',
  'teamSessionsArchiveMemberHint',
  'teamSessionsArchiveConfirm',
  'teamSessionsArchived',
  'teamSessionsArchiveFailed',
  'sideCompactTeams',
  'sideCompactTeamsOff',
]) {
  const definitions = source.match(new RegExp(`^\\s{8}${key}:`, 'gm')) ?? []
  assert.equal(definitions.length, 2, `${key} must exist in both zh and en dictionaries`)
}
assert.doesNotMatch(raw, /teamSidebarArchive/, 'the old one-click project archive keys must be gone')
assert.doesNotMatch(raw, /archiveSidebarProject/, 'the old project archive helper must be gone')
assert.doesNotMatch(raw, /postOp\('team\.project\.archive'/, 'the sidebar must not call team.project.archive')
assert.match(raw, /call\('team\.project\.archive', \{ id: project\.id \}\)/, 'the project page archive button must remain')

const compactActionSource = raw.match(/function teamsCompactAction\([^)]*\) \{[\s\S]*?\n    \}/)
assert.ok(compactActionSource, 'client.js must define teamsCompactAction() for the three-state button')
const teamsCompactAction = new Function(`${compactActionSource[0]}; return teamsCompactAction`)()
assert.equal(teamsCompactAction(true, false), 'expand-all', 'compact on must turn off and expand all')
assert.equal(teamsCompactAction(true, true), 'expand-all', 'compact on must expand all even with collapsed projects')
assert.equal(teamsCompactAction(false, true), 'expand-all', 'off with a collapsed project must expand all and stay off')
assert.equal(teamsCompactAction(false, false), 'compact', 'off with everything expanded must turn compact on')
const compactFocusSource = raw.match(/function teamsCompactFocus\([^)]*\) \{[\s\S]*?\n    \}/)
assert.ok(compactFocusSource, 'client.js must define teamsCompactFocus() for project click')
const teamsCompactFocus = new Function(`${compactFocusSource[0]}; return teamsCompactFocus`)()
assert.deepEqual(
  teamsCompactFocus(
    [
      { id: 'p1', status: 'active' },
      { id: 'p2', status: 'active' },
      { id: 'p3', status: 'archived' },
    ],
    'p2',
  ),
  ['p1'],
  'clicking a project in compact must collapse every other active project',
)
assert.match(raw, /teamsCompactAction\(teamsCompact, hasCollapsed\)/, 'the compact button must use the three-state helper')
assert.match(raw, /teamsCompactFocus\(lastProjects, projectId\)/, 'a compact project click must use the focus helper')
assert.match(raw, /data-action="compact-teams"/, 'the team header needs a compact toggle')
assert.match(raw, /data-action="compact-teams-view"/, 'the team view menu needs a compact item')
assert.match(raw, /data-action="view-teams"/, 'the team header needs its own view menu toggle')
assert.match(raw, /am-side-teams-view/, 'the team view menu markup is missing')
assert.match(raw, /if \(typeof saved\?\.teamsCompact === 'boolean'\) teamsCompact = saved\.teamsCompact/, 'teamsCompact must load from prefs')
assert.match(raw, /teamsCompact,/, 'teamsCompact must be part of the persisted prefs object')
assert.match(raw, /const showBody = open && !teamsCompact/, 'compact mode must suppress the project body')
assert.match(raw, /class="am-project-side-head" data-action="toggle-project"/, 'the project head must stay tappable in compact mode')
assert.doesNotMatch(raw, /is-compact/, 'the old compact cursor/default class must be gone')
assert.match(raw, /t\('sideCompactTeamsOff'\)/, 'compact on must offer the show-content title')
assert.match(raw, /t\('sideExpandAll'\)/, 'off with a collapsed project must offer the expand-all title')
assert.match(raw, /hasCollapsedProject/, 'the compact button title/state must consider collapsed projects')

assert.match(raw, /closest\('\.am-side-session'\)/, 'session rows must be detected before project/member rows')
assert.match(raw, /closest\('\.am-project-side-member'\)/, 'member rows need their own context menu')
assert.match(raw, /closest\('\.am-project-side'\)/, 'project rows need their own context menu')
assert.match(raw, /t\('teamSessionsArchiveProject'\)/, 'the project menu needs the all-member session archive label')
assert.match(raw, /t\('teamSessionsArchiveMember'\)/, 'the member menu needs its session archive label')
assert.match(raw, /postOp\('team\.sessions\.archive'/, 'archiving member sessions must call team.sessions.archive')
assert.match(raw, /memberId === '' \? \{ project: projectId \} : \{ project: projectId, member: memberId \}/, 'project archive must omit member, member archive must pass it')
assert.match(raw, /t\('teamSessionsArchiveConfirm'\)\.replace\('\{name\}', project\.name\)\.replace\('\{n\}', String\(memberCount\)\)/, 'the project archive confirmation must name the project and member count')
assert.match(raw, /showToast\(t\('teamSessionsArchived'\)\.replace\('\{n\}', String\(count\)\)\)/, 'success must toast the archived session count')
assert.match(raw, /t\('teamSessionsArchiveFailed'\)/, 'failure must toast an archive error')
assert.match(raw, /openSessionMenu\(event\)/, 'ordinary session rows must keep the shared session menu')
// A reset parks the old conversation as weak-archived: the team member row must
// show it as read-only and openable, not as a normal live session.
const weakArchiveChecks = raw.match(/session\.archive === 'weak'/g) ?? []
assert.ok(weakArchiveChecks.length >= 2, 'both the agent section and team member rows must mark weak archives')

// 13. Member candidates only offer agents no other active team owns. The
// pure helpers are exercised directly: archived teams release their roster,
// and the current project's own lead/members are excluded by the caller.
const takenSource = raw.match(/function teamMemberTaken\([^)]*\) \{[\s\S]*?\n    \}/)
assert.ok(takenSource, 'client.js must define teamMemberTaken() for team member eligibility')
const teamMemberTaken = new Function(`${takenSource[0]}; return teamMemberTaken`)()
const rosterSource = raw.match(/function teamRosterCandidates\([^)]*\) \{[\s\S]*?\n    \}/)
assert.ok(rosterSource, 'client.js must define teamRosterCandidates() for member candidate lists')
const teamRosterCandidates = new Function(`${takenSource[0]}${rosterSource[0]}; return teamRosterCandidates`)()
const rosterProjects = [
  { id: 'p1', status: 'active', lead: 'a1', members: ['a2'] },
  { id: 'p2', status: 'active', lead: 'a3', members: ['a4'] },
  { id: 'p3', status: 'archived', lead: 'a5', members: ['a6'] },
]
const rosterAgents = ['a1', 'a2', 'a3', 'a4', 'a5', 'a6'].map(id => ({ id, name: id }))
assert.equal(teamMemberTaken(rosterProjects, 'a1', ''), true, 'another active team lead must be taken')
assert.equal(teamMemberTaken(rosterProjects, 'a2', ''), true, 'another active team member must be taken')
assert.equal(teamMemberTaken(rosterProjects, 'a3', 'p1'), true, 'a lead of a different active team must stay taken')
assert.equal(teamMemberTaken(rosterProjects, 'a5', ''), false, 'an archived team must release its lead')
assert.equal(teamMemberTaken(rosterProjects, 'a6', ''), false, 'an archived team must release its members')
assert.equal(teamMemberTaken(rosterProjects, 'a7', ''), false, 'an unaffiliated agent is free')
assert.equal(teamMemberTaken(rosterProjects, 'a1', 'p1'), false, 'the current project lead must not be marked taken')
assert.equal(teamMemberTaken(rosterProjects, 'a2', 'p1'), false, 'the current project member must not be marked taken')
assert.equal(teamMemberTaken([], 'a1', ''), false, 'no teams means nobody is taken')
assert.deepEqual(
  teamRosterCandidates(rosterProjects, rosterAgents, 'p1', ['a1', 'a2']).map(agent => agent.id),
  ['a5', 'a6'],
  'candidates must exclude another team roster and keep the archived team available',
)
assert.deepEqual(
  teamRosterCandidates([], rosterAgents, '', []).map(agent => agent.id),
  ['a1', 'a2', 'a3', 'a4', 'a5', 'a6'],
  'without teams every agent is a candidate',
)
assert.deepEqual(
  teamRosterCandidates(rosterProjects, rosterAgents, 'p2', ['a3', 'a4']).map(agent => agent.id),
  ['a5', 'a6'],
  'exceptProjectId must exempt exactly that project roster',
)
assert.deepEqual(
  teamRosterCandidates(rosterProjects, [{ id: 'a3' }, { id: 'a5' }], 'p1', []).map(agent => agent.id),
  ['a5'],
  'taken agents are filtered while archived agents stay',
)
assert.match(raw, /teamRosterCandidates\(state\?\.projects \?\? \[\], agents, exceptProjectId, excluded\)/, 'team page must derive candidates from the pure roster helper')
assert.match(raw, /memberCandidatesFor\('', \[draft\.lead\]\)/, 'the create-team member picker must use memberCandidatesFor')
assert.match(raw, /memberCandidatesFor\(project\.id, \[project\.lead, \.\.\.project\.members\]\)/, 'the project add-member picker must use memberCandidatesFor')
assert.doesNotMatch(raw, /agents\.filter\(agent => agent\.id !== draft\.lead\)/, 'the old create-team member filter must be gone')
assert.doesNotMatch(raw, /agents\s*\.filter\(agent => agent\.id !== project\.lead && !project\.members\.includes\(agent\.id\)\)/, 'the old project add-member filter must be gone')
assert.match(raw, /createMemberCandidates\.length === 0/, 'the create dialog needs an empty-candidates hint')
assert.match(raw, /addMemberCandidates\.length === 0/, 'the project page needs an empty-candidates hint')
for (const key of ['teamNoFreeAgents']) {
  const definitions = source.match(new RegExp(`^\\s{8}${key}:`, 'gm')) ?? []
  assert.equal(definitions.length, 2, `${key} must exist in both zh and en dictionaries`)
}

// 14. The plugin's own compaction card and session ledger view were removed:
// the native host handles compaction and the remaining session search view
// stays registered. Guard against the dead UI sneaking back in.
assert.doesNotMatch(raw, /data\.sleep/, 'settings must not read data.sleep')
assert.doesNotMatch(raw, /sleep\.probe/, 'the probe button must be gone')
assert.doesNotMatch(raw, /saveSleep|saveFoldEveryTurn/, 'sleep save handlers must be gone')
assert.doesNotMatch(raw, /sleep(?:[A-Z][A-Za-z0-9]*)?:\s/, 'sleep locale keys must be gone from both dictionaries')
assert.doesNotMatch(raw, /vault-ledger|SessionLedger|sessionLedger/, 'the ledger view and component must be gone')
assert.doesNotMatch(raw, /session\.context/, 'the ledger-only session.context call must be gone')
assert.match(raw, /name: 'conversation\.view', id: 'vault-search'/, 'the session search view must stay registered')
assert.doesNotMatch(source, /\bsleep\b/i, 'client.js must not mention sleep outside comments')

console.log(`client guard: ${keys.size} locale keys, no window.confirm()`)
console.log('room scroll: open/append decision, follow threshold, poll dedupe covered')
console.log('rooms entry + team lead: navRooms/roomLead keys, agent-rooms slot, roomLeadOf covered')
console.log('member dialog: manageMembers keys, roomMemberDiff, confirm-only writes covered')
console.log('member strip: joined-only list, chooseAgents/noRoomMembers covered')
console.log('batch-4: member base snapshot, labelSep, cssSessionId, focus restore, sync guard, diag backoff covered')
console.log('sidebar scroll: stable anchor, both list offsets captured and restored')
console.log('team sidebar: session archive menus, compact tri-state, project focus covered')
console.log('team members: other-team/archived eligibility, roster candidates, empty hint covered')
console.log('removed UI: sleep settings, sleep.probe, vault-ledger, SessionLedger, session.context gone')
console.log('ALL CLIENT TESTS PASSED')
