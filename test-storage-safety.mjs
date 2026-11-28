/**
 * Storage safety net: the primitives behind Batch-1.
 *
 *   - writeAtomic: fsync'd replace, pid+random temp name, cleanup on failure;
 *   - readJson: corrupt files are quarantined instead of silently reset;
 *   - withRootLock: multi-process writers serialise, stale locks recover;
 *   - access counters merge on flush instead of overwriting each other;
 *   - archive honours the same shape checks and session-id guard.
 */
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const load = name => import(`file://${path.join(here, name).replace(/\\/g, '/')}`)
const { isPlainObject, readJson, writeAtomic } = await load('fs-atomic.js')
const { withRootLock } = await load('fs-lock.js')
const { safeChild, assertSessionId } = await load('safe-path.js')
const { createAccess } = await load('access.js')
const { createArchives } = await load('archive.js')
const { createStore } = await load('store.js')

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-memory-safety-'))

// ── writeAtomic ──────────────────────────────────────────────────────────────
{
  const atomicRoot = path.join(scratch, 'atomic')
  const file = path.join(atomicRoot, 'state.json')
  writeAtomic(file, '{"a":1}')
  assert.equal(fs.readFileSync(file, 'utf8'), '{"a":1}')
  writeAtomic(file, '{"a":2}')
  assert.equal(fs.readFileSync(file, 'utf8'), '{"a":2}', 'a second write replaces the first')
  assert.equal(fs.readdirSync(atomicRoot).filter(name => name.endsWith('.tmp')).length, 0)

  // a rename that fails must not leave the temp file behind
  const blocked = path.join(atomicRoot, 'blocked')
  fs.mkdirSync(blocked)
  assert.throws(() => writeAtomic(blocked, 'x'))
  assert.equal(
    fs.readdirSync(atomicRoot).filter(name => name.endsWith('.tmp')).length,
    0,
    'a failed write cleans up its temp file',
  )
}

// ── readJson quarantine / shape ──────────────────────────────────────────────
{
  const tornFile = path.join(scratch, 'torn.json')
  fs.writeFileSync(tornFile, '{"version":1,', 'utf8')
  assert.deepEqual(readJson(tornFile, { fallback: true }), { fallback: true })
  assert.ok(fs.readdirSync(scratch).some(name => name.startsWith('torn.json.corrupt-')), 'damaged JSON is quarantined')
  const arrayFile = path.join(scratch, 'array.json')
  fs.writeFileSync(arrayFile, '[]', 'utf8')
  assert.deepEqual(readJson(arrayFile, {}, { validate: isPlainObject }), {})
}

// ── safe-path ────────────────────────────────────────────────────────────────
{
  const root = path.join(scratch, 'safe')
  fs.mkdirSync(root, { recursive: true })
  assert.equal(safeChild(root, 'sub', 'file.md'), path.join(root, 'sub', 'file.md'))
  assert.throws(() => safeChild(root, '..', 'outside'), error => error.code === 'bad-path')
  assert.throws(() => safeChild(root, 'a', '..', '..', 'b'), error => error.code === 'bad-path')
  assert.equal(assertSessionId('session-abc_1:X.Y'), 'session-abc_1:X.Y')
  assert.throws(() => assertSessionId('../../x'), error => error.code === 'bad-session')

  // a symlink inside the root must not become a window to the outside
  const outside = path.join(scratch, 'outside.txt')
  fs.writeFileSync(outside, 'secret', 'utf8')
  fs.symlinkSync(outside, path.join(root, 'link.md'))
  assert.throws(() => safeChild(root, 'link.md'), error => error.code === 'bad-path')
}

// ── root lock ────────────────────────────────────────────────────────────────
{
  const lockRoot = path.join(scratch, 'lock')
  const lockFile = path.join(lockRoot, '.agent-vault.lock')
  const nested = withRootLock(lockRoot, () => {
    assert.equal(fs.existsSync(lockFile), true, 'the lock file exists while held')
    return withRootLock(lockRoot, () => 'inner')
  })
  assert.equal(nested, 'inner', 'same-process reentrancy')
  assert.equal(fs.existsSync(lockFile), false, 'the lock file is removed after release')

  // a lock left by a dead pid is reclaimed instead of timing out
  fs.mkdirSync(lockRoot, { recursive: true })
  fs.writeFileSync(lockFile, JSON.stringify({ pid: 2147483646, at: new Date(0).toISOString() }))
  assert.equal(withRootLock(lockRoot, () => 'reclaimed'), 'reclaimed')
  assert.equal(fs.existsSync(lockFile), false)

  // A fresh lock held by a live process must never be stolen — and, in
  // particular, a waiter that finds the path temporarily gone must not delete
  // the lock the owner re-created. The waiter times out, the owner's file and
  // token stay untouched.
  const guardRoot = path.join(scratch, 'guard')
  const guardFile = path.join(guardRoot, '.agent-vault.lock')
  fs.mkdirSync(guardRoot, { recursive: true })
  const holder = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 5000)'])
  await new Promise(resolve => holder.once('spawn', resolve))
  fs.writeFileSync(guardFile, JSON.stringify({ pid: holder.pid, token: 'foreign-token', at: new Date().toISOString() }), 'utf8')
  assert.throws(
    () => withRootLock(guardRoot, () => 'never', { timeoutMs: 120 }),
    error => error.code === 'lock-timeout',
  )
  assert.equal(fs.existsSync(guardFile), true, 'a live lock is not deleted')
  assert.equal(JSON.parse(fs.readFileSync(guardFile, 'utf8')).token, 'foreign-token', 'the owner token is untouched')
  holder.kill()
  fs.rmSync(guardFile, { force: true })
}

// ── multi-process createAgent: no lost updates ───────────────────────────────
{
  const workerScript = path.join(scratch, 'worker.mjs')
  const storeUrl = new URL('./store.js', import.meta.url).href
  fs.writeFileSync(
    workerScript,
    [
      `import { createStore } from ${JSON.stringify(storeUrl)}`,
      'const [root, count] = process.argv.slice(2)',
      'const store = createStore({ rootDir: root })',
      'let created = 0',
      'for (let index = 0; index < Number(count); index += 1) {',
      '  store.createAgent({ name: `Worker ${index}` })',
      '  created += 1',
      '}',
      'console.log(JSON.stringify({ created }))',
    ].join('\n'),
    'utf8',
  )
  const workers = 6
  const each = 4
  const rounds = 2
  for (let round = 0; round < rounds; round += 1) {
    const raceRoot = path.join(scratch, `race-${round}`)
    const runs = []
    for (let index = 0; index < workers; index += 1) {
      runs.push(new Promise((resolve, reject) => {
        const child = spawn(process.execPath, [workerScript, raceRoot, String(each)], { stdio: ['ignore', 'pipe', 'pipe'] })
        let out = ''
        let err = ''
        child.stdout.on('data', chunk => { out += chunk })
        child.stderr.on('data', chunk => { err += chunk })
        child.on('exit', code => {
          if (code !== 0) reject(new Error(`worker ${index} exited ${code}: ${err}`))
          else resolve(JSON.parse(out.trim()))
        })
      }))
    }
    const reports = await Promise.all(runs)
    assert.equal(
      reports.reduce((sum, report) => sum + report.created, 0),
      workers * each,
      'every worker reported its creates',
    )
    const raced = createStore({ rootDir: raceRoot })
    const vaults = raced.state().vaults
    assert.equal(vaults.length, workers * each, `round ${round}: persisted ${vaults.length} of ${workers * each} agents`)
    assert.equal(new Set(vaults.map(item => item.id)).size, vaults.length, 'no duplicate agent ids')
    assert.equal(fs.existsSync(path.join(raceRoot, '.agent-vault.lock')), false, 'the race leaves no lock behind')
  }
}

// ── access counters merge on flush ───────────────────────────────────────────
{
  const accessRoot = path.join(scratch, 'access')
  const first = createAccess({ rootDir: accessRoot })
  const second = createAccess({ rootDir: accessRoot })
  first.record('kb:1', 'read')
  second.record('kb:1', 'read')
  second.record('kb:1', 'read')
  first.flush()
  second.flush()
  const third = createAccess({ rootDir: accessRoot })
  assert.equal(third.stats('kb:1')?.opens, 3, 'both instances\' reads are counted, not overwritten')
}

// ── archive: shape check + session-id guard ─────────────────────────────────
{
  const archiveRoot = path.join(scratch, 'archives')
  fs.mkdirSync(archiveRoot, { recursive: true })
  fs.writeFileSync(path.join(archiveRoot, 'archives.json'), JSON.stringify({ version: 1, sessions: [] }), 'utf8')
  const archives = createArchives({ rootDir: archiveRoot })
  assert.equal(archives.levelOf('session-1'), '')
  assert.ok(
    fs.readdirSync(archiveRoot).some(name => name.startsWith('archives.json.corrupt-')),
    'array-shaped archives are quarantined',
  )
  assert.equal(archives.setLevel('s-1', 'weak'), 'weak')
  assert.equal(archives.levelOf('s-1'), 'weak', 'setLevel reports what was actually persisted')
  assert.throws(() => archives.setLevel('../../victim', 'weak'), error => error.code === 'bad-session')
}

fs.rmSync(scratch, { recursive: true, force: true })
console.log('ALL STORAGE SAFETY TESTS PASSED')
