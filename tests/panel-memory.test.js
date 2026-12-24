/**
 * tests/panel-memory.test.js —— ① 易失内存模型、ring buffer 100/FIFO、stateFileExists。
 */
import { test, describe, after } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createPanelStore, bindProject, publish, subscribeSession, clearSession } from '../src/host/panel-store.js'
import { sanitizeDisplay, serializeSseFrame, replayPlanOf, snapshotOf } from '../src/host/panel-projection.js'
import { createWeaveFixture } from './weave-fixture.js'
import EcGate, { initialState, statePathOf } from '../src/host/gate-service.js'
import { configureBackend } from '../src/host/fs-backend.js'
import { apply } from '../src/host/index.js'

const roots = []
const freshRoot = () => {
  const r = mkdtempSync(join(tmpdir(), 'ec-panel-mem-'))
  roots.push(r)
  return r
}
after(() => { for (const r of roots) { try { rmSync(r, { recursive: true, force: true }) } catch { /* ignore */ } } configureBackend({ subprocess: null }) })

describe('面板易失内存模型', () => {
  test('createPanelStore 精确 ProjectBinding 形状，两工程根隔离，subscribers 按 sessionId 精确增删', async () => {
    const store = createPanelStore()
    const gate = new EcGate()
    assert.equal(store.projects instanceof Map, true)
    assert.equal(store.subscriptions instanceof Map, true)
    assert.equal(store.nextEventId, 1)
    const r1 = freshRoot()
    const r2 = freshRoot()
    mkdirSync(join(r1, '.ec-state'), { recursive: true })
    writeFileSync(statePathOf(r1), JSON.stringify({ ...await gate.read(r1), stage: 'coding' }), 'utf8')
    mkdirSync(join(r2, '.ec-state'), { recursive: true })
    writeFileSync(statePathOf(r2), JSON.stringify({ ...await gate.read(r2), stage: 'testing' }), 'utf8')
    await bindProject(store, gate, r1, 's1')
    await bindProject(store, gate, r2, 's2')
    const b1 = store.projects.get(r1)
    assert.deepEqual(Object.keys(b1).sort(), ['display', 'ownerSessionId', 'state', 'subscribers'])
    assert.equal(b1.ownerSessionId, 's1')
    assert.equal(b1.state.stage, 'coding')
    assert.equal(store.projects.get(r2).state.stage, 'testing')
    subscribeSession(store, 's1', r2)
    assert.equal(store.projects.get(r2).subscribers.has('s1'), true)
    assert.deepEqual([...store.subscriptions.get('s1')].sort(), [r1, r2].sort())
    clearSession(store, 's1')
    assert.equal(store.subscriptions.has('s1'), false)
    assert.equal(store.projects.get(r1).subscribers.has('s1'), false)
    assert.equal(store.projects.get(r2).subscribers.has('s1'), false)
  })

  test('ring buffer 容量 100、FIFO 淘汰、事件 ID 单调递增带代际前缀', () => {
    const store = createPanelStore()
    for (let i = 0; i < 130; i++) publish(store, { event: 'state', data: { n: i } }, null)
    assert.equal(store.events.length, 100)
    assert.equal(store.events[0].data.n, 30)
    assert.equal(store.events[99].data.n, 129)
    assert.equal(store.events[0].id, `${store.generation}:31`)
    assert.equal(store.events[99].id, `${store.generation}:130`)
    assert.equal(store.nextEventId, 131)
    for (let i = 1; i < store.events.length; i++) {
      assert.equal(Number(store.events[i].id.split(':').pop()), Number(store.events[i - 1].id.split(':').pop()) + 1)
      assert.equal(store.events[i].id.startsWith(`${store.generation}:`), true)
    }
  })

  test('新建 apply(ctx) 内存为空（无全局单例、重启即空）', () => {
    const store = createPanelStore()
    publish(store, { event: 'state', data: {} }, null)
    assert.equal(store.events.length, 1)
    const ctx = { tools: { register() {} }, webServer: { register() {} }, effect(fn) { fn() } }
    apply(ctx, {})
    const fresh = createPanelStore()
    assert.equal(fresh.projects.size, 0)
    assert.equal(fresh.subscriptions.size, 0)
    assert.equal(fresh.events.length, 0)
    assert.equal(fresh.nextEventId, 1)
  })

  test('ec_stage(query).stateFileExists 三分支：无文件 false、有文件 true、远端标签只读', async () => {
    const { autoByName } = createWeaveFixture()
    const none = freshRoot()
    const q0 = await autoByName.ec_stage.execute({ mode: 'query', projectRoot: none })
    assert.equal(q0.ok, true)
    assert.equal(q0.stateFileExists, false)
    assert.equal(existsSync(statePathOf(none)), false)

    const has = freshRoot()
    mkdirSync(join(has, '.ec-state'), { recursive: true })
    writeFileSync(statePathOf(has), JSON.stringify({ ...await new EcGate().read(has), stage: 'coding' }), 'utf8')
    const before = readFileSync(statePathOf(has), 'utf8')
    const q1 = await autoByName.ec_stage.execute({ mode: 'query', projectRoot: has })
    assert.equal(q1.stateFileExists, true)
    assert.equal(q1.stage, 'coding')
    assert.equal(readFileSync(statePathOf(has), 'utf8'), before)

    const fakeSubprocess = {
      async resolveExecutable(tool) { return tool },
      spawn({ argv }) {
        const cmd = String(argv[2] ?? '')
        const text = cmd.includes('test -e') ? 'yes' : JSON.stringify(initialState('@probe:/work/proj'))
        return { collected: { stdout: { readFrom: () => ({ text }) } }, done: Promise.resolve({ exitCode: 0 }) }
      },
    }
    configureBackend({ subprocess: fakeSubprocess })
    try {
      const q2 = await autoByName.ec_stage.execute({ mode: 'query', projectRoot: '@probe:/work/proj' })
      assert.equal(q2.stateFileExists, true)
    } finally { configureBackend({ subprocess: null }) }
  })

  test('panel-projection 4 纯函数：snapshotOf 多卡、sanitizeDisplay 白名单、serializeSseFrame 帧、replayPlanOf 补发/过期', () => {
    const store = createPanelStore()
    const s = snapshotOf(store, 's1')
    assert.equal(s.type, 'snapshot')
    assert.deepEqual(s.cards, [])
    assert.deepEqual(sanitizeDisplay({ title: 'A', note: 'B', badge: 'C' }), { ok: true, display: { title: 'A', note: 'B', badge: 'C' } })
    assert.equal(sanitizeDisplay({ stage: 'release' }).error.code, 'INVALID_INPUT')
    assert.equal(sanitizeDisplay({}).error.code, 'INVALID_INPUT')
    assert.equal(serializeSseFrame({ id: '7', event: 'state', data: { a: 1 } }), 'id: 7\nevent: state\ndata: {"a":1}\n\n')
    const events = [
      { id: '1', event: 'state', data: {} }, { id: '2', event: 'state', data: {} }, { id: '3', event: 'state', data: {} },
    ]
    assert.equal(replayPlanOf(events, undefined, 4).mode, 'snapshot')
    assert.deepEqual(replayPlanOf(events, '1', 4), { mode: 'replay', events: events.slice(1) })
    assert.equal(replayPlanOf(events, '0', 4).mode, 'replay', '下界 events[0].id - 1 属于有效补发')
    assert.equal(replayPlanOf([{ id: '31', event: 'state', data: {} }], '5', 32).mode, 'resync')
    assert.equal(replayPlanOf(events, '999', 4).mode, 'resync')
    assert.equal(replayPlanOf(events, 'abc', 4).mode, 'resync')
    assert.deepEqual(replayPlanOf(events, '3', 4), { mode: 'replay', events: [] })
  })
})
