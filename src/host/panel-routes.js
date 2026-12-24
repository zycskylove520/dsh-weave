/**
 * panel-routes.js —— /api/weave HTTP/SSE 薄适配（CONTRACT §4/§5）。
 * 全部订阅与事件在内存；同源认证沿用 sameOriginOk/fenceReject；SSE 断连只清活跃流、保留显式订阅（卸载时统一 clearSession）。
 */
import { DOMAIN_CODES, resolveAllowedRoot, statePathOf } from './gate-service.js'
import { metricsAction } from './metrics.js'
import { backendExists } from './fs-backend.js'
import {
  allocateEvent, bindProject, closeSessionStream, guardWrite, hostCwdGuard, warn, writeToSessions,
  refreshFromProject, setSessionSubscriptions, subscribeSession, unsubscribeRoot,
} from './panel-store.js'
import { cardOf, pendingConfirmOf, recordedDecisionsOf, replayPlanOf, serializeSseFrame, snapshotOf } from './panel-projection.js'
import { createEcCommand } from './command.js'

const sendJson = (res, code, obj) => {
  res.writeHead(code, { 'content-type': 'application/json; charset=utf-8' })
  res.end(JSON.stringify(obj))
}

const MAX_BODY_BYTES = 1_000_000

const readBody = (req) => new Promise((resolve) => {
  const chunks = []
  let bytes = 0
  let done = false
  const finish = (v) => { if (!done) { done = true; resolve(v) } }
  req.on('data', (c) => {
    if (done) return
    bytes += c.length
    if (bytes > MAX_BODY_BYTES) { chunks.length = 0; finish({ __tooLarge: true }); req.resume?.(); return }
    chunks.push(c)
  })
  req.on('end', () => {
    if (done) return
    let parsed
    try { parsed = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}') } catch { finish({ __invalidJson: true }); return }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) { finish({ __invalidJson: true }); return }
    finish(parsed)
  })
  req.on('error', () => finish({}))
})

/** 请求体超 1MB：返回 413，不再 destroy 后继续 sendJson。 */
const tooLargeResponse = (res) => sendJson(res, 413, {
  ok: false,
  error: { code: 'INVALID_INPUT', message: `请求体超过 ${MAX_BODY_BYTES} 字节上限` },
})

/** 领域错误码 → HTTP 400（输入/绑定类）或 409（状态/门/存储冲突类）；未知系统异常 → 500。 */
const errorStatus = (code) => {
  if (['INVALID_JSON', 'INVALID_INPUT', 'STATE_MISSING', 'PANEL_NOT_BOUND', 'HOST_CWD_WRITE_BLOCKED'].includes(code)) return 400
  return DOMAIN_CODES.has(code) ? 409 : 500
}

/**
 * 注册 /api/weave prefix 路由。
 * @param {object} ctx Cordis Context
 * @param {{store:object, gate:object, sameOriginOk:Function, fenceReject:Function}} deps 注入依赖
 * @returns {void}
 */
export function registerPanelRoutes(ctx, { store, gate, sameOriginOk, fenceReject }) {
  const { runEcCommand } = createEcCommand({ store, gate })

  /** POST /action 的业务分发：写分支过前置门，只读分支仅过宿主 cwd 守卫。 */
  const runAction = async (body) => {
    const err = hostCwdGuard(body.projectRoot)
    if (err) return { ok: false, error: err }
    const root = resolveAllowedRoot(body.projectRoot)
    const kind = String(body.kind ?? '')
    const line = String(body.line ?? '').trim()
    const cmdSub = (line.startsWith('/ec') ? line.split(/\s+/)[1] : line.split(/\s+/)[0]) ?? 'status'
    const isWrite = ['gate', 'confirm-gate', 'go-no-go', 'reject'].includes(kind)
      || (kind === 'command' && !['status', 'next', 'metrics'].includes(cmdSub))
    if (isWrite) {
      const guard = guardWrite(store, root)
      if (guard) return { ok: false, error: guard }
    }
    if (kind === 'next-role') return { ok: true, ...await gate.nextRole(root) }
    if (kind === 'metrics') return metricsAction({ action: 'list', limit: body.limit ?? 20, projectRoot: root })
    if (kind === 'reject') {
      const gateId = String(body.gate ?? '').toUpperCase()
      if (!['G1', 'G2', 'G3'].includes(gateId)) {
        return { ok: false, error: { code: 'INVALID_INPUT', message: `reject 须指定合法 gate：${gateId}` } }
      }
      const state = await gate.read(root)
      try {
        await metricsAction({
          action: 'record', gate: gateId, outcome: '拦住', stage: state.stage,
          missing: String(body.missing ?? '主控退回'),
          disposition: String(body.disposition ?? '下游退回修订'),
          projectRoot: root,
        })
      } catch { /* 度量是旁路，写失败不影响打回语义 */ }
      return {
        ok: true, decision: 'reject', gate: gateId, stage: state.stage,
        gates: Object.fromEntries(Object.entries(state.gates).map(([g, v]) => [g, v.passed])),
      }
    }
    if (kind === 'gate' || kind === 'confirm-gate') {
      const gateId = String(body.gate ?? '').toUpperCase()
      if (!['G1', 'G2', 'G3'].includes(gateId)) {
        return { ok: false, error: { code: 'INVALID_INPUT', message: `须指定合法 gate：${gateId}`, details: { gate: gateId } } }
      }
      if (gateId === 'G3') {
        return await gate.confirmG3(root, { command: String(body.command ?? ''), outputDigest: String(body.outputDigest ?? '') })
      }
      if (body.decision === 'reject') {
        const state = await gate.read(root)
        try {
          await metricsAction({ action: 'record', gate: gateId, outcome: '拦住', missing: '主控退回', disposition: '下游退回修订', projectRoot: root })
        } catch { /* 度量是旁路，写失败不影响打回语义 */ }
        return {
          ok: true, decision: 'reject', gate: gateId, stage: state.stage,
          gates: Object.fromEntries(Object.entries(state.gates).map(([g, v]) => [g, v.passed])),
        }
      }
      const r = await gate.confirmGate(root, gateId, { decisionBasis: body.decisionBasis, userConfirmed: body.userConfirmed })
      return r.ok ? { ok: true, ...r.value } : r
    }
    if (kind === 'go-no-go') {
      const r = await gate.confirmGoNoGo(root, String(body.decision ?? ''), body.decisionBasis, { userConfirmed: body.userConfirmed })
      if (!r.ok) return r
      const state = r.value
      return {
        ok: true, decision: state.releaseDecision, stage: state.stage,
        gates: Object.fromEntries(Object.entries(state.gates).map(([g, v]) => [g, v.passed])),
      }
    }
    if (kind === 'command') {
      const line = String(body.line ?? '').trim()
      const sub = (line.startsWith('/ec') ? line.split(/\s+/)[1] : line.split(/\s+/)[0]) ?? 'status'
      if (!['status', 'next', 'metrics'].includes(sub)) {
        return { ok: false, error: { code: 'INVALID_INPUT', message: `HTTP command 仅允许只读子命令 status/next/metrics，收到 ${sub}` } }
      }
      const opts = {}
      if (body.capabilities && typeof body.capabilities === 'object') opts.capabilities = body.capabilities
      if (body.thresholds && typeof body.thresholds === 'object') opts.thresholds = body.thresholds
      return await runEcCommand(line, root, opts)
    }
    return { ok: false, error: { code: 'INVALID_INPUT', message: `未知 action kind ${kind}` } }
  }

  ctx.effect(() => ctx.webServer.register({
    kind: 'prefix',
    path: '/api/weave',
    /** @param {object} req HTTP 请求 @param {object} res HTTP 响应 */
    async handler(req, res) {
      if (fenceReject(req, res)) return
      if (!sameOriginOk(req)) return sendJson(res, 403, { ok: false, error: '只接受本机同源请求' })
      try {
        const url = new URL(req.url, 'http://127.0.0.1')
        const p = url.pathname

        // POST /bind —— 绑定工程根（STATE_MISSING 不创建任何文件）
        if (req.method === 'POST' && p === '/api/weave/bind') {
          const body = await readBody(req)
          if (body.__tooLarge) return tooLargeResponse(res)
          if (body.__invalidJson) return sendJson(res, 400, { ok: false, error: { code: 'INVALID_JSON', message: '请求体须为合法 JSON 对象' } })
          const r = await bindProject(store, gate, body.projectRoot, body.sessionId)
          return sendJson(res, r.ok ? 200 : errorStatus(r.error?.code), r)
        }

        // GET /stream?session=<sid> —— 首帧快照 + 事件 + Last-Event-ID 补发/过期重同步
        if (req.method === 'GET' && p === '/api/weave/stream') {
          const sid = String(url.searchParams.get('session') || '').trim()
          if (!sid) return sendJson(res, 400, { ok: false, error: { code: 'INVALID_INPUT', message: 'session 必填' } })
          const lastEventId = String(req.headers['last-event-id'] ?? url.searchParams.get('lastEventId') ?? '').trim()
          let closed = false
          const cleanup = () => {
            if (closed) return
            closed = true
            // 仅当本流仍是该 sid 的活跃流才清理活跃流（代际校验，防旧流关闭误删新流）；
            // 显式订阅保留，切会话回来重连即可恢复面板。
            if (store.streams.get(sid) === res) closeSessionStream(store, sid)
          }
          // 首帧前注册断连与错误清理，避免建流期间连接中断留下悬挂流。
          req.on('close', cleanup)
          res.on?.('error', (e) => {
            warn(store, `SSE 连接错误(${sid}): ${e?.message ?? e}`)
            cleanup()
          })
          /** 逐帧写入并捕获写入异常；背压返回 false 时记录内存告警。 */
          const writeFrame = (text) => {
            if (closed) return false
            try {
              const ok = res.write(text)
              if (ok === false) warn(store, `SSE 背压(${sid})：res.write 返回 false`)
              return true
            } catch (e) {
              warn(store, `SSE 写入失败(${sid}): ${e?.message ?? e}`)
              cleanup()
              return false
            }
          }
          res.writeHead(200, {
            'content-type': 'text/event-stream; charset=utf-8',
            'cache-control': 'no-cache, no-transform',
            connection: 'keep-alive',
          })
          res.flushHeaders?.()
          const plan = replayPlanOf(store.events, lastEventId, store.nextEventId, {
            sessionId: sid,
            subscribedRoots: store.subscriptions.get(sid) || new Set(),
            generation: store.generation,
          })
          store.streams.set(sid, res)
          for (const root of store.subscriptions.get(sid) || []) subscribeSession(store, sid, root)
          if (plan.mode === 'snapshot' || plan.mode === 'resync') {
            const evt = allocateEvent(store, {
              event: 'snapshot', projectRoot: null, session: sid, data: snapshotOf(store, sid),
            })
            writeFrame(serializeSseFrame(evt))
          } else if (plan.events.length === 0) {
            writeFrame(': replay-complete\n\n')
          } else {
            for (const f of plan.events) {
              if (!writeFrame(serializeSseFrame(f))) break
            }
          }
          return
        }

        // GET/POST /subscriptions —— 内存级 sessionId↔[projectRoot]
        if (p === '/api/weave/subscriptions') {
          if (req.method === 'GET') {
            const sid = String(url.searchParams.get('session') || '').trim()
            if (!sid) return sendJson(res, 400, { ok: false, error: { code: 'INVALID_INPUT', message: 'session 必填' } })
            return sendJson(res, 200, { ok: true, session: sid, projectRoots: [...(store.subscriptions.get(sid) || [])] })
          }
          if (req.method === 'POST') {
            const body = await readBody(req)
            if (body.__tooLarge) return tooLargeResponse(res)
            if (body.__invalidJson) return sendJson(res, 400, { ok: false, error: { code: 'INVALID_JSON', message: '请求体须为合法 JSON 对象' } })
            const sid = String(body.sessionId || '').trim()
            const action = String(body.action || 'subscribe')
            if (!sid || !['subscribe', 'unsubscribe', 'set'].includes(action)) {
              return sendJson(res, 400, { ok: false, error: { code: 'INVALID_INPUT', message: 'sessionId 与 action 必填' } })
            }
            if (action === 'set') {
              const roots = Array.isArray(body.projectRoots) ? body.projectRoots : []
              for (const r of roots) {
                const e = hostCwdGuard(r)
                if (e) return sendJson(res, 400, { ok: false, error: e })
                const root = resolveAllowedRoot(r)
                if (!store.projects.has(root)) return sendJson(res, 400, { ok: false, error: { code: 'PANEL_NOT_BOUND', message: `工程根未绑定：${root}`, details: { projectRoot: root } } })
              }
              setSessionSubscriptions(store, sid, roots.map((r) => resolveAllowedRoot(r)))
            } else {
              const err = hostCwdGuard(body.projectRoot)
              if (err) return sendJson(res, 400, { ok: false, error: err })
              const root = resolveAllowedRoot(body.projectRoot)
              if (action === 'subscribe') {
                if (!store.projects.has(root)) return sendJson(res, 400, { ok: false, error: { code: 'PANEL_NOT_BOUND', message: `工程根未绑定：${root}`, details: { projectRoot: root } } })
                subscribeSession(store, sid, root)
              } else unsubscribeRoot(store, sid, root)
            }
            const evt = allocateEvent(store, {
              event: 'subscribed',
              projectRoot: null,
              session: sid,
              data: { type: 'subscribed', session: sid, projectRoots: [...(store.subscriptions.get(sid) || [])] },
            })
            // 订阅变更是会话级事件：只发给目标 sid 的活跃流，不广播给同根其它会话。
            writeToSessions(store, evt, [sid])
            return sendJson(res, 200, { ok: true, sessionId: sid, projectRoots: [...(store.subscriptions.get(sid) || [])] })
          }
        }

        // GET /snapshot —— ⟳ 兜底强制重拉快照（只读项目 state.json 刷新内存，不写盘）
        if (req.method === 'GET' && p === '/api/weave/snapshot') {
          const rootInput = url.searchParams.get('projectRoot')
          const sid = String(url.searchParams.get('session') || '').trim()
          if (!rootInput && !sid) return sendJson(res, 400, { ok: false, error: { code: 'INVALID_INPUT', message: 'projectRoot 或 session 必填' } })
          const roots = rootInput ? [rootInput] : [...(store.subscriptions.get(sid) || [])]
          for (const r of roots) {
            const e = hostCwdGuard(r)
            if (e) return sendJson(res, 400, { ok: false, error: e })
            const root = resolveAllowedRoot(r)
            if (!store.projects.has(root)) return sendJson(res, 400, { ok: false, error: { code: 'PANEL_NOT_BOUND', message: `工程根未绑定：${root}`, details: { projectRoot: root } } })
            await refreshFromProject(store, gate, root)
          }
          const cards = rootInput
            ? [cardOf(store, resolveAllowedRoot(rootInput))]
            : snapshotOf(store, sid).cards
          return sendJson(res, 200, { ok: true, cards, at: Date.now() })
        }

        // GET /workspace —— 仅 workspaceRegistry 候选项提示，不自动绑定、不注入阶段数字
        if (req.method === 'GET' && p === '/api/weave/workspace') {
          const sid = String(url.searchParams.get('session') || '').trim()
          let workspace = null
          try {
            const registry = typeof ctx.get === 'function' ? ctx.get('workspaceRegistry') : null
            for (const w of (registry?.list?.() || [])) {
              if ((w?.sessionIds || []).some((x) => String(x) === sid)) {
                workspace = { path: String(w.path || ''), title: String(w.title || '') }
                break
              }
            }
          } catch { /* 注册表不可用 → 返回空提示，不崩 */ }
          return sendJson(res, 200, { ok: true, session: sid, workspace })
        }

        // POST /action —— 写分支过前置门
        if (req.method === 'POST' && p === '/api/weave/action') {
          const body = await readBody(req)
          if (body.__tooLarge) return tooLargeResponse(res)
          if (body.__invalidJson) return sendJson(res, 400, { ok: false, error: { code: 'INVALID_JSON', message: '请求体须为合法 JSON 对象' } })
          const result = await runAction(body)
          return sendJson(res, result.ok ? 200 : errorStatus(result.error?.code), result)
        }

        return sendJson(res, 404, { ok: false, error: `unknown ${req.method} ${p}` })
      } catch (e) {
        if (res.headersSent) return
        return sendJson(res, 500, { ok: false, error: String(e?.message ?? e) })
      }
    },
  }), 'weave: /api/weave 路由')

  /** 供外部查询状态文件是否存在（只读，不创建）。 */
  return { stateFileExists: (root) => backendExists(root, statePathOf(root)), pendingConfirmOf, recordedDecisionsOf }
}
