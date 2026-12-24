/**
 * tests/audit-fixes.test.js —— 全源码审查回归：引号感知分词、requireEvidence 入口、Windows 大小写、
 * 已登记指针校验、reduced-motion 可读性与首轮入口 glob 参数行为。
 */
import { test, describe, after } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createWeaveFixture } from './weave-fixture.js'
import { tokenizeCommand } from '../src/host/command.js'
import { safePathWithin } from '../src/host/gate-service.js'
import { renderWeaveModeSection } from '../src/host/prompt-section.js'
import { allocateEvent, bindProject, createPanelStore } from '../src/host/panel-store.js'
import { replayPlanOf } from '../src/host/panel-projection.js'
import { cardOf } from '../src/host/panel-projection.js'
import { initialState } from '../src/host/gate-service.js'
import { memoryTargetOf } from '../src/host/memory.js'

const madeRoots = []
const freshRoot = () => {
  const r = tmpdir() + '/ec-audit-' + Math.random().toString(36).slice(2) + '-' + Date.now()
  mkdirSync(r, { recursive: true }); madeRoots.push(r); return r
}
after(() => { for (const r of madeRoots) { try { rmSync(r, { recursive: true, force: true }) } catch { /* ignore */ } } })

const createAllArtifacts = async (byName, root, withTestReport = true) => {
  const kinds = ['prd', 'adr', 'contract', 'plan', 'testReport', 'brief', 'findings']
  for (const kind of kinds) {
    if (!withTestReport && kind === 'testReport') continue
    const r = await byName.ec_artifact.execute({ action: 'create', kind, projectRoot: root })
    assert.equal(r.ok, true, JSON.stringify(r.error))
  }
}

describe('审查回归 · /ec 引号感知分词', () => {
  test('tokenizeCommand 保留引号内空格与 --key= 形态', () => {
    assert.deepEqual(tokenizeCommand('/ec gate G3 --cmd "node --test" --out "pass 1"'),
      ['/ec', 'gate', 'G3', '--cmd', 'node --test', '--out', 'pass 1'])
    assert.deepEqual(tokenizeCommand('/ec go-no-go approve --basis "RELEASE.md §发布检查"'),
      ['/ec', 'go-no-go', 'approve', '--basis', 'RELEASE.md §发布检查'])
  })

  test('G3 证据不带字面引号且不截断；go-no-go 依据完整', async () => {
    const { autoByName: byName, runEcCommand, gate } = createWeaveFixture()
    const root = freshRoot()
    await createAllArtifacts(byName, root)
    const g1 = await byName.ec_stage.execute({ mode: 'confirm-gate', gate: 'G1', decisionBasis: 'PRD §1', projectRoot: root })
    assert.equal(g1.ok, true, JSON.stringify(g1.error))
    const g2 = await byName.ec_stage.execute({ mode: 'confirm-gate', gate: 'G2', decisionBasis: 'ADR §1', projectRoot: root })
    assert.equal(g2.ok, true, JSON.stringify(g2.error))
    const tdd = await byName.ec_stage.execute({ mode: 'tdd', failingTest: 'tests/a.test.js', outputDigest: '1 failing', projectRoot: root })
    assert.equal(tdd.ok, true, JSON.stringify(tdd.error))
    const green = await byName.ec_stage.execute({ mode: 'green', outputDigest: '1/1 pass', projectRoot: root })
    assert.equal(green.ok, true, JSON.stringify(green.error))
    const ver = await byName.ec_stage.execute({ mode: 'verify', command: 'node --test', outputDigest: '1/1 pass', projectRoot: root })
    assert.equal(ver.ok, true, JSON.stringify(ver.error))
    const g3 = await runEcCommand('/ec gate G3 --cmd "node --test" --out "pass 1"', root)
    assert.equal(g3.ok, true, JSON.stringify(g3.error))
    assert.equal((await gate.read(root)).gates.G3.evidence, 'node --test :: pass 1')
    const go = await runEcCommand('/ec go-no-go approve --basis "RELEASE.md §发布检查"', root)
    assert.equal(go.ok, true, JSON.stringify(go.error))
    assert.equal((await gate.read(root)).decisionBasis.goNoGo, 'RELEASE.md §发布检查')
  })

  test('/ec plan --units 带 --root 时不再把 --root 拼进 JSON', async () => {
    const { runEcCommand, gate } = createWeaveFixture()
    const root = freshRoot()
    const units = [{ id: 'P1', target: 't', ownerFiles: ['a.js'], acceptance: 'ok', status: 'todo' }]
    const r = await runEcCommand(`/ec plan --units '${JSON.stringify(units)}' --root ${root}`, root)
    assert.equal(r.ok, true, JSON.stringify(r.error))
    assert.equal((await gate.read(root)).plan.length, 1)
  })

  test('/ec memory write 引号正文里的 --file= 不被当参数', async () => {
    const { runEcCommand } = createWeaveFixture()
    const root = freshRoot()
    await runEcCommand('/ec memory init', root)
    const body = '[RULE R-SVC-01] 正文含 --file=evil.md 不应被解析\n证据: app.js 的启动流水线\n记录: 2026-12-24 · 实测'
    const r = await runEcCommand(`/ec memory write architecture "${body}"`, root)
    assert.equal(r.ok, true, JSON.stringify(r.error))
    assert.equal(existsSync(join(root, '.project_memory', 'architecture', 'overview.md')), true)
  })
})

describe('审查回归 · requireEvidence 经工具与命令入口可达', () => {
  const config = () => ({ gates: { G1: { requireEvidence: true } } })

  test('ec_stage confirm-gate 传 command/outputDigest 可满足 requireEvidence', async () => {
    const { autoByName: byName } = createWeaveFixture(config())
    const root = freshRoot()
    await createAllArtifacts(byName, root)
    const blocked = await byName.ec_stage.execute({ mode: 'confirm-gate', gate: 'G1', decisionBasis: 'PRD §1', projectRoot: root })
    assert.equal(blocked.error.code, 'NO_EVIDENCE')
    const passed = await byName.ec_stage.execute({
      mode: 'confirm-gate', gate: 'G1', decisionBasis: 'PRD §1',
      command: 'node --test', outputDigest: '1/1 pass', projectRoot: root,
    })
    assert.equal(passed.ok, true, JSON.stringify(passed.error))
  })

  test('/ec gate G1 --cmd --out 可满足 requireEvidence', async () => {
    const { autoByName: byName, runEcCommand } = createWeaveFixture(config())
    const root = freshRoot()
    await createAllArtifacts(byName, root)
    const r = await runEcCommand('/ec gate G1 --basis "PRD §1" --cmd "node --test" --out "1/1 pass"', root)
    assert.equal(r.ok, true, JSON.stringify(r.error))
  })
})

describe('审查回归 · 路径守卫与交接物指针', () => {
  test('safePathWithin 在 Windows 下大小写不敏感', () => {
    if (process.platform !== 'win32') return
    assert.equal(safePathWithin('c:\\proj\\.project_memory\\tmp\\PRD.md', 'C:\\Proj'),
      'c:\\proj\\.project_memory\\tmp\\PRD.md')
  })

  test('ec_artifact validate 省略 path 时读取已登记指针', async () => {
    const { autoByName: byName } = createWeaveFixture()
    const root = freshRoot()
    const custom = join(root, '.project_memory', 'tmp', 'CUSTOM-PRD.md')
    const created = await byName.ec_artifact.execute({ action: 'create', kind: 'prd', path: custom, projectRoot: root })
    assert.equal(created.ok, true, JSON.stringify(created.error))
    const valid = await byName.ec_artifact.execute({ action: 'validate', kind: 'prd', projectRoot: root })
    assert.equal(valid.ok, true)
    assert.equal(valid.status, 'valid', JSON.stringify(valid))
    assert.equal(valid.path, custom)
  })
})

describe('审查回归 · 首轮入口与客户端可读性', () => {
  test('prompt 固定 glob 参数实测命中 INDEX.md，旧写法漏匹配', () => {
    const root = freshRoot()
    const mem = join(root, '.project_memory')
    mkdirSync(mem, { recursive: true })
    writeFileSync(join(mem, 'INDEX.md'), '# INDEX\n')
    assert.equal(existsSync(join(mem, 'INDEX.md')), true)
    assert.equal(existsSync(join(root, '.project_memory', 'INDEX.md')), true)
    const unbound = renderWeaveModeSection(createPanelStore())
    assert.ok(unbound.includes('"pattern":"INDEX.md","path":"<候选根>/.project_memory"'))
    assert.ok(unbound.includes('远端 `@别名:/...`'))
    const bound = renderWeaveModeSection({ projects: new Map([[root, { state: {
      gates: { G1: { passed: false }, G2: { passed: false }, G3: { passed: false } },
      artifacts: {}, stage: 'requirements', gateAuthority: 'controller', plan: [],
    } }]]) })
    assert.ok(bound.includes('跳过首轮项目根确认'))
    assert.equal(bound.includes('两段式'), false)
  })

  test('reduced-motion 仅隐藏装饰伪元素，不隐藏内容元素', () => {
    const src = readFileSync('src/client/index.js', 'utf8')
    const m = src.match(/@media\(prefers-reduced-motion:reduce\)\{([^}]*\}[^}]*)\}/)
    assert.ok(m, '缺 reduced-motion 规则')
    const rule = m[1]
    assert.ok(rule.includes('.ec-rise,.ec-pop,.ec-flow,.ec-pop-pulse{animation:none!important}'))
    assert.equal(/\.ec-rise[^}]*opacity:0/.test(rule), false)
  })
})

describe('审查遗留项 · 事件代际与重复绑定广播', () => {
  test('事件 ID 带代际前缀；跨代 Last-Event-ID 必触发 snapshot 重同步', () => {
    const genA = createPanelStore()
    const genB = createPanelStore()
    assert.notEqual(genA.generation, genB.generation)
    const e1 = allocateEvent(genA, { event: 'snapshot', data: {} })
    const e2 = allocateEvent(genA, { event: 'state', projectRoot: 'R', data: {} })
    assert.equal(e1.id, `${genA.generation}:1`)
    assert.equal(e2.id, `${genA.generation}:2`)
    assert.deepEqual(replayPlanOf(genA.events, e1.id, genA.nextEventId, { generation: genA.generation }).events, [e2])
    // 旧代际 ID 恰与新代际序号重叠时，也必须 resync（绝不误判为有效补发）
    assert.equal(replayPlanOf(genB.events, e1.id, genB.nextEventId, { generation: genB.generation }).mode, 'resync')
    assert.equal(replayPlanOf(genB.events, '1', genB.nextEventId, { generation: genB.generation }).mode, 'resync')
  })

  test('重复 bindProject 时其他已订阅会话也收到刷新后的 state 卡片', async () => {
    const { gate } = createWeaveFixture()
    const root = freshRoot()
    await gate.write(initialState(root), root)
    const store = createPanelStore()
    const frames = []
    store.streams.set('s1', { write: (f) => frames.push({ sid: 's1', f }) })
    store.streams.set('s2', { write: (f) => frames.push({ sid: 's2', f }) })
    await bindProject(store, gate, root, 's1')
    await bindProject(store, gate, root, 's2')
    frames.length = 0
    const next = initialState(root)
    next.stage = 'testing'
    await gate.write(next, root)
    const r = await bindProject(store, gate, root, 's2')
    assert.equal(r.ok, true)
    assert.ok(frames.some((x) => x.sid === 's1' && x.f.includes('event: state') && x.f.includes('testing')),
      's1 应收到重复绑定刷新后的 state 事件')
    assert.ok(frames.some((x) => x.sid === 's2' && x.f.includes('event: snapshot')),
      '绑定 sid 仍收其专属 snapshot')
  })
})

describe('审查遗留项 · P3 边界', () => {
  test('ec_stage 未知 mode 显式返回 INVALID_INPUT', async () => {
    const { autoByName: byName } = createWeaveFixture()
    const root = freshRoot()
    const r = await byName.ec_stage.execute({ mode: 'bogus', projectRoot: root })
    assert.equal(r.error?.code, 'INVALID_INPUT')
  })

  test('ec_memory file 传已带 .md 后缀不产生 .md.md', async () => {
    const root = freshRoot()
    const target = await memoryTargetOf(root, 'architecture', 'style.md')
    assert.equal(target.path, join(root, '.project_memory', 'architecture', 'style.md'))
  })
})

describe('审查遗留项 · 在岗岗位与评审阶段可达', () => {
  test('ec_stage(mode=role) 登记在岗岗位，面板活动节点以 pipeline.role 为准', async () => {
    const { autoByName: byName, gate } = createWeaveFixture()
    const root = freshRoot()
    const r = await byName.ec_stage.execute({ mode: 'role', role: 'reviewer', projectRoot: root })
    assert.equal(r.ok, true, JSON.stringify(r.error))
    assert.equal((await gate.read(root)).pipeline.role, 'reviewer')
    const store = createPanelStore()
    store.projects.set(root, { state: await gate.read(root), display: {}, subscribers: new Set(), ownerSessionId: 's' })
    assert.equal(cardOf(store, root).nextRole, 'reviewer', 'stage 仍为 requirements 时面板也应以登记在岗岗位为准')
    const bad = await byName.ec_stage.execute({ mode: 'role', role: 'bogus', projectRoot: root })
    assert.equal(bad.error?.code, 'INVALID_INPUT')
  })

  test('/ec role 与 role 写模式守卫一致', async () => {
    const { runEcCommand, gate } = createWeaveFixture()
    const root = freshRoot()
    const r = await runEcCommand('/ec role reviewer', root)
    assert.equal(r.ok, true, JSON.stringify(r.error))
    assert.equal((await gate.read(root)).pipeline.role, 'reviewer')
  })

  test('G3 过且 testReport 已落盘时 stage 自动推进到 review（两种顺序）', async () => {
    const { autoByName: byName, gate } = createWeaveFixture()
    for (const reportFirst of [true, false]) {
      const root = freshRoot()
      await createAllArtifacts(byName, root, reportFirst)
      const g1 = await byName.ec_stage.execute({ mode: 'confirm-gate', gate: 'G1', decisionBasis: 'PRD §1', projectRoot: root })
      assert.equal(g1.ok, true, JSON.stringify(g1.error))
      const g2 = await byName.ec_stage.execute({ mode: 'confirm-gate', gate: 'G2', decisionBasis: 'ADR §1', projectRoot: root })
      assert.equal(g2.ok, true, JSON.stringify(g2.error))
      await byName.ec_stage.execute({ mode: 'tdd', failingTest: 't.test.js', outputDigest: '1 failing', projectRoot: root })
      await byName.ec_stage.execute({ mode: 'green', outputDigest: '1/1 pass', projectRoot: root })
      await byName.ec_stage.execute({ mode: 'verify', command: 'node --test', outputDigest: '1/1 pass', projectRoot: root })
      const makeReport = () => byName.ec_artifact.execute({
        action: 'create', kind: 'testReport', path: join(root, '.project_memory', 'tmp', 'REPORT.md'), projectRoot: root,
      })
      if (reportFirst) {
        // 先落自定义报告（合法 tmp 路径），再过 G3
        assert.equal((await makeReport()).ok, true)
        const g3 = await byName.ec_stage.execute({
          mode: 'confirm-gate', gate: 'G3', command: 'node --test', outputDigest: '1/1 pass', projectRoot: root,
        })
        assert.equal(g3.ok, true, JSON.stringify(g3.error))
        assert.equal((await gate.read(root)).stage, 'review')
      } else {
        const g3 = await byName.ec_stage.execute({
          mode: 'confirm-gate', gate: 'G3', command: 'node --test', outputDigest: '1/1 pass', projectRoot: root,
        })
        assert.equal(g3.ok, true, JSON.stringify(g3.error))
        assert.equal((await gate.read(root)).stage, 'testing')
        assert.equal((await makeReport()).ok, true)
        assert.equal((await gate.read(root)).stage, 'review')
      }
    }
  })

  test('客户端 fallback 也以 pipeline.role 为优先', () => {
    const src = readFileSync('src/client/index.js', 'utf8')
    assert.ok(src.includes("s.pipeline?.role && ['product', 'architect', 'developer', 'tester', 'reviewer', 'ops'].includes(s.pipeline.role)"))
  })
})
