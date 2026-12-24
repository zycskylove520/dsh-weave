/**
 * panel-store.js —— 唯一易失内存容器（草图 B，无全局单例，apply 内创建）。
 * 真相源永远是 <projectRoot>/.ec-state/state.json；本模块只做内存投影、守卫、事件缓冲与广播。
 */
import { createHash } from 'node:crypto'
import { existsSync, readdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { DOMAIN_CODES, ecError, parseStateText, resolveAllowedRoot, statePathOf } from './gate-service.js'
import { nativePath } from './ec-path.js'
import { backendExists, backendReadFile } from './fs-backend.js'
import { parseRemoteRoot } from './remote-fs.js'
import { cardOf, serializeSseFrame, snapshotOf, sanitizeDisplay } from './panel-projection.js'

/** ring buffer 容量（OQ-6 固定 100）。 */
export const RING_CAPACITY = 100
/** 内存告警上限。 */
const WARNING_LIMIT = 20

/**
 * 创建一份干净易失内存投影；新建 apply(ctx) 必然得到空内存。
 * @returns {object} PanelStore
 */
export function createPanelStore() {
  return {
    projects: new Map(),
    digests: new Map(),
    events: [],
    // 每次进程内 apply 生成唯一代际；事件 ID 带代际前缀，宿主重启后旧 Last-Event-ID
    // 绝不会与新 store 的纯序号碰撞，必然触发全量 snapshot 重同步。
    generation: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`,
    nextEventId: 1,
    subscriptions: new Map(),
    streams: new Map(),
    warnings: [],
    callIds: new Map(),
  }
}

/** 剥离 Win32 设备命名空间前缀（\\?\ / \\.\），再按原生路径语义折叠。 */
function stripWinDevicePrefix(p) {
  return String(p).replace(/^\\\\(\?|\.)\\/, '')
}

/** 归一化用于 containment 比较的路径：设备前缀 + .. 折叠 + 统一小写。 */
function normalizedForCwd(p) {
  return nativePath.resolve(nativePath.normalize(stripWinDevicePrefix(p))).toLowerCase()
}

/**
 * 宿主 cwd/profile 路径集合（按宿主 fs 语义折叠 .. 后 containment；大小写不敏感）。
 * @returns {string[]} 禁止写入的宿主路径
 */
function hostCwdPaths() {
  const cwd = nativePath.resolve(process.cwd())
  const dshHome = nativePath.resolve(process.env.DSH_HOME || join(homedir(), '.dsh'))
  const out = [cwd, dshHome]
  const profiles = join(dshHome, 'profiles')
  try {
    for (const name of readdirSync(profiles)) out.push(nativePath.resolve(join(profiles, name)))
  } catch { /* profiles 目录不存在时只用 cwd + dshHome */ }
  return [...new Set(out.map(normalizedForCwd))]
}

/**
 * 判断 projectRoot 是否落入宿主 cwd/profile containment（远端标签天然豁免）。
 * @param {string} projectRoot 规范化项目根标签
 * @returns {boolean}
 */
export function isHostCwdRoot(projectRoot) {
  if (typeof projectRoot !== 'string' || !projectRoot.trim()) return true
  try { if (parseRemoteRoot(projectRoot)) return false } catch { return false }
  // 先按原生路径折叠 ..，与 fs 实际落盘语义一致（防 '..' 折叠后逃逸/误判）。
  const native = normalizedForCwd(projectRoot)
  for (const forbidden of hostCwdPaths()) {
    const prefix = forbidden.endsWith(nativePath.sep.toLowerCase()) ? forbidden : forbidden + nativePath.sep.toLowerCase()
    if (native === forbidden || native.startsWith(prefix)) return true
  }
  return false
}

/**
 * 宿主 cwd 守卫（所有写口第一道门，读口也不得从宿主 cwd 派生默认根）。
 * @param {string} projectRoot 原始项目根标签
 * @returns {object|null} EcError 或 null（放行）
 */
export function hostCwdGuard(projectRoot) {
  const root = resolveAllowedRoot(projectRoot)
  if (!root) return ecError('INVALID_INPUT', 'projectRoot 是空标签（须非空字符串）', { projectRoot })
  // 畸形远程标签统一转 INVALID_INPUT，不裸抛 Error，也不误报宿主 cwd 拒绝。
  if (root.startsWith('@')) {
    try { parseRemoteRoot(root) } catch (e) {
      return e?.code === 'INVALID_INPUT' && e.details ? e
        : ecError('INVALID_INPUT', String(e?.message ?? e), { projectRoot: root })
    }
  }
  if (isHostCwdRoot(root)) {
    return ecError('HOST_CWD_WRITE_BLOCKED', '禁止把宿主 cwd / profile 当作工程根（宿主侧不持有 .ec-state）', { projectRoot: root })
  }
  return null
}

/**
 * 写口前置门：① HOST_CWD_WRITE_BLOCKED；② PANEL_NOT_BOUND。
 * @param {object} store PanelStore
 * @param {string} projectRoot 原始项目根标签
 * @returns {object|null} EcError 或 null（放行）
 */
export function guardWrite(store, projectRoot) {
  const cwdErr = hostCwdGuard(projectRoot)
  if (cwdErr) return cwdErr
  const root = resolveAllowedRoot(projectRoot)
  if (!store?.projects?.has(root)) {
    return ecError('PANEL_NOT_BOUND', '宿主内存没有该工程根的绑定；请先用 ⌖ 订阅或调用 ec_panel_bind(projectRoot)', { projectRoot: root })
  }
  return null
}

/** state.json 原文内容摘要（判断写口是否真正改变状态）。 */
function digestOf(text) {
  return createHash('sha256').update(String(text)).digest('hex')
}

/** 内存告警（上限 20 条，不落盘）。 */
export function warn(store, message) {
  store.warnings.push(String(message))
  if (store.warnings.length > WARNING_LIMIT) store.warnings.splice(0, store.warnings.length - WARNING_LIMIT)
}

/**
 * 分配事件 ID 并追加有界 ring buffer（不广播）。
 * @param {object} store PanelStore
 * @param {{event:string, data:object, projectRoot:string|null}} event 事件草案
 * @returns {object} PanelEvent
 */
export function allocateEvent(store, event) {
  const id = `${store.generation}:${store.nextEventId++}`
  const at = Date.now()
  const evt = {
    id,
    event: event.event,
    data: { ...(event.data || {}), eventId: id, at },
    projectRoot: event.projectRoot ?? null,
    session: event.session ?? null,
    at,
  }
  store.events.push(evt)
  if (store.events.length > RING_CAPACITY) store.events.shift()
  return evt
}

/** 把一条 SSE 文本帧写给指定会话的活跃连接。 */
export function writeToSessions(store, evt, sessionIds) {
  const frame = serializeSseFrame(evt)
  for (const sid of sessionIds) {
    const res = store.streams.get(sid)
    if (res && typeof res.write === 'function') {
      try { res.write(frame) } catch (e) { warn(store, `SSE 写入失败(${sid}): ${e?.message ?? e}`) }
    }
  }
}

/**
 * 追加事件并广播给该工程根的 subscribers（projectRoot=null 时广播给全部订阅会话）。
 * @param {object} store PanelStore
 * @param {{event:string, data:object, projectRoot:string|null}} event 事件草案
 * @param {string|null} projectRoot 工程根
 * @returns {string} 事件 ID
 */
export function publish(store, event, projectRoot) {
  const evt = allocateEvent(store, event)
  let audience
  if (projectRoot) {
    audience = [...(store.projects.get(projectRoot)?.subscribers || [])]
  } else {
    audience = [...(store.subscriptions?.keys() || [])]
  }
  writeToSessions(store, evt, audience)
  return evt.id
}

/** 订阅 sessionId ↔ projectRoot（双向一致）。 */
export function subscribeSession(store, sessionId, projectRoot) {
  const sid = String(sessionId || '').trim()
  const root = resolveAllowedRoot(projectRoot)
  if (!sid || !root || !store.projects.has(root)) return false
  let set = store.subscriptions.get(sid)
  if (!set) { set = new Set(); store.subscriptions.set(sid, set) }
  set.add(root)
  store.projects.get(root).subscribers.add(sid)
  return true
}

/** 取消 sessionId 对单个 projectRoot 的订阅。 */
export function unsubscribeRoot(store, sessionId, projectRoot) {
  const sid = String(sessionId || '').trim()
  const root = resolveAllowedRoot(projectRoot)
  const set = store.subscriptions.get(sid)
  if (set && root) set.delete(root)
  if (root && store.projects.has(root)) store.projects.get(root).subscribers.delete(sid)
  if (set && set.size === 0) store.subscriptions.delete(sid)
}

/** 仅清理 sessionId 的订阅关系，保留活跃 SSE 流（供 action='set' 重建订阅时复用同一连接）。 */
export function clearSessionSubscriptions(store, sessionId) {
  const sid = String(sessionId || '').trim()
  for (const root of store.subscriptions.get(sid) || []) {
    const b = store.projects.get(root)
    if (b) b.subscribers.delete(sid)
  }
  store.subscriptions.delete(sid)
}

/** 清理 sessionId 的全部订阅与活跃流（宿主插件卸载 / 软件关闭时由 apply disposer 触发）。 */
export function clearSession(store, sessionId) {
  const sid = String(sessionId || '').trim()
  clearSessionSubscriptions(store, sessionId)
  store.streams.delete(sid)
}

/**
 * SSE 连接断开时只清理活跃流，保留显式订阅（ec_panel_bind 或 ⌖ 建立）。
 * 订阅是「会话 ↔ 工程根」的业务关系，不随连接生命周期销毁；
 * 切到其他会话 >2s 导致 EventSource 关闭后，切回来重连即可从内存订阅直接发首帧快照。
 */
export function closeSessionStream(store, sessionId) {
  const sid = String(sessionId || '').trim()
  store.streams.delete(sid)
}

/** 设置 sessionId 的订阅集合（POST /subscriptions action='set'）。 */
export function setSessionSubscriptions(store, sessionId, projectRoots) {
  const sid = String(sessionId || '').trim()
  clearSessionSubscriptions(store, sid)
  for (const root of projectRoots || []) subscribeSession(store, sid, root)
}

/**
 * 绑定工程根：读 <root>/.ec-state/state.json，不存在返回 STATE_MISSING 且不创建任何文件。
 * 重复绑定同一根只重读并刷新快照、保留原 subscribers/ownerSessionId。
 * @param {object} store PanelStore
 * @param {object} gate EcGate（用于状态校验）
 * @param {string} projectRoot 项目根标签
 * @param {string} [sessionId] 同时订阅该会话
 * @returns {Promise<object>} 结果
 */
export async function bindProject(store, gate, projectRoot, sessionId) {
  let err
  let root
  try {
    err = hostCwdGuard(projectRoot)
    if (err) return { ok: false, error: err }
    root = resolveAllowedRoot(projectRoot)
  } catch (e) {
    return { ok: false, error: ecError('INVALID_INPUT', String(e?.message ?? e), { projectRoot }) }
  }
  const file = statePathOf(root)
  try {
    if (!(await backendExists(root, file))) {
      return { ok: false, error: ecError('STATE_MISSING', `工程状态文件不存在：${file}`, { projectRoot: root, statePath: file }) }
    }
    const text = await backendReadFile(root, file)
    const state = parseStateText(text, root)
    const existing = store.projects.get(root)
    const binding = existing || {
      state,
      display: {},
      subscribers: new Set(),
      ownerSessionId: sessionId ? String(sessionId).trim() : null,
    }
    if (existing) existing.state = state
    else store.projects.set(root, binding)
    store.digests.set(root, digestOf(text))
    const sid = sessionId ? String(sessionId).trim() : null
    if (sid) subscribeSession(store, sid, root)
    // 无 sid 的重复绑定只刷新状态与摘要，绝不广播空 snapshot；保留 subscribers 与卡片。
    // 有 sid 时：先给其他已订阅会话发根级 state（携带完整 card），避免重复绑定后其卡片陈旧；
    // 再给绑定 sid 发其专属 snapshot（只在单订阅者时仍为单次事件，不改变既有契约）。
    let eventId = null
    if (sid) {
      const others = [...binding.subscribers].filter((s) => s !== sid)
      if (others.length) {
        publish(store, {
          event: 'state',
          projectRoot: root,
          data: { type: 'state', projectRoot: root, state, card: cardOf(store, root) },
        }, root)
      }
      eventId = publish(store, {
        event: 'snapshot',
        projectRoot: root,
        session: sid,
        data: snapshotOf(store, sid),
      }, root)
    }
    return {
      ok: true, projectRoot: root, stateFileExists: true, state,
      display: binding.display, subscribers: [...binding.subscribers],
      ownerSessionId: binding.ownerSessionId, eventId,
    }
  } catch (e) {
    const code = e?.code && typeof e.details === 'object' && DOMAIN_CODES.has(e.code) ? e.code : 'STORAGE_UNAVAILABLE'
    const message = code === 'STORAGE_UNAVAILABLE' ? `绑定读取状态失败：${e?.message ?? e}` : e.message
    return { ok: false, error: ecError(code, message, { projectRoot: root, statePath: file }) }
  }
}

/**
 * 幂等重读项目 state.json：摘要变化才 append 事件并广播；失败只记内存告警，不阻断工具结果。
 * @param {object} store PanelStore
 * @param {object} gate EcGate
 * @param {string} projectRoot 已绑定工程根
 * @returns {Promise<{ok:boolean, changed:boolean, eventId?:string, error?:object}>}
 */
export async function refreshFromProject(store, gate, projectRoot) {
  const root = resolveAllowedRoot(projectRoot)
  if (!root || !store.projects.has(root)) {
    return { ok: false, changed: false, error: ecError('PANEL_NOT_BOUND', '未绑定工程根，无法重读', { projectRoot: root }) }
  }
  const file = statePathOf(root)
  try {
    if (!(await backendExists(root, file))) {
      warn(store, `重读状态文件不存在：${file}`)
      return { ok: false, changed: false }
    }
    const text = await backendReadFile(root, file)
    const digest = digestOf(text)
    if (store.digests.get(root) === digest) return { ok: true, changed: false }
    const state = parseStateText(text, root)
    store.projects.get(root).state = state
    store.digests.set(root, digest)
    const eventId = publish(store, {
      event: 'state',
      projectRoot: root,
      data: { type: 'state', projectRoot: root, state, card: cardOf(store, root) },
    }, root)
    return { ok: true, changed: true, eventId }
  } catch (e) {
    warn(store, `重读项目状态失败(${root})：${e?.message ?? e}`)
    return { ok: false, changed: false }
  }
}

/**
 * 仅发布纯展示白名单（绝不读写 state.json，不触发 hook 重读）。
 * @param {object} store PanelStore
 * @param {string} projectRoot 已绑定工程根
 * @param {object} display 展示对象
 * @returns {object} 结果
 */
export function updateDisplay(store, projectRoot, display) {
  const guard = guardWrite(store, projectRoot)
  if (guard) return { ok: false, error: guard }
  const root = resolveAllowedRoot(projectRoot)
  const clean = sanitizeDisplay(display)
  if (!clean.ok) return clean
  const binding = store.projects.get(root)
  binding.display = clean.display
  const eventId = publish(store, {
    event: 'display',
    projectRoot: root,
    data: { type: 'display', projectRoot: root, display: clean.display },
  }, root)
  return { ok: true, projectRoot: root, display: clean.display, eventId }
}

/** 检查路径是否是真实存在的本地目录（workspaceRegistry 提示用）。 */
export function localDirExists(p) {
  try { return existsSync(p) } catch { return false }
}

/** resolve 路径（供路由 workspace 提示使用）。 */
export { resolve }
