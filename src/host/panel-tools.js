/**
 * panel-tools.js —— ec_panel_bind / ec_panel_update 两个宿主 defineTool 属性映射 DSL spec。
 */
import { bindProject, updateDisplay } from './panel-store.js'

const ROOT_DESC = '项目根路径标签：本机绝对路径或 @ssh别名:/绝对路径；落在宿主 cwd/profile 内返回 HOST_CWD_WRITE_BLOCKED。'
const DISPLAY_DESC = '纯展示白名单 {title?,note?,badge?}；禁止 stage/gates/artifacts/plan 等流程字段。'

/**
 * 生成面板工具 spec（显式注入依赖，无全局单例）。
 * @param {{store: object, gate: object}} deps 内存投影与门服务
 * @returns {object[]} ToolSpec 数组
 */
export function createPanelTools({ store, gate }) {
  const ecPanelBindTool = {
    name: 'ec_panel_bind',
    description: '绑定工程根并把 <root>/.ec-state/state.json 快照装入宿主内存广播；不创建任何宿主文件，state.json 不存在返回 STATE_MISSING。绑定完成后须在关键节点主动调用 ec_panel_update 向织造面板发布展示信息。',
    parameters: {
      projectRoot: { type: 'string', required: true, description: ROOT_DESC },
      sessionId: { type: 'string', description: '同时把当前会话订阅到该工程根（缺省时自动取 DSH 工具执行上下文 exec.agent.session.id，仅订阅发起绑定的会话，不串给其他会话）' },
    },
    async execute(args, exec) {
      if (exec?.signal?.aborted) return { ok: false, error: { code: 'INVALID_INPUT', message: '工具执行已取消', details: { reason: 'aborted' } } }
      // DSH 工具执行上下文带 exec.agent.session.id（ToolExecutionInput.agent）；
      // 未显式传 sessionId 时自动用发起绑定的会话 id 精准订阅，避免把唯一已绑定根串给其他会话。
      const sid = args.sessionId || exec?.agent?.session?.id || undefined
      return bindProject(store, gate, args.projectRoot, sid)
    },
  }

  const ecPanelUpdateTool = {
    name: 'ec_panel_update',
    description: '主动向织造面板发布纯展示信息（title/note/badge），让使用者看到当前进度；绝不读写 state.json，不触发 hook 重读。应在绑定后、阶段门推进、交接物完成与交付等关键节点主动调用。',
    parameters: {
      projectRoot: { type: 'string', required: true, description: '已绑定的项目根标签' },
      display: {
        type: 'object', required: true,
        properties: {
          title: { type: 'string', description: '卡片标题' },
          note: { type: 'string', description: '展示备注' },
          badge: { type: 'string', description: '展示角标' },
        },
        additionalProperties: false,
        description: DISPLAY_DESC,
      },
    },
    async execute(args, exec) {
      if (exec?.signal?.aborted) return { ok: false, error: { code: 'INVALID_INPUT', message: '工具执行已取消', details: { reason: 'aborted' } } }
      return updateDisplay(store, args.projectRoot, args.display)
    },
  }

  return [ecPanelBindTool, ecPanelUpdateTool]
}
