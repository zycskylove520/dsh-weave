/**
 * tests/host-contract.test.js —— ⑥ 真实宿主契约：SystemPrompt.section + defineTool 编译全部 6 spec。
 */
import { test, describe } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

const HOST_MODULES = 'D:/Software/DeepSeek Harness/resources/app/dsh/node_modules/@deepseek-ai'
process.env.DSH_HOST_MODULES = HOST_MODULES
const { defineTool } = await import(pathToFileURL(`${HOST_MODULES}/dsh-tools/lib/index.js`).href)
const { SystemPrompt, TOOL_ORDER_REST, renderPrompt } = await import(pathToFileURL(`${HOST_MODULES}/dsh-system-prompt/lib/index.js`).href)
const { Context } = await import(pathToFileURL(`${HOST_MODULES}/cordis/lib/index.js`).href)
const { apply } = await import('../src/host/index.js')
const { createFixture } = await import('./helpers.js')
const { createPanelStore } = await import('../src/host/panel-store.js')
const { renderPromptSection } = await import('../src/host/prompt-section.js')

describe('真实宿主契约', () => {
  test('systemPrompt.section({name,order,text}) 被 SystemPrompt 接受并 assemble；未绑定只出重绑定红线', async () => {
    const ctx = new Context()
    const sp = new SystemPrompt(ctx, {
      toolOrder: { get: () => [TOOL_ORDER_REST] },
      includeHarnessIdentity: { get: () => false },
      includeRuntimeContext: { get: () => false },
      personaPrefix: { get: () => '' },
      personaSuffix: { get: () => '' },
    })
    const store = createPanelStore()
    const unbound = renderPromptSection(store)
    assert.match(unbound, /ec_panel_bind|⌖/)
    assert.equal(/阶段=|G1 |G2 |G3 /.test(unbound), false, '未绑定不得含阶段/门数字')
    const section = { name: 'weave', order: 5010, text: () => renderPromptSection(store) }
    assert.doesNotThrow(() => sp.section(section))
    const assembly = await sp.assemble({})
    assert.match(renderPrompt(assembly), /ec_panel_bind|⌖/)
    assert.equal('key' in section, false)
    assert.equal('render' in section, false)
    assert.equal(Number.isFinite(section.order), true)
  })

  test('真实 defineTool 编译全部 6 个属性映射 DSL spec；apply 注册零异常且无 localDefineTool', () => {
    const { tools } = createFixture()
    assert.equal(tools.length, 6)
    const registered = []
    const ctx = {
      tools: { register(tool) { registered.push(tool) } },
      webServer: { register() {} },
      effect(fn) { fn() },
      get(name) { if (name === 'systemPrompt') return undefined; return undefined },
    }
    assert.doesNotThrow(() => apply(ctx, {}))
    assert.equal(registered.length, 6)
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
    assert.equal(src.includes('localDefineTool'), false)
  })
})
