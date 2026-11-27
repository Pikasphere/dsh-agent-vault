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
assert.ok(keys.size >= 288, `expected at least 288 locale keys after adding chooseAgents/noRoomMembers, found ${keys.size}`)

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

console.log(`client guard: ${keys.size} locale keys, no window.confirm()`)
console.log('room scroll: open/append decision, follow threshold, poll dedupe covered')
console.log('rooms entry + team lead: navRooms/roomLead keys, agent-rooms slot, roomLeadOf covered')
console.log('member dialog: manageMembers keys, roomMemberDiff, confirm-only writes covered')
console.log('member strip: joined-only list, chooseAgents/noRoomMembers covered')
console.log('sidebar scroll: stable anchor, both list offsets captured and restored')
console.log('ALL CLIENT TESTS PASSED')
