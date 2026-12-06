# task_214 设计合成 · 最终方案骨架（待 owner 拍板）

> 副驾合成：寻迹（`newapi/glm-5.4`，无视觉输入）。
> 概念书、横向评审、互动层 / 玩法层设计书、创新提案、单稿评审均由 `minimax/MiniMax-M4`（mcode 0.8.4，真看图）完成；本文只做聚合与取舍，不新增设计。
> 日期：2026-12-07 00:25。分支 `autopilot/task-214-04-openclaw-wing`。全部文档未合并。

## 0. 一句话

**夜班工匠港**：项目 = 一座港，Mission = 一个街区，街区里的**设施 = 工作地点**（按任务类型由配方拼出），**窗 / 工位 = 任务**，角色 = 提灯的工匠。位置、状态、流程全是 core 事件的**投影**，实时与回放共用同一个纯函数。

owner 的三条定调（2026-12-06 23:24 – 12-07 00:03）：
1. 要的是「让 RTS 整体可用」的创新设计，不是把现有稿修得更好看。
2. 一个项目就是一个文件夹，现有管线内容无关（课程 = HTML，图 / 视频 = 文件），**不做流程模板**。
3. 成果呈现两招通用：HTML 嵌入验收 + 打开本地文件夹；文件夹结构由副驾按任务安排。

## 1. 世界与信息

- **两级层级**（取 03 灯楼）：远景读街区与设施，近景读窗。窗的光 = 状态：琥珀 = 推进 / 待批，翠绿 = 完成，绯红 = 失败，灰 = 取消。四种窗型在 48px 下实测两两可辨（`COMPARISON.md` §2.3）。
- **设施 = 工作地点**（取互动层「混合甲」）：图书馆（调研）、机房（开发）、实验室（测试）、画室（设计），加广场与仓库。每街区固定工序槽 ≤ 6，35 区 → 210 栋封顶；任务只增工位，不增楼。历史进编年史，不占地图。
- **皮肤**取 01 拓荒营地的中世纪村落语言（石板、木栅、灯柱、火盆、桶、井），与 LPC 角色同族；**固定夜**；七个语义色一字不改，任务类型不占色相。
- **建筑合成器**照搬人物合成器（`character-composer.ts` / `part-registry.ts` / `bake-cache-key.ts`）：六层（基座 / 墙体 / 门窗 / 屋顶 / 附属物 / 状态件）× 变体 × 配方 × 确定性种子 × 烘焙缓存；**六态 = 哪几层可见**，不画六张整图。
- **项目类型包**只含两样：任务类型词表（`kind` 为字符串，缺省回「通用工坊」）、设施配方。开发是第一个包；教学 = 各学科教室 + 图书馆；漫剧 = 编剧室 / 导演棚 / 分镜画室 / 剪辑台 / 配音间；调研 = 资料库 / 分析室。

## 2. 互动

- **移动**：位置 = `unitPoseAt(characterId, t)`，纯投影、不落库；`unit_positions` 只留给用户手动摆放，并加 `pinned` 位做仲裁。触发 = 既有 task.* 事件路 + WorldState 快照路。
- **回放**：任务生命周期事件全量落盘（新建 append-only 的 `task_timeline`）；回放 = `worldAt(t)` 对当天事件集求值；60 秒模式在同一函数上按压缩规则采样。一天不开前端也能完整重演。
- **流程串联**：一条街就是一条工序链的可视化，成果物件沿街道流向下一站；人一眼看出「卡在哪一站」。

## 3. 玩法

- **结构性问题**：战场只有 1 个真实动作（移动），集火支援是假动作，审批 / 派单 / 取消 / 合并全在侧边面板（`PLAY-LAYER.md` §0）。
- **最小可行集**：战场内批准 / 驳回 → 集火接「加一轮尝试」→ 战场派单 → 完成时飘真实经验 → 每日 60 秒小剧场。验收看数字变没变。
- **不做**：假动作、签到、数值膨胀、抽卡、可刷好感度、假进度动画。纯玩只做「新手关 = 真实回放 + 只读」；好感度只做派生视图。

## 4. 表现层基建（创新提案，两稿都没有）

1. **像素宪法**：1 世界像素 = 1 源像素——战场开 `pixelArt` / `roundPixels`，素材按目标尺寸原生烘焙，运行时只允许整数比缩放。三种像素网格并存是「特效不细腻」与「换帧撕裂」的共同根因。
2. **相位补全**：6 个任务相位全部落到角色与建筑；LPC 动画行接线（running → idle 循环，awaiting → emote，failed → hurt，offline → sit），缺的动作用工具叠加件补；修掉「所有在线单位原地踏步」（`unit-layer.ts` `advanceFrames`）。
3. **特效重做渲染口径**：原生尺寸烘焙 + 1px 深描边归一 + 降到 10–12 fps 与像素动画同族；celebrate 换、error 重做、spawn 保留。
4. **依赖与流向可视化**（只画选中建筑的上下游）与**溢出导航**（小地图热图、Tab 循环异常）。

## 5. core 契约增补（不做则第 1、2 节落不了地）

| # | 增补 | 现状证据 |
|---|---|---|
| 1 | `CharacterTask.kind?: string`，词表由包定义；**永不用 prompt 猜类型** | 无类型字段：`packages/task-engine/src/types.ts:81-96` |
| 2 | `approvedAt` / `cancelledAt` 时间戳；`task.cancelled` / `awaiting_approval` / `approved` 事件落盘 | 有总线事件、未落盘 |
| 3 | 表现层拆开 failed / cancelled（`MapBuilding.cancelled`） | 现合并成一个布尔：`task-building.ts:132` |
| 4 | 新建 `task_timeline`（append-only，按天分区） | 回放现在只有 4 类节拍 |
| 5 | artifacts 升为正式契约 + 成果清单事件 | 有 DB 列无契约字段 |
| 6 | `SoundId` 扩充 | 只有 5 个：`visual-spec.ts:863` |

## 6. 落地顺序（建议）

- **第 0 步（零 core 改动，可立即开工）**：像素宪法文档与常量；相位补全表现层；修原地踏步；战场内批准 / 驳回入口；集火接真实加码。
- **第 1 步**：core 契约增补（kind、时间戳、timeline、cancelled、artifacts）。
- **第 2 步**：设施语义 + 建筑合成器 + 位置投影 + 回放 `worldAt(t)`。
- **第 3 步**：项目类型包 + 玩法循环 + 陪伴层。

## 7. 需要 owner 拍板（合并去重）

| # | 决定 | 建议 |
|---|---|---|
| D1 | 建筑语义：设施 = 工作地点、任务 = 工位，叠加两级层级 | 采纳 |
| D2 | 位置：纯投影不落库，手动摆位加 `pinned` | 采纳 |
| D3 | 任务事件：新建 `task_timeline` 全量落盘 | 采纳 |
| D4 | 设施数量：每街区固定工序槽 ≤ 6 | 采纳 |
| D5 | 二进制成果：仓内只放清单（哈希 + 提示词 + 种子 + workflow），原件放产物目录 | 采纳 |
| D6 | `kind?: string`，词表由包定义 | 采纳 |
| D7 | 固定为夜 | 采纳 |
| D8 | 资产：程序化 + 自绘为主；LPC 衍生包补充（许可逐包待核，GPL 不用）；ComfyUI 等模型清单与许可 | 采纳 |
| D9 | 纯玩只做新手关；好感度只做派生 | 采纳 |
| D10 | 集火接「加一轮尝试」 | 采纳 |

另需 owner 提供：ComfyUI 地址端口与模型清单（checkpoint / LoRA / ControlNet）；角色是否固定用 LPC。

## 8. 文档索引

| 文档 | 路径（相对 worktree） |
|---|---|
| 三份概念书 | `reports/design/task-214/concepts/{01-lpc-first,02-aigc-first,03-remetaphor}/CONCEPT.md`（各附 `image-prompts.json`、`mock-panorama.png`） |
| 横向评审 | `reports/design/task-214/concepts/COMPARISON.md`、`mock-triptych.png` |
| 互动层设计书 | `reports/design/task-214/concepts/INTERACTION-LAYER.md` |
| 玩法层设计书 | `reports/design/task-214/concepts/PLAY-LAYER.md` |
| 创新提案（ComfyUI / 特效 / 动画绑定） | `reports/design/task-214/ab-m4/innovation-proposals.md`、`ab-m4/fx-strips/` |
| 砌墨单稿评审（M4） | `reports/design/task-214/qimo-environment-review-m4.md`、`qimo-review-m4/` |
| 绘岚 / 砌墨 同场景渲染拼图 | `reports/design/task-214/ab-m4/`（`compose-report.json` 即 key） |
| 原始两稿 | `reports/design/task-214/kimi-environment.md`、`qimo-environment.md` |

## 9. 未做与未验证（如实）

- 像素级盲评（绘岚 vs 砌墨）未跑：MiniMax 额度 23:50 到顶后未补，拼图已备好（`ab-m4/set1|set2`）。该 A/B 已降级为素材层参考，不是主线。
- 互动层示意 mock 未生成；所有 mock 只验布局与语义，不代表美术质量。
- 概念图未出：内置出图通道被网关拦截（端点解析到内网地址），等 owner 的 ComfyUI。
- LPC 建筑素材包与 ComfyUI 模型许可均未核实。
- 源码级发现（原地踏步、集火假动作、事件未落盘等）均有 file:line，但未跑测试验证。
