# 工具执行与结果交付

## 单一展示所有者（所有 Host，优先级最高）

同一次生成只能有一个“展示和刷新所有者”，否则会出现两张结果卡片或重复文字。

**1. MCP App widget 已挂载时，widget 是唯一所有者。** 走 MCP 通道，生成工具结果带 `_meta.ui.resourceUri` 且 Host 实现 MCP Apps iframe（卡片实际显示）时视为已挂载。**ChatGPT 例外：一律按未挂载处理**（视频卡片曾出现空白，模型无法确认卡片是否真的显示），走第 2 条；宁可多一份文字链接，也不能让用户拿不到成品。其余已挂载情形：
- 不为同一次提交调用 `query_tasks`、`query_result`，也不用 `--poll`；widget 在内部查询并原位刷新。
- 不再追加第二张卡片、缩略图、重复预览或重复的结果链接；只补一句简短状态（已提交/处理中），并把 `generationId` 显示为任务编号。
- 用户之后明确要求查看结果、查看进度或恢复已有任务时，才对原任务查询一次，并按「成品交付」给出链接。

**2. widget 未挂载时，才由文字结果承担展示。** CLI 通道、Host 不支持 MCP Apps、ChatGPT、卡片空白或加载失败时视为未挂载：按下文轮询原任务，并按「成品交付」提供链接，不因此重新生成或换通道。

**3. 通道唯一。** 一次任务只用一条通道，不并行走 CLI 或其他连接器，避免重复生成与重复扣费。额度预检（`query_membership_and_credits` / `account`）是只读查询，不产生展示，可照常执行。

## 生成前检查

- 生成前读取实时 `tools/list` 和 `who_am_i`（CLI 使用 `tool_list` 与 `who_am_i`）；同一会话已读取且没有不兼容迹象时可复用。`mcpVersion` 较新本身不阻断，也不要求新会话或重新登录；只有目标工具缺失、实时 schema 冲突或宿主明确提示工具列表过期时刷新声明，仍不兼容则报告并停止，保留当前需求与参数。
- 紧邻每次收费生成（含文生图、图生图、多步骤任务的每一步及已授权的重试）前，用同一账号和通道调用 `query_membership_and_credits`，CLI 使用 `account`。查询失败、工具不可用、无法确认本轮余额、余额非正数、本次实时预计消耗超过余额、服务明确拒绝额度或资格时停止提交，保留已准备的设置和素材。上传成功后也要经过这项检查。
- 资格仅按服务端明确返回的契约判断，不凭会员等级推断；未返回资格字段不等于无资格，也不证明权限。不得编造价格或把正余额当作足额保证，最终资格、额度和扣费由服务端校验。不得为绕过限制静默换模型、降低规格或重试，改变计费设置须先取得用户确认。
- 只读查询、上传和素材管理无需生成额度预检；保持原有计费授权与单次提交规则。

### 余额不足与充值

1. 保留原账号和通道、提示词、模型、规格、素材角色及原始引用，以及已知的 `generationId`、`taskTraceId` 和最近确认的提交状态。区分提交前暂停、服务明确拒绝和提交状态待确认。只有实时服务返回同一设置的预计消耗时才说明差额。
2. 优先提供当前连接在 `tools/list` 的工具描述或错误中返回、且适用于该账号区域的正式充值入口。CLI 用 `kling-plugin tool_list` 查看工具描述。未返回正式入口时，引导用户在 [region.md](../region.md) 的 `Website` 登录同一账号，从账号页面进入充值。请用户自行完成充值，再回当前会话回复「继续刚才的任务」。
3. 用户只说已充值时，可以查余额并说明当前状态。用户明确要求继续时，复用当前会话中唯一能确定的原任务，有多个候选时只问要继续哪一个。已有本次 `generationId` 时先用原区域、原通道查该编号并交付状态或成品，无需先查余额，也不再提交。没有编号且无法确认创建或扣费状态时，报告不确定并暂停。
4. 此前未发出生成请求且设置一致时，沿用原授权。此前已发出请求时，只有服务明确确认未创建且未扣费，用户明确要求按原设置继续才授权本次提交一次。核对原账号、模型、规格与素材，沿用仍有效的引用和原追踪编号。引用过期时从当前会话的原素材获取新引用，只请用户补无法恢复的素材。模型或付费规格需要改变时先让用户选择。紧邻提交再查余额，检查通过后提交一次。

## 调用约束

- 生成调用必须显式指定 `model`，CLI 使用 `--model <名称>`，原生 MCP 在请求顶层传 `model`，即使工具 Schema 未列为必填。逐字使用当前入口 `who_am_i` 返回的模型 ID，按实时声明填齐 `prompt`、规格等必填参数和素材槽位。仅在模型允许且符合用户意图时传空提示词。
- 生成会消耗灵感值。首次提交或按上节恢复时，使用用户对本次设置的明确授权，紧邻提交前仍须预检额度。准备方案与获取授权见[生成前检查](../SKILL.md#生成前检查)。每次授权只允许一次提交尝试，包括被拒绝、超时或响应不明的尝试。
- 生成返回 `generationId` 后先汇报已知编号和状态，再遵循「单一展示所有者」。CLI 通道需要持续等待时，使用 `kling-plugin query_tasks <generationId> [id2 ...] --poll=60`（批量任务可一次传多个 ID 并发查询/轮询；生成命令不带数值的 `--poll` 图片/音频默认 `120s`、视频类默认 `600s`）；只查一次时省略 `--poll`。需要直接保存到本地磁盘时可加 `--output <路径或目录>`（配合 `--no-watermark` 优先下载无水印链接；生成命令传 `--output` 会自动开启轮询，不可与 `--poll=0` 同用）。读取 `body.generations[].status` 和 `result`，超时后可以继续查原 ID。
- 原生 MCP 通道仅在明确的等待中状态（如 `QUEUING`、`RUNNING`、`PROCESSING`）继续查询原 ID。状态按大小写不敏感处理，`FAIL`、`FAILED` 和取消都立即停止。无法识别的状态保留原值并停止本轮等待。报告新确认的状态和服务端实际返回的原因；通用失败信息不足以定位某个参数或素材。依赖阶段等到原任务有可用产物再启动。
- 提交后没有已知 `generationId` 时，报告实际错误，以及尚不能确认的任务创建或扣费状态，然后结束。`query_tasks` 需要任务 ID，无法按 `taskTraceId` 或历史记录找回任务。余额没变或列表中没看到任务也不能证明提交失败。
- 用实际状态、已知任务编号、已提交设置和返回的成品链接报告结果。仅凭明确的扣费字段（如 `creditsConsumed`）报告实际扣费。提交一次、余额变化或轮询超时都不能换算成实际扣费。音画效果以实际检查为准。
- 完成后按下方「成品交付」展示预览和可点击的结果链接；需要无水印且响应提供时使用 `works[].urlWithoutWatermark`。
- 选定兼容的工具和模型后再准备本地素材。本地图片可直接传给图生类 CLI，由它负责上传。上传失败时停止提交。
- 原生 MCP 按实际模型绑定素材槽位（如图生图必填的 `image_1` 或图生视频的 `first_image`），`inputType` 按 Schema 的字面值填写（媒体链接填大写 `URL`，音色资产在槽位 `allowedInputTypes` 包含 `VOICE_ID` 时填 `VOICE_ID` 并传 `voiceId`）。CLI 与原生 MCP 均使用上传成功响应的完整素材 URL。保留路径、查询串、参数顺序和转义，避免预览截断、改写或重编码；拿不到完整原值时暂停依赖该素材的提交。
- 非交互环境缺少必填参数时应报错，不要等待 stdin。

常用命令：

```text
who_am_i
text_to_image
image_to_image
text_to_video
image_to_video
omni_ref_video
draft_to_final_video
motion_control
text_to_audio
audio_edit
skill_catalog [--id ID] [--path PATH]
motion_library_list
element_create / element_list / element_get / element_update / element_delete
voice_create / voice_list / voice_update / voice_delete
query_tasks
file_upload
account
feedback
logout
```

完整参数和示例见 [reference.md](../reference.md) 与 [api-examples.md](../api-examples.md)。

### 视频工具约束

- 以实时 `tools/list` 与 `who_am_i` 筛选工具和模型组合。同一组合须满足指定模型、输出规格、声音及素材角色。必需静音只选声明了关闭声音的取值或明确保证静音的组合，缺少音频字段、提示词写“静音”或工具名都不能证明静音。没有兼容组合时说明缺项并结束，用户限定模型时不要推荐被排除的型号。
- 在选定组合后按实际 schema 组装请求并核对。用户指定的时长、比例（包括有首帧时）、分辨率和数量须通过各自字段或等效的模型固定设置满足。区分参考音频、生成声音和保留原声，按用户要求与流程计划处理模型声明可关闭的额外声音或多镜头默认项。按已选流程或用户确认的方案保留单镜头意图，遵守实时值域。用户要求硬保证时，确认有相应能力才提交。见[参数绑定](../api-examples.md#参数绑定)。
- 标准版关键帧按实时声明使用 `first_image`、`tail_image`、`keyframe_*`。CLI 首帧显式用 `--input first_image=<url或路径>`，其他帧可用重复的 `--input` 指定对应槽位，不可与 `--image` / `--tailImage` 混用。Flash 的 `image_to_video` 只接首帧。全能参考按 `omni_ref_video` 的独立声明绑定素材，标准版可组合图片、视频、音频和主体，Flash 可组合图片、视频和主体。
- 时长、分辨率、素材数量及音频支持均读取目标模型声明。独立音频参考按音频输入槽位绑定；生成同步声音和保留参考原声按输出参数处理，遵守 `keepOriginalSound` 与 `enable_audio` 的互斥。模型声明全能参考按秒计费且计入输入视频时长时，提交前告知用户两项规则。
- 用户要求 HDR 时，核对选定视频入口的实时模型声明和分辨率条件。标准 4.0 声明支持时，CLI 用 `--hdr hdr --resolution 1080p` 或 `--hdr hdr --resolution 4k`；原生 MCP 在 `arguments` 中分别传 `{"name":"hdr","value":"hdr"}` 和对应的 `resolution` 参数。HDR 默认 `none`，仅选 4K 不会启用 HDR。720p、4.0 Flash 或当前入口未声明支持时，说明限制并等待用户选择。已知参考或待编辑视频为 HDR 时，先请用户提供 SDR 版本。
- **可灵 4.5 Preview（`kling-video-v4_5_preview`）与样片转正片（`draft_to_final_video`）**：
  - 支持 `text_to_video`（纯文本）、`image_to_video`（仅首帧 `first_image`，或首帧 `first_image` + 尾帧 `tail_image`；`first_image` 必填，**不支持仅尾帧**）及 `draft_to_final_video`，并**通过提示词原生支持声音与音效，无需单独开关参数**；时长 3–45 秒（步长 1 秒，会员默认 `30` 秒，非会员默认 `10` 秒；用户未指定时长时直接沿用实时 `who_am_i` 默认值不覆盖），比例 `auto`（默认）、`21:9`、`16:9`、`4:3`、`1:1`、`3:4`、`9:16`，数量 `1`–`4`（多条需会员）。**纯多图参考（仅图片，不含参考视频 / 参考音频 / 自定义音色 / Element 主体）**时：若实时 `who_am_i` 已开放原生多图槽位模型则直走原生多图槽位（无需拼板或裁帧）；否则在本地有 Shell 能力且实时 `skill_catalog` 存在 `kling-45-preview-multi-image-ref-video` 时，调用 `skill_catalog` 读取该流程做无水印拼板走 `image_to_video` 并透传 `workflowSource`（无 Shell 云端宿主无法本地拼板/裁帧，改走 `omni_ref_video`）。**不支持**仅尾帧、参考音频、参考视频、Element 主体或多帧中间关键帧（`keyframe_*`），用户请求这些素材组合时改走 `omni_ref_video`（4.0 / 4.0 Flash）或先说明限制，不静默丢弃。
  - **可见性、默认选型与账号等级（严格以实时 `who_am_i` 为准）**：只要实时 `who_am_i` 返回了 `kling-video-v4_5_preview`，**会员与非会员均可直接使用且在未指定模型时优先默认选用 `kling-video-v4_5_preview`**（**会员默认 `resolution=1080p`、`duration=30`；非会员默认 `resolution=480p`、`duration=10`**），严禁按非会员身份提前本地拦截或强制降级到 `kling-video-v4_0`。用户未明确指定分辨率或时长时，直接沿用当前账号 `who_am_i` 声明的默认值（不向非会员强行覆盖 `1080p`/`30s`，不把会员默认 `1080p` 降为 `480p` 或把默认 `30s` 改写为 5/10 秒）。仅当 `who_am_i` 未返回该模型，或服务端返回 `"This feature is not available for the current account tier."` / `AUTH.MembershipNeed`（例如非会员请求 `1080p`、`30s`/`31–45` 秒或 `draft_to_final_video`）时，给出升级会员（优先动态链接，或按当前区域访问中国区 `https://klingai.com/app/membership/membership-plan?r=26` / 海外 `https://klingai.com/app/membership/membership-plan?r=26`）与沿用当前账号支持的 `480p`/`10s` 或改用可用模型（`kling-video-v4_0` / `kling-video-v4_0_flash`）两种方案请用户选择。
  - **样片转正片**：对 `query_tasks` 中未过期且 `canUpscaleFinal=true` 的 480p 样片，按确认授权调用一次 `draft_to_final_video`（CLI：`kling-plugin draft_to_final_video --model kling-video-v4_5_preview --source_work <最新 workRef>`；原生 MCP：`{"model":"kling-video-v4_5_preview","arguments":[{"name":"source_work","value":"<最新 workRef>"}]}`）。服务端自动从样片恢复原提示词与输入素材，**不要重复传提示词或 `inputs`**。
  - **视频修改边界**（可灵无单独 `video_edit` 工具，视频修改统一走 `omni_ref_video` 传 `--video <works[].url|本地文件>`，不传 `workRef`）：480p 样片（`sampleInfo.isSample=true`，且 `omni_ref_video` 要求输入视频短边 `shortEdgePx >= 700`）不支持直接修改，需先通过 `draft_to_final_video` 转成 1080p 正片（或直出 1080p）；1080p 且时长 ≤30 秒的视频可通过 `omni_ref_video` 使用 `kling-video-v4_0` 修改；时长 >30 秒（如 31–45 秒）的 1080p 视频超出全能参考 30 秒输入上限，不支持修改。

### 异常时如何继续

- 明确未登录或授权已失效时，引导用户通过 `kling-plugin login` 完成浏览器授权。权限被拒绝、登录失败或模型未返回时，说明实际错误或缺项。只有声明缺失或不兼容时才刷新相关能力；仍不兼容则保留需求并停止，不猜模型、不切区、不以生成试探权限。
- 逐步放量/加白功能（如音频与音色）在实时 `tools/list` 未露出、`who_am_i` 未返回该工具的可用模型，或服务端返回灰度/白名单/权限不足时，**不要重新登录、不要换区/换通道、不要重试，也不要误用 `feedback` 上报故障**；直接告知用户该功能正在灰度放量中、暂未对当前账号开放并停止。
- 服务端返回会员等级拦截（`"This feature is not available for the current account tier."` / `AUTH.MembershipNeed`）或请求模型未出现在实时 `who_am_i` 中属于扣费前权益拦截：**不要重新登录、不要换区/换通道、不要自动重投，也不要调用 `feedback`**；向用户说明当前账号等级限制（以实时 `who_am_i` 与服务端响应为准），并同时提供**两种可选方案**：① **升级/开通可灵会员**（优先附上 `tools/list` / `account` 动态返回的同区域链接，或按当前区域访问中国区 `https://klingai.com/app/membership/membership-plan?r=26` / 海外 `https://klingai.com/app/membership/membership-plan?r=26`）；② **使用当前账号实时支持的 `kling-video-v4_5_preview` 规格（如 `480p`/`10s`）或改用当前账号 `who_am_i` 中的其他可用模型**（如可灵 4.0 `kling-video-v4_0` 最高 30 秒，或 `kling-video-v4_0_flash` 最高 20 秒），由用户确认选择后再继续。
- 本地参数校验失败时先修正参数。提交前上传失败时，报告素材及失败原因，保留原素材角色并暂停，不循环上传或去掉素材改走纯文本。确认生成请求尚未发出且已授权的设置和素材均未改变时，可沿用原授权。生成请求已发出且被服务端拒绝时，用实时声明核对被拒绝的字段，按单次授权规则审阅修正后的方案。
- 遇到参数或规格错误，核对实际提交的模型 ID、必填参数和槽位。分辨率被拒绝时，核对同一入口、模型的分辨率枚举及适用条件。通用「服务暂不可用」按服务异常处理，即使外层错误码是 `InvalidParameter`。生成队列已满时报告服务确认的状态与等待提示，保留原设置和已知任务编号。
- 返回「资源无效」或提示「用同一生成 ID 重试」时，区分素材上传、生成提交和状态查询。提交前只修复出错的素材引用或槽位，保留原提示词和素材角色。发出生成调用后，只用确认属于本次生成的 `generationId` 查原任务；源图片、参考作品、上传响应中的编号只用于定位对应素材。没有本次编号且结果不明时，保留 `taskTraceId`，报告创建和扣费状态待确认。
- 提交返回错误或超时但已有任务 ID 时，按「单一展示所有者」查询原 ID 一次或让已挂载的 widget 自行刷新。报告已知状态与失败原因。无 ID、退出码 `3` 或 `retryable: false` 都不能作为重投依据。
- 查询失败、中断或超时时，报告本次任务编号和最近确认的状态，并说明未能刷新。只有从未确认状态时才说「状态待确认」。持续查询原任务时，如果服务明确提示同一编号稍后再查，可按允许的间隔再查一次。同样错误再次出现、查询限流、用户取消或达到等待上限时结束本轮查询。
- 成品链接过期时，用原区域和原通道查原任务获取当前链接。恢复失败时报告原因和任务编号，保留原任务记录。

## 成品交付（所有 Host，包括 ChatGPT）

本节适用于 widget 未挂载，或用户明确要求查看或恢复已有任务时；widget 已挂载的新提交以「单一展示所有者」为准，不重复追加链接或卡片。

- 从原任务 `query_tasks` 的真实返回中提取每个已完成作品的 `works[].url`。最终回复必须逐项提供普通 Markdown 文字链接，例如 `[观看视频](实际返回的作品 URL)` 或 `[查看图片](实际返回的作品 URL)`；无论原生组件或内嵌预览是否显示，都保留这些链接，不能只说「已生成」、只给 generationId 或只显示预览卡片。多作品按序编号。
- 图片可同时使用图片预览；视频优先使用 Host 支持的原生媒体展示或官方 MCP App 播放器。不要把视频 URL 写成以 `!` 开头的 Markdown 图片语法；封面只能标为封面，不能冒充可播放成品。普通文字链接不依赖 Host 的媒体预览能力。
- 视频有独立预览时，用 `works[].previewUrl` 播放；用户要求无水印且有无水印原文件时，使用 `works[].previewUrlWithoutWatermark` 或回退到无水印原文件播放。另附对应的 `works[].url` / `works[].urlWithoutWatermark`，标为原分辨率下载（CLI 通道亦可直接用 `--output <路径或目录>` 落盘）。实际画质和 HDR 格式以服务端作品信息或原文件核验结果为准；未验证时只说明请求了什么。若作品含 `sampleInfo`（如可灵 4.5 Preview 480p 样片，`sampleInfo.isSample=true`），交付时必须一并提示样片有效期（优先展示 `sampleInfo.expireTip`，缺省时展示 `ttlDays` / `expireTime`）；`canUpscaleFinal=true` 时，**主动提示用户**对样片满意可在有效期内用 `draft_to_final_video` 一键升级为 1080p 正片（需有效可灵会员，非会员同步给出官方会员升级入口）。
- 音频作品（`contentType=audio`）给出 `works[].audio_mp3` / `works[].audio_wav` 试听链接与时长 `durationMs`，并说明 `audioDownload` 的类型（FILE=整轨单文件，ZIP=专业四轨包）与可选格式。用户要下载时，用最近一次查询返回的 `workRef` 调用 `kling-plugin query_tasks <generationId> --workRef <workRef> --format MP3|WAV`（原生 MCP 为 `query_tasks` 的 `download: {workRef, format}`），交付 `download.url` 与 `download.fileName`；一次只请求一种格式。`canEdit=true` 时可提示能用 `audio_edit` 继续编辑。
- ChatGPT 等 Host 不支持预览、出现空白卡片或用户反馈加载失败时，明确提示「可通过下方链接打开查看」，再次提供原作品链接。不因展示失败重新生成、切换执行通道或额外扣费。
- 用户要求无水印且响应提供 `urlWithoutWatermark` 时链接该字段；否则使用 `url`。服务端若另有明确返回的可灵作品详情页/分享链接，可同时附上并标为「可灵作品页」；媒体直链标为「观看视频」或「查看图片」。不得根据 generationId、作品 ID、官网首页或区域域名猜测、拼接作品页地址，不把媒体直链称为作品页。
- 成功状态但没有可用作品 URL 时，明确说明「任务已完成，但未返回可用成品链接」，保留 generationId 便于后续只读查询；不得编造链接或宣称成品已可查看。只有任务终态成功且可用作品类型和数量满足本次要求时，才报告全部完成。只返回部分可用作品时，交付已有作品并报告实际数量，例如「已生成 2/3 张」；其余作品的状态以响应为准。
- 交付前核对任务终态、可用媒体类型及实际作品数；响应提供作品级状态时，只把状态成功的作品计入交付。按需求检查实物效果，例如视频声音是否与画面事件对齐、多图是否每张只呈现一种表情。提交参数只能说明请求了什么，只有实际查看或试听后才能确认成品符合要求。未能检查时明确说明，发现偏差时报告具体差异并保留原任务，不自动返修或重投。
