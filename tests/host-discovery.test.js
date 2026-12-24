/**
 * tests/host-discovery.test.js —— 真实 Electron 宿主树发现：零 DSH_HOST_MODULES 时也能经 execPath 找到 dsh-tools。
 */
import { test, describe, after } from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'

/** 主控实测的真实 Electron 宿主可执行文件路径。 */
const REAL_EXE = 'D:\\Software\\DeepSeek Harness\\DeepSeek Harness.exe'
const EXE_DIR = 'D:\\Software\\DeepSeek Harness'
const PACKAGED_HOST_MODULES = join(EXE_DIR, 'resources', 'app', 'dsh', 'node_modules', '@deepseek-ai')
const APP_LAYER_HOST_MODULES = join(EXE_DIR, 'resources', 'app', 'node_modules', '@deepseek-ai')

const originalExecPath = process.execPath
delete process.env.DSH_HOST_MODULES
process.execPath = REAL_EXE

const mod = await import('../src/host/index.js')
const { createFixture } = await import('./helpers.js')

after(() => { process.execPath = originalExecPath })

describe('真实 Electron 宿主树发现', () => {
  test('candidateRoots 导出并按 execPath 推导打包宿主树 resources/app/dsh/node_modules/@deepseek-ai', () => {
    assert.equal(typeof mod.candidateRoots, 'function', 'candidateRoots 必须导出供测试')
    const roots = mod.candidateRoots()
    assert.ok(roots.includes(PACKAGED_HOST_MODULES), `候选根应含 ${PACKAGED_HOST_MODULES}`)
    assert.ok(roots.includes(APP_LAYER_HOST_MODULES), `候选根应含 ${APP_LAYER_HOST_MODULES}`)
  })

  test('candidateRoots 保持 DSH_HOST_MODULES / APPDATA / DSH_HOME 原有候选顺序', () => {
    const sentinel = 'D:\\sentinel\\host-modules\\@deepseek-ai'
    process.env.DSH_HOST_MODULES = sentinel
    try {
      const roots = mod.candidateRoots()
      assert.equal(roots[0], sentinel)
      assert.ok(roots.indexOf(sentinel) < roots.indexOf(PACKAGED_HOST_MODULES))
      assert.ok(roots.includes(PACKAGED_HOST_MODULES))
    } finally {
      delete process.env.DSH_HOST_MODULES
    }
  })

  test('无 DSH_HOST_MODULES 时 fromHostTree 命中真实宿主 dsh-tools 的 defineTool', async () => {
    assert.equal(typeof mod.fromHostTree, 'function', 'fromHostTree 应导出供宿主发现探针')
    const dtMod = await mod.fromHostTree('dsh-tools')
    assert.equal(typeof dtMod?.defineTool, 'function', '应从真实宿主树加载 defineTool')
  })

  test('无 DSH_HOST_MODULES 时 apply 经真实宿主 defineTool 注册全部 6 个工具且无跳过日志', () => {
    const { tools } = createFixture()
    const registered = []
    const errors = []
    const originalError = console.error
    console.error = (...args) => errors.push(args.map(String).join(' '))
    try {
      const ctx = {
        tools: { register(tool) { registered.push(tool) } },
        webServer: { register() {} },
        effect(fn) { fn() },
        get() { return undefined },
      }
      assert.doesNotThrow(() => mod.apply(ctx, {}))
    } finally {
      console.error = originalError
    }
    assert.deepEqual(errors, [], '不得出现未找到 defineTool 的跳过日志')
    assert.deepEqual(registered.map((t) => t.name).sort(), tools.map((s) => s.name).sort())
    assert.ok(registered.some((t) => t.name === 'ec_panel_bind'))
    assert.ok(registered.some((t) => t.name === 'ec_panel_update'))
  })
})
