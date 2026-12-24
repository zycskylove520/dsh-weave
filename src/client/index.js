/**
 * client.js —— @local/dsh-weave 的 Client 半（由 package.json dsh.client 自动挂载）。
 * 由 window.__ModuleLoader__.load 懒注册：main keyed 面板、conversation.view 会话 tab、空占位槽与 shell.overlay 拍板卡。
 * React 从 require('react') 取；样式只用 --dsw-alias-* theme token；数据只经按 sessionId 的 SSE 订阅与同源 HTTP 动作。
 * 真相源为 <projectRoot>/.ec-state/state.json，宿主侧零 .ec-state 落盘；面板不主动读 state.json、
 * 不按根猜根，首帧 snapshot 与后续 state/display/subscribed 事件由宿主内存投影 + hook 广播推送。
 * 文案走 DSH 自带系统插件 @deepseek-ai/dsh-client-locale 的命名空间字典（zh/en），切语言无需 reload。
 */
window.__ModuleLoader__.load({
  id: '@local/dsh-weave',

  /**
   * Client 懒工厂（无副作用）；React 与 locale 都从浏览器模块表取，禁止自带。
   * @param {(name: string) => any} require 浏览器模块表
   */
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useState, useCallback, useSyncExternalStore } = React

    // 本插件的命名空间字典（平铺点分键，与 locale/zh.json、locale/en.json 展平后逐键一致）。
    const NS = '@local/dsh-weave'
    const DICT = {
      zh: {
        'meta.title': '一语织物',
        'meta.description': '吩咐一声，八岗分工织成交付。前台接令、主控统筹六岗协作，阶段门拍板留痕，交接物与工程记忆自动沉淀，交付有据可查。',
        'meta.detail': 'docs/DETAIL.md',
        'panel.title': '织造',
        'panel.stage': '阶段',
        'panel.gates': '阶段门',
        'panel.gatePassed': '已通过',
        'panel.gatePending': '未通过',
        'panel.nextRole': '下一岗位',
        'panel.blockedBy': '阻塞',
        'panel.missingArtifacts': '缺失交接物',
        'panel.handoffs': '交接物清单',
        'panel.plan': '计划',
        'panel.pipeline': '岗位流水线',
        'panel.refresh': '重拉快照',
        'panel.subscribeRoot': '订阅工程根',
        'panel.unsubscribeRoot': '取消订阅',
        'panel.subscriptions': '本会话订阅',
        'panel.subscribeHint': '仅影响本会话（{sid}）；先确认项目根，再以 ec_panel_bind 绑定并由 ⌖ 订阅',
        'panel.subscribePlaceholder': '本机路径或 @别名:/远端路径',
        'panel.workspaceCandidate': '工作区候选根',
        'panel.noSubscription': '本会话尚未订阅工程根，点 ⌖ 订阅或调用 ec_panel_bind',
        'panel.snapshot': '快照',
        'panel.loading': '加载中…',
        'panel.readFailed': '状态读取失败',
        'panel.notBound': '宿主内存尚未绑定该工程根，请重新绑定',
        'panel.none': '无',
        'panel.compliance': '门合规判定',
        'panel.compliancePass': '通过',
        'panel.complianceFail': '未通过',
        'panel.decisionBasis': '主控拍板依据',
        'panel.memoryUpdated': '记忆已更新',
        'panel.authority': '拍板方',
        'openPanel': '织造面板',
        'confirm.title': '主控拍板',
        'confirm.notice': '默认由主控代行拍板并落盘依据；此处仅展示状态，不弹人工确认卡。',
        'confirm.approve': '确认',
        'confirm.reject': '退回',
        'confirm.goNoGo': '发布 go / no-go',
        'roles.frontDesk': '前台',
        'roles.controller': '主控',
        'roles.product': '产品',
        'roles.architect': '架构',
        'roles.developer': '研发',
        'roles.developerParallel': '研发 ×{n}（并行）',
        'panel.parallelHint': '并行 {n} 单元',
        'roles.tester': '测试',
        'roles.reviewer': '评审',
        'roles.ops': '运维',
      },
      en: {
        'meta.title': 'Weave',
        'meta.description': 'Speak once, eight roles weave the delivery. The front desk takes your request, the controller coordinates six specialist roles, gate decisions are recorded, and handoffs plus project memory keep every delivery traceable.',
        'meta.detail': 'docs/DETAIL.md',
        'panel.title': 'Loom',
        'panel.stage': 'Stage',
        'panel.gates': 'Stage gates',
        'panel.gatePassed': 'Passed',
        'panel.gatePending': 'Pending',
        'panel.nextRole': 'Next role',
        'panel.blockedBy': 'blocked by',
        'panel.missingArtifacts': 'Missing handoffs',
        'panel.handoffs': 'Handoffs',
        'panel.plan': 'Plan',
        'panel.pipeline': 'Role pipeline',
        'panel.refresh': 'Reload snapshot',
        'panel.subscribeRoot': 'Subscribe project root',
        'panel.unsubscribeRoot': 'Unsubscribe',
        'panel.subscriptions': 'This session subscriptions',
        'panel.subscribeHint': 'Applies only to this session ({sid}); confirm a root first, bind with ec_panel_bind, then subscribe with ⌖',
        'panel.subscribePlaceholder': 'Local path or @alias:/remote/path',
        'panel.workspaceCandidate': 'Workspace candidate root',
        'panel.noSubscription': 'No project root subscribed in this session; click ⌖ or call ec_panel_bind',
        'panel.snapshot': 'Snapshot',
        'panel.loading': 'Loading…',
        'panel.readFailed': 'Failed to read state',
        'panel.notBound': 'Project root is not bound in host memory; please bind again',
        'panel.none': 'none',
        'panel.compliance': 'Gate compliance',
        'panel.compliancePass': 'Passed',
        'panel.complianceFail': 'Not passed',
        'panel.decisionBasis': 'Recorded decision basis',
        'panel.memoryUpdated': 'Memory updated',
        'panel.authority': 'Decided by',
        'openPanel': 'Loom panel',
        'confirm.title': 'Controller decision',
        'confirm.notice': 'Controller decides with a recorded basis by default; no human confirmation card.',
        'confirm.approve': 'Confirm',
        'confirm.reject': 'Send back',
        'confirm.goNoGo': 'Go / no-go',
        'roles.frontDesk': 'Front Desk',
        'roles.controller': 'Controller',
        'roles.product': 'Product',
        'roles.architect': 'Architect',
        'roles.developer': 'Developer',
        'roles.developerParallel': 'Developer ×{n} (parallel)',
        'panel.parallelHint': '{n} units in parallel',
        'roles.tester': 'Tester',
        'roles.reviewer': 'Reviewer',
        'roles.ops': 'Operations',
      },
    }

    const ROLE_TIERS = ['front-desk', 'controller']
    const ROLE_KEYS = ['product', 'architect', 'developer', 'tester', 'reviewer', 'ops']
    const GATES = ['G1', 'G2', 'G3']
    // 交接物 → 岗位（与 gate-service.ARTIFACT_TO_ROLE 一致；progress 属研发接力，单列）。
    const ROLE_ARTIFACTS = {
      product: ['prd'],
      architect: ['adr', 'contract'],
      developer: ['plan', 'progress'],
      tester: ['testReport'],
      reviewer: ['brief', 'findings'],
      ops: ['release'],
    }

    // 语义色 token：优先宿主 alias 主题色，缺时用 color-mix 混出玻璃质感，跟着主题走。
    const ACCENT = 'var(--dsw-alias-brand-primary, var(--dsw-alias-brand-primary, #2563eb))'
    const TRACK = 'var(--dsw-alias-border-l1, rgba(136,136,136,.35))'
    const CYAN = 'var(--dsw-alias-brand-primary, #0891b2)'

    // 一次性注入 keyframes（内联 style 写不了动画；用唯一 id 防重复）。
    // 无 document 的环境（测试/SSR）安全跳过。
    let stylesInjected = false
    function ensureStyles() {
      if (stylesInjected || typeof document === 'undefined' || !document.head) return
      stylesInjected = true
      const id = 'dsh-weave-ui-styles'
      if (document.getElementById(id)) return
      const style = document.createElement('style')
      style.id = id
      style.textContent = [
        '@keyframes ec-rise{from{opacity:0;transform:translateY(8px)}to{opacity:1;transform:none}}',
        '@keyframes ec-pop{0%{transform:scale(.5);opacity:0}70%{transform:scale(1.15)}100%{transform:scale(1);opacity:1}}',
        '@keyframes ec-flow{to{background-position:24px 0}}',
        '@keyframes ec-pulse{0%,100%{box-shadow:0 0 0 0 color-mix(in srgb, ' + ACCENT + ' 55%, transparent)}60%{box-shadow:0 0 0 7px color-mix(in srgb, ' + ACCENT + ' 0%, transparent)}}',
        '@keyframes ec-float{0%,100%{transform:translate3d(0,0,0)}50%{transform:translate3d(12px,-9px,0)}}',
        '@keyframes ec-sweep{0%{background-position:200% 0}100%{background-position:-200% 0}}',
        '@keyframes ec-pop-pulse{0%{transform:scale(.5);opacity:0}70%{transform:scale(1.15)}100%{transform:scale(1);opacity:1}}',
        // 卡片大范围极光横扫（纯 background-position 动画，任何 Chromium 都支持；不用 @property/mask）
        '@keyframes ec-aurora{0%{background-position:-160% 0}100%{background-position:260% 0}}',
        '.ec-rise{animation:ec-rise .45s cubic-bezier(.2,.8,.2,1) both}',
        '.ec-pop{animation:ec-pop .5s cubic-bezier(.2,.9,.3,1.3) both}',
        '.ec-flow{background-size:24px 100%;animation:ec-flow 1s linear infinite}',
        // 卡片极光带：一条斜向高光从左扫到右，盖在卡片上（宽 60%，逐渐淡出）
        '.ec-card::before{content:"";position:absolute;inset:0;border-radius:16px;pointer-events:none;'
          + 'background:linear-gradient(115deg,transparent 35%,color-mix(in srgb, ' + CYAN + ' 18%, transparent) 48%,'
          + 'color-mix(in srgb, ' + ACCENT + ' 22%, transparent) 52%,transparent 65%);'
          + 'background-size:220% 100%;animation:ec-aurora 6s ease-in-out infinite;opacity:.55}',
        // 漂浮光斑（右上角，柔和 blur，不遮左侧阶段文字）
        '.ec-card::after{content:"";position:absolute;width:170px;height:170px;right:-45px;top:-75px;border-radius:50%;'
          + 'background:radial-gradient(circle,color-mix(in srgb, ' + ACCENT + ' 24%, transparent),transparent 70%);'
          + 'filter:blur(10px);animation:ec-float 11s ease-in-out infinite;pointer-events:none}',
        // 激活/分叉节点的脉冲光环（先弹入再持续脉冲）
        '.ec-pop-pulse{animation:ec-pop .5s cubic-bezier(.2,.9,.3,1.3) both,ec-pulse 2s ease-out .5s infinite}',
        // 通过门药丸的扫光
        '.ec-sweep{background-size:200% 100%;animation:ec-sweep 3.2s linear infinite}',
        '@media(prefers-reduced-motion:reduce){.ec-rise,.ec-pop,.ec-flow,.ec-card::before,.ec-card::after,.ec-pop-pulse,.ec-sweep{animation:none!important}}',
      ].join('')
      document.head.appendChild(style)
    }

    // locale seat：apply 里注入；组件通过 useT() 订阅 revision，语言切换即时重渲染。
    // 稳定的 noop 后备，保证 hook 无条件调用（符合 hooks 规则），locale 缺失时退化为 zh 字典。
    const NOOP_SUBSCRIBE = () => () => {}
    const FALLBACK_SNAPSHOT = Object.freeze({ active: 'zh', revision: 0 })
    const fallbackSnapshot = () => FALLBACK_SNAPSHOT
    const fallbackTranslate = (k) => (DICT.zh[k] ?? k)
    let localeSeat = null // { subscribe, getSnapshot, translate }
    const tr = (k) => (localeSeat?.translate ?? fallbackTranslate)(k)

    /**
     * 翻译 hook：用 useSyncExternalStore 订阅 LocaleFace revision；返回稳定的 t(key)。
     * hook 始终无条件调用；locale seat 缺失时用 noop 后备（zh 字典）。
     * @returns {(key: string) => string} 翻译函数
     */
    function useT() {
      const seat = localeSeat
      const subscribe = useCallback(seat?.subscribe ?? NOOP_SUBSCRIBE, [seat])
      const getSnap = useCallback(seat?.getSnapshot ?? fallbackSnapshot, [seat])
      if (typeof useSyncExternalStore === 'function') {
        useSyncExternalStore(subscribe, getSnap, getSnap)
      }
      return seat?.translate ?? fallbackTranslate
    }

    /** 统一 fetch JSON；失败不抛到渲染层，返回带 error 的对象。 */
    async function api(path, options) {
      try {
        const r = await fetch(path, options)
        return await r.json()
      } catch (e) {
        return { ok: false, error: { code: 'NETWORK', message: String(e?.message ?? e) } }
      }
    }

    /** 兼容字符串与对象两种错误体（宿主路由可能直接返回字符串）。 */
    const errorTextOf = (r, fallback) => (
      typeof r?.error === 'string' ? r.error : (r?.error?.message ?? fallback)
    )

    // 按 sessionId 的易失内存视图：同一会话的多个 slot 共享一条 EventSource 订阅；
    // 只反映宿主内存投影广播的 snapshot / state / display / subscribed 事件，不读 state.json、不猜根、不落盘。
    const sessionViews = new Map()
    const VIEW_CLOSE_DELAY_MS = 2000
    const viewOf = (sid) => {
      if (typeof sid !== 'string' || !sid.trim()) return null
      const s = sid.trim()
      let view = sessionViews.get(s)
      if (!view) {
        view = {
          session: s,
          cards: [],
          subscribedRoots: [],
          workspaceHint: null,
          workspaceLoaded: false,
          loading: true,
          error: null,
          version: 0,
          subscribers: new Set(),
          es: null,
          closeTimer: null,
        }
        sessionViews.set(s, view)
      }
      return view
    }
    /** 立即关闭该会话的 EventSource 并从内存视图表删除（会话销毁时调用）。 */
    function closeView(sid, view) {
      if (view.closeTimer) { clearTimeout(view.closeTimer); view.closeTimer = null }
      if (view.es) {
        try { view.es.close() } catch { /* 忽略已关闭流 */ }
        view.es = null
      }
      if (sessionViews.get(sid) === view) sessionViews.delete(sid)
    }
    /** 最后订阅者退订后延迟关闭，避免 slot 切换瞬间的断连重连抖动。 */
    function scheduleViewClose(sid, view) {
      if (view.closeTimer) return
      view.closeTimer = setTimeout(() => {
        view.closeTimer = null
        if (view.subscribers.size === 0) closeView(sid, view)
      }, VIEW_CLOSE_DELAY_MS)
    }
    const emitView = (view) => {
      // React 19 useSyncExternalStore 用 Object.is 比较 snapshot；可变 view 必须靠单调 version 触发重渲染。
      view.version++
      for (const fn of [...view.subscribers]) {
        try { fn() } catch { /* 单个订阅者失败不影响其它 */ }
      }
    }

    /** GET /workspace 仅取 ⌖ 一键订阅的候选项提示，不自动绑定、不注入阶段数字。 */
    async function loadWorkspaceHint(view) {
      if (view.workspaceLoaded) return
      const r = await api(`/api/weave/workspace?session=${encodeURIComponent(view.session)}`)
      if (sessionViews.get(view.session) !== view) return
      if (r?.ok === false) {
        view.error = errorTextOf(r, tr('panel.readFailed'))
        emitView(view)
        return
      }
      view.workspaceLoaded = true
      view.workspaceHint = r.workspace ?? null
      emitView(view)
    }

    /** ⟳ 兜底：强制重拉该会话快照（同源 GET /snapshot，不改流程状态、不写盘）。 */
    async function refreshSnapshot(view) {
      const r = await api(`/api/weave/snapshot?session=${encodeURIComponent(view.session)}`)
      if (sessionViews.get(view.session) !== view) return r
      if (r?.ok === false) {
        view.error = errorTextOf(r, tr('panel.readFailed'))
        emitView(view)
        return r
      }
      view.cards = Array.isArray(r.cards) ? r.cards : []
      view.subscribedRoots = view.cards.map((c) => c.projectRoot)
      view.loading = false
      view.error = null
      emitView(view)
      return r
    }

    /** 解析 SSE 帧 data；坏帧静默忽略，不打断事件流。 */
    const parseFrame = (e) => {
      try { return JSON.parse(e?.data) } catch { return null }
    }

    const STAGE_ROLE = {
      requirements: 'product', design: 'architect', coding: 'developer',
      testing: 'tester', review: 'reviewer', delivery: 'ops', release: null,
    }

    /** 由 state.plan 派生形态 B 判定（与 panel-projection.deriveMode 同口径）。 */
    function deriveModeOf(state) {
      const units = Array.isArray(state?.plan) ? state.plan : []
      if (units.length < 2) return 'A'
      const seen = new Set()
      for (const u of units) {
        for (const f of u.ownerFiles || []) {
          if (seen.has(f)) return 'A'
          seen.add(f)
        }
      }
      return seen.size > 0 ? 'B' : 'A'
    }

    /** 增量 state 事件重算 cardOf 派生字段（避免面板下一岗位/确认卡陈旧，无需 ⟳）。 */
    function deriveCardFields(state) {
      const s = state || {}
      const artifacts = s.artifacts || {}
      const gates = s.gates || {}
      const by = s.gateAuthority ?? 'controller'
      let pendingConfirm = null
      if (artifacts.prd && !gates.G1?.passed) pendingConfirm = { gate: 'G1', by, needsBasis: true }
      else if (artifacts.adr && artifacts.contract && !gates.G2?.passed) pendingConfirm = { gate: 'G2', by, needsBasis: true }
      else if (!s.releaseDecision
        && (s.stage === 'delivery' || (artifacts.brief && artifacts.findings) || artifacts.release)) {
        pendingConfirm = { gate: 'go-no-go', by, needsBasis: by === 'controller' }
      }
      const mode = deriveModeOf(s)
      return {
        nextRole: STAGE_ROLE[s.stage] ?? null,
        mode,
        parallelRoles: mode === 'B' ? (Array.isArray(s.plan) ? s.plan.map((u) => u.id) : []) : [],
        pendingConfirm,
        recordedDecisions: Object.entries(s.decisionBasis || {})
          .filter(([, basis]) => typeof basis === 'string' && basis.trim())
          .map(([gate, basis]) => ({ gate, basis, by })),
        gateCompliance: s.gateCompliance ?? null,
      }
    }

    /** 重连 onopen 用内存订阅意图重建宿主的会话↔工程根订阅（不落盘，保持 AC-12 断连清理语义）。 */
    async function restoreSubscriptions(view) {
      const roots = (Array.isArray(view.subscribedRoots) ? view.subscribedRoots : [])
        .filter((r) => typeof r === 'string' && r.trim())
      if (!roots.length) return
      const r = await api('/api/weave/subscriptions', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ sessionId: view.session, action: 'set', projectRoots: roots }),
      })
      if (sessionViews.get(view.session) !== view) return
      if (r?.ok === false) {
        view.error = errorTextOf(r, tr('panel.readFailed'))
        emitView(view)
      }
    }

    /**
     * 建立按 sessionId 的 SSE 订阅：首帧 snapshot 渲染多卡，后续事件增量刷新。
     * 断线由浏览器 EventSource 自动携带 Last-Event-ID 重连，宿主按内存 ring buffer 补发或全量重同步。
     */
    function connect(view) {
      if (view.es || typeof EventSource === 'undefined') return
      if (view.closeTimer) { clearTimeout(view.closeTimer); view.closeTimer = null }
      const es = new EventSource('/api/weave/stream?session=' + encodeURIComponent(view.session))
      view.es = es
      es.onopen = () => {
        if (sessionViews.get(view.session) !== view) return
        view.error = null
        view.loading = false
        emitView(view)
        restoreSubscriptions(view)
      }
      es.onerror = () => {
        if (sessionViews.get(view.session) !== view) return
        // 浏览器 EventSource 自动带 Last-Event-ID 重连；这里只展示非阻塞提示，不主动轮询。
        view.error = tr('panel.readFailed')
        emitView(view)
      }
      es.addEventListener('snapshot', (e) => {
        const d = parseFrame(e)
        if (!d || d.type !== 'snapshot' || !d.session || d.session !== view.session) return
        if (sessionViews.get(view.session) !== view) return
        view.cards = Array.isArray(d.cards) ? d.cards : []
        view.subscribedRoots = view.cards.map((c) => c.projectRoot)
        view.loading = false
        view.error = null
        emitView(view)
      })
      es.addEventListener('state', (e) => {
        const d = parseFrame(e)
        if (!d || d.type !== 'state' || !d.projectRoot || (d.session && d.session !== view.session)) return
        if (sessionViews.get(view.session) !== view) return
        const idx = view.cards.findIndex((c) => c.projectRoot === d.projectRoot)
        if (idx < 0) return // 不属于本会话订阅根的状态事件直接忽略，避免跨会话串台
        view.cards[idx] = d.card
          ? { ...view.cards[idx], ...d.card }
          : { ...view.cards[idx], state: d.state, ...deriveCardFields(d.state) }
        emitView(view)
      })
      es.addEventListener('display', (e) => {
        const d = parseFrame(e)
        if (!d || d.type !== 'display' || !d.projectRoot || (d.session && d.session !== view.session)) return
        if (sessionViews.get(view.session) !== view) return
        let hit = false
        view.cards = view.cards.map((c) => {
          if (c.projectRoot !== d.projectRoot) return c
          hit = true
          return { ...c, display: d.display }
        })
        if (hit) emitView(view)
      })
      es.addEventListener('subscribed', (e) => {
        const d = parseFrame(e)
        if (!d || d.type !== 'subscribed' || !d.session || d.session !== view.session || !Array.isArray(d.projectRoots)) return
        if (sessionViews.get(view.session) !== view) return
        view.subscribedRoots = d.projectRoots
        view.cards = view.cards.filter((c) => d.projectRoots.includes(c.projectRoot))
        emitView(view)
        refreshSnapshot(view)
      })
    }

    /** 订阅某会话视图；最后订阅者退订后延迟关闭 EventSource，延迟内重订取消关闭。 */
    function subscribeView(sid, fn) {
      const view = viewOf(sid)
      if (!view) return () => {}
      if (view.closeTimer) { clearTimeout(view.closeTimer); view.closeTimer = null }
      view.subscribers.add(fn)
      connect(view)
      loadWorkspaceHint(view)
      return () => {
        view.subscribers.delete(fn)
        if (view.subscribers.size === 0) scheduleViewClose(sid, view)
      }
    }

    /** 用 useSyncExternalStore 订阅 view.version（数字），保证 React 19 Object.is 比较能触发重渲染。 */
    function useSessionView(sid) {
      const view = viewOf(sid)
      const subscribe = useCallback((fn) => subscribeView(sid, fn), [sid])
      const getSnapshot = useCallback(() => view?.version ?? 0, [view])
      useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
      return view
    }

    // 无 useSessions 标准 hook 时的稳定后备（仅用于测试/降级环境）。
    const NO_SESSIONS_HOOK = () => undefined

    /**
     * 解析活跃 sessionId：优先显式 props；否则经 DSH 会话级标准 hook useSessions
     * 取 mainView 保留数 > 0 的会话（与 dsh-client-ui-layout / cordis 同口径），绝不猜宿主 cwd。
     * @param {object} props DSH slot props
     * @returns {string|null} 解析出的 sessionId
     */
    function useActiveSessionId(props) {
      const explicit = typeof props?.sessionId === 'string' && props.sessionId.trim()
        ? props.sessionId.trim()
        : null
      const useSessions = typeof props?.useSessions === 'function' ? props.useSessions : NO_SESSIONS_HOOK
      const active = useSessions((state) => {
        const byId = state?.byId
        if (!byId || typeof byId !== 'object') return undefined
        return Object.values(byId).find((s) => (s?.retainedBy?.mainView ?? 0) > 0)?.id
      })
      return explicit ?? (typeof active === 'string' && active.trim() ? active.trim() : null)
    }

    /** ⌖ 订阅/取消订阅工程根：POST /api/weave/subscriptions 只改内存级 sessionId↔[projectRoot]，随后重拉快照渲染。 */
    async function postSubscription(view, action, projectRoot) {
      const r = await api('/api/weave/subscriptions', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ sessionId: view.session, action, projectRoot }),
      })
      if (r?.ok === false) {
        view.error = errorTextOf(r, tr('panel.readFailed'))
        emitView(view)
        return r
      }
      if (sessionViews.get(view.session) !== view) return r
      if (Array.isArray(r.projectRoots)) view.subscribedRoots = r.projectRoots
      await refreshSnapshot(view)
      return r
    }

    // 全部配色走 --dsw-alias-* theme token（fallback 仅为 token 缺失时的中性色），跟随主题。
    const panelStyle = {
      padding: '18px 20px',
      color: 'var(--dsw-alias-label-primary, inherit)',
      background: 'var(--dsw-alias-bg-layer-1, transparent)',
      fontFamily: 'var(--dsw-alias-font-sans, inherit)',
      fontSize: '13px', lineHeight: 1.5,
    }
    const cardStyle = {
      position: 'relative', overflow: 'hidden',
      padding: '18px 20px',
      border: '1px solid var(--dsw-alias-border-l1, rgba(127,127,127,.28))',
      borderRadius: '16px',
      // 大卡打底也用半透明层，让下层分区卡更贴合 dsh-context 的层叠质感
      background:
        `radial-gradient(circle at 6% 0%, color-mix(in srgb, ${ACCENT} 10%, transparent), transparent 46%),`
        + `radial-gradient(circle at 100% 100%, color-mix(in srgb, ${CYAN} 8%, transparent), transparent 42%),`
        + 'var(--dsw-alias-bg-layer-1, rgba(127,127,127,.10))',
      color: 'var(--dsw-alias-label-primary, inherit)',
      boxShadow: `0 8px 30px rgba(127,127,127,.08), inset 0 1px 0 var(--dsw-alias-border-l1, rgba(127,127,127,.16))`,
      fontFamily: 'var(--dsw-alias-font-sans, inherit)',
    }
    const headStyle = {
      display: 'flex', alignItems: 'center', justifyContent: 'space-between',
      gap: '10px', marginBottom: '16px',
    }
    const titleStyle = {
      margin: 0, fontSize: '16px', fontWeight: 700, letterSpacing: '.3px',
      display: 'flex', alignItems: 'center', gap: '8px',
    }
    const iconDotStyle = {
      display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
      width: '28px', height: '28px', borderRadius: '9px',
      background: `linear-gradient(135deg, color-mix(in srgb, ${ACCENT} 30%, transparent), color-mix(in srgb, ${CYAN} 18%, transparent))`,
      color: ACCENT, fontSize: '15px',
      boxShadow: `0 0 0 1px color-mix(in srgb, ${ACCENT} 28%, transparent), 0 2px 10px color-mix(in srgb, ${ACCENT} 20%, transparent)`,
    }
    const iconBtnStyle = {
      width: '28px', height: '28px', padding: 0,
      border: '1px solid var(--dsw-alias-border-l1, rgba(127,127,127,.34))',
      borderRadius: '8px', background: 'transparent',
      color: 'var(--dsw-alias-label-secondary, var(--dsw-alias-label-primary, inherit))',
      fontSize: '15px', cursor: 'pointer', transition: 'transform .15s, opacity .15s',
    }
    const heroStyle = {
      display: 'flex', gap: '10px', marginBottom: '4px',
      padding: '14px 16px', borderRadius: '12px',
      // 更亮一层的玻璃卡（layer-2），浮在大卡之上
      background: 'var(--dsw-alias-bg-layer-2, rgba(127,127,127,.16))',
      border: '1px solid var(--dsw-alias-border-l1, rgba(127,127,127,.28))',
      boxShadow: '0 3px 14px rgba(127,127,127,.08), inset 0 1px 0 rgba(127,127,127,.12)',
    }
    const heroCellStyle = { flex: 1, minWidth: 0 }
    const heroLabelStyle = {
      fontSize: '11px', opacity: .6, textTransform: 'uppercase',
      letterSpacing: '.6px', marginBottom: '6px',
    }
    const badgeStyle = {
      display: 'inline-block', padding: '4px 12px', borderRadius: '999px',
      background: `linear-gradient(120deg, color-mix(in srgb, ${ACCENT} 16%, transparent), color-mix(in srgb, ${CYAN} 10%, transparent))`,
      color: ACCENT,
      border: `1px solid color-mix(in srgb, ${ACCENT} 32%, transparent)`,
      fontSize: '12px', fontWeight: 700,
      boxShadow: `inset 0 1px 0 color-mix(in srgb, ${ACCENT} 20%, transparent)`,
    }
    // 阶段值：静态不闪烁，用前景主色保证清晰可读（不依赖可能偏暗的 accent）
    const stageBadgeStyle = {
      display: 'inline-block', padding: '5px 13px', borderRadius: '999px',
      background: `linear-gradient(120deg, color-mix(in srgb, ${ACCENT} 22%, transparent), color-mix(in srgb, ${CYAN} 14%, transparent))`,
      color: 'var(--dsw-alias-label-primary, inherit)',
      border: `1px solid color-mix(in srgb, ${ACCENT} 40%, transparent)`,
      fontSize: '14px', fontWeight: 700, letterSpacing: '.2px',
      boxShadow: `inset 0 1px 0 color-mix(in srgb, ${ACCENT} 20%, transparent)`,
    }
    const nextRoleTextStyle = { fontSize: '14px', fontWeight: 600 }
    const blockedStyle = { fontSize: '11px', opacity: .7, marginTop: '3px' }
    // 分区小卡：半透明分层底色（dsh-context 的 layer-1/2 打法），深色下即一层层黑色玻璃卡
    const sectionStyle = {
      marginTop: '12px', padding: '12px 14px', borderRadius: '12px',
        background: 'var(--dsw-alias-bg-layer-1, rgba(127,127,127,.12))',
        border: '1px solid var(--dsw-alias-border-l1, rgba(127,127,127,.22))',
        boxShadow: 'inset 0 1px 0 var(--dsw-alias-border-l1, rgba(127,127,127,.12)), 0 2px 10px rgba(127,127,127,.06)',
    }
    const sectionTitleStyle = {
      fontSize: '11px', opacity: .6, textTransform: 'uppercase',
      letterSpacing: '.6px', marginBottom: '9px',
    }
    const gateRowStyle = { display: 'flex', gap: '8px', flexWrap: 'wrap' }
    const gateOnStyle = {
      padding: '5px 13px', borderRadius: '999px', fontSize: '12px', fontWeight: 700,
      background: `linear-gradient(120deg, color-mix(in srgb, ${ACCENT} 26%, transparent), color-mix(in srgb, ${CYAN} 14%, transparent))`,
      color: ACCENT,
      border: `1px solid color-mix(in srgb, ${ACCENT} 45%, transparent)`,
      boxShadow: `0 2px 10px color-mix(in srgb, ${ACCENT} 22%, transparent)`,
    }
    const gateOffStyle = {
      padding: '5px 12px', borderRadius: '999px', fontSize: '12px',
      background: 'transparent', opacity: .65,
      border: '1px solid var(--dsw-alias-border-l1, rgba(127,127,127,.34))',
    }
    const stepRowStyle = { display: 'flex', alignItems: 'flex-start', width: '100%' }
    const stepItemStyle = {
      display: 'flex', flexDirection: 'column', alignItems: 'center',
      gap: '6px', minWidth: '48px', textAlign: 'center',
    }
    const stepDotBase = {
      display: 'flex', alignItems: 'center', justifyContent: 'center',
      width: '26px', height: '26px', borderRadius: '50%',
      fontSize: '12px', fontWeight: 700, boxSizing: 'border-box',
    }
    const stepDoneStyle = {
      ...stepDotBase,
      background: `linear-gradient(135deg, color-mix(in srgb, ${ACCENT} 32%, transparent), color-mix(in srgb, ${CYAN} 20%, transparent))`,
      color: ACCENT,
      border: `1px solid color-mix(in srgb, ${ACCENT} 50%, transparent)`,
      boxShadow: `0 0 12px color-mix(in srgb, ${ACCENT} 24%, transparent)`,
    }
    const stepActiveStyle = {
      ...stepDotBase,
      width: '30px', height: '30px',
      background: `radial-gradient(circle at 35% 30%, color-mix(in srgb, ${CYAN} 32%, transparent), color-mix(in srgb, ${ACCENT} 20%, transparent))`,
      color: ACCENT,
      border: `2px solid ${ACCENT}`,
      boxShadow: `0 0 0 4px color-mix(in srgb, ${ACCENT} 16%, transparent), 0 0 16px color-mix(in srgb, ${ACCENT} 50%, transparent)`,
    }
    const stepPendingStyle = {
      ...stepDotBase,
      background: 'transparent', opacity: .5,
      border: '1px solid var(--dsw-alias-border-l1, rgba(127,127,127,.34))',
    }
    const stepLabelBase = { fontSize: '11px', whiteSpace: 'nowrap', opacity: .6 }
    const stepLabelActive = { ...stepLabelBase, fontWeight: 700, opacity: 1, color: ACCENT }
    const connectorBase = { flex: 1, height: '2px', margin: '13px 4px 0', background: TRACK, opacity: .5, borderRadius: '2px' }
    const connectorDone = {
      ...connectorBase, opacity: 1,
      background: `linear-gradient(90deg, color-mix(in srgb, ${ACCENT} 70%, transparent), color-mix(in srgb, ${CYAN} 70%, transparent), color-mix(in srgb, ${ACCENT} 70%, transparent))`,
    }
    // 并行岗位：一个大节点下挂多个并行小节点（分叉），用竖线汇聚
    const forkWrapStyle = {
      display: 'flex', flexDirection: 'column', alignItems: 'center',
      gap: '5px', minWidth: '56px', textAlign: 'center',
    }
    const forkNodeStyle = {
      ...stepDotBase,
      width: '30px', height: '30px',
      background: `radial-gradient(circle at 35% 30%, color-mix(in srgb, ${CYAN} 32%, transparent), color-mix(in srgb, ${ACCENT} 20%, transparent))`,
      color: ACCENT,
      border: `2px solid ${ACCENT}`,
      boxShadow: `0 0 0 4px color-mix(in srgb, ${ACCENT} 16%, transparent), 0 0 16px color-mix(in srgb, ${ACCENT} 45%, transparent)`,
    }
    const forkBranchRowStyle = {
      display: 'flex', gap: '4px', justifyContent: 'center',
      paddingTop: '4px', borderTop: `1px dashed color-mix(in srgb, ${ACCENT} 45%, transparent)`,
      maxWidth: '84px', flexWrap: 'wrap',
    }
    const forkLeafStyle = {
      padding: '2px 6px', borderRadius: '6px', fontSize: '10px',
      fontFamily: 'var(--dsw-alias-font-mono, monospace)',
      background: `color-mix(in srgb, ${ACCENT} 18%, transparent)`,
      color: ACCENT,
      border: `1px solid color-mix(in srgb, ${ACCENT} 40%, transparent)`,
      whiteSpace: 'nowrap',
    }
    const artifactGridStyle = { display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: '8px' }
    const artifactGroupStyle = {
      padding: '9px 11px', borderRadius: '10px',
      background: 'var(--dsw-alias-bg-layer-2, rgba(127,127,127,.10))',
      border: '1px solid var(--dsw-alias-border-l1, rgba(127,127,127,.22))',
      boxShadow: 'inset 0 1px 0 rgba(127,127,127,.12)',
    }
    const artifactGroupHeadStyle = {
      display: 'flex', alignItems: 'center', justifyContent: 'space-between',
      fontSize: '11px', fontWeight: 700, marginBottom: '7px', opacity: .9,
    }
    const artifactCountStyle = { fontSize: '10px', opacity: .6, fontFamily: 'var(--dsw-alias-font-mono, monospace)' }
    const artifactItemsStyle = { display: 'flex', gap: '5px', flexWrap: 'wrap' }
    const artifactDoneStyle = {
      padding: '3px 8px', borderRadius: '6px', fontSize: '10px',
      fontFamily: 'var(--dsw-alias-font-mono, monospace)',
      background: `color-mix(in srgb, ${ACCENT} 20%, transparent)`,
      color: ACCENT,
      border: `1px solid color-mix(in srgb, ${ACCENT} 40%, transparent)`,
    }
    const artifactMissingStyle = {
      padding: '3px 8px', borderRadius: '6px', fontSize: '10px',
      fontFamily: 'var(--dsw-alias-font-mono, monospace)',
      background: 'transparent', opacity: .75,
      border: '1px dashed var(--dsw-alias-border-l1, rgba(127,127,127,.34))',
    }
    const planItemStyle = {
      display: 'flex', alignItems: 'center', gap: '8px',
      padding: '6px 0', borderBottom: '1px solid var(--dsw-alias-border-l1, rgba(127,127,127,.22))',
    }
    const mutedStyle = { opacity: .55 }
    const confirmTitleStyle = { fontSize: '15px', fontWeight: 700, marginBottom: '14px' }
    const confirmBtnBase = {
      padding: '7px 18px', borderRadius: '8px', fontSize: '13px', fontWeight: 600,
      cursor: 'pointer', transition: 'opacity .15s',
    }
    const confirmApproveStyle = {
      ...confirmBtnBase,
      background: `color-mix(in srgb, ${ACCENT} 18%, transparent)`,
      color: ACCENT,
      border: `1px solid color-mix(in srgb, ${ACCENT} 45%, transparent)`,
    }
    const confirmRejectStyle = {
      ...confirmBtnBase,
      background: 'transparent',
      color: 'var(--dsw-alias-label-primary, inherit)',
      border: '1px solid var(--dsw-alias-border-l1, rgba(127,127,127,.34))',
    }

    /**
     * 单张任务卡：只读一份 SnapshotCard（projectRoot + state + display）渲染阶段/三门/依据/PLAN/岗位树。
     * @param {{card: object, t: (key: string) => string}} props
     */
    function EcCard({ card, t }) {
      const state = card?.state ?? {}
      const display = card?.display ?? {}
      const stageName = state.stage ?? '-'
      const nextRole = state.nextRole ?? card?.nextRole ?? state.pipeline?.role ?? null
      const parallelRoles = Array.isArray(state.parallelRoles) ? state.parallelRoles
        : (Array.isArray(card?.parallelRoles) ? card.parallelRoles : [])
      const nextLabel = nextRole === 'developer' && parallelRoles.length > 0
        ? t('roles.developerParallel').replace('{n}', String(parallelRoles.length))
        : (nextRole ? t(`roles.${nextRole}`) : t('panel.none'))
      const blocked = state.blockedBy ?? card?.blockedBy

      // 阶段门药丸：过的亮、没过的暗
      const gatePills = h('div', { style: gateRowStyle }, GATES.map((g) => {
        const passed = Boolean(state.gates?.[g]?.passed)
        return h('span', {
          key: g,
          className: passed ? 'ec-sweep' : undefined,
          title: passed ? t('panel.gatePassed') : t('panel.gatePending'),
          style: passed ? gateOnStyle : gateOffStyle,
        }, `${g} ${passed ? '✓' : '○'}`)
      }))

      const compliance = state.gateCompliance ?? card?.gateCompliance
      const compliancePass = typeof compliance === 'boolean' ? compliance : Boolean(compliance?.passed)
      const compliancePill = h('span', {
        title: t('panel.compliance'),
        style: compliancePass ? gateOnStyle : gateOffStyle,
      }, `${t('panel.compliance')} ${compliancePass ? '✓' : '○'}`)
      const decisions = Array.isArray(state.recordedDecisions) ? state.recordedDecisions
        : (Array.isArray(card?.recordedDecisions) ? card.recordedDecisions : [])
      const basisLines = decisions.length
        ? h('div', { style: { marginTop: '8px', fontSize: '12px', color: 'var(--dsw-alias-label-secondary, #888)' } },
          decisions.map((d) => h('div', { key: d.gate }, `${d.gate}：${d.basis}`)))
        : null

      // 岗位流水线步骤条：以当前 nextRole 定位 active，已产出交接物的标 done。
      // 研发岗在形态 B（mode==='B' 且并行单元非空）时画成分叉节点：主节点下挂多个并行叶子。
      const mode = state.mode ?? card?.mode
      const modeB = mode === 'B' && nextRole === 'developer' && parallelRoles.length > 0
      const roleIdx = Math.max(0, ROLE_KEYS.indexOf(nextRole))
      const steps = []
      ROLE_KEYS.forEach((key, i) => {
        const handoff = state.pipeline?.handoffs?.[key]
        const isDone = Boolean(handoff) || (nextRole && i < roleIdx)
        const isActive = nextRole ? i === roleIdx : false
        const isFork = modeB && key === 'developer'
        const circleStyle = isActive ? stepActiveStyle : (isDone ? stepDoneStyle : stepPendingStyle)
        const idxLabel = isDone && !isActive ? '✓' : String(i + 1)
        if (isFork) {
          // 分叉节点：主圆点 + 下方并行单元叶子条
          steps.push(h('div', { key: key, style: forkWrapStyle },
            h('div', { className: 'ec-pop-pulse', style: forkNodeStyle }, '⚡'),
            h('div', { style: isActive ? stepLabelActive : stepLabelBase },
              t('roles.developerParallel').replace('{n}', String(parallelRoles.length))),
            h('div', { style: forkBranchRowStyle }, parallelRoles.map((u) =>
              h('span', { key: String(u), style: forkLeafStyle }, String(u)))),
          ))
        } else {
          steps.push(h('div', { key: key, style: stepItemStyle },
            h('div', { className: isActive ? 'ec-pop-pulse' : undefined, style: circleStyle }, idxLabel),
            h('div', { style: isActive ? stepLabelActive : stepLabelBase }, t(`roles.${key}`)),
          ))
        }
        if (i < ROLE_KEYS.length - 1) {
          const connDone = isDone && i + 1 < roleIdx
          steps.push(h('div', {
            key: `${key}-conn`,
            className: connDone ? 'ec-flow' : undefined,
            style: connDone ? connectorDone : connectorBase,
          }))
        }
      })

      // 交接物：按岗位分组的小卡，每项 ✓ 已交 / ○ 缺失（替代原来的平铺 chips）
      const artifacts = state.artifacts ?? {}
      const artifactCards = h('div', { style: artifactGridStyle }, ROLE_KEYS.map((role) => {
        const keys = ROLE_ARTIFACTS[role]
        const doneCount = keys.filter((k) => artifacts[k]).length
        return h('div', { key: role, style: artifactGroupStyle },
          h('div', { style: artifactGroupHeadStyle },
            h('span', null, t(`roles.${role}`)),
            h('span', { style: artifactCountStyle }, `${doneCount}/${keys.length}`),
          ),
          h('div', { style: artifactItemsStyle }, keys.map((k) => {
            const done = Boolean(artifacts[k])
            return h('span', {
              key: k, title: k,
              style: done ? artifactDoneStyle : artifactMissingStyle,
            }, `${done ? '✓' : '○'} ${k}`)
          })),
        )
      }))

      // 计划单元列表
      const plans = Array.isArray(state.plan) && state.plan.length
        ? h('div', null, state.plan.map((u) => h('div', { key: u.id, style: planItemStyle },
          h('span', { style: badgeStyle }, u.id),
          h('span', null, u.target ?? ''),
          h('span', { style: mutedStyle }, `[${u.status ?? '-'}]`),
        )))
        : h('span', { style: mutedStyle }, t('panel.none'))

      return h('div', { className: 'ec-card', style: cardStyle },
        h('div', { style: { ...headStyle, marginBottom: '10px' } },
          h('h4', { style: { ...titleStyle, fontSize: '13px', fontFamily: 'var(--dsw-alias-font-mono, monospace)' } },
            display.badge ? h('span', { style: badgeStyle }, display.badge) : null,
            display.title || card?.projectRoot || t('panel.snapshot'),
          ),
        ),
        display.note ? h('div', { style: { fontSize: '12px', opacity: .75, marginBottom: '8px' } }, display.note) : null,
        // Hero：阶段 + 下一岗位（错落入场）
        h('div', { className: 'ec-rise', style: { ...heroStyle, animationDelay: '0ms' } },
          h('div', { style: heroCellStyle },
            h('div', { style: heroLabelStyle }, t('panel.stage')),
            h('span', { style: stageBadgeStyle }, stageName),
          ),
          h('div', { style: heroCellStyle },
            h('div', { style: heroLabelStyle }, t('panel.nextRole')),
            h('div', { style: nextRoleTextStyle }, nextLabel),
            h('div', { style: { marginTop: '4px', fontSize: '12px', color: 'var(--dsw-alias-label-secondary, #888)' } },
              `${ROLE_TIERS.map((k) => t(`roles.${k}`)).join(' → ')} · ${t('panel.authority')}：${state.gateAuthority ?? 'controller'} · ${t('panel.memoryUpdated')}：${state.memoryUpdatedByController ? '✓' : '○'}`),
            blocked ? h('div', { style: blockedStyle }, `${t('panel.blockedBy')}：${blocked}`) : null,
          ),
        ),
        // 阶段门
        h('div', { className: 'ec-rise', style: { ...sectionStyle, animationDelay: '60ms' } },
          h('div', { style: sectionTitleStyle }, t('panel.gates')),
          h('div', { style: gateRowStyle }, [gatePills, compliancePill]),
          basisLines,
        ),
        // 岗位流水线步骤条
        h('div', { className: 'ec-rise', style: { ...sectionStyle, animationDelay: '120ms' } },
          h('div', { style: sectionTitleStyle }, t('panel.pipeline')),
          h('div', { style: stepRowStyle }, steps),
        ),
        // 缺失交接物
        h('div', { className: 'ec-rise', style: { ...sectionStyle, animationDelay: '180ms' } },
          h('div', { style: sectionTitleStyle }, t('panel.handoffs')),
          artifactCards,
        ),
        // 计划
        h('div', { className: 'ec-rise', style: { ...sectionStyle, animationDelay: '240ms' } },
          h('div', { style: sectionTitleStyle }, t('panel.plan')),
          plans,
        ),
      )
    }

    /** 主面板：按 sessionId 订阅 SSE，渲染该会话订阅的工程根任务卡片列表（通常 1 张，可多张）。 */
    function EcPanel(props) {
      ensureStyles()
      const t = useT()
      const sid = useActiveSessionId(props)
      const view = useSessionView(sid)
      const [bindingOpen, setBindingOpen] = useState(false)
      const [bindingInput, setBindingInput] = useState('')

      // 无活跃 sessionId 或浏览器不支持 EventSource 时给出明确错误态，不留在永久 loading。
      if (!sid || typeof EventSource === 'undefined' || !view) {
        const detail = !sid ? `sessionId=${t('panel.none')}`
          : (typeof EventSource === 'undefined' ? `EventSource=${t('panel.none')}` : null)
        return h('div', { style: panelStyle }, h('p', {
          style: { color: 'var(--dsw-alias-state-error-primary, #dc2626)' },
        }, detail ? `${t('panel.readFailed')}：${detail}` : `${t('panel.title')}：${t('panel.loading')}`))
      }

      const cards = Array.isArray(view.cards) ? view.cards : []
      const subscribedRoots = Array.isArray(view.subscribedRoots) ? view.subscribedRoots : []
      const doSubscribe = (root) => postSubscription(view, 'subscribe', root)
      const doUnsubscribe = (root) => postSubscription(view, 'unsubscribe', root)
      const candidate = view.workspaceHint?.path

      return h('div', { style: panelStyle },
        // 头部：标题 + ⌖ 订阅工程根 + ⟳ 兜底重拉快照
        h('div', { style: headStyle },
          h('h3', { style: titleStyle },
            h('span', { className: 'ec-pop', style: iconDotStyle }, '⚙'),
            t('panel.title'),
          ),
          h('div', { style: { display: 'flex', gap: '6px', alignItems: 'center' } },
            h('button', {
              style: iconBtnStyle, title: t('panel.subscribeRoot'), 'aria-label': t('panel.subscribeRoot'),
              onClick: () => { setBindingInput(candidate || ''); setBindingOpen((v) => !v) },
            }, '⌖'),
            h('button', {
              style: iconBtnStyle, title: t('panel.refresh'), 'aria-label': t('panel.refresh'),
              onClick: () => refreshSnapshot(view),
              onMouseEnter: (e) => { e.currentTarget.style.transform = 'rotate(45deg)' },
              onMouseLeave: (e) => { e.currentTarget.style.transform = '' },
            }, '⟳'),
          ),
        ),
        bindingOpen ? h('div', { style: { ...sectionStyle, marginTop: 0 } },
          h('div', { style: { fontSize: '11px', opacity: .7, marginBottom: '6px' } },
            t('panel.subscribeHint').replace('{sid}', view.session)),
          h('div', { style: { display: 'flex', gap: '6px', flexWrap: 'wrap', alignItems: 'center' } },
            h('input', {
              value: bindingInput,
              onChange: (e) => setBindingInput(e.target.value),
              placeholder: t('panel.subscribePlaceholder'),
              style: {
                flex: 1, minWidth: '180px', padding: '5px 8px', borderRadius: '6px',
                border: '1px solid var(--dsw-alias-border-l1, rgba(127,127,127,.34))',
                background: 'transparent', color: 'inherit', fontSize: '12px',
              },
            }),
            h('button', {
              style: confirmApproveStyle,
              onClick: () => {
                const root = bindingInput.trim()
                if (root) doSubscribe(root)
              },
            }, t('panel.subscribeRoot')),
            candidate ? h('button', {
              style: confirmRejectStyle,
              title: `${t('panel.workspaceCandidate')}：${candidate}`,
              onClick: () => { setBindingInput(candidate); doSubscribe(candidate) },
            }, t('panel.workspaceCandidate')) : null,
          ),
          subscribedRoots.length ? h('div', { style: { marginTop: '10px' } },
            h('div', { style: sectionTitleStyle }, t('panel.subscriptions')),
            subscribedRoots.map((root) => h('div', {
              key: root,
              style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px', padding: '4px 0' },
            },
            h('span', { style: { fontFamily: 'var(--dsw-alias-font-mono, monospace)', fontSize: '11px' } }, root),
            h('button', { style: confirmRejectStyle, onClick: () => doUnsubscribe(root) }, t('panel.unsubscribeRoot')),
            )),
          ) : null,
        ) : null,
        view.error ? h('div', { style: { ...sectionStyle, marginTop: 0, color: 'var(--dsw-alias-state-error-primary, #dc2626)' } },
          `${t('panel.readFailed')}：${view.error}`) : null,
        view.loading && !cards.length && !view.error
          ? h('p', null, `${t('panel.title')}：${t('panel.loading')}`)
          : (cards.length
            ? h('div', { style: { display: 'flex', flexDirection: 'column', gap: '14px' } },
              // 按本会话订阅的 projectRoot 逐张渲染（通常 1 张，可多张）
              cards.map((card) => h(EcCard, { key: card.projectRoot, card, t })))
            : h('p', { style: mutedStyle }, t('panel.noSubscription'))),
      )
    }

    /** 人拍板确认卡：只有 SSE 快照中某卡的 pendingConfirm.by === 'user' 时才显示。 */
    function EcConfirmCard(props) {
      ensureStyles()
      const t = useT()
      const sid = useActiveSessionId(props)
      const view = useSessionView(sid)
      const pendingCard = view?.cards?.find((c) => c?.pendingConfirm || c?.state?.pendingConfirm)
      const pending = pendingCard?.pendingConfirm ?? pendingCard?.state?.pendingConfirm
      const root = pendingCard?.projectRoot
      const [busy, setBusy] = useState(false)
      const [actionError, setActionError] = useState(null)
      // hooks 必须在任何提前返回之前调用，保证每次渲染数量/顺序恒定（React 规则）。
      const submit = useCallback(async (decision, gate, projectRoot) => {
        if (busy) return
        setBusy(true)
        setActionError(null)
        const r = await api('/api/weave/action', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            projectRoot,
            kind: gate === 'go-no-go' ? 'go-no-go' : 'confirm-gate',
            gate,
            decision,
            userConfirmed: true,
          }),
        })
        if (r?.ok === false) {
          setActionError(errorTextOf(r, tr('panel.readFailed')))
        } else if (view) {
          await refreshSnapshot(view)
        }
        setBusy(false)
      }, [busy, view])
      // 主控代行拍板（gateAuthority=controller）只落盘依据，不弹人工确认卡；
      // 否则 shell.overlay 会常驻一块挡住顶栏的状态框（confirm.notice 也明确「不弹人工确认卡」）。
      if (!pending || pending.by !== 'user') return null
      const isGoNoGo = pending.gate === 'go-no-go'
      const title = isGoNoGo ? t('confirm.goNoGo') : `${t('confirm.title')}：${pending.gate}`
      return h('div', { style: { ...cardStyle, borderColor: 'var(--dsw-alias-brand-primary, #888)' } },
        h('div', { style: headStyle },
          h('div', { style: confirmTitleStyle },
            h('span', { style: { ...iconDotStyle, background: 'var(--dsw-alias-brand-primary, rgba(127,127,127,.2))' } }, isGoNoGo ? '🚀' : '✋'),
            ' ', title,
          ),
        ),
        actionError ? h('div', { style: { color: 'var(--dsw-alias-state-error-primary, #dc2626)', marginBottom: '8px' } }, actionError) : null,
        h('div', { style: { display: 'flex', gap: '10px', marginTop: '6px' } },
          h('button', {
            style: { ...confirmApproveStyle, opacity: busy ? .5 : 1 },
            disabled: busy,
            onClick: () => submit('approve', pending.gate, root),
            onMouseEnter: (e) => { e.currentTarget.style.opacity = '.85' },
            onMouseLeave: (e) => { e.currentTarget.style.opacity = '1' },
          }, isGoNoGo ? t('confirm.goNoGo') : t('confirm.approve')),
          h('button', {
            style: { ...confirmRejectStyle, opacity: busy ? .5 : 1 },
            disabled: busy,
            onClick: () => submit('reject', pending.gate, root),
            onMouseEnter: (e) => { e.currentTarget.style.opacity = '.7' },
            onMouseLeave: (e) => { e.currentTarget.style.opacity = '1' },
          }, t('confirm.reject')),
        ),
      )
    }

    /**
     * Client 上下文；注册字典与四个 slot，每个 inject 回调返回 register 的 disposer。
     * 只依赖 DSH 自带系统插件 ctx.locale（@deepseek-ai/dsh-client-locale）。
     * @param {{slots: object, locale?: object}} ctx Client 上下文
     */
    function apply(ctx) {
      const locale = ctx?.locale
      if (locale && typeof locale.register === 'function' && typeof locale.bind === 'function') {
        // 注册命名空间字典（zh/en 齐全）；返回 disposer 交给 ctx.effect。
        ctx.effect(() => locale.register(NS, DICT), 'weave: locale 字典')
        const translate = locale.bind(NS)
        // LocaleRuntime 同时是 LocaleFace：subscribe/getSnapshot 订阅语言切换。
        const subscribe = typeof locale.subscribe === 'function'
          ? locale.subscribe.bind(locale)
          : (fn) => { if (typeof ctx.on === 'function') return ctx.on('locale/change', fn); return () => {} }
        const getSnapshot = typeof locale.getSnapshot === 'function'
          ? locale.getSnapshot.bind(locale)
          : () => locale
        localeSeat = { subscribe, getSnapshot, translate }
      }

      // 会话销毁（useSessions 列表移除该 sid）时立即关闭对应 SSE，不等延迟退订。
      // 注：DSH 0.4.0-alpha.1 的 sessions 服务可能无 list 成员，此时由延迟退订兜底。
      const sessionList = ctx?.sessions?.list
      if (sessionList && typeof sessionList.subscribe === 'function') {
        ctx.effect(() => sessionList.subscribe((snapshot) => {
          const byId = snapshot?.byId ?? sessionList.getSnapshot?.()?.byId
          if (!byId || typeof byId !== 'object') return
          for (const [sid, view] of [...sessionViews]) {
            if (!byId[sid]) closeView(sid, view)
          }
        }), 'weave: 会话销毁立即关闭 SSE')
      }

      const slots = ctx?.slots
      if (!slots || typeof slots.register !== 'function' || typeof slots.inject !== 'function') return

      // DSH slot 标识字段按 slot 类型不同（实测样板）：
      //  - main 是 keyed slot，用 key（skill-explorer/ssh/im/settings/free-search 均如此）；
      //  - conversation.view / shell.overlay 用 id（dsh-bili-scroll / dsh-cost-meter 样板）。
      ctx.effect(() => slots.inject('main', () => slots.register({
        name: 'main', key: 'weave', order: 50,
        locale: localeSeat,
      }, EcPanel)), 'weave: main 面板')

      // 会话 tab 与 main 共享同一 sessionId 的 SSE 视图；embedded 嵌入对话视图。
      const TAB_ID = 'weave'
      const tabLabel = () => (localeSeat?.translate('panel.title') ?? DICT.zh['panel.title'])
      ctx.effect(() => slots.inject('conversation.view', () => {
        try {
          return slots.register({
            name: 'conversation.view',
            id: TAB_ID,
            order: 90,
            label: tabLabel(),
            scope: 'session',
            locale: localeSeat,
          }, (props) => h(EcPanel, { ...props, embedded: true }))
        } catch (e) {
          console.warn('[weave] conversation.view tab 注册降级：', e?.message ?? e)
          return () => {}
        }
      }), 'weave: 会话 tab 入口')

      // 空占位：不再需要旧探针；SSE 订阅直接由面板按 sessionId 建立。
      ctx.effect(() => slots.inject('conversation.input.left', () => slots.register({
        name: 'conversation.input.left', id: 'weave-scope', order: 5,
      }, () => null)), 'weave: 空占位槽')

      ctx.effect(() => slots.inject('shell.overlay', () => slots.register({
        name: 'shell.overlay', id: 'weave-confirm', order: 100,
        locale: localeSeat,
      }, EcConfirmCard)), 'weave: 拍板确认卡')
    }

    // 与 dsh-context 样板一致：factory 只声明 slots/locale；sidebarRightTabs 在 apply 内用 ctx.inject 动态取。
    return { inject: ['slots', 'locale', 'sessions'], apply }
  },
})
