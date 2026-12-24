/**
 * panel-hooks.js —— 双 hook 薄适配（CONTRACT §6）。
 * tools/post-execute（主，waterfall 必须 return next()）+ tools/result（兜底，emit）；
 * 均幂等调用 refreshFromProject(root)：摘要变化才 append 事件并广播，失败只记内存告警。
 */
import { resolveAllowedRoot } from './gate-service.js'
import { refreshFromProject, warn } from './panel-store.js'
import { STAGE_WRITE_MODES, MEMORY_WRITE_ACTIONS, ARTIFACT_WRITE_ACTIONS, METRICS_WRITE_ACTIONS } from './write-modes.js'

/** 判定 hook 事件是否来自成功写口（只读/失败/未绑定不触发广播）。 */
function watchedSuccess(exec, result) {
  if (!exec || !result || result.isError !== false || result.value?.ok === false) return null
  const name = String(exec.name ?? '')
  const args = exec.arguments || {}
  let root
  try { root = resolveAllowedRoot(args.projectRoot) } catch { return null }
  if (!root) return null
  let hit = false
  if (name === 'ec_stage') hit = STAGE_WRITE_MODES.has(args.mode ?? 'query')
  else if (name === 'ec_artifact') hit = ARTIFACT_WRITE_ACTIONS.has(args.action)
  else if (name === 'ec_memory') hit = MEMORY_WRITE_ACTIONS.has(args.action)
  else if (name === 'ec_gate_metrics') hit = METRICS_WRITE_ACTIONS.has(args.action)
  else if (name === 'ec_panel_bind') hit = true
  return hit ? root : null
}

/**
 * 注册双 hook 幂等广播。
 * @param {object} ctx Cordis Context（需 on 方法）
 * @param {{store: object, gate: object}} deps 注入的内存投影与门服务
 * @returns {void}
 */
export function registerPanelHooks(ctx, { store, gate }) {
  if (!ctx || typeof ctx.on !== 'function') return

  /** 以 callId 去重调度异步重读；不阻塞 waterfall 与工具原结果。 */
  const schedule = (exec, result) => {
    const root = watchedSuccess(exec, result)
    if (!root) return
    if (exec.signal?.aborted) return
    // 无 callId 时以 root 合并进行中的刷新，避免 post-execute 与 tools/result 双 hook 并发触发重复广播。
    const key = exec.callId ? `call:${exec.callId}` : `auto:${root}`
    if (store.callIds.has(key)) return
    const promise = Promise.resolve()
      .then(() => refreshFromProject(store, gate, root))
      .catch((e) => warn(store, `hook 重读异常(${root})：${e?.message ?? e}`))
    store.callIds.set(key, promise)
    promise.finally(() => {
      if (store.callIds.get(key) === promise) store.callIds.delete(key)
    })
  }

  // 主 hook：waterfall，必须原样返回 next() 的 decision，不改工具结果。
  ctx.on('tools/post-execute', async (exec, result, next) => {
    const decision = await next()
    try { schedule(exec, result) } catch (e) { warn(store, `post-execute 调度失败：${e?.message ?? e}`) }
    return decision
  })

  // 兜底 hook：emit，监听失败被宿主隔离；与 post-execute 通过 callId + 内容摘要双重幂等。
  ctx.on('tools/result', (exec, result) => {
    try { schedule(exec, result) } catch (e) { warn(store, `tools/result 调度失败：${e?.message ?? e}`) }
  })
}
