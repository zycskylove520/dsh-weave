/**
 * tests/panel-hooks.test.js —— ③ 双 hook 幂等广播与 ec_panel_update 白名单。
 */
import { test, describe, after } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createWeaveFixture } from './weave-fixture.js'
import EcGate, { statePathOf } from '../src/host/gate-service.js'
import { registerPanelHooks } from '../src/host/panel-hooks.js'
import { subscribeSession } from '../src/host/panel-store.js'

const roots = []
const freshRoot = () => {
  const r = mkdtempSync(join(tmpdir(), 'ec-panel-hooks-'))
  roots.push(r)
  return r
}
after(() => { for (const r of roots) { try { rmSync(r, { recursive: true, force: true }) } catch { /* ignore */ } } })

function hookCtx() {
  const listeners = new Map()
  return {
    listeners,
    on(event, fn) { listeners.set(event, fn) },
  }
}

async function waitIdle(store) {
  for (let i = 0; i < 4; i++) await new Promise((r) => setImmediate(r))
  await Promise.all([...store.callIds.values()].filter((p) => p && typeof p.then === 'function'))
}

describe('双 hook 幂等广播与展示白名单', () => {
  test('tools/post-execute 返回 next()、tools/result 兜底；成功写口只广播一次，失败/只读/未绑定不广播', async () => {
    const { store, gate, tools } = createWeaveFixture()
    const byName = Object.fromEntries(tools.map((t) => [t.name, t]))
    const ctx = hookCtx()
    registerPanelHooks(ctx, { store, gate })
    assert.equal(typeof ctx.listeners.get('tools/post-execute'), 'function')
    assert.equal(typeof ctx.listeners.get('tools/result'), 'function')

    const root = freshRoot()
    mkdirSync(join(root, '.ec-state'), { recursive: true })
    writeFileSync(statePathOf(root), JSON.stringify({ ...await gate.read(root), stage: 'coding' }), 'utf8')
    await byName.ec_panel_bind.execute({ projectRoot: root, sessionId: 's1' })
    subscribeSession(store, 's2', root)
    const send = []
    store.streams.set('s1', { write: (s) => send.push(['s1', s]) })
    store.streams.set('s2', { write: (s) => send.push(['s2', s]) })
    const before = store.events.length

    // 模拟写盘后两个 hook 都到达，同 callId + 同内容摘要 → 幂等
    const exec = { name: 'ec_stage', arguments: { mode: 'verify', projectRoot: root }, callId: 'call-1' }
    const state = { ...await gate.read(root), verification: { checks: [{ command: 'node --test', outputDigest: 'ok', at: 1 }] } }
    writeFileSync(statePathOf(root), JSON.stringify(state), 'utf8')
    const result = { isError: false, value: { ok: true } }
    let nextCalled = 0
    const decision = await ctx.listeners.get('tools/post-execute')(exec, result, async () => { nextCalled += 1; return 'decision' })
    assert.equal(decision, 'decision')
    assert.equal(nextCalled, 1)
    ctx.listeners.get('tools/result')(exec, result)
    await waitIdle(store)
    assert.equal(store.events.length, before + 1, '双 hook 内容摘要变化只广播一次')
    assert.equal(send.length, 2, '广播次数=subscribers 数')
    assert.equal(store.projects.get(root).state.verification.checks.length, 1)

    // 失败结果 / 只读调用 / 未绑定不触发广播
    const before2 = store.events.length
    await ctx.listeners.get('tools/post-execute')(
      { name: 'ec_stage', arguments: { mode: 'verify', projectRoot: root }, callId: 'call-2' },
      { isError: true, value: { ok: false } }, async () => 'decision',
    )
    ctx.listeners.get('tools/result')(
      { name: 'ec_stage', arguments: { mode: 'query', projectRoot: root }, callId: 'call-3' },
      { isError: false, value: { ok: true } },
    )
    ctx.listeners.get('tools/result')(
      { name: 'ec_stage', arguments: { mode: 'verify', projectRoot: freshRoot() }, callId: 'call-4' },
      { isError: false, value: { ok: true } },
    )
    await waitIdle(store)
    assert.equal(store.events.length, before2)
  })

  test('ec_panel_update 仅白名单 {title?,note?,badge?}，state.json sha256 不变，未知键拒绝，未绑定 PANEL_NOT_BOUND', async () => {
    const { tools } = createWeaveFixture()
    const byName = Object.fromEntries(tools.map((t) => [t.name, t]))
    const root = freshRoot()
    mkdirSync(join(root, '.ec-state'), { recursive: true })
    writeFileSync(statePathOf(root), JSON.stringify({ ...await new EcGate().read(root), stage: 'coding' }), 'utf8')
    const before = readFileSync(statePathOf(root), 'utf8')
    const unbound = await byName.ec_panel_update.execute({ projectRoot: root, display: { title: 'x' } })
    assert.equal(unbound.error?.code, 'PANEL_NOT_BOUND')

    await byName.ec_panel_bind.execute({ projectRoot: root, sessionId: 's1' })
    const bad = await byName.ec_panel_update.execute({ projectRoot: root, display: { stage: 'release' } })
    assert.equal(bad.ok, false)
    assert.equal(bad.error.code, 'INVALID_INPUT')
    assert.ok(bad.error.details.unknownKeys.includes('stage'))
    const empty = await byName.ec_panel_update.execute({ projectRoot: root, display: {} })
    assert.equal(empty.error?.code, 'INVALID_INPUT')

    const ok = await byName.ec_panel_update.execute({ projectRoot: root, display: { title: 'T', note: 'N', badge: 'B' } })
    assert.equal(ok.ok, true)
    assert.ok(ok.eventId)
    assert.deepEqual(ok.display, { title: 'T', note: 'N', badge: 'B' })
    assert.equal(readFileSync(statePathOf(root), 'utf8'), before)
  })
})
