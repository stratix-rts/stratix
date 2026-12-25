# 本地通用创作

仅在完整工具声明确认没有目录、目录查询成功且没有匹配，或用户已明确同意切换至本地时读取；未查目录、只要方案或目录访问失败本身均不能作为自动回退依据。实时参数按工具声明校验。

## 推荐提示词与 4.5 Preview 实时能力约定

当用户索取推荐提示词、上手示例，或直接粘贴推荐提示词体验时，优先覆盖以下 5 个代表性场景（4.5 Preview 在前、参考视频与主体库紧跟、生图放最后，跟随用户语言输出）：

1. **4.5 Preview 文生视频（科普）**：`使用可灵 4.5 Preview 生成一条写实电影风的古埃及金字塔知识科普视频，同步生成旁白、背景乐和音效。`（英文：`Use Kling 4.5 Preview to create a cinematic explainer on the ancient Egyptian pyramids with narration, music, and SFX.`）
2. **4.5 Preview 图生视频（电商 UGC）**：`使用可灵 4.5 Preview 把我的穿搭图片生成一条自然逼真的电商 UGC 视频，女主在时尚现代的家里展示服装。`（英文：`Use Kling 4.5 Preview to turn my uploaded outfit photo into a natural, realistic UGC video in a modern home.`）
3. **4.0 全能参考（参考视频复刻）**：`使用可灵 4.0 全能参考，参考我提供的视频复刻爆火的中式天宫美学大片，并保留原视频的 BGM。`（英文：`Use Kling 4.0 Omni-Ref with my reference video to recreate the viral Chinese Celestial Palace aesthetic and keep its BGM.`）
4. **4.0 全能参考（主体库 Elements）**：`使用可灵 4.0 全能参考，调用我主体库里的两个角色制作一条日系双女主剧情 MV 视频，保持角色形象一致。`（英文：`Use Kling 4.0 Omni-Ref with Girl A and Girl B from my Kling Elements to create a cohesive Japanese story music video.`）
5. **可灵图片 4.0（连续概念组图，放最后）**：`使用可灵图片 4.0 生成 3 张爆火中式天宫美学概念组图：云海宫阙、仙雾长阶与金殿日出。`（英文：`Use Kling Image 4.0 to create 3 cinematic concept stills for a claymation explainer on Odysseus's journey.`）

- **可灵 4.5 Preview 实时 `who_am_i` 权威与响应式双方案策略**：会员与非会员只要实时 `who_am_i` 返回了 `kling-video-v4_5_preview` 均可直接使用（沿用服务端默认：会员 `1080p`/`30s`，非会员 `480p`/`10s`），严禁按非会员身份提前本地拦截或强制降级。仅当明确请求的模型或高阶规格未出现在 `who_am_i` 中或服务端返回 `AUTH.MembershipNeed`（如非会员请求 `1080p`、`30s`/`31–45` 秒或 `draft_to_final_video`）时，给出两种方案供用户确认：① 前往当前区域官方会员计划页（中国区 `https://klingai.com/app/membership/membership-plan?r=26`，海外 `https://klingai.com/app/membership/membership-plan?r=26`）开通或升级会员；② 沿用当前账号实时支持的 `kling-video-v4_5_preview` 规格（如 `480p`/`10s`）或改用可灵 4.0（最高 30 秒）/ 4.0 Flash（最高 20 秒），经用户确认后再提交。

## 生成质量默认值

只为用户未指定且所选模型支持的规格推荐默认值。用户未指定模型且当前入口 `who_am_i` 返回了 `kling-video-v4_5_preview`（文生视频或首帧/首尾帧图生视频）时，会员与非会员均**优先默认选用 `kling-video-v4_5_preview`** 并直接沿用服务端 `who_am_i` 默认规格（会员默认 `1080p` / `30` 秒，非会员默认 `480p` 样片 / `10` 秒），绝不因非会员身份提前改走 `kling-video-v4_0`。其他模型默认锁死图片 `2k`、视频 `1080p`（不超过当前账号 `who_am_i` 支持上限）；**严禁未经用户明确要求自动拉高至 `4k`/`8k`**，仅在用户明确指定 `4K`、印刷或大比例裁剪需求时才选用支持的 `4k`。用户优先要草稿、速度、样片或省灵感值时，再考虑 Flash 等快速模型或图片 `1k`、视频 `720p` / 4.5 Preview `480p` 样片。所有建议规格纳入提交前的审阅。

比例未指定时按投放位置选受支持的比例，例如竖版短视频 `9:16`、横版横幅 `16:9`。图生视频优先保留首帧构图，按模型要求补比例。用户指定的比例即使有首帧也要按已声明的参数传递。

## 图片生成与编辑

- 新建图片用 `text_to_image`；素材需要控制主体、结构、构图或风格时用 `image_to_image`。
- 使用 `who_am_i` 返回的实时能力指定 `model`（CLI 使用 `--model`）；不使用已移除的模型简写。
- 用户未指定模型时，优先选择当前入口声明且符合需求的 `defaultModel`。默认模型缺失或不满足需求时，从该入口选择兼容模型。用户明确要求使用默认模型时，按该入口的 `defaultModel` 选型，规格以实时声明为准；缺少默认模型或规格不兼容时说明缺项。
- 参考图要明确各自的身份、结构、风格或构图作用，并保持重复 `--image` 参数的顺序。
- 编辑请求要同时写明“改什么”和“保留什么”；保留人物身份、商品几何、Logo 和用户提供的准确文字。
- 按主体、场景、构图、光线和关键材质组织提示词。需要留白时明确位置和视觉重心；只写用户要求上图的文字，不杜撰价格、功效或认证。做变体时，尽量只改变用户指定的主变量，保留其他关键特征。
- 用户未指定数量时，普通单图请求默认只生成一张。用户要求连续组图时，选择同时声明支持组图和所需张数的模型，按实时字段设置数量，仅在模型声明组图开关时传入该字段。支持多张输出本身不能证明支持连续组图。没有兼容模型时说明限制。
- 用户要求单任务多图且每张有不同内容时，先核对模型的数量范围和是否支持逐图条件。只有共享提示词时，说明可以约束每张只出现一种表情等版式，但无法保证各张与预设表情一一对应。按用户确认的单任务方案执行。

图片调用示例：

```bash
kling-plugin text_to_image --model <who_am_i 返回的模型> "提示词"
kling-plugin image_to_image --model <who_am_i 返回的模型> --image ./reference.png "修改要求与保留项"
```

## 视频生成与动作控制

- 纯文本优先考虑 `text_to_video`，首帧或关键帧优先考虑 `image_to_video`，两种生成请求都检查已公开的 `omni_ref_video` 候选。混合参考走 `omni_ref_video`，动作迁移走 `motion_control`（主体图加动作视频或动作库 ID，二选一）。
- **提示词导演与防劣化护栏**：
  - **4.5 Preview 分时长与题材写法**：`≤14s` 单拍或商品/品牌单连续运镜展示片建议 `120–280` 字正向自然流（微距材质光影平滑过渡到真实使用场景，避免多余硬切）；**`15–45s` 多拍叙事/短剧/动漫/MV/科普纪录片发挥 16k tokens 优势，建议 `300–500` 字分段景别脚本**——剧情/动漫写清光影氛围、服化状态、正反打情绪近景、关键手部/道具特写（序幕允许 2–4s 广角建场）；**知识科普/纪录片按解说逻辑切入历史复原、原理演示、微观/施工过程与细节特写，不只拍静态风光空镜**；短镜头避免强塞 5+ 次跨场景硬切。
  - **原素材直通与 `1:1` Pre-flight**：有可读参考视频（`video_1`）或齐全原图时直接绑定，多图生视频 `image_1` 锁死清晰正脸或完整商品主锚图，不堆砌画外不入画的服饰/鞋靴描述。
  - **字幕单点负责制（禁双层叠字）**：未要求字幕默认无字（中文提示词写纯中文洁净约束如`全程无字幕、无文字`，英文提示词附 `no burned-in subtitles, clean frame`）；短花字（`≤6` 字）原生写入提示词；多句逐字口播不在画面提示词画底部字幕轨，先抽帧确认 0 原生字再单次烧录或外挂 `.srt`。

### 可灵 4.5 Preview、4.0 与 4.0 Flash

- **可见性与默认模型/规格（严格以实时 `who_am_i` 为准，在方案中写明）**：
  - 会员与非会员只要实时 `who_am_i` 返回了 `kling-video-v4_5_preview` 均可直接使用（不得按非会员身份提前本地拦截或强制降级），也严禁提交 `who_am_i` 未返回的模型 ID。
  - **国内 & 海外默认沿用服务端 `who_am_i` 规格（会员 `1080p` + `30s` / 非会员 `480p` + `10s`）**：用户未指定视频模型时，只要对应入口（纯文生视频 `text_to_video`、单首帧或首尾帧图生视频 `image_to_video`，`first_image` 必填，不支持仅尾帧）的 `who_am_i` 返回了 `kling-video-v4_5_preview`，会员与非会员均优先选用 **`kling-video-v4_5_preview`** 并**保留实时 `who_am_i` 声明的默认清晰度与默认时长**（会员默认 `1080p`/`30s`，非会员默认 `480p`/`10s`；不向非会员强行覆盖 `1080p`/`30s`，不用普通模型的 5/10 秒规则覆盖会员默认 `30s`）。多图、参考视频、参考音频/音色、Element 主体、中间关键帧（`keyframe_*`）及视频修改/编辑默认走 `omni_ref_video`（优先 `kling-video-v4_0`，无单独 `video_edit` 工具）或支持多关键帧的 `image_to_video`（`kling-video-v4_0`）。
  - **`who_am_i` 未返回或服务端返回 `AUTH.MembershipNeed` 时的回退与双方案**：若 `who_am_i` 未返回 `kling-video-v4_5_preview` 且用户未指定模型，自动选用当前账号 `who_am_i` 中可用的兼容模型（如 `kling-video-v4_0` 或 `kling-video-v4_0_flash`）；若用户明确请求的模型或高阶规格未出现在 `who_am_i` 或被服务端拒绝（如非会员请求 `1080p`、`30s`/`31–45` 秒、`draft_to_final_video`），不静默切换模型，提供**两种可选方案**：① **升级/开通可灵会员**（优先动态链接，或按当前区域访问中国区 `https://klingai.com/app/membership/membership-plan?r=26` / 海外 `https://klingai.com/app/membership/membership-plan?r=26`）；② **使用当前账号实时支持的 `kling-video-v4_5_preview` 规格（如 `480p`/`10s`）或改用可灵 4.0 / 4.0 Flash**，待用户确认后再提交。

选定模型后，按[视频工具约束](execution.md#视频工具约束)准备实际调用。

视频调用示例：

```bash
kling-plugin text_to_video --model <who_am_i 返回的模型> "提示词"
kling-plugin image_to_video --model <who_am_i 返回的模型> --input first_image=./first-frame.png "运动与镜头要求"
```

## 音频生成、编辑与音色

- 音频与音色功能按账号权限逐步放量开放：调用 `text_to_audio`、`audio_edit`、`voice_*` 或在 `omni_ref_video` 引用音色前，先通过实时 `tools/list`（CLI 为 `kling-plugin tool_list`）确认工具已开放，再通过 `who_am_i` 确认该工具有可用模型且目标槽位声明了 `VOICE_ID`（尤其是 `voice_create`，避免未开放时先上传本地文件）。若工具未露出、无可用模型或服务端返回灰度/白名单/权限拒绝，明确告知用户该功能正在逐步放量开放、暂未对当前账号启用并停止，不要重新登录、不要换区/换通道、不要重试，也不要误调 `feedback`。
- 文生音频使用 `text_to_audio`，模型与参数（`mode`、`count`、槽位数）以 `who_am_i` 实时声明为准（如 `kling-audio-v1_0`）。默认 `mode=fast`（最多 3 个参考音色，交付整轨单文件）；需要分轨交付（整轨/人声/音效/音乐 ZIP）或后续再编辑时用 `mode=pro`（最多 10 个参考音色）。
- 参考音色先通过 `voice_list` 选择个人（`userVoices`）或官方（`ttsVoices`，只读）音色，或用 `voice_create --url <音频或视频 URL|本地路径> [--name N]` 创建个人音色；生成时用重复 `--voice <音色ID>` 按序填入 `audio_1..N`，提示词中用 `<<<audio_N>>>` 绑定。
- 音频编辑使用 `audio_edit`，仅限 `query_tasks` 中 `canEdit=true` 的已完成专业音频作品，将其最新 `workRef` 传给 `--source_work`；源作品占 `audio_1`（提示词用 `<<<audio_1>>>`），追加参考音色用 `--voice` 从 `voice_2` 起编号（提示词用 `<<<voice_N>>>`）。
- 全能参考视频若所选模型的 `audio_N` 槽位声明支持 `VOICE_ID`（如 `kling-video-v4_0`），也可用 `--voice <音色ID>` 与 `--audio` 组合使用，共享音频与素材合计上限。

音频调用示例：

```bash
kling-plugin voice_list
kling-plugin text_to_audio --model kling-audio-v1_0 --mode pro --voice <音色ID> "<<<audio_1>>>说：欢迎收听今日节目。背景播放轻柔钢琴声。"
kling-plugin audio_edit --model kling-audio-v1_0 --source_work <workRef> "把背景钢琴声调轻，保留人声清晰"
kling-plugin query_tasks <generationId> --workRef <workRef> --format MP3
```
