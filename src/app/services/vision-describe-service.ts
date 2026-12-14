/**
 * 文件职责：**视觉理解只读服务**（@since task_1797212020026_48，mission_1796617749504_76）——
 *   把一张**受限白名单内**的图片 + 一个问题，交给本机 new-api 网关上的视觉模型，
 *   回一段描述文本 + 模型名 / 来源标注。
 *
 * 形态来源：app/services/llm-title-provider.ts（同一批「OpenAI 兼容端点 + env 三件套 +
 *   注入 fetch + 超时」的先例）—— 端点与凭据一律来自 env / 本机既有配置，**不进仓库**。
 *
 * 输入：图片路径（相对仓库根的相对路径，或落在白名单目录内的绝对路径）+ 问题文本；
 *   可选覆盖模型名。
 * 输出：VisionDescribeOutcome（成功 = 描述文本 + 模型名 / 来源；失败 = 机器可读 reason + message + hint）。
 * 禁止事项：
 *   1. **不许任意读盘** —— 图片路径必须落在白名单目录内（仓库的 reports / workspace + 显式配置的额外根），
 *      校验用 realpath（软链接逃逸也挡住），越界一律 path_not_allowed；
 *   2. **不许把凭据写进代码 / 测试 / 报告 / commit** —— 凭据只从 env 或本机 key 文件读，
 *      本文件任何一处都不出现 key 字面量，回执与错误里也不回显 key；
 *   3. **不许猜、不许重试轰炸** —— 网关不可达 / 无凭据 / 上游报错，各回各的 reason，
 *      本服务**只发一次**请求，不做自动重试；
 *   4. **不许把「服务说完了」说成「图上就是这样」** —— 回执里的 model 是**网关回显的名字**，
 *      不是本机独立确认过的上游身份（见 reports/weak-model/glm-vision-probe-20261214.md 的诚实留痕）；
 *   5. 不在本服务里做任何编排 —— 它只回答「这张图上有什么」，不推进任何状态。
 */

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

/** env 键名：OpenAI 兼容 chat completions 端点（base URL 或完整端点）。 */
export const VISION_LLM_URL_ENV = 'SX_VISION_LLM_URL';
/** env 键名：凭据（Bearer）。 */
export const VISION_LLM_KEY_ENV = 'SX_VISION_LLM_KEY';
/** env 键名：凭据文件路径（文件内容即 key；0600，不进仓库）。 */
export const VISION_LLM_KEY_FILE_ENV = 'SX_VISION_LLM_KEY_FILE';
/** env 键名：默认视觉模型名。 */
export const VISION_LLM_MODEL_ENV = 'SX_VISION_LLM_MODEL';
/** env 键名：额外允许的图片根目录（`:` 分隔的绝对路径）。 */
export const VISION_ALLOWED_ROOTS_ENV = 'SX_VISION_ALLOWED_ROOTS';
/** env 键名：回包 token 上限（推理型模型会把预算吃在思考上 —— 2026-12-14 真机实测）。 */
export const VISION_MAX_TOKENS_ENV = 'SX_VISION_MAX_TOKENS';
/** env 键名：请求超时（ms）。 */
export const VISION_TIMEOUT_MS_ENV = 'SX_VISION_TIMEOUT_MS';

/** 缺省网关（本机 new-api，OpenAI 兼容 `/v1`）。 */
export const DEFAULT_VISION_BASE_URL = 'http://127.0.0.1:3000/v1';
/** 缺省视觉模型（GLM 系；网关侧标注名，见 §禁止事项 4）。 */
export const DEFAULT_VISION_MODEL = 'glm-5.4';
/** 缺省 key 文件（本机既有配置；可被 env 覆盖）。 */
export const DEFAULT_VISION_KEY_FILE = '.openclaw/newapi-key';
/** 请求超时（ms）。why 60s：视觉请求比文本慢一个量级，但仍要封顶，别让 MCP 调用挂死。 */
export const DEFAULT_VISION_TIMEOUT_MS = 60_000;
/** 单图字节上限（8MB）—— 超了直接拒（base64 还会再涨 4/3）。 */
export const MAX_VISION_IMAGE_BYTES = 8 * 1024 * 1024;
/** 回包 token 上限。why 2000：推理型模型会把预算吃在思考上（2026-12-14 真机实测：1200 时 glm-5.3-flash
 *  推理吃光预算、content 返空串 ⇒ 一次白跑；2000 是同一张图上留够余量的下限）。 */
export const DEFAULT_VISION_MAX_TOKENS = 2000;

/**
 * 随提问一起送去的固定前缀 —— 压幻觉的一根「栏杆」。
 *
 * why 要写死：视觉模型最常见的失败模式是**把界面里没有的东西说成有**（评审截图时最伤）；
 * 明确要求「只说看得见的、不确定就说不确定」能显著降低这一类输出。
 * 问句本身由调用方给，这段前缀是**服务口径**，不改变问句语义。
 */
export const VISION_SYSTEM_PROMPT = [
  '你是一个界面细节观察助手。依据给定截图回答问题。',
  '硬要求：',
  '1) 只描述截图里确实存在的内容（文字、控件、数量、颜色、位置）；',
  '2) 看不清或不确定的地方，明说「看不清 / 不确定」，不要猜；',
  '3) 数字要数清楚，文字要抄原样（中文原文照抄，不要翻译）；',
  '4) 回答用中文，简明扼要，不要复述问题。',
].join('\n');

/** 失败原因（机器可读；工具层据此选错误码）。 */
export type VisionFailureReason =
  | 'no_credentials'
  | 'gateway_unreachable'
  | 'upstream_error'
  | 'bad_response';

export interface VisionFailure {
  /** 失败原因（机器可读）。 */
  readonly reason: VisionFailureReason;
  /** 面向人的一句话。 */
  readonly message: string;
  /** 同样的输入重试是否可能成功。 */
  readonly retryable: boolean;
  /** 面向模型的下一步。 */
  readonly hint: string;
}

/** 图片引用（解析 + 校验之后的事实）。 */
export interface VisionImageRef {
  /** 绝对路径（realpath 之后）。 */
  readonly absolutePath: string;
  /** 相对仓库根的路径（回执里只给这个，不泄露本机目录结构）。 */
  readonly repoRelativePath: string;
  /** 字节数。 */
  readonly bytes: number;
  /** MIME 类型（按魔数判，不信扩展名）。 */
  readonly mimeType: string;
  /** 文件内容（读过一次就带着，省一趟；不进任何回执）。 */
  readonly content: Uint8Array;
}

/** 非路径类的入参问题（目前只有「问题为空」）—— 工具层同样映射成 invalid_arguments。 */
export class VisionInputError extends Error {
  readonly reason = 'invalid_input';
  readonly hint: string;

  constructor(message: string, hint: string) {
    super(message);
    this.name = 'VisionInputError';
    this.hint = hint;
  }
}

/** 成功回执的数据段。 */
export interface VisionDescribeData {
  /** 服务返回的描述文本（**模型说的**，不是本机确认过的事实）。 */
  readonly description: string;
  /** 模型名（**网关回显**的名字；不是本机独立确认过的上游身份）。 */
  readonly model: string;
  /** 来源标注：本服务的上游固定是本机 new-api 网关。 */
  readonly source: 'new-api';
  /** 端点（不含凭据）。 */
  readonly endpoint: string;
  /** 图片事实。 */
  readonly image: {
    readonly path: string;
    readonly bytes: number;
    readonly mime_type: string;
  };
  /** 用量（网关回报时有就有）。 */
  readonly usage?: {
    readonly prompt_tokens?: number;
    readonly completion_tokens?: number;
    readonly total_tokens?: number;
  };
}

export type VisionDescribeOutcome =
  | { readonly ok: true; readonly data: VisionDescribeData }
  | { readonly ok: false; readonly error: VisionFailure };

/** 视觉理解的只读服务（工具层经宿主端口拿它）。 */
export interface VisionDescribeService {
  describe(input: {
    readonly imagePath: string;
    readonly question: string;
    readonly model?: string;
  }): Promise<VisionDescribeOutcome>;
}

/** 路径类失败原因。 */
export type VisionPathFailureReason =
  | 'path_not_allowed'
  | 'file_not_found'
  | 'not_an_image'
  | 'image_too_large';

/** 路径类失败 —— 工具层映射成 invalid_arguments（入参不合法，不是服务故障）。 */
export class VisionPathError extends Error {
  readonly reason: VisionPathFailureReason;
  readonly hint: string;

  constructor(reason: VisionPathFailureReason, message: string, hint: string) {
    super(message);
    this.name = 'VisionPathError';
    this.reason = reason;
    this.hint = hint;
  }
}

/** fs 替身的形状（单测注入用；缺省用 node:fs）。 */
export interface VisionFs {
  readonly realpathSync: (target: string) => string;
  readonly existsSync: (target: string) => boolean;
  readonly statSync: (target: string) => { readonly size: number; readonly isFile: () => boolean };
  readonly readFileSync: (target: string) => Uint8Array;
}

/** fetch 替身的形状（单测注入用；缺省用全局 fetch）。 */
export type VisionFetchImpl = (input: string, init?: RequestInit) => Promise<Response>;

/** node:fs 的默认实现。 */
export const DEFAULT_VISION_FS: VisionFs = {
  realpathSync: (target: string) => fs.realpathSync(target),
  existsSync: (target: string) => fs.existsSync(target),
  statSync: (target: string) => fs.statSync(target),
  readFileSync: (target: string) => fs.readFileSync(target),
};

export interface VisionConfig {
  /** 端点（base URL）。 */
  readonly baseUrl: string;
  /** 凭据（null = 本机没配 —— 如实报 no_credentials，不猜）。 */
  readonly apiKey: string | null;
  /** 凭据来源（诊断用；不含 key 本身）。 */
  readonly keySource: 'env' | 'file' | 'none';
  /** 默认模型名。 */
  readonly model: string;
}

/** env 里取一个正整数（取不到 / 非正数 ⇒ null，让缺省值兜底）。 */
function positiveIntFromEnv(
  env: Record<string, string | undefined>,
  key: string
): number | undefined {
  const raw = env[key]?.trim();
  if (!raw) return undefined;
  const value = Number(raw);
  if (!Number.isInteger(value) || value <= 0) return undefined;
  return value;
}

/** 缺省 key 文件的绝对路径（`~/.openclaw/newapi-key`）。 */
export function defaultVisionKeyFilePath(homeDir: string = os.homedir()): string {
  return path.join(homeDir, ...DEFAULT_VISION_KEY_FILE.split('/'));
}

/**
 * 解析视觉服务的配置 —— **三件套缺任一都不猜**。
 *
 * why 缺凭据要如实说「没有」而不是「发出去看看」：本机网关无凭据时会回 401，
 * 白跑一次往返还留一条误导性的错误记录。凭据来源两处：env 直给，或本机 key 文件。
 */
export function resolveVisionConfig(
  env: Record<string, string | undefined>,
  options: { readonly fsImpl?: VisionFs; readonly homeDir?: string } = {}
): VisionConfig {
  const fsImpl = options.fsImpl ?? DEFAULT_VISION_FS;
  const baseUrl = env[VISION_LLM_URL_ENV]?.trim() || DEFAULT_VISION_BASE_URL;
  const model = env[VISION_LLM_MODEL_ENV]?.trim() || DEFAULT_VISION_MODEL;

  const envKey = env[VISION_LLM_KEY_ENV]?.trim();
  if (envKey) {
    return { baseUrl, apiKey: envKey, keySource: 'env', model };
  }

  const keyFile = env[VISION_LLM_KEY_FILE_ENV]?.trim()
    || defaultVisionKeyFilePath(options.homeDir);
  try {
    if (fsImpl.existsSync(keyFile)) {
      const content = Buffer.from(fsImpl.readFileSync(keyFile)).toString('utf8').trim();
      if (content.length > 0) {
        return { baseUrl, apiKey: content, keySource: 'file', model };
      }
    }
  } catch {
    // key 文件读不了 = 没有凭据（往下走 no_credentials 那条路，不把异常抛给调用方）。
  }
  return { baseUrl, apiKey: null, keySource: 'none', model };
}

/** 白名单根目录（相对仓库根的固定几处 + env 里显式配置的额外根）。 */
export function resolveVisionAllowedRoots(
  repoRoot: string,
  env: Record<string, string | undefined> = process.env,
  fsImpl: VisionFs = DEFAULT_VISION_FS
): readonly string[] {
  const roots: string[] = [
    path.join(repoRoot, 'reports'),
    path.join(repoRoot, 'workspace'),
  ];
  const extra = env[VISION_ALLOWED_ROOTS_ENV]?.trim();
  if (extra) {
    for (const one of extra.split(':')) {
      const trimmed = one.trim();
      if (trimmed.length > 0) roots.push(path.resolve(trimmed));
    }
  }
  return roots.filter((root) => fsImpl.existsSync(root));
}

/** 路径是否落在某个根之内（真前缀比较 —— `/a/reports-evil` 不算在 `/a/reports` 里）。 */
function isInsideRoot(candidate: string, root: string): boolean {
  if (candidate === root) return true;
  return candidate.startsWith(root.endsWith(path.sep) ? root : root + path.sep);
}

/** 按魔数判 MIME（不信扩展名 —— 改个后缀骗过白名单检查太容易了）。 */
export function detectImageMimeType(bytes: Uint8Array): string | null {
  if (bytes.length >= 8) {
    const png = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
    if (png.every((byte, index) => bytes[index] === byte)) return 'image/png';
    if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
    if (bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46) return 'image/gif';
    if (
      bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46
      && bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50
    ) {
      return 'image/webp';
    }
    if (bytes[0] === 0x42 && bytes[1] === 0x4d) return 'image/bmp';
  }
  return null;
}

export interface VisionPathOptions {
  /** 仓库根（相对路径按它解析；回执里的相对路径也按它算）。 */
  readonly repoRoot: string;
  /** 白名单根目录。 */
  readonly allowedRoots: readonly string[];
  /** fs 替身。 */
  readonly fsImpl?: VisionFs;
  /** 字节上限。 */
  readonly maxBytes?: number;
}

/**
 * 解析并校验一个图片路径 —— **白名单之外的路径一律拒**。
 *
 * why 要 realpath 再比：软链接是绕过白名单最省事的办法（指向 /etc/passwd 的链子照样落在
 * 「看起来在 reports/ 里」的路径下）。先 realpath 再做真前缀比较，链子与 `..` 一起挡住。
 */
export function resolveVisionImage(
  rawPath: string,
  options: VisionPathOptions
): VisionImageRef {
  const fsImpl = options.fsImpl ?? DEFAULT_VISION_FS;
  const maxBytes = options.maxBytes ?? MAX_VISION_IMAGE_BYTES;
  const trimmed = rawPath.trim();
  if (trimmed.length === 0) {
    throw new VisionPathError('path_not_allowed', '图片路径为空', '给一个非空的图片路径');
  }

  const absolute = path.resolve(options.repoRoot, trimmed);
  let real: string;
  try {
    real = fsImpl.realpathSync(absolute);
  } catch {
    throw new VisionPathError(
      'file_not_found',
      `图片不存在或读不到：${trimmed}`,
      '确认路径拼写与文件是否还在（相对路径按仓库根解析，绝对路径必须落在白名单目录内）'
    );
  }

  const roots = options.allowedRoots.map((root) => {
    try {
      return fsImpl.realpathSync(root);
    } catch {
      return root;
    }
  });
  const allowed = roots.some((root) => isInsideRoot(real, root));
  if (!allowed) {
    throw new VisionPathError(
      'path_not_allowed',
      `图片不在允许的目录内：${trimmed}`,
      '只允许读仓库的 reports / workspace 目录（及显式配置的额外根）里的图片；把图拷进去再问'
    );
  }

  const stat = fsImpl.statSync(real);
  if (!stat.isFile()) {
    throw new VisionPathError('not_an_image', `不是一个文件：${trimmed}`, '给一个图片文件（png / jpg / webp / gif）');
  }
  if (stat.size > maxBytes) {
    throw new VisionPathError(
      'image_too_large',
      `图片太大：${stat.size} 字节（上限 ${maxBytes}）`,
      '先压缩或裁剪到上限内再问'
    );
  }

  const bytes = fsImpl.readFileSync(real);
  const mimeType = detectImageMimeType(bytes);
  if (!mimeType) {
    throw new VisionPathError(
      'not_an_image',
      `不认识的图片格式：${trimmed}（按魔数判的，不看扩展名）`,
      '给 png / jpg / webp / gif / bmp 里的任意一种'
    );
  }

  const relative = path.relative(options.repoRoot, real);
  return {
    absolutePath: real,
    repoRelativePath: relative.startsWith('..') ? real : relative.split(path.sep).join('/'),
    bytes: bytes.byteLength,
    mimeType,
    content: bytes,
  };
}

/** 端点补全：base URL（以 /v1 结尾）→ 补 /chat/completions；其余原样。 */
export function visionChatCompletionsUrl(baseUrl: string): string {
  const trimmed = baseUrl.trim();
  if (trimmed.includes('/chat/completions')) return trimmed;
  return trimmed.endsWith('/v1') ? `${trimmed}/chat/completions` : trimmed;
}

export interface VisionServiceOptions {
  /** 端点（缺省从 env 解析）。 */
  readonly baseUrl?: string;
  /** 凭据（缺省从 env / key 文件解析）。 */
  readonly apiKey?: string;
  /** 默认模型（缺省从 env 解析）。 */
  readonly model?: string;
  /** fetch 替身（单测注入）。 */
  readonly fetchImpl?: VisionFetchImpl;
  /** 超时（ms）。 */
  readonly timeoutMs?: number;
  /** 仓库根（缺省 `process.cwd()`）。 */
  readonly repoRoot?: string;
  /** 白名单根目录（缺省按仓库根解析）。 */
  readonly allowedRoots?: readonly string[];
  /** fs 替身。 */
  readonly fsImpl?: VisionFs;
  /** env（缺省 `process.env`）。 */
  readonly env?: Record<string, string | undefined>;
  /** 回包 token 上限。 */
  readonly maxTokens?: number;
  /** 日志口（缺省静默）。 */
  readonly logger?: (line: string) => void;
}

/**
 * 构造视觉理解服务。
 *
 * why 构造期不抛错：缺凭据、端点没配都是**运行期事实**（本机状态），不是编程错误 ——
 * 服务照常构造，调用时如实回 no_credentials / upstream_error。
 */
export function createVisionDescribeService(
  options: VisionServiceOptions = {}
): VisionDescribeService {
  const env = options.env ?? process.env;
  const fsImpl = options.fsImpl ?? DEFAULT_VISION_FS;
  const repoRoot = options.repoRoot ?? process.cwd();
  const fetchImpl: VisionFetchImpl = options.fetchImpl ?? ((input, init) => fetch(input, init));
  const timeoutMs = options.timeoutMs ?? positiveIntFromEnv(env, VISION_TIMEOUT_MS_ENV) ?? DEFAULT_VISION_TIMEOUT_MS;
  const maxTokens = options.maxTokens ?? positiveIntFromEnv(env, VISION_MAX_TOKENS_ENV) ?? DEFAULT_VISION_MAX_TOKENS;
  const logger = options.logger ?? (() => undefined);

  const config = resolveVisionConfig(env, { fsImpl });
  const baseUrl = options.baseUrl?.trim() || config.baseUrl;
  const apiKey = options.apiKey?.trim() || config.apiKey;
  const defaultModel = options.model?.trim() || config.model;
  const allowedRoots = options.allowedRoots ?? resolveVisionAllowedRoots(repoRoot, env, fsImpl);

  const describe: VisionDescribeService['describe'] = async (input) => {
    const question = input.question.trim();
    if (question.length === 0) {
      throw new VisionInputError('问题为空', '给一个非空的问题（要问图上的什么）');
    }
    if (!apiKey) {
      return {
        ok: false,
        error: {
          reason: 'no_credentials',
          message: '本机没有配视觉服务的凭据（SX_VISION_LLM_KEY / key 文件都没读到）',
          retryable: false,
          hint: `在 env 里设 ${VISION_LLM_KEY_ENV}，或把凭据写到 ${VISION_LLM_KEY_FILE_ENV} 指向的文件（默认 ${DEFAULT_VISION_KEY_FILE}）；凭据不落仓库`,
        },
      };
    }

    const image = resolveVisionImage(input.imagePath, { repoRoot, allowedRoots, fsImpl });
    const dataUri = `data:${image.mimeType};base64,${Buffer.from(image.content).toString('base64')}`;
    const model = input.model?.trim() || defaultModel;
    const endpoint = visionChatCompletionsUrl(baseUrl);

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    let response: Response;
    try {
      response = await fetchImpl(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify({
          model,
          max_tokens: maxTokens,
          messages: [
            { role: 'system', content: VISION_SYSTEM_PROMPT },
            {
              role: 'user',
              content: [
                { type: 'text', text: question },
                { type: 'image_url', image_url: { url: dataUri } },
              ],
            },
          ],
        }),
        signal: controller.signal,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const aborted = controller.signal.aborted;
      logger(`vision: 网关不可达（${aborted ? '超时' : '连接失败'}）：${message}`);
      return {
        ok: false,
        error: {
          reason: 'gateway_unreachable',
          message: aborted
            ? `视觉网关请求超时（${timeoutMs}ms）`
            : `视觉网关不可达：${message}`,
          retryable: true,
          hint: aborted
            ? '网关忙时会更慢：稍后重试，或缩小图片（先裁剪再问）'
            : '确认本机 new-api 网关在跑（默认 http://127.0.0.1:3000），或用 env 改端点',
        },
      };
    } finally {
      clearTimeout(timer);
    }

    if (!response.ok) {
      const body = await response.text().catch(() => '');
      const retryable = response.status === 429 || response.status >= 500;
      logger(`vision: 上游报错 ${response.status}：${body.slice(0, 200)}`);
      return {
        ok: false,
        error: {
          reason: 'upstream_error',
          message: `视觉服务返回 ${response.status}`,
          retryable,
          hint: response.status === 401 || response.status === 403
            ? '凭据被拒：核对 key 文件里的凭据，或用 env 覆盖'
            : retryable
              ? '上游临时故障：稍后重试一次，别连打'
              : '请求被上游拒了（模型名 / 端点不对？）：核对 SX_VISION_LLM_URL 与模型名',
        },
      };
    }

    let payload: unknown;
    try {
      payload = await response.json();
    } catch {
      return {
        ok: false,
        error: {
          reason: 'bad_response',
          message: '视觉服务回包不是合法 JSON',
          retryable: true,
          hint: '网关可能指向了非 OpenAI 兼容端点：核对 SX_VISION_LLM_URL 后重试',
        },
      };
    }

    const record = payload as {
      readonly model?: unknown;
      readonly choices?: ReadonlyArray<{
        readonly finish_reason?: unknown;
        readonly message?: { readonly content?: unknown };
      }>;
      readonly usage?: {
        readonly prompt_tokens?: unknown;
        readonly completion_tokens?: unknown;
        readonly total_tokens?: unknown;
      };
    };
    const choice = record.choices?.[0];
    const content = choice?.message?.content;
    if (typeof content !== 'string' || content.trim().length === 0) {
      // 真机踩到的坑（2026-12-14）：推理型模型在 token 上限处被截断 ⇒ content 是空串、
      // finish_reason=length。这不是「回包坏了」，而是**预算不够** —— 两者的下一步不一样。
      const truncated = choice?.finish_reason === 'length';
      return {
        ok: false,
        error: {
          reason: 'bad_response',
          message: truncated
            ? '视觉服务回包里没有描述文本（上游在 token 上限处被截断：推理吃光了预算）'
            : '视觉服务回包里没有描述文本',
          retryable: true,
          hint: truncated
            ? `调大 ${VISION_MAX_TOKENS_ENV}（或换个模型）后重试 —— 这次不是图片或服务坏了，是输出预算不够`
            : '换个模型名重试（该模型可能不支持图片输入或没返回文本）',
        },
      };
    }

    const usage = record.usage;
    const numeric = (value: unknown): number | undefined =>
      typeof value === 'number' && Number.isFinite(value) ? value : undefined;

    return {
      ok: true,
      data: {
        description: content.trim(),
        model: typeof record.model === 'string' && record.model.length > 0 ? record.model : model,
        source: 'new-api',
        endpoint,
        image: {
          path: image.repoRelativePath,
          bytes: image.bytes,
          mime_type: image.mimeType,
        },
        usage: {
          prompt_tokens: numeric(usage?.prompt_tokens),
          completion_tokens: numeric(usage?.completion_tokens),
          total_tokens: numeric(usage?.total_tokens),
        },
      },
    };
  };

  return { describe };
}
