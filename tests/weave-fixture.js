/**
 * weave-fixture.js —— 织物模式唯一拓扑测试夹具（零向后兼容）。
 * 经真实 Host apply 提供 weaveRuntime，再经真实 preset apply 在作用域装配
 * 6 个 ec_* 工具、/ec 命令与 weave prompt section；不绕过双入口装配链路。
 */
import { apply as applyHost } from '../src/host/index.js'
import { apply as applyPreset } from '../src/host/preset.js'
import { renderWeaveModeSection } from '../src/host/prompt-section.js'
import { createPanelStore, bindProject } from '../src/host/panel-store.js'
import { createEcCommand } from '../src/host/command.js'
import EcGate, { initialState, parseStateText, resolveAllowedRoot, statePathOf } from '../src/host/gate-service.js'
import { existsSync, readFileSync } from 'node:fs'

/** 构造一次隔离装配（独立内存、零跨测污染、无全局单例）。 */
export function createWeaveFixture(config = {}) {
  let runtime = null
  const hostRegistered = { tools: [], commands: [], sections: [], routes: [] }
  const hostCtx = {
    tools: { register(t) { hostRegistered.tools.push(t); return () => {} } },
    commands: { register(c) { hostRegistered.commands.push(c); return () => {} } },
    webServer: { register(s) { hostRegistered.routes.push(s); return () => {} } },
    systemPrompt: { section(s) { hostRegistered.sections.push(s); return () => {} } },
    on() {},
    effect(fn) { fn(); return () => {} },
    provide(name, value) { if (name === 'weaveRuntime') runtime = value; return () => {} },
    get(name) { return name === 'weaveRuntime' ? runtime : undefined },
  }
  applyHost(hostCtx, config)
  if (!runtime?.store || !runtime?.gate) throw new Error('Host apply 未提供 weaveRuntime')
  // 夹具工具编译器：透传 ToolSpec，令领域错误码测试不被宿主参数 schema 校验遮蔽；
  // 真实宿主 defineTool 编译见 tests/host-contract.test.js。
  runtime.defineTool = (spec) => spec

  const registered = { tools: [], commands: [], sections: [] }
  const toolsService = { register(t) { registered.tools.push(t); return () => {} } }
  const commandsService = { register(c) { registered.commands.push(c); return () => {} } }
  const spService = { section(s) { registered.sections.push(s); return () => {} } }
  const presetCtx = {
    get(name) {
      if (name === 'weaveRuntime') return runtime
      if (name === 'tools') return toolsService
      if (name === 'commands') return commandsService
      if (name === 'systemPrompt') return spService
      return undefined
    },
    tools: toolsService,
    commands: commandsService,
    systemPrompt: spService,
    effect(fn) { fn(); return () => {} },
  }
  applyPreset(presetCtx, config)

  const { store, gate } = runtime
  const tools = registered.tools
  const byName = Object.fromEntries(tools.map((t) => [t.name, t]))
  const cmd = createEcCommand({ store, gate })

  /** 基线测试夹具：执行前显式绑定该工程根（与生产 ec_panel_bind 同路径）。 */
  const bind = async (projectRoot, sessionId = 'test-session') => {
    let r = await bindProject(store, gate, projectRoot, sessionId)
    if (!r.ok && r.error?.code === 'STATE_MISSING') {
      const root = resolveAllowedRoot(projectRoot)
      await gate.write(initialState(root), root)
      r = await bindProject(store, gate, root, sessionId)
    }
    if (!r.ok) throw new Error(`fixture bind failed: ${JSON.stringify(r.error)}`)
    return r
  }

  const WRITE_STAGES = new Set(['confirm-gate', 'new-task', 'tdd', 'green', 'verify', 'plan', 'memory-updated', 'role'])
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
  return {
    store, gate, tools, byName, autoByName, bind, runEcCommand,
    registerEcCommand: cmd.registerEcCommand,
    hostCtx, presetCtx, hostRegistered, registered, runtime,
  }
}

/** 织物模式 prompt 夹具：构造单根绑定内存投影后渲染唯一 prompt 段落。 */
export function weavePromptOf(root) {
  const store = createPanelStore()
  if (!root) return renderWeaveModeSection(store)
  const file = statePathOf(root)
  let state = initialState(root)
  if (existsSync(file)) state = parseStateText(readFileSync(file, 'utf8'), root)
  store.projects.set(root, { state, display: {}, subscribers: new Set(), ownerSessionId: 'test-session' })
  return renderWeaveModeSection(store)
}
