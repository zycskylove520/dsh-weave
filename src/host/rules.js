/**
 * rules.js —— 织造门规则纯函数集（CONTRACT §2.1）。
 * 无 ctx / fs 依赖；工具、命令、面板共用这一份判定。错误码见 CONTRACT §4.1。
 *
 * 固定两层八角色：前台（第 0 岗）→ 主控（第 1 岗）→ 六执行岗（第 2–7 岗）。
 * DSH 原生支持多 agent 与异步委派，不做能力分流、不做同步降级。
 */
import { posix } from 'node:path'

/**
 * 两层八角色（固定；无能力分流）。
 * @type {Readonly<{frontDesk: string, controller: string, execution: string[]}>}
 */
export const ROLE_TIERS = Object.freeze({
  frontDesk: 'front-desk',
  controller: 'controller',
  execution: Object.freeze(['product', 'architect', 'developer', 'tester', 'reviewer', 'ops']),
})

/**
 * 门标识 → 该门放行后进入的阶段（CONTRACT §9 stage 枚举）。
 * @type {Record<string, string>}
 */
export const GATE_TARGET_STAGE = Object.freeze({ G1: 'design', G2: 'coding', G3: 'testing' })

/**
 * 阶段推进顺序；gatesBetween 用它在两个 stage 间取区间。
 * @type {string[]}
 */
export const STAGE_ORDER = ['requirements', 'design', 'coding', 'testing', 'review', 'delivery', 'release']

/**
 * 默认六执行岗顺序表。outputs 是该岗位准出交接物键；全部落盘才算该岗位完成，部分落盘则阻塞在缺失键上。
 * 前台/主控不在此表内：它们是贯穿全程的两层管理角色（见 ROLE_TIERS）。
 * @type {ReadonlyArray<{role: string, outputs: string[]}>}
 */
export const DEFAULT_PIPELINE = Object.freeze([
  { role: 'product', outputs: ['prd'] },
  { role: 'architect', outputs: ['adr', 'contract'] },
  { role: 'developer', outputs: ['plan'] },
  { role: 'tester', outputs: ['testReport'] },
  { role: 'reviewer', outputs: ['brief', 'findings'] },
  { role: 'ops', outputs: ['release'] },
])

/**
 * 判定单个门是否满足放行条件（纯函数）。
 * gateAuthority='controller'（默认）：G1/G2 须主控拍板并落盘 decisionBasis 依据指针；
 * gateAuthority='user'（可选 DSH 确认卡）：G1/G2 须人点确认卡（confirmedBy='user' 且有 at）。
 * G3 无条件要求红灯 + 新鲜验证证据。
 * @param {string} gateId 门标识 G1|G2|G3
 * @param {object} state 当前工程状态（只读，不得修改）
 * @param {{requiredArtifacts: string[], requireUserConfirm: boolean, requireEvidence: boolean}} rule 该门的 Config 规则
 * @returns {{ok: true} | {ok: false, error: {code: string, message: string, details: object}}}
 */
export function checkGate(gateId, state, rule) {
  const fail = (code, message, details) => ({ ok: false, error: { code, message, details } })

  if (!Object.hasOwn(GATE_TARGET_STAGE, gateId)) {
    return fail('INVALID_INPUT', `未知门标识 ${String(gateId)}`, { gateId })
  }

  const gate = state?.gates?.[gateId] ?? {}
  const artifacts = state?.artifacts ?? {}
  const missingArtifacts = (Array.isArray(rule?.requiredArtifacts) ? rule.requiredArtifacts : [])
    .filter((key) => !artifacts[key])

  if (missingArtifacts.length > 0) {
    return fail('MISSING_ARTIFACT', `门 ${gateId} 缺交接物：${missingArtifacts.join(', ')}`, { gateId, missingArtifacts })
  }
  if (gateId !== 'G3' && rule?.requireUserConfirm && (gate.confirmedBy !== 'user' || gate.at == null)) {
    return fail('NOT_USER_CONFIRMED', `门 ${gateId} 配置要求人确认，当前确认方=${gate.confirmedBy ?? 'null'} at=${gate.at ?? 'null'}`, { gateId })
  }
  if (gateId !== 'G3' && !rule?.requireUserConfirm && (state?.gateAuthority ?? 'controller') === 'controller') {
    if (gate.confirmedBy !== 'controller' || gate.at == null) {
      return fail('NOT_CONTROLLER_CONFIRMED', `门 ${gateId} 须主控代行拍板并落盘依据`, { gateId })
    }
    if (!String(state?.decisionBasis?.[gateId] ?? '').trim()) {
      return fail('NO_DECISION_BASIS', `门 ${gateId} 缺主控拍板依据指针（PRD/ADR 段落）`, { gateId })
    }
  } else if (gateId !== 'G3' && ((state?.gateAuthority ?? 'controller') === 'user' || rule?.requireUserConfirm)
    && (gate.confirmedBy !== 'user' || gate.at == null)) {
    return fail('NOT_USER_CONFIRMED', `门 ${gateId} 需要人确认，当前确认方=${gate.confirmedBy ?? 'null'} at=${gate.at ?? 'null'}`, { gateId })
  }
  if (rule?.requireEvidence && !gate.evidence) {
    return fail('NO_EVIDENCE', `门 ${gateId} 缺真实命令输出证据`, { gateId })
  }
  if (gateId === 'G3' && !state?.tdd?.redRecorded) {
    return fail('TDD_RED_MISSING', '门 G3 缺 TDD 红灯证据：写生产代码前须先有失败测试并调 ec_stage(mode="tdd") 记录', { gateId })
  }
  if (gateId === 'G3' && (!Array.isArray(state?.verification?.checks) || state.verification.checks.length === 0)) {
    return fail('VERIFY_MISSING', '门 G3 缺验证清单：宣称完成前须调 ec_stage(mode="verify") 落至少一条「命令+输出摘要」证据', { gateId })
  }
  if (!gate.passed) {
    return fail('GATE_NOT_PASSED', `门 ${gateId} 尚未记录放行`, { gateId })
  }
  return { ok: true }
}

/**
 * 按严格六执行岗顺序返回下一个应启动的岗位（纯函数）。
 * 仅当上游交接物在 state.json 中已登记指针（非 null）时放行该岗位；
 * 本岗位交接物部分落盘则阻塞在缺失键上（如 architect 有 ADR 缺 CONTRACT）。
 * 下一岗位为 developer 且满足并行三条件时返回形态 B（研发岗内部并行单元），否则形态 A。
 *
 * 注意：本函数是交接物驱动的岗位推进，门（G1/G2/G3）是工具层机械闸门与纪律，
 * nextRole 不消费 gates，门状态由 ec_stage 查询暴露。
 * @param {object} state 当前状态
 * @param {ReadonlyArray<{role: string, outputs: string[]}>} [order=DEFAULT_PIPELINE] 岗位顺序表
 * @param {{capabilities?: {subagent?: boolean}, thresholds?: {minFilesForParallel?: number}}} [opts]
 * @returns {{role: string} | {role: null, blockedBy: string} |
 *   {role: 'developer', roles: string[], mode: 'B', units: Array<{id: string, ownerFiles: string[]}>}}
 */
export function nextRole(state, order = DEFAULT_PIPELINE, opts = {}) {
  const artifacts = state?.artifacts ?? {}
  for (const entry of order) {
    const outputs = Array.isArray(entry.outputs) ? entry.outputs : []
    const present = outputs.filter((key) => artifacts[key])
    if (present.length === outputs.length) continue
    if (present.length === 0) {
      if (entry.role === 'developer') {
        const units = parallelUnits(state, opts)
        if (units) {
          return { role: 'developer', roles: units.map((u) => u.id), mode: 'B', units }
        }
      }
      return { role: entry.role }
    }
    const missing = outputs.find((key) => !artifacts[key])
    return { role: null, blockedBy: missing }
  }
  return { role: null, blockedBy: 'all-complete' }
}

/**
 * 并行三条件判定（能力门 + 收益门 + ownerFiles 不重叠）：满足则返回可并行的 todo 单元，否则 null（调用方退回形态 A）。
 * @param {object} state 当前状态
 * @param {{capabilities?: {subagent?: boolean}, thresholds?: {minFilesForParallel?: number}}} opts
 * @returns {Array<{id: string, ownerFiles: string[]}>|null}
 */
function parallelUnits(state, opts) {
  if (opts?.capabilities?.subagent === false) return null
  const plan = Array.isArray(state?.plan) ? state.plan : []
  const candidates = plan.filter((u) => u?.status === 'todo')
  const active = plan.filter((u) => u?.status === 'todo' || u?.status === 'doing')
  const threshold = Number.isFinite(opts?.thresholds?.minFilesForParallel)
    ? opts.thresholds.minFilesForParallel
    : 2
  if (candidates.length < threshold || candidates.length < 2) return null
  if (active.some((u) => !Array.isArray(u.ownerFiles) || u.ownerFiles.length === 0)) return null
  const seen = new Set()
  const ids = new Set()
  for (const u of active) {
    if (ids.has(u.id)) return null
    ids.add(u.id)
    for (const file of u.ownerFiles) {
      const key = posix.normalize(String(file).replace(/\\/g, '/')).toLowerCase().replace(/\/+$/, '')
      if (seen.has(key)) return null
      seen.add(key)
    }
  }
  return candidates.map((u) => ({ id: u.id, ownerFiles: [...u.ownerFiles] }))
}

/**
 * 计算从当前阶段推进到目标阶段前必须通过的全部门（纯函数）。
 * @param {string} from 当前阶段
 * @param {string} to 目标阶段
 * @returns {string[]} 需通过的门 id 列表，顺序即推进顺序
 */
export function gatesBetween(from, to) {
  const a = STAGE_ORDER.indexOf(from)
  const b = STAGE_ORDER.indexOf(to)
  if (a < 0 || b <= a) return []

  const gates = []
  for (let i = a; i < b; i += 1) {
    const targetStage = STAGE_ORDER[i + 1]
    for (const [gateId, stage] of Object.entries(GATE_TARGET_STAGE)) {
      if (stage === targetStage && !gates.includes(gateId)) gates.push(gateId)
    }
  }
  return gates
}

/**
 * 收尾门合规硬判定（二元，见内嵌 skill `skill/core/gates.md` §2）。
 * 复用现有 GATE-LOG 六字段（不另起台账），核验：
 *  1) 覆盖：G1/G2/G3 均已 passed 且在 GATE-LOG 有对应行且无「绕过」；涉及上线再加 goNoGo；
 *  2) 依据：G1/G2（及 goNoGo）有 decisionBasis 落盘指针；G3 有证据命令与验证清单；
 *  3) 拦住闭合：凡「拦住」行之后有同门「通过」行；
 *  4) 收尾三项硬判据全真：门合规 + 两层角色模型 + 主控已更新工程记忆。
 * @param {object} state EcState
 * @param {Array<object>} gateLog GATE-LOG 解析后的记录数组（按写入顺序）
 * @returns {{passed: boolean, missing: string[], checks: {coverage: boolean, basis: boolean, closure: boolean, triad: boolean}}}
 */
export function gateComplianceOf(state, gateLog = []) {
  const missing = []
  const logs = Array.isArray(gateLog) ? gateLog : []
  const gates = (state?.gates ?? {})
  const basis = state?.decisionBasis ?? {}
  const needsGoNoGo = state?.releaseDecision != null || state?.artifacts?.release || state?.stage === 'release'

  // 1) 覆盖
  let coverage = true
  for (const g of ['G1', 'G2', 'G3']) {
    if (!gates[g]?.passed) { coverage = false; missing.push(`${g} 未放行`) }
    const bypassed = logs.some((r) => r.gate === g && r.outcome === '绕过')
    const passedRow = logs.some((r) => r.gate === g && r.outcome === '通过')
    if (bypassed || !passedRow) { coverage = false; missing.push(`${g} 在 GATE-LOG 无「通过」行或存在「绕过」`) }
  }
  if (needsGoNoGo && !state?.releaseDecision) { coverage = false; missing.push('go-no-go 未拍板') }

  // 2) 依据（controller 模式须主控 decisionBasis；user 模式须人确认时刻）
  let basisOk = true
  const byUser = (state?.gateAuthority ?? 'controller') === 'user'
  for (const g of ['G1', 'G2']) {
    if (byUser) {
      if (gates[g]?.confirmedBy !== 'user' || gates[g]?.at == null) {
        basisOk = false; missing.push(`${g} 缺人确认`)
      }
    } else if (!String(basis[g] ?? '').trim() || gates[g]?.confirmedBy !== 'controller') {
      basisOk = false; missing.push(`${g} 缺主控拍板依据指针`)
    }
  }
  if (needsGoNoGo && !byUser && !String(basis.goNoGo ?? '').trim()) {
    basisOk = false; missing.push('go-no-go 缺主控拍板依据指针')
  }
  if (!String(gates.G3?.evidence ?? '').trim() || !Array.isArray(state?.verification?.checks) || state.verification.checks.length === 0) {
    basisOk = false; missing.push('G3 缺验证证据指针')
  }
  // PLAN.md 已登记指针但 state.plan 为空 = 只写 md 未调 ec_stage(mode="plan") 同步；
  // 面板「计划」与形态B并行都读 state.plan，过去无门校验导致该字段长期静默空置。
  if (state?.artifacts?.plan && !(Array.isArray(state?.plan) && state.plan.length)) {
    basisOk = false; missing.push('PLAN.md 已登记但 state.plan 为空（须调 ec_stage(mode="plan", units) 同步）')
  }
  if (Array.isArray(state?.plan) && state.plan.length > 0 && state.plan.some((u) => u?.status !== 'done')) {
    basisOk = false; missing.push('state.plan 存在未标 done 的单元（交付前须同步单元状态为 done）')
  }

  // 3) 拦住闭合：每条拦住行之后须有同门「通过」行
  let closure = true
  logs.forEach((row, idx) => {
    if (row?.outcome === '拦住') {
      const laterPass = logs.slice(idx + 1).some((r) => r.gate === row.gate && r.outcome === '通过')
      if (!laterPass) { closure = false; missing.push(`${row.gate} 的「拦住」行未闭合`) }
    }
  })

  // 4) 收尾三项硬判据
  const triad = state?.roleModel === 'two-tier' && state?.memoryUpdatedByController === true && coverage && basisOk && closure
  if (state?.roleModel !== 'two-tier') missing.push('角色模型非两层八角色')
  if (state?.memoryUpdatedByController !== true) missing.push('主控尚未登记工程记忆已更新')

  return { passed: missing.length === 0 && triad, missing, checks: { coverage: coverage && (!needsGoNoGo || Boolean(state.releaseDecision)), basis: basisOk, closure, triad } }
}
