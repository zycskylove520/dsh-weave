/**
 * panel-projection.js —— 纯函数内存投影（草图 B，无 ctx / 无全局单例 / 无 fs 副作用）。
 * 导出 snapshotOf / sanitizeDisplay / serializeSseFrame / replayPlanOf + 面板视图派生。
 */

/** 纯展示白名单（CONTRACT §2.1）。 */
export const DISPLAY_KEYS = Object.freeze(['title', 'note', 'badge'])

/**
 * 组装某会话的多卡首帧快照；只读内存，不读文件。
 * @param {object} store PanelStore
 * @param {string} sessionId 会话 id
 * @returns {{type:'snapshot', session:string, cards:object[], at:number}}
 */
export function snapshotOf(store, sessionId) {
  const roots = [...(store?.subscriptions?.get(sessionId) || [])]
    .filter((root) => store.projects.has(root))
  const cards = roots.map((projectRoot) => cardOf(store, projectRoot))
  return { type: 'snapshot', session: sessionId, cards, at: Date.now() }
}

/**
 * 组装单个工程根的任务卡视图（只读内存）。
 * @param {object} store PanelStore
 * @param {string} projectRoot 已绑定工程根
 * @returns {object} SnapshotCard
 */
export function cardOf(store, projectRoot) {
  const b = store.projects.get(projectRoot)
  const state = b.state || {}
  return {
    projectRoot,
    state,
    display: b.display || {},
    stateFileExists: true,
    // 主控派发时登记的 pipeline.role 是当前实际在岗的权威来源；缺省才由 stage 派生兜底。
    nextRole: (state.pipeline?.role && ['product', 'architect', 'developer', 'tester', 'reviewer', 'ops'].includes(state.pipeline.role))
      ? state.pipeline.role
      : deriveNextRole(state),
    mode: deriveMode(state),
    parallelRoles: deriveParallelRoles(state),
    pendingConfirm: pendingConfirmOf(state),
    recordedDecisions: recordedDecisionsOf(state),
    gateCompliance: state.gateCompliance ?? null,
  }
}

/**
 * 校验纯展示白名单；非法键或空对象返回 INVALID_INPUT（绝不返回 stage/gates/plan）。
 * @param {object} display 展示对象
 * @returns {{ok:true, display:object}|{ok:false, error:object}}
 */
export function sanitizeDisplay(display) {
  if (!display || typeof display !== 'object' || Array.isArray(display)) {
    return { ok: false, error: { code: 'INVALID_INPUT', message: 'display 须为对象', details: { unknownKeys: [] } } }
  }
  const keys = Object.keys(display)
  const unknownKeys = keys.filter((k) => !DISPLAY_KEYS.includes(k))
  if (unknownKeys.length) {
    return {
      ok: false,
      error: { code: 'INVALID_INPUT', message: `display 含非白名单键：${unknownKeys.join(', ')}`, details: { unknownKeys } },
    }
  }
  if (keys.length === 0) {
    return { ok: false, error: { code: 'INVALID_INPUT', message: 'display 不能为空对象', details: { unknownKeys: [] } } }
  }
  for (const k of keys) {
    if (typeof display[k] !== 'string') {
      return {
        ok: false,
        error: { code: 'INVALID_INPUT', message: `display.${k} 须为字符串`, details: { unknownKeys: [k] } },
      }
    }
  }
  return { ok: true, display: Object.fromEntries(keys.map((k) => [k, display[k]])) }
}

/**
 * 把一条内存事件序列化为 SSE 帧（id/event/data 三段）。
 * @param {object} evt PanelEvent
 * @returns {string} SSE 文本帧
 */
export function serializeSseFrame(evt) {
  return `id: ${evt.id}\nevent: ${evt.event}\ndata: ${JSON.stringify(evt.data)}\n\n`
}

/**
 * Last-Event-ID 语义判定（CONTRACT §5.2）。
 * 传入第 4 参数 { sessionId, subscribedRoots } 时按会话与订阅根过滤补发事件，防止跨会话串台；
 * 省略第 4 参数时保持纯序号语义（兼容既有调用方）。
 * @param {object[]} events ring buffer 事件
 * @param {string|number|null} lastEventId 重连携带的 ID
 * @param {number} nextEventId 下一个待分配序号
 * @param {{sessionId?:string, subscribedRoots?:Iterable<string>, generation?:string}} [options] 会话作用域与代际
 * @returns {{mode:'snapshot'|'replay'|'resync', events:object[]}}
 */
export function replayPlanOf(events, lastEventId, nextEventId, options) {
  if (lastEventId === undefined || lastEventId === null || String(lastEventId).trim() === '') {
    return { mode: 'snapshot', events: [] }
  }
  const raw = String(lastEventId).trim()
  const seqOf = (e) => Number(String(e.id).split(':').pop())
  const gen = options?.generation
  let id
  if (gen) {
    const prefix = `${gen}:`
    if (!raw.startsWith(prefix)) return { mode: 'resync', events: [] }
    const seq = raw.slice(prefix.length)
    if (!/^\d+$/.test(seq)) return { mode: 'resync', events: [] }
    id = Number(seq)
  } else {
    if (!/^\d+$/.test(raw)) return { mode: 'resync', events: [] }
    id = Number(raw)
  }
  const lower = events.length ? seqOf(events[0]) - 1 : nextEventId - 1
  if (id < lower || id > nextEventId) return { mode: 'resync', events: [] }
  const replay = events.filter((e) => seqOf(e) > id)
  if (!options || (options.sessionId === undefined && options.subscribedRoots === undefined)) {
    return { mode: 'replay', events: replay }
  }
  const sessionId = options.sessionId
  const roots = new Set(options.subscribedRoots || [])
  const visible = replay.filter((e) => {
    if (e.session != null && sessionId !== undefined && e.session !== sessionId) return false
    if (!e.projectRoot) return sessionId !== undefined && e.session === sessionId
    return roots.has(e.projectRoot)
  })
  return { mode: 'replay', events: visible }
}

/** 由 EcState 视图派生待拍板门（不改落盘结构）。 */
export function pendingConfirmOf(state) {
  const artifacts = state?.artifacts || {}
  const gates = state?.gates || {}
  const by = state?.gateAuthority ?? 'controller'
  if (artifacts.prd && !gates.G1?.passed) return { gate: 'G1', by, needsBasis: true }
  if (artifacts.adr && artifacts.contract && !gates.G2?.passed) return { gate: 'G2', by, needsBasis: true }
  if (!state?.releaseDecision
    && (state?.stage === 'delivery' || (artifacts.brief && artifacts.findings) || artifacts.release)) {
    return { gate: 'go-no-go', by, needsBasis: by === 'controller' }
  }
  return null
}

/** 已落盘的主控拍板依据（面板展示用）。 */
export function recordedDecisionsOf(state) {
  const by = state?.gateAuthority ?? 'controller'
  return Object.entries(state?.decisionBasis || {})
    .filter(([, basis]) => typeof basis === 'string' && basis.trim())
    .map(([gate, basis]) => ({ gate, basis, by }))
}

/** 从阶段与交接物派生下一岗位（纯视图，供首帧快照）。 */
function deriveNextRole(state) {
  const stage = state?.stage
  if (!stage) return null
  const map = {
    requirements: 'product', design: 'architect', coding: 'developer',
    testing: 'tester', review: 'reviewer', delivery: 'ops', release: null,
  }
  return map[stage] ?? null
}

/**
 * 从 state.plan 派生形态 B 判定（与 rules.js parallelUnits 三道门对齐）。
 * 只统计 status='todo' 的单元；active(todo/doing) 每个 ownerFiles 须非空且互不重叠；
 * 数量 ≥2 才并行。权威值仍以 ec_stage(next-role) 为准（收益门阈值 Config 可覆盖）。
 */
function deriveMode(state) {
  const plan = state?.plan || []
  const candidates = plan.filter((u) => u?.status === 'todo')
  const active = plan.filter((u) => u?.status === 'todo' || u?.status === 'doing')
  if (candidates.length < 2) return 'A'
  if (active.some((u) => !Array.isArray(u.ownerFiles) || u.ownerFiles.length === 0)) return 'A'
  const seen = new Set()
  const ids = new Set()
  for (const u of active) {
    if (ids.has(u.id)) return 'A'
    ids.add(u.id)
    for (const f of u.ownerFiles || []) {
      const key = String(f).replace(/\\/g, '/').toLowerCase().replace(/\/+$/, '')
      if (seen.has(key)) return 'A'
      seen.add(key)
    }
  }
  return 'B'
}

/** 形态 B 的并行单元 id 列表。 */
function deriveParallelRoles(state) {
  return deriveMode(state) === 'B'
    ? (state.plan || []).filter((u) => u?.status === 'todo').map((u) => u.id)
    : []
}
