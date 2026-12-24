/**
 * command.js —— /ec 子命令便利层（factory 注入，无全局单例）。
 * 删除旧根持久化子命令；写子命令与工具走同一前置门（HOST_CWD_WRITE_BLOCKED → PANEL_NOT_BOUND）。
 */
import { ecError, resolveAllowedRoot, DOMAIN_CODES } from './gate-service.js'
import { metricsAction } from './metrics.js'
import { memoryAction, LAYERS } from './memory.js'
import { guardWrite, hostCwdGuard } from './panel-store.js'
import { COMMAND_WRITE_SUBCOMMANDS, MEMORY_WRITE_ACTIONS } from './write-modes.js'

/** 引号感知分词：支持 "..." / '...' 与反斜杠转义，保留 --key=value 形态。 */
export function tokenizeCommand(line) {
  const text = String(line ?? '')
  const tokens = []
  let cur = ''
  let quote = null
  let started = false
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (quote) {
      if (ch === '\\' && i + 1 < text.length) { cur += text[++i]; continue }
      if (ch === quote) { quote = null; continue }
      cur += ch
      continue
    }
    if (ch === '"' || ch === "'") { quote = ch; started = true; continue }
    if (/\s/.test(ch)) {
      if (started) { tokens.push(cur); cur = ''; started = false }
      continue
    }
    started = true
    cur += ch
  }
  if (started) tokens.push(cur)
  return tokens
}

/** 从命令行解析 --root <projectRoot>（不派生 cwd）。 */
export function parseRootFlag(line) {
  const text = String(line ?? '')
  // 跳过引号内的正文参数（如 memory write architecture "正文含 --root A"），
  // 避免正文中的 --root 把命令重定向到另一个已绑定工程根。
  let inQuote = null
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (inQuote) {
      if (ch === '\\' && i + 1 < text.length) { i += 1; continue }
      if (ch === inQuote) inQuote = null
      continue
    }
    if (ch === '"' || ch === "'") { inQuote = ch; continue }
    if (text.startsWith('--root', i) && (i === 0 || /\s/.test(text[i - 1]))) {
      const m = /^(?:=|\s+)("[^"]*"|'[^']*'|[^\s]+)/.exec(text.slice(i + 6))
      if (!m) continue
      const raw = m[1].replace(/^["']|["']$/g, '')
      return { root: raw, line: text.slice(0, i) + ' ' + text.slice(i + 6 + m[0].length) }
    }
  }
  return { root: null, line: text }
}

/**
 * 创建 /ec 命令执行器与注册器。
 * @param {{store: object, gate: object}} deps 注入的内存投影与门服务
 * @returns {{runEcCommand: Function, registerEcCommand: Function}}
 */
export function createEcCommand({ store, gate }) {
  /**
   * 解析并执行一行 /ec 子命令（纯逻辑）。
   * @param {string} line 形如 "/ec status"、"gate G2"、"memory init"
   * @param {string} projectRoot 显式项目根（不再缺省回退宿主 cwd）
   * @param {{capabilities?: object, thresholds?: object}} [opts] 形态 B 三道门参数
   * @returns {Promise<object>} 结构化结果
   */
  async function runEcCommand(line, projectRoot, opts = {}) {
    const parsed = parseRootFlag(line)
    const explicit = String(projectRoot ?? '').trim() || parsed.root
    let root
    if (explicit) {
      try { root = resolveAllowedRoot(explicit) } catch (e) {
        return { ok: false, error: ecError('INVALID_INPUT', String(e?.message ?? e), { projectRoot: explicit }) }
      }
    } else {
      const bound = store?.projects ? [...store.projects.keys()] : []
      if (bound.length === 0) {
        return { ok: false, error: ecError('PANEL_NOT_BOUND', '宿主内存没有绑定工程根；请先 ⌖ 订阅或调用 ec_panel_bind(projectRoot)', {}) }
      }
      if (bound.length > 1) {
        return { ok: false, error: ecError('INVALID_INPUT', '宿主内存绑定多个工程根，/ec 命令须显式 --root <projectRoot>', { boundRoots: bound }) }
      }
      root = bound[0]
    }
    const parts = tokenizeCommand(parsed.line)
    const sub = (parts[0] === '/ec' ? parts[1] : parts[0]) ?? 'status'
    const rest = parts.slice(parts[0] === '/ec' ? 2 : 1)
    const isMemoryWrite = sub === 'memory' && MEMORY_WRITE_ACTIONS.has(rest[0] ?? 'query')
    const isWrite = COMMAND_WRITE_SUBCOMMANDS.has(sub) || isMemoryWrite
    const guard = isWrite ? guardWrite(store, root) : hostCwdGuard(root)
    if (guard) return { ok: false, error: guard }

    try {
      if (sub === 'status') {
        const state = await gate.read(root)
        const role = await gate.nextRole(root, opts)
        return {
          ok: true, command: 'status', stage: state.stage,
          roleModel: state.roleModel, gateAuthority: state.gateAuthority,
          decisionBasis: state.decisionBasis,
          memoryUpdatedByController: state.memoryUpdatedByController,
          gateCompliance: state.gateCompliance,
          gates: Object.fromEntries(Object.entries(state.gates).map(([g, v]) => [g, v.passed])),
          role: role.role, mode: role.mode ?? 'A', parallelRoles: role.roles ?? [],
          blockedBy: role.blockedBy ?? null,
          missingArtifacts: Object.entries(state.artifacts).filter(([, v]) => !v).map(([k]) => k),
        }
      }
      if (sub === 'next') {
        const role = await gate.nextRole(root, opts)
        return { ok: true, command: 'next', ...role, mode: role.mode ?? 'A', parallelRoles: role.roles ?? [], ready: Boolean(role.role) }
      }
      if (sub === 'new-task') {
        const r = await gate.resetForNewTask(root)
        return r.ok ? { ok: true, command: 'new-task', archived: r.value.archived, stage: r.value.state.stage, state: r.value.state } : r
      }
      const flag = (name) => {
        const eq = `--${name}=`
        for (let i = 0; i < rest.length; i++) {
          const a = rest[i]
          if (a.startsWith(eq)) return a.slice(eq.length)
          if (a === `--${name}`) return rest[i + 1]
        }
        return undefined
      }
      if (sub === 'tdd' || sub === 'green' || sub === 'verify') {
        let r
        if (sub === 'tdd') r = await gate.recordTdd(root, { failingTest: flag('test'), outputDigest: flag('out') })
        else if (sub === 'green') r = await gate.recordGreen(root, { outputDigest: flag('out') })
        else r = await gate.recordVerify(root, { command: flag('cmd'), outputDigest: flag('out') })
        return r.ok ? { ok: true, command: sub, stage: r.value.stage } : r
      }
      if (sub === 'plan') {
        const raw = flag('units') ?? ''
        let units
        try { units = JSON.parse(raw) } catch {
          return { ok: false, error: ecError('INVALID_INPUT', '/ec plan 的 --units 须为 JSON 数组字符串') }
        }
        const r = await gate.setPlan(root, units)
        return r.ok ? { ok: true, command: 'plan', plan: r.value.plan, stage: r.value.stage } : r
      }
      if (sub === 'gate') {
        const gateId = (rest[0] ?? '').toUpperCase()
        if (!['G1', 'G2', 'G3'].includes(gateId)) {
          return { ok: false, error: ecError('INVALID_INPUT', '用法：/ec gate <G1|G2|G3>（G3 须带 --cmd "命令" --out "输出摘要"）') }
        }
        if (gateId === 'G3') {
          const r = await gate.confirmG3(root, { command: flag('cmd'), outputDigest: flag('out') })
          return r.ok ? { ok: true, command: 'gate', ...r.value } : r
        }
        const cmd = flag('cmd')
        const out = flag('out')
        const evidence = cmd && out ? `${cmd} :: ${out}` : undefined
        const r = await gate.confirmGate(root, gateId, {
          decisionBasis: flag('basis'), evidence,
          userConfirmed: rest.includes('--confirm') ? true : undefined,
        })
        return r.ok ? { ok: true, command: 'gate', ...r.value } : r
      }
      if (sub === 'memory-updated') {
        const r = await gate.recordMemoryUpdated(root)
        return r.ok ? { ok: true, command: sub, memoryUpdatedByController: r.value.memoryUpdatedByController } : r
      }
      if (sub === 'compliance') return { ...await gate.checkCompliance(root), command: sub }
      if (sub === 'role') {
        const r = await gate.setPipelineRole(root, rest[0] || null)
        return r.ok ? { ok: true, command: sub, role: r.value.pipeline.role, status: r.value.pipeline.status, stage: r.value.stage } : r
      }
      if (sub === 'go-no-go') {
        const token = rest.find((a) => !a.startsWith('--'))
        const decision = token === 'no-go' ? 'reject' : token === 'go' ? 'approve' : token
        const r = await gate.confirmGoNoGo(root, decision, flag('basis'), {
          userConfirmed: rest.includes('--confirm') ? true : undefined,
        })
        return r.ok ? { ok: true, command: sub, decision: r.value.releaseDecision, stage: r.value.stage } : r
      }
      if (sub === 'metrics') return { ...await metricsAction({ action: 'list', limit: Number(rest[0]) || 20, projectRoot: root }), command: 'metrics' }
      if (sub === 'memory') {
        const action = rest[0] ?? 'query'
        const named = rest.filter((a) => a.startsWith('--'))
        const positional = rest.slice(1).filter((a) => !a.startsWith('--'))
        const allowedFlags = ['--file=', '--id=', '--status=', '--kind=']
        const knownFlags = named.filter((a) => allowedFlags.some((f) => a.startsWith(f)))
        const unknown = named.filter((a) => !allowedFlags.some((f) => a.startsWith(f)))
        if (unknown.length) return { ok: false, error: ecError('INVALID_INPUT', `未知 /ec memory 参数：${unknown.join(' ')}`, { unknown }) }
        const flagOf = (prefix) => knownFlags.find((a) => a.startsWith(prefix))?.slice(prefix.length) || undefined
        let layer
        let query
        const first = positional[0]
        const restQuery = positional.slice(1).join(' ')
        if ((action === 'recall' || action === 'query') && first && !LAYERS.includes(first)) {
          layer = undefined
          query = positional.join(' ') || undefined
        } else {
          layer = first
          query = restQuery || undefined
        }
        const fileArg = flagOf('--file=')
        if (fileArg === '') return { ok: false, error: ecError('INVALID_INPUT', '--file= 不能为空') }
        return {
          ...await memoryAction({
            action, layer, query, projectRoot: root,
            content: action === 'write' ? query : undefined,
            file: fileArg, id: flagOf('--id='), status: flagOf('--status='), kind: flagOf('--kind='),
          }),
          command: 'memory',
        }
      }
      return { ok: false, error: ecError('INVALID_INPUT', `未知 /ec 子命令 ${sub}`, { sub }) }
    } catch (e) {
      if (e && typeof e === 'object' && DOMAIN_CODES.has(e.code) && Object.hasOwn(e, 'details')) {
        return { ok: false, error: e }
      }
      return { ok: false, error: ecError('STORAGE_UNAVAILABLE', `/ec ${sub} 执行失败：${e?.message ?? e}`, {}) }
    }
  }

  /**
   * 把 /ec 命令注册进真实 DSH commands 服务（name='ec' + handler({rawInput}) → CommandResult）。
   * @param {object} ctx Cordis Context
   * @returns {Function} disposer
   */
  function registerEcCommand(ctx) {
    let commands
    try {
      commands = typeof ctx?.get === 'function' ? ctx.get('commands') : ctx?.commands
    } catch { commands = undefined }
    if (!commands || typeof commands.register !== 'function') return () => {}
    try {
      const dispose = commands.register({
        name: 'ec',
        description: '一语织物统一入口：status / next / new-task / tdd / green / verify / plan / gate / go-no-go / role / memory-updated / compliance / metrics / memory（工程根由唯一绑定根解析，多根须显式 --root）',
        async handler({ rawInput }) {
          const r = await runEcCommand(String(rawInput ?? '').trim())
          return r.ok
            ? { kind: 'success', text: JSON.stringify(r) }
            : { kind: 'error', text: JSON.stringify(r.error ?? r) }
        },
      })
      return typeof dispose === 'function' ? dispose : () => {}
    } catch (e) {
      console.warn('[weave] ec 命令注册失败，已降级：', e?.message ?? e)
      return () => {}
    }
  }

  return { runEcCommand, registerEcCommand }
}
