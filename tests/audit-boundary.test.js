/**
 * audit-boundary.test.js —— 全面源码审查发现的边界回归（TDD 红灯先行）。
 */
import { test, describe } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const freshRoot = (tag) => mkdtempSync(join(tmpdir(), `weave-audit-${tag}-`))
const cleanRoot = (root) => rmSync(root, { recursive: true, force: true })
const gate = await import('../src/host/gate-service.js')
const prompt = await import('../src/host/prompt-section.js')

describe('审查回归 · Config 默认合并', () => {
  test('setRoleDefaults({thresholds:{}}) 不得抹掉 minFilesForParallel 默认值', () => {
    const saved = gate.getRoleDefaults()
    try {
      gate.setRoleDefaults({ thresholds: {} })
      assert.equal(gate.getRoleDefaults().thresholds.minFilesForParallel, 2)
    } finally {
      gate.setRoleDefaults(saved)
    }
  })

  test('setRoleDefaults({gateAuthority:"bogus"}) 须规范化为 controller', () => {
    const saved = gate.getRoleDefaults()
    try {
      gate.setRoleDefaults({ gateAuthority: 'bogus' })
      assert.equal(gate.getRoleDefaults().gateAuthority, 'controller')
    } finally {
      gate.setRoleDefaults(saved)
    }
  })
})

describe('审查回归 · prompt 注入去重', () => {
  test('绑定项目根后 WEAVE_DISCIPLINE 只注入一次，不随绑定根数量倍增', () => {
    const state = {
      version: 1, stage: 'requirements',
      gates: { G1: { passed: false }, G2: { passed: false }, G3: { passed: false } },
      artifacts: { prd: null, adr: null, contract: null, plan: null, brief: null, release: null, testReport: null, findings: null, progress: null },
      plan: [], gateAuthority: 'controller',
    }
    const store = { projects: new Map([['D:\\A', { state }], ['D:\\B', { state }]]) }
    const text = prompt.renderWeaveModeSection(store)
    assert.equal(text.split('两层八角色（硬').length - 1, 1, '两层八角色纪律重复注入')
    assert.equal(text.split('后台边界（硬，禁止直接向用户提问）').length - 1, 1, '后台边界重复注入')
    assert.equal(text.split('一语织物：已绑定项目根=').length - 1, 2, '每个绑定根仍应有各自状态行')
  })
})

describe('审查回归 · 高危安全与死锁', () => {
  test('H1：远程标签 safePathWithin 拒绝越界路径、跨别名与跨本机根', () => {
    assert.equal(gate.safePathWithin('@T4:/etc/passwd', '@T4:/remote/proj'), null)
    assert.equal(gate.safePathWithin('@OTHER:/remote/proj/a.md', '@T4:/remote/proj'), null)
    assert.equal(gate.safePathWithin('@T4:/remote/proj/../../etc/passwd', '@T4:/remote/proj'), null)
    assert.equal(gate.safePathWithin('@T4:/etc/passwd', 'D:\\local\\proj'), null)
    assert.equal(gate.safePathWithin('@T4:/remote/proj/a.md', '@T4:/remote/proj'), '@T4:/remote/proj/a.md')
    assert.equal(gate.safePathWithin('tmp/PRD.md', '@T4:/remote/proj'), '@T4:/remote/proj/tmp/PRD.md')
    assert.equal(gate.safePathWithin('@adb:serial:/remote/proj/a.md', '@adb:serial:/remote/proj'), '@adb:serial:/remote/proj/a.md')
    assert.equal(gate.safePathWithin('@adb:other:/remote/proj/a.md', '@adb:serial:/remote/proj'), null)
  })

  test('H2：RemoteFs.exec 超时后终止进程并拒绝永久挂起', async () => {
    const { RemoteFs } = await import('../src/host/remote-fs.js')
    let terminated = false
    const rf = new RemoteFs({ driver: 'ssh', target: 'T4', remotePath: '/p' }, {
      timeoutMs: 30,
      subprocess: {
        resolveExecutable: async () => 'ssh',
        spawn: () => ({ done: new Promise(() => {}), terminate: () => { terminated = true } }),
      },
    })
    await assert.rejects(() => rf.exec('true'), /超时/)
    assert.equal(terminated, true)
  })
})

describe('审查回归 · 中危一致性与并发', () => {
  test('M1：远程标签 resolveFor 规范化 // 与 /./，消除同根分裂', async () => {
    const { resolveFor } = await import('../src/host/ec-path.js')
    assert.equal(resolveFor('@T4:/remote/proj/'), '@T4:/remote/proj')
    assert.equal(resolveFor('@T4:/remote//proj/./sub'), '@T4:/remote/proj/sub')
    assert.equal(resolveFor('@adb:serial:/remote/proj/'), '@adb:serial:/remote/proj')
  })

  test('M3：Config requireEvidence/requireUserConfirm 在 confirmGate 与 checkGate 一致', async () => {
    const { default: EcGate } = await import('../src/host/gate-service.js')
    const { checkGate } = await import('../src/host/rules.js')
    const root = freshRoot('m3')
    const g = new EcGate({ gates: { G1: { requireEvidence: true, requireUserConfirm: true } } })
    g.gates.G1.requiredArtifacts = []
    const r = await g.confirmGate(root, 'G1', { decisionBasis: 'PRD §1' })
    assert.equal(r.ok, false)
    assert.equal(r.error.code, 'NO_EVIDENCE')
    const r2 = await g.confirmGate(root, 'G1', { decisionBasis: 'PRD §1', evidence: 'cmd: ok' })
    assert.equal(r2.ok, false)
    assert.equal(r2.error.code, 'NOT_USER_CONFIRMED')
    const r3 = await g.confirmGate(root, 'G1', { userConfirmed: true, evidence: 'cmd: ok' })
    assert.equal(r3.ok, true)
    assert.equal(checkGate('G1', r3.value, g.gates.G1).ok, true)
    cleanRoot(root)
  })

  test('M4：/ec --root 不解析引号内正文中的 --root', async () => {
    const { parseRootFlag } = await import('../src/host/command.js')
    const p = parseRootFlag('memory write architecture "正文 --root D:\\B" --root D:\\A')
    assert.equal(p.root, 'D:\\A')
    assert.ok(p.line.includes('正文 --root D:\\B'), '正文须原样保留')
    const q = parseRootFlag('status --root "D:\\path with space"')
    assert.equal(q.root, 'D:\\path with space')
  })

  test('M6：同根并发 bindProject 不丢失先绑定会话的 subscribers', async () => {
    const { bindProject, createPanelStore } = await import('../src/host/panel-store.js')
    const { default: EcGate, initialState } = await import('../src/host/gate-service.js')
    const { backendWriteFile } = await import('../src/host/fs-backend.js')
    const root = freshRoot('bind')
    const gate = new EcGate()
    await backendWriteFile(root, `${root}\\.ec-state\\state.json`, JSON.stringify(initialState(root)))
    const store = createPanelStore()
    const results = await Promise.all([
      bindProject(store, gate, root, 's1'),
      bindProject(store, gate, root, 's2'),
    ])
    assert.equal(results[0].ok, true)
    assert.equal(results[1].ok, true)
    assert.ok(store.projects.get(root).subscribers.has('s1'))
    assert.ok(store.projects.get(root).subscribers.has('s2'))
    cleanRoot(root)
  })

  test('M5：远端 backendAppendFile 走原子 >>，无读-改-写竞态', async () => {
    const { configureBackend, backendAppendFile } = await import('../src/host/fs-backend.js')
    const cmds = []
    configureBackend({ subprocess: {
      resolveExecutable: async () => 'ssh',
      spawn: ({ argv }) => {
        cmds.push(argv[2])
        return { done: Promise.resolve({ exitCode: 0 }), collected: { stdout: { readFrom: () => '' }, stderr: { readFrom: () => '' } } }
      },
    } })
    await backendAppendFile('@T4:/remote/proj', '.project_memory/tmp/GATE-LOG.md', 'line\n')
    assert.equal(cmds.length, 1)
    assert.match(cmds[0], /base64 -d >>/)
    assert.doesNotMatch(cmds[0], /cat .* > /)
    configureBackend({ subprocess: null })
  })

  test('M2：并发 init-state 严格一成功一 STATE_EXISTS，不覆盖已写状态', async () => {
    const { createEcTools } = await import('../src/host/tools.js')
    const { createPanelStore } = await import('../src/host/panel-store.js')
    const { default: EcGate } = await import('../src/host/gate-service.js')
    const root = freshRoot('init')
    const tools = createEcTools({ store: createPanelStore(), gate: new EcGate() })
    const stage = tools.find((t) => t.name === 'ec_stage')
    const results = await Promise.all([
      stage.execute({ mode: 'init-state', projectRoot: root }),
      stage.execute({ mode: 'init-state', projectRoot: root }),
    ])
    assert.equal(results.filter((r) => r.ok).length, 1)
    assert.equal(results.filter((r) => !r.ok && r.error.code === 'STATE_EXISTS').length, 1)
    cleanRoot(root)
  })

  test('面板订阅隔离：ec_panel_bind 从 exec.agent.session.id 精准订阅，其他会话不会被自动订阅', async () => {
    const { bindProject, createPanelStore, unsubscribeRoot } = await import('../src/host/panel-store.js')
    const { createPanelTools } = await import('../src/host/panel-tools.js')
    const { default: EcGate, initialState } = await import('../src/host/gate-service.js')
    const { backendWriteFile } = await import('../src/host/fs-backend.js')
    const root = freshRoot('autosub')
    const gate = new EcGate()
    await backendWriteFile(root, `${root}\\.ec-state\\state.json`, JSON.stringify(initialState(root)))
    const store = createPanelStore()
    const bindTool = createPanelTools({ store, gate }).find((t) => t.name === 'ec_panel_bind')
    const bound = await bindTool.execute({ projectRoot: root }, { agent: { session: { id: 'owner-sid' } } })
    assert.equal(bound.ok, true)
    assert.ok(bound.subscribers.includes('owner-sid'), '应自动从 exec.agent.session.id 取会话 id 并订阅')
    assert.ok(store.subscriptions.get('owner-sid')?.has(root), '发起绑定的会话精准订阅')
    assert.equal(store.subscriptions.has('other-sid'), false, '其他会话不得串台看到该根')
    unsubscribeRoot(store, 'owner-sid', root)
    assert.equal(store.subscriptions.has('owner-sid'), false)
    cleanRoot(root)
  })
})

describe('审查回归 · 文本规则自洽', () => {
  test('收尾顺序、初始化顺序、TDD 无例外、弹窗权限全仓一致', async () => {
    const fs = await import('node:fs')
    const path = await import('node:path')
    const files = []
    const walk = (d) => {
      for (const e of fs.readdirSync(d, { withFileTypes: true })) {
        if (['.git', '.ec-state', '.project_memory', 'node_modules'].includes(e.name)) continue
        const p = path.join(d, e.name)
        if (e.isDirectory()) walk(p)
        else if (/\.(md|js|json|yml)$/.test(e.name) && e.name !== 'preset-mode.test.js' && e.name !== 'audit-boundary.test.js') files.push(p)
      }
    }
    walk(process.cwd())
    const all = files.map((p) => fs.readFileSync(p, 'utf8')).join('\n')
    assert.equal(all.includes('不弹阻塞提问卡片'), false)
    assert.equal(all.includes('弹阻塞式提问卡片；'), false)
    assert.equal(all.includes('重绑定红线'), false)
    assert.equal(all.includes('待真机观测'), false)
    assert.equal(all.includes('`ec_panel_bind` → `STATE_MISSING`'), false)
    assert.equal(all.includes('单一真相源为 `.project_memory/tmp/CONTRACT.md`'), false)
    const prompt = fs.readFileSync('src/host/prompt-section.js', 'utf8')
    assert.ok(prompt.indexOf('memory-updated') < prompt.indexOf('最后调 ec_stage(mode="compliance")'))
    assert.ok(prompt.includes('需求澄清闭环（硬，产品岗主导、可多轮）'))
    assert.ok(prompt.includes('问题数量、内容、措辞与轮次均由产品岗决定'))
    assert.ok(prompt.includes('不得预先写死功能范围、交互细节或替产品岗定义需求'))
    assert.ok(prompt.includes('若已有 `.project_memory/INDEX.md`'))
    assert.ok(prompt.includes('不再弹项目根确认框'))
    assert.ok(prompt.includes('不保留单线程回退'))
    assert.ok(prompt.includes('ec_stage(mode="go-no-go"'))
    assert.ok(prompt.includes('status=done'))
  })
})
