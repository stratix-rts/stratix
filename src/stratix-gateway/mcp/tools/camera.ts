/**
 * 文件职责：相机四条（`stratix_camera_enter_overview` / `stratix_camera_exit_overview` /
 *   `stratix_camera_center` / `stratix_camera_focus_unit`）—— 把**镜头**对到要看的地方。
 *   对应 core 既有 HudCommand：camera.overview / camera.exit-overview / camera.center / unit.focus
 *   （MCP-SPEC §2.48–§2.51；对等账本 mission_1796679285548_11 —— 这四条此前是 GAP：
 *   只有界面能点，agent 经 MCP 看哪儿都得靠人代劳）。
 * 输入：世界坐标（x / y）或单位 id；只读的数据面端口（读单位名册）+ 命令通道（发 HudCommand）。
 * 输出：受理回执（发了哪条命令 + 落位由世界层执行的事实说明 + 接下来可用的相机工具）。
 * 禁止事项：
 *   1. 在工具侧另存一份镜头状态 —— 相机位姿的真相在**世界层**：WorldState 里没有相机字段
 *      （core 只做钳制与转发，不持有位姿）⇒ 本文件不读、不写、不缓存任何镜头状态；
 *   2. 自己算落位 —— 落位由 core 用 core/camera.ts 的 clampWorldPoint 钳进世界边界，
 *      再由世界层按视口再钳一次；工具只是把**同一份**钳制函数的结果报出来（不另抄一份数值）；
 *   3. 直接调 world —— 工具只发 HudCommand，走 core → world 通道两段式（与 HUD 同一纪律：
 *      core 转发同名 WorldEvent，世界层消费）；
 *   4. 谎报「镜头已经对过去」 —— MCP 侧读不回镜头位姿（WorldState 无相机字段），
 *      回执只说「命令已投递」，落位与否由世界层决定（与界面同一纪律：界面也不读回镜头状态）。
 */

import { clampWorldPoint } from '../../../core/camera';
import { requireNumber, requireString } from '../args';
import { McpToolError, toToolResult } from '../envelope';
import type { ToolSpec } from '../types';

/**
 * 落位说明（四个回执共用同一句事实陈述）。
 *
 * why 写死在这里而不是各工具各写一遍：四条命令的落位语义完全一样（core 转发 → 世界层执行），
 * 抄四份必然漂 —— 有一份说「镜头已对过去」就是谎报。
 */
const DISPATCH_NOTE =
  '命令已投递到 core → world 通道：镜头落位由世界层执行（core 不持有相机状态，WorldState 里没有相机字段）'
  + '—— 本回执只报「已投递」，不报镜头位姿。';

/**
 * 相机域的四条工具共用一件「投递」语义：只发命令，不判相位、不算落位。
 *
 * why 这里没有「命令没人接管」的兜底分支：相机命令**不改任何状态**（core 只转发一条
 *   WorldEvent），MCP 侧没有可回读的状态可比对 —— 编组任务 / 角色任务那些工具能回读相位，
 *   相机回读不了。谎称「已投递」的唯一诚实写法就是如实说「已投递」；
 *   真要确认镜头有没有动，看世界层回发的 camera.moved（那是本机视图事实，不进 MCP）。
 */
export const cameraEnterOverviewTool: ToolSpec = {
  name: 'stratix_camera_enter_overview',
  domain: 'camera',
  verb: 'enter',
  order: 30,
  description: [
    '把战场镜头切到**总览**（俯瞰全局）—— 与界面顶栏的「总览」是同一个动作。',
    '何时用：截图型 agent 要一眼看全局布阵；要看整片战场的态势，而不是某个单位的特写。',
    '何时不用：要看清某一个单位 —— 用 stratix_camera_focus_unit；要把镜头对到某个坐标 —— 用 stratix_camera_center；',
    '已经进总览、要回到战场视角 —— 用 stratix_camera_exit_overview。',
    '边界：只切镜头，不改任何任务 / 角色 / 单位的业务状态；命令走 core → world 通道（core 只转发同名事件，世界层执行落位）；',
    '本工具不报镜头位姿 —— 相机位姿的真相在世界层（WorldState 里没有相机字段），回执只说「命令已投递」。',
    '错误：invalid_arguments（带了本工具不认的字段）。',
  ].join('\n'),
  inputSchema: {
    type: 'object',
    properties: {},
    required: [],
    additionalProperties: false,
  },
  errors: ['invalid_arguments'],
  readOnly: false,
  handler: async (_args, host) => {
    host.dispatchCommand({ type: 'camera.overview' });
    return toToolResult({
      ok: true,
      data: {
        command: 'camera.overview',
        view: 'overview',
        dispatched: true,
        note: DISPATCH_NOTE,
        next: {
          tool: 'stratix_camera_exit_overview',
          hint: '看完总览要回到战场视角时用它',
        },
      },
    });
  },
};

/**
 * 退出总览 → 回到战场视角（界面顶栏总览位上的「返回战场」）。
 *
 * why 与进入总览分成两件工具而不是一件带 mode 的工具：§1.1「一个工具只做一个动作」——
 * 两态之间的来回是**两个动作**，用 mode/op 参数塞进一件工具会让模型在"进还是出"上猜。
 */
export const cameraExitOverviewTool: ToolSpec = {
  name: 'stratix_camera_exit_overview',
  domain: 'camera',
  verb: 'exit',
  order: 30.1,
  description: [
    '从**总览**态退回战场视角 —— 与界面顶栏总览位上的「返回战场」是同一个动作。',
    '何时用：在总览里看完了，要回到正常视角继续盯某处。',
    '何时不用：还没进总览 —— 用 stratix_camera_enter_overview；要看某个单位 —— 用 stratix_camera_focus_unit；',
    '要把镜头对到某个坐标 —— 用 stratix_camera_center。',
    '边界：只切镜头，不改任何任务 / 角色 / 单位的业务状态，也不改编组任务相位；',
    '落位由世界层执行（core 只转发同名事件），本工具不报镜头位姿。',
    '错误：invalid_arguments（带了本工具不认的字段）。',
  ].join('\n'),
  inputSchema: {
    type: 'object',
    properties: {},
    required: [],
    additionalProperties: false,
  },
  errors: ['invalid_arguments'],
  readOnly: false,
  handler: async (_args, host) => {
    host.dispatchCommand({ type: 'camera.exit-overview' });
    return toToolResult({
      ok: true,
      data: {
        command: 'camera.exit-overview',
        view: 'battlefield',
        dispatched: true,
        note: DISPATCH_NOTE,
        next: {
          tool: 'stratix_camera_enter_overview',
          hint: '要再看一眼全局时用它',
        },
      },
    });
  },
};

/**
 * 把镜头对到世界坐标 (x, y) —— 与界面小地图上点一下跳转是同一个动作。
 *
 * why 坐标超界不拒收：core 的 camera.center 用 clampWorldPoint 钳进世界边界（core/camera.ts，
 *   与世界层 camera-math 同源），界面小地图也只会点在界内 —— 工具侧再判一份边界只会
 *   和 core 的钳制口径漂移；钳制结果如实报在回执的 center 里（clamped 标记是否真的钳过）。
 */
export const cameraCenterTool: ToolSpec = {
  name: 'stratix_camera_center',
  domain: 'camera',
  verb: 'center',
  order: 30.2,
  description: [
    '把战场镜头对到**世界坐标** (x, y) —— 与界面小地图上点一下跳转是同一个动作。',
    '何时用：知道要看的位置的世界坐标（世界边界 0..3200 × 0..2400），要精确取景。',
    '何时不用：只知道单位名 —— 用 stratix_camera_focus_unit；要全局俯瞰 —— 用 stratix_camera_enter_overview；',
    '要单位描边 + 引导弧线 —— 那是界面内部的单位联动（focus.unit），不经 MCP 暴露。',
    '边界：坐标超出世界边界时不拒收，由 core 钳回边界内（回执的 center 是钳制后的落点，clamped 标记是否真的钳过）；',
    '只动镜头，不改任何状态；世界层会按视口再钳一次（视口比世界边界小）。',
    '错误：invalid_arguments（x / y 缺失，或不是有限数字）。',
  ].join('\n'),
  inputSchema: {
    type: 'object',
    properties: {
      x: { type: 'number', description: '世界坐标 x（世界边界 0..3200；超界由 core 钳回边界内）。' },
      y: { type: 'number', description: '世界坐标 y（世界边界 0..2400；超界由 core 钳回边界内）。' },
    },
    required: ['x', 'y'],
    additionalProperties: false,
  },
  errors: ['invalid_arguments'],
  readOnly: false,
  handler: async (args, host) => {
    const x = requireNumber(args, 'x');
    const y = requireNumber(args, 'y');
    // 钳制用的是 core 自己的那份纯函数（core/camera.ts）—— 不是另抄一份数值口径。
    const center = clampWorldPoint({ x, y });
    host.dispatchCommand({ type: 'camera.center', x, y });
    return toToolResult({
      ok: true,
      data: {
        command: 'camera.center',
        requested: { x, y },
        center,
        clamped: center.x !== x || center.y !== y,
        dispatched: true,
        note: DISPATCH_NOTE,
      },
    });
  },
};

/**
 * 把镜头对到某个单位 —— 与界面 agent 卡片上的「聚焦」是同一个动作。
 *
 * why 查名册再派命令：界面的「聚焦」按钮只对名册里的单位渲染 ⇒ 界面永远不会对着
 *   查无此人的 id 派命令。agent 手上只有一串 id，名册是 MCP 侧唯一能查到的真相
 *   （WorldState.units）—— 查不到就拒收，别派一条注定不落位的命令。
 * why 报 invalid_arguments 而不是新造一码：附录 C 的评审清单要求新工具的错误码取自附录 A 总表；
 *   「这个 id 不是名册里的单位」本质是**入参取值不合法**（要给哪个单位看），不是状态机拒绝。
 */
export const cameraFocusUnitTool: ToolSpec = {
  name: 'stratix_camera_focus_unit',
  domain: 'camera',
  verb: 'focus',
  order: 30.3,
  description: [
    '把战场镜头对到**某个单位** —— 与界面 agent 卡片上的「聚焦」是同一个动作（只动镜头）。',
    '何时用：截图型 agent 要看某个单位的近景；要把镜头落在某个角色身上。',
    '何时不用：只知道坐标 —— 用 stratix_camera_center；要全局俯瞰 —— 用 stratix_camera_enter_overview；',
    '要给单位描边 + 引导弧线 —— 那是界面内部的单位联动（focus.unit），不经 MCP 暴露。',
    '边界：单位不在当前副本的名册里就拒收（invalid_arguments，不派一条注定不落位的命令）；',
    '单位在场但世界层没落位时，世界层不动镜头（不猜位置）—— 这一层的事实只有世界层有；',
    '只动镜头，不改任务 / 角色 / 单位的业务状态。',
    '错误：invalid_arguments（unit_id 缺失，或不是名册里的单位 id）。',
  ].join('\n'),
  inputSchema: {
    type: 'object',
    properties: {
      unit_id: {
        type: 'string',
        minLength: 1,
        description: '单位 id（stratix_world_snapshot 的 units 段里那个）。',
      },
    },
    required: ['unit_id'],
    additionalProperties: false,
  },
  errors: ['invalid_arguments'],
  readOnly: false,
  handler: async (args, host) => {
    const unitId = requireString(args, 'unit_id');
    const state = host.getWorldState();
    const unit = (state.units ?? []).find((item) => item.id === unitId);
    if (!unit) {
      throw new McpToolError('invalid_arguments', `单位「${unitId}」不在当前副本的单位名册里`, {
        hint: '用 stratix_world_snapshot 的 units 段列真实单位 id 后重试（单位可能已退场或属于别的副本）',
      });
    }
    host.dispatchCommand({ type: 'unit.focus', unitId });
    return toToolResult({
      ok: true,
      data: {
        command: 'unit.focus',
        unit_id: unit.id,
        unit: { id: unit.id, name: unit.name, status: unit.status },
        dispatched: true,
        note: DISPATCH_NOTE,
      },
    });
  },
};

/**
 * 相机域四件（清单位次 30 / 30.1 / 30.2 / 30.3 —— 域聚拢，排在清单末尾）。
 *
 * why 成组导出：与 goal 域（GOAL_MCP_TOOLS）、program 域（PROGRAM_MCP_TOOLS）同一写法 ——
 *   一件新域的清单位次自成一段，注册表按 order 排序后仍聚在一起。
 */
export const CAMERA_MCP_TOOLS: readonly ToolSpec[] = [
  cameraEnterOverviewTool,
  cameraExitOverviewTool,
  cameraCenterTool,
  cameraFocusUnitTool,
];
