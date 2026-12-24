/**
 * tests/fix-host-core.test.js —— 独立审查 must 项（D-DLK / M1~M7）与 host should 项回归。
 * TDD 红灯先行：先写失败测试看到红灯，再实现转绿。
 */
import { test, describe, after } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir, homedir } from 'node:os'
import { join } from 'node:path'
import { createWeaveFixture } from './weave-fixture.js'
import EcGate, {
  DOMAIN_CODES, initialState, statePathOf, parseStateText,
} from '../src/host/gate-service.js'
import {
  allocateEvent, bindProject, guardWrite, hostCwdGuard, isHostCwdRoot,
} from '../src/host/panel-store.js'
import { parseRemoteRoot, RemoteFs } from '../src/host/remote-fs.js'
import { configureBackend } from '../src/host/fs-backend.js'
import { metricsAction, gateLogPathOf } from '../src/host/metrics.js'
import { createEcCommand } from '../src/host/command.js'
import { renderWeaveModeSection } from '../src/host/prompt-section.js'
import { readFileSync as readSrc } from 'node:fs'

const roots = []
const freshRoot = () => {
  const r = mkdtempSync(join(tmpdir(), 'ec-fix-host-'))
  roots.push(r)
  return r
}
after(() => {
  configureBackend({ subprocess: null })
  for (const r of roots) { try { rmSync(r, { recursive: true, force: true }) } catch { /* ignore */ } }
})

const sha = (p) => existsSync(p) ? readFileSync(p, 'utf8') : null

/**
 * 构造 DSH ctx.subprocess mock（隔离外部 ssh/adb 进程，不 mock 被测模块）。
 * @param {(cmd:string) => {code:number, stdout?:string, stderr?:string}} respond 命令响应器
 * @returns {{subprocess:object, commands:string[]}} mock 服务与调用记录
 */
function mockSubprocess(respond) {
  const commands = []
  const subprocess = {
    async resolveExecutable(tool) { return tool },
    spawn({ argv }) {
      const remoteCommand = String(argv[argv.length - 1] ?? '')
      commands.push(remoteCommand)
      const r = respond(remoteCommand) || { code: 0 }
      return {
        done: Promise.resolve({ exitCode: Number(r.code) || 0 }),
        collected: {
          stdout: { readFrom: () => ({ text: String(r.stdout ?? '') }) },
          stderr: { readFrom: () => ({ text: String(r.stderr ?? '') }) },
        },
      }
    },
  }
  return { subprocess, commands }
}

describe('D-DLK · init-state 写口解除死锁', () => {
  test('空工程根：先 bind 报 STATE_MISSING → init-state 原子写 → bind 成功 → 再 init 报 STATE_EXISTS 不覆盖', async () => {
    const { tools, byName, store } = createWeaveFixture()
    const root = freshRoot()
    const file = statePathOf(root)
    const q = await byName.ec_stage.execute({ mode: 'query', projectRoot: root })
    assert.equal(q.ok, true)
    assert.equal(q.stateFileExists, false)
    const deadlock = await byName.ec_panel_bind.execute({ projectRoot: root, sessionId: 's1' })
    assert.equal(deadlock.error.code, 'STATE_MISSING')
    assert.equal(existsSync(file), false)
    assert.equal((await byName.ec_stage.execute({ mode: 'verify', command: 'x', outputDigest: 'y', projectRoot: root })).error.code, 'PANEL_NOT_BOUND')

    const init = await byName.ec_stage.execute({ mode: 'init-state', projectRoot: root })
    assert.equal(init.ok, true, JSON.stringify(init.error))
    assert.equal(init.statePath, file)
    assert.equal(init.state.version, 1)
    assert.equal(init.state.stage, 'requirements')
    assert.equal(sha(file), JSON.stringify(init.state, null, 2) + '\n')

    const bound = await byName.ec_panel_bind.execute({ projectRoot: root, sessionId: 's1' })
    assert.equal(bound.ok, true)
    assert.equal(bound.stateFileExists, true)
    assert.equal(store.projects.has(root), true)

    const second = await byName.ec_stage.execute({ mode: 'init-state', projectRoot: root })
    assert.equal(second.ok, false)
    assert.equal(second.error.code, 'STATE_EXISTS')
    assert.equal(sha(file), JSON.stringify(init.state, null, 2) + '\n', '已存在不得覆盖')
  })

  test('init-state 先过 HOST_CWD_WRITE_BLOCKED，宿主 cwd 的 .ec-state 不生成 state.json', async () => {
    const { byName } = createWeaveFixture()
    const cwdState = join(process.cwd(), '.ec-state')
    const before = existsSync(cwdState) ? readdirSync(cwdState) : []
    const beforeState = sha(join(cwdState, 'state.json'))
    const r = await byName.ec_stage.execute({ mode: 'init-state', projectRoot: process.cwd() })
    assert.equal(r.ok, false)
    assert.equal(r.error.code, 'HOST_CWD_WRITE_BLOCKED')
    const after = existsSync(cwdState) ? readdirSync(cwdState) : []
    assert.deepEqual(after, before)
    assert.equal(sha(join(cwdState, 'state.json')), beforeState, '宿主 cwd state.json 内容不得变化')
    const profile = join(process.env.DSH_HOME || join(homedir(), '.dsh'), 'profiles', 'desktop')
    assert.equal((await byName.ec_stage.execute({ mode: 'init-state', projectRoot: profile })).error.code, 'HOST_CWD_WRITE_BLOCKED')
  })

  test('远端路径 init-state 走 SSH tmp+rename（mock subprocess）', async () => {
    const remote = '@T4服务器:/yitu/zyc/fixture-init-state'
    const { subprocess, commands } = mockSubprocess((cmd) => {
      if (cmd.includes('test -e')) return { code: 0, stdout: 'no\n' }
      return { code: 0 }
    })
    const { byName } = createWeaveFixture()
    configureBackend({ subprocess })
    try {
      const r = await byName.ec_stage.execute({ mode: 'init-state', projectRoot: remote })
      assert.equal(r.ok, true, JSON.stringify(r.error))
      assert.equal(r.statePath, `${remote}/.ec-state/state.json`)
      assert.ok(commands.some((c) => c.startsWith('mkdir -p -- ')))
      assert.ok(commands.some((c) => c.includes('base64 -d > ')))
      assert.ok(commands.some((c) => c.startsWith('mv -- ')))
    } finally { configureBackend({ subprocess: null }) }
  })

  test('prompt-section 织物模式首轮入口含 init-state → bind 引导，写模式集合单一来源', async () => {
    const { STAGE_WRITE_MODES, MEMORY_WRITE_ACTIONS } = await import('../src/host/write-modes.js')
    assert.equal(STAGE_WRITE_MODES.has('init-state'), true)
    assert.equal(MEMORY_WRITE_ACTIONS.has('write'), true)
    assert.match(renderWeaveModeSection({ projects: new Map() }), /ec_stage\(mode="init-state"[\s\S]*ec_panel_bind/)
  })
})

describe('M1 · hostCwdGuard 大小写与 Win32 设备前缀绕过', () => {
  test('大小写变体、\\\\?\\ / \\\\.\\ 设备前缀与 DSH_HOME/profiles/* 一律 HOST_CWD_WRITE_BLOCKED', async () => {
    const { tools, byName } = createWeaveFixture()
    const cwd = process.cwd()
    const dshHome = nativeHome()
    const profile = join(dshHome, 'profiles', 'desktop')
    const cases = [
      cwd.toUpperCase(), cwd.toLowerCase(), join(cwd.toUpperCase(), 'sub', '..'),
      profile.toUpperCase(), join(dshHome.toUpperCase(), 'profiles', 'DESKTOP', 'nested'),
    ]
    if (process.platform === 'win32') {
      const upper = cwd.replace(/^[a-z]:/, (m) => m.toUpperCase())
      const lower = cwd.replace(/^[A-Z]:/, (m) => m.toLowerCase())
      const homeLower = dshHome.toLowerCase()
      const homeUpper = dshHome.toUpperCase()
      cases.push(`\\\\?\\${upper}`, `\\\\?\\${lower}`, `\\\\.\\${upper}`,
        homeLower, `${homeUpper}\\profiles\\desktop`)
    }
    for (const root of cases) {
      assert.equal(isHostCwdRoot(root), true, `isHostCwdRoot(${root})`)
      assert.equal(guardWrite({ projects: new Map() }, root)?.code, 'HOST_CWD_WRITE_BLOCKED', `guardWrite(${root})`)
      const r = await byName.ec_stage.execute({ mode: 'verify', command: 'x', outputDigest: 'y', projectRoot: root })
      assert.equal(r.error?.code, 'HOST_CWD_WRITE_BLOCKED', `ec_stage(${root}): ${JSON.stringify(r)}`)
    }
    assert.equal(tools.length, 6)
  })
})

function nativeHome() {
  return process.env.DSH_HOME || join(homedir(), '.dsh')
}

describe('M2/M3 · compliance 与 artifact validate 纯读不写盘', () => {
  test('M2 未绑定 compliance 后 state.json sha 不变；state.gateCompliance 不落盘', async () => {
    const { byName, gate } = createWeaveFixture()
    const root = freshRoot()
    await gate.write(initialState(root), root)
    const before = sha(statePathOf(root))
    const a = await byName.ec_stage.execute({ mode: 'compliance', projectRoot: root })
    const b = await byName.ec_gate_metrics.execute({ action: 'compliance', projectRoot: root })
    assert.equal(a.ok, true)
    assert.equal(b.ok, true)
    assert.equal(sha(statePathOf(root)), before, '未绑定 compliance 不得写 state.json')
    assert.equal((await gate.read(root)).gateCompliance, null)
    // 绑定后也不写盘
    const boundStore = createWeaveFixture()
    await bindProject(boundStore.store, gate, root, 's1')
    const c = await byName.ec_stage.execute({ mode: 'compliance', projectRoot: root })
    assert.equal(c.ok, true)
    assert.equal(sha(statePathOf(root)), before, '绑定后 compliance 仍为纯计算')
  })

  test('M3 未绑定 + 目标文件存在时 ec_artifact(validate) 不写 state.json、不登记指针', async () => {
    const { byName, gate, store } = createWeaveFixture()
    const root = freshRoot()
    await gate.write(initialState(root), root)
    const p = join(root, '.project_memory', 'tmp', 'PRD.md')
    mkdirSync(join(root, '.project_memory', 'tmp'), { recursive: true })
    writeFileSync(p, '# PRD\n## 目标\n## 用户与场景\n## 用户故事\n## 优先级\n## 验收标准\n## 开放问题\n', 'utf8')
    const before = sha(statePathOf(root))
    const r = await byName.ec_artifact.execute({ action: 'validate', kind: 'prd', path: p, projectRoot: root })
    assert.equal(r.ok, true)
    assert.equal(r.status, 'valid')
    assert.equal(sha(statePathOf(root)), before, 'validate 不得写 state.json')
    assert.equal(store.projects.size, 0)
    assert.equal((await gate.read(root)).artifacts.prd, null)
    // create 仍登记指针
    await bindProject(store, gate, root, 's1')
    const created = await byName.ec_artifact.execute({ action: 'create', kind: 'prd', path: p, projectRoot: root })
    assert.equal(created.ok, true)
    assert.equal((await gate.read(root)).artifacts.prd, p)
  })
})

describe('M4 · RemoteFs 失败不吞 + EcGate.write cleanup/STORAGE_UNAVAILABLE', () => {
  test('mv 失败抛错含 stderr，tmp 被清理，EcGate.write 抛 STORAGE_UNAVAILABLE', async () => {
    const remote = '@T4服务器:/yitu/zyc/fixture-mv-fail'
    const { subprocess, commands } = mockSubprocess((cmd) => {
      if (cmd.startsWith('mv -- ')) return { code: 1, stderr: 'mv: permission denied' }
      if (cmd.includes('test -e') && cmd.includes('.tmp')) return { code: 0, stdout: 'yes\n' }
      if (cmd.includes('test -e')) return { code: 0, stdout: 'no\n' }
      return { code: 0 }
    })
    configureBackend({ subprocess })
    try {
      const gate = new EcGate()
      await assert.rejects(
        () => gate.write(initialState(remote), remote),
        (e) => e?.code === 'STORAGE_UNAVAILABLE' && String(e.message).includes('permission denied'),
      )
      assert.ok(commands.some((c) => c.startsWith('rm -f -- ') && c.includes('.tmp')), 'tmp 未被清理')
    } finally { configureBackend({ subprocess: null }) }
  })

  test('mkdir / rm / rename 失败均抛错含 stderr', async () => {
    const parsed = { driver: 'ssh', target: 'T4', remotePath: '/yitu/proj', raw: '@T4:/yitu/proj' }
    const { subprocess } = mockSubprocess(() => ({ code: 1, stderr: 'remote failed' }))
    const rf = new RemoteFs(parsed, { subprocess })
    await assert.rejects(() => rf.mkdir('/yitu/proj/.ec-state'), /remote failed/)
    await assert.rejects(() => rf.rm('/yitu/proj/a.tmp'), /remote failed/)
    await assert.rejects(() => rf.rename('/yitu/proj/a.tmp', '/yitu/proj/state.json'), /remote failed/)
  })
})

describe('M5 · 畸形远程标签转 INVALID_INPUT 不裸抛', () => {
  for (const label of ['@T4服务器:relative', '@:/abs', '@adb:serial:relative']) {
    test(`${label} → 工具层返回 {ok:false,error:{code:'INVALID_INPUT'}}`, async () => {
      assert.throws(() => parseRemoteRoot(label), /./)
      let caught = null
      try { parseRemoteRoot(label) } catch (e) { caught = e }
      assert.equal(caught?.code, 'INVALID_INPUT')
      assert.ok(caught instanceof Error, '应保留 Error 实例以兼容 assert.throws')
      assert.equal(isHostCwdRoot(label), false, 'isHostCwdRoot 不裸抛')
      assert.equal(hostCwdGuard(label)?.code, 'INVALID_INPUT')
      const { byName, store, gate } = createWeaveFixture()
      const r = await byName.ec_stage.execute({ mode: 'query', projectRoot: label })
      assert.equal(r.ok, false)
      assert.equal(r.error.code, 'INVALID_INPUT')
      const b = await bindProject(store, gate, label)
      assert.equal(b.ok, false)
      assert.equal(b.error.code, 'INVALID_INPUT')
      const cmd = await createEcCommand({ store, gate }).runEcCommand('status', label)
      assert.equal(cmd.ok, false)
      assert.equal(cmd.error.code, 'INVALID_INPUT')
    })
  }
})

describe('M6 · /ec 真实命令注册契约与 projectRoot 唯一绑定解析', () => {
  test('name=ec + handler({rawInput}) 返回 CommandResult；缺绑定 PANEL_NOT_BOUND，多根要求 --root', async () => {
    const { store, gate, registerEcCommand, runEcCommand } = createWeaveFixture()
    let def = null
    const ctx = { commands: { register(d) { def = d; return () => {} } } }
    const dispose = registerEcCommand(ctx)
    assert.equal(typeof dispose, 'function')
    assert.equal(def.name, 'ec')
    assert.equal(typeof def.handler, 'function')
    assert.equal(def.execute, undefined)

    const unbound = await def.handler({ rawInput: 'status' })
    assert.equal(unbound.kind, 'error')
    assert.match(unbound.text, /PANEL_NOT_BOUND/)
    assert.equal((await runEcCommand('status')).error.code, 'PANEL_NOT_BOUND')

    const r1 = freshRoot()
    const r2 = freshRoot()
    for (const r of [r1, r2]) await gate.write(initialState(r), r)
    await bindProject(store, gate, r1, 's1')
    const one = await def.handler({ rawInput: 'status' })
    assert.equal(one.kind, 'success')
    assert.match(one.text, /requirements/)

    await bindProject(store, gate, r2, 's1')
    const multi = await def.handler({ rawInput: 'status' })
    assert.equal(multi.kind, 'error')
    assert.match(multi.text, /--root/)
    const explicit = await def.handler({ rawInput: `status --root ${r1}` })
    assert.equal(explicit.kind, 'success')
    assert.match(explicit.text, /requirements/)
  })
})

describe('M7 · 同根并发写串行队列与 tmp 名唯一', () => {
  test('并发两次 recordVerify 后 checks.length===2，无 tmp 残留', async () => {
    const root = freshRoot()
    const gate = new EcGate()
    await gate.write(initialState(root), root)
    await Promise.all([
      gate.recordVerify(root, { command: 'node --test a', outputDigest: 'ok1' }),
      gate.recordVerify(root, { command: 'node --test b', outputDigest: 'ok2' }),
    ])
    const s1 = await gate.read(root)
    assert.equal(s1.verification.checks.length, 2)
    assert.equal(readdirSync(join(root, '.ec-state')).some((f) => f.endsWith('.tmp')), false)

    const { byName, store } = createWeaveFixture()
    await bindProject(store, gate, root, 's1')
    await Promise.all([
      byName.ec_stage.execute({ mode: 'verify', command: 'node --test c', outputDigest: 'ok3', projectRoot: root }),
      byName.ec_stage.execute({ mode: 'verify', command: 'node --test d', outputDigest: 'ok4', projectRoot: root }),
    ])
    assert.equal((await gate.read(root)).verification.checks.length, 4)
  })
})

describe('共享事件契约', () => {
  test('allocateEvent 带 session（缺省 null）；bindProject 无 sid 不广播空 snapshot，有 sid 照常广播', async () => {
    const { store, gate } = createWeaveFixture()
    const e1 = allocateEvent(store, { event: 'snapshot', data: {} })
    assert.equal(e1.session, null)
    const e2 = allocateEvent(store, { event: 'snapshot', session: 's1', data: {} })
    assert.equal(e2.session, 's1')

    const root = freshRoot()
    await gate.write(initialState(root), root)
    const before = store.events.length
    const r1 = await bindProject(store, gate, root)
    assert.equal(r1.ok, true)
    assert.equal(r1.eventId, null)
    assert.equal(store.events.length, before, '无 sid 重复 bind 不广播空 snapshot')
    assert.equal(store.projects.get(root).state.stage, 'requirements')
    assert.equal(store.digests.has(root), true)

    const r2 = await bindProject(store, gate, root, 's2')
    assert.equal(r2.ok, true)
    assert.ok(r2.eventId)
    assert.equal(store.events.length, before + 1)
    assert.equal(store.events.at(-1).session, 's2')
  })
})

describe('host should 项', () => {
  test('S2 confirmGoNoGo 显式校验 approve/reject，否则 INVALID_INPUT（不再默认 approve）', async () => {
    const { gate } = createWeaveFixture()
    const root = freshRoot()
    await gate.write(initialState(root), root)
    const s = await gate.read(root)
    s.stage = 'delivery'
    await gate.write(s, root)
    const bad = await gate.confirmGoNoGo(root, '', 'RELEASE.md §')
    assert.equal(bad.error.code, 'INVALID_INPUT')
    assert.equal((await gate.read(root)).releaseDecision, null)
    const { store, registerEcCommand } = createWeaveFixture()
    let def
    registerEcCommand({ commands: { register(d) { def = d; return () => {} } } })
    await bindProject(store, gate, root, 's1')
    const cmd = await def.handler({ rawInput: 'go-no-go --basis RELEASE.md §' })
    assert.equal(cmd.kind, 'error')
    assert.match(cmd.text, /INVALID_INPUT/)
  })

  test('S4 DOMAIN_CODES 含 TDD_RED_MISSING / VERIFY_MISSING / STATE_EXISTS', () => {
    for (const code of ['TDD_RED_MISSING', 'VERIFY_MISSING', 'STATE_EXISTS']) {
      assert.equal(DOMAIN_CODES.has(code), true, code)
    }
  })

  test('S6 metrics record 不往宿主 cwd 写 .project_memory/tmp', async () => {
    const root = freshRoot()
    const cwdTmp = join(process.cwd(), '.project_memory', 'tmp')
    const before = existsSync(cwdTmp) ? readdirSync(cwdTmp) : []
    const r = await metricsAction({ action: 'record', gate: 'G1', outcome: '通过', projectRoot: root })
    assert.equal(r.ok, true)
    assert.equal(existsSync(gateLogPathOf(root)), true)
    assert.deepEqual(existsSync(cwdTmp) ? readdirSync(cwdTmp) : [], before)
  })

  test('S7 parseStateText 校验 parsed.gates 为对象，不裸抛 TypeError', async () => {
    const root = freshRoot()
    const s = await new EcGate().read(root)
    const bad = JSON.stringify({ ...s, gates: null })
    assert.throws(() => parseStateText(bad, root), (e) => e?.code === 'STORAGE_UNAVAILABLE')
  })

  test('S10 index.js 删除失效 requestRejection 死代码', () => {
    const src = readSrc(new URL('../src/host/index.js', import.meta.url), 'utf8')
    assert.equal(src.includes('requestRejection'), false)
  })
})
