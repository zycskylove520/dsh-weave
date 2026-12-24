/**
 * index.js —— @local/dsh-weave 的 host 唯一装配入口（单 row）。
 * 草图 B：apply(ctx) 内创建 createPanelStore()，无全局单例；6 个工具经真实宿主 defineTool 编译，
 * systemPrompt.section 用真实宿主契约 {name,order,text}，HTTP/SSE 与双 hook 由薄适配注册。
 * 真相源唯一为 <projectRoot>/.ec-state/state.json；宿主侧零 .ec-state 落盘。
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { homedir } from 'node:os'
import { fileURLToPath, pathToFileURL } from 'node:url'
import EcGate, { DEFAULT_GATES, setRoleDefaults, statePathOf } from './gate-service.js'
import { createPanelStore } from './panel-store.js'
import { createEcTools } from './tools.js'
import { createPanelTools } from './panel-tools.js'
import { createEcCommand } from './command.js'
import { registerPanelHooks } from './panel-hooks.js'
import { registerPanelRoutes } from './panel-routes.js'
import { renderPromptSection } from './prompt-section.js'
import { pendingConfirmOf, recordedDecisionsOf } from './panel-projection.js'
import { configureBackend } from './fs-backend.js'

/** 插件自己那棵树（optionalDependencies 装出来的那份），用模块位置算，不依赖 cwd。 */
const SELF_MODULES = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'node_modules', '@deepseek-ai')

/**
 * 可能藏着宿主 @deepseek-ai 包的地方（不写死某台机器，按可能性排序）。
 * 包含 Electron 打包宿主树（execPath 的 resources/app/dsh 与 resources/app）与插件模块上级树。
 * @returns {string[]} 候选根
 */
export function candidateRoots() {
  const out = []
  const push = (p) => { if (p && !out.includes(p)) out.push(p) }
  push(process.env.DSH_HOST_MODULES)
  const appdata = process.env.APPDATA
  if (appdata) {
    const npm = join(appdata, 'npm', 'node_modules')
    push(join(npm, '@deepseek-ai', 'dsh', 'node_modules', '@deepseek-ai'))
    push(join(npm, '@deepseek-ai'))
    try {
      for (const n of readdirSync(join(npm, '@deepseek-ai'))) {
        push(join(npm, '@deepseek-ai', n, 'node_modules', '@deepseek-ai'))
      }
    } catch { /* 没有就算了 */ }
  }
  const dshHome = process.env.DSH_HOME || join(homedir(), '.dsh')
  try {
    for (const p of readdirSync(join(dshHome, 'profiles'))) {
      push(join(dshHome, 'profiles', p, 'node_modules', '@deepseek-ai'))
    }
  } catch { /* 没有就算了 */ }
  // 从可执行文件或 cwd 向上找宿主 node_modules（Electron 打包树内运行时）。
  const walkUp = (start) => {
    let d = start
    for (let i = 0; i < 7 && d; i++) {
      push(join(d, 'node_modules', '@deepseek-ai'))
      const parent = dirname(d)
      if (parent === d) break
      d = parent
    }
  }
  walkUp(dirname(process.execPath))
  walkUp(process.cwd())
  // Electron 打包后 execPath 位于宿主树之外：resources/app/dsh 与 resources/app 才是宿主 node_modules 所在。
  const exeDir = dirname(process.execPath)
  push(join(exeDir, 'resources', 'app', 'dsh', 'node_modules', '@deepseek-ai'))
  push(join(exeDir, 'resources', 'app', 'node_modules', '@deepseek-ai'))
  // 插件随宿主树分发时，从插件根的上一级向上找宿主 node_modules（跳过插件自身 SELF_MODULES）。
  let moduleUp = dirname(dirname(dirname(dirname(fileURLToPath(import.meta.url)))))
  for (let i = 0; i < 6 && moduleUp; i++) {
    push(join(moduleUp, 'node_modules', '@deepseek-ai'))
    const parent = dirname(moduleUp)
    if (parent === moduleUp) break
    moduleUp = parent
  }
  push(SELF_MODULES)
  return out
}

/** 按包的 exports['.'] 找入口文件，返回 file:// URL。 */
function entryUrlFor(root, name) {
  try {
    const dir = join(root, name)
    const pkgFile = join(dir, 'package.json')
    if (!existsSync(pkgFile)) return null
    const pkg = JSON.parse(readFileSync(pkgFile, 'utf8'))
    const dot = pkg.exports?.['.']
    const rel = typeof dot === 'string'
      ? dot
      : (dot?.import || dot?.default || pkg.module || pkg.main)
    if (!rel) return null
    const file = join(dir, String(rel).replace(/^\.\//, ''))
    return existsSync(file) ? pathToFileURL(file).href : null
  } catch { return null }
}

/** 试从宿主树 import 一个包；拿不到返回 null。 */
export async function fromHostTree(name) {
  for (const root of candidateRoots()) {
    if (root === SELF_MODULES) continue
    const url = entryUrlFor(root, name)
    if (!url) continue
    try { return await import(url) } catch { /* 换下一个 */ }
  }
  return null
}

/** 容错加载 host deps：只取真实宿主定义，不做本地伪等价兜底。 */
export async function loadHostDeps() {
  let zMod = await fromHostTree('schemastery')
  if (!zMod) {
    try { zMod = await import('@deepseek-ai/schemastery') } catch { zMod = null }
  }
  const z = zMod?.default ?? zMod ?? null

  let dtMod = await fromHostTree('dsh-tools')
  if (!dtMod) {
    try { dtMod = await import('@deepseek-ai/dsh-tools') } catch { dtMod = null }
  }
  const defineTool = dtMod?.defineTool || null
  return { z, defineTool }
}

const hostDeps = await loadHostDeps()
/** schemastery 取不到时 Config=undefined，插件照常加载、设置页降级。 */
export const Config = !hostDeps.z ? undefined : hostDeps.z.object({
  gates: hostDeps.z.object({
    G1: hostDeps.z.object({
      requiredArtifacts: hostDeps.z.array(hostDeps.z.string()),
      requireUserConfirm: hostDeps.z.boolean(),
      requireEvidence: hostDeps.z.boolean(),
    }),
    G2: hostDeps.z.object({
      requiredArtifacts: hostDeps.z.array(hostDeps.z.string()),
      requireUserConfirm: hostDeps.z.boolean(),
      requireEvidence: hostDeps.z.boolean(),
    }),
    G3: hostDeps.z.object({
      requiredArtifacts: hostDeps.z.array(hostDeps.z.string()),
      requireUserConfirm: hostDeps.z.boolean(),
      requireEvidence: hostDeps.z.boolean(),
    }),
  }).default(DEFAULT_GATES).extra('volatile', true),
  gateAuthority: hostDeps.z.string().default('controller').extra('volatile', true),
  thresholds: hostDeps.z.object({
    minFilesForParallel: hostDeps.z.natural(),
  }).default({ minFilesForParallel: 2 }).extra('volatile', true),
})

/** 仅列必须存在的 service：可选 service（commands/systemPrompt）一律用 ctx.get 容错取。 */
export const inject = ['tools', 'webServer']

/** textOutput：把工具返回的普通对象渲染成文本（宿主 defineTool output.schema 契约）。 */
export const textOutput = {
  schema: { type: 'object', properties: {}, additionalProperties: true },
  render: (_args, value) => [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value, null, 2) }],
}

/** 无损 JSON 化：宿主只吃 lossless JSON，函数/循环引用会报 value is not lossless JSON。 */
const safe = (v) => {
  if (v === undefined || v === null || typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') return v
  try { return JSON.parse(JSON.stringify(v)) } catch { return String(v) }
}

/** loopback + 同源栅栏（保留已实测机制）。 */
const sameOriginOk = (req) => {
  const remote = String(req.socket?.remoteAddress ?? '')
  if (remote && remote !== '::1' && remote !== '127.0.0.1' && remote !== '::ffff:127.0.0.1') return false
  const host = String(req.headers.host || '')
  if (!host) return true
  if (!/^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/i.test(host)) return false
  const pick = String(req.headers.origin || req.headers.referer || '')
  if (!pick) return true
  try {
    const u = new URL(pick)
    return String(u.host || '').toLowerCase() === String(host).toLowerCase()
  } catch { return false }
}

/**
 * 插件入口：在一个 apply 内注册全部 host 能力（每次 apply 一份干净内存）。
 * @param {import('cordis').Context} ctx 插件上下文
 * @param {object} config 已校验的插件 Config
 */
export function apply(ctx, config) {
  const store = createPanelStore()
  const gate = new EcGate(config)
  if (config?.gates) {
    const merged = {}
    for (const g of ['G1', 'G2', 'G3']) merged[g] = { ...DEFAULT_GATES[g], ...(config.gates[g] || {}) }
    gate.gates = merged
  }
  if (config?.thresholds || config?.gateAuthority) {
    setRoleDefaults({ thresholds: config.thresholds, gateAuthority: config.gateAuthority })
  }

  // 远程后端：一律走 DSH 原生 ctx.subprocess 服务起 ssh / adb 进程。
  let subprocess = null
  try { if (typeof ctx.get === 'function') subprocess = ctx.get('subprocess') || null } catch { /* 服务缺失 */ }
  configureBackend({ subprocess })

  const defineTool = hostDeps.defineTool
  if (!defineTool) {
    // 取不到宿主 defineTool：显式报错并跳过工具注册，不再伪造本地兜底掩盖契约失配。
    console.error('[weave] 未找到宿主 @deepseek-ai/dsh-tools 的 defineTool，跳过工具注册（不启用本地兜底）')
  } else {
    const specs = [...createEcTools({ store, gate }), ...createPanelTools({ store, gate })]
    for (const spec of specs) {
      try {
        const tool = defineTool({
          ...spec,
          output: spec.output || textOutput,
          async execute(args, exec) { return safe(await spec.execute(args, exec)) },
        })
        ctx.effect(() => ctx.tools.register(tool), `weave: tool ${spec.name}`)
      } catch (e) {
        console.warn(`[weave] 工具 ${spec.name} 注册失败，已跳过：`, e?.message ?? e)
      }
    }
  }

  // /ec 命令：便利层，失败不阻断激活。
  const { registerEcCommand } = createEcCommand({ store, gate })
  try {
    ctx.effect(() => registerEcCommand(ctx), 'weave: /ec 命令')
  } catch (e) {
    console.warn('[weave] /ec 命令注册失败，已降级：', e?.message ?? e)
  }

  // systemPrompt 注入：真实宿主契约 {name,order,text}，text 每次 assemble 同步读内存绑定。
  try {
    const sp = typeof ctx.get === 'function' ? ctx.get('systemPrompt') : undefined
    if (sp && typeof sp.section === 'function') {
      ctx.effect(() => sp.section({
        name: 'weave',
        order: 5010,
        text: () => renderPromptSection(store),
      }), 'weave: prompt 门状态')
    }
  } catch (e) {
    console.warn('[weave] systemPrompt.section 注册失败，已降级：', e?.message ?? e)
  }

  // 双 hook：tools/post-execute（主）+ tools/result（兜底）幂等广播。
  registerPanelHooks(ctx, { store, gate })

  // 同源栅栏只保留 sameOriginOk；已移除旧连接服务的失效栅栏死代码。
  registerPanelRoutes(ctx, { store, gate, sameOriginOk, fenceReject: () => false })
}

/** 供外部查询状态文件路径（测试/排障用）。 */
export { statePathOf, pendingConfirmOf, recordedDecisionsOf }
