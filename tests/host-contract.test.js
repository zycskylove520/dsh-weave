/**
 * tests/host-contract.test.js —— 真实宿主契约：SystemPrompt.section + defineTool 编译全部 6 spec。
 * 织物模式唯一拓扑：Host 纯基座、preset 作用域独占 6 工具与 prompt section。
 */
import { test, describe } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { pathToFileURL } from 'node:url'

const EXE_DIR = 'D:/Software/DeepSeek Harness'
const HOST_MODULES = [
  `${EXE_DIR}/resources/app.asar/dsh/node_modules/@deepseek-ai`,
  `${EXE_DIR}/resources/app/dsh/node_modules/@deepseek-ai`,
].find((p) => existsSync(`${p}/dsh-tools/lib/index.js`))
if (HOST_MODULES) process.env.DSH_HOST_MODULES = HOST_MODULES
const { defineTool } = HOST_MODULES ? await import(pathToFileURL(`${HOST_MODULES}/dsh-tools/lib/index.js`).href) : {}
const { SystemPrompt, TOOL_ORDER_REST, renderPrompt } = HOST_MODULES
  ? await import(pathToFileURL(`${HOST_MODULES}/dsh-system-prompt/lib/index.js`).href)
  : {}
const { Context } = HOST_MODULES ? await import(pathToFileURL(`${HOST_MODULES}/cordis/lib/index.js`).href) : {}
const { apply } = await import('../src/host/index.js')
const { createWeaveFixture } = await import('./weave-fixture.js')
const { createPanelStore } = await import('../src/host/panel-store.js')
const { renderWeaveModeSection } = await import('../src/host/prompt-section.js')
const { candidateRoots } = await import('../src/host/index.js')

describe('宿主树发现（0.3.x app.asar）', () => {
  test('candidateRoots 含 app.asar 宿主树与 DSH_INSTALL_DIR 派生根', () => {
    const roots = candidateRoots()
    if (process.env.DSH_INSTALL_DIR) {
      assert.ok(roots.includes(dirname(process.env.DSH_INSTALL_DIR)), '应含 DSH_INSTALL_DIR 的 @deepseek-ai 作用域目录')
    }
    if (String(process.execPath).toLowerCase().includes('deepseek harness.exe')) {
      assert.ok(roots.includes(`${EXE_DIR}/resources/app.asar/dsh/node_modules/@deepseek-ai`))
    }
  })
})

const describeHost = HOST_MODULES ? describe : describe.skip
describeHost('真实宿主契约', () => {
  test('systemPrompt.section({name,order,text}) 被 SystemPrompt 接受并 assemble；无绑定首轮注入完整入口与纪律', async () => {
    const ctx = new Context()
    const sp = new SystemPrompt(ctx, {
      toolOrder: { get: () => [TOOL_ORDER_REST] },
      includeHarnessIdentity: { get: () => false },
      includeRuntimeContext: { get: () => false },
      personaPrefix: { get: () => '' },
      personaSuffix: { get: () => '' },
    })
    const store = createPanelStore()
    const unbound = renderWeaveModeSection(store)
    assert.match(unbound, /ec_panel_bind|⌖/)
    assert.match(unbound, /确认项目根[\s\S]*init-state[\s\S]*ec_panel_bind/)
    assert.match(unbound, /两层八角色/)
    assert.equal(/阶段=|流程：/.test(unbound), false, '无绑定不得含已绑定阶段/流程数字')
    const section = { name: 'weave', order: 10300, text: () => renderWeaveModeSection(store) }
    assert.doesNotThrow(() => sp.section(section))
    const assembly = await sp.assemble({})
    assert.match(renderPrompt(assembly), /ec_panel_bind|⌖/)
    assert.equal('key' in section, false)
    assert.equal('render' in section, false)
    assert.equal(Number.isFinite(section.order), true)
  })

  test('真实 defineTool 编译全部 6 个属性映射 DSL spec；Host apply 零工具且 preset 装配 6 工具', () => {
    const { tools } = createWeaveFixture()
    assert.equal(tools.length, 6)
    const registered = []
    const ctx = {
      tools: { register(tool) { registered.push(tool) } },
      webServer: { register() {} },
      effect(fn) { fn() },
      get(name) { if (name === 'systemPrompt') return undefined; return undefined },
    }
    assert.doesNotThrow(() => apply(ctx, {}))
    assert.equal(registered.length, 0, 'Host 纯基座不得注册工具')
    for (const spec of tools) {
      const compiled = defineTool({ ...spec, output: { schema: { type: 'object', properties: {}, additionalProperties: true }, render: (_a, v) => [{ type: 'text', text: JSON.stringify(v) }] } })
      assert.equal(compiled.name, spec.name)
      assert.equal(compiled.parameters.type, 'object')
      assert.ok(compiled.parameters.properties && typeof compiled.parameters.properties === 'object')
      assert.ok(Array.isArray(compiled.parameters.required))
      assert.equal(spec.parameters.type, undefined, `${spec.name} 必须是属性映射 DSL 根`)
      assert.equal(spec.parameters.properties, undefined, `${spec.name} 不能是 JSON Schema object`)
    }
    const src = readFileSync(new URL('../src/host/index.js', import.meta.url), 'utf8')
    const presetSrc = readFileSync(new URL('../src/host/preset.js', import.meta.url), 'utf8')
    assert.equal(src.includes('localDefineTool'), false)
    assert.equal(presetSrc.includes('localDefineTool'), false)
  })
})
