/** Discussion rooms: shared transcript, late join, membership changes. */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const { createRooms } = await import(`file://${path.join(here, 'rooms.js').replace(/\\/g, '/')}`)
const { MemoryError } = await import(`file://${path.join(here, 'store.js').replace(/\\/g, '/')}`)

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-memory-rooms-'))
const rooms = createRooms({ rootDir: path.join(scratch, 'mem') })

const room = rooms.create({ name: '架构评审' })
assert.match(room.id, /^r-[a-z0-9]{4,12}$/)
assert.equal(rooms.list().length, 1)

// two agents join, a third joins late
rooms.join({ id: room.id, member: 'alpha' })
rooms.join({ id: room.id, member: 'beta' })
assert.deepEqual(rooms.requireRoom(room.id).members, ['alpha', 'beta'])
rooms.join({ id: room.id, member: 'gamma' })
assert.equal(rooms.requireRoom(room.id).members.length, 3)

// speaking keeps the speaker
rooms.say({ id: room.id, text: '先看存储层', from: { kind: 'agent', id: 'alpha', name: 'Alpha' } })
rooms.say({ id: room.id, text: '我同意', from: { kind: 'agent', id: 'beta', name: 'Beta' } })
rooms.say({ id: room.id, text: '补一点', from: { kind: 'user', id: 'user', name: '我' } })

const transcript = rooms.read({ id: room.id })
assert.equal(transcript.total, 3)
assert.deepEqual(transcript.messages.map(m => m.from.id), ['alpha', 'beta', 'user'])
assert.equal(transcript.messages[0].text, '先看存储层')

// limit takes the tail
const tail = rooms.read({ id: room.id, limit: 2 })
assert.deepEqual(tail.messages.map(m => m.from.id), ['beta', 'user'])

// leaving does not erase history
rooms.leave({ id: room.id, member: 'alpha' })
assert.deepEqual(rooms.requireRoom(room.id).members, ['beta', 'gamma'])
assert.equal(rooms.read({ id: room.id }).total, 3)

// several rooms at once
const second = rooms.create({ name: '二室' })
assert.equal(rooms.list().length, 2)
assert.notEqual(second.id, room.id)

// rename, clear, remove
rooms.rename({ id: room.id, name: '架构评审 v2' })
assert.equal(rooms.requireRoom(room.id).name, '架构评审 v2')
rooms.clear({ id: room.id })
assert.equal(rooms.read({ id: room.id }).total, 0)
rooms.remove({ id: room.id })
assert.equal(rooms.list().length, 1)

// unknown room is a typed failure, not a crash
assert.throws(
  () => rooms.read({ id: 'r-zzzz' }),
  error => error instanceof MemoryError && error.code === 'no-room',
)
assert.throws(
  () => rooms.read({ id: '../../etc' }),
  error => error instanceof MemoryError && error.code === 'bad-room',
)

// a torn tail must not swallow the next message
{
  const torn = rooms.create({ name: '撕裂' })
  fs.appendFileSync(path.join(scratch, 'mem', 'rooms', torn.id, 'messages.jsonl'), '{"id":"m-half', 'utf8')
  rooms.say({ id: torn.id, text: 'after the tear', from: { kind: 'agent', id: 'alpha', name: 'Alpha' } })
  const read = rooms.read({ id: torn.id })
  assert.equal(read.total, 1, 'the new message parses even though the tail was torn')
  assert.equal(read.messages[0].text, 'after the tear')
}

// members are agent ids: validated, de-duplicated and bounded
{
  const memberRoom = rooms.create({ name: '成员' })
  const next = rooms.setMembers({ id: memberRoom.id, members: ['alpha', 'alpha', 'beta'] })
  assert.deepEqual(next.members, ['alpha', 'beta'])
  assert.throws(
    () => rooms.setMembers({ id: memberRoom.id, members: ['../evil'] }),
    error => error instanceof MemoryError && error.code === 'bad-member',
  )
  assert.throws(
    () => rooms.join({ id: memberRoom.id, member: 'Not An Id' }),
    error => error instanceof MemoryError && error.code === 'bad-member',
  )
  const many = Array.from({ length: 51 }, (_, index) => `agent-${index}`)
  assert.throws(
    () => rooms.setMembers({ id: memberRoom.id, members: many }),
    error => error instanceof MemoryError && error.code === 'too-many-members',
  )
}

// message extra is bounded too: it cannot smuggle a blob past the text quota
{
  const extraRoom = rooms.create({ name: '附件' })
  assert.throws(
    () => rooms.say({ id: extraRoom.id, text: 'ok', extra: { blob: 'x'.repeat(5000) } }),
    error => error instanceof MemoryError && error.code === 'extra-too-large',
  )
}

fs.rmSync(scratch, { recursive: true, force: true })
console.log('ALL ROOM TESTS PASSED')
