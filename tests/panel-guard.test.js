/**
 * tests/panel-guard.test.js —— ② 前置门与拒绝口径：PANEL_NOT_BOUND / HOST_CWD_WRITE_BLOCKED / STATE_MISSING。
 */
import { test, describe, after } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { homedir } from 'node:os'
import { createWeaveFixture } from './weave-fixture.js'
import EcGate, { statePathOf } from '../src/host/gate-service.js'
import { guardWrite, bindProject } from '../src/host/panel-store.js'

const roots = []
const freshRoot = () => {
  const r = mkdtempSync(join(tmpdir(), 'ec-panel-guard-'))
  roots.push(r)
  return r
}
after(() => { for (const r of roots) { try { rmSync(r, { recursive: true, force: true }) } catch { /* ignore */ } } })

const sha = (p) => existsSync(p) ? readFileSync(p, 'utf8') : null

describe('写口前置门与宿主 cwd 守卫', () => {
  test('未绑定时全部写口返回 PANEL_NOT_BOUND 且 state.json sha256 不变；只读口不拦', async () => {
    const { tools, store } = createWeaveFixture()
    const byName = Object.fromEntries(tools.map((t) => [t.name, t]))
    const root = freshRoot()
    mkdirSync(join(root, '.ec-state'), { recursive: true })
    writeFileSync(statePathOf(root), JSON.stringify({ ...await new EcGate().read(root), stage: 'coding' }), 'utf8')
    const before = sha(statePathOf(root))
    const writes = [
      ['ec_stage', { mode: 'confirm-gate', gate: 'G1', decisionBasis: 'PRD §' }],
      ['ec_stage', { mode: 'new-task' }],
      ['ec_stage', { mode: 'tdd', failingTest: 't.test.js' }],
      ['ec_stage', { mode: 'green', outputDigest: 'ok' }],
      ['ec_stage', { mode: 'verify', command: 'node --test', outputDigest: 'ok' }],
      ['ec_stage', { mode: 'plan', units: [{ id: 'P1' }] }],
      ['ec_stage', { mode: 'memory-updated' }],
      ['ec_artifact', { action: 'create', kind: 'prd' }],
      ['ec_memory', { action: 'init' }],
      ['ec_memory', { action: 'write', layer: 'conventions', content: 'x' }],
      ['ec_memory', { action: 'patch', layer: 'conventions', id: 'R-1', content: 'x' }],
      ['ec_gate_metrics', { action: 'record', gate: 'G1', outcome: '通过' }],
      ['ec_panel_update', { display: { title: 'x' } }],
    ]
    for (const [name, args] of writes) {
      const r = await byName[name].execute({ ...args, projectRoot: root })
      assert.equal(r.ok, false, `${name} ${JSON.stringify(args)} 应被拦`)
      assert.equal(r.error.code, 'PANEL_NOT_BOUND', `${name} ${JSON.stringify(args)}: ${JSON.stringify(r)}`)
    }
    assert.equal(sha(statePathOf(root)), before)
    assert.equal(store.projects.size, 0)
    for (const [name, args] of [
      ['ec_stage', { mode: 'query' }], ['ec_stage', { mode: 'next-role' }], ['ec_stage', { mode: 'compliance' }],
      ['ec_artifact', { action: 'validate', kind: 'prd' }],
      ['ec_memory', { action: 'recall', query: 'x' }],
      ['ec_gate_metrics', { action: 'list' }],
    ]) {
      const r = await byName[name].execute({ ...args, projectRoot: root })
      assert.equal(r.ok, true, `${name} 只读口不应被拦：${JSON.stringify(r)}`)
    }
  })

  test('HOST_CWD_WRITE_BLOCKED 先于 PANEL_NOT_BOUND：=cwd、profile 根/子目录、.. 折叠；合法业务根与远端标签不误拒', async () => {
    const { tools } = createWeaveFixture()
    const byName = Object.fromEntries(tools.map((t) => [t.name, t]))
    const cwd = process.cwd()
    const dshHome = process.env.DSH_HOME || join(homedir(), '.dsh')
    const profile = join(dshHome, 'profiles', 'desktop')
    const cases = [cwd, profile, join(profile, 'nested'), join(cwd, 'sub', '..', '.ec-state')]
    for (const root of cases) {
      const err = guardWrite({ projects: new Map() }, root)
      assert.ok(err && err.code === 'HOST_CWD_WRITE_BLOCKED', `${root} → ${JSON.stringify(err)}`)
      const r = await byName.ec_stage.execute({ mode: 'verify', command: 'x', outputDigest: 'y', projectRoot: root })
      assert.equal(r.error?.code, 'HOST_CWD_WRITE_BLOCKED', `${root}: ${JSON.stringify(r)}`)
    }
    const legal = freshRoot()
    assert.equal(guardWrite({ projects: new Map() }, legal)?.code, 'PANEL_NOT_BOUND')
    const remote = '@T4服务器:/yitu/zyc/EasyAI/EasyService'
    assert.equal(guardWrite({ projects: new Map() }, remote)?.code, 'PANEL_NOT_BOUND')
  })

  test('STATE_MISSING：绑定与 POST /bind 均不创建 <root>/.ec-state 与宿主 cwd 文件，不装内存广播', async () => {
    const { tools, store } = createWeaveFixture()
    const byName = Object.fromEntries(tools.map((t) => [t.name, t]))
    const root = freshRoot()
    const cwdState = join(process.cwd(), '.ec-state')
    const beforeCwd = existsSync(cwdState) ? readdirSync(cwdState) : []
    const r = await byName.ec_panel_bind.execute({ projectRoot: root })
    assert.equal(r.ok, false)
    assert.equal(r.error.code, 'STATE_MISSING')
    assert.equal(r.error.details.projectRoot, root)
    assert.equal(existsSync(join(root, '.ec-state')), false)
    assert.deepEqual(existsSync(cwdState) ? readdirSync(cwdState) : [], beforeCwd, '宿主 cwd .ec-state 内容不得新增')
    assert.equal(store.projects.size, 0)
    assert.equal(store.events.length, 0)
  })

  test('未绑定 compliance 与 validate（目标文件存在）均不写 state.json', async () => {
    const { tools, store } = createWeaveFixture()
    const byName = Object.fromEntries(tools.map((t) => [t.name, t]))
    const root = freshRoot()
    mkdirSync(join(root, '.ec-state'), { recursive: true })
    writeFileSync(statePathOf(root), JSON.stringify({ ...await new EcGate().read(root), stage: 'coding' }), 'utf8')
    const p = join(root, '.project_memory', 'tmp', 'PRD.md')
    mkdirSync(join(root, '.project_memory', 'tmp'), { recursive: true })
    writeFileSync(p, '# PRD\n## 目标\n## 用户与场景\n## 用户故事\n## 优先级\n## 验收标准\n## 开放问题\n', 'utf8')
    const before = sha(statePathOf(root))
    const comp = await byName.ec_stage.execute({ mode: 'compliance', projectRoot: root })
    assert.equal(comp.ok, true)
    assert.equal(sha(statePathOf(root)), before, '未绑定 compliance 后 state.json sha 不变')
    const val = await byName.ec_artifact.execute({ action: 'validate', kind: 'prd', path: p, projectRoot: root })
    assert.equal(val.ok, true)
    assert.equal(val.status, 'valid')
    assert.equal(sha(statePathOf(root)), before, '未绑定 + 文件存在时 validate 不写 state.json')
    assert.equal(store.projects.size, 0)
  })
})
