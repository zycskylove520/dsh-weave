/**
 * tests/panel-reconnect.test.js —— F-01/F-02/F-03 回归：
 * SSE 断线重连订阅重建（action:'set'）、活跃流保持与 subscribed 广播、增量 state 事件刷新派生字段。
 */
import { test, describe, after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runInNewContext } from 'node:vm'
import { apply } from '../src/host/index.js'
import EcGate, { statePathOf } from '../src/host/gate-service.js'
import { pendingConfirmOf } from '../src/host/panel-projection.js'

const root = new URL('..', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')
const roots = []
const freshRoot = () => {
  const r = mkdtempSync(join(tmpdir(), 'ec-panel-reconnect-'))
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

function openLiveStream(handler, path, headers = {}) {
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

function parseSseFrames(text) {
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

async function waitFor(predicate, label, timeoutMs = 3000) {
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    if (await predicate()) return
    await new Promise((r) => setTimeout(r, 10))
  }
  assert.fail(`超时等待：${label}`)
}

/**
 * React 19 useSyncExternalStore 语义的最小 hook runner：
 * 订阅回调触发时仅当 Object.is(prevSnapshot, nextSnapshot) === false 才重渲染。
 */
function createReact19(state) {
  const hooks = []
  let cursor = 0
  const notify = () => {
    state.renderCount++
    if (state.component) {
      cursor = 0
      state.tree = state.component(state.props)
    }
  }
  return {
    createElement: (type, props, ...children) => ({ type, props, children }),
    useState(init) {
      const i = cursor++
      if (!(i in hooks)) hooks[i] = typeof init === 'function' ? init() : init
      return [hooks[i], (v) => {
        hooks[i] = typeof v === 'function' ? v(hooks[i]) : v
        notify()
      }]
    },
    useCallback(fn, deps) {
      const i = cursor++
      const prev = hooks[i]
      if (!prev || !deps || prev.deps.length !== deps.length || deps.some((d, j) => !Object.is(d, prev.deps[j]))) {
        hooks[i] = { fn, deps }
      }
      return hooks[i].fn
    },
    useSyncExternalStore(subscribe, getSnapshot) {
      const i = cursor++
      const snap = getSnapshot()
      const listener = () => {
        const next = getSnapshot()
        if (!Object.is(rec.snap, next)) {
          rec.snap = next
          notify()
        }
      }
      let rec = hooks[i]
      if (!rec) {
        rec = { snap, subscribe, unsub: subscribe(listener) }
        hooks[i] = rec
      } else {
        if (rec.subscribe !== subscribe) {
          rec.unsub?.()
          rec.subscribe = subscribe
          rec.unsub = subscribe(listener)
        }
        rec.snap = snap
      }
      return snap
    },
    _beginRender() { cursor = 0 },
  }
}

/** 在 Node VM 中挂载真实 src/client/index.js，EventSource/fetch 接到真实 host handler。 */
function createClientHarness(handler, sessionId = 's1', options = {}) {
  const state = {
    instances: [], clientCalls: [], view: null, resubscribe: null,
    lastEventId: null, reconnectHeaders: [], mod: null,
    renderCount: 0, tree: null, component: null, props: null,
  }
  const React = createReact19(state)
  const originalUseSyncExternalStore = React.useSyncExternalStore
  React.useSyncExternalStore = function (subscribe, getSnapshot, getServerSnapshot) {
    const snap = getSnapshot()
    if (typeof snap === 'number' || (snap && typeof snap === 'object' && 'session' in snap)) {
      state.resubscribe = subscribe
    }
    return originalUseSyncExternalStore(subscribe, getSnapshot, getServerSnapshot)
  }
  class TrackedMap extends Map {
    set(k, v) {
      if (typeof k === 'string' && v && 'subscribers' in v) state.view = v
      return super.set(k, v)
    }
    delete(k) {
      if (k === state.view?.session) state.view = null
      return super.delete(k)
    }
  }
  class FakeEventSource {
    constructor(url) {
      this.url = url
      this.listeners = new Map()
      this.onopen = null
      this.onerror = null
      this.stream = null
      this.dispatched = 0
      this.buffer = ''
      state.instances.push(this)
      const headers = state.lastEventId ? { 'last-event-id': String(state.lastEventId) } : {}
      state.reconnectHeaders.push(headers)
      openLiveStream(handler, url, headers).then((stream) => {
        this.stream = stream
        this.onopen?.()
        this.pump()
      })
    }
    /** 把 host 写入的 SSE 帧按块投递给真实 client 监听器（模拟浏览器 EventSource 增量收帧）。 */
    pump() {
      if (!this.stream) return
      const text = this.stream.chunks.join('').slice(this.dispatched)
      if (!text) return
      this.dispatched += text.length
      this.buffer += text
      let idx
      while ((idx = this.buffer.indexOf('\n\n')) >= 0) {
        const block = this.buffer.slice(0, idx)
        this.buffer = this.buffer.slice(idx + 2)
        const frame = parseSseFrames(block)[0]
        if (!frame) continue
        if (frame.id) state.lastEventId = frame.id
        if (!frame.event) continue
        for (const fn of this.listeners.get(frame.event) || []) {
          fn({ data: JSON.stringify(frame.data) })
        }
      }
    }
    addEventListener(type, fn) {
      if (!this.listeners.has(type)) this.listeners.set(type, [])
      this.listeners.get(type).push(fn)
    }
    close() { this.closed = true; this.stream?.close() }
  }
  const fakeFetch = async (path, options = {}) => {
    const body = options.body ? JSON.parse(options.body) : undefined
    state.clientCalls.push({ path, method: options.method || 'GET', body })
    const u = new URL(path, 'http://127.0.0.1:52836')
    const r = await call(handler, options.method || 'GET', u.pathname + u.search, body, options.headers || {})
    return { ok: r.status >= 200 && r.status < 300, json: async () => r.json }
  }
  const sandbox = {
    window: { __ModuleLoader__: { load(mod) { state.mod = mod } } },
    React, EventSource: FakeEventSource, fetch: fakeFetch,
    Map: TrackedMap, encodeURIComponent, Date, console,
  }
  runInNewContext(readFileSync(join(root, 'src', 'client', 'index.js'), 'utf8'), sandbox)
  const slots = {}
  state.mod.factory(() => React).apply({
    effect(fn) { fn() },
    sessions: options.sessions,
    slots: {
      register(spec, component) { slots[spec.name + ':' + (spec.key || spec.id)] = component; return () => {} },
      inject(name, fn) { slots['slot:' + name] = fn(); return () => {} },
    },
  })
  state.renderSlot = (name, props = {}) => {
    state.component = slots[name]
    state.props = options.useSessions ? { useSessions: options.useSessions, ...props } : props
    state.renderCount++
    React._beginRender()
    state.tree = state.component(state.props)
    return state.tree
  }
  state.renderSlot('main:weave', sessionId === undefined ? {} : { sessionId })
  setInterval(() => { for (const es of state.instances) es.pump() }, 5).unref()
  return state
}

async function initRoot(stage = 'coding') {
  const r = freshRoot()
  const gate = new EcGate()
  mkdirSync(join(r, '.ec-state'), { recursive: true })
  const state = { ...await gate.read(r), stage }
  writeFileSync(statePathOf(r), JSON.stringify(state), 'utf8')
  return { r, gate, state }
}

describe('SSE 断线重连订阅重建与增量派生字段', () => {
  test('F-01 重连探针：首连 snapshot → close → 真实 Last-Event-ID 重连 → action:set 重建订阅 → publish 新状态送达', async () => {
    const handler = mountHandler()
    const { r, gate, state: init } = await initRoot('coding')
    const b = await call(handler, 'POST', '/api/weave/bind', { projectRoot: r, sessionId: 's1' })
    assert.equal(b.status, 200)

    const hs = createClientHarness(handler)
    await waitFor(() => hs.view?.cards?.length === 1 && hs.instances[0]?.stream, '首连 snapshot')
    const firstFrames = parseSseFrames(hs.instances[0].stream.chunks.join(''))
    assert.equal(firstFrames[0].event, 'snapshot')
    assert.ok(hs.lastEventId, '首连应分配真实事件 ID')
    assert.equal(hs.lastEventId, firstFrames.at(-1).id)

    hs.instances[0].close()
    const subsAfterClose = await call(handler, 'GET', '/api/weave/subscriptions?session=s1')
    assert.equal(subsAfterClose.json.projectRoots.length, 1, 'SSE 断连只清活跃流，显式订阅保留（切会话回来可直接恢复面板）')

    // 浏览器 EventSource 自动携带 Last-Event-ID 重连
    hs.view.es = null
    hs.resubscribe(() => {})
    await waitFor(() => hs.instances.length === 2 && hs.instances[1].stream, '带 Last-Event-ID 重连')
    assert.equal(hs.reconnectHeaders[1]['last-event-id'], hs.lastEventId, '重连携带真实 Last-Event-ID')
    const reconnectFrames = parseSseFrames(hs.instances[1].stream.chunks.join(''))
    assert.ok(reconnectFrames.some((f) => f.event === 'snapshot' || f.comment), '按序补发或 : replay-complete')

    await waitFor(() => hs.clientCalls.some((c) => c.method === 'POST' && c.path === '/api/weave/subscriptions' && c.body?.action === 'set'),
      'onopen 用内存 subscribedRoots 调 POST /subscriptions action:set 重建订阅')
    const setCall = hs.clientCalls.find((c) => c.body?.action === 'set')
    assert.deepEqual(setCall.body.projectRoots, [r])
    const subsAfterReconnect = await call(handler, 'GET', '/api/weave/subscriptions?session=s1')
    assert.ok(subsAfterReconnect.json.projectRoots.length > 0, 'SUBS_AFTER_RECONNECT>0')

    const before = hs.instances[1].stream.chunks.length
    const nextState = { ...await gate.read(r), stage: 'testing', artifacts: { ...init.artifacts, prd: true, adr: true, contract: true } }
    writeFileSync(statePathOf(r), JSON.stringify(nextState), 'utf8')
    await call(handler, 'GET', `/api/weave/snapshot?projectRoot=${encodeURIComponent(r)}`)
    await waitFor(() => hs.instances[1].stream.chunks.length > before, 'publish 新状态事件送达')
    const framesAfterPublish = parseSseFrames(hs.instances[1].stream.chunks.slice(before).join(''))
    assert.ok(framesAfterPublish.some((f) => f.event === 'state' && f.data?.state?.stage === 'testing'),
      'FRAMES_AFTER_PUBLISH >=1 且新 state 送达')
    await waitFor(() => hs.view.cards[0].state.stage === 'testing', 'client 收到新 state 并更新卡片')
  })

  test('F-01/F-03 POST /subscriptions action:set 保留活跃流并广播 subscribed 给对应工程根订阅者', async () => {
    const handler = mountHandler()
    const { r, gate, state: init } = await initRoot('coding')
    assert.equal((await call(handler, 'POST', '/api/weave/bind', { projectRoot: r, sessionId: 's1' })).status, 200)
    const stream = await openLiveStream(handler, '/api/weave/stream?session=s1')
    const set = await call(handler, 'POST', '/api/weave/subscriptions', {
      sessionId: 's1', action: 'set', projectRoots: [r],
    })
    assert.equal(set.status, 200)
    assert.deepEqual(set.json.projectRoots, [r])
    assert.ok(parseSseFrames(stream.chunks.join('')).some((f) => f.event === 'subscribed'),
      'F-03：set 分支应按 projectRoots 广播 subscribed 到活跃流')
    const before = stream.chunks.length
    writeFileSync(statePathOf(r), JSON.stringify({ ...await gate.read(r), stage: 'testing' }), 'utf8')
    await call(handler, 'GET', `/api/weave/snapshot?projectRoot=${encodeURIComponent(r)}`)
    assert.ok(parseSseFrames(stream.chunks.slice(before).join('')).some((f) => f.event === 'state'),
      'F-01：set 后活跃 SSE 流不得被清理，后续 publish 应送达')
    stream.close()
  })

  test('F-02 增量 state 事件刷新 card 派生字段，无需 ⟳ 重拉', async () => {
    const handler = mountHandler()
    const { r, gate, state: init } = await initRoot('coding')
    assert.equal((await call(handler, 'POST', '/api/weave/bind', { projectRoot: r, sessionId: 's1' })).status, 200)
    const hs = createClientHarness(handler)
    await waitFor(() => hs.view?.cards?.length === 1, '首连 snapshot')
    assert.equal(hs.view.cards[0].nextRole, 'developer')
    assert.equal(hs.view.cards[0].pendingConfirm, null)

    const newState = {
      ...await gate.read(r),
      stage: 'review',
      gateAuthority: 'user',
      gates: {
        G1: { passed: true, confirmedBy: 'controller', at: 1, evidence: 'PRD' },
        G2: { passed: true, confirmedBy: 'controller', at: 2, evidence: 'ADR' },
        G3: { passed: true, confirmedBy: 'agent', at: 3, evidence: 'TEST' },
      },
      gateCompliance: true,
      artifacts: { ...init.artifacts, prd: true, adr: true, contract: true, brief: true, findings: true },
      decisionBasis: { G1: 'PRD 拍板', G2: 'ADR 拍板' },
      plan: [
        { id: 'P1', target: 'A', ownerFiles: ['a.js'], status: 'todo' },
        { id: 'P2', target: 'B', ownerFiles: ['b.js'], status: 'todo' },
      ],
    }
    writeFileSync(statePathOf(r), JSON.stringify(newState), 'utf8')
    const snapshotsBefore = hs.clientCalls.filter((c) => c.path.startsWith('/api/weave/snapshot')).length
    // 由测试侧触发宿主 refreshFromProject（等同 hook 写口后置广播），client 不调用 ⟳
    await call(handler, 'GET', `/api/weave/snapshot?projectRoot=${encodeURIComponent(r)}`)
    await waitFor(() => hs.view.cards[0].state.stage === 'review', '增量 state 事件到达 client')
    const card = hs.view.cards[0]
    assert.equal(card.nextRole, 'reviewer')
    assert.deepEqual({ ...card.pendingConfirm }, pendingConfirmOf(newState))
    assert.equal(card.pendingConfirm?.gate, 'go-no-go')
    assert.equal(card.pendingConfirm?.by, 'user')
    assert.equal(card.mode, 'B')
    assert.deepEqual([...card.parallelRoles], ['P1', 'P2'])
    assert.equal(card.recordedDecisions.length, 2)
    assert.equal(card.gateCompliance, true)
    assert.equal(hs.clientCalls.filter((c) => c.path.startsWith('/api/weave/snapshot')).length,
      snapshotsBefore, 'client 未调用 ⟳ 重拉')
  })

  test('F-02 refreshFromProject 广播的 state 事件携带完整 card 派生字段', async () => {
    const handler = mountHandler()
    const { r, gate, state: init } = await initRoot('coding')
    assert.equal((await call(handler, 'POST', '/api/weave/bind', { projectRoot: r, sessionId: 's1' })).status, 200)
    const stream = await openLiveStream(handler, '/api/weave/stream?session=s1')
    const before = stream.chunks.length
    const nextState = {
      ...await gate.read(r),
      stage: 'testing',
      artifacts: { ...init.artifacts, prd: true, adr: true, contract: true },
      decisionBasis: { G1: 'PRD 拍板' },
    }
    writeFileSync(statePathOf(r), JSON.stringify(nextState), 'utf8')
    await call(handler, 'GET', `/api/weave/snapshot?projectRoot=${encodeURIComponent(r)}`)
    const frames = parseSseFrames(stream.chunks.slice(before).join(''))
    const stateFrame = frames.find((f) => f.event === 'state')
    assert.ok(stateFrame, '应广播增量 state 事件')
    assert.equal(stateFrame.data.card?.projectRoot, r, 'state 事件应携带完整 card')
    assert.equal(stateFrame.data.card?.nextRole, 'tester')
    assert.deepEqual(stateFrame.data.card?.pendingConfirm, pendingConfirmOf(nextState))
    stream.close()
  })

  test('M-1 React 19 Object.is 语义：真实 host 广播 state 事件触发 client 重渲染', async () => {
    const handler = mountHandler()
    const { r, gate, state: init } = await initRoot('coding')
    assert.equal((await call(handler, 'POST', '/api/weave/bind', { projectRoot: r, sessionId: 's1' })).status, 200)
    const hs = createClientHarness(handler)
    await waitFor(() => hs.view?.cards?.length === 1 && hs.view.version > 0, '首连 snapshot 触发重渲染')
    const rendersBefore = hs.renderCount
    const versionBefore = hs.view.version
    const nextState = { ...await gate.read(r), stage: 'testing', artifacts: { ...init.artifacts, prd: true, adr: true, contract: true } }
    writeFileSync(statePathOf(r), JSON.stringify(nextState), 'utf8')
    await call(handler, 'GET', `/api/weave/snapshot?projectRoot=${encodeURIComponent(r)}`)
    await waitFor(() => hs.view.cards[0].state.stage === 'testing', '增量 state 到达 client')
    assert.ok(hs.view.version > versionBefore, 'view.version 单调递增')
    assert.ok(hs.renderCount > rendersBefore, 'React 19 Object.is 比较 version 变化应触发重渲染')
  })

  test('M-2 main keyed 槽无 props.sessionId 时经 useSessions 解析活跃 sid', async () => {
    const handler = mountHandler()
    const { r } = await initRoot('coding')
    assert.equal((await call(handler, 'POST', '/api/weave/bind', { projectRoot: r, sessionId: 's1' })).status, 200)
    const useSessions = (selector) => selector({ byId: { s1: { id: 's1', retainedBy: { mainView: 1 } } } })
    const hs = createClientHarness(handler, undefined, { useSessions })
    await waitFor(() => hs.view?.cards?.length === 1, '经 useSessions 解析 sid 并收到首帧 snapshot')
    assert.equal(hs.view.session, 's1')
    assert.ok(hs.instances[0].url.endsWith('session=s1'), `EventSource URL 应含 s1，实际 ${hs.instances[0].url}`)
  })

  test('S1 会话销毁立即关闭 EventSource 并删除会话视图', async () => {
    const handler = mountHandler()
    const { r } = await initRoot('coding')
    assert.equal((await call(handler, 'POST', '/api/weave/bind', { projectRoot: r, sessionId: 's1' })).status, 200)
    const listeners = new Set()
    const sessionList = {
      snapshot: { byId: { s1: { id: 's1', retainedBy: { mainView: 1 } } } },
      getSnapshot() { return this.snapshot },
      subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn) },
    }
    const hs = createClientHarness(handler, 's1', { sessions: { list: sessionList } })
    await waitFor(() => hs.view?.cards?.length === 1, '首连 snapshot')
    const es = hs.instances[0]
    sessionList.snapshot = { byId: {} }
    for (const fn of listeners) fn(sessionList.snapshot)
    assert.equal(es.closed, true, '会话销毁应立即 close EventSource')
    assert.equal(hs.view, null, '会话销毁应立即从 sessionViews 删除')
  })
})
