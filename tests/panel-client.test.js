/**
 * tests/panel-client.test.js —— ⑤ Client SSE 契约静态断言（与并行 client 单元对齐）。
 */
import { test, describe } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { runInNewContext } from 'node:vm'

const root = new URL('..', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')
const clientFile = join(root, 'src', 'client', 'index.js')
const client = readFileSync(clientFile, 'utf8')
const zh = readFileSync(join(root, 'locale', 'zh.json'), 'utf8')
const en = readFileSync(join(root, 'locale', 'en.json'), 'utf8')

describe('Client SSE 契约与旧概念零残留', () => {
  test('按 sessionId 订阅 EventSource，支持多卡渲染、⌖ 订阅/取消、⟳ 重拉', () => {
    assert.match(client, /EventSource/)
    assert.match(client, /\/api\/weave\/stream\?session=/)
    assert.match(client, /cards/)
    assert.match(client, /subscriptions/)
    assert.match(client, /snapshot/)
  })

  test('零命中旧机制符号与旧主动轮询', () => {
    for (const banned of ['active-root', 'session-roots', 'confirmedRoot', 'autoBoundSession', 'boundRoots', 'activeRootHint', '/ec use', '/ec which', 'GET /state', '/api/weave/state']) {
      assert.equal(client.includes(banned), false, `src/client/index.js 命中旧概念 ${banned}`)
    }
  })

  test('controller 授权不弹顶栏人工确认浮层', () => {
    assert.match(client, /EcConfirmCard/)
    assert.match(client, /by\s*!==\s*'user'|by\s*===\s*'user'/)
  })

  test('locale 展平后与内联 DICT 逐键逐值一致且 node --check 通过', () => {
    const flatten = (obj, prefix = '') => Object.entries(obj).flatMap(([k, v]) => {
      const key = prefix ? `${prefix}.${k}` : k
      return v && typeof v === 'object' && !Array.isArray(v) ? flatten(v, key) : [[key, v]]
    })
    const zhFlat = Object.fromEntries(flatten(JSON.parse(zh)))
    const enFlat = Object.fromEntries(flatten(JSON.parse(en)))
    assert.deepEqual(Object.keys(enFlat).sort(), Object.keys(zhFlat).sort())
    const m = client.match(/const DICT = (\{[\s\S]*?\n    \})/)
    assert.ok(m, '缺内联 DICT')
    const dict = runInNewContext(`(${m[1]})`)
    for (const [locale, flat] of [['zh', zhFlat], ['en', enFlat]]) {
      const inline = dict[locale]
      assert.deepEqual(Object.keys(inline).sort(), Object.keys(flat).sort(), `${locale} 键集合不一致`)
      for (const k of Object.keys(flat)) assert.equal(inline[k], flat[k], `${locale}.${k} 文案不一致`)
    }
    for (const key of Object.keys(zhFlat)) {
      assert.deepEqual([...zhFlat[key].matchAll(/\{(\w+)\}/g)].map((x) => x[1]).sort(),
        [...enFlat[key].matchAll(/\{(\w+)\}/g)].map((x) => x[1]).sort(), `占位符不一致：${key}`)
    }
    execFileSync(process.execPath, ['--check', clientFile], { stdio: 'pipe' })
  })
})

/**
 * React 19 useSyncExternalStore 语义的最小 hook runner：
 * 订阅回调触发时，仅当 Object.is(prevSnapshot, nextSnapshot) === false 才重渲染。
 * 这精确复现 M-1：getSnapshot 返回同一可变 view 引用时组件永不重渲染。
 */
function makeReact19(state) {
  let hooks = []
  let cursor = 0
  const notify = () => {
    state.renders++
    state.render()
  }
  const React = {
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
      const rec = hooks[i] || { snap, subscribe: null, unsub: null }
      if (hooks[i]) {
        if (rec.subscribe !== subscribe) {
          rec.unsub?.()
          rec.subscribe = subscribe
          rec.unsub = subscribe(listener)
        }
        rec.snap = snap
      } else {
        rec.subscribe = subscribe
        rec.unsub = subscribe(listener)
        hooks[i] = rec
      }
      return snap
    },
    _beginRender() { cursor = 0 },
  }
  return React
}

function findVNodes(node, pred, out = []) {
  if (node == null || typeof node !== 'object') return out
  if (Array.isArray(node)) { for (const n of node) findVNodes(n, pred, out); return out }
  if (pred(node)) out.push(node)
  if (node.children) findVNodes(node.children, pred, out)
  if (node.props && typeof node.props === 'object') {
    for (const [k, v] of Object.entries(node.props)) {
      if (k !== 'style' && typeof v === 'object') findVNodes(v, pred, out)
    }
  }
  return out
}

/** 在 Node VM 中挂载真实 src/client/index.js；可控制 EventSource/fetch/定时器，并捕获 sessionViews。 */
function loadClient({ EventSourceCtor, fetchImpl, useSessions, localeSeat } = {}) {
  const state = {
    mod: null, slots: {}, renders: 0, lastTree: null, view: null,
    sessionSubscribe: null, component: null, props: null,
    timers: new Map(), timerSeq: 0, now: 0,
    wrapCache: new WeakMap(),
    render() {
      if (!state.component) return
      state.React._beginRender()
      state.lastTree = state.component(state.props)
    },
    advance(ms) {
      state.now += ms
      for (const [id, t] of [...state.timers]) {
        if (t.at <= state.now) { state.timers.delete(id); t.fn() }
      }
    },
  }
  const React = makeReact19(state)
  state.React = React
  // 捕获 client 内部 sessionViews Map（不修改生产代码，不加测试钩子）。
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
  const originalUseSyncExternalStore = React.useSyncExternalStore
  React.useSyncExternalStore = function (subscribe, getSnapshot, getServerSnapshot) {
    const snap = getSnapshot()
    if (typeof snap === 'number' || (snap && typeof snap === 'object' && 'session' in snap)) {
      state.sessionSubscribe = subscribe
      let wrapped = state.wrapCache.get(subscribe)
      if (!wrapped) {
        wrapped = (fn) => {
          const unsub = subscribe(fn)
          state.sessionUnsub = unsub
          return unsub
        }
        state.wrapCache.set(subscribe, wrapped)
      }
      return originalUseSyncExternalStore(wrapped, getSnapshot, getServerSnapshot)
    }
    return originalUseSyncExternalStore(subscribe, getSnapshot, getServerSnapshot)
  }
  const sandbox = {
    window: { __ModuleLoader__: { load(mod) { state.mod = mod } } },
    React, EventSource: EventSourceCtor, fetch: fetchImpl,
    Map: TrackedMap, setTimeout: (fn, ms) => {
      const id = ++state.timerSeq
      state.timers.set(id, { fn, at: state.now + (ms || 0) })
      return id
    },
    clearTimeout: (id) => state.timers.delete(id),
    encodeURIComponent, Date, console,
  }
  runInNewContext(readFileSync(clientFile, 'utf8'), sandbox)
  state.mod.factory(() => React).apply({
    effect(fn) { fn() },
    slots: {
      register(spec, component) {
        state.slots[spec.name + ':' + (spec.key || spec.id)] = component
        return () => {}
      },
      inject(name, fn) { state.slots['slot:' + name] = fn(); return () => {} },
    },
    locale: localeSeat,
  })
  state.renderSlot = (name, props = {}) => {
    state.component = state.slots[name]
    state.props = { useSessions, ...props }
    state.render()
    return state.lastTree
  }
  state.subscribeSession = (fn) => state.sessionSubscribe(fn)
  state.unsubscribeSession = () => state.sessionUnsub
  state.hasTrackedView = () => state.view !== null
  return state
}

function fakeFetch(handler = () => ({ ok: true, cards: [], workspace: null })) {
  return async (path, options = {}) => {
    const result = await handler(path, options)
    return { ok: result.ok !== false, json: async () => result }
  }
}

class FakeEventSource {
  constructor(url) {
    this.url = url
    this.listeners = new Map()
    this.onopen = null
    this.onerror = null
    this.closed = false
  }
  addEventListener(type, fn) {
    if (!this.listeners.has(type)) this.listeners.set(type, [])
    this.listeners.get(type).push(fn)
  }
  emit(event, data) {
    if (event === 'open') { this.onopen?.(); return }
    for (const fn of this.listeners.get(event) || []) fn({ data: JSON.stringify(data) })
  }
  close() { this.closed = true }
}

describe('M-1..M-4 与 should 项真实语义回归', () => {
  test('M-1 SSE snapshot/state 事件后 React 19 Object.is 快照语义触发重渲染', () => {
    const es = new FakeEventSource('/api/weave/stream?session=s1')
    const st = loadClient({ EventSourceCtor: class extends FakeEventSource { constructor(url) { super(url); es.instance = this } } })
    st.renderSlot('main:weave', { sessionId: 's1' })
    const beforeSnapshot = st.renders
    es.instance.emit('snapshot', { type: 'snapshot', session: 's1', cards: [{ projectRoot: 'R', state: { stage: 'coding' } }] })
    assert.ok(st.renders > beforeSnapshot, 'snapshot 事件应触发 React 19 重渲染')
    const beforeState = st.renders
    es.instance.emit('state', { type: 'state', projectRoot: 'R', state: { stage: 'testing' } })
    assert.ok(st.renders > beforeState, 'state 事件应触发 React 19 重渲染（不得永久 loading）')
    assert.equal(st.view.cards[0].state.stage, 'testing')
    assert.ok(st.view.version > 0, 'view.version 单调递增供 getSnapshot 比较')
  })

  test('M-2 main keyed 槽无 props.sessionId 时经 useSessions 解析活跃 sid', () => {
    const sources = []
    const useSessions = (sel) => sel({ byId: { s7: { id: 's7', retainedBy: { mainView: 1 } } } })
    const st = loadClient({
      EventSourceCtor: class extends FakeEventSource { constructor(url) { super(url); sources.push(this) } },
      useSessions,
    })
    st.renderSlot('main:weave')
    assert.equal(sources.length, 1, '应建立按解析出的 sid 的 EventSource')
    assert.ok(sources[0].url.endsWith('session=s7'), `EventSource URL 应含 s7，实际 ${sources[0].url}`)
    assert.equal(st.view.session, 's7')
  })

  test('M-2/S5 无活跃 sessionId 时显示明确错误态而非永久 loading', () => {
    const useSessions = (sel) => sel({ byId: {} })
    const st = loadClient({ EventSourceCtor: FakeEventSource, useSessions })
    const tree = st.renderSlot('main:weave')
    const text = JSON.stringify(tree)
    assert.equal(text.includes('panel.loading'), false, '不得渲染永久 loading')
    assert.ok(text.includes('sessionId'), '应显示 sessionId 未解析错误态')
  })

  test('M-3 shell.overlay 经 useSessions 解析 sid，user 确认卡显示而 controller 不弹浮层', () => {
    const es = new FakeEventSource('/api/weave/stream?session=s7')
    const useSessions = (sel) => sel({ byId: { s7: { id: 's7', retainedBy: { mainView: 1 } } } })
    const st = loadClient({
      EventSourceCtor: class extends FakeEventSource { constructor(url) { super(url); es.instance = this } },
      useSessions,
    })
    st.renderSlot('main:weave', { sessionId: 's7' })
    es.instance.emit('snapshot', { type: 'snapshot', session: 's7', cards: [{ projectRoot: 'R', pendingConfirm: { gate: 'G1', by: 'user' } }] })
    const userTree = st.renderSlot('shell.overlay:weave-confirm')
    assert.ok(userTree, 'pendingConfirm.by==="user" 应渲染确认卡')
    es.instance.emit('state', { type: 'state', projectRoot: 'R', card: { projectRoot: 'R', pendingConfirm: { gate: 'G1', by: 'controller' } } })
    const controllerTree = st.renderSlot('shell.overlay:weave-confirm')
    assert.equal(controllerTree, null, 'controller 授权不弹顶栏浮层')
  })

  test('M-4 subscribed 事件带其他 session 被忽略，不覆盖 subscribedRoots 与 cards', () => {
    const es = new FakeEventSource('/api/weave/stream?session=s1')
    const st = loadClient({ EventSourceCtor: class extends FakeEventSource { constructor(url) { super(url); es.instance = this } } })
    st.renderSlot('main:weave', { sessionId: 's1' })
    es.instance.emit('snapshot', { type: 'snapshot', session: 's1', cards: [{ projectRoot: 'R', state: { stage: 'coding' } }] })
    const roots = [...st.view.subscribedRoots]
    const cards = st.view.cards.length
    const version = st.view.version
    es.instance.emit('subscribed', { type: 'subscribed', session: 's9', projectRoots: ['OTHER'] })
    assert.deepEqual([...st.view.subscribedRoots], roots)
    assert.equal(st.view.cards.length, cards)
    assert.equal(st.view.version, version, '跨会话帧不应触发 emitView')
  })

  test('S1 最后订阅者退订延迟关闭 EventSource 并删除视图；延迟内重订取消关闭', () => {
    const es = new FakeEventSource('/api/weave/stream?session=s1')
    const st = loadClient({ EventSourceCtor: class extends FakeEventSource { constructor(url) { super(url); es.instance = this } } })
    st.renderSlot('main:weave', { sessionId: 's1' })
    const unsubReact = st.unsubscribeSession()
    const unsub1 = st.subscribeSession(() => {})
    const unsub2 = st.subscribeSession(() => {})
    unsubReact(); unsub1(); unsub2()
    st.advance(1000)
    assert.equal(es.instance.closed, false, '1s 内尚未关闭')
    const unsub3 = st.subscribeSession(() => {})
    st.advance(5000)
    assert.equal(es.instance.closed, false, '延迟内重订应取消关闭')
    assert.equal(st.hasTrackedView(), true)
    unsub3()
    st.advance(5000)
    assert.equal(es.instance.closed, true, '最后订阅者退订延迟后应 close')
    assert.equal(st.hasTrackedView(), false, '应从 sessionViews 删除')
  })

  test('S2 EcConfirmCard 提交时 busy/disabled 并展示字符串错误', async () => {
    const es = new FakeEventSource('/api/weave/stream?session=s7')
    let resolveAction
    const fetchImpl = fakeFetch((path) => {
      if (path.startsWith('/api/weave/action')) {
        return new Promise((resolve) => { resolveAction = resolve })
      }
      return { ok: true, cards: [], workspace: null }
    })
    const useSessions = (sel) => sel({ byId: { s7: { id: 's7', retainedBy: { mainView: 1 } } } })
    const st = loadClient({
      EventSourceCtor: class extends FakeEventSource { constructor(url) { super(url); es.instance = this } },
      fetchImpl, useSessions,
    })
    st.renderSlot('main:weave', { sessionId: 's7' })
    es.instance.emit('snapshot', { type: 'snapshot', session: 's7', cards: [{ projectRoot: 'R', pendingConfirm: { gate: 'G1', by: 'user' } }] })
    let tree = st.renderSlot('shell.overlay:weave-confirm')
    const btn = findVNodes(tree, (n) => n.type === 'button')[0]
    btn.props.onClick()
    tree = st.lastTree
    const busyBtns = findVNodes(tree, (n) => n.type === 'button' && n.props.disabled === true)
    assert.equal(busyBtns.length, 2, '提交中所有按钮应 disabled 防连点')
    resolveAction({ ok: false, error: '确认失败：字符串错误' })
    await new Promise((r) => setTimeout(r, 10))
    assert.ok(JSON.stringify(st.lastTree).includes('确认失败：字符串错误'), '应展示字符串错误体')
  })

  test('S3/S4 workspace 提示失败不置 workspaceLoaded，错误体兼容字符串', async () => {
    const es = new FakeEventSource('/api/weave/stream?session=s1')
    const st = loadClient({
      EventSourceCtor: class extends FakeEventSource { constructor(url) { super(url); es.instance = this } },
      fetchImpl: fakeFetch((path) => path.startsWith('/api/weave/workspace')
        ? { ok: false, error: 'workspace 提示不可用' }
        : { ok: true, cards: [], workspace: null }),
    })
    st.renderSlot('main:weave', { sessionId: 's1' })
    await new Promise((r) => setTimeout(r, 10))
    assert.equal(st.view.workspaceLoaded, false, '仅 r.ok 才置 workspaceLoaded')
    assert.equal(st.view.error, 'workspace 提示不可用', 'S4 兼容字符串 error')
  })
})
