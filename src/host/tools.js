/**
 * tools.js —— 四个核心工具 spec（宿主 defineTool 属性映射 DSL，CONTRACT §3）。
 * 经 createEcTools({store, gate}) 注入工厂装配；无模块级全局单例、无本地伪等价兜底。
 * parameters 根即属性表，必填用属性级 required:true；显式 object 必须 additionalProperties:boolean。
 */
import EcGate, { ecError, initialState, resolveAllowedRoot, normalizeToolError, statePathOf } from './gate-service.js'
import { artifactAction } from './artifacts.js'
import { memoryAction } from './memory.js'
import { metricsAction } from './metrics.js'
import { backendExists } from './fs-backend.js'
import { guardWrite, hostCwdGuard } from './panel-store.js'
import {
  STAGE_WRITE_MODES, STAGE_INIT_MODE, MEMORY_WRITE_ACTIONS, ARTIFACT_WRITE_ACTIONS, METRICS_WRITE_ACTIONS,
} from './write-modes.js'

const cancelled = (exec) => Boolean(exec?.signal?.aborted)
const CANCELLED = () => ({ ok: false, error: ecError('INVALID_INPUT', '工具执行已取消', { reason: 'aborted' }) })

/** 共用 projectRoot 描述（缺省不再回退宿主 cwd）。 */
const ROOT_DESC = '项目根路径标签：本机用绝对路径（如 /home/me/proj 或 C:\\work\\proj）；远端服务器必须写成 @ssh别名:/绝对路径（如 @T4服务器:/yitu/zyc/proj；安卓用 @adb:序列号:/路径）。裸 POSIX 路径（如 /yitu/zyc/proj）一律按本机路径处理，不会连远端。不可省略，缺失返回 INVALID_INPUT；落在宿主 cwd/profile 内返回 HOST_CWD_WRITE_BLOCKED，写口未绑定返回 PANEL_NOT_BOUND。'

/**
 * 创建四个核心工具 spec；store/gate 显式注入，便于测试隔离。
 * @param {{store: object, gate: EcGate}} deps 内存投影与门服务
 * @returns {object[]} ToolSpec 数组
 */
export function createEcTools({ store, gate }) {
  /** 统一解析 projectRoot 并过守卫；写口先 HOST_CWD_WRITE_BLOCKED 再 PANEL_NOT_BOUND。 */
  const withRoot = (args, isWrite = false) => {
    let root
    try { root = resolveAllowedRoot(args?.projectRoot) } catch (e) {
      return { error: ecError('INVALID_INPUT', String(e?.message ?? e), { projectRoot: args?.projectRoot }) }
    }
    if (!root) return { error: ecError('INVALID_INPUT', 'projectRoot 是空标签（须显式传入非空字符串）', {}) }
    const guard = isWrite ? guardWrite(store, root) : hostCwdGuard(root)
    if (guard) return { error: guard }
    return { root }
  }

  const ecStageTool = {
    name: 'ec_stage',
    description: '查询当前工程阶段与门状态、初始化缺失的 state.json、尝试过门、取下一个应启动的岗位，或开新任务（重置状态）；门未过时拒绝进入下游动作。固定两层八角色：前台（第 0 岗）→ 主控（第 1 岗）→ 六执行岗；DSH 原生异步委派，不做能力分流。识别到用户提出新需求时，先调 mode=new-task 归档旧状态并重置，再严格按六执行岗流水线推进——不允许跳过任何岗位，小任务也要逐岗走完。',
    parameters: {
      mode: {
        type: 'string', enum: ['query', 'init-state', 'confirm-gate', 'next-role', 'new-task', 'tdd', 'green', 'verify', 'plan', 'memory-updated', 'go-no-go', 'compliance', 'role'], default: 'query',
        description: 'query=只读状态（含 stateFileExists）；init-state=仅当 <root>/.ec-state/state.json 不存在时原子写一次初始状态（先过宿主 cwd 守卫，不依赖内存绑定；已存在返回 STATE_EXISTS）；confirm-gate=记录门放行；next-role=返回下一执行岗位；new-task=归档旧 state 并重置；tdd=记录 TDD 红灯；green=记录测试转绿；verify=记录一条验证证据；plan=落盘结构化 PLAN 单元；memory-updated=主控登记工程记忆已更新；go-no-go=主控拍板发布决策（approve/reject，须给 decisionBasis）；compliance=收尾门合规硬判定',
      },
      gate: { type: 'string', enum: ['G1', 'G2', 'G3'], description: 'confirm-gate 时必填' },
      role: { type: 'string', enum: ['product', 'architect', 'developer', 'tester', 'reviewer', 'ops'], description: 'mode=role 时必填：主控派发岗位时登记当前实际在岗岗位（面板流水线活动节点权威来源）' },
      decision: { type: 'string', enum: ['approve', 'reject'], description: 'mode=go-no-go 时必填：显式发布决策' },
      command: { type: 'string', description: 'mode=verify 及 G3 / requireEvidence 门 confirm-gate 时必填：本次真实运行的命令' },
      userConfirmed: { type: 'boolean', description: '仅 gateAuthority=user 时 G1/G2 必填：确认卡由人点过才置 true' },
      decisionBasis: { type: 'string', description: '默认 gateAuthority=controller 时 G1/G2 必填：主控拍板落盘依据指针' },
      failingTest: { type: 'string', description: 'mode=tdd 时必填：失败测试文件/用例指针' },
      outputDigest: { type: 'string', description: 'mode=tdd/green/verify 及 G3 / requireEvidence 门 confirm-gate 时必填：本次真实运行的命令输出摘要' },
      units: {
        type: 'array',
        description: 'mode=plan 时必填：PLAN 单元数组；写入 state.plan（全量替换）',
        items: {
          type: 'object',
          properties: {
            id: { type: 'string', required: true, description: '单元稳定 id（P1/P2/...），不可重复' },
            target: { type: 'string', description: '单元目标' },
            ownerFiles: { type: 'array', items: { type: 'string' }, description: '该单元独占的文件' },
            acceptance: { type: 'string', description: '验收标准' },
            status: { type: 'string', enum: ['todo', 'doing', 'done'], default: 'todo' },
            constraints: { type: 'array', items: { type: 'string' }, description: '写码前 recall 命中的工程记忆条目 id' },
          },
          additionalProperties: false,
        },
      },
      capabilities: {
        type: 'object',
        properties: { subagent: { type: 'boolean', description: '能力门：false 关闭研发岗形态 B' } },
        additionalProperties: false,
      },
      thresholds: {
        type: 'object',
        properties: { minFilesForParallel: { type: 'integer', description: '收益门：最小并行单元数，默认 2' } },
        additionalProperties: false,
      },
      projectRoot: { type: 'string', required: true, description: ROOT_DESC },
    },
    async execute(args, exec) {
      if (cancelled(exec)) return CANCELLED()
      const mode = args.mode ?? 'query'
      const VALID_MODES = new Set(['query', 'init-state', 'confirm-gate', 'next-role', 'new-task', 'tdd', 'green', 'verify', 'plan', 'memory-updated', 'go-no-go', 'compliance', 'role'])
      if (!VALID_MODES.has(mode)) return { ok: false, error: ecError('INVALID_INPUT', `未知 ec_stage mode：${mode}`, { mode }) }
      // init-state 独立守卫：只查宿主 cwd，绝不检查内存绑定（否则重绑定死锁）。
      if (mode === STAGE_INIT_MODE) {
        const { root, error } = withRoot(args, false)
        if (error) return { ok: false, error }
        const file = statePathOf(root)
        try {
          // exists-check + 初始写入必须在同一把根锁内，否则并发 init-state 会用 initialState 覆盖已推进状态。
          return await gate.withRootLock(root, async () => {
            if (await backendExists(root, file)) {
              return { ok: false, error: ecError('STATE_EXISTS', `工程状态文件已存在，不覆盖：${file}`, { projectRoot: root, statePath: file }) }
            }
            const state = initialState(root)
            await gate._writeUnlocked(state, root)
            return { ok: true, statePath: file, state }
          })
        } catch (e) {
          return normalizeToolError(e, '初始化工程状态失败')
        }
      }
      const { root, error } = withRoot(args, STAGE_WRITE_MODES.has(mode))
      if (error) return { ok: false, error }
      try {
        const roleOpts = { capabilities: args.capabilities, thresholds: args.thresholds }
        if (mode === 'new-task') {
          const r = await gate.resetForNewTask(root)
          return r.ok ? { ok: true, archived: r.value.archived, stage: r.value.state.stage, state: r.value.state } : r
        }
        if (mode === 'next-role') return { ok: true, ...await gate.nextRole(root, roleOpts) }
        if (mode === 'tdd' || mode === 'green') {
          const payload = mode === 'tdd'
            ? { failingTest: args.failingTest, outputDigest: args.outputDigest }
            : { outputDigest: args.outputDigest }
          const r = mode === 'tdd' ? await gate.recordTdd(root, payload) : await gate.recordGreen(root, payload)
          return r.ok ? { ok: true, mode, tdd: r.value.tdd, stage: r.value.stage } : r
        }
        if (mode === 'verify') {
          const r = await gate.recordVerify(root, { command: args.command, outputDigest: args.outputDigest })
          return r.ok ? { ok: true, mode, checks: r.value.verification.checks.length, stage: r.value.stage } : r
        }
        if (mode === 'plan') {
          const r = await gate.setPlan(root, args.units)
          return r.ok ? { ok: true, mode, plan: r.value.plan, stage: r.value.stage } : r
        }
        if (mode === 'memory-updated') {
          const r = await gate.recordMemoryUpdated(root)
          return r.ok ? { ok: true, mode, memoryUpdatedByController: r.value.memoryUpdatedByController, stage: r.value.stage } : r
        }
        if (mode === 'compliance') return await gate.checkCompliance(root)
        if (mode === 'role') {
          const r = await gate.setPipelineRole(root, args.role)
          return r.ok ? { ok: true, mode, role: r.value.pipeline.role, status: r.value.pipeline.status, stage: r.value.stage } : r
        }
        if (mode === 'go-no-go') {
          const r = await gate.confirmGoNoGo(root, args.decision, args.decisionBasis, { userConfirmed: args.userConfirmed })
          return r.ok ? { ok: true, mode, releaseDecision: r.value.releaseDecision, stage: r.value.stage, state: r.value } : r
        }
        if (mode === 'confirm-gate') {
          if (!args.gate) return { ok: false, error: ecError('INVALID_INPUT', 'confirm-gate 须指定 gate', {}) }
          if (args.gate === 'G3') {
            const command = String(args.command ?? '').trim()
            const outputDigest = String(args.outputDigest ?? '').trim()
            if (!command || !outputDigest) {
              return { ok: false, error: ecError('NO_EVIDENCE', 'G3 confirm-gate 须同时提供 command 与 outputDigest', { gate: 'G3' }) }
            }
            const r = await gate.confirmG3(root, { command, outputDigest })
            return r.ok ? { ok: true, ...r.value } : r
          }
          const cmd = String(args.command ?? '').trim()
          const out = String(args.outputDigest ?? '').trim()
          const evidence = cmd && out ? `${cmd} :: ${out}` : undefined
          const r = await gate.confirmGate(root, args.gate, {
            decisionBasis: args.decisionBasis, evidence, userConfirmed: args.userConfirmed,
          })
          return r.ok ? { ok: true, ...r.value } : r
        }
        const state = await gate.read(root)
        const gateResults = Object.fromEntries(await Promise.all(['G1', 'G2', 'G3'].map(async (g) => [g, await gate.check(root, g)])))
        const role = await gate.nextRole(root, roleOpts)
        const missingArtifacts = Object.entries(state.artifacts).filter(([, v]) => !v).map(([k]) => k)
        const stateFileExists = await backendExists(root, statePathOf(root))
        return {
          ok: true,
          stateFileExists,
          stage: state.stage,
          gates: Object.fromEntries(Object.entries(state.gates).map(([g, v]) => [g, v.passed])),
          gateResults,
          tdd: state.tdd ?? null,
          verification: state.verification ?? null,
          roleModel: state.roleModel ?? 'two-tier',
          gateAuthority: state.gateAuthority ?? 'controller',
          decisionBasis: state.decisionBasis ?? null,
          memoryUpdatedByController: state.memoryUpdatedByController ?? false,
          gateCompliance: state.gateCompliance ?? null,
          nextRole: role.role,
          mode: role.mode ?? 'A',
          parallelRoles: role.roles ?? [],
          missingArtifacts,
          blockedBy: role.blockedBy ?? null,
        }
      } catch (e) {
        return normalizeToolError(e, '读取工程状态失败')
      }
    },
  }

  const ecArtifactTool = {
    name: 'ec_artifact',
    description: '按交接物类型生成模板文件（绝对路径指针）或校验已有交接物结构，不写正文以外的文件。',
    parameters: {
      action: { type: 'string', required: true, enum: ['create', 'validate'], description: 'create=写模板；validate=只读校验' },
      kind: { type: 'string', required: true, enum: ['prd', 'adr', 'contract', 'plan', 'brief', 'release', 'testReport', 'findings', 'progress'] },
      path: { type: 'string', description: '目标路径（省略则落 .project_memory/tmp/<文件名>）；必须落在 .project_memory/tmp/ 内' },
      projectRoot: { type: 'string', required: true, description: ROOT_DESC },
    },
    async execute(args, exec) {
      if (cancelled(exec)) return CANCELLED()
      const { root, error } = withRoot(args, ARTIFACT_WRITE_ACTIONS.has(args.action))
      if (error) return { ok: false, error }
      try {
        // 指针登记仅限 create；validate 只读，不写 state.json（防绕过写口守卫）。
        const update = ARTIFACT_WRITE_ACTIONS.has(args.action)
          ? (patch) => gate.update(root, patch)
          : undefined
        // validate 省略 path 时沿用 state.json 已登记的指针（支持 create 时指定自定义 tmp 路径）。
        let explicitPath = args.path
        if (args.action === 'validate' && !explicitPath) {
          const state = await gate.read(root)
          explicitPath = state.artifacts?.[args.kind] ?? undefined
        }
        return await artifactAction({ ...args, path: explicitPath, projectRoot: root, update })
      } catch (e) {
        return normalizeToolError(e, '交接物操作失败')
      }
    },
  }

  const ecMemoryTool = {
    name: 'ec_memory',
    description: '主控为工程记忆目录唯一写者：按 INDEX 线索读写 .project_memory/ 工程记忆（6 职责目录+3 根文件+tmp）；write=写规范（职责目录强制五件套）；recall=写码前检索套用，命中 id 列入 PLAN constraints；audit=建库自检并给 qualityScore。',
    parameters: {
      action: {
        type: 'string', required: true, enum: ['init', 'write', 'query', 'recall', 'audit', 'patch'],
        description: 'init=建骨架；write=写规范；query=按需读；recall=检索套用；audit=自检；patch=按 id 条目级更新',
      },
      projectRoot: { type: 'string', required: true, description: ROOT_DESC },
      layer: {
        type: 'string',
        enum: ['index', 'status', 'open-questions', 'architecture', 'conventions', 'api-contracts', 'data-model', 'testing', 'build', 'tmp'],
        description: 'write/query/patch 的目标层；recall 时作为可选目录过滤',
      },
      file: { type: 'string', description: '职责目录内的文件名（省略默认 overview）' },
      content: { type: 'string', description: 'write 时正文；patch 时为该条新正文' },
      query: { type: 'string', description: 'query/recall 的检索线索' },
      kind: { type: 'string', enum: ['RULE', 'FACT', 'DECISION', 'OPEN'], description: 'recall 时按陈述类型过滤' },
      id: { type: 'string', description: 'patch 时的稳定 id' },
      status: { type: 'string', description: 'patch 时追加/替换「状态: 」行' },
    },
    async execute(args, exec) {
      if (cancelled(exec)) return CANCELLED()
      const { root, error } = withRoot(args, MEMORY_WRITE_ACTIONS.has(args.action))
      if (error) return { ok: false, error }
      try {
        return await memoryAction({ ...args, projectRoot: root })
      } catch (e) {
        return normalizeToolError(e, '工程记忆操作失败')
      }
    },
  }

  const ecGateMetricsTool = {
    name: 'ec_gate_metrics',
    description: '记录或回看 GATE-LOG 门度量（每次门拦截/放行的原因与指针），或做收尾门合规硬判定（复用同一份 GATE-LOG）。',
    parameters: {
      action: { type: 'string', enum: ['record', 'list', 'compliance'], default: 'list' },
      gate: { type: 'string', enum: ['G1', 'G2', 'G3'], description: 'record 时必填' },
      outcome: { type: 'string', enum: ['拦住', '通过', '绕过'], description: 'record 时必填' },
      stage: { type: 'string', description: 'record 时：前台/主控/产品/架构/研发/测试/评审/运维' },
      missing: { type: 'string', description: 'record 时：缺什么（六字段之一）' },
      disposition: { type: 'string', description: 'record 时：处置（六字段之一）' },
      // 宿主 ValueSchemaSpec 不支持 minimum/maximum（实测 Unsupported JSON schema），范围由 execute 描述与校验保证。
      limit: { type: 'integer', default: 20, description: 'list 时最多返回条数（1~100）' },
      projectRoot: { type: 'string', required: true, description: ROOT_DESC },
    },
    async execute(args, exec) {
      if (cancelled(exec)) return CANCELLED()
      const { root, error } = withRoot(args, METRICS_WRITE_ACTIONS.has(args.action))
      if (error) return { ok: false, error }
      try {
        if (args.action === 'compliance') return await gate.checkCompliance(root)
        return await metricsAction({ ...args, projectRoot: root })
      } catch (e) {
        return normalizeToolError(e, '门度量操作失败')
      }
    },
  }

  return [ecStageTool, ecArtifactTool, ecMemoryTool, ecGateMetricsTool]
}

/** 供外部直接构造门服务（测试/命令复用）。 */
export { EcGate }
