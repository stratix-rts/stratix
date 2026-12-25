# 可灵 AI 官方插件 — 🔥 可灵 4.5 Preview

[![ToolsRadar 精选](https://lordorange.top/badge/kling-ai-plugin-cli.svg)](https://lordorange.top/tool/kling-ai-plugin-cli/)

> **🔥 已全面支持可灵 4.5 Preview（会员与非会员均可用）** — 单次直出 **3–45 秒电影级完整叙事视频**，支持 **16,000 tokens 超长提示词精准遵循**、**原生音画同出**（多语种对白与口型同步、立体声配乐与环境音效）、**480p 样片模式一键升 1080p 正片**、**首帧/首尾帧控制**与**多图参考生视频**（参考图板工作流，以账号实时 `who_am_i` 为准）；同时完整支持 **可灵图片 4.0**、**可灵 4.0 全能参考**（参考视频/音频/主体库）、**可灵 Audio 1.0** 与**动作控制**。

在 AI 助手或终端中使用可灵 AI 生成图片、视频和音频，复用角色主体、控制动作。

需要 Node.js 18.17 或更高的 18.x 版本，或 Node.js 20.3 及以上版本，并配有 npm。安装前运行 `node --version` 检查。本包适用于 `klingai.com` 账号。使用 `kling.ai` 账号请安装 `@klingai/plugin-global`。

[安装](#安装) · [使用 Plugin](#使用-plugin) · [AI 助手示例](#快速开始)

## 安装

```bash
npm i -g @klingai/plugin-cn@latest --registry=https://registry.npmjs.org --allow-scripts=@klingai/plugin-cn
```

安装脚本会为 **75+ 主流 AI 助手**注册 `kling-ai-plugin` Skill，并安装共享终端命令 `kling-plugin`：

- **默认始终注册**（天然覆盖 50+ 遵循 Open Agent Skills 标准的宿主）：`~/.agents/skills`（Codex、Pi、Goose、OpenHands、Cursor、Windsurf、GitHub Copilot、Gemini CLI、Cline、Roo Code、Kilo Code、OpenCode、Qwen Code、Qoder、Kiro、Junie、Droid、Kimi Code、Warp、Zed、Crush、Grok Build、Rovo Dev、Zencoder 等）、Claude Code（`~/.claude/skills`）、CodeBuddy（`~/.codebuddy/skills`）、WorkBuddy（`~/.workbuddy/skills`、`~/.workbuddy-ai/skills`）、QwenWork（`~/.qwenworkcn/skills`）与 OpenClaw（`~/.openclaw/skills`）。
- **本机已安装时自动探测专属目录注册**（未安装的助手不会产生冗余目录）：Cursor、Antigravity、Gemini CLI、GitHub Copilot / VS Code、Windsurf、OpenCode、Qwen Code、Cline、Roo Code、Kilo Code、Continue、Augment、Trae / Trae CN / Trae CLI、Qoder / QoderWork、Kiro、Junie、Factory Droid、Kimi Code（`~/.kimi` 与 `~/.kimi-code`）、Orca、T3 Code、MiniMax Code、ZCode、MiMo Code、Hermes、通义灵码（Lingma）、华为 CodeArts Agent、Neovate、AstrBot、Kode、AiderDesk、Snowflake Cortex Code、IBM Bob、Ona、Codemaker、AdaL、inference.sh、Devin、Amp、Letta、CommandCode、Vibe 与 iFlow。

CodeBuddy Code 默认从 `~/.codebuddy/skills` 加载 `kling-ai-plugin`。如果启动 CodeBuddy Code 时设置了 `CODEBUDDY_CONFIG_DIR`，请用同一个配置目录运行安装命令。安装后重启 CodeBuddy Code，在新会话输入 `/skills` 查看可灵 Skill。

如果 CodeBuddy 或任意自动识别到的宿主目录已有手动安装的同名 Skill，安装器会保留它，并在安装摘要和 `doctor` 中标记该宿主为 `skipped`。

## 使用 Plugin

- **在 AI 助手里使用**：重启助手并新建对话，选一条[提示词示例](#快速开始)发送给助手。首次使用按提示登录。
- **在终端使用**：按下面的步骤生成第一张图。

### 1. 确认安装并登录

```bash
kling-plugin --help
kling-plugin login
```

`--help` 能列出命令即表示 CLI 可用。运行 `login` 后，在浏览器用 `klingai.com` 账号完成授权，再回到终端。

如果终端找不到 `kling-plugin`，可先用 `plugin-cn doctor` 检查安装。若 CLI 已安装，可直接运行安装器提示的完整路径。macOS 和 Linux 上默认可用 `~/.kling/bin/kling-plugin --help`。

### 2. 生成第一张图

```bash
kling-plugin who_am_i --tools text_to_image
```

在输出的 `body.availableModels.text_to_image.models` 中选一项，复制它的 `model` 值替换下面的 `MODEL`。若该模型还有必填参数，可用 `kling-plugin text_to_image --help` 查看。生成会消耗灵感值，可先用 `kling-plugin account` 查余额。

```bash
kling-plugin text_to_image --model MODEL "一只柴犬坐在咖啡馆窗边"
```

### 3. 查询并打开作品

提交成功后，复制返回的 `body.generationId`，替换下面的 `TASK_ID`。

```bash
kling-plugin query_tasks TASK_ID --poll=120
```

在 `body.generations[0].status` 看任务状态。生成完成后，打开 `body.generations[0].result.works[0].url` 查看第一份作品。等待超时后，继续用同一个任务 ID 查询。

省略 `--poll` 时只查一次。若任务已完成，可在 `body.works[0].url` 找到作品链接。

### 更多生成示例

先用 `kling-plugin who_am_i --tools text_to_video --tools image_to_video` 查看两个命令各自支持的模型和参数。按对应命令替换 `MODEL`，补齐必填参数，并把 `./first.png` 换成自己的文件。

```bash
# 文生视频
kling-plugin text_to_video --model MODEL "镜头缓缓掠过日落时的海面" --poll=60

# 用本地图片作为首帧，CLI 会自动上传素材
kling-plugin image_to_video --model MODEL --image ./first.png "镜头缓慢推近主体" --poll=60
```

生成命令加 `--poll=60` 会在提交后最多等待 60 秒。如果超时，用 `body.submission.generationId` 或终端提示里的任务 ID 继续查询。视频有单独预览时，可用作品里的 `previewUrl` 播放。

### 帮助与命令速查

```bash
kling-plugin --version
kling-plugin image_to_video --help
kling-plugin query_tasks --help
```

`kling-plugin --help` 列出全部命令。单个命令后加 `--help` 查看用法；登录后，生成命令的帮助会尝试读取当前账号支持的模型与参数。

| 要做的事 | 命令 |
| --- | --- |
| 用文字生成图片或视频 | `text_to_image`、`text_to_video` |
| 编辑参考图、让图片动起来 | `image_to_image`、`image_to_video` |
| 用多种素材做全能参考，或修改/编辑已有视频 | `omni_ref_video` |
| 将 4.5 Preview 未过期 480p 样片升级为 1080p 正片 | `draft_to_final_video` |
| 生成或编辑语音、音效与音乐 | `text_to_audio`、`audio_edit` |
| 创建、查看或管理音色 | `voice_create`、`voice_list`、`voice_update`、`voice_delete` |
| 创建、查找或管理可复用主体 | `element_create`、`element_list`、`element_get`、`element_update`、`element_delete` |
| 查看动作库、让主体跟随参考动作 | `motion_library_list`、`motion_control` |
| 上传本地素材、查询任务或按格式下载音频 | `file_upload`、`query_tasks` |
| 查看账号和可用能力 | `account`、`who_am_i`、`tool_list` |

自动化脚本可用 `--quiet` 获得单行 JSON，并检查后文列出的退出码。

## 快速开始

安装后重启助手并打开新对话，复制下面任意一条提示词。第 2 条需上传穿搭图片，第 3 条需提供参考视频，第 4 条调用主体库角色。

1. 使用可灵 4.5 Preview 生成一条写实电影风的古埃及金字塔知识科普视频，同步生成旁白、背景乐和音效。
2. 使用可灵 4.5 Preview 把我的穿搭图片生成一条自然逼真的电商 UGC 视频，女主在时尚现代的家里展示服装。
3. 使用可灵 4.0 全能参考，参考我提供的视频复刻爆火的中式天宫美学大片，并保留原视频的 BGM。
4. 使用可灵 4.0 全能参考，调用我主体库里的两个角色制作一条日系双女主剧情 MV 视频，保持角色形象一致。
5. 使用可灵图片 4.0 生成 3 张爆火中式天宫美学概念组图：云海宫阙、仙雾长阶与金殿日出。

首次使用时按提示在浏览器登录。生成图片和视频会消耗灵感值；提交前请让助手核对当前账号是否支持所需模型、连续组图、分辨率和时长。

未选工作流且未指定视频模型时，只要当前账号实时 `who_am_i` 返回了 `kling-video-v4_5_preview`（会员与非会员均适用），在文生视频与首尾帧图生视频场景优先推荐可灵 4.5 Preview 并沿用服务端默认规格（会员默认 `1080p`、`30` 秒，非会员默认 `480p`、`10` 秒）；多素材混排、参考视频、主体库或视频修改优先推荐可灵 4.0 全能参考。已选工作流时沿用其生成计划，并按实时能力校验。

可灵 4.5 Preview 的可用性、分辨率与时长上限严格以当前账号实时 `who_am_i` 为准（不按非会员本地拦截）。当用户明确请求的模型或高阶规格未出现在 `who_am_i` 中或服务端返回 `AUTH.MembershipNeed`（例如非会员请求 `1080p`、`30s`/`31–45` 秒或样片转正片 `draft_to_final_video`）时，助手不会静默替换模型，而是提供两种方案供选择：① 前往官方会员计划页（https://klingai.com/app/membership/membership-plan?r=26）开通或升级会员；② 改用当前账号实时支持的 `kling-video-v4_5_preview` 规格（如 `480p`/`10s`）或可灵 4.0 / 4.0 Flash，确认后再提交。

灵感值不足时，请用同一账号完成充值，再回当前会话说「继续刚才的任务」。助手会先查询已知的原任务；需要提交时会重新核对余额。

## 选技能生成作品

本地入口先核查远端目录：有匹配项就交给远端流程，停止应用本地创作规则；目录工具缺失或成功查询无匹配时使用本地流程。读取失败会报告阻塞，不自动换流程。续做保留唯一流程及版本，原始需求与素材始终保留。

若方案已经定稿，可明确说“跳过创作流程，保留原提示词直接执行”。助手只做必要的执行校验与授权、额度检查，不重做创作。仅提示词详细不会自动跳过流程；只要文本时不会提交生成。

把参考图或视频和创作要求一起发给 AI 助手。你可以顺手写上想用的技能名或 ID，助手会加载对应流程。只说创作目标也可以，助手会按需匹配技能。

> 用 `marketing-brand-film`，参考附件里的酸奶产品图，做一条 20–30 秒的信息流广告，设计几个面向不同人群的开场钩子。

终端用 `kling-plugin skill_catalog` 查 ID，用 `kling-plugin skill_catalog --id marketing-brand-film` 读取技能；目录命令只读取流程，不执行生成。需要按流程创作时，在 Agent 对话里按名称或 ID 选用，并附素材、说明需求。使用前可用 `kling-plugin tool_list` 确认当前 MCP 环境提供 `skill_catalog`。

## 生成能力

- 支持文生图与参考图编辑。未指定模型时，优先选择当前账号可用且符合需求的默认图片模型。
- 可灵 4.5 Preview（可见性与可用规格以当前账号实时 `who_am_i` 为准：会员默认 `1080p` + `30s`，非会员默认 `480p` + `10s`）支持文生视频及首帧／首尾帧图生视频（首帧必填，不支持仅尾帧），输出为 3–45 秒；会员可通过 `draft_to_final_video` 将未过期 480p 样片升级为 1080p 正片。
- 可灵 4.0 支持文生视频、首帧／尾帧／中间关键帧图生视频，以及组合图片、视频、音频和主体的全能参考。输出为 3–30 秒、720p，符合权限的账号可选 1080p。
- 可灵 4.0 Flash 支持文生视频、单张首帧图生视频，以及组合图片、视频和主体的全能参考。输出为 3–20 秒、720p。
- 两款模型的全能参考均支持智能分镜。生成同步声音和保留参考视频原声是互斥的输出设置。具体能力以当前账号的实时声明为准。

## 升级

```bash
npm i -g @klingai/plugin-cn@latest --registry=https://registry.npmjs.org --allow-scripts=@klingai/plugin-cn
```

升级后重启助手。

## 检查与卸载

```bash
# 检查安装
plugin-cn doctor

# 完整卸载，保留登录凭据和日志
plugin-cn uninstall
```

如果 npm 跳过了安装脚本，可运行 `plugin-cn install` 手动安装 Skill 和 CLI。

完整卸载会移除本包此前注册的 Skill 和共享 CLI。若只卸载全局 npm 包：

```bash
npm uninstall -g @klingai/plugin-cn
```

`npm uninstall` 不会清理已安装的 Skills 和内置 CLI。如需完整清理，请先使用上面的 `plugin-cn uninstall`，它也会移除检测到的 npm 安装。

## 输出与退出码

以下约定适用于内置 `kling-plugin` CLI；安装器会输出安装摘要或检查结果。

- 默认输出格式化 JSON；`--quiet` 输出紧凑单行 JSON。进度和诊断信息写入 stderr。
- 退出码：`0` 成功，`1` 失败，`3` 表示任务可能或已经提交，应停止重投，`130` 用户取消（Ctrl+C）。
- 生成提交成功后，使用返回的 `generationId` 查询任务；响应可能包含 `creditsConsumed`。最终作品位于 `works[]`，`url` 为作品链接，`urlWithoutWatermark` 在可用时提供无水印链接，具体字段以服务端返回为准。

## 在 AI Agent 中使用

本包已包含 `kling-ai-plugin` Skill 和对应区域的 CLI，无需另行安装使用技能。安装后重启助手并新建会话，让 Agent 按 Skill 指引完成登录、生成和任务查询。

Agent、管道和 CI 等非交互环境不会停下来提问；缺少必填参数或未登录时会报错并以非零码退出。可设置 `KLING_NONINTERACTIVE=1` 强制关闭交互。MCP App 的界面展示取决于助手是否支持相应 UI。

## 注意事项

- 每次生成都会消耗灵感值。提交前确认参数；失败或超时先查询任务状态，不要直接重复提交。
- 登录凭据保存在本地。切换账号时依次运行 `kling-plugin logout`、`kling-plugin login` 和 `kling-plugin who_am_i`。
- 可用模型、参数和限制以 `kling-plugin who_am_i` 的返回为准。业务命令使用对应 MCP 工具名，无别名。

## License

当前包的许可标记为 `UNLICENSED`。
