/**
 * 文件职责：`stratix_vision_describe` —— 让**任意模型**借一只「眼睛」看一张受限白名单内的截图，
 *   回答一个具体问题（设计评审时当「另一双眼睛」用）。
 * 对应规范：docs/MCP-SPEC.md §2.58（vision 域新开；动词 `describe` 登记于 §4.2）。
 *
 * 输入：图片路径（相对仓库根的相对路径，或落在白名单目录内的绝对路径）+ 问题文本；
 *   可选覆盖模型名。
 * 输出：服务返回的描述文本 + 模型名 / 来源标注 + 图片事实（路径 / 字节 / MIME）。
 * 禁止事项：
 *   1. **不许把「模型说的」写成「图上就是这样」** —— 回执里的 description 明确标成模型描述，
 *      并附一句 note：这只眼睛不取代人 / 父会话真看图；
 *   2. **不许在工具层直接读盘 / 直接发 HTTP** —— 读盘与网关调用都在 app 层服务里
 *      （src/app/services/vision-describe-service.ts），工具层只做入参翻译与信封翻译；
 *   3. **不许绕开白名单** —— 路径校验在服务里（realpath + 真前缀比较），越界回 invalid_arguments；
 *   4. **不许重试轰炸** —— 服务只发一次请求；失败按 reason 回 internal_error（带 details.reason）。
 *
 * why 单开一件工具而不并进既有域：本工具的**读面是文件**（别的工具读的是世界态 / 账本 / 会话），
 *   白名单、字节上限、魔数校验是一整套独立纪律 —— 并进任何一件既有工具都会把「读截图」
 *   这件事藏在别的语义底下。
 */

import {
  createVisionDescribeService,
  VisionInputError,
  VisionPathError,
  type VisionDescribeService,
} from '../../../app/services/vision-describe-service';
import { optionalString, requireString } from '../args';
import { McpToolError, toToolResult } from '../envelope';
import type { ToolSpec } from '../types';

/**
 * 缺省服务实例（进程内惰性构造一份）。
 *
 * why 不走宿主端口的常态路径：组合根接线（src/stratix-gateway/index.ts）在本单**写范围外**，
 * 接不上就等于工具永远报「端口未接」。这里按 env / 本机配置惰性造一份，
 * 宿主若注入了服务（host.visionDescribe）则以宿主那份为准 —— 两条路同一份语义。
 */
let defaultService: VisionDescribeService | null = null;

function defaultVisionService(): VisionDescribeService {
  if (!defaultService) {
    defaultService = createVisionDescribeService();
  }
  return defaultService;
}

/** 这只眼睛的定位说明 —— 每次回执都带上（模型读到的描述不能被当成已核对的事实）。 */
const VISION_NOTE =
  '本工具是「另一双眼睛」：description 是视觉模型对截图的描述，不是已核对的事实；'
  + '评审结论仍需真看图证据（人 / 父会话自己看同一张图再落笔）。';

export const visionDescribeTool: ToolSpec = {
  name: 'stratix_vision_describe',
  domain: 'vision',
  verb: 'describe',
  // 清单位次：排在相机域（30.x）之后 —— 新域自成一段，既有工具的相对次序不动。
  order: 31,
  description: [
    '让视觉模型看一张**受限白名单内**的截图，回答一个具体问题，回一段描述文本。',
    '何时用：设计评审时当「另一双眼睛」—— 你手上有一张真帧（reports/ 下的 A/B 帧、评审证据图），',
    '想先问一嘴「左下角那排按钮写的什么」「画面里有几个单位、各自头顶标记是什么」这类**具体**问题；',
    '或者要给弱模型补一条画面事实。',
    '何时不用：要看的是**世界态 / 任务 / 角色**这类结构化事实 —— 用 stratix_world_snapshot / stratix_task_status / stratix_registry；',
    '要**动手改界面** —— 截图看不出交互，本工具只描述不评价、不建议改法；',
    '要找某张特定的图 —— 本工具不搜索目录，先把路径给它（相对仓库根的路径即可）。',
    '边界：只读、无副作用（不写文件、不改状态、不派单）。图片路径必须落在仓库的 reports / workspace 目录',
    '（或 env 里显式配置的额外根）内，越界回 invalid_arguments；单图上限 8MB，只认 png / jpg / webp / gif / bmp；',
    '网关不可达 / 本机没凭据 / 上游报错 ⇒ 回 internal_error（details.reason 写明是哪一种），**不会**反复重试。',
    'description 是**模型说的**，不是已核对的事实 —— 评审结论仍需真看图证据。',
    '错误：invalid_arguments（图片路径缺失 / 越界 / 不是图片 / 太大；问题为空）、internal_error（网关或凭据问题）。',
  ].join('\n'),
  inputSchema: {
    type: 'object',
    properties: {
      image_path: {
        type: 'string',
        minLength: 1,
        description:
          '图片路径。相对路径按**仓库根**解析（如 reports/ui-ab/…/AB-full-01-settled-950ms.png）；'
          + '绝对路径必须落在白名单目录内。不接受目录、不接受非图片。',
      },
      question: {
        type: 'string',
        minLength: 1,
        description: '要问的问题（中文即可）。问得具体些：「画面里有几个单位、各自头顶标记是什么」优于「描述一下」。',
      },
      model: {
        type: 'string',
        minLength: 1,
        description: '可选：覆盖默认视觉模型名（默认取 SX_VISION_LLM_MODEL，缺省 glm-5.4）。',
      },
    },
    required: ['image_path', 'question'],
    additionalProperties: false,
  },
  errors: ['invalid_arguments', 'internal_error'],
  readOnly: true,
  handler: async (args, host) => {
    const imagePath = requireString(args, 'image_path');
    const question = requireString(args, 'question');
    const model = optionalString(args, 'model');

    const service = host.visionDescribe ?? defaultVisionService();

    let outcome;
    try {
      outcome = await service.describe({ imagePath, question, model });
    } catch (error) {
      // 路径 / 入参问题 = 入参不合法（invalid_arguments），不是服务故障 —— 两者分开报，
      // 模型据此改参数（换路径）而不是重试。
      if (error instanceof VisionPathError || error instanceof VisionInputError) {
        throw new McpToolError('invalid_arguments', error.message, { hint: error.hint });
      }
      throw error;
    }

    if (!outcome.ok) {
      throw new McpToolError('internal_error', outcome.error.message, {
        retryable: outcome.error.retryable,
        hint: outcome.error.hint,
        details: { reason: outcome.error.reason },
      });
    }

    return toToolResult({
      ok: true,
      data: {
        description: outcome.data.description,
        model: outcome.data.model,
        source: outcome.data.source,
        endpoint: outcome.data.endpoint,
        image: outcome.data.image,
        usage: outcome.data.usage,
        note: VISION_NOTE,
      },
    });
  },
};

/**
 * vision 域（清单位次 31 —— 新域自成一段，排在相机域之后）。
 *
 * why 成组导出：与相机域（CAMERA_MCP_TOOLS）、goal 域、program 域同一写法。
 */
export const VISION_MCP_TOOLS: readonly ToolSpec[] = [visionDescribeTool];
