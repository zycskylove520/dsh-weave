/**
 * tests/routing-plan.test.js —— 回归测试（session-b820e44d 后续需求）：
 *  1. 织物模式首轮入口（零口令）：有代码无记忆库 → 直接建库不问；空目录/已有记忆库 → 才问用户。
 *  2. state.plan 写入口：ec_stage(mode=plan) / setPlan / /ec plan 能把单元落进 state.plan。
 *
 * 历史缺口：state.plan 初始 []，全项目没有任何入口新增单元——update() 只能 find 已存在
 * 单元再改，ec_artifact create plan 只写 md 不碰 state.plan。agent 写完 PLAN.md 后
 * state.plan 永远空，Web 面板与形态B并行读它等于废字段。
 */
import { test, describe, after } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import EcGate, { statePathOf, resolveAllowedRoot } from '../src/host/gate-service.js'
import { createWeaveFixture, weavePromptOf } from './weave-fixture.js'

const fixture = createWeaveFixture()
const byName = fixture.autoByName
const runEcCommand = fixture.runEcCommand
const madeRoots = []
const freshRoot = () => { const r = mkdtempSync(join(tmpdir(), 'ec-routeplan-')); madeRoots.push(r); return r }
after(() => { for (const r of madeRoots) { try { rmSync(r, { recursive: true, force: true }) } catch { /* noop */ } } })

describe('需求1：织物模式首轮入口（零口令）', () => {
  const g = new EcGate()
  test('promptSection 明确写出：有代码无记忆库直接建库、不问用户', async () => {
    const prompt = weavePromptOf(null)
    assert.ok(prompt.includes('织物模式已启用'), prompt)
    assert.ok(/不再询问|直接/.test(prompt), `缺"直接建库不问"纪律：${prompt}`)
    assert.ok(/已有项目代码.*没有 \.project_memory/.test(prompt), `缺"有代码无记忆库"分支：${prompt}`)
  })
  test('promptSection 明确写出：空目录交产品岗澄清；已有记忆库免确认项目根、意图不明才弹窗', async () => {
    const prompt = weavePromptOf(null)
    assert.ok(/目录是空的.*产品岗主导需求澄清/.test(prompt), `缺"空目录交产品岗澄清"分支：${prompt}`)
    assert.ok(/若已有 `\.project_memory\/INDEX\.md`.*不再弹项目根确认框/.test(prompt), `缺"已有记忆库免确认"分支：${prompt}`)
  })
  test('未绑定工程根：注入织物模式首轮入口与两层八角色，零已绑定阶段数字', async () => {
    const prompt = weavePromptOf(null)
    assert.match(prompt, /织物模式已启用/)
    assert.match(prompt, /宿主内存尚未绑定任何工程根/)
    assert.match(prompt, /ec_panel_bind|⌖/)
    assert.match(prompt, /两层八角色/)
    assert.equal(/阶段=|流程：/.test(prompt), false)
  })
  test('首轮入口声明"两段式/前置"时序，避免误读成连目录都不问', async () => {
    const prompt = weavePromptOf(null)
    assert.ok(/两段式/.test(prompt), `缺两段式声明：${prompt}`)
    assert.ok(/确定项目根.*强制前置|强制前置.*确定项目根/.test(prompt), `缺前置声明：${prompt}`)
    assert.ok(/不可省略|用户确认前不得写任何文件/.test(prompt), prompt)
  })
  test('已绑定根时跳过首轮项目根确认，不再重复弹窗', async () => {
    const root = freshRoot()
    const prompt = weavePromptOf(root)
    assert.ok(prompt.includes('跳过首轮项目根确认'), '已绑定根不得再注入首轮确认流程')
    assert.equal(prompt.includes('两段式'), false, '已绑定根不得再注入两段式入口')
    assert.equal(prompt.includes('是否在 `<候选项目根>` 进行工程构建'), false)
  })
})

describe('需求2：state.plan 写入口', () => {
  test('ec_stage(mode=plan) 把单元落进 state.plan（全量替换）', async () => {
    const root = freshRoot()
    const units = [
      { id: 'P1', target: '核心状态', ownerFiles: ['rules.js'], acceptance: '单测绿', status: 'todo', constraints: ['R-SVC-01'] },
      { id: 'P2', target: '工具层', ownerFiles: ['tools.js'], acceptance: '工具测试绿' },
    ]
    const r = await byName.ec_stage.execute({ mode: 'plan', units, projectRoot: root })
    assert.equal(r.ok, true, JSON.stringify(r.error))
    assert.equal(r.plan.length, 2)
    const state = JSON.parse(readFileSync(statePathOf(root), 'utf8'))
    assert.equal(state.plan.length, 2)
    assert.equal(state.plan[0].id, 'P1')
    assert.deepEqual(state.plan[0].ownerFiles, ['rules.js'])
    assert.deepEqual(state.plan[0].constraints, ['R-SVC-01'])
    assert.equal(state.plan[1].status, 'todo', '缺省状态应为 todo')

    // 全量替换
    const r2 = await byName.ec_stage.execute({ mode: 'plan', units: [{ id: 'P9', target: '新计划' }], projectRoot: root })
    assert.equal(r2.ok, true)
    const state2 = JSON.parse(readFileSync(statePathOf(root), 'utf8'))
    assert.equal(state2.plan.length, 1)
    assert.equal(state2.plan[0].id, 'P9')
  })

  test('setPlan 校验：非数组 / 缺 id / id 重复 / 非法状态 / ownerFiles 非数组一律拒', async () => {
    const root = freshRoot()
    const g = new EcGate()
    assert.equal((await g.setPlan(root, 'not-array')).ok, false)
    assert.equal((await g.setPlan(root, [{ target: 'x' }])).ok, false, '缺 id')
    assert.equal((await g.setPlan(root, [{ id: 'P1' }, { id: 'P1' }])).ok, false, 'id 重复')
    assert.equal((await g.setPlan(root, [{ id: 'P1', status: 'weird' }])).ok, false, '非法状态')
    assert.equal((await g.setPlan(root, [{ id: 'P1', ownerFiles: 'rules.js' }])).ok, false, 'ownerFiles 非数组')
    assert.equal((await g.setPlan(root, [{ id: 'P1', constraints: [1, 2] }])).ok, false, 'constraints 非字符串数组')
  })

  test('setPlan 落盘后形态B并行能识别多单元（ownerFiles 不重叠）', async () => {
    const root = freshRoot()
    const g = new EcGate()
    // 落齐 developer 之前的所有交接物（PRD/ADR/CONTRACT），但【不落 plan 交接物】——
    // developer 岗以 plan 交接物为准出；落了 plan 就会被判该岗已完成、推进到 tester，
    // 就测不到 developer 岗的形态B并行判定。state.plan 单元是独立字段，与 plan 交接物分开。
    for (const k of ['prd', 'adr', 'contract']) {
      await g.update(root, { artifact: k, path: join(root, '.project_memory', 'tmp', k.toUpperCase() + '.md') })
    }
    await g.confirmGate(root, 'G1', {}); await g.confirmGate(root, 'G2', {})
    await g.setPlan(root, [
      { id: 'P1', ownerFiles: ['rules.js'] },
      { id: 'P2', ownerFiles: ['tools.js'] },
    ])
    const role = await g.nextRole(root)
    assert.equal(role.role, 'developer', JSON.stringify(role))
    assert.equal(role.mode, 'B', JSON.stringify(role))
    assert.equal(role.roles.length, 2)
  })

  test('/ec plan --units JSON 同步 state.plan', async () => {
    const root = freshRoot()
    const units = [{ id: 'P1', target: '经命令行', ownerFiles: ['a.js'], acceptance: 'ok' }]
    const r = await runEcCommand(`plan --units '${JSON.stringify(units)}'`, root)
    assert.equal(r.ok, true, JSON.stringify(r.error))
    const state = JSON.parse(readFileSync(statePathOf(root), 'utf8'))
    assert.equal(state.plan.length, 1)
    assert.equal(state.plan[0].id, 'P1')
  })

  test('/ec plan --units 非 JSON 返回 INVALID_INPUT', async () => {
    const root = freshRoot()
    const r = await runEcCommand('plan --units not-json', root)
    assert.equal(r.ok, false)
    assert.equal(r.error.code, 'INVALID_INPUT')
  })

  test('promptSection 写清：写完 PLAN.md 必须调 ec_stage(mode=plan) 同步 state', async () => {
    const root = freshRoot()
    const prompt = weavePromptOf(root)
    assert.ok(/PLAN 单元同步/.test(prompt), prompt)
    assert.ok(/ec_stage\(mode="plan"/.test(prompt), `缺 mode=plan 指引：${prompt}`)
  })
})
