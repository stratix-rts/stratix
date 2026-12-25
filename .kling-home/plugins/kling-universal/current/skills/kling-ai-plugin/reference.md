# MCP 工具响应字段速查

完整协议与示例见同目录 **`api-examples.md`**。CLI 返回 `{ ok, status, body }`，`body` 为工具结果（已自动解析 JSON 文本块）。

> 响应字段统一 **camelCase**（服务端契约）；旧版服务端可能仍返回 snake_case 同义字段（如 `generation_id`），CLI 两种都能解析，Agent 读取输出时按同一字段理解。

`kling-plugin <command> --help` 对 MCP-backed 命令会尽量展示该工具的实时 `tools/list` 声明（工具说明 + inputSchema）；获取失败时回退本地静态用法。完整模型清单与参数规格见下方 `who_am_i`。

## who_am_i（能力发现）

- **`user.userId`**：当前用户 ID（来自 JWT）。
- **`availableModels`**：工具名 → 模型能力清单；空 `{}` 表示服务端尚未配置。
  - **`[].model`**：模型名（生成命令 `--model` 的合法取值）。
  - **`[].alias`**：对外别名（可能不出现）。
  - **`[].description`**：模型说明，**Agent 选型的主要依据**（适用场景、是否推荐等；可能不出现）。
  - **`[].arguments[]`**：`{ name, required, default?, allowedValues?, description?, maxItems?, maxPromptTokens? }`；`maxItems` 为数组参数的项数上限，`maxPromptTokens` 为提示词 token 上限（如 16000），均由服务端校验。
  - **`[].inputs[]`**：`{ name, required, description?, allowedInputTypes? }`（参考资源声明）。
  - **`[].mediaConstraints[]`**：包含总体素材计数上限（`scope=OVERALL, metric=count`，CLI 在上传前校验）及单素材规格约束（如 `inputs.video_*:shortEdgePx` `min=700`、`inputs.first_image:shortEdgePx` `min=300`、`aioFirstImageAspectRatio` `0.4..2.5`，`--help` 以 `mediaSpecConstraints` 展示并由服务端校验）。
- **模型项的 `combinedItemCap`**：`{ maxItems, arguments, inputPrefixes }`，合并统计匹配输入名前缀的素材，以及指定 JSON 数组参数（如 `elements`）的项数；CLI 在上传/提交前校验。V4 关键帧当前合计 10 张，Omni-Ref 素材/主体合计 15 个，不等于输入槽位数；音频是否支持并计数，以所选模型的 `inputs` / `inputPrefixes` 为准。
- **`combinedItemCaps[]`**：额外的条件组合上限；`whenAnyInputPrefixes` 表示存在任一匹配输入时生效，`whenNoneInputPrefixes` 表示不存在匹配输入时生效。CLI 检查所有匹配的规则。O1 / O3 当前无视频时图片+主体 ≤7，有视频时 ≤4。
- **`elementSupport`**：主体类型支持、总数/分类型数量上限以及声音一致性等结构化说明，help 原样保留，具体主体组合由服务端校验。
- **`authMode`**：鉴权模式（OAuth 登录态下为 `oauth`）。

## 生成工具提交成功后（text_to_image / image_to_image / text_to_video / image_to_video / omni_ref_video / draft_to_final_video / motion_control / text_to_audio / audio_edit）

- **`generationId`**：不透明生成 ID，用于 `query_tasks` 轮询。
- **`status`**：初始状态（下游透传，如 `submitted` / `QUEUING`）。
- **`creditsConsumed`**：本次消耗的灵感值（可能不出现）。

## query_tasks

- **`generationId`**：回显查询 ID。
- **`status`**：任务整体状态（下游透传字符串，**大小写不敏感处理**）：
  - 中间态：`QUEUING` / `RUNNING` / `submitted` / `processing`
  - 成功终态：`COMPLETED` / `PARTIAL_COMPLETED` / `succeed`
  - 失败终态：`FAILED` / `CANCELLED` 等
- **`createTime`** / **`finishTime`**：毫秒时间戳（未完成时 finishTime 为 0）。
- **`works[]`**：产出列表：
  - **`status`**：单个产出状态。
  - **`contentType`**：`image` / `video` / `audio`。
  - **`url`**：资源 URL（带水印，默认展示）。
  - **`urlWithoutWatermark`**：无水印资源 URL（用户要求时展示）。
  - **`coverUrl`** / **`coverUrlWithoutWatermark`**：封面 URL。
  - 音频作品另有：**`audio_mp3`** / **`audio_wav`**（整轨试听地址，按可用性返回）、**`durationMs`**、**`canEdit`**（可作 `audio_edit` 源）、**`workRef`**（不透明作品引用，每次查询可能变化）、**`audioDownload`** `{ kind: FILE|ZIP, formats: [MP3, WAV] }`。
  - 可灵 4.5 Preview 480p 样片另有：**`sampleInfo`** `{ isSample, ttlDays?, finishTime?, expireTime?, isExpired?, expireTip?, timeZone? }`（有效期信息，向用户展示 `expireTip`）、**`canUpscaleFinal`**（是否可调用 `draft_to_final_video` 升级为 1080p 正片）、**`workRef`**（传给 `draft_to_final_video --source_work`，使用最近一次查询返回的值）。
- **`download`**（仅带 `--workRef --format` 时）：`{ url, fileName }`。快速模式为整轨单文件；专业模式与编辑为含 mix / voice / sfx / music 四轨的 ZIP。并发请求同一作品可能返回限频错误（“请求过于频繁”）。

## 音色工具（voice_create / voice_list / voice_update / voice_delete）

- `voice_create`：同步返回个人音色 `{ source: USER, id, name, audioUrl, durationMs, favored }`。
- `voice_list`：`{ userVoices[], ttsVoices[] }`；官方条目 `source=TTS_OFFICIAL`，含 `typeList`、`emotions`（仅目录元数据，不是生成参数）；`favored` 为收藏状态。
- `voice_update` / `voice_delete`：`{ id, message }`。官方音色只读。
- 生成工具引用：`inputs[] = { name, inputType: "VOICE_ID", voiceId }`（CLI `--voice`）。

## file_upload（两步式）

- 第一步（MCP 工具）返回：**`ticket`**（一次性票据）、**`uploadUrl`**（上传地址）、**`expireAt`**（过期时间戳）。
- 第二步由 CLI 自动完成：multipart POST（`ticket` + `file`）到 `uploadUrl`，CLI 会把响应中的文件 URL 规整到 `body.url`。
- 上传请求按文件大小计算总预算：120 秒基础时间 + 按 64 KiB/s 估算的传输时间（50 MiB 为 920 秒），覆盖传输及读取响应；手动上传和生成命令自动上传共用此逻辑，不自动重试。客户端超时不等于服务端拒绝文件大小，实际格式和体积限制仍以服务端声明及响应为准。
- 上传成功必须返回可用的文件 URL；即使 HTTP 为 200，响应缺少文件 URL 也按失败处理，并保留服务端原始响应。

## Element 工具

- **`element_create`**：返回持久 Element `id`；图片资源为 `cover` + 1–3 个 `secondary[]`，视频资源为 `video`，两者可选 `voice`。
- **`element_list`**：每项仅含 `id` / `name`；完整类型与资源需再调 `element_get`。
- **`element_get`**：返回完整 `name` / `description` / `resource` / `tags`。
- **`element_update`**：CLI 先读取现有 Element，再把用户提供的可选字段合并成完整 payload；图片 Element 强制回填原 `resource.cover`，不接受 `--cover`。
- **`element_delete`**：按 `id` 删除持久 Element。

## motion_library_list / motion_control

- **`motion_library_list`**：每项含 `id`、`name`、动作 URL、可选封面、毫秒时长和是否含音频。
- **`motion_control`**：返回与其他生成工具相同的 `generationId` / `status` / `creditsConsumed`，后续用 `query_tasks`。

## skill_catalog

只读发现和读取远端创作流程。先登录，再用 `kling-plugin tool_list` 确认当前 MCP 环境提供 `skill_catalog`。

```bash
kling-plugin skill_catalog
kling-plugin skill_catalog --id marketing-brand-film
kling-plugin skill_catalog --id marketing-brand-film --path SKILL.md
```

无参数返回 `workflows[]`（`id`、`name`、`description`、`version`、`tools`）。`--id` 使用列表中的精确 ID，不使用展示名；返回入口 `content` 和包内 `files`。`--path` 必须同时提供 `--id`，且从该技能的 `files` 中选择。缺值、空白值、未知选项和位置参数在鉴权前拒绝。CLI 原样返回服务端内容，包内路径属于远端技能包。用户要求使用技能生成作品时，Agent 应继续按返回的流程，将提示词与可选参考图／视频传给兼容的生成命令，并按原任务 ID 查询交付；目录命令本身不接收生成参数。

## feedback

- 返回服务端确认信息；该工具只记录反馈，不会重试、退款或修复原任务。
- `extra` 可回显关联的 `generationId[]` / `modelVersion[]` / `taskTraceId[]`。

## account（query_membership_and_credits 直通）

当前账号级查询不接受工作区选择。响应没有工作区 ID、角色或计费主体，`userId` 不能代替工作区 ID，`availableRemainCredits` 不能认定为团队余额或团队可消费权限。相关边界见下文「个人 / 团队工作区、权限与计费边界」。

- **`userId`**：用户 ID。
- **`membershipType`**：会员身份（`NORMAL` / `VIP` / `SVIP` / `SSVIP` / `SSSVIP`）。
- **生成前检查**：紧邻每次收费生成前调用；查询失败、工具不可用、无法确认余额、零余额、已知不足或明确无资格时不提交。会员等级不能推导模型权限，正余额不能保证足额；未知价格不编造，最终资格与扣费由服务端校验。详见 [SKILL.md](SKILL.md#生成前检查)。
- **`availableRemainCredits`**：可用灵感值（用户可见值，无需换算）。`0` 或过低时，按「余额不足与充值」引导用户充值。
- **充值 / 会员链接**：不在响应 body 里，优先从该工具的 **description（`tools/list` 元数据）** 或服务端报错文本动态取用同区域链接；未返回时可按当前区域使用官方会员计划页（中国区 `https://klingai.com/app/membership/membership-plan?r=26`，海外 `https://klingai.com/app/membership/membership-plan?r=26`，详见[余额不足与充值](references/execution.md#余额不足与充值)）。

## tool_list（MCP tools/list）

- **`body.tools[]`**：后端 MCP server 当前暴露的工具清单。
- **`name`**：工具名；CLI 的 canonical 业务命令通常与后端 MCP 工具名 1:1。
- **`description`**：服务端提供的工具说明；商业化链接等动态说明以这里为准，勿在本地写死。
- **`inputSchema`**：该工具的 JSON Schema 输入声明，用于排障或确认服务端实际支持的参数。

## CLI 轮询结果（--poll / query_tasks --poll）

- **`body.polled`**：true 表示这是轮询聚合结果。
- **`body.timedOut`**：是否超时（超时后可继续 `query_tasks <generationId>`）。
- **`body.generations[]`**：`{ generationId, status, result }`，`result` 即最后一次 query_tasks 的返回体。

## 个人 / 团队工作区、权限与计费边界

> 2026-10-16 核查快照：npm 中国区与海外区 CLI 最新版均为 0.2.3；两区已授权连接的实时 `tool_list` 均返回 18 个 MCP 工具，`who_am_i` 返回 `mcpVersion: 1.3.3`。以下结论仅覆盖这些连接公开的 MCP 契约，不代表可灵网页产品或内部服务没有团队能力；其他账号、区域与后续版本须重新发现。

| 请求 | 当前可复用能力 | 尚缺的契约 |
|------|----------------|------------|
| 列出可访问的个人 / 团队工作区 | `who_am_i` 确认 OAuth 账号，`tool_list` 发现接口 | 工作区列表、稳定 ID、类型、当前成员角色与操作权限 |
| 查询当前工作区 | 当前身份只包含 `userId` | 服务端明确返回实际解析的工作区；不能把账号 ID 当工作区 ID |
| 默认 / 单次选择工作区 | 当前 CLI 无工作区选择命令或已声明的选择参数 | 服务端接受并验证工作区选择；CLI 再适配单次参数和按账号、区域隔离的默认值，单次参数优先，切换账号后不能沿用旧默认值 |
| 查询指定工作区的灵感值 | `account` → `query_membership_and_credits` 已可查询账号会员与余额 | 指定工作区的查询参数、响应归属、可用额度 / 成员限额；当前余额不能标记为个人或团队余额 |
| 使用工作区灵感值 / 管理权限 | 已有生成、任务查询等工具可作为后续适配入口 | 生成、上传、资产、任务查询的一致工作区授权；服务端扣费前原子校验成员资格、操作权限与额度，响应标识实际工作区及计费归属 |

**Agent 核查流程（不消耗生成额度）**：先运行 `kling-plugin who_am_i`，再运行 `kling-plugin tool_list`，核对相关工具的完整 `inputSchema`、description 和模型参数声明；需要账号余额时运行不带工作区参数的 `kling-plugin account`。接口错误时报告原错误并停止，不换通道重试。不使用生成、上传、资产修改或注销来试探权限。

- 本次声明中没有工作区 / 团队 / 角色管理工具；余额工具只声明可选追踪字段 `taskTraceId`，且 `additionalProperties: false`；生成工具及模型参数也未声明工作区选择。余额响应包含账号、会员与 `availableRemainCredits`，没有工作区或权限字段。
- 不编造 `workspace` 命令或 `--workspace` / `--workspaceId` 等参数，不通过 `--rationale`、`--task-trace-id`、prompt 或更换登录账号模拟工作区选择。已发布 CLI 0.2.3 的 `account` 会忽略额外参数，命令成功也不能证明选择生效；只使用无工作区参数的余额查询。
- 如果用户要求从指定团队 / 工作区扣费，而实时契约不能确认归属，说明缺失能力并停止生成；不得退回个人余额、其他工作区或用收费任务验证。
- OAuth 登录成功、会员等级、能查询余额，均不能证明团队成员角色、管理员权限或可消费团队额度。权限管理必须由服务端授权；Skills / CLI 本地默认值不能赋予权限，也不能转移、合并或兑换个人与团队额度。
- 接口开放后仍须确认计费主体、成员消费限额、会员权益适用范围和额度不足 / 成员被移除时的拒绝规则；未授权或额度不足应在扣费前拒绝，不自动跨工作区回退。任务创建后固定归属，轮询不能因默认值改变而改到另一工作区。具体规则需服务端声明与测试，当前不承诺支持。
