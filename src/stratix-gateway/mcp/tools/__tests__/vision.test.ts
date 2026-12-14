/**
 * 文件职责：`stratix_vision_describe`（vision 域只读面）的单测 ——
 *   回执形状、路径越界翻 invalid_arguments、服务失败翻 internal_error（带 reason）。
 * 输入：**注入的假服务**（宿主端口 visionDescribe）—— 本文件不读真盘、不打真网关。
 * 输出：jest 断言。
 * 禁止事项：
 *   1. 不真打网关 —— 真机实验在 reports/weak-model/ 的报告里留痕；
 *   2. 不替工具层断言「模型说得对不对」 —— 那是模型的事，本工具只如实转述。
 */

import type {
  VisionDescribeData,
  VisionDescribeOutcome,
  VisionDescribeService,
} from '../../../../app/services/vision-describe-service';
import { VisionPathError } from '../../../../app/services/vision-describe-service';
import { McpToolError } from '../../envelope';
import { visionDescribeTool } from '../vision';
import type { McpHost } from '../../types';

function hostWith(service: VisionDescribeService): McpHost {
  return {
    getWorldState: () => ({
      units: [],
      missions: [],
      selection: { unitIds: [], previewUnitIds: [], revision: 0 },
      characters: [],
      notices: [],
      links: [],
      messages: [],
      tasks: [],
    }),
    dispatchCommand: () => undefined,
    visionDescribe: service,
  };
}

function okOutcome(data: Partial<VisionDescribeData> = {}): VisionDescribeOutcome {
  return {
    ok: true,
    data: {
      description: '画面里有 2 个单位。',
      model: 'glm-5.4',
      source: 'new-api',
      endpoint: 'http://127.0.0.1:3000/v1/chat/completions',
      image: { path: 'reports/a.png', bytes: 64, mime_type: 'image/png' },
      ...data,
    },
  };
}

describe('stratix_vision_describe：只读面', () => {
  it('契约面：只读、错误码 ⊆ 附录 A、必填两个入参', () => {
    expect(visionDescribeTool.name).toBe('stratix_vision_describe');
    expect(visionDescribeTool.domain).toBe('vision');
    expect(visionDescribeTool.verb).toBe('describe');
    expect(visionDescribeTool.readOnly).toBe(true);
    expect(visionDescribeTool.errors).toEqual(['invalid_arguments', 'internal_error']);
    expect(visionDescribeTool.inputSchema.required).toEqual(['image_path', 'question']);
    expect(visionDescribeTool.inputSchema.additionalProperties).toBe(false);
  });

  it('描述里写明「不取代真看图」与白名单边界', () => {
    expect(visionDescribeTool.description).toContain('另一双眼睛');
    expect(visionDescribeTool.description).toContain('reports');
    expect(visionDescribeTool.description).toContain('internal_error');
    expect(visionDescribeTool.description).toContain('invalid_arguments');
  });

  it('成功 ⇒ 回描述文本 + 模型名 / 来源标注 + 一句「不取代真看图」', async () => {
    const seen: Array<{ imagePath: string; question: string; model?: string }> = [];
    const service: VisionDescribeService = {
      describe: async (input) => {
        seen.push({ imagePath: input.imagePath, question: input.question, model: input.model });
        return okOutcome();
      },
    };
    const result = (await visionDescribeTool.handler(
      { image_path: 'reports/a.png', question: '画面里有几个单位？' },
      hostWith(service),
    )) as {
      structuredContent: { ok: boolean; data: Record<string, unknown> };
    };
    expect(result.structuredContent.ok).toBe(true);
    expect(result.structuredContent.data.description).toBe('画面里有 2 个单位。');
    expect(result.structuredContent.data.model).toBe('glm-5.4');
    expect(result.structuredContent.data.source).toBe('new-api');
    expect(String(result.structuredContent.data.note)).toContain('仍需真看图');
    expect(seen).toEqual([
      { imagePath: 'reports/a.png', question: '画面里有几个单位？', model: undefined },
    ]);
  });

  it('模型可被入参覆盖（默认模型在服务端配置里）', async () => {
    const seen: Array<string | undefined> = [];
    const service: VisionDescribeService = {
      describe: async (input) => {
        seen.push(input.model);
        return okOutcome();
      },
    };
    await visionDescribeTool.handler(
      { image_path: 'reports/a.png', question: 'q', model: 'glm-5.3-flash' },
      hostWith(service),
    );
    expect(seen).toEqual(['glm-5.3-flash']);
  });

  it('缺 image_path ⇒ invalid_arguments（不碰服务）', async () => {
    let called = false;
    const service: VisionDescribeService = {
      describe: async () => {
        called = true;
        return okOutcome();
      },
    };
    await expect(
      visionDescribeTool.handler({ question: 'q' }, hostWith(service)),
    ).rejects.toBeInstanceOf(McpToolError);
    expect(called).toBe(false);
  });

  it('服务报路径越界 ⇒ invalid_arguments（入参不合法，不是服务故障）', async () => {
    const service: VisionDescribeService = {
      describe: async () => {
        throw new VisionPathError('path_not_allowed', '图片不在允许的目录内', '把图拷进 reports/ 再问');
      },
    };
    try {
      await visionDescribeTool.handler(
        { image_path: '/etc/passwd', question: 'q' },
        hostWith(service),
      );
      throw new Error('应当被拒');
    } catch (error) {
      expect(error).toBeInstanceOf(McpToolError);
      expect((error as McpToolError).code).toBe('invalid_arguments');
    }
  });

  it('服务报网关故障 ⇒ internal_error，details.reason 如实带出，可重试性照抄', async () => {
    const service: VisionDescribeService = {
      describe: async () => ({
        ok: false,
        error: {
          reason: 'gateway_unreachable',
          message: '视觉网关不可达：ECONNREFUSED',
          retryable: true,
          hint: '确认本机 new-api 网关在跑',
        },
      }),
    };
    try {
      await visionDescribeTool.handler(
        { image_path: 'reports/a.png', question: 'q' },
        hostWith(service),
      );
      throw new Error('应当被拒');
    } catch (error) {
      expect(error).toBeInstanceOf(McpToolError);
      const typed = error as McpToolError;
      expect(typed.code).toBe('internal_error');
      expect(typed.retryable).toBe(true);
      expect(typed.details).toEqual({ reason: 'gateway_unreachable' });
    }
  });
});
