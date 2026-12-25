# 可灵 MCP 工具协议与示例

CLI 是可灵后端 MCP server 的薄客户端：业务调用由 CLI 统一封装并发往后端 MCP 工具（传输与鉴权细节由 CLI 处理，无需关心）。本文档是工具协议速查；字段速查见 [`reference.md`](./reference.md)。

## 工具清单

| # | 工具名 | 分组 | 同步性 | 触达下游 | 一句话说明 |
|---|--------|------|--------|----------|------------|
| 1 | `who_am_i` | 能力发现 | 同步 | 否 | 身份 + 各生成工具可用模型与参数规格 |
| 2 | `text_to_image` | 生成 | **异步** | 是 | 文生图，返回 `generationId`，需轮询 `query_tasks` |
| 3 | `image_to_image` | 生成 | **异步** | 是 | 参考图 + prompt 生图（需 inputs），返回 `generationId` |
| 4 | `text_to_video` | 生成 | **异步** | 是 | 文生视频，返回 `generationId`，需轮询 `query_tasks` |
| 5 | `image_to_video` | 生成 | **异步** | 是 | 图生视频（需 inputs），返回 `generationId` |
| 6 | `omni_ref_video` | 生成 | **异步** | 是 | 全能参考混排（图/视频/音频/主体），返回 `generationId` |
| 7 | `query_tasks` | 任务查询 | 同步 | 是 | 按 `generationId` 查询生成状态与最终资源 URL |
| 8 | `file_upload` | 文件上传 | 同步 | 是 | 申请一次性上传票据；文件字节由调用方自行上传（两步式，见下） |
| 9 | `element_create` / `element_list` / `element_get` / `element_update` / `element_delete` | 主体素材 | 同步 | 是 | 可复用 Element 的完整生命周期 |
| 10 | `motion_library_list` | 动作素材 | 同步 | 是 | 列出当前用户保存的动作素材 |
| 11 | `motion_control` | 生成 | **异步** | 是 | 主体图 + 动作视频或 motionId 生成视频 |
| 12 | `feedback` | 反馈 | 同步 | 是 | 上报卡住、计费异常或意外结果 |
| 13 | `query_membership_and_credits` | 商业化 | 同步 | 是 | 查询会员身份与可用灵感值（身份取自 JWT，无参数） |
| 14 | `skill_catalog` | 创作技能 | 同步 | 是 | 列出 workflows，按 id 读取 content/files，按 id + path 读取包内文件 |
| 15 | `text_to_audio` | 生成 | **异步** | 是 | 文生音频（快速 / 专业），可引用音色，返回 `generationId` |
| 16 | `audio_edit` | 生成 | **异步** | 是 | 编辑一条 `canEdit=true` 的专业音频作品，返回新 `generationId` |
| 17 | `voice_create` / `voice_list` / `voice_update` / `voice_delete` | 音色素材 | 同步 | 是 | 个人音色的创建、列表（含官方音色）、改名与删除 |
| 18 | `draft_to_final_video` | 生成 | **异步** | 是 | 将一条 `canUpscaleFinal=true` 的可灵 4.5 Preview 480p 样片升级为 1080p 正片，返回新 `generationId` |

> `kling-plugin <command> --help` 对上述 MCP-backed 命令会尽量实时读取该工具的 `tools/list` 声明（工具说明 + inputSchema）；完整模型清单与参数规格仍以 `who_am_i` 为准。示例：`kling-plugin image_to_image --help`。

## who_am_i

请求参数：无（身份取自 JWT）。返回示例：

```json
{
  "user": { "userId": 10000001 },
  "availableModels": {
    "text_to_image": [
      {
        "model": "kling-image-v3_0",
        "arguments": [
          { "name": "prompt", "required": true, "description": "Text prompt describing the image to generate" },
          { "name": "kolors_version", "required": false, "default": "3.0" },
          { "name": "img_resolution", "required": false, "default": "2k" },
          { "name": "aspect_ratio", "required": false, "default": "3:4" },
          { "name": "imageCount", "required": false, "default": "1", "description": "Number of images, max 9" }
        ],
        "inputs": []
      }
    ]
  },
  "authMode": "oauth"
}
```

- 模型名、参数、默认值均以**运行时返回**为准（服务端配置）。
- `arguments[]`：`required` 必填恒无默认值；`allowedValues` 不出现表示不限制；选填缺省时服务端回填 `default`。

## 生成类工具通用协议

9 个生成工具（含 `omni_ref_video` / `draft_to_final_video` / `motion_control` / `text_to_audio` / `audio_edit`）共用同一套入参信封与返回结构：

```json
{
  "model": "kling-image-v3_0",
  "arguments": [
    { "name": "prompt", "value": "two kids singing while running" },
    { "name": "imageCount", "value": "1" }
  ],
  "inputs": [
    { "name": "input", "inputType": "URL", "url": "https://cdn.example.com/ref.png" }
  ]
}
```

- `model` 必填，必须来自 who_am_i 该工具的清单。
- `arguments[].value` **一律为字符串**；省略选填项由服务端回填默认值。
- `inputs[].inputType` 为 `"URL"`，或槽位 `allowedInputTypes` 含 `VOICE_ID` 时用 `{ "name", "inputType": "VOICE_ID", "voiceId" }` 引用音色（CLI `--voice`）；`url` 须公网可访问：外部公网 URL（CDN / 外链、此前任务返回的 `works[].url`）直接使用，本地文件先 `file_upload` 换取 URL。`text_to_*` 通常无 inputs。
- 可选追踪参数（纯埋点、不参与校验、不透传下游；以 `tool_list` 的 inputSchema 声明为准）：`taskTraceId`（全部工具；CLI 全局 flag `--task-trace-id`，同一任务链复用同一 ID，不传时 CLI 静默生成 UUIDv7（标准带连字符格式））、`rationale`（9 个生成工具；CLI flag `--rationale`，说明创作意图与参数理由，不传时 CLI 自动传空串）。

服务端在转发下游（扣费）前做本地校验，任一不过即报参数错误（**聚合列出所有问题项**）：model 在清单内、argument 名非空/不重复/已声明、必填不缺、值域命中、inputs 同理。

返回（GenerationSubmitResult）：

```json
{
  "generationId": "Qk1Zb3VyT3BhcXVlR2VuZXJhdGlvbklkRXhhbXBsZQ",
  "status": "submitted",
  "creditsConsumed": 10,
  "message": "Generation submitted. Poll query_tasks with this generationId to get the result."
}
```

## 参数绑定

准备生成时，对照用户要求核对最终 CLI 命令或 MCP 请求。只有选定模型声明支持对应设置和首帧时，以下 7 秒、9:16 首帧视频示例才适用。CLI 使用独立参数，并显式绑定首帧槽位：

```bash
kling-plugin image_to_video --model <实时模型名> --input first_image=./first-frame.png --duration 7 --aspectRatio 9:16 "主体缓慢转身，镜头保持平稳"
```

原生 MCP 使用实时 `inputSchema`。若工具采用当前的 `arguments` 名值数组，单项仅含 `name` 和 `value`，素材独立绑定到 `inputs`：

```json
{
  "model": "<实时模型名>",
  "arguments": [
    { "name": "prompt", "value": "主体缓慢转身，镜头保持平稳" },
    { "name": "duration", "value": "7" },
    { "name": "aspect_ratio", "value": "9:16" }
  ],
  "inputs": [
    { "name": "first_image", "inputType": "URL", "url": "https://cdn.example.com/first-frame.png" }
  ]
}
```

- 分辨率、数量和声音也分别绑定到选定模型声明的字段。未提供某个音乐提示字段，无法保证没有音乐。

## V4 Preview

以下示例覆盖标准版和 Flash 的 `text_to_video`、`image_to_video`、`omni_ref_video` 三个入口，按账号实时清单选择对应模型：

| 模型 | `--model` |
|---|---|
| 标准版 | `kling-video-v4_0` |
| Flash | `kling-video-v4_0_flash` |

先用 `kling-plugin who_am_i` 确认目标模型可用、参数和限制。下表是国内站 MCP `1.3.3` 的历史示例，国内与海外均以当前账号返回为准。

### 三个入口

| 入口 | prompt | 标准版素材输入 | Flash 素材输入 | 两者的宽高比参数 |
|---|---|---|---|---|
| `text_to_video` | 必填 | 无参考素材、无主体参数 | 无参考素材、无主体参数 | `auto`（默认）、`16:9`、`9:16`、`1:1`、`21:9` |
| `image_to_video` | 字段必填，允许显式空字符串（以实时模型为准） | `first_image`、`tail_image`、`keyframe_1..10` 均可选，图片合计最多 10 张 | 仅一个 `first_image`，必填；不接尾帧、中间帧或主体 | `16:9`、`9:16`、`1:1`、`21:9`；有首帧且用户未指定比例时可省略以跟随首帧，不接受 `auto` |
| `omni_ref_video` | 必填 | 图、视频、主体均可选，合计最多 15 个 | 图、视频、主体均可选，合计最多 15 个 | `auto`（默认）、`16:9`、`9:16`、`1:1`、`21:9` |

### 参数与限制对照

| 参数或限制 | 标准版 | Flash |
|---|---|---|
| `duration`（三个入口） | 3–30 秒，默认 10 | 3–20 秒，默认 10 |
| `resolution`（三个入口） | 720p/1080p，默认 720p，按账号权限 | 仅 720p，默认 720p |
| `imageCount`（三个入口） | 1–4，默认 1 | 1–4，默认 1 |
| 全能参考图片槽位 | `image_1..10`，最多 10 张 | `image_1..10`，最多 10 张 |
| 全能参考视频槽位 | `video_1..5`，最多 5 段 | `video_1..5`，最多 5 段 |
| 全能参考主体 | 最多 7 个，其中视频主体最多 3 个 | 最多 7 个，其中视频主体最多 3 个 |
| 全能参考合计上限 | 图、视频、主体合计最多 15 个 | 图、视频、主体合计最多 15 个 |
| 全能参考输入视频时长 | 每段 3–30 秒；视频与视频主体合计 3–30 秒 | 每段 3–20 秒；视频与视频主体合计 3–20 秒 |

`imageCount` 表示输出视频数，不是输入图片数。两者当前都不支持 4K；用户未指定参数时由服务端补默认值。

全能参考另有以下参数；两个模型的文生视频和图生视频入口均未声明这些参数：

| 参数 | 两个模型的当前声明 |
|---|---|
| `elements` | 可选；JSON 数组，每项 `{id, bindName, type}`，先 `element_get` 确认 `type` 为 `image` 或 `video`，在 prompt 中用 `<<<id>>>` 引用 |
| `prefer_multi_shots` | 默认 `true`，当前只允许 `true` |
| `enable_audio` | 默认 `true`，允许 `true` / `false`，表示生成新的同步音频 |
| `keepOriginalSound` | 默认 `false`，允许 `true` / `false`，表示保留参考视频原声 |

`enable_audio` 与 `keepOriginalSound` 不能同时为 true。保留原声时显式传 `--keepOriginalSound true --enableAudio false`；生成新音频时用 `--enableAudio true --keepOriginalSound false`。

### 标准版示例

```bash
# 文生视频
kling-plugin text_to_video --model kling-video-v4_0 "无人机掠过雪山" --poll 300

# 仅尾帧：首帧可选；prompt 字段必填但允许空字符串，组合由服务端校验
kling-plugin image_to_video --model kling-video-v4_0 --tailImage ./last.jpg --prompt "" --poll 300

# 首帧、中间帧、尾帧自由组合，图片总数最多 10 张
kling-plugin image_to_video --model kling-video-v4_0 \
  --input first_image=./first.jpg --input keyframe_1=./middle.jpg \
  --input tail_image=./last.jpg "镜头平滑推进" --poll 300

# 各帧 required:false 不代表服务端接受无图组合；普通纯文本需求走文生视频
kling-plugin text_to_video --model kling-video-v4_0 "雨夜霓虹街道" --poll 300

# 全能参考：图 + 视频，保留参考视频原声
kling-plugin omni_ref_video --model kling-video-v4_0 --image ./ref.jpg --video ./clip.mp4 \
  --keepOriginalSound true --enableAudio false "图片1的角色跟随视频1的运镜" --poll 300

# 全能参考：素材可选，也可只传提示词
kling-plugin omni_ref_video --model kling-video-v4_0 "海边日落的长镜头" --poll 300
```

### Flash 示例

```bash
# 文生视频
kling-plugin text_to_video --model kling-video-v4_0_flash "无人机掠过雪山" --poll 300

# 图生视频：必须提供首帧；模型要求 prompt 字段但允许空值时，显式传空字符串
kling-plugin image_to_video --model kling-video-v4_0_flash --input first_image=./first.jpg --prompt "" --poll 300

# 全能参考：图 + 视频，保留参考视频原声
kling-plugin omni_ref_video --model kling-video-v4_0_flash --image ./ref.jpg --video ./clip.mp4 \
  --keepOriginalSound true --enableAudio false "图片1的角色跟随视频1的运镜" --poll 300

# 全能参考：素材可选，也可只传提示词
kling-plugin omni_ref_video --model kling-video-v4_0_flash "海边日落的长镜头" --poll 300
```

Flash 的 `image_to_video` 不支持 `--tailImage`、`keyframe_*`、多张 `--image` 或不带首帧的纯文本调用。Flash 的多图、视频和主体参考走 `omni_ref_video`，素材限制按该入口单独计算。

两个模型的 `image_to_video` 都不能混用 `--input` 与 `--image` / `--tailImage`。有首帧时默认跟随首帧比例；除非用户要求，否则不传宽高比。标准版通过 `--input` 指定中间帧；Flash 若用 `--input`，只能指定必填的 `first_image`。

### 全能参考的共同约束

- 两者均支持由 `element_get` 确认类型的图片/视频主体；使用 `elements` 绑定。文生视频和关键帧入口不绑定主体。
- 独立音频按所选模型的实时 `audio_N` 槽位判断：新声明中标准 4.0 支持 `audio_1..3`，Flash 未声明；尚未上线音频的连接仍不能传音频。CLI 自动上传本地音频，公网 URL 直接透传。音画同步和保留视频原声由上面的音频参数控制，与独立音频槽位分开。
- 输入图片每张最多 30MB，视频每段最多 300MB；模型说明中的素材比例范围为 2:5–5:2。视频时长按上表区分标准版与 Flash，文件时长、大小、比例由服务端校验。
- **两个模型的全能参考都按秒计费，提交前需告知用户：输入视频时长也纳入总计费时长。**

所有限制以 `who_am_i` 的实时模型声明为准。

```bash
# 先确认标准 4.0 声明 audio_1、audio_2；本地音频自动上传，计入素材合计上限
kling-plugin who_am_i --tools omni_ref_video
kling-plugin omni_ref_video --model kling-video-v4_0 --image ./ref.jpg \
  --audio ./voice.mp3 --input audio_2=./music.mp3 \
  "图片1的角色按音频1说话，使用音频2的音乐" --poll 300
```

## 可灵 4.5 Preview 与样片转正片（Kling 4.5 Preview）

`kling-video-v4_5_preview` 支持 `text_to_video`、`image_to_video`（仅首帧 `first_image`，或首帧+尾帧 `first_image`+`tail_image`；`first_image` 必填，**不支持仅尾帧**）与 `draft_to_final_video`：

- **可见性与默认选型（严格以实时 `who_am_i` 为准）**：只要实时 `who_am_i` 返回了 `kling-video-v4_5_preview`，**会员与非会员均可直接使用**；用户未指定模型且需求适配文生视频或首帧/首尾帧图生视频时，**优先默认选用 `kling-video-v4_5_preview`**，直接沿用当前账号实时 `who_am_i` 声明的默认规格（国内与海外会员默认 `1080p` + `30` 秒，非会员默认 `480p` 样片 + `10` 秒），**严禁凭非会员身份在本地提前拦截或自行降级为 `kling-video-v4_0`**。仅当 `who_am_i` 未返回 `kling-video-v4_5_preview`，或用户明确请求的会员档位/功能（如非会员请求 `1080p`、`30s`/`31–45` 秒或 `draft_to_final_video`）被服务端拒绝并返回 `"This feature is not available for the current account tier."` / `AUTH.MembershipNeed` 时，同时提供两种方案：① 升级会员（优先用动态链接，或官网会员计划页 `https://klingai.com/app/membership/membership-plan?r=26`）；② 沿用当前账号实时支持的 `kling-video-v4_5_preview` 规格（如 `480p`/`10s`）或改用当前账号 `who_am_i` 中的其他可用模型（如 `kling-video-v4_0` / `kling-video-v4_0_flash`），经用户确认后执行。
- `duration`：3–45 秒（步长 1 秒；会员默认 `30` 秒，非会员默认 `10` 秒；用户未指定时长时直接沿用实时 `who_am_i` 默认值，不手动覆盖）。
- `resolution`：会员默认 **`1080p`**（可选 `480p` 样片 / draft），非会员默认 **`480p`** 样片；用户未明确指定分辨率时直接沿用 `who_am_i` 默认值，不向非会员强传 `1080p`。
- `aspect_ratio`：`auto`（智能，默认）、`21:9`、`16:9`、`4:3`、`1:1`、`3:4`、`9:16`。
- `imageCount`：`1`–`4`（默认 `1`，多条输出需会员权益）。
- 支持通过提示词原生生成声音与音效，无需单独开关参数。
- **纯多图参考**：若实时 `skill_catalog` 存在 `kling-45-preview-multi-image-ref-video`，先调用 `skill_catalog` 读取该远端 Skill，按其流程将多张参考图无水印拼成一张参考图板作为 `first_image` 送入 `image_to_video`（CLI 可附带 `--workflowSource kling-45-preview-multi-image-ref-video`）。
- 不支持仅尾帧、参考音频、参考视频、Element 主体或多帧中间关键帧（`keyframe_*`），涉及这些素材组合请改用 `omni_ref_video`（`kling-video-v4_0`）。

```bash
# 能力发现
kling-plugin who_am_i --tools text_to_video --tools image_to_video --tools draft_to_final_video

# 文生视频（国内/海外会员默认 1080p、30 秒；如需生成 480p 样片可显式加 --resolution 480p）
kling-plugin text_to_video --model kling-video-v4_5_preview "暮色海边跟拍冲浪者，海浪拍岸" --poll 300
kling-plugin text_to_video --model kling-video-v4_5_preview --resolution 480p "暮色海边跟拍冲浪者，海浪拍岸" --poll 300

# 首帧 / 首尾帧图生视频（first_image 必填，不支持仅尾帧；提供首帧时允许 --prompt ""）
kling-plugin image_to_video --model kling-video-v4_5_preview --image ./first.jpg --prompt "" --poll 300
kling-plugin image_to_video --model kling-video-v4_5_preview --image ./first.jpg --tailImage ./last.jpg "镜头平稳推进" --poll 300

# 多图参考生视频（先通过 skill_catalog 读取 kling-45-preview-multi-image-ref-video 拼成无水印参考图板，再作为 first_image 提交并透传 workflowSource）
kling-plugin skill_catalog --id kling-45-preview-multi-image-ref-video
kling-plugin image_to_video --model kling-video-v4_5_preview --image ./ref-sheet.png --workflowSource kling-45-preview-multi-image-ref-video --duration 10 "参考图板前缀 + 方位指代与正片描述" --poll 300

# 样片转正片：使用 query_tasks 返回的 canUpscaleFinal=true 的最新 workRef（不传提示词或素材；需会员权益）
kling-plugin draft_to_final_video --model kling-video-v4_5_preview --source_work WORK_REF --poll 300
```

MCP `draft_to_final_video` 入参示例：

```json
{"model":"kling-video-v4_5_preview","arguments":[{"name":"source_work","value":"WORK_REF_FROM_QUERY_TASKS"}]}
```

- 480p 样片在 `query_tasks` 的 `works[]` 中返回 `sampleInfo`（如 `isSample: true`、`expireTip`）与 `canUpscaleFinal`；交付时一并提示样片有效期。
- 非会员或不支持账号调用 `draft_to_final_video` 时服务端返回 `"This feature is not available for the current account tier."`（`AUTH.MembershipNeed`），属于会员等级校验拦截（未扣费）：不重试、不重新登录，提供升级会员（官网会员计划页）或降级用当前可用模型重新生成两种方案。
- 视频修改边界：可灵无单独 `video_edit` 工具，视频修改统一走 `omni_ref_video`（`--model kling-video-v4_0 --video <works[].url|本地文件>`，不传 `workRef`）；`omni_ref_video` 要求输入视频短边 `shortEdgePx >= 700` 且时长 3–30 秒，因此 480p 样片不支持直接修改（需先通过 `draft_to_final_video` 转 1080p 正片），1080p 且时长 ≤30 秒的作品可用 `omni_ref_video` 修改，>30 秒的 1080p 视频不支持修改。

## 音频与音色（Kling Audio 1.0）

```bash
# 能力与音色
kling-plugin who_am_i --tools text_to_audio --tools audio_edit
kling-plugin voice_list                                   # userVoices[] 个人 / ttsVoices[] 官方
kling-plugin voice_create --url ./narrator.wav --name "旁白"  # 本地文件自动上传，返回 id

# 快速模式纯文本（默认 mode=fast，count=1）
kling-plugin text_to_audio --model kling-audio-v1_0 "成年女性用普通话说：欢迎收听今日节目。" --poll 180

# 专业模式 + 个人/官方音色；<<<audio_1>>> 对应第一个 --voice
kling-plugin text_to_audio --model kling-audio-v1_0 --mode pro --voice VOICE_ID \
  "<<<audio_1>>>说：欢迎收听今日节目。背景播放轻柔钢琴声。" --poll 300

# 编辑专业作品：源作品占 audio_1，追加音色从 voice_2 起
kling-plugin audio_edit --model kling-audio-v1_0 --source_work WORK_REF --voice OFFICIAL_ID \
  "请用<<<voice_2>>>平静地说：欢迎收听今日节目。保留轻柔的钢琴背景。" --poll 300

# 按格式下载（快速=整轨单文件，专业/编辑=四轨 ZIP）
kling-plugin query_tasks GENERATION_ID --workRef WORK_REF --format MP3

# Omni 视频引用音色（槽位须声明 VOICE_ID；可与 --audio 混用）
kling-plugin omni_ref_video --model kling-video-v4_0 --image ./ref.jpg --voice VOICE_ID "图片1的角色用音频1的音色说：你好" --poll 300
```

MCP 入参示例：

```json
{"model":"kling-audio-v1_0","arguments":[{"name":"prompt","value":"<<<audio_1>>>说：欢迎收听今日节目。"},{"name":"mode","value":"pro"},{"name":"count","value":"1"}],"inputs":[{"name":"audio_1","inputType":"VOICE_ID","voiceId":"ID_FROM_VOICE_CREATE"}]}
```

```json
{"generationId":"GENERATION_ID","download":{"workRef":"WORK_REF_FROM_QUERY_TASKS","format":"WAV"}}
```

- 快速模式最多 3 个参考音色，专业模式最多 10 个；`count` 取值以 `who_am_i` 与账号权益为准。提示词加权长度上限见 `who_am_i` 的 `maxWeightedLength`。
- `voice_create` 素材须为清晰单人人声，时长、大小与名称长度限制见 `tool_list` 中的工具说明（服务端前置校验）。
- 查询结果中的音频作品含 `audio_mp3` / `audio_wav` / `durationMs` / `canEdit` / `workRef` / `audioDownload`；`workRef` 每次查询可能变化，下载与编辑用最近一次查询的值。

## query_tasks

请求：`{ "generationId": "<generationId 原值>" }`。返回（已完成，实测状态为大写）：

```json
{
  "generationId": "AIUbOyYx...",
  "status": "COMPLETED",
  "createTime": 1781164986117,
  "finishTime": 1781165014373,
  "works": [
    {
      "status": "COMPLETED",
      "contentType": "image",
      "url": "https://cdn.example.com/.../out.png",
      "urlWithoutWatermark": "https://.../out_clean.png",
      "coverUrl": "https://.../cover.jpg",
      "coverUrlWithoutWatermark": "https://.../cover_clean.jpg"
    }
  ]
}
```

- `status` 为下游透传字符串，**按大小写不敏感处理**；中间态 `QUEUING`/`RUNNING`/`submitted`/`processing`，成功 `COMPLETED`/`PARTIAL_COMPLETED`/`succeed`。
- `generationId` 非法或非本人 → `Generation not found. Please verify the generationId.`

## file_upload（两步式）

第一步（MCP 工具，参数均选填但建议提供）：

```json
{ "filename": "photo.png", "contentType": "image/png", "size": 102400 }
```

返回 `{ "ticket": "...", "uploadUrl": "...", "expireAt": 1733900000 }`。

第二步（调用方自行执行，CLI 已封装）：向 `uploadUrl` 发 `multipart/form-data` POST，字段 `ticket`（票据）+ `file`（文件字节）。上传响应含文件 URL，可作为 `inputs[].url`。票据单次有效、过期作废。

## Element 主体

图片 Element 创建示例（本地路径由 CLI 先自动上传）：

```bash
kling-plugin element_create --name "Alice" --description "红发侦探" --tag 角色 \
  --cover ./front.png --secondary ./side.png
```

对应 MCP payload：

```json
{
  "name": "Alice",
  "description": "红发侦探",
  "resource": {
    "cover": "https://cdn.example/front.png",
    "secondary": [
      { "inputType": "URL", "name": "secondary_1", "url": "https://cdn.example/side.png" }
    ]
  },
  "tags": ["角色"]
}
```

视频 Element 将 `resource` 换为 `{ "video": "https://..." }`，可选 `voice`。`element_list` 无参数；`element_get` / `element_delete` 传 `{ "id": "..." }`。CLI 的 `element_update` 接受可选变更字段，内部先调用 `element_get` 并合成完整 payload；图片 Element 始终使用 `element_get` 返回的原 `cover`，用户不传 `--cover`。

## 动作库与动作控制

```bash
kling-plugin motion_library_list
kling-plugin motion_control --model kling-video-v3_0 --image ./subject.png --motionId 123 \
  --motionDirection image_direction --poll 300
```

`motion_control` 信封和其他生成工具相同。`inputs` 第一项为主体 `image`；使用动作视频时第二项为 `video`，使用动作库时在 `arguments` 中传 `motionId`。两种动作来源必须二选一。

## skill_catalog

只读发现和读取远端创作流程。先登录，再用 `kling-plugin tool_list` 确认当前 MCP 环境提供 `skill_catalog`。

```bash
kling-plugin skill_catalog
kling-plugin skill_catalog --id marketing-brand-film
kling-plugin skill_catalog --id marketing-brand-film --path SKILL.md
```

无参数返回 `workflows[]`（`id`、`name`、`description`、`version`、`tools`）。`--id` 使用列表中的精确 ID，不使用展示名；返回入口 `content` 和包内 `files`。`--path` 必须同时提供 `--id`，且从该技能的 `files` 中选择。缺值、空白值、未知选项和位置参数在鉴权前拒绝。CLI 原样返回服务端内容，包内路径属于远端技能包。用户要求使用技能生成作品时，Agent 应继续按返回的流程，将提示词与可选参考图／视频传给兼容的生成命令，并按原任务 ID 查询交付；目录命令本身不接收生成参数。

## feedback

```bash
kling-plugin feedback --summary "Generation completed with an empty works list" \
  --category EMPTY_OR_PARTIAL_RESULT --triggerMode user_initiated \
  --tool image_to_video --tool query_tasks --generationId <id>
```

该工具只上报反馈，不重试、不退款、不修复原任务；同一问题不要循环上报。

## query_membership_and_credits

请求参数：无业务参数（身份取自 JWT；实时 schema 可声明追踪字段 `taskTraceId`）。返回示例：

```json
{ "userId": 10000001, "membershipType": "NORMAL", "availableRemainCredits": 0 }
```

`membershipType`：`NORMAL` / `VIP` / `SVIP` / `SSVIP` / `SSSVIP`；`availableRemainCredits` 为用户可见的灵感值，无需换算。

> CLI 的 `account` 命令即此工具的直通调用。

```bash
kling-plugin account  # 查询已登录账号余额，不选择工作区
```

当前响应不标识工作区或计费归属，不能据此认定是个人 / 团队余额。不要给此命令添加工作区参数：已发布 0.2.3 会忽略额外参数，成功响应不表示选择生效。指定工作区的余额查询与扣费须等待服务端明确声明选择、权限和计费契约；验证流程见 [工作区边界](reference.md#个人--团队工作区权限与计费边界)。

## 工具发现（CLI `tool_list`）

用于查看后端 MCP server 当前实际暴露的工具元数据（`tools/list`），便于排障、确认灰度能力或读取工具 description 中的动态说明。

```bash
kling-plugin tool_list
```

返回示例：

```json
{
  "ok": true,
  "status": 200,
  "body": {
    "tools": [
      {
        "name": "text_to_image",
        "description": "Submit text-to-image generation.",
        "inputSchema": { "type": "object", "properties": { "prompt": { "type": "string" } } }
      }
    ]
  }
}
```

## 鉴权

鉴权全程由 `kling-plugin login`（浏览器 OAuth）封装，token 由 CLI 自动管理与续期。获取凭据**只有 `kling-plugin login` 这一种合法方式**，Agent 无需也不应手工构造任何鉴权请求或读取凭据内容。
