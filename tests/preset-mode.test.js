/**
 * preset-mode.test.js —— 「织物模式」唯一入口 · 零向后兼容拓扑契约（TDD 先行）。
 * 覆盖 AC-01~AC-08 与 INV-1~INV-5：Host 纯基座、preset 作用域独占装配、
 * 首轮无口令入口、旧兼容项全量删除、standard 基线复制与测试夹具替换。
 */
import { test, describe } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const read = (rel) => readFileSync(join(ROOT, rel), 'utf8')
const exists = (rel) => existsSync(join(ROOT, rel))
const LEGACY_WORDS = ['开始工程', 'REBIND_REDLINE', 'renderPromptSection', 'renderBinding', '0.1.2-rc.1']

function allTextFiles(dir, out = []) {
  for (const ent of readdirSync(dir, { withFileTypes: true })) {
    if (ent.name === '.git' || ent.name === '.ec-state' || ent.name === '.project_memory') continue
    const p = join(dir, ent.name)
    if (ent.isDirectory()) allTextFiles(p, out)
    // 本测试文件负向断言合法包含旧词，排除自身扫描
    else if (/\.(js|json|yml|yaml|md)$/.test(ent.name) && statSync(p).size < 200000 && p !== fileURLToPath(import.meta.url)) out.push(p)
  }
  return out
}

describe('织物模式唯一入口 · 零兼容拓扑', () => {
  test('AC-01/ADR §3.3：preset-weave 声明存在且含 standard 基线 + weave-engine', () => {
    const patch = read('cordis.patch.yml')
    assert.match(patch, /id:\s*preset-weave/)
    assert.match(patch, /name:\s*'@deepseek-ai\/dsh-agent-preset'/)
    assert.match(patch, /id:\s*weave\b/)
    assert.match(patch, /name:\s*织物模式/)
    assert.match(patch, /order:\s*2\b/)
    assert.match(patch, /id:\s*weave-engine/)
    assert.match(patch, /@local\/dsh-weave\/preset/)
    assert.match(patch, /maxDepth:\s*2/, 'tool-subagent 须限制子代理嵌套深度为 2')
    // standard.patch.yml（DSH 0.3.0-rc.5，app.asar 内）实测基线插件行集合
    const stdNames = [
      '@deepseek-ai/dsh-persona', '@deepseek-ai/dsh-agent-instructions',
      '@deepseek-ai/dsh-time-context', '@deepseek-ai/dsh-tool-bash', '@deepseek-ai/dsh-tool-pwsh',
      '@deepseek-ai/dsh-tool-fs', '@deepseek-ai/dsh-tool-fs-search', '@deepseek-ai/dsh-tool-jobs',
      '@deepseek-ai/dsh-tool-schedule', '@deepseek-ai/dsh-skill-filesystem', '@deepseek-ai/dsh-tool-skill',
      '@deepseek-ai/dsh-command-goal', '@deepseek-ai/dsh-tool-goal', 'cordis:group',
      '@deepseek-ai/dsh-tool-subagent-control', '@deepseek-ai/dsh-tool-subagent',
      '@deepseek-ai/dsh-workflow-ptc', '@deepseek-ai/dsh-tool-workflow',
      '@deepseek-ai/dsh-tool-ask-user',
      '@deepseek-ai/dsh-tool-todo', '@deepseek-ai/dsh-tool-web', '@deepseek-ai/dsh-tool-cordis',
      '@deepseek-ai/dsh-tool-present', '@deepseek-ai/dsh-tool-document', '@deepseek-ai/dsh-plugin-manager/tools',
      '@deepseek-ai/dsh-plugin-market/tools',
    ]
    for (const name of stdNames) assert.ok(patch.includes(name), `preset-weave 缺 standard 基线行 ${name}`)
    assert.equal(patch.includes('@deepseek-ai/dsh-progress-updates'), false, '0.3.0-rc.5 无此插件，不得声明')
  })

  test('AC-08/package.json：新增 ./preset 导出，删 compatibility，DSH >=0.3.0-rc.5', () => {
    const pkg = JSON.parse(read('package.json'))
    assert.equal(pkg.exports['./preset'], './src/host/preset.js')
    assert.equal(pkg.engines.dsh, '>=0.3.0-rc.5')
    assert.equal(pkg.dsh.compatibility, undefined)
    assert.match(pkg.scripts.check, /src\/host\/preset\.js/)
  })

  test('AC-06：旧兼容文件整删，且全仓旧词 0 命中', () => {
    assert.equal(exists('tests/helpers.js'), false, '旧测试夹具 tests/helpers.js 必须删除')
    assert.equal(exists('skill/workflows/start-engineering.md'), false, '旧触发词编排文件必须删除')
    const hits = []
    for (const p of allTextFiles(ROOT)) {
      const text = readFileSync(p, 'utf8')
      for (const w of LEGACY_WORDS) if (text.includes(w)) hits.push(`${p.replace(ROOT + '\\', '')}:${w}`)
    }
    assert.deepEqual(hits, [], `旧兼容词残留：${hits.join(', ')}`)
  })

  test('AC-02：renderWeaveModeSection 无绑定即注入完整入口且无口令', async () => {
    const mod = await import(pathToFileURL(join(ROOT, 'src/host/prompt-section.js')).href)
    assert.equal(typeof mod.renderWeaveModeSection, 'function')
    assert.equal(mod.renderPromptSection, undefined)
    assert.equal(mod.REBIND_REDLINE, undefined)
    const text = mod.renderWeaveModeSection({ projects: new Map() })
    for (const need of ['织物模式', '确认项目根', 'init-state', 'ec_panel_bind', '两层八角色']) {
      assert.ok(text.includes(need), `首轮 prompt 缺 ${need}`)
    }
    assert.equal(text.includes('开始工程'), false)
  })

  test('AC-03/INV-1：Host apply 纯基座，提供 weaveRuntime 且零工具/命令/section', async () => {
    const mod = await import(pathToFileURL(join(ROOT, 'src/host/index.js')).href)
    const tools = [], commands = [], sections = []
    let provided = null
    const ctx = {
      tools: { register(t) { tools.push(t); return () => {} } },
      commands: { register(c) { commands.push(c); return () => {} } },
      webServer: { register() { return () => {} } },
      systemPrompt: { section(s) { sections.push(s); return () => {} } },
      on() {},
      effect(fn) { fn(); return () => {} },
      provide(name, value) { provided = { name, value }; return () => {} },
    }
    mod.apply(ctx, {})
    assert.deepEqual(tools, [], 'Host 不得注册工具')
    assert.deepEqual(commands, [], 'Host 不得注册 /ec 命令')
    assert.deepEqual(sections, [], 'Host 不得注册 systemPrompt.section')
    assert.equal(provided?.name, 'weaveRuntime')
    assert.ok(provided?.value?.store && provided?.value?.gate)
  })

  test('AC-04/INV-1：preset 作用域入口独占 6 工具 + /ec + section', async () => {
    const mod = await import(pathToFileURL(join(ROOT, 'src/host/preset.js')).href)
    assert.equal(mod.WEAVE_PRESET_ID, 'weave')
    assert.equal(mod.WEAVE_SECTION_ORDER, 10300)
    assert.ok(mod.WEAVE_SECTION_ORDER > 10200, '须排在 DSH DEPLOYMENT_PERSONA_SUFFIX(10200) 之后，避免紧贴 MCP_SERVERS(3100) 描述')
    const tools = [], commands = [], sections = []
    const commandsService = { register(c) { commands.push(c); return () => {} } }
    const toolsService = { register(t) { tools.push(t); return () => {} } }
    const spService = { section(s) { sections.push(s); return () => {} } }
    const ctx = {
      get(name) {
        if (name === 'weaveRuntime') return { store: { projects: new Map() }, gate: {}, defineTool: (spec) => spec, textOutput: {} }
        if (name === 'commands') return commandsService
        if (name === 'tools') return toolsService
        if (name === 'systemPrompt') return spService
        return undefined
      },
      tools: toolsService,
      commands: commandsService,
      systemPrompt: spService,
      effect(fn) { fn(); return () => {} },
    }
    mod.apply(ctx, {})
    assert.deepEqual(tools.map((t) => t.name).sort(), [
      'ec_artifact', 'ec_gate_metrics', 'ec_memory', 'ec_panel_bind', 'ec_panel_update', 'ec_stage',
    ])
    assert.equal(commands.length, 1)
    assert.equal(commands[0].name, 'ec')
    assert.equal(sections.length, 1)
    assert.equal(sections[0].name, 'weave')
    assert.equal(sections[0].order, 10300)
  })

  test('AC-02/根因回归：首轮 prompt 显式声明系统级优先级与前台禁止工具清单', () => {
    const text = read('src/host/prompt-section.js')
    assert.match(text, /非 MCP \/ 工具描述/)
    assert.match(text, /高于 `dsh_boost`/)
    assert.match(text, /用户在需求里写出某个路径\*\*不等于\*\*已确认项目根/)
    assert.match(text, /工具级禁止清单/)
    assert.match(text, /`subagent` 异步委派主控/)
    assert.match(text, /必须调用 DSH 自带 `ask_user_question` 弹出选项框/)
    assert.match(text, /禁止只回一句纯文本等用户打字/)
    assert.match(text, /允许在必要时弹阻塞提问卡片/)
    assert.match(text, /后台边界（硬，禁止直接向用户提问）/)
    assert.match(text, /由前台代为弹窗提问/)
    assert.equal(text.includes('不弹阻塞提问卡片'), false, '不得用笼统禁词压掉首轮 ask_user_question 选项弹窗')
    assert.equal(read('src/host/preset.js').includes('WEAVE_SECTION_ORDER = 5010'), false)
  })

  test('AC-07：新拓扑夹具 tests/weave-fixture.js 存在且无旧兼容别名', async () => {
    assert.equal(exists('tests/weave-fixture.js'), true)
    const mod = await import(pathToFileURL(join(ROOT, 'tests/weave-fixture.js')).href)
    assert.equal(typeof mod.createWeaveFixture, 'function')
    const host = await import(pathToFileURL(join(ROOT, 'src/host/index.js')).href)
    assert.equal(host.applyPreset, undefined)
    assert.equal(host.renderPromptSection, undefined)
  })
})
