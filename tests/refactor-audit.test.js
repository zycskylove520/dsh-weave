/**
 * refactor-audit.test.js —— 零兼容重构（A1–A7）边界回归（TDD 红灯先行）。
 */
import { test, describe } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, existsSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const freshRoot = (tag) => mkdtempSync(join(tmpdir(), `weave-refactor-${tag}-`))
const cleanRoot = (root) => rmSync(root, { recursive: true, force: true })

describe('A4 · ec_stage go-no-go', () => {
  test('ec_stage(mode="go-no-go") 可拍板并落盘 releaseDecision/decisionBasis.goNoGo', async () => {
    const { createEcTools } = await import('../src/host/tools.js')
    const { createPanelStore, bindProject } = await import('../src/host/panel-store.js')
    const { default: EcGate } = await import('../src/host/gate-service.js')
    const { backendWriteFile, backendExists } = await import('../src/host/fs-backend.js')
    const root = freshRoot('gonogo')
    const store = createPanelStore()
    const gate = new EcGate()
    const stage = createEcTools({ store, gate }).find((t) => t.name === 'ec_stage')
    assert.equal((await stage.execute({ mode: 'init-state', projectRoot: root })).ok, true)
    await bindProject(store, gate, root)
    const art = createEcTools({ store, gate }).find((t) => t.name === 'ec_artifact')
    for (const kind of ['prd', 'adr', 'contract', 'brief', 'findings']) {
      assert.equal((await art.execute({ action: 'create', kind, projectRoot: root })).ok, true)
    }
    const prd = await stage.execute({ mode: 'confirm-gate', gate: 'G1', decisionBasis: 'PRD §1', projectRoot: root })
    assert.equal(prd.ok, true)
    const adr = await stage.execute({ mode: 'confirm-gate', gate: 'G2', decisionBasis: 'ADR §1', projectRoot: root })
    assert.equal(adr.ok, true)
    const r = await stage.execute({ mode: 'go-no-go', decision: 'approve', decisionBasis: 'RELEASE.md §go', projectRoot: root })
    assert.equal(r.ok, true, JSON.stringify(r))
    const text = await import('../src/host/fs-backend.js').then((m) => m.backendReadFile(root, join(root, '.ec-state', 'state.json')))
    const state = JSON.parse(text)
    assert.equal(state.releaseDecision, 'go')
    assert.equal(state.decisionBasis.goNoGo, 'RELEASE.md §go')
    cleanRoot(root)
  })
})

describe('A3 · 零兼容记忆目录', () => {
  test('源码全仓零 .project_memory_engineer 字样，仅 .project_memory', async () => {
    const fs = await import('node:fs')
    const path = await import('node:path')
    const files = []
    const walk = (d) => {
      for (const e of fs.readdirSync(d, { withFileTypes: true })) {
        if (['.git', '.ec-state', '.project_memory', 'node_modules'].includes(e.name)) continue
        const p = path.join(d, e.name)
        if (e.isDirectory()) walk(p)
        else if (/\.(md|js|json|yml)$/.test(e.name)) files.push(p)
      }
    }
    walk(process.cwd())
    const bad = files.filter((p) => p !== fileURLToPath(import.meta.url) && readFileSync(p, 'utf8').includes('.project_memory_engineer'))
    assert.deepEqual(bad, [], `仍存在降级目录引用：${bad.join(', ')}`)
  })

  test('ec_artifact 创建 .project_memory/tmp 时自动打 .weave 标记，ec_memory init 不降级', async () => {
    const { createEcTools } = await import('../src/host/tools.js')
    const { createPanelStore, bindProject } = await import('../src/host/panel-store.js')
    const { default: EcGate } = await import('../src/host/gate-service.js')
    const { backendExists } = await import('../src/host/fs-backend.js')
    const root = freshRoot('marker')
    const store = createPanelStore()
    const gate = new EcGate()
    const stage = createEcTools({ store, gate }).find((t) => t.name === 'ec_stage')
    assert.equal((await stage.execute({ mode: 'init-state', projectRoot: root })).ok, true)
    await bindProject(store, gate, root)
    const art = createEcTools({ store, gate }).find((t) => t.name === 'ec_artifact')
    assert.equal((await art.execute({ action: 'create', kind: 'prd', projectRoot: root })).ok, true)
    assert.equal(await backendExists(root, join(root, '.project_memory', '.weave')), true, '交接物建目录时必须打所有权标记')
    const mem = createEcTools({ store, gate }).find((t) => t.name === 'ec_memory')
    const init = await mem.execute({ action: 'init', projectRoot: root })
    assert.equal(init.ok, true)
    assert.equal(init.fallback, undefined)
    assert.equal(init.dir, join(root, '.project_memory'))
    cleanRoot(root)
  })
})

describe('A7 · PLAN 单元状态机械硬门', () => {
  test('交接物齐但 state.plan 含 todo 单元时 compliance 不通过', async () => {
    const { gateComplianceOf } = await import('../src/host/rules.js')
    const { initialState } = await import('../src/host/gate-service.js')
    const state = initialState('D:\\A7')
    state.roleModel = 'two-tier'
    state.memoryUpdatedByController = true
    state.gates.G1.passed = true
    state.gates.G1.confirmedBy = 'controller'
    state.gates.G2.passed = true
    state.gates.G2.confirmedBy = 'controller'
    state.decisionBasis.G1 = 'PRD §1'
    state.decisionBasis.G2 = 'ADR §1'
    state.gates.G3.passed = true
    state.gates.G3.evidence = 'node --test :: pass'
    state.verification.checks = [{ command: 'node --test', outputDigest: 'pass' }]
    state.artifacts.plan = 'PLAN.md'
    state.plan = [{ id: 'P1', status: 'todo' }]
    const log = ['G1', 'G2', 'G3'].map((gate) => ({ gate, outcome: '通过' }))
    const r = gateComplianceOf(state, log)
    assert.equal(r.passed, false)
    assert.ok(r.missing.some((m) => m.includes('done')))
    state.plan[0].status = 'done'
    assert.equal(gateComplianceOf(state, log).passed, true)
  })
})

describe('唯一进度视图 · 不兼容外部任务树插件', () => {
  test('prompt 与文档零 Timeline 兼容条款，织造面板为唯一进度视图', () => {
    const files = ['src/host/prompt-section.js', 'skill/workflows/front-controller-mode.md', 'docs/PRD.md', 'docs/CONTRACT.md']
    for (const f of files) {
      const text = readFileSync(f, 'utf8')
      assert.equal(/timeline_tree|timeline_tasks|timeline_pull|Timeline 协同|Timeline: tree=/.test(text), false, `${f} 仍含 Timeline 兼容`)
    }
    const prompt = readFileSync('src/host/prompt-section.js', 'utf8')
    assert.ok(prompt.includes('织造面板维护（硬，主动写入，唯一进度视图）'))
    assert.ok(prompt.includes('织物模式不使用任何外部任务树插件'))
  })
})

describe('适用范围 · 非代码消息不触发工程入口', () => {
  test('prompt 明确问候/闲聊等非代码任务普通回复，且 existence check 指定单一工具', () => {
    const prompt = readFileSync('src/host/prompt-section.js', 'utf8')
    assert.ok(prompt.includes('【适用范围（硬）】'))
    assert.ok(prompt.includes('纯问候、闲聊、查资料、解释概念'))
    assert.ok(prompt.includes('不检查目录、不弹项目根确认框、不调用 ec_* 工具'))
    assert.ok(prompt.includes('`glob` 工具检查 `<候选根>/.project_memory/INDEX.md`'))
    assert.ok(prompt.includes('"pattern":"INDEX.md","path":"<候选根>/.project_memory"'), '存在性检查必须钉死可直接照抄的 glob 参数')
    assert.ok(prompt.includes('禁止**写成 `pattern:".project_memory/INDEX.md"`'), '必须显式禁用会漏匹配的 glob 写法')
    assert.ok(prompt.includes('本会话前序已明确确认过同一候选根'), '已确认过的同一根不得重复弹窗')
    assert.ok(prompt.includes('用户点选「取消」时直接结束本轮'))
  })
})

describe('SSE 断连 · 订阅与连接生命周期解耦', () => {
  test('SSE 关闭只清理活跃流，保留显式订阅；重连首帧快照仍能渲染该会话卡片', async () => {
    const { bindProject, createPanelStore, closeSessionStream } = await import('../src/host/panel-store.js')
    const { snapshotOf } = await import('../src/host/panel-projection.js')
    const { default: EcGate, initialState } = await import('../src/host/gate-service.js')
    const { backendWriteFile } = await import('../src/host/fs-backend.js')
    const root = freshRoot('stream-close')
    const gate = new EcGate()
    await backendWriteFile(root, `${root}\\.ec-state\\state.json`, JSON.stringify(initialState(root)))
    const store = createPanelStore()
    assert.equal((await bindProject(store, gate, root, 'owner-sid')).ok, true)
    store.streams.set('owner-sid', { write() {} })
    closeSessionStream(store, 'owner-sid')
    assert.equal(store.streams.has('owner-sid'), false, '活跃流应被清理')
    assert.ok(store.subscriptions.get('owner-sid')?.has(root), '显式订阅不得随 SSE 断连丢失')
    assert.equal(snapshotOf(store, 'owner-sid').cards.length, 1, '重连首帧快照应含该会话卡片')
    assert.equal(snapshotOf(store, 'other-sid').cards.length, 0, '其他会话依然隔离')
    cleanRoot(root)
  })
})

describe('面板订阅 · SSE 断连后自动恢复', () => {
  test('clearSession 断开 SSE 后，客户端 action:set 用内存订阅意图重建，且不牵连其他会话', async () => {
    const { bindProject, createPanelStore, clearSession, setSessionSubscriptions } = await import('../src/host/panel-store.js')
    const { default: EcGate, initialState } = await import('../src/host/gate-service.js')
    const { backendWriteFile } = await import('../src/host/fs-backend.js')
    const root = freshRoot('reconnect')
    const gate = new EcGate()
    await backendWriteFile(root, `${root}\\.ec-state\\state.json`, JSON.stringify(initialState(root)))
    const store = createPanelStore()
    assert.equal((await bindProject(store, gate, root)).ok, true)
    setSessionSubscriptions(store, 's1', [root])
    clearSession(store, 's1')
    assert.equal(store.subscriptions.has('s1'), false)
    setSessionSubscriptions(store, 's1', [root])
    assert.ok(store.subscriptions.get('s1').has(root))
    assert.equal(store.subscriptions.has('other-sid'), false, '其他会话依然隔离')
    cleanRoot(root)
  })
})

describe('面板并行判定 · 与权威三道门对齐', () => {
  test('全 done 或含空 ownerFiles 时不得显示研发并行分叉', async () => {
    const { cardOf } = await import('../src/host/panel-projection.js')
    const { createPanelStore } = await import('../src/host/panel-store.js')
    const store = createPanelStore()
    const state = {
      stage: 'coding', gates: { G1: { passed: true }, G2: { passed: true }, G3: { passed: false } },
      artifacts: { prd: 'PRD.md', adr: 'ADR.md', contract: 'CONTRACT.md' },
      plan: [
        { id: 'P1', status: 'done', ownerFiles: ['a.js'] },
        { id: 'P2', status: 'done', ownerFiles: ['b.js'] },
        { id: 'P3', status: 'done', ownerFiles: [] },
      ],
    }
    store.projects.set('D:\\X', { state, display: {}, subscribers: new Set() })
    const card = cardOf(store, 'D:\\X')
    assert.equal(card.mode, 'A', '全 done 不并行')
    assert.deepEqual(card.parallelRoles, [])
    state.plan[0].status = 'todo'
    state.plan[1].status = 'todo'
    assert.equal(cardOf(store, 'D:\\X').mode, 'B', '两个文件不重叠的 todo 单元应并行')
    assert.deepEqual(cardOf(store, 'D:\\X').parallelRoles, ['P1', 'P2'], '空 ownerFiles 的 P3 不得进入并行列表')
  })
})
