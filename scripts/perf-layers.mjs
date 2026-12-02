#!/usr/bin/env node
/**
 * Layered performance measurement for dsh-agent-vault.
 *
 * The user complaint ("the plugin makes everything slow") cannot be answered by
 * one number: a turn, a startup and the panel are three different costs. This
 * script measures them against a *copy* of a real memory root, so it never
 * writes to the live one:
 *
 *   node scripts/perf-layers.mjs --root /tmp/perf/mem --sessions ~/.dsh/sessions
 *
 * Sections: data | startup | prompt | hooks | sleep | recall | client
 * (default: all). `--json` prints one machine-readable object at the end.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const REPO = path.resolve(here, '..')
const load = name => import(`file://${path.join(REPO, name)}`)

const argv = process.argv.slice(2)
const flag = (name, fallback = '') => {
  const at = argv.indexOf(`--${name}`)
  return at >= 0 && argv[at + 1] !== undefined ? argv[at + 1] : fallback
}
const has = name => argv.includes(`--${name}`)

const root = path.resolve(flag('root', path.join(os.tmpdir(), 'agent-memory-perf')))
const sessionsRoot = path.resolve(flag('sessions', path.join(os.homedir(), '.dsh', 'sessions')))
const kbDir = (() => {
  try {
    return JSON.parse(fs.readFileSync(path.join(root, 'settings.json'), 'utf8')).knowledgeDir || ''
  } catch {
    return ''
  }
})()
const only = flag('sections', 'data,startup,prompt,hooks,sleep,recall,client')
  .split(',')
  .map(item => item.trim())
  .filter(Boolean)
const wanted = section => only.includes('all') || only.includes(section)
const report = {}

function ms(value) {
  return Math.round(value * 100) / 100
}

function timed(fn) {
  const started = process.hrtime.bigint()
  const value = fn()
  return { ms: Number(process.hrtime.bigint() - started) / 1e6, value }
}

async function timedAsync(fn) {
  const started = process.hrtime.bigint()
  const value = await fn()
  return { ms: Number(process.hrtime.bigint() - started) / 1e6, value }
}

function series(fn, runs = 7) {
  const values = []
  for (let index = 0; index < runs; index += 1) values.push(timed(fn).ms)
  values.sort((left, right) => left - right)
  return {
    runs,
    p50: ms(values[Math.floor(values.length / 2)]),
    p95: ms(values[Math.min(values.length - 1, Math.floor(values.length * 0.95))]),
    min: ms(values[0]),
    max: ms(values[values.length - 1]),
  }
}

function sizeOf(target) {
  const stack = [target]
  let total = 0
  let files = 0
  while (stack.length > 0) {
    const current = stack.pop()
    let stat
    try {
      stat = fs.statSync(current)
    } catch {
      continue
    }
    if (stat.isDirectory()) {
      let names = []
      try {
        names = fs.readdirSync(current)
      } catch {
        continue
      }
      for (const name of names) stack.push(path.join(current, name))
    } else {
      total += stat.size
      files += 1
    }
  }
  return { bytes: total, files }
}

function fmt(bytes) {
  if (bytes >= 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${bytes} B`
}

function row(label, value, note = '') {
  console.log(`${label.padEnd(46)} ${String(value).padStart(16)}  ${note}`)
}

/** The Host half loads through a Cordis context; this is the minimal shape it
 *  uses (the same one test-host.mjs builds). */
function harness() {
  const registered = { tools: [], sections: [], routes: [], effects: [], handlers: [] }
  const scope = {
    effect(fn) {
      const disposer = fn()
      registered.effects.push(disposer)
      return typeof disposer === 'function' ? disposer : () => {}
    },
    get: () => undefined,
    tools: {
      register(definition) {
        registered.tools.push(definition)
        return () => {}
      },
    },
    systemPrompt: {
      section(section) {
        registered.sections.push(section)
        return () => {}
      },
      context(entry) {
        registered.contexts?.push?.(entry)
        return () => {}
      },
    },
    webServer: {
      register(route) {
        registered.routes.push(route)
        return () => {}
      },
    },
  }
  const ctx = {
    effect(fn) {
      return scope.effect(fn)
    },
    inject(dependencies, callback) {
      callback(scope)
    },
    get: () => undefined,
    on(event, handler) {
      registered.handlers.push({ event, handler })
      return () => {}
    },
  }
  return { ctx, registered }
}

async function main() {
  if (wanted('data')) {
    const mem = sizeOf(root)
    const index = sizeOf(path.join(root, 'index'))
    const journal = sizeOf(path.join(root, 'journal'))
    const knowledge = kbDir === '' ? { bytes: 0, files: 0 } : sizeOf(kbDir)
    const sessions = sizeOf(sessionsRoot)
    const models = sizeOf(path.join(root, 'models'))
    console.log('\n# data sizes')
    row('memory root', fmt(mem.bytes), `${mem.files} files`)
    row('  index/', fmt(index.bytes), `${index.files} files`)
    row('  journal/', fmt(journal.bytes), `${journal.files} files`)
    row('  models/', fmt(models.bytes), models.files > 0 ? 'local embedder present' : 'missing (no vectors)')
    row('knowledge', fmt(knowledge.bytes), `${knowledge.files} entries`)
    row('session logs', fmt(sessions.bytes), `${sessions.files} files`)
    report.data = { mem, index, journal, knowledge, sessions, models }
  }

  if (wanted('startup') || wanted('prompt') || wanted('hooks') || wanted('client')) {
    const { apply } = await load('index.js')
    const { createStore } = await load('store.js')
    const storeAt = timed(() => createStore({ rootDir: root }))
    const store = storeAt.value
    console.log('\n# startup')
    row('createStore()', `${ms(storeAt.ms)} ms`)
    const { ctx, registered } = harness()
    const applied = await timedAsync(() => apply(ctx, { memoryDir: root, knowledgeDir: kbDir, reveal: () => true }))
    row('apply() total', `${ms(applied.ms)} ms`, 'plugin registration in the host')
    // Where apply() spends its time: the two constructors are the only heavy
    // ones (recall opens the session index, team reads every project file).
    const { createRecall } = await load('recall.js')
    const { createTeam } = await load('team/store.js')
    const { createJournals } = await load('journal.js')
    const journals = createJournals({ rootDir: root })
    const recallInit = timed(() => createRecall({ rootDir: root, store, journals, transcripts: true, sessionsRoot }))
    const teamInit = timed(() => createTeam({ rootDir: root, agents: () => [] }))
    row('  createRecall()', `${ms(recallInit.ms)} ms`, 'session index handles, no model load')
    row('  createTeam()', `${ms(teamInit.ms)} ms`, 'reads projects/ + rooms/')
    row('tools registered', registered.tools.length)
    row('prompt sections', registered.sections.length)
    row('event handlers', registered.handlers.length, registered.handlers.map(item => item.event).join(','))
    report.startup = { createStore: ms(storeAt.ms), apply: ms(applied.ms), recallInit: ms(recallInit.ms), teamInit: ms(teamInit.ms), tools: registered.tools.length, handlers: registered.handlers.length }

    if (wanted('prompt')) {
      const section = registered.sections.find(item => item.name === 'agent-memory')
      const bindings = store.listBindings({ limit: 1 })
      const bound = Array.isArray(bindings) && bindings.length > 0 ? bindings[0].sessionId : ''
      const boundId = typeof bound === 'string' && bound !== '' ? bound : `session-${'0'.repeat(8)}`
      const textFor = id => (typeof section?.text === 'function' ? section.text({ agent: { id } }) : '')
      const boundText = textFor(boundId)
      const looseText = textFor('')
      console.log('\n# prompt section (rebuilt at every step assembly)')
      row('bound session', `${ms(series(() => textFor(boundId)).p50)} ms p50`, `${fmt(Buffer.byteLength(boundText))} / ${boundText.length} chars`)
      row('unbound session', `${ms(series(() => textFor('')).p50)} ms p50`, `${fmt(Buffer.byteLength(looseText))} / ${looseText.length} chars`)
      row('store.state()', `${ms(series(() => store.state(), 5).p50)} ms p50`, 'why the build is expensive')
      report.prompt = {
        bound: series(() => textFor(boundId)),
        unbound: series(() => textFor('')),
        bytesBound: Buffer.byteLength(boundText),
        bytesUnbound: Buffer.byteLength(looseText),
        storeState: series(() => store.state(), 5),
      }
    }

    if (wanted('hooks')) {
      const preStep = registered.handlers.filter(item => item.event === 'agent/pre-step')
      const bindings = store.listBindings({ limit: 1 })
      const sessionId = Array.isArray(bindings) && bindings.length > 0 ? bindings[0].sessionId : 'session-00000000'
      const samples = []
      for (let index = 0; index < 5; index += 1) {
        const started = process.hrtime.bigint()
        for (const handler of preStep) {
          try {
            await handler.handler({ agent: { id: String(sessionId) } }, async () => ({ kind: 'enter' }))
          } catch {
            /* a handler may decline without a running agent */
          }
        }
        samples.push(Number(process.hrtime.bigint() - started) / 1e6)
      }
      samples.sort((left, right) => left - right)
      const toolJson = JSON.stringify(registered.tools.map(tool => ({ name: tool.name, description: tool.description, parameters: tool.parameters })))
      console.log('\n# per-turn hooks and prompt-injected tool schemas')
      row('agent/pre-step handlers', preStep.length)
      row('all handlers', registered.handlers.length)
      row('pre-step chain (5 passes)', `${ms(samples[2])} ms p50`)
      row('tool schema bytes (every request)', `${fmt(Buffer.byteLength(toolJson))}`, `${registered.tools.length} tools`)
      report.hooks = { preStep: preStep.length, total: registered.handlers.length, chainMs: ms(samples[2]), toolBytes: Buffer.byteLength(toolJson), tools: registered.tools.length }
    }

    if (wanted('client')) {
      const route = registered.routes.find(item => item.path === '/api/agent-memory')
      const request = async (method, routePath, body) => {
        const req = {
          url: `${'/api/agent-memory'}${routePath}`,
          method,
          async *[Symbol.asyncIterator]() {
            if (body !== undefined) yield Buffer.from(JSON.stringify(body))
          },
        }
        let bytes = 0
        let status = 0
        const res = {
          writeHead(code) {
            status = code
          },
          end(payload) {
            bytes = Buffer.byteLength(String(payload ?? ''))
          },
        }
        const started = process.hrtime.bigint()
        await route.handler(req, res, { kind: 'test' })
        return { ms: Number(process.hrtime.bigint() - started) / 1e6, bytes, status }
      }
      const stateCold = await request('GET', '/state')
      const stateWarm = await request('GET', '/state')
      const opCall = await request('POST', '/op', { op: 'state', args: {} })
      console.log('\n# client polling (5 s sync)')
      row('GET /state (cold cache)', `${ms(stateCold.ms)} ms`, `${fmt(stateCold.bytes)} payload`)
      row('GET /state (warm cache)', `${ms(stateWarm.ms)} ms`, `${fmt(stateWarm.bytes)} payload`)
      row('POST /op (state)', `${ms(opCall.ms)} ms`, `${fmt(opCall.bytes)} payload (includes state)`)
      row('traffic per hour at 5 s', `${fmt(stateCold.bytes * 720)}`, 'one open panel')
      report.client = { cold: stateCold, warm: stateWarm, op: opCall, hourlyBytes: stateCold.bytes * 720 }
    }

    // Stop every timer/listener this harness started.
    for (const disposer of registered.effects) {
      try {
        if (typeof disposer === 'function') disposer()
      } catch {
        /* best effort */
      }
    }
  }

  if (wanted('sleep')) {
    const { createStore } = await load('store.js')
    const { createJournals } = await load('journal.js')
    const { createSleep } = await load('sleep.js')
    const store = createStore({ rootDir: root })
    const journals = createJournals({ rootDir: root })
    const sleep = createSleep({ ctx: { get: () => undefined, on: () => () => {}, effect: fn => fn() }, store, journals, measureTokens: () => 0 })
    console.log('\n# sleep accounting')
    row('sleep.state()', `${ms(series(() => sleep.state(), 5).p50)} ms p50`)
    row('sleep.history(5)', `${ms(series(() => sleep.history(5), 5).p50)} ms p50`)
    report.sleep = { state: series(() => sleep.state(), 5), history: series(() => sleep.history(5), 5) }

    // One real fold: a synthetic 40k-char surface, the same shape the tests use.
    const foldRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'perf-fold-'))
    const foldJournals = createJournals({ rootDir: foldRoot })
    const foldStore = createStore({ rootDir: foldRoot })
    foldStore.createAgent({ name: 'Perf Agent' })
    foldStore.writeMemory({ id: foldStore.state().vaults[0].id, content: 'x'.repeat(100) })
    const nodes = []
    const events = new Map()
    for (let index = 1; index <= 80; index += 1) {
      nodes.push(index)
      events.set(index, { type: index % 5 === 0 ? 'tool/result' : 'user/message', data: { content: [{ type: 'text', text: `line ${index} ` + 'y'.repeat(500) }] } })
    }
    const session = {
      surface: { nodes },
      eventAt: seq => events.get(seq),
      append: () => ({ ok: true }),
      requestHeader: () => ({ config: {} }),
    }
    const foldSleep = createSleep({
      ctx: { get: name => (name === 'sessions' ? { get: () => session } : undefined) },
      store: { root: foldRoot, settings: () => ({ sleep: { enabled: true, triggerTokens: 100, cooldownMs: 0, mode: 'shelve', minSavedTokens: 0, minFoldTokens: 100, keepUnder: 100, keepRecent: 8, maxSlices: 1 } }), bindingOf: () => 'agent-a' },
      journals: foldJournals,
      measureTokens: () => 24000,
    })
    const folded = await timedAsync(() => foldSleep.maybeCompact({ id: 'session-fold' }))
    const written = foldJournals.notes('agent-a')
    row('one shelve fold', `${ms(folded.ms)} ms`, `${written.length} note(s), ${fmt(written.reduce((sum, note) => sum + note.text.length, 0))} archived`)
    report.fold = { ms: ms(folded.ms), notes: written.length, archivedBytes: written.reduce((sum, note) => sum + note.text.length, 0) }
    fs.rmSync(foldRoot, { recursive: true, force: true })
  }

  if (wanted('recall')) {
    const { createStore } = await load('store.js')
    const { createJournals } = await load('journal.js')
    const { createRecall } = await load('recall.js')
    const { withStateCache } = await load('index.js')
    const journals = createJournals({ rootDir: root })
    const store = createStore({ rootDir: root })
    const bindings = store.listBindings({ limit: 200 })
    const agents = store.state().vaults.map(vault => vault.id)
    const agent = Array.isArray(bindings) && bindings.length > 0 ? String(bindings[0].agentId ?? '') : agents[0]
    console.log('\n# recall / index')
    for (const [label, transcripts, cached] of [
      ['session on, raw store', true, false],
      ['session on, cached store', true, true],
      ['session off, cached store', false, true],
    ]) {
      const recallStore = cached ? withStateCache(createStore({ rootDir: root })) : createStore({ rootDir: root })
      const recall = createRecall({ rootDir: root, store: recallStore, journals, transcripts, sessionsRoot })
      const prepared = await timedAsync(() => recall.prepare())
      const first = await timedAsync(() => recall.search({ id: agent, query: 'agent-vault 性能 睡眠 归档', limit: 8 }))
      const warm = []
      for (let index = 0; index < 5; index += 1) {
        const started = process.hrtime.bigint()
        await recall.search({ id: agent, query: 'agent-vault 性能 睡眠 归档', limit: 8 })
        warm.push(Number(process.hrtime.bigint() - started) / 1e6)
      }
      warm.sort((left, right) => left - right)
      const state = recall.state()
      const vectors = (() => {
        const file = path.join(root, 'index', 'vectors.json')
        try {
          return fs.statSync(file).size
        } catch {
          return 0
        }
      })()
      row(`recall prepare (${label})`, `${ms(prepared.ms)} ms`, `ok=${prepared.value?.ok}`)
      row(`first search (${label})`, `${ms(first.ms)} ms`, `${first.value?.rows?.length ?? '?'} rows`)
      row(`warm search p50 (${label})`, `${ms(warm[Math.floor(warm.length / 2)])} ms`, `vectors ${fmt(vectors)}, ${state.total ?? '?'} entries`)
      report[`recall-${transcripts ? 'on' : 'off'}-${cached ? 'cached' : 'raw'}`] = { prepareMs: ms(prepared.ms), firstMs: ms(first.ms), warmP50: ms(warm[Math.floor(warm.length / 2)]), vectorsBytes: vectors, total: state.total }
    }
  }

  if (has('json')) {
    console.log('\n# json')
    console.log(JSON.stringify(report, null, 2))
  }
}

main().catch(error => {
  console.error(error)
  process.exitCode = 1
})
