/**
 * tests/boundary-matrix.test.js —— 验收级边界矩阵：真实插件入口 + 真实临时空工程根。
 *
 * 纪律：
 *  - 每个用例在系统临时目录用 node:fs 建真实空根（既无 .project_memory 也无 .ec-state），
 *    finally 清理；严禁落在宿主 cwd/profile 内，严禁触碰 T4 真机。
 *  - 一律经真实 createEcTools / createPanelTools / createPanelStore / EcGate / backendExists
 *    执行，不 mock 被测对象；仅远程驱动以内存 subprocess 桩替代 SSH/ADB 真机。
 */
import { test, describe } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir, homedir } from 'node:os'
import { join, posix } from 'node:path'
import { createHash } from 'node:crypto'
import { createEcTools, EcGate } from '../src/host/tools.js'
import { createPanelTools } from '../src/host/panel-tools.js'
import { createPanelStore, publish, clearSession, isHostCwdRoot, hostCwdGuard } from '../src/host/panel-store.js'
import { initialState, statePathOf, parseStateText, safePathWithin, resolveAllowedRoot } from '../src/host/gate-service.js'
import { backendExists, configureBackend } from '../src/host/fs-backend.js'
import { registerPanelRoutes } from '../src/host/panel-routes.js'

/** 递归目录快照（相对路径 + 文件 SHA256），用于证明"零文件写入/不覆盖"。 */
function snapshotDir(dir) {
  if (!existsSync(dir)) return null
  const entries = []
  const walk = (d, rel = '') => {
    for (const ent of readdirSync(d, { withFileTypes: true })) {
      const cur = join(d, ent.name)
      const name = rel ? `${rel}/${ent.name}` : ent.name
      if (ent.isDirectory()) walk(cur, name)
      else if (ent.isFile()) {
        entries.push(`${name}:${createHash('sha256').update(readFileSync(cur)).digest('hex')}`)
      }
    }
  }
  walk(dir)
  return entries.sort().join('\n')
}

/** 建真实临时空工程根，finally 强制清理，并断言不落在宿主 cwd/profile 内。 */
async function withTempRoot(fn) {
  const root = mkdtempSync(join(tmpdir(), 'ec-boundary-matrix-'))
  try {
    assert.equal(isHostCwdRoot(root), false, `临时根不得落在宿主 cwd/profile 内：${root}`)
    assert.equal(existsSync(join(root, '.ec-state')), false)
    assert.equal(existsSync(join(root, '.project_memory')), false)
    return await fn(root)
  } finally {
    rmSync(root, { recursive: true, force: true })
    assert.equal(existsSync(root), false, '临时根必须清理干净')
  }
}

/** 真实装配：内存投影 + 门服务 + 6 个真实工具 spec。 */
function makeRig() {
  const store = createPanelStore()
  const gate = new EcGate()
  const tools = [...createEcTools({ store, gate }), ...createPanelTools({ store, gate })]
  const byName = Object.fromEntries(tools.map((t) => [t.name, t]))
  return { store, gate, tools, byName }
}

const call = (rig, name, args) => rig.byName[name].execute(args)

/** 六字段 JSON 行的 GATE-LOG 构造器。 */
const logRow = (gate, outcome, extra = {}) => JSON.stringify({
  gate, outcome,
  stage: extra.stage ?? 'testing',
  missing: extra.missing ?? '无',
  disposition: extra.disposition ?? '主控代行拍板并落盘依据',
  at: new Date().toISOString(),
})

/** 真实路由挂接（SSE / bind / subscriptions），只替换同源与安全栅栏。 */
function mountHandler(store, gate) {
  let handler = null
  const ctx = {
    tools: { register() {} },
    webServer: { register(spec) { handler = spec.handler } },
    effect(fn) { fn() },
    get() { return null },
  }
  registerPanelRoutes(ctx, { store, gate, sameOriginOk: () => true, fenceReject: () => false })
  return handler
}

function callHttp(handler, method, urlPath, body, headers = {}) {
  return new Promise((resolve) => {
    const req = {
      method, url: urlPath,
      headers: { host: '127.0.0.1:52836', ...headers },
      socket: { remoteAddress: '127.0.0.1' },
      on(event, fn) {
        if (event === 'data' && body !== undefined) queueMicrotask(() => fn(Buffer.from(JSON.stringify(body))))
        if (event === 'end') queueMicrotask(() => fn())
      },
      destroy() {},
    }
    let status = 200
    const res = {
      writeHead(code) { status = code },
      end(text) { resolve({ status, json: JSON.parse(String(text)) }) },
    }
    handler(req, res)
  })
}

function openStream(handler, urlPath, headers = {}) {
  const chunks = []
  const closers = []
  const req = {
    method: 'GET', url: urlPath,
    headers: { host: '127.0.0.1:52836', ...headers },
    socket: { remoteAddress: '127.0.0.1' },
    on(event, fn) { if (event === 'close') closers.push(fn) },
  }
  let status = 0
  const res = {
    writeHead(code, h) { status = code; res.headers = h },
    flushHeaders() {},
    write(text) { chunks.push(String(text)) },
    end() {},
  }
  return new Promise((resolve) => {
    Promise.resolve(handler(req, res)).then(() => setTimeout(() => resolve({
      status, headers: res.headers, chunks,
      frames() { return chunks.join('').split('\n\n').filter(Boolean) },
      close() { for (const fn of closers) fn() },
    }), 10))
  })
}

/**
 * RemoteFs 内存 subprocess 桩：实现 RemoteFs.exec 实际发出的 POSIX 远端命令，
 * 全程内存 Map，不连真机、不落任何本地/远端文件。
 */
function memorySubprocess() {
  const files = new Map()
  const dirs = new Set(['/'])
  const q = (s) => String(s).replace(/^'(.*)'$/, '$1').replace(/'\\''/g, "'")
  const argsOf = (cmd) => [...cmd.matchAll(/'((?:[^']|'\\'')*)'/g)].map((m) => m[1].replace(/'\\''/g, "'"))
  const norm = (p) => posix.normalize(p)
  const ensureDirs = (p) => {
    let cur = '/'
    for (const seg of norm(p).split('/').filter(Boolean)) {
      cur = posix.join(cur, seg)
      dirs.add(cur)
    }
  }
  return {
    files, dirs,
    async resolveExecutable(name) { return name },
    spawn({ argv }) {
      const remote = String(argv[argv.length - 1])
      let out = '', err = '', exitCode = 0
      const write = (p, text) => {
        const np = norm(p)
        ensureDirs(posix.dirname(np))
        files.set(np, String(text))
      }
      if (/^mkdir -p -- /.test(remote)) {
        ensureDirs(q(argsOf(remote)[0]))
      } else if (/^test -e /.test(remote)) {
        const p = norm(q(argsOf(remote)[0]))
        out = files.has(p) || dirs.has(p) ? 'yes\n' : 'no\n'
      } else if (/^test -d /.test(remote)) {
        out = dirs.has(norm(q(argsOf(remote)[0]))) ? 'yes\n' : 'no\n'
      } else if (/^cat -- /.test(remote)) {
        const p = norm(q(argsOf(remote)[0]))
        if (files.has(p)) out = files.get(p)
        else { err = 'No such file'; exitCode = 1 }
      } else if (/^printf '%s' '.*' \| base64 -d > '.*'$/.test(remote)) {
        const m = /^printf '%s' ('[^']*') \| base64 -d > ('[^']*')$/.exec(remote)
        write(q(m[2]), Buffer.from(q(m[1]), 'base64').toString('utf8'))
      } else if (/^mv -- /.test(remote)) {
        const [a, b] = argsOf(remote)
        if (!files.has(norm(a))) { err = 'No such file'; exitCode = 1 } else {
          write(b, files.get(norm(a)))
          files.delete(norm(a))
        }
      } else if (/^rm /.test(remote)) {
        files.delete(norm(q(argsOf(remote).pop())))
      } else if (/^find /.test(remote)) {
        const p = norm(q(argsOf(remote)[0]))
        out = [...dirs, ...files.keys()]
          .filter((x) => x.startsWith(p + '/') && posix.dirname(x) === p)
          .map((x) => posix.basename(x)).join('\n') + '\n'
      } else {
        err = `unsupported remote command: ${remote}`
        exitCode = 1
      }
      return {
        done: Promise.resolve({ exitCode }),
        collected: {
          stdout: { readFrom: () => ({ text: out }) },
          stderr: { readFrom: () => ({ text: err }) },
        },
      }
    },
  }
}

describe('M1 · 未绑定写口全覆盖 PANEL_NOT_BOUND 与零文件写入', () => {
  test('ec_stage 全部写模式 + ec_artifact create + ec_memory init/write/patch 未绑定均拦截且目录快照一致', async () => {
    await withTempRoot(async (root) => {
      const rig = makeRig()
      const before = snapshotDir(root)
      const hostCwdState = join(process.cwd(), '.ec-state')
      const hostBefore = snapshotDir(hostCwdState)
      const writes = [
        ['ec_stage', { mode: 'confirm-gate', gate: 'G1', decisionBasis: 'PRD §' }],
        ['ec_stage', { mode: 'new-task' }],
        ['ec_stage', { mode: 'tdd', failingTest: 't.test.js', outputDigest: 'fail' }],
        ['ec_stage', { mode: 'green', outputDigest: 'pass' }],
        ['ec_stage', { mode: 'verify', command: 'node --test', outputDigest: 'ok' }],
        ['ec_stage', { mode: 'plan', units: [{ id: 'P1' }] }],
        ['ec_stage', { mode: 'memory-updated' }],
        ['ec_artifact', { action: 'create', kind: 'prd' }],
        ['ec_artifact', { action: 'create', kind: 'adr' }],
        ['ec_artifact', { action: 'create', kind: 'contract' }],
        ['ec_artifact', { action: 'create', kind: 'plan' }],
        ['ec_memory', { action: 'init' }],
        ['ec_memory', { action: 'write', layer: 'conventions', content: 'x' }],
        ['ec_memory', { action: 'patch', layer: 'conventions', id: 'R-1', content: 'x' }],
        ['ec_gate_metrics', { action: 'record', gate: 'G1', outcome: '通过' }],
        ['ec_panel_update', { display: { title: '未绑定不得写' } }],
      ]
      for (const [name, args] of writes) {
        const r = await call(rig, name, { ...args, projectRoot: root })
        assert.equal(r.ok, false, `${name} ${args.mode ?? args.action} 必须拦截`)
        assert.equal(r.error?.code, 'PANEL_NOT_BOUND', `${name}: ${JSON.stringify(r)}`)
      }
      assert.equal(snapshotDir(root), before, '全部写口拦截后临时空根零文件写入')
      assert.equal(snapshotDir(hostCwdState), hostBefore, '宿主 cwd .ec-state 零变化')
      assert.equal(rig.store.projects.size, 0)
      assert.equal(rig.store.events.length, 0)

      // 只读口不被写口守卫误拦，且仍不写盘
      for (const [name, args] of [
        ['ec_stage', { mode: 'query' }],
        ['ec_stage', { mode: 'next-role' }],
        ['ec_stage', { mode: 'compliance' }],
        ['ec_artifact', { action: 'validate', kind: 'prd' }],
        ['ec_memory', { action: 'recall', query: 'x' }],
        ['ec_gate_metrics', { action: 'list' }],
      ]) {
        const r = await call(rig, name, { ...args, projectRoot: root })
        assert.equal(r.ok, true, `${name} 只读口应放行：${JSON.stringify(r)}`)
      }
      assert.equal(snapshotDir(root), before)
    })
  })
})

describe('M2 · init-state 首次创建、STATE_EXISTS、宿主守卫与远端标签', () => {
  test('首次 init-state 创建 <root>/.ec-state/state.json，重复调用 STATE_EXISTS 不覆盖', async () => {
    await withTempRoot(async (root) => {
      const rig = makeRig()
      const first = await call(rig, 'ec_stage', { mode: 'init-state', projectRoot: root })
      assert.equal(first.ok, true)
      const file = statePathOf(root)
      assert.equal(first.statePath, file)
      assert.equal(await backendExists(root, file), true)
      assert.equal(parseStateText(readFileSync(file, 'utf8'), root).version, 1)
      assert.equal(first.state.stage, 'requirements')
      const before = snapshotDir(root)
      const second = await call(rig, 'ec_stage', { mode: 'init-state', projectRoot: root })
      assert.equal(second.ok, false)
      assert.equal(second.error.code, 'STATE_EXISTS')
      assert.equal(snapshotDir(root), before, 'STATE_EXISTS 不得覆盖 state.json')
      assert.equal(rig.store.projects.size, 0, 'init-state 不依赖内存绑定，也不自动绑定')
    })
  })

  test('宿主 cwd / profile 根 init-state 返回 HOST_CWD_WRITE_BLOCKED 且零宿主文件写入', async () => {
    const rig = makeRig()
    const hostState = join(process.cwd(), '.ec-state')
    const before = snapshotDir(hostState)
    for (const root of [process.cwd(), join(homedir(), '.dsh'), join(homedir(), '.dsh', 'profiles', 'desktop')]) {
      const r = await call(rig, 'ec_stage', { mode: 'init-state', projectRoot: root })
      assert.equal(r.ok, false, `${root} 必须拦截`)
      assert.equal(r.error.code, 'HOST_CWD_WRITE_BLOCKED', JSON.stringify(r))
    }
    assert.equal(snapshotDir(hostState), before)
  })

  test('远端 @别名:/... 标签用 RemoteFs 内存 mock 正确落位，不拼盘符、不连真机、不写宿主文件', async () => {
    const mock = memorySubprocess()
    configureBackend({ subprocess: mock })
    try {
      const rig = makeRig()
      const label = '@mock-ssh:/remote/ec-boundary-matrix'
      const cwdBefore = snapshotDir(join(process.cwd(), '.ec-state'))
      const first = await call(rig, 'ec_stage', { mode: 'init-state', projectRoot: label })
      assert.equal(first.ok, true, JSON.stringify(first))
      assert.equal(first.statePath, `${label}/.ec-state/state.json`)
      assert.equal(mock.files.has('/remote/ec-boundary-matrix/.ec-state/state.json'), true, '远端内存 FS 应写入状态文件')
      assert.equal(snapshotDir(join(process.cwd(), '.ec-state')), cwdBefore, '宿主 cwd 零写入')
      const repeated = await call(rig, 'ec_stage', { mode: 'init-state', projectRoot: label })
      assert.equal(repeated.error.code, 'STATE_EXISTS')
      const bind = await call(rig, 'ec_panel_bind', { projectRoot: label, sessionId: 'remote-s' })
      assert.equal(bind.ok, true, JSON.stringify(bind))
      assert.equal(bind.projectRoot, label)
      const query = await call(rig, 'ec_stage', { mode: 'query', projectRoot: label })
      assert.equal(query.ok, true)
      assert.equal(query.stateFileExists, true)
      assert.equal((await rig.gate.read(label)).projectRoot, label)
      assert.deepEqual(query.missingArtifacts, ['prd', 'adr', 'contract', 'plan', 'brief', 'release', 'testReport', 'findings', 'progress'])
    } finally {
      configureBackend({ subprocess: null })
    }
  })

  test('远端 @adb:序列号:/... 标签经内存 mock 走 adb 驱动且宿主 cwd 零写入', async () => {
    const mock = memorySubprocess()
    configureBackend({ subprocess: mock })
    try {
      const rig = makeRig()
      const label = '@adb:emulator-5554:/sdcard/ec-matrix'
      const cwdBefore = snapshotDir(join(process.cwd(), '.ec-state'))
      const r = await call(rig, 'ec_stage', { mode: 'init-state', projectRoot: label })
      assert.equal(r.ok, true, JSON.stringify(r))
      assert.equal(r.statePath, `${label}/.ec-state/state.json`)
      assert.equal(mock.files.has('/sdcard/ec-matrix/.ec-state/state.json'), true)
      assert.equal(snapshotDir(join(process.cwd(), '.ec-state')), cwdBefore)
    } finally {
      configureBackend({ subprocess: null })
    }
  })

  test('init-state 前 ec_stage(query).stateFileExists=false，之后 true 且全程零宿主文件写入', async () => {
    await withTempRoot(async (root) => {
      const rig = makeRig()
      const cwdBefore = snapshotDir(join(process.cwd(), '.ec-state'))
      const q0 = await call(rig, 'ec_stage', { mode: 'query', projectRoot: root })
      assert.equal(q0.ok, true)
      assert.equal(q0.stateFileExists, false)
      assert.equal(q0.stage, 'requirements')
      assert.equal((await call(rig, 'ec_stage', { mode: 'init-state', projectRoot: root })).ok, true)
      const q1 = await call(rig, 'ec_stage', { mode: 'query', projectRoot: root })
      assert.equal(q1.stateFileExists, true)
      assert.equal(snapshotDir(join(process.cwd(), '.ec-state')), cwdBefore)
    })
  })
})

describe('M3 · ec_panel_bind 状态缺失、幂等重绑与 SSE 广播补发', () => {
  test('init-state 前 bind 返回 STATE_MISSING 且零文件创建；init-state 后 bind 成功且重复 bind 幂等', async () => {
    await withTempRoot(async (root) => {
      const rig = makeRig()
      const before = snapshotDir(root)
      const miss = await call(rig, 'ec_panel_bind', { projectRoot: root })
      assert.equal(miss.ok, false)
      assert.equal(miss.error.code, 'STATE_MISSING')
      assert.equal(snapshotDir(root), before, 'STATE_MISSING 零文件创建')
      assert.equal(rig.store.projects.size, 0)
      assert.equal(rig.store.events.length, 0)

      assert.equal((await call(rig, 'ec_stage', { mode: 'init-state', projectRoot: root })).ok, true)
      const bind = await call(rig, 'ec_panel_bind', { projectRoot: root, sessionId: 's1' })
      assert.equal(bind.ok, true)
      assert.equal(bind.stateFileExists, true)
      assert.equal(typeof bind.eventId, 'string')
      assert.deepEqual(bind.subscribers, ['s1'])
      const upd = await call(rig, 'ec_panel_update', { projectRoot: root, display: { title: '贪吃蛇', badge: 'E2E' } })
      assert.equal(upd.ok, true)
      const eventCount = rig.store.events.length
      const repeat = await call(rig, 'ec_panel_bind', { projectRoot: root })
      assert.equal(repeat.ok, true)
      assert.equal(repeat.eventId, null, '无 sid 的重复 bind 不广播空 snapshot')
      assert.equal(rig.store.events.length, eventCount)
      assert.deepEqual(repeat.subscribers, ['s1'], '重复 bind 保留 subscribers')
      assert.deepEqual(repeat.display, { title: '贪吃蛇', badge: 'E2E' }, '重复 bind 保留展示卡片')
      assert.equal(repeat.ownerSessionId, 's1')
    })
  })

  test('广播事件、SSE 首帧快照/增量帧/Last-Event-ID 补发与过期重同步', async () => {
    await withTempRoot(async (root) => {
      const rig = makeRig()
      assert.equal((await call(rig, 'ec_stage', { mode: 'init-state', projectRoot: root })).ok, true)
      const handler = mountHandler(rig.store, rig.gate)
      const bound = await callHttp(handler, 'POST', '/api/weave/bind', { projectRoot: root, sessionId: 's1' })
      assert.equal(bound.status, 200)
      assert.equal(bound.json.ok, true)

      const stream = await openStream(handler, '/api/weave/stream?session=s1')
      try {
        assert.equal(stream.status, 200)
        assert.match(stream.headers['content-type'], /text\/event-stream/)
        const first = stream.frames().find((f) => /event: snapshot/.test(f))
        assert.ok(first, '首帧必须是 snapshot')
        const data = JSON.parse(first.split('\n').find((l) => l.startsWith('data: ')).slice(6))
        assert.equal(data.cards.length, 1)
        assert.equal(data.cards[0].projectRoot, root)
        const firstId = Number(first.match(/^id: (\d+)/m)[1])

        const evt = publish(rig.store, { event: 'state', projectRoot: root, data: { type: 'state', projectRoot: root } }, root)
        await new Promise((r) => setTimeout(r, 10))
        const incremental = stream.frames().find((f) => f.includes(`id: ${evt}`))
        assert.ok(incremental && /event: state/.test(incremental), '增量 state 帧应送达活跃流')

        const replay = await openStream(handler, '/api/weave/stream?session=s1', { 'last-event-id': String(firstId) })
        assert.ok(replay.frames().some((f) => f.includes(`id: ${evt}`)), 'Last-Event-ID 应补发漏掉的事件')
        const stale = await openStream(handler, '/api/weave/stream?session=s1', { 'last-event-id': '999999' })
        assert.ok(stale.frames().some((f) => /event: snapshot/.test(f)), '过期 Last-Event-ID 应 snapshot 重同步')
      } finally {
        stream.close()
      }
    })
  })
})

describe('M4 · 完整 G1→G2→G3 编排（未绑定/已绑定前后对照）', () => {
  test('init-state → bind → memory init → 四交接物 → plan → tdd/green/verify → G1/G2/G3 → memory-updated → compliance 全真', async () => {
    await withTempRoot(async (root) => {
      const rig = makeRig()
      const file = statePathOf(root)
      const before = snapshotDir(root)
      // 每步前先验证未绑定写口被拦且零写入
      for (const args of [
        { mode: 'tdd', failingTest: 't.test.js' },
        { mode: 'confirm-gate', gate: 'G1', decisionBasis: 'PRD §' },
        { action: 'create', kind: 'prd' },
      ]) {
        const name = args.mode ? 'ec_stage' : 'ec_artifact'
        const r = await call(rig, name, { ...args, projectRoot: root })
        assert.equal(r.error?.code, 'PANEL_NOT_BOUND')
      }
      assert.equal(snapshotDir(root), before)

      const s1 = await call(rig, 'ec_stage', { mode: 'init-state', projectRoot: root })
      assert.equal(s1.ok, true)
      assert.equal(await backendExists(root, file), true)
      const b1 = await call(rig, 'ec_panel_bind', { projectRoot: root, sessionId: 'e2e-s' })
      assert.equal(b1.ok, true)
      assert.equal(rig.store.projects.has(root), true)

      const mem = await call(rig, 'ec_memory', { action: 'init', projectRoot: root })
      assert.equal(mem.ok, true)
      assert.equal(existsSync(join(root, '.project_memory', 'INDEX.md')), true)

      for (const kind of ['prd', 'adr', 'contract', 'plan']) {
        const a = await call(rig, 'ec_artifact', { action: 'create', kind, projectRoot: root })
        assert.equal(a.ok, true, `${kind} 模板落盘失败：${JSON.stringify(a)}`)
        assert.equal(await backendExists(root, a.path), true)
        const state = await rig.gate.read(root)
        assert.ok(state.artifacts[kind], `${kind} 指针未登记进 state.json`)
      }
      for (const kind of ['prd', 'adr', 'contract', 'plan']) {
        const v = await call(rig, 'ec_artifact', { action: 'validate', kind, projectRoot: root })
        assert.equal(v.status, 'valid', `${kind} 模板结构校验失败：${JSON.stringify(v)}`)
      }

      const noBasis = await call(rig, 'ec_stage', { mode: 'confirm-gate', gate: 'G1', projectRoot: root })
      assert.equal(noBasis.error.code, 'NO_DECISION_BASIS')
      const g1 = await call(rig, 'ec_stage', { mode: 'confirm-gate', gate: 'G1', decisionBasis: '.project_memory/tmp/PRD.md §验收标准（主控代行拍板）', projectRoot: root })
      assert.equal(g1.ok, true)
      assert.equal(g1.stage, 'design')
      const g2 = await call(rig, 'ec_stage', { mode: 'confirm-gate', gate: 'G2', decisionBasis: '.project_memory/tmp/ADR.md §技术选型（主控代行拍板）', projectRoot: root })
      assert.equal(g2.ok, true)
      assert.equal(g2.stage, 'coding')

      const plan = await call(rig, 'ec_stage', {
        mode: 'plan', projectRoot: root,
        units: [
          { id: 'P1', target: '页面骨架', ownerFiles: ['index.html'], acceptance: '相对路径正确', status: 'todo', constraints: [] },
          { id: 'P2', target: '逻辑与样式', ownerFiles: ['app.js', 'style.css'], acceptance: '语法通过', status: 'todo', constraints: [] },
        ],
      })
      assert.equal(plan.ok, true)
      assert.equal(plan.plan.length, 2)

      const noRed = await call(rig, 'ec_stage', { mode: 'confirm-gate', gate: 'G3', command: 'node --test', outputDigest: 'pass', projectRoot: root })
      assert.equal(noRed.error.code, 'TDD_RED_MISSING')
      const red = await call(rig, 'ec_stage', { mode: 'tdd', failingTest: 'snake.test.js::反向控制', outputDigest: 'tests 1 / fail 1', projectRoot: root })
      assert.equal(red.ok, true)
      const noVerify = await call(rig, 'ec_stage', { mode: 'confirm-gate', gate: 'G3', command: 'node --test', outputDigest: 'pass', projectRoot: root })
      assert.equal(noVerify.error.code, 'VERIFY_MISSING')
      const green = await call(rig, 'ec_stage', { mode: 'green', outputDigest: 'tests 6 / pass 6 / fail 0', projectRoot: root })
      assert.equal(green.ok, true)
      const verify = await call(rig, 'ec_stage', { mode: 'verify', command: 'node --check app.js', outputDigest: 'CHECK_EXIT=0', projectRoot: root })
      assert.equal(verify.ok, true)
      assert.equal(verify.checks, 1)
      const g3 = await call(rig, 'ec_stage', { mode: 'confirm-gate', gate: 'G3', command: 'node --test snake.test.js', outputDigest: 'pass 6 / fail 0', projectRoot: root })
      assert.equal(g3.ok, true)
      assert.equal(g3.gates.G3.passed, true)
      assert.match(g3.gates.G3.evidence, /node --test snake\.test\.js/)

      const memUpdated = await call(rig, 'ec_stage', { mode: 'memory-updated', projectRoot: root })
      assert.equal(memUpdated.ok, true)
      assert.equal(memUpdated.memoryUpdatedByController, true)
      const planDone = await call(rig, 'ec_stage', {
        mode: 'plan', projectRoot: root,
        units: [
          { id: 'P1', target: '页面骨架', ownerFiles: ['index.html'], acceptance: '相对路径正确', status: 'done', constraints: [] },
          { id: 'P2', target: '逻辑与样式', ownerFiles: ['app.js', 'style.css'], acceptance: '语法通过', status: 'done', constraints: [] },
        ],
      })
      assert.equal(planDone.ok, true)

      // 尚未写 GATE-LOG → compliance 不通过
      const compBefore = await call(rig, 'ec_stage', { mode: 'compliance', projectRoot: root })
      assert.equal(compBefore.passed, false)
      assert.ok(compBefore.missing.some((m) => m.includes('GATE-LOG')))

      const logPath = join(root, '.project_memory', 'tmp', 'GATE-LOG.md')
      writeFileSync(logPath, [
        logRow('G1', '通过'), logRow('G2', '通过'),
        logRow('G3', '拦住', { missing: 'TDD 红灯证据', disposition: '先写失败测试记红灯' }),
        logRow('G3', '通过'), '',
      ].join('\n'), 'utf8')
      const comp = await call(rig, 'ec_stage', { mode: 'compliance', projectRoot: root })
      assert.equal(comp.passed, true, JSON.stringify(comp))
      assert.deepEqual(comp.checks, { coverage: true, basis: true, closure: true, triad: true })

      // 已绑定态再次写口仍生效
      const verify2 = await call(rig, 'ec_stage', { mode: 'verify', command: 'node --check index.html', outputDigest: 'n/a', projectRoot: root })
      assert.equal(verify2.ok, true)
      assert.equal(verify2.checks, 2)
    })
  })
})

describe('M5 · 路径安全、畸形标签、坏 JSON 与原子写回滚', () => {
  test('.. 穿越、tmp 外落点、反斜杠穿越与宿主 cwd 大小写/UNC 变体均被拒绝', async () => {
    await withTempRoot(async (root) => {
      const rig = makeRig()
      assert.equal((await call(rig, 'ec_stage', { mode: 'init-state', projectRoot: root })).ok, true)
      assert.equal((await call(rig, 'ec_panel_bind', { projectRoot: root, sessionId: 'sec' })).ok, true)
      const outside = join(root, '..', 'evil.md')
      const r1 = await call(rig, 'ec_artifact', { action: 'create', kind: 'prd', path: outside, projectRoot: root })
      assert.equal(r1.error.code, 'PATH_OUT_OF_ROOT')
      const r2 = await call(rig, 'ec_artifact', { action: 'create', kind: 'prd', path: join(root, 'PRD.md'), projectRoot: root })
      assert.equal(r2.error.code, 'ARTIFACT_OUTSIDE_TMP')
      assert.equal(safePathWithin('../evil.md', '/remote/root'), null)
      assert.equal(safePathWithin(String.raw`..\evil.md`, '/remote/root'), null)
      assert.equal(existsSync(outside), false)

      // 宿主 cwd 大小写 / .. 折叠 / Win32 设备命名空间 UNC 变体
      const cwd = process.cwd()
      const variants = [cwd.toUpperCase(), cwd.toLowerCase(), join(cwd, 'sub', '..')]
      if (process.platform === 'win32') variants.push('\\\\?\\' + cwd.replace(/\//g, '\\'))
      for (const v of variants) {
        assert.equal(hostCwdGuard(v)?.code, 'HOST_CWD_WRITE_BLOCKED', `宿主变体未被拦：${v}`)
        const r = await call(rig, 'ec_stage', { mode: 'init-state', projectRoot: v })
        assert.equal(r.error.code, 'HOST_CWD_WRITE_BLOCKED', `${v}: ${JSON.stringify(r)}`)
      }
    })
  })

  test('畸形远程标签返回 INVALID_INPUT；合法远程标签不拼盘符', async () => {
    const rig = makeRig()
    const cwdState = join(process.cwd(), '.ec-state')
    const before = snapshotDir(cwdState)
    for (const label of ['@:/abs/path', '@mock-ssh:relative/path', '@adb:serial', '@mock-ssh:/a/../../b']) {
      const r = await call(rig, 'ec_stage', { mode: 'init-state', projectRoot: label })
      assert.equal(r.ok, false, `${label} 应拒绝`)
      assert.equal(r.error.code, 'INVALID_INPUT', `${label}: ${JSON.stringify(r)}`)
    }
    assert.equal(snapshotDir(cwdState), before, '畸形标签不得在宿主 cwd 生成文件')
    assert.equal(resolveAllowedRoot('@mock-ssh:/remote/project'), '@mock-ssh:/remote/project')
    assert.equal(statePathOf('@mock-ssh:/remote/project'), '@mock-ssh:/remote/project/.ec-state/state.json')
  })

  test('坏 JSON / 错版本 state.json 被拒绝且不静默迁移；原子写失败清理 tmp 回滚', async () => {
    await withTempRoot(async (root) => {
      const rig = makeRig()
      assert.equal((await call(rig, 'ec_stage', { mode: 'init-state', projectRoot: root })).ok, true)
      const file = statePathOf(root)
      const valid = readFileSync(file, 'utf8')

      writeFileSync(file, '{broken json', 'utf8')
      assert.equal((await call(rig, 'ec_stage', { mode: 'query', projectRoot: root })).error.code, 'STORAGE_UNAVAILABLE')
      assert.equal((await call(rig, 'ec_panel_bind', { projectRoot: root })).error.code, 'STORAGE_UNAVAILABLE')
      assert.throws(() => parseStateText('{broken json', root), (e) => e.code === 'STORAGE_UNAVAILABLE')

      writeFileSync(file, JSON.stringify({ ...JSON.parse(valid), version: 99 }), 'utf8')
      assert.equal((await call(rig, 'ec_stage', { mode: 'query', projectRoot: root })).error.code, 'STORAGE_UNAVAILABLE')

      // 把目标 state.json 变成目录，令 rename(tmp, state.json) 真实失败，验证 tmp 清理回滚
      rmSync(file, { force: true })
      mkdirSync(file, { recursive: true })
      const dirState = join(root, '.ec-state')
      const before = snapshotDir(dirState)
      await assert.rejects(() => rig.gate.write(initialState(root), root), (e) => e.code === 'STORAGE_UNAVAILABLE')
      const after = readdirSync(dirState)
      assert.equal(after.some((n) => n.endsWith('.tmp')), false, '原子写失败后不得残留 .tmp 文件')
      assert.equal(snapshotDir(dirState), before, '回滚后目录快照一致')
    })
  })
})

describe('M6 · 多会话订阅与模拟重启恢复', () => {
  test('同根多会话订阅共享广播；会话删除零残留；新建 store（内存清空）后重绑定恢复', async () => {
    await withTempRoot(async (root) => {
      const rig = makeRig()
      assert.equal((await call(rig, 'ec_stage', { mode: 'init-state', projectRoot: root })).ok, true)
      const handler = mountHandler(rig.store, rig.gate)
      assert.equal((await callHttp(handler, 'POST', '/api/weave/bind', { projectRoot: root, sessionId: 'sA' })).status, 200)
      assert.equal((await callHttp(handler, 'POST', '/api/weave/bind', { projectRoot: root, sessionId: 'sB' })).status, 200)
      const streamA = await openStream(handler, '/api/weave/stream?session=sA')
      const streamB = await openStream(handler, '/api/weave/stream?session=sB')
      try {
        const evt = publish(rig.store, { event: 'state', projectRoot: root, data: { type: 'state', projectRoot: root } }, root)
        await new Promise((r) => setTimeout(r, 10))
        assert.ok(streamA.frames().some((f) => f.includes(`id: ${evt}`)), 'sA 收到广播')
        assert.ok(streamB.frames().some((f) => f.includes(`id: ${evt}`)), 'sB 收到广播')
        assert.deepEqual([...rig.store.projects.get(root).subscribers].sort(), ['sA', 'sB'])

        clearSession(rig.store, 'sA')
        assert.equal(rig.store.streams.has('sA'), false)
        assert.equal(rig.store.subscriptions.has('sA'), false)
        assert.deepEqual([...rig.store.projects.get(root).subscribers], ['sB'])
        const evt2 = publish(rig.store, { event: 'state', projectRoot: root, data: { type: 'state', projectRoot: root, n: 2 } }, root)
        await new Promise((r) => setTimeout(r, 10))
        assert.equal(streamA.frames().some((f) => f.includes(`id: ${evt2}`)), false, '已删除会话不再收帧')
        assert.ok(streamB.frames().some((f) => f.includes(`id: ${evt2}`)), '留存会话继续收帧')
      } finally {
        streamA.close()
        streamB.close()
      }

      // 在旧内存里推进一个门，作为重启后应从磁盘恢复的持久状态
      const g1 = await call(rig, 'ec_stage', { mode: 'confirm-gate', gate: 'G1', decisionBasis: 'PRD §', projectRoot: root })
      assert.equal(g1.ok, false) // 无 prd 指针 → MISSING_ARTIFACT
      assert.equal(g1.error.code, 'MISSING_ARTIFACT')
      await call(rig, 'ec_artifact', { action: 'create', kind: 'prd', projectRoot: root })
      assert.equal((await call(rig, 'ec_stage', { mode: 'confirm-gate', gate: 'G1', decisionBasis: 'PRD §', projectRoot: root })).ok, true)

      // 模拟重启：全新 store/gate，内存清空但磁盘仍在
      const fresh = makeRig()
      assert.equal(fresh.store.projects.size, 0)
      assert.equal(fresh.store.events.length, 0)
      const before = snapshotDir(root)
      const blocked = await call(fresh, 'ec_stage', { mode: 'verify', command: 'node --test', outputDigest: 'ok', projectRoot: root })
      assert.equal(blocked.error.code, 'PANEL_NOT_BOUND')
      assert.equal(snapshotDir(root), before, '重启后重绑前零文件写入')

      const rebind = await call(fresh, 'ec_panel_bind', { projectRoot: root, sessionId: 'sC' })
      assert.equal(rebind.ok, true)
      assert.equal(rebind.state.gates.G1.passed, true, '重启后应从磁盘恢复门状态')
      const q = await call(fresh, 'ec_stage', { mode: 'query', projectRoot: root })
      assert.equal(q.gates.G1, true)
      assert.equal(q.stage, 'design')
      assert.deepEqual(q.missingArtifacts, ['adr', 'contract', 'plan', 'brief', 'release', 'testReport', 'findings', 'progress'])
      const verified = await call(fresh, 'ec_stage', { mode: 'verify', command: 'node --test', outputDigest: 'pass 1', projectRoot: root })
      assert.equal(verified.ok, true, '重绑定后写口恢复')
    })
  })

  test('门序与证据硬门：G2 先于 G1、G3 先于 G2 返回 GATE_ORDER；G3 缺命令或摘要返回 NO_EVIDENCE', async () => {
    await withTempRoot(async (root) => {
      const rig = makeRig()
      await call(rig, 'ec_stage', { mode: 'init-state', projectRoot: root })
      await call(rig, 'ec_panel_bind', { projectRoot: root, sessionId: 'order' })
      const g2Early = await call(rig, 'ec_stage', { mode: 'confirm-gate', gate: 'G2', decisionBasis: 'ADR §', projectRoot: root })
      assert.equal(g2Early.error.code, 'GATE_ORDER')
      const g3Early = await call(rig, 'ec_stage', { mode: 'confirm-gate', gate: 'G3', command: 'node --test', outputDigest: 'ok', projectRoot: root })
      assert.equal(g3Early.error.code, 'GATE_ORDER')
      await call(rig, 'ec_artifact', { action: 'create', kind: 'prd', projectRoot: root })
      await call(rig, 'ec_stage', { mode: 'confirm-gate', gate: 'G1', decisionBasis: 'PRD §', projectRoot: root })
      await call(rig, 'ec_artifact', { action: 'create', kind: 'adr', projectRoot: root })
      await call(rig, 'ec_artifact', { action: 'create', kind: 'contract', projectRoot: root })
      await call(rig, 'ec_stage', { mode: 'confirm-gate', gate: 'G2', decisionBasis: 'ADR §', projectRoot: root })
      await call(rig, 'ec_stage', { mode: 'tdd', failingTest: 'x.test.js', outputDigest: 'fail', projectRoot: root })
      await call(rig, 'ec_stage', { mode: 'verify', command: 'node --check', outputDigest: 'ok', projectRoot: root })
      for (const args of [
        { command: '', outputDigest: 'ok' },
        { command: 'node --check', outputDigest: '' },
      ]) {
        const r = await call(rig, 'ec_stage', { mode: 'confirm-gate', gate: 'G3', ...args, projectRoot: root })
        assert.equal(r.error.code, 'NO_EVIDENCE', JSON.stringify(r))
      }
    })
  })
})
