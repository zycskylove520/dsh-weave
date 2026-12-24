/**
 * preset.js —— @local/dsh-weave/preset 作用域入口（织物模式唯一能力装配点）。
 * 零向后兼容：Host 基座只提供 weaveRuntime，本文件在 weave preset 作用域内注册
 * 6 个 ec_* 工具、/ec 命令与 systemPrompt.section；不新建 store、不重复 hooks/routes、
 * 不向 root realm 提供任何服务。
 */
import { createEcTools } from './tools.js'
import { createPanelTools } from './panel-tools.js'
import { createEcCommand } from './command.js'
import { renderWeaveModeSection } from './prompt-section.js'

export const WEAVE_PRESET_ID = 'weave'
// DSH 内置 SECTION_ORDERS.MCP_SERVERS=3100、DEPLOYMENT_PERSONA_SUFFIX=10200；
// 原先的 5010 会紧贴 MCP server 描述尾部，被模型误判为低优先级工具描述。
// 10300 排在所有内置 section 之后（system prompt 最末），作为独立系统级运行规则。
export const WEAVE_SECTION_ORDER = 10300
export const inject = ['weaveRuntime', 'tools', 'commands', 'systemPrompt']

/** 无损 JSON 化：宿主只吃 lossless JSON，函数/循环引用会报 value is not lossless JSON。 */
const safe = (v) => {
  if (v === undefined || v === null || typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') return v
  try { return JSON.parse(JSON.stringify(v)) } catch { return String(v) }
}

/**
 * 在 weave preset 作用域装配工具、命令与提示词段落。
 * @param {import('cordis').Context} ctx preset 作用域上下文
 * @param {object} [config] 插件 Config（默认由 weaveRuntime 提供）
 */
export function apply(ctx, config) {
  const runtime = typeof ctx.get === 'function' ? ctx.get('weaveRuntime') : null
  if (!runtime?.store || !runtime?.gate) {
    throw new Error('[weave] 缺少 Host weaveRuntime：@local/dsh-weave Host row 须先激活')
  }
  const { store, gate, defineTool, textOutput } = runtime
  if (config?.gates || config?.thresholds || config?.gateAuthority) {
    // 门规则由 Host Config 注入；preset 不再提供独立 Config 服务。
    void config
  }

  if (!defineTool) {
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

  try {
    const { registerEcCommand } = createEcCommand({ store, gate })
    ctx.effect(() => registerEcCommand(ctx), 'weave: /ec 命令')
  } catch (e) {
    console.warn('[weave] /ec 命令注册失败，已降级：', e?.message ?? e)
  }

  try {
    ctx.effect(() => ctx.systemPrompt.section({
      name: 'weave',
      order: WEAVE_SECTION_ORDER,
      text: () => renderWeaveModeSection(store),
    }), 'weave: prompt 门状态')
  } catch (e) {
    console.warn('[weave] systemPrompt.section 注册失败，已降级：', e?.message ?? e)
  }
}
