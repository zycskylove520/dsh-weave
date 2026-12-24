/**
 * tests/helpers.js —— 测试夹具：为基线回归测试构造隔离的 {store, gate, tools}。
 * 生产代码无全局单例；夹具显式绑定工程根，等价于真实使用中先 ec_panel_bind。
 */
import { createPanelStore, bindProject } from '../src/host/panel-store.js'
import { createEcTools } from '../src/host/tools.js'
import { createPanelTools } from '../src/host/panel-tools.js'
import { createEcCommand } from '../src/host/command.js'
import EcGate, { initialState, parseStateText, resolveAllowedRoot, statePathOf } from '../src/host/gate-service.js'
import { existsSync, readFileSync } from 'node:fs'
import { renderPromptSection } from '../src/host/prompt-section.js'

/** 构造一次测试用装配（独立内存，零跨测污染）。 */
export function createFixture() {
  const store = createPanelStore()
  const gate = new EcGate()
  const tools = [...createEcTools({ store, gate }), ...createPanelTools({ store, gate })]
  const byName = Object.fromEntries(tools.map((t) => [t.name, t]))
  const cmd = createEcCommand({ store, gate })
  /** 基线测试夹具：执行前显式绑定该工程根（与生产 ec_panel_bind 同路径）。 */
  const bind = async (projectRoot, sessionId = 'test-session') => {
    let r = await bindProject(store, gate, projectRoot, sessionId)
    // 基线用例在全新空目录上直接写流程状态；夹具先补项目真相源，再走真实绑定（不绕过守卫）。
    if (!r.ok && r.error?.code === 'STATE_MISSING') {
      const root = resolveAllowedRoot(projectRoot)
      await gate.write(initialState(root), root)
      r = await bindProject(store, gate, root, sessionId)
    }
    if (!r.ok) throw new Error(`fixture bind failed: ${JSON.stringify(r.error)}`)
    return r
  }
  const WRITE_STAGES = new Set(['confirm-gate', 'new-task', 'tdd', 'green', 'verify', 'plan', 'memory-updated'])
  const isWriteCall = (name, args) => (
    (name === 'ec_stage' && WRITE_STAGES.has(args?.mode))
    || (name === 'ec_artifact' && args?.action === 'create')
    || (name === 'ec_memory' && ['init', 'write', 'patch'].includes(args?.action))
    || (name === 'ec_gate_metrics' && args?.action === 'record')
    || name === 'ec_panel_update'
  )
  const autoByName = Object.fromEntries(tools.map((t) => [t.name, {
    ...t,
    async execute(args, exec) {
      const root = args?.projectRoot
      if (root && isWriteCall(t.name, args) && !store.projects.has(root)) await bind(root)
      return t.execute(args, exec)
    },
  }]))
  const runEcCommand = async (line, projectRoot, opts) => {
    if (projectRoot && !store.projects.has(projectRoot)) await bind(projectRoot)
    return cmd.runEcCommand(line, projectRoot, opts)
  }
  return { store, gate, tools, byName, autoByName, bind, runEcCommand, registerEcCommand: cmd.registerEcCommand }
}

/**
 * 基线 prompt 测试夹具：构造单根绑定内存投影（只读项目 state.json，不写盘）再渲染 prompt。
 * @param {string|null} root 已确认项目根；null 表示未绑定
 * @returns {string} prompt 文本
 */
export function promptOf(root) {
  const store = createPanelStore()
  if (!root) return renderPromptSection(store)
  const file = statePathOf(root)
  let state = initialState(root)
  if (existsSync(file)) state = parseStateText(readFileSync(file, 'utf8'), root)
  store.projects.set(root, { state, display: {}, subscribers: new Set(), ownerSessionId: 'test-session' })
  return renderPromptSection(store)
}
