/**
 * tests/panel-sse.test.js —— ④ SSE 首帧/补发/过期重同步、/subscriptions、同源 403、断连清理。
 */
import { test, describe, after } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { apply } from '../src/host/index.js'
import EcGate, { statePathOf } from '../src/host/gate-service.js'
import { registerPanelRoutes } from '../src/host/panel-routes.js'
import { createPanelStore } from '../src/host/panel-store.js'
import { replayPlanOf } from '../src/host/panel-projection.js'
import { createWeaveFixture } from './weave-fixture.js'

const roots = []
const freshRoot = () => {
  const r = mkdtempSync(join(tmpdir(), 'ec-panel-sse-'))
  roots.push(r)
  return r
}
after(() => { for (const r of roots) { try { rmSync(r, { recursive: true, force: true }) } catch { /* ignore */ } } })

function mountHandler() {
  let handler = null
  const ctx = {
    tools: { register() {} },
    webServer: { register(spec) { handler = spec.handler } },
    effect(fn) { fn() },
  }
  apply(ctx, {})
  return handler
}

function call(handler, method, path, body, headers = {}) {
  return new Promise((resolve) => {
    const req = {
      method,
      url: path,
      headers: { host: '127.0.0.1:52836', ...headers },
      socket: { remoteAddress: '127.0.0.1' },
      on(event, fn) {
        if (event === 'data' && body !== undefined) queueMicrotask(() => fn(Buffer.from(JSON.stringify(body))))
        if (event === 'end') queueMicrotask(() => fn())
      },
      destroy() {},
    }
    let status = 200
    const res = {
      writeHead(code) { status = code },
      end(text) { resolve({ status, json: JSON.parse(String(text)) }) },
    }
    handler(req, res)
  })
}

function openStream(handler, path, headers = {}) {
  const chunks = []
  const closers = []
  const req = {
    method: 'GET',
    url: path,
    headers: { host: '127.0.0.1:52836', ...headers },
    socket: { remoteAddress: '127.0.0.1' },
    on(event, fn) { if (event === 'close') closers.push(fn) },
  }
  let status = 0
  const res = {
    writeHead(code, h) { status = code; res.headers = h },
    flushHeaders() {},
    write(text) { chunks.push(String(text)) },
    end() {},
  }
  return new Promise((resolve) => {
    Promise.resolve(handler(req, res)).then(() => setTimeout(() => resolve({
      status, headers: res.headers, chunks,
      close() { for (const fn of closers) fn() },
    }), 10))
  })
}

describe('SSE 与内存订阅管理', () => {
  test('缺 session 400；异源 403；首帧 snapshot + 多卡 + Last-Event-ID 补发/过期重同步 + 断连清理', async () => {
    const handler = mountHandler()
    const bad = await call(handler, 'GET', '/api/weave/stream')
    assert.equal(bad.status, 400)
    const cross = await call(handler, 'GET', '/api/weave/snapshot', undefined, { host: 'evil.example', origin: 'http://evil.example' })
    assert.equal(cross.status, 403)

    const r1 = freshRoot()
    const r2 = freshRoot()
    const gate = new EcGate()
    for (const r of [r1, r2]) {
      mkdirSync(join(r, '.ec-state'), { recursive: true })
      writeFileSync(statePathOf(r), JSON.stringify({ ...await gate.read(r), stage: 'coding' }), 'utf8')
    }
    const b1 = await call(handler, 'POST', '/api/weave/bind', { projectRoot: r1, sessionId: 's1' })
    const b2 = await call(handler, 'POST', '/api/weave/bind', { projectRoot: r2, sessionId: 's1' })
    assert.equal(b1.status, 200)
    assert.equal(b2.status, 200)

    const stream = await openStream(handler, '/api/weave/stream?session=s1')
    assert.equal(stream.status, 200)
    assert.match(stream.headers['content-type'], /text\/event-stream/)
    const frames = stream.chunks.join('').split('\n\n').filter(Boolean)
    assert.ok(frames.some((f) => /event: snapshot/.test(f)))
    const first = frames.find((f) => /event: snapshot/.test(f))
    const data = JSON.parse(first.split('\n').find((l) => l.startsWith('data: ')).slice(6))
    assert.equal(data.cards.length, 2)
    assert.equal(data.cards.every((c) => c.stateFileExists === true), true)

    const replay = await openStream(handler, '/api/weave/stream?session=s1', { 'last-event-id': '1' })
    assert.ok(replay.chunks.join('').includes('id: ') || replay.chunks.join('').includes(': replay-complete'))
    const stale = await openStream(handler, '/api/weave/stream?session=s1', { 'last-event-id': '999999' })
    assert.ok(stale.chunks.join('').includes('event: snapshot'), '过期 ID 应全量 snapshot 重同步')

    const subs = await call(handler, 'GET', '/api/weave/subscriptions?session=s1')
    assert.deepEqual(subs.json.projectRoots.sort(), [r1, r2].sort())
    const unsub = await call(handler, 'POST', '/api/weave/subscriptions', {
      sessionId: 's1', action: 'unsubscribe', projectRoot: r2,
    })
    assert.deepEqual(unsub.json.projectRoots, [r1])
    // 三个同 sid 流依次覆盖，按 S1 代际校验只有末尾活跃流关闭时清理活跃流；显式订阅保留。
    stale.close()
    replay.close()
    stream.close()
    const afterClose = await call(handler, 'GET', '/api/weave/subscriptions?session=s1')
    assert.deepEqual(afterClose.json.projectRoots, [r1], '断连后仅清流，未取消的订阅保留')
    const cwdState = join(process.cwd(), '.ec-state')
    assert.equal(existsSync(cwdState) && readdirSync(cwdState).includes('session-roots.json'), false)
  })

  test('GET /workspace 仅返回 workspace 提示，不含 active-root/session-root/autoBoundSession', async () => {
    const handler = mountHandler()
    const r = await call(handler, 'GET', '/api/weave/workspace?session=s1')
    assert.equal(r.status, 200)
    assert.equal(r.json.session, 's1')
    assert.equal('sessionRoot' in r.json, false)
    assert.equal('autoBoundSession' in r.json, false)
    assert.equal('activeRoot' in r.json, false)
  })

  test('POST /action 写分支过 PANEL_NOT_BOUND；GET /snapshot 未绑定不写盘', async () => {
    const handler = mountHandler()
    const root = freshRoot()
    const r = await call(handler, 'POST', '/api/weave/action', {
      projectRoot: root, kind: 'gate', gate: 'G1', decisionBasis: 'PRD',
    })
    assert.equal(r.status, 400)
    assert.equal(r.json.error.code, 'PANEL_NOT_BOUND')
    const snap = await call(handler, 'GET', `/api/weave/snapshot?projectRoot=${encodeURIComponent(root)}`)
    assert.equal(snap.status, 400)
    assert.equal(snap.json.error.code, 'PANEL_NOT_BOUND')
    assert.equal(existsSync(statePathOf(root)), false)
  })

  test('GET /snapshot 强制重拉刷新内存；POST /subscriptions 订阅未绑定根返回 PANEL_NOT_BOUND', async () => {
    const handler = mountHandler()
    const root = freshRoot()
    const gate = new EcGate()
    mkdirSync(join(root, '.ec-state'), { recursive: true })
    writeFileSync(statePathOf(root), JSON.stringify({ ...await gate.read(root), stage: 'coding' }), 'utf8')
    const b = await call(handler, 'POST', '/api/weave/bind', { projectRoot: root, sessionId: 's1' })
    assert.equal(b.status, 200)
    writeFileSync(statePathOf(root), JSON.stringify({ ...await gate.read(root), stage: 'testing' }), 'utf8')
    const snap = await call(handler, 'GET', `/api/weave/snapshot?projectRoot=${encodeURIComponent(root)}`)
    assert.equal(snap.status, 200)
    assert.equal(snap.json.cards[0].state.stage, 'testing')
    const bad = await call(handler, 'POST', '/api/weave/subscriptions', {
      sessionId: 's1', action: 'subscribe', projectRoot: freshRoot(),
    })
    assert.equal(bad.status, 400)
    assert.equal(bad.json.error.code, 'PANEL_NOT_BOUND')
  })
})

/** 直接挂载真实 panel-routes（暴露 store 供代际/ring buffer 断言）。 */
function mountPanel() {
  let handler = null
  const store = createPanelStore()
  const gate = new EcGate()
  const ctx = {
    webServer: { register(spec) { handler = spec.handler } },
    effect(fn) { fn() },
  }
  registerPanelRoutes(ctx, { store, gate, sameOriginOk: () => true, fenceReject: () => false })
  return { handler, store }
}

/** 支持 raw body 与 destroy 观测的 HTTP 调用桩。 */
function callEx(handler, method, path, body, headers = {}) {
  return new Promise((resolve) => {
    let destroyed = false
    const req = {
      method,
      url: path,
      headers: { host: '127.0.0.1:52836', ...headers },
      socket: { remoteAddress: '127.0.0.1' },
      on(event, fn) {
        if (event === 'data' && body !== undefined) {
          const text = typeof body === 'string' ? body : JSON.stringify(body)
          queueMicrotask(() => {
            const buf = Buffer.from(text)
            for (let i = 0; i < buf.length; i += 65536) fn(buf.subarray(i, i + 65536))
          })
        }
        if (event === 'end') queueMicrotask(() => fn())
      },
      destroy() { destroyed = true },
    }
    let status = 200
    const res = {
      writeHead(code, h) { status = code; res.headers = h },
      end(text) {
        let json = null
        try { json = JSON.parse(String(text)) } catch { /* ignore */ }
        resolve({ status, json, destroyed })
      },
    }
    handler(req, res)
  })
}

/** 暴露 res/req、res.error 与背压开关的 SSE 连接桩。 */
function openStreamEx(handler, path, headers = {}, opts = {}) {
  const chunks = []
  const closers = []
  const errorHandlers = []
  const req = {
    method: 'GET',
    url: path,
    headers: { host: '127.0.0.1:52836', ...headers },
    socket: { remoteAddress: '127.0.0.1' },
    on(event, fn) { if (event === 'close') closers.push(fn) },
  }
  let status = 0
  const res = {
    writeHead(code, h) { status = code; res.headers = h },
    flushHeaders() {},
    write(text) { chunks.push(String(text)); return opts.backpressure ? false : true },
    end() {},
    on(event, fn) { if (event === 'error') errorHandlers.push(fn) },
  }
  return new Promise((resolve) => {
    Promise.resolve(handler(req, res)).then(() => setTimeout(() => resolve({
      status, headers: res.headers, chunks, res, req,
      close() { for (const fn of closers) fn() },
      error(e) { for (const fn of errorHandlers) fn(e) },
    }), 10))
  })
}

function framesOf(text) {
  return String(text).split('\n\n').filter(Boolean).map((block) => {
    let id = null
    let event = null
    let data = null
    for (const line of block.split('\n')) {
      if (line.startsWith('id: ')) id = line.slice(4)
      else if (line.startsWith('event: ')) event = line.slice(7)
      else if (line.startsWith('data: ')) data = JSON.parse(line.slice(6))
    }
    return { id, event, data, comment: block.startsWith(':') }
  })
}

async function initSseRoot(stage = 'coding') {
  const r = freshRoot()
  const gate = new EcGate()
  mkdirSync(join(r, '.ec-state'), { recursive: true })
  writeFileSync(statePathOf(r), JSON.stringify({ ...await gate.read(r), stage }), 'utf8')
  return r
}

describe('多会话 SSE 隔离与健壮性（AUD-M3/M2/S1/S9/AUD-S14）', () => {
  test('AUD-M3 replayPlanOf 第 4 参数按 session 与 subscribedRoots 过滤，3 参保持兼容', () => {
    const events = [
      { id: '1', event: 'snapshot', projectRoot: null, session: 'sA', data: {} },
      { id: '2', event: 'subscribed', projectRoot: null, session: 'sB', data: {} },
      { id: '3', event: 'state', projectRoot: 'R1', session: null, data: {} },
      { id: '4', event: 'state', projectRoot: 'R2', session: null, data: {} },
      { id: '5', event: 'snapshot', projectRoot: null, session: 'sA', data: {} },
    ]
    const plan = replayPlanOf(events, '1', 6, { sessionId: 'sA', subscribedRoots: new Set(['R1']) })
    assert.deepEqual(plan.events.map((e) => e.id), ['3', '5'])
    assert.deepEqual(replayPlanOf(events, '1', 6).events.map((e) => e.id), ['2', '3', '4', '5'], '3 参兼容不过滤')
    assert.equal(replayPlanOf(events, '999', 6, { sessionId: 'sA', subscribedRoots: new Set(['R1']) }).mode, 'resync')
  })

  test('AUD-M3 双会话同订阅 R：sA 取消订阅的 subscribed 帧只发给 sA，不广播给 sB', async () => {
    const { handler } = mountPanel()
    const r = await initSseRoot()
    assert.equal((await callEx(handler, 'POST', '/api/weave/bind', { projectRoot: r, sessionId: 'sA' })).status, 200)
    assert.equal((await callEx(handler, 'POST', '/api/weave/bind', { projectRoot: r, sessionId: 'sB' })).status, 200)
    const sA = await openStreamEx(handler, '/api/weave/stream?session=sA')
    const sB = await openStreamEx(handler, '/api/weave/stream?session=sB')
    sA.chunks.length = 0
    sB.chunks.length = 0
    const unsub = await callEx(handler, 'POST', '/api/weave/subscriptions', {
      sessionId: 'sA', action: 'unsubscribe', projectRoot: r,
    })
    assert.equal(unsub.status, 200)
    const framesA = framesOf(sA.chunks.join(''))
    const framesB = framesOf(sB.chunks.join(''))
    const subA = framesA.find((f) => f.event === 'subscribed')
    assert.ok(subA, 'sA 活跃流应收到 subscribed 帧')
    assert.equal(subA.data.session, 'sA')
    assert.deepEqual(subA.data.projectRoots, [])
    assert.equal(framesB.filter((f) => f.event === 'subscribed').length, 0, 'sB 不得收到 sA 的取消订阅帧')
    assert.equal(framesB.length, 0)
    sA.close()
    sB.close()
  })

  test('AUD-M3 sA 重连带 Last-Event-ID 不补发 sB 的 snapshot/subscribed 会话级事件', async () => {
    const { handler, store } = mountPanel()
    const r = await initSseRoot()
    assert.equal((await callEx(handler, 'POST', '/api/weave/bind', { projectRoot: r, sessionId: 'sA' })).status, 200)
    assert.equal((await callEx(handler, 'POST', '/api/weave/bind', { projectRoot: r, sessionId: 'sB' })).status, 200)
    const sA = await openStreamEx(handler, '/api/weave/stream?session=sA')
    const baseline = store.nextEventId - 1
    const sB = await openStreamEx(handler, '/api/weave/stream?session=sB')
    assert.equal((await callEx(handler, 'POST', '/api/weave/subscriptions', {
      sessionId: 'sB', action: 'unsubscribe', projectRoot: r,
    })).status, 200)
    sA.close()
    const replay = await openStreamEx(handler, '/api/weave/stream?session=sA', {
      'last-event-id': `${store.generation}:${baseline}`,
    })
    const frames = framesOf(replay.chunks.join(''))
    assert.equal(frames.some((f) => f.data?.session === 'sB'), false, '不得补发 sB 的 snapshot/subscribed 事件')
    assert.equal(frames.some((f) => f.comment), true, '无可补发事件时发 : replay-complete')
    sB.close()
    replay.close()
  })

  test('AUD-M3 过期 Last-Event-ID 全量 snapshot 只含本会话订阅卡片且 ID 对齐 ring buffer', async () => {
    const { handler, store } = mountPanel()
    const rA1 = await initSseRoot()
    const rA2 = await initSseRoot()
    const rB = await initSseRoot()
    assert.equal((await callEx(handler, 'POST', '/api/weave/bind', { projectRoot: rA1, sessionId: 'sA' })).status, 200)
    assert.equal((await callEx(handler, 'POST', '/api/weave/bind', { projectRoot: rA2, sessionId: 'sA' })).status, 200)
    assert.equal((await callEx(handler, 'POST', '/api/weave/bind', { projectRoot: rB, sessionId: 'sB' })).status, 200)
    const stale = await openStreamEx(handler, '/api/weave/stream?session=sA', { 'last-event-id': '999999' })
    const snap = framesOf(stale.chunks.join('')).find((f) => f.event === 'snapshot')
    assert.ok(snap, '过期 ID 应全量 snapshot 重同步')
    assert.equal(snap.data.session, 'sA')
    assert.deepEqual(snap.data.cards.map((c) => c.projectRoot).sort(), [rA1, rA2].sort())
    assert.equal(snap.data.cards.some((c) => c.projectRoot === rB), false)
    assert.equal(Number(snap.id.split(':').pop()), store.nextEventId - 1, 'snapshot 事件 ID 与 ring buffer 对齐')
    stale.close()
  })

  test('S1 同 sid 新流覆盖旧流，关闭旧流不删新流与订阅；res.error 与背压告警', async () => {
    const { handler, store } = mountPanel()
    const r = await initSseRoot()
    assert.equal((await callEx(handler, 'POST', '/api/weave/bind', { projectRoot: r, sessionId: 'sA' })).status, 200)
    const old = await openStreamEx(handler, '/api/weave/stream?session=sA')
    const fresh = await openStreamEx(handler, '/api/weave/stream?session=sA', {}, { backpressure: true })
    assert.equal(store.streams.get('sA'), fresh.res)
    assert.ok(store.warnings.some((w) => w.includes('背压')), 'res.write 返回 false 时记录告警')
    old.close()
    assert.equal(store.streams.get('sA'), fresh.res, '旧流关闭不得清理新流')
    assert.deepEqual([...(store.subscriptions.get('sA') || [])], [r])
    fresh.error(new Error('boom'))
    assert.equal(store.streams.has('sA'), false, 'res error 应清理该 sid')
    assert.equal(store.subscriptions.has('sA'), true, 'res.error 仅清流，显式订阅保留')
  })

  test('S9/AUD-N2 超 1MB 请求体返回 413 且不再 destroy 后继续 sendJson', async () => {
    const { handler } = mountPanel()
    const r = await initSseRoot()
    const big = { projectRoot: r, sessionId: 'sA', padding: 'x'.repeat(1_000_050) }
    const b = await callEx(handler, 'POST', '/api/weave/bind', big)
    assert.equal(b.status, 413)
    assert.equal(b.json.ok, false)
    assert.equal(b.destroyed, false)
    const bs = await callEx(handler, 'POST', '/api/weave/subscriptions', big)
    assert.equal(bs.status, 413)
    const ba = await callEx(handler, 'POST', '/api/weave/action', big)
    assert.equal(ba.status, 413)
  })

  test('AUD-M2 无 sid 重复绑定不广播空 snapshot；GET /snapshot?session= 只返回本会话卡片且不发事件', async () => {
    const { handler, store } = mountPanel()
    const r = await initSseRoot()
    const rOther = await initSseRoot()
    assert.equal((await callEx(handler, 'POST', '/api/weave/bind', { projectRoot: r, sessionId: 'sA' })).status, 200)
    assert.equal((await callEx(handler, 'POST', '/api/weave/bind', { projectRoot: rOther, sessionId: 'sB' })).status, 200)
    const sA = await openStreamEx(handler, '/api/weave/stream?session=sA')
    const eventsBefore = store.events.length
    sA.chunks.length = 0
    const rebind = await callEx(handler, 'POST', '/api/weave/bind', { projectRoot: r })
    assert.equal(rebind.status, 200)
    assert.equal(framesOf(sA.chunks.join('')).length, 0, '无 sid 绑定不得广播空 snapshot 清空面板')
    const snap = await callEx(handler, 'GET', '/api/weave/snapshot?session=sA')
    assert.equal(snap.status, 200)
    assert.deepEqual(snap.json.cards.map((c) => c.projectRoot), [r])
    assert.equal(store.events.length, eventsBefore, 'GET /snapshot?session= 不产生广播事件')
    sA.close()
  })

  test('AUD-S14 POST /action kind=reject 记录 GATE-LOG 拦住', async () => {
    const { handler } = mountPanel()
    const r = await initSseRoot()
    assert.equal((await callEx(handler, 'POST', '/api/weave/bind', { projectRoot: r, sessionId: 'sA' })).status, 200)
    const rej = await callEx(handler, 'POST', '/api/weave/action', {
      projectRoot: r, kind: 'reject', gate: 'G2', missing: '缺 ADR', disposition: '退回架构岗',
    })
    assert.equal(rej.status, 200)
    assert.equal(rej.json.decision, 'reject')
    const log = readFileSync(join(r, '.project_memory', 'tmp', 'GATE-LOG.md'), 'utf8')
    const line = log.trim().split('\n').map((l) => JSON.parse(l))
      .find((rec) => rec.outcome === '拦住' && rec.gate === 'G2')
    assert.ok(line, 'GATE-LOG 应有 G2 拦住记录')
    assert.equal(line.missing, '缺 ADR')
    assert.equal(line.disposition, '退回架构岗')
    assert.ok(line.stage)
  })
})
