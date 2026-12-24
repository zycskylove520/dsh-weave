/**
 * tests/two-tier.test.js —— 两层八角色、主控拍板依据、记忆审计与收尾门合规硬判定回归。
 */
import { test, describe, after } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createWeaveFixture } from './weave-fixture.js'
import { initialState, STATE_DIR_NAME, statePathOf, setRoleDefaults } from '../src/host/gate-service.js'
import { apply, pendingConfirmOf, recordedDecisionsOf } from '../src/host/index.js'
import { ARTIFACTS_DIR } from '../src/host/artifacts.js'

const fixture = createWeaveFixture()
const byName = fixture.autoByName
const ecGate = fixture.gate
const runEcCommand = fixture.runEcCommand
const madeRoots = []
const freshRoot = () => {
  const r = tmpdir() + '/ec-two-tier-' + Math.random().toString(36).slice(2) + '-' + Date.now()
  mkdirSync(r, { recursive: true }); madeRoots.push(r); return r
}
after(() => { for (const r of madeRoots) { try { rmSync(r, { recursive: true, force: true }) } catch { /* ignore */ } } })

async function buildCompleteProject(root) {
  for (const kind of ['prd', 'adr', 'contract', 'plan', 'testReport', 'brief', 'findings', 'release']) {
    const r = await byName.ec_artifact.execute({ action: 'create', kind, projectRoot: root })
    assert.equal(r.ok, true, `${kind}: ${JSON.stringify(r.error)}`)
  }
  assert.equal((await byName.ec_stage.execute({
    mode: 'plan', projectRoot: root,
    units: [{ id: 'P1', target: '示例单元', ownerFiles: ['a.js'], acceptance: 'ok', status: 'done', constraints: [] }],
  })).ok, true)
  assert.equal((await byName.ec_stage.execute({ mode: 'confirm-gate', gate: 'G1', decisionBasis: 'PRD.md §验收标准', projectRoot: root })).ok, true)
  assert.equal((await byName.ec_stage.execute({ mode: 'confirm-gate', gate: 'G2', decisionBasis: 'ADR.md §选型', projectRoot: root })).ok, true)
  assert.equal((await byName.ec_stage.execute({ mode: 'tdd', failingTest: 't.test.js', outputDigest: '1 failed', projectRoot: root })).ok, true)
  assert.equal((await byName.ec_stage.execute({ mode: 'verify', command: 'node --test', outputDigest: 'all pass', projectRoot: root })).ok, true)
  assert.equal((await byName.ec_stage.execute({ mode: 'confirm-gate', gate: 'G3', command: 'node --test', outputDigest: 'all pass', projectRoot: root })).ok, true)
  assert.equal((await ecGate.confirmGoNoGo(root, 'approve', 'RELEASE.md §发布检查')).ok, true)
}

describe('两层八角色 · 主控拍板与记忆审计', () => {
  test('initialState 固定两层八角色与 controller 拍板权，无能力分流字段', () => {
    const s = initialState(freshRoot())
    assert.equal(s.version, 1)
    assert.equal(s.roleModel, 'two-tier')
    assert.equal(s.gateAuthority, 'controller')
    assert.deepEqual(s.decisionBasis, { G1: null, G2: null, goNoGo: null })
    assert.equal(s.memoryUpdatedByController, false)
    assert.equal(s.gateCompliance, null)
    assert.equal('delegationMode' in s, false)
    assert.equal('asyncMode' in s, false)
  })

  test('G1/G2 缺 decisionBasis 被 NO_DECISION_BASIS 拦住；给依据后落盘并 ok', async () => {
    const root = freshRoot()
    await byName.ec_artifact.execute({ action: 'create', kind: 'prd', projectRoot: root })
    const bad = await byName.ec_stage.execute({ mode: 'confirm-gate', gate: 'G1', projectRoot: root })
    assert.equal(bad.error.code, 'NO_DECISION_BASIS')
    const ok = await byName.ec_stage.execute({ mode: 'confirm-gate', gate: 'G1', decisionBasis: 'PRD.md §验收标准', projectRoot: root })
    assert.equal(ok.ok, true)
    const s = await ecGate.read(root)
    assert.equal(s.decisionBasis.G1, 'PRD.md §验收标准')
    assert.equal(s.gates.G1.confirmedBy, 'controller')
    assert.deepEqual(recordedDecisionsOf(s), [{ gate: 'G1', basis: 'PRD.md §验收标准', by: 'controller' }])
    assert.equal(pendingConfirmOf(s), null, 'ADR/CONTRACT 未落盘时无待拍板门')
  })

  test('go-no-go 由主控拍板并落盘依据', async () => {
    const root = freshRoot()
    for (const kind of ['prd', 'adr', 'contract', 'plan', 'testReport', 'brief', 'findings']) {
      await byName.ec_artifact.execute({ action: 'create', kind, projectRoot: root })
    }
    const bad = await runEcCommand('go-no-go approve', root)
    assert.equal(bad.error.code, 'NO_DECISION_BASIS')
    const ok = await runEcCommand('go-no-go approve --basis "RELEASE.md §发布检查"', root)
    assert.equal(ok.ok, true, JSON.stringify(ok.error))
    assert.equal(ok.decision, 'go')
    assert.equal((await ecGate.read(root)).decisionBasis.goNoGo, 'RELEASE.md §发布检查')
  })

  test('memory-updated 登记主控记忆更新（审计提示，不机械拦截 ec_memory）', async () => {
    const root = freshRoot()
    assert.equal((await ecGate.read(root)).memoryUpdatedByController, false)
    const r = await byName.ec_stage.execute({ mode: 'memory-updated', projectRoot: root })
    assert.equal(r.ok, true)
    assert.equal(r.memoryUpdatedByController, true)
    const cmd = await runEcCommand('memory-updated', root)
    assert.equal(cmd.ok, true)
    assert.equal(cmd.memoryUpdatedByController, true)
  })

  test('Config gateAuthority 默认 controller，apply 接线', () => {
    const ctx = { get: () => null, effect: () => {} }
    apply(ctx, { gateAuthority: 'controller' })
    setRoleDefaults({ gateAuthority: 'controller' })
    assert.equal(initialState(freshRoot()).gateAuthority, 'controller')
  })

  test('gateAuthority=user 可选模式：G1/G2 须人确认，go-no-go 须 userConfirmed，合规判定不要求 decisionBasis', async () => {
    const root = freshRoot()
    const s = await ecGate.read(root)
    s.gateAuthority = 'user'
    await ecGate.write(s, root)
    await byName.ec_artifact.execute({ action: 'create', kind: 'prd', projectRoot: root })
    const bad = await byName.ec_stage.execute({ mode: 'confirm-gate', gate: 'G1', projectRoot: root })
    assert.equal(bad.error.code, 'NOT_USER_CONFIRMED')
    const ok = await byName.ec_stage.execute({ mode: 'confirm-gate', gate: 'G1', userConfirmed: true, projectRoot: root })
    assert.equal(ok.ok, true, JSON.stringify(ok.error))
    assert.equal(ok.gates.G1.confirmedBy, 'user')
    for (const kind of ['adr', 'contract', 'plan', 'testReport', 'brief', 'findings']) {
      await byName.ec_artifact.execute({ action: 'create', kind, projectRoot: root })
    }
    await byName.ec_stage.execute({
      mode: 'plan', projectRoot: root,
      units: [{ id: 'P1', target: '示例单元', ownerFiles: ['a.js'], acceptance: 'ok', status: 'done', constraints: [] }],
    })
    const ngBad = await ecGate.confirmGoNoGo(root, 'approve', '', {})
    assert.equal(ngBad.error.code, 'NOT_USER_CONFIRMED')
    const ngOk = await ecGate.confirmGoNoGo(root, 'approve', '', { userConfirmed: true })
    assert.equal(ngOk.ok, true, JSON.stringify(ngOk.error))
    // 合规判定在 user 模式认可人确认，不要求 decisionBasis
    await ecGate.confirmGate(root, 'G2', { userConfirmed: true })
    await byName.ec_stage.execute({ mode: 'tdd', failingTest: 't.test.js', outputDigest: '1 failed', projectRoot: root })
    await byName.ec_stage.execute({ mode: 'verify', command: 'node --test', outputDigest: 'all pass', projectRoot: root })
    await byName.ec_stage.execute({ mode: 'confirm-gate', gate: 'G3', command: 'node --test', outputDigest: 'all pass', projectRoot: root })
    mkdirSync(join(root, ARTIFACTS_DIR), { recursive: true })
    writeFileSync(join(root, ARTIFACTS_DIR, 'GATE-LOG.md'), [
      JSON.stringify({ gate: 'G1', outcome: '通过' }),
      JSON.stringify({ gate: 'G2', outcome: '通过' }),
      JSON.stringify({ gate: 'G3', outcome: '通过' }),
    ].join('\n') + '\n', 'utf8')
    await byName.ec_stage.execute({ mode: 'memory-updated', projectRoot: root })
    const comp = await byName.ec_stage.execute({ mode: 'compliance', projectRoot: root })
    assert.equal(comp.passed, true, JSON.stringify(comp.missing))
  })
})

describe('收尾门合规硬判定 · 复用 GATE-LOG', () => {
  test('门未齐 / 缺 GATE-LOG 行 → compliance 二元不通过，列出缺项', async () => {
    const root = freshRoot()
    const r = await byName.ec_stage.execute({ mode: 'compliance', projectRoot: root })
    assert.equal(r.ok, true)
    assert.equal(r.passed, false)
    assert.ok(r.missing.length > 0)
  })

  test('补齐全部交接物+拍板依据+GATE-LOG「通过」行+记忆登记 → compliance 通过', async () => {
    const root = freshRoot()
    await buildCompleteProject(root)
    const logPath = join(root, ARTIFACTS_DIR, 'GATE-LOG.md')
    mkdirSync(join(root, ARTIFACTS_DIR), { recursive: true })
    writeFileSync(logPath, [
      JSON.stringify({ date: '2026-12-23', stage: '产品', gate: 'G1', outcome: '通过', missing: '', disposition: '主控拍板' }),
      JSON.stringify({ date: '2026-12-23', stage: '架构', gate: 'G2', outcome: '通过', missing: '', disposition: '主控拍板' }),
      JSON.stringify({ date: '2026-12-23', stage: '研发', gate: 'G3', outcome: '通过', missing: '', disposition: '验证通过' }),
    ].join('\n') + '\n', 'utf8')
    await byName.ec_stage.execute({ mode: 'memory-updated', projectRoot: root })
    const r = await byName.ec_stage.execute({ mode: 'compliance', projectRoot: root })
    assert.equal(r.passed, true, JSON.stringify(r.missing))
    assert.equal((await ecGate.read(root)).gateCompliance, null, 'compliance 为纯计算，不写 state.gateCompliance')
    const viaMetrics = await byName.ec_gate_metrics.execute({ action: 'compliance', projectRoot: root })
    assert.equal(viaMetrics.passed, true)
    const viaCommand = await runEcCommand('compliance', root)
    assert.equal(viaCommand.passed, true)
    assert.equal(existsSync(statePathOf(root) + '.tmp'), false)
    assert.equal(existsSync(join(root, STATE_DIR_NAME, 'state.json')), true)
  })

  test('PLAN.md 已登记但 state.plan 为空 → compliance 不通过（须 ec_stage mode=plan 同步）', async () => {
    const root = freshRoot()
    await buildCompleteProject(root)
    await ecGate.setPlan(root, [])
    const r = await byName.ec_stage.execute({ mode: 'compliance', projectRoot: root })
    assert.equal(r.passed, false)
    assert.ok(r.missing.some((m) => m.includes('state.plan 为空')))
  })

  test('存在「拦住」未闭合行 → compliance 不通过', async () => {
    const root = freshRoot()
    await buildCompleteProject(root)
    mkdirSync(join(root, ARTIFACTS_DIR), { recursive: true })
    writeFileSync(join(root, ARTIFACTS_DIR, 'GATE-LOG.md'), [
      JSON.stringify({ gate: 'G1', outcome: '通过' }),
      JSON.stringify({ gate: 'G2', outcome: '通过' }),
      JSON.stringify({ gate: 'G3', outcome: '通过' }),
      JSON.stringify({ gate: 'G3', outcome: '拦住' }),
    ].join('\n') + '\n', 'utf8')
    await byName.ec_stage.execute({ mode: 'memory-updated', projectRoot: root })
    const r = await byName.ec_stage.execute({ mode: 'compliance', projectRoot: root })
    assert.equal(r.passed, false)
    assert.ok(r.missing.some((m) => m.includes('未闭合')))
  })
})
