/**
 * gate-service.js —— EcState 的唯一所有者（CONTRACT §2.2，按架构收敛改为文件落盘）。
 * 门状态存 <projectRoot>/.ec-state/state.json（STATE_VERSION=1），跨会话按项目连续；
 * 所有写操作集中在本模块，工具/命令只转发。路径按标签形态规范化，并做 projectRoot 内的防 .. 穿越校验。
 * 无兼容：只读 `.ec-state/state.json`，版本必须为 STATE_VERSION，否则报错。
 */
import { checkGate, nextRole, gatesBetween, gateComplianceOf, DEFAULT_PIPELINE, STAGE_ORDER, GATE_TARGET_STAGE, ROLE_TIERS } from './rules.js'
import { posix } from 'node:path'
import { isAbsoluteFor, isPosixLabel, isRemoteLabel, joinFor, dirnameFor, resolveFor, nativePath } from './ec-path.js'
import {
  backendReadFile, backendWriteFile, backendExists, backendMkdir,
  backendRename, backendRm, backendReadDir,
} from './fs-backend.js'
import { parseRemoteRoot } from './remote-fs.js'

/**
 * 状态目录名（相对 projectRoot）。
 * `.weave` 在 skill 里是记忆目录内的空文件 marker，故插件状态目录用 `.ec-state/`。
 */
export const STATE_DIR_NAME = '.ec-state'
export const STATE_FILE_NAME = 'state.json'
export const STATE_VERSION = 1

/** 只在目标阶段更靠后时推进 stage；重复/迟到确认保持当前阶段（避免 delivery 被 G1 打回 design）。 */
function advanceStage(current, target) {
  return STAGE_ORDER.indexOf(target) > STAGE_ORDER.indexOf(current) ? target : current
}

/** 默认门规则（CONTRACT §4.2）。 */
export const DEFAULT_GATES = Object.freeze({
  G1: { requiredArtifacts: ['prd'], requireUserConfirm: false, requireEvidence: false },
  G2: { requiredArtifacts: ['adr', 'contract'], requireUserConfirm: false, requireEvidence: false },
  G3: { requiredArtifacts: [], requireUserConfirm: false, requireEvidence: true },
})

/** 同根串行写队列（包裹 read→mutate→write，避免并发丢更新）与 tmp 单调序号。 */
const rootWriteQueues = new Map()
let tmpSeq = 0

/** 同根锁键：Windows 下大小写不敏感。 */
function rootLockKey(root) {
  return process.platform === 'win32' ? String(root).toLowerCase() : String(root)
}

/** 默认阈值与拍板权（Config 注入；纯内存，新建任务时写入 state）。 */
let roleDefaults = { thresholds: { minFilesForParallel: 2 }, gateAuthority: 'controller' }

/**
 * 设置形态 B 的 Config 默认值（由 index.js apply 注入；纯内存，进程重启后回缺省）。
 * @param {{thresholds?: {minFilesForParallel?: number}, gateAuthority?: string}} [opts] Config 默认值
 * @returns {void}
 */
export function setRoleDefaults(opts = {}) {
  const thresholds = {
    minFilesForParallel: 2,
    ...(opts.thresholds && typeof opts.thresholds === 'object' ? opts.thresholds : {}),
  }
  const next = {
    thresholds,
    gateAuthority: opts.gateAuthority === 'user' ? 'user' : 'controller',
  }
  if (opts.capabilities && typeof opts.capabilities === 'object') next.capabilities = { ...opts.capabilities }
  roleDefaults = next
}

/**
 * 读形态 B 当前 Config 默认值（测试用：可保存后还原）。
 * @returns {{thresholds: {minFilesForParallel: number}}}
 */
export function getRoleDefaults() {
  return roleDefaults
}

/** ArtifactKey → 交接物文件名（单一真相源；artifacts.js 从此处 import）。 */
export const ARTIFACT_FILES = Object.freeze({
  prd: 'PRD.md', adr: 'ADR.md', contract: 'CONTRACT.md', plan: 'PLAN.md',
  brief: 'BRIEF.md', release: 'RELEASE.md', testReport: 'TEST-REPORT.md', findings: 'FINDINGS.md',
  progress: 'PROGRESS.md',
})

/**
 * ArtifactKey → RoleKey（CONTRACT §9：pipeline.handoffs 的键是岗位而非交接物）。
 * 一个岗位可产出多个交接物（architect=adr+contract，reviewer=brief+findings），映射到同一 role。
 * @type {Record<string, string>}
 */
const ARTIFACT_TO_ROLE = Object.freeze({
  prd: 'product', adr: 'architect', contract: 'architect', plan: 'developer',
  testReport: 'tester', brief: 'reviewer', findings: 'reviewer', release: 'ops',
})

/**
 * 领域错误构造器（CONTRACT §4.1）。
 * @param {string} code EcErrorCode
 * @param {string} message 人可读说明
 * @param {object} [details] 结构化上下文
 * @returns {{code: string, message: string, details: object}}
 */
export function ecError(code, message, details = {}) {
  return { code, message, details }
}

/** Result 构造器。 */
const ok = (value) => ({ ok: true, value })
const fail = (error) => ({ ok: false, error })

/**
 * 领域错误码白名单：只有本插件 ecError 产出的 code 才算领域错误（带 details），可原样返回。
 * Node fs 错误（ENOENT/EACCES/EISDIR…）虽也带字符串 code，但不是领域错误，须转成 STORAGE_UNAVAILABLE，
 * 否则裸 Error（丢 details、码值不在枚举内）会透传给调用方。
 */
export const DOMAIN_CODES = new Set([
  'INVALID_INPUT', 'NOT_USER_CONFIRMED', 'MISSING_ARTIFACT', 'NO_EVIDENCE', 'GATE_NOT_PASSED',
  'GATE_ORDER', 'PATH_OUT_OF_ROOT', 'STORAGE_UNAVAILABLE',
  'INVALID_MEMORY_ENTRY', 'ARTIFACT_OUTSIDE_TMP', 'ARTIFACT_SCHEMA_FAIL',
  'NOT_CONTROLLER_CONFIRMED', 'NO_DECISION_BASIS', 'GATE_COMPLIANCE_FAILED',
  'PANEL_NOT_BOUND', 'STATE_MISSING', 'HOST_CWD_WRITE_BLOCKED',
  'STATE_EXISTS', 'TDD_RED_MISSING', 'VERIFY_MISSING',
])

/**
 * 归一化工具/命令异常：领域错误原样返回；系统异常包装成 STORAGE_UNAVAILABLE。
 * @param {unknown} e 捕获的异常
 * @param {string} context 场景描述
 * @returns {{ok: false, error: object}} 失败 Result
 */
export function normalizeToolError(e, context) {
  if (e && typeof e === 'object' && typeof e.code === 'string'
    && DOMAIN_CODES.has(e.code) && Object.hasOwn(e, 'details')) {
    return { ok: false, error: e }
  }
  return { ok: false, error: ecError('STORAGE_UNAVAILABLE', `${context}：${e?.message ?? e}`, {}) }
}

/**
 * 规范化 projectRoot：相对路径按 cwd 解析，绝对路径原样 normalize；不接受空串。
 * @param {string|undefined} input 项目根
 * @returns {string} 绝对规范路径
 */
export function normalizeProjectRoot(input) {
  const raw = typeof input === 'string' && input.trim() ? input.trim() : process.cwd()
  return resolveFor(raw)
}

/**
 * 路径安全：校验 target 是否落在 projectRoot 标签内（防 .. / 异 scheme 分隔符 / 兄弟目录前缀穿越）。
 *
 * 【为何用宿主 fs 语义校验】fs 落盘时 Windows 会把 /remote/... 当 <当前盘>:\remote\...、
 * 把 \ 当分隔符并折叠 ..。若用 POSIX 标签语义校验，'..\evil.md' 不被折叠会误判为"在根内"，
 * 但落盘却跑到根外（已实证的安全漏洞）。故 containment 一律用 nativePath（宿主 fs）语义折叠后判断；
 * 返回值仍按标签形态 resolveFor 构造，保证远端标签 /remote/... 在 state.json 里原样保留。
 * 另：root 为文件系统根（/ 或 C:\）时前缀需去尾分隔符，否则 '//' 双分隔符会拒绝所有子路径。
 *
 * @param {string} target 目标路径（绝对或相对 root）
 * @param {string} root projectRoot 标签（绝对路径）
 * @returns {string|null} 合法返回标签形态的规范路径，否则 null
 */
export function safePathWithin(target, root) {
  if (typeof target !== 'string' || !target.trim()) return null
  if (typeof root !== 'string' || !root.trim()) return null
  // 远程标签：必须按远端 POSIX 语义做 containment，且 driver/target 与根一致。
  // Windows 下 nativePath.resolve 会把 '@T4:/etc/passwd' 当相对路径拼在 rootNative 后，
  // 前缀检查恒真，导致任意远端路径读写穿越（已实测）。
  if (isRemoteLabel(root) || isRemoteLabel(target)) {
    if (!isRemoteLabel(root)) return null
    const parseSafe = (v) => { try { return parseRemoteRoot(v) } catch { return null } }
    const rp = parseSafe(root.trim())
    if (!rp) return null
    const tStr = target.trim()
    const tp = isRemoteLabel(tStr) ? parseSafe(tStr)
      : (() => {
        const base = rp.remotePath.endsWith('/') ? rp.remotePath.slice(0, -1) : rp.remotePath
        const joined = posix.normalize(tStr.startsWith('/') ? tStr : `${base}/${tStr}`)
        return joined.startsWith('/') ? { ...rp, remotePath: joined } : null
      })()
    if (!tp || tp.driver !== rp.driver || tp.target !== rp.target) return null
    const rBase = rp.remotePath.endsWith('/') ? rp.remotePath.slice(0, -1) : rp.remotePath
    const prefix = rBase === '/' ? '/' : `${rBase}/`
    if (!(tp.remotePath === rBase || tp.remotePath.startsWith(prefix))) return null
    return tp.driver === 'adb' ? `@adb:${tp.target}:${tp.remotePath}` : `@${tp.target}:${tp.remotePath}`
  }
  // 1) 安全校验：按宿主 fs 语义解析（折叠 \ 与 ..、识别盘符/UNC 交叉），杜绝落盘越界。
  const rootNative = nativePath.resolve(nativePath.normalize(root))
  const targetNative = nativePath.isAbsolute(target)
    ? nativePath.resolve(nativePath.normalize(target))
    : nativePath.resolve(rootNative, target)
  // Windows 盘符与路径大小写不敏感，containment 比较须与守卫口径一致（避免大小写差异误判越界）。
  const cmpRoot = process.platform === 'win32' ? rootNative.toLowerCase() : rootNative
  const cmpTarget = process.platform === 'win32' ? targetNative.toLowerCase() : targetNative
  const prefix = cmpRoot.endsWith(nativePath.sep) ? cmpRoot : cmpRoot + nativePath.sep
  const contained = cmpTarget === cmpRoot || cmpTarget.startsWith(prefix)
  if (!contained) return null
  // 2) 返回值：按标签形态构造，保持 /remote/... 原样（不写盘符），与 projectRoot 标签一致。
  const rLabel = resolveFor(root)
  return isAbsoluteFor(target) ? resolveFor(target) : resolveFor(joinFor(rLabel, target))
}

/**
 * projectRoot 解析（无状态校验的纯文本标签）。
 *
 * projectRoot 是「用户声明的工程目录文本标签」——可以是本机路径，也可以是远端路径
 * （如 /remote/path/to/Project）。插件不做白名单/存在性校验：
 *   - 工程在哪、是不是远程、要不要挂载，由用户/宿主记忆与 SSH 工具负责；
 *   - 本插件只把标签规范化后原样用于落盘（<标签>/.ec-state/）。
 * 绝对标签（POSIX / 开头或 Windows 盘符）原样保留；相对标签按 process.cwd() 解析。
 *
 * @param {string} input 调用方给的项目根标签
 * @returns {string|null} 规范化后的标签；仅空/非字符串返回 null
 */
export function resolveAllowedRoot(input) {
  if (typeof input !== 'string' || !input.trim()) return null
  const raw = input.trim()
  return isAbsoluteFor(raw) ? normalizeProjectRoot(raw) : normalizeProjectRoot(joinFor(normalizeProjectRoot(process.cwd()), raw))
}

/**
 * state.json 的绝对路径（不要求文件存在）。
 * @param {string} projectRoot 项目根
 * @returns {string} state.json 绝对路径
 */
export function statePathOf(projectRoot) {
  const root = normalizeProjectRoot(projectRoot)
  return joinFor(root, STATE_DIR_NAME, STATE_FILE_NAME)
}

/**
 * 解析并校验 state.json 文本（唯一真相源校验函数，供 EcGate.read 与面板投影复用）。
 * @param {string} text state.json 原文
 * @param {string} projectRoot 项目根标签
 * @returns {object} 校验通过的 EcState
 * @throws {object} 领域错误 EcError（STORAGE_UNAVAILABLE）
 */
export function parseStateText(text, projectRoot) {
  const file = statePathOf(projectRoot)
  let parsed
  try {
    parsed = JSON.parse(text)
  } catch (e) {
    throw ecError('STORAGE_UNAVAILABLE', `state.json 解析失败：${file}（${e?.message ?? e}）`, { file })
  }
  if (!parsed || parsed.version !== STATE_VERSION) {
    throw ecError('STORAGE_UNAVAILABLE',
      `stateVersion 不匹配：${file} 期望 ${STATE_VERSION}，实际 ${parsed?.version}`, { file })
  }
  // 无兼容：state.json 必须字段齐全，缺任何一个都直接报错，不补齐、不迁移。
  const base = initialState(projectRoot)
  const missing = Object.keys(base).filter((k) => !(k in parsed))
  if (missing.length) {
    throw ecError('STORAGE_UNAVAILABLE', `state.json 字段缺失：${file}（缺 ${missing.join(', ')}）`, { file, missing })
  }
  if (!Array.isArray(parsed.plan)) {
    throw ecError('STORAGE_UNAVAILABLE', `state.json plan 字段不合法：${file}`, { file })
  }
  if (!parsed.gates || typeof parsed.gates !== 'object' || Array.isArray(parsed.gates)) {
    throw ecError('STORAGE_UNAVAILABLE', `state.json gates 字段不合法：${file}`, { file })
  }
  if (!parsed.artifacts || typeof parsed.artifacts !== 'object') {
    throw ecError('STORAGE_UNAVAILABLE', `state.json artifacts 字段不合法：${file}`, { file })
  }
  const missingArtifacts = Object.keys(base.artifacts).filter((k) => !(k in parsed.artifacts))
  if (missingArtifacts.length) {
    throw ecError('STORAGE_UNAVAILABLE', `state.json artifacts 缺键：${missingArtifacts.join(', ')}`, { file, missingArtifacts })
  }
  if (!parsed.tdd || typeof parsed.tdd !== 'object' || !parsed.verification || typeof parsed.verification !== 'object') {
    throw ecError('STORAGE_UNAVAILABLE', `state.json tdd/verification 字段不合法：${file}`, { file })
  }
  for (const g of ['G1', 'G2', 'G3']) {
    if (!parsed.gates[g] || typeof parsed.gates[g] !== 'object' || typeof parsed.gates[g].passed !== 'boolean') {
      throw ecError('STORAGE_UNAVAILABLE', `state.json 门字段不合法：${g}`, { file, gate: g })
    }
  }
  if (!STAGE_ORDER.includes(parsed.stage)) {
    throw ecError('STORAGE_UNAVAILABLE', `state.json stage 不合法：${parsed.stage}`, { file, stage: parsed.stage })
  }
  if (parsed.projectRoot && rootLockKey(normalizeProjectRoot(parsed.projectRoot)) !== rootLockKey(normalizeProjectRoot(projectRoot))) {
    throw ecError('STORAGE_UNAVAILABLE', `state.json 的 projectRoot 与请求根不一致`, { file, stateRoot: parsed.projectRoot, requestRoot: projectRoot })
  }
  return parsed
}

/**
 * 由 projectRoot 构造初始 EcState（CONTRACT §9，version=1）。
 * @param {string} projectRoot 项目根绝对路径
 * @returns {object} 初始状态（调用方拥有，可安全 mutate）
 */
export function initialState(projectRoot) {
  const root = normalizeProjectRoot(projectRoot)
  return {
    version: STATE_VERSION,
    projectRoot: root,
    stage: 'requirements',
    roleModel: 'two-tier',
    gateAuthority: roleDefaults.gateAuthority === 'user' ? 'user' : 'controller',
    decisionBasis: { G1: null, G2: null, goNoGo: null },
    memoryUpdatedByController: false,
    gateCompliance: null,
    gates: {
      G1: { passed: false, confirmedBy: 'controller', at: null, evidence: null },
      G2: { passed: false, confirmedBy: 'controller', at: null, evidence: null },
      G3: { passed: false, confirmedBy: 'agent', at: null, evidence: null },
    },
    artifacts: {
      prd: null, adr: null, contract: null, plan: null,
      brief: null, release: null, testReport: null, findings: null,
      progress: null,
    },
    plan: [],
    // FUSION-TDD/VERIFY：融合工程纪律——红绿灯状态与"证据先于断言"验证清单。
    tdd: { redRecorded: false, failingTest: null, redAt: null, greenAt: null },
    verification: { checks: [] }, // 每项 {command, outputDigest, at}
    pipeline: { role: null, status: 'pending', handoffs: {} },
    releaseDecision: null,
    metrics: { lastGate: null, blockCount: 0 },
    updatedAt: 0,
  }
}

/**
 * 工程状态服务：读写 state.json，封装门判定与推进（架构收敛后替代 SessionProjection）。
 * 所有写口都在本类；工具/命令经本类访问状态，不另存副本。
 */
export default class EcGate {
  /**
   * @param {object} [config={}] 插件 Config（gates 规则可覆盖默认）
   */
  constructor(config = {}) {
    // FIX-gates-deep-merge：逐门深合并。浅合并在只传 {G1:{requireEvidence:true}} 时
    // 会把 G1 的 requiredArtifacts/requireUserConfirm 冲掉 → 门被绕过（实测）。
    // 与 index.js apply() 的逐门合并口径一致。
    const merged = {}
    for (const g of ['G1', 'G2', 'G3']) {
      merged[g] = { ...DEFAULT_GATES[g], ...(config?.gates?.[g] || {}) }
    }
    this.gates = merged
  }

  /**
   * 读某项目的工程状态。缺文件返回 initialState，不写盘（读操作无副作用）。
   * @param {string} projectRoot 项目根绝对路径
   * @returns {object} EcState 快照（JSON；调用方不得 mutate）
   */
  async read(projectRoot) {
    const file = statePathOf(projectRoot)
    if (!(await backendExists(projectRoot, file))) return initialState(projectRoot)
    return parseStateText(await backendReadFile(projectRoot, file), projectRoot)
  }

  /**
   * 按 root 串行执行一段 read→mutate→write 临界区，杜绝并发丢更新。
   * @param {string} projectRoot 项目根
   * @param {() => Promise<unknown>} fn 临界区
   * @returns {Promise<unknown>} fn 的结果
   */
  async withRootLock(projectRoot, fn) {
    const key = rootLockKey(normalizeProjectRoot(projectRoot))
    const prev = rootWriteQueues.get(key) || Promise.resolve()
    const next = prev.then(fn, fn)
    rootWriteQueues.set(key, next)
    try { return await next } finally {
      if (rootWriteQueues.get(key) === next) rootWriteQueues.delete(key)
    }
  }

  /**
   * 写状态（内部唯一落盘口）：临时文件 + rename 原子替换，避免中途崩溃留下截断 JSON。
   * projectRoot 显式传入，不取 state 内部字段（防止陈旧的 state.projectRoot 写错项目）。
   * @param {object} state 完整 EcState
   * @param {string} [rootOverride] 显式项目根；缺省用 state.projectRoot（仅测试/内部调用）
   * @returns {string} state.json 绝对路径
   */
  async write(state, rootOverride) {
    const root = normalizeProjectRoot(rootOverride ?? state.projectRoot)
    return this.withRootLock(root, () => this._writeUnlocked(state, root))
  }

  /** 锁内实际落盘：tmp 名带单调+随机序列，失败清理 tmp 并抛 STORAGE_UNAVAILABLE。 */
  async _writeUnlocked(state, root) {
    const file = statePathOf(root)
    const dir = joinFor(root, STATE_DIR_NAME)
    await backendMkdir(root, dir)
    const tmp = `${file}.${process.pid}.${Date.now()}.${++tmpSeq}.${Math.random().toString(36).slice(2, 8)}.tmp`
    try {
      await backendWriteFile(root, tmp, JSON.stringify({ ...state, projectRoot: root }, null, 2) + '\n')
      await backendRename(root, tmp, file)
    } catch (e) {
      try { if (await backendExists(root, tmp)) await backendRm(root, tmp) } catch { /* 清理失败不掩盖主错 */ }
      throw ecError('STORAGE_UNAVAILABLE', `状态落盘失败：${e?.message ?? e}`, { file, cause: String(e?.message ?? e) })
    }
    return file
  }

  /**
   * 开新任务：把当前 state 归档到 .ec-state/history/，再把主 state 重置为初始态。
   * 工程记忆（.project_memory/）不动——换的是"本次任务的流程状态"，
   * 不是项目本身。归档保证误判也能恢复（history 内按时间戳命名，永不覆盖）。
   * @param {string} projectRoot 项目根
   * @returns {{ok:true, value:{archived:string, state:object}}|{ok:false, error:object}} Result
   */
  async resetForNewTask(projectRoot) {
    return this.withRootLock(projectRoot, async () => {
      try {
      const root = normalizeProjectRoot(projectRoot)
      if (!root) return fail(ecError('INVALID_INPUT', 'projectRoot 是空标签', { projectRoot }))
      const dir = joinFor(root, STATE_DIR_NAME)
      const file = statePathOf(root)
      let archived = null
      if (await backendExists(projectRoot, file)) {
        const text = await backendReadFile(projectRoot, file)
        // 归档前校验：坏 state 不归档成垃圾，但仍允许重置（返回错误让上层决定是否修）。
        try { JSON.parse(text) } catch {
          return fail(ecError('STORAGE_UNAVAILABLE', `state.json 解析失败，无法归档：${file}`, { file }))
        }
        const historyDir = joinFor(dir, 'history')
        await backendMkdir(projectRoot, historyDir)
        const stamp = new Date().toISOString().replace(/[:.]/g, '-')
        archived = joinFor(historyDir, `state-${stamp}.json`)
        await backendWriteFile(projectRoot, archived, text)
      }
      const fresh = initialState(root)
      await this._writeUnlocked(fresh, root)
      return ok({ archived, state: fresh })
      } catch (e) {
      return fail(ecError('STORAGE_UNAVAILABLE', `开新任务重置失败：${e?.message ?? e}`, {}))
      }
    })
  }

  /**
   * 校验门是否满足放行条件（封装 rules.checkGate，规则来自 Config）。
   * @param {string} projectRoot 项目根
   * @param {string} gateId G1|G2|G3
   * @returns {{ok: true}|{ok: false, error: object}} Result
   */
  async check(projectRoot, gateId) {
    const state = await this.read(projectRoot)
    return checkGate(gateId, state, this.gates[gateId])
  }

  /**
   * 记录门放行（G1/G2；go-no-go 走 confirmGoNoGo）。G3 不接受本路径。
   * 默认 gateAuthority='controller'：主控完全代人行拍板，须提供 decisionBasis 落盘依据指针；
   * gateAuthority='user'（可选）：须人点确认卡（meta.userConfirmed===true）。
   * @param {string} projectRoot 项目根
   * @param {string} gateId 门 id
   * @param {{at?: number, evidence?: string, decisionBasis?: string, userConfirmed?: boolean}} [meta]
   * @returns {{ok: true, value: object}|{ok: false, error: object}} Result<EcState, EcError>
   */
  async confirmGate(projectRoot, gateId, meta = {}) {
    if (gateId === 'G3') {
      return fail(ecError('INVALID_INPUT', 'G3 不接受拍板路径，须走 confirmG3 提供命令证据', { gateId }))
    }
    if (!Object.hasOwn(this.gates, gateId)) {
      return fail(ecError('INVALID_INPUT', `未知门 ${gateId}`, { gateId }))
    }
    return this.withRootLock(projectRoot, async () => {
    const state = await this.read(projectRoot)
    if (gateId === 'G2' && !state.gates.G1.passed) {
      return fail(ecError('GATE_ORDER', 'G1 未过，不能先确认 G2', { gateId, prerequisite: 'G1' }))
    }
    const artifacts = state.artifacts
    const missing = (this.gates[gateId].requiredArtifacts || []).filter((k) => !artifacts[k])
    if (missing.length) {
      return fail(ecError('MISSING_ARTIFACT', `门 ${gateId} 缺交接物：${missing.join(', ')}`, { gateId, missingArtifacts: missing }))
    }
    const rule = this.gates[gateId]
    if (rule.requireEvidence && !String(meta.evidence ?? '').trim()) {
      return fail(ecError('NO_EVIDENCE', `门 ${gateId} 配置要求真实命令输出证据（evidence）`, { gateId }))
    }
    const byController = (state.gateAuthority ?? 'controller') === 'controller' && !rule.requireUserConfirm
    const basis = String(meta.decisionBasis ?? '').trim()
    if (byController) {
      if (!basis) {
        return fail(ecError('NO_DECISION_BASIS', `门 ${gateId} 须主控拍板并给落盘依据指针 decisionBasis（PRD/ADR 段落）`, { gateId }))
      }
      state.decisionBasis[gateId] = basis.slice(0, 500)
    } else if (meta.userConfirmed !== true) {
      return fail(ecError('NOT_USER_CONFIRMED', `门 ${gateId} 须人确认：确认卡点击后由 Host 命令传入 userConfirmed=true`, { gateId }))
    }
    state.gates[gateId] = {
      passed: true,
      confirmedBy: byController ? 'controller' : 'user',
      at: Number.isFinite(meta.at) && meta.at > 0 ? meta.at : Date.now(),
      evidence: meta.evidence ?? null,
    }
    state.stage = advanceStage(state.stage, GATE_TARGET_STAGE[gateId])
    state.metrics.lastGate = gateId
    state.updatedAt = Date.now()
    try {
      await this._writeUnlocked(state, projectRoot)
      return ok(state)
    } catch (e) {
      return fail(ecError('STORAGE_UNAVAILABLE', `状态落盘失败：${e?.message ?? e}`, { gateId }))
    }
    })
  }

  /**
   * 发布 go/no-go：默认主控代行拍板并落盘依据；部署前检查门（发布三件套齐）由调用方/文档纪律核验。
   * @param {string} projectRoot 项目根
   * @param {'approve'|'reject'} decision 决策
   * @param {string} decisionBasis 落盘依据指针（发布记录段落；controller 模式必填）
   * @param {{userConfirmed?: boolean}} [opts] user 模式须人确认卡点过
   * @returns {{ok: true, value: object}|{ok: false, error: object}} Result<EcState, EcError>
   */
  async confirmGoNoGo(projectRoot, decision, decisionBasis = '', opts = {}) {
    // 缺省决策默认危险：HTTP 未传默认 no-go、/ec 未传默认 approve，故强制显式 approve/reject。
    if (decision !== 'approve' && decision !== 'reject') {
      return fail(ecError('INVALID_INPUT', 'go/no-go 决策须显式 approve 或 reject', { decision }))
    }
    return this.withRootLock(projectRoot, async () => {
    const state = await this.read(projectRoot)
    const pending = state?.artifacts?.brief && state?.artifacts?.findings
    if (!pending && state.stage !== 'delivery' && state.stage !== 'release') {
      return fail(ecError('GATE_ORDER', '评审交接物未齐、未到 delivery，不能 go/no-go', { stage: state.stage }))
    }
    const byController = (state.gateAuthority ?? 'controller') === 'controller'
    const basis = String(decisionBasis ?? '').trim()
    if (byController && !basis) {
      return fail(ecError('NO_DECISION_BASIS', 'go/no-go 须主控拍板并给落盘依据指针（发布记录段落）', {}))
    }
    if (!byController && opts.userConfirmed !== true) {
      return fail(ecError('NOT_USER_CONFIRMED', 'go/no-go 须人确认：请点确认卡或传入 userConfirmed=true', {}))
    }
    state.releaseDecision = decision === 'approve' ? 'go' : 'no-go'
    state.stage = state.releaseDecision === 'go' ? 'release' : 'delivery'
    if (basis) state.decisionBasis.goNoGo = basis.slice(0, 500)
    state.updatedAt = Date.now()
    try {
      await this._writeUnlocked(state, projectRoot)
      return ok(state)
    } catch (e) {
      return fail(ecError('STORAGE_UNAVAILABLE', `发布决策落盘失败：${e?.message ?? e}`, {}))
    }
    })
  }

  /**
   * 登记「主控已更新工程记忆目录至最新」（审计提示的落点，不机械拦截 ec_memory）。
   * @param {string} projectRoot 项目根
   * @returns {{ok: true, value: object}|{ok: false, error: object}} Result<EcState, EcError>
   */
  async recordMemoryUpdated(projectRoot) {
    return this.withRootLock(projectRoot, async () => {
    const state = await this.read(projectRoot)
    state.memoryUpdatedByController = true
    state.updatedAt = Date.now()
    try {
      await this._writeUnlocked(state, projectRoot)
      return ok(state)
    } catch (e) {
      return fail(ecError('STORAGE_UNAVAILABLE', `记忆更新登记失败：${e?.message ?? e}`, {}))
    }
    })
  }

  /**
   * 收尾门合规硬判定（二元，见内嵌 skill `skill/core/gates.md` §2）。
   * 复用 `.project_memory/tmp/GATE-LOG.md` 六字段 JSON 行，不另起台账。
   * @param {string} projectRoot 项目根
   * @returns {Promise<{ok: true, ...gateCompliance}>}
   */
  async checkCompliance(projectRoot) {
    const state = await this.read(projectRoot)
    const logPath = joinFor(projectRoot, '.project_memory', 'tmp', 'GATE-LOG.md')
    let lines = []
    try {
      if (await backendExists(projectRoot, logPath)) {
        lines = String(await backendReadFile(projectRoot, logPath)).split('\n').filter(Boolean).map((l) => {
          try { return JSON.parse(l) } catch { return null }
        }).filter(Boolean)
      }
    } catch { /* 读不到按空日志处理，判定会报缺行 */ }
    const result = gateComplianceOf(state, lines)
    // 纯计算：只读不写 state.json，绕过写口守卫的路径也不会产生落盘副作用。
    return { ok: true, ...result }
  }

  /**
   * FUSION-TDD：记录 TDD 红灯（失败测试）——生产代码之前的硬证据。
   * @param {string} projectRoot 项目根
   * @param {{failingTest: string, outputDigest?: string}} tdd 失败测试指针与输出摘要
   * @returns {{ok:true,value:object}|{ok:false,error:object}} Result
   */
  async recordTdd(projectRoot, tdd) {
    const failingTest = String(tdd?.failingTest ?? '').trim()
    if (!failingTest) return fail(ecError('INVALID_INPUT', 'TDD 红灯须给 failingTest（失败测试文件/用例指针）', {}))
    return this.withRootLock(projectRoot, async () => {
      try {
      const state = await this.read(projectRoot)
      state.tdd = {
        redRecorded: true,
        failingTest: failingTest.slice(0, 500),
        redOutput: String(tdd.outputDigest ?? '').slice(0, 500) || null,
        redAt: Date.now(),
        greenAt: null,
      }
      state.updatedAt = Date.now()
      await this._writeUnlocked(state, projectRoot)
      return ok(state)
      } catch (e) {
      return fail(ecError('STORAGE_UNAVAILABLE', `TDD 记录失败：${e?.message ?? e}`, {}))
      }
    })
  }

  /**
   * 记录 TDD 绿灯（测试转绿，附真实输出摘要）。
   * @param {string} projectRoot 项目根
   * @param {{outputDigest?: string}} tdd
   * @returns {{ok:true,value:object}|{ok:false,error:object}} Result
   */
  async recordGreen(projectRoot, tdd) {
    return this.withRootLock(projectRoot, async () => {
    const state = await this.read(projectRoot)
    if (!state.tdd?.redRecorded) {
      return fail(ecError('TDD_RED_MISSING', '未有 TDD 红灯记录，不能记绿灯', {}))
    }
    state.tdd.greenAt = Date.now()
    state.tdd.greenOutput = String(tdd?.outputDigest ?? '').slice(0, 500) || null
    state.updatedAt = Date.now()
    try { await this._writeUnlocked(state, projectRoot); return ok(state) } catch (e) {
      return fail(ecError('STORAGE_UNAVAILABLE', `绿灯记录失败：${e?.message ?? e}`, {}))
    }
    })
  }

  /**
   * FUSION-VERIFY：记录一条验证证据（命令 + 新鲜输出摘要）——"证据先于断言"的机械落点。
   * @param {string} projectRoot 项目根
   * @param {{command: string, outputDigest: string}} evidence
   * @returns {{ok:true,value:object}|{ok:false,error:object}} Result
   */
  async recordVerify(projectRoot, evidence) {
    const command = String(evidence?.command ?? '').trim()
    const outputDigest = String(evidence?.outputDigest ?? '').trim()
    if (!command || !outputDigest) {
      return fail(ecError('NO_EVIDENCE', '验证须给 command 与 outputDigest（本次真实运行的输出摘要）', {}))
    }
    return this.withRootLock(projectRoot, async () => {
      try {
      const state = await this.read(projectRoot)
      if (!Array.isArray(state.verification?.checks)) state.verification = { checks: [] }
      state.verification.checks.push({ command: command.slice(0, 240), outputDigest: outputDigest.slice(0, 240), at: Date.now() })
      if (state.verification.checks.length > 50) state.verification.checks = state.verification.checks.slice(-50)
      state.updatedAt = Date.now()
      await this._writeUnlocked(state, projectRoot)
      return ok(state)
      } catch (e) {
      return fail(ecError('STORAGE_UNAVAILABLE', `验证记录失败：${e?.message ?? e}`, {}))
      }
    })
  }

  /**
   * 记录 G3 窄检通过（需真实命令输出证据；confirmBy=agent）。
   * @param {string} projectRoot 项目根
   * @param {{command: string, outputDigest: string}} evidence 命令与输出摘要（非全文）
   * @returns {{ok: true, value: object}|{ok: false, error: object}} Result<EcState, EcError>
   */
  async confirmG3(projectRoot, evidence) {
    if (!evidence || typeof evidence.command !== 'string' || !evidence.command.trim()
      || typeof evidence.outputDigest !== 'string' || !evidence.outputDigest.trim()) {
      return fail(ecError('NO_EVIDENCE', 'G3 须提供 command 与 outputDigest（与 verify 同形；不接受 evidence 字符串或 :: 分隔）', { gate: 'G3' }))
    }
    return this.withRootLock(projectRoot, async () => {
    const state = await this.read(projectRoot)
    // 门序：G3 须在 G2 之后确认。
    if (!state.gates.G2.passed) {
      return fail(ecError('GATE_ORDER', 'G2 未过，不能先确认 G3', { gate: 'G3', prerequisite: 'G2' }))
    }
    // FUSION-TDD/VERIFY 机械门：没有红灯记录、没有验证清单，不许过 G3。
    // 无兼容：字段缺失 = 没做 = 拦，不因旧 state 形状放行。
    if (!state.tdd?.redRecorded) {
      return fail(ecError('TDD_RED_MISSING', 'G3 被拦：没有 TDD 红灯记录，先写失败测试并调 ec_stage(mode="tdd")', { gate: 'G3' }))
    }
    if (!Array.isArray(state.verification?.checks) || state.verification.checks.length === 0) {
      return fail(ecError('VERIFY_MISSING', 'G3 被拦：没有验证证据，先跑验证命令并调 ec_stage(mode="verify")', { gate: 'G3' }))
    }
    state.gates.G3 = {
      passed: true,
      confirmedBy: 'agent',
      at: Date.now(),
      // FIX-g3-evidence：分别截断命令与摘要，再拼接——整体 slice(0,500) 会在命令过长时
      // 把命令+摘要整段尾部截掉，G3 证据只剩半条命令，摘要语义丢失（实测）。
      evidence: `${String(evidence.command ?? '').slice(0, 240)} :: ${String(evidence.outputDigest ?? '').slice(0, 240)}`,
    }
    state.stage = advanceStage(state.stage, 'testing')
    // G3 已过且测试报告已落盘时直接推进到 review，使评审岗在面板上可见可达。
    if (state.artifacts.testReport) state.stage = 'review'
    state.metrics.lastGate = 'G3'
    state.updatedAt = Date.now()
    try {
      // write() 返回落盘路径；Result.value 按 CONTRACT 应为 EcState，供工具/命令直接读取 stage/gates。
      await this._writeUnlocked(state, projectRoot)
      return ok(state)
    } catch (e) {
      return fail(ecError('STORAGE_UNAVAILABLE', `状态落盘失败：${e?.message ?? e}`, { gate: 'G3' }))
    }
    })
  }

  /**
   * 落盘结构化 PLAN 单元——state.plan 的唯一写入口（历史缺口：此前只有 update() 能
   * "改已存在的单元"，没有任何入口能"新增单元"，agent 写完 PLAN.md 后 state.plan 永远 []）。
   * @param {string} projectRoot 项目根
   * @param {Array<{id:string,target?:string,ownerFiles?:string[],acceptance?:string,status?:string,constraints?:string[]}>} units 单元数组
   * @returns {{ok:true,value:object}|{ok:false,error:object}} Result<EcState, EcError>
   */
  async setPlan(projectRoot, units) {
    if (!Array.isArray(units)) {
      return fail(ecError('INVALID_INPUT', 'PLAN 单元须为数组', {}))
    }
    if (units.length > 50) {
      return fail(ecError('INVALID_INPUT', 'PLAN 单元数超过上限 50', { count: units.length }))
    }
    const normalized = []
    const seen = new Set()
    for (const [i, u] of units.entries()) {
      if (!u || typeof u !== 'object' || Array.isArray(u)) {
        return fail(ecError('INVALID_INPUT', `PLAN 单元 #${i + 1} 不是对象`, { index: i }))
      }
      const id = String(u.id ?? '').trim()
      if (!id) return fail(ecError('INVALID_INPUT', `PLAN 单元 #${i + 1} 缺 id`, { index: i }))
      if (seen.has(id)) return fail(ecError('INVALID_INPUT', `PLAN 单元 id 重复：${id}`, { index: i, id }))
      seen.add(id)
      const ownerFiles = u.ownerFiles == null ? [] : u.ownerFiles
      if (!Array.isArray(ownerFiles) || ownerFiles.some((f) => typeof f !== 'string')) {
        return fail(ecError('INVALID_INPUT', `PLAN 单元 ${id} 的 ownerFiles 须为字符串数组`, { id }))
      }
      const status = u.status == null ? 'todo' : String(u.status)
      if (!['todo', 'doing', 'done'].includes(status)) {
        return fail(ecError('INVALID_INPUT', `PLAN 单元 ${id} 状态非法：${status}`, { id, status }))
      }
      const constraints = u.constraints == null ? [] : u.constraints
      if (!Array.isArray(constraints) || constraints.some((c) => typeof c !== 'string')) {
        return fail(ecError('INVALID_INPUT', `PLAN 单元 ${id} 的 constraints 须为字符串数组`, { id }))
      }
      normalized.push({
        id,
        target: String(u.target ?? '').slice(0, 300),
        ownerFiles: ownerFiles.slice(0, 100),
        acceptance: String(u.acceptance ?? '').slice(0, 300),
        status,
        constraints: constraints.filter((c) => c.trim()).slice(0, 100),
      })
    }
    return this.withRootLock(projectRoot, async () => {
    try {
      const state = await this.read(projectRoot)
      state.plan = normalized
      state.updatedAt = Date.now()
      await this._writeUnlocked(state, projectRoot)
      return ok(state)
    } catch (e) {
      return fail(ecError('STORAGE_UNAVAILABLE', `PLAN 落盘失败：${e?.message ?? e}`, {}))
    }
    })
  }

  /**
   * 更新交接物路径指针或 PLAN 单元状态（路径须落在 projectRoot 标签内，防 .. 穿越）。
   * @param {string} projectRoot 项目根
   * @param {{artifact?: string, path?: string, planId?: string, planStatus?: string,
   *         constraints?: string[]}} patch 变更（constraints=检索套用命中的记忆条目 id，随 planId 更新）
   * @returns {{ok: true, value: object}|{ok: false, error: object}} Result<EcState, EcError>
   */
  async update(projectRoot, patch = {}) {
    return this.withRootLock(projectRoot, async () => {
    const state = await this.read(projectRoot)
    if (patch.artifact) {
      if (!Object.hasOwn(ARTIFACT_FILES, patch.artifact)) {
        return fail(ecError('INVALID_INPUT', `未知交接物键 ${patch.artifact}`, { artifact: patch.artifact }))
      }
      const safe = patch.path ? safePathWithin(patch.path, projectRoot) : null
      if (!safe) {
        return fail(ecError('PATH_OUT_OF_ROOT', `交接物路径越出项目根：${patch.path}`, { artifact: patch.artifact, path: patch.path }))
      }
      state.artifacts[patch.artifact] = safe
      // 面板按 role 键读 handoffs（CONTRACT §9）；同一 role 多交接物时保留最新落盘的路径。
      const roleKey = ARTIFACT_TO_ROLE[patch.artifact]
      if (roleKey) state.pipeline.handoffs[roleKey] = safe
      // 测试报告登记后，若 G3 已过且处于 testing，自动推进到 review（评审岗阶段可达）。
      if (patch.artifact === 'testReport' && state.gates.G3.passed && state.stage === 'testing') {
        state.stage = 'review'
      }
    }
    if (patch.planId) {
      const unit = state.plan.find((u) => u.id === patch.planId)
      if (!unit) return fail(ecError('INVALID_INPUT', `PLAN 单元不存在：${patch.planId}`, { planId: patch.planId }))
      if (patch.planStatus && !['todo', 'doing', 'done'].includes(patch.planStatus)) {
        return fail(ecError('INVALID_INPUT', `非法 PLAN 状态：${patch.planStatus}`, { planId: patch.planId, status: patch.planStatus }))
      }
      if (patch.planStatus) unit.status = patch.planStatus
      if (Array.isArray(patch.constraints)) {
        unit.constraints = patch.constraints.filter((id) => typeof id === 'string').slice(0, 100)
      }
    }
    state.updatedAt = Date.now()
    try {
      // write() 返回落盘路径；Result.value 按 CONTRACT 应为 EcState，供工具/命令直接读取 stage/gates。
      await this._writeUnlocked(state, projectRoot)
      return ok(state)
    } catch (e) {
      return fail(ecError('STORAGE_UNAVAILABLE', `状态落盘失败：${e?.message ?? e}`, {}))
    }
    })
  }

  /**
   * 返回当前应启动的下一个岗位（封装 rules.nextRole，透传形态 B 三道门参数）。
   * @param {string} projectRoot 项目根
   * @param {{capabilities?: {subagent?: boolean}, thresholds?: {minFilesForParallel?: number}}} [opts]
   * @returns {{role: string}|{role: null, blockedBy: string}|
   *   {role: 'developer', roles: string[], mode: 'B', units: Array<{id: string, ownerFiles: string[]}>}}
   */
  async nextRole(projectRoot, opts = {}) {
    // Config 阈值作默认，调用方显式传的字段覆盖；能力门仍由 rules 默认开。
    const merged = {
      capabilities: { ...roleDefaults.capabilities, ...opts.capabilities },
      thresholds: { ...roleDefaults.thresholds, ...opts.thresholds },
    }
    return nextRole(await this.read(projectRoot), DEFAULT_PIPELINE, merged)
  }

  /**
   * 主控登记当前实际在岗岗位（面板流水线活动节点的权威来源）。
   * @param {string} projectRoot 项目根
   * @param {string|null} role 六执行岗之一；null 表示无在岗岗位
   * @returns {{ok: true, value: object}|{ok: false, error: object}} Result
   */
  async setPipelineRole(projectRoot, role) {
    const next = role === null || role === undefined || role === '' ? null : String(role)
    if (next !== null && !ROLE_TIERS.execution.includes(next)) {
      return fail(ecError('INVALID_INPUT', `未知执行岗位：${next}`, { role: next }))
    }
    return this.withRootLock(projectRoot, async () => {
      const state = await this.read(projectRoot)
      state.pipeline.role = next
      state.pipeline.status = next ? 'running' : 'pending'
      state.updatedAt = Date.now()
      try {
        await this._writeUnlocked(state, projectRoot)
        return ok(state)
      } catch (e) {
        return fail(ecError('STORAGE_UNAVAILABLE', `登记在岗岗位失败：${e?.message ?? e}`, { role: next }))
      }
    })
  }

  /**
   * 计算从当前阶段到目标阶段须过的门（封装 rules.gatesBetween）。
   * @param {string} from 当前阶段
   * @param {string} to 目标阶段
   * @returns {string[]} 门 id 列表
   */
  gatesBetween(from, to) {
    return gatesBetween(from, to)
  }
}
