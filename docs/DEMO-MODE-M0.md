# 演示模式 M0：真实任务回放

## 使用

1. 顶栏 `⋯ → 演示模式`。
2. **一键演示（第一刀）**：打开演示态即预置「候选任务 / 演示队伍 / 任务流程」三行，
   点右侧控制条的「⚡ 一键演示」直接演本实例**最近一条真实终态任务**；
   打开演示态的那一刻也会自动起播一次（localStorage 记忆恢复的那次不自动播）。
3. 在右侧控制条输入一个真实终态 task id（`completed` / `failed` / `cancelled`），点“读取并回放”。
4. 播放条支持播放、暂停、0.5/1/2/4 倍速、上一条/下一条；`Esc` 退出。
5. 最后一拍显示战报卡，可导出 PNG。
6. Atlas 双击项目格会进入项目并平滑推进镜头；有在办任务时高亮对应真实任务建筑。

## 一键演示态与零残留退出（@since task_1797429806506_3）

### 一键演示态（装配）

- **候选任务**：从真实世界状态（`WorldState.tasks`）里挑一条**终态**任务 ——
  `completed` 优先 → `failed` → `cancelled`，同档取最近终态的那条，再按 task id 兜底（结果稳定）。
  没有终态任务时按钮禁用，面板明说「本实例没有可回放的终态任务（不伪造演示数据）」。
- **演示队伍**：**真正参与过这条任务的角色** —— 会话事件里的 `characterId` ∪ 结果信封的
  `characterId`，按首次出现排序（接单的人排第一）。查不到显示名就只显示 id，**不编名字**。
- **任务流程**：四段剧本（接单 → 施工 → 验证 → 完工/失败），按剧本实际出现的阶段去重排序。
- **预置**：进入演示态就预取候选任务的真实信封，队伍与流程先摆好，点一下就演。

### 零残留退出

演示态全程只读（不派单、不改档案、不写库）⇒ 真实数据不会被污染。
真正会留在用户身上的只有一处：**演示把镜头带进了结果信封所属的项目实例**
（`enterInstance` → `project.enter` ⇒ 当前活跃实例变了）。退场时按下面两条处理：

- 仍停在**演示带你去的那一个**实例 ⇒ 送回**进入演示前**的实例；
- 用户自己在演示期间手动去了别处 ⇒ 不动他（那不是演示留下的残留）。

其余残留（回放化身 / 插的旗子 / 建筑高亮 / 气泡 / 镜头补间 / 控制条 / `data-demo-playback` 标记）
沿用既有退场控制拍清场，见 `docs/DEMO-MODE-M0.md` 的「只读边界」。

### 落点

| 件 | 位置 |
|---|---|
| 登记处（真实状态源 + 面板句柄） | `src/hud/components/demo-mode/demo-registry.ts` |
| 场景装配（候选 / 队伍 / 流程） | `src/hud/components/demo-mode/demo-scenario.ts` |
| 会话生命周期（装配 + 退场恢复） | `src/hud/components/demo-mode/demo-session.ts` |
| 控制条（一键按钮 + 场景三行） | `src/hud/components/demo-mode/demo-playback.ts` |
| 状态源登记（顶栏控件 → 登记处） | `src/hud/screens/main-screen-controls.ts` |
| 守卫 | `src/hud/__tests__/demo-scenario.test.ts`、`demo-session.test.ts`、`demo-playback.test.ts` |

## 数据与取舍

> ⚠️ **world-sync 端口陷阱（@since task_1797434528762_10 · R2 实测）**：
> world-sync 走 **service 端口**（dev `7524`），**不是** `7525` ——
> `7525` 是历史的状态同步 WS（StatusSync / 网关），它回的是
> `{"eventType":"stratix:agent_status_update",…}` 而不是 `snapshot`。
> 把 world-sync 指到 `7525`（或指到任何**同源 `/ws` 代理**而该代理指向 `7525`）⇒
> 永远收不到快照 ⇒ 世界态空 ⇒ 演示读口一切为空 ⇒ 面板报「项目实例 … 不存在或已消失」。
> 口径依据：`src/app/services/remote-store/remote-store.ts` 的 `DEFAULT_WORLD_SYNC_PORT = 7524`、
> `docs/DESIGN-project-map.md` §4.1「world-sync 端口是 7524（不是 7525）」。
> 仓库 `vite.config.ts` 里那条 `/ws → ws://127.0.0.1:7525` 的代理**只服务状态同步**，
> 不要拿它当 world-sync 的落点。

- `GET /api/tasks/:id/result` 提供任务、角色、Instance、终态、改动、验证和分支。
- `GET /api/storage/sessions` 与 `/events` 提供 `task_run` 的标题、过程事件和时刻。
- 结果信封当前**没有 PR URL、任务标题和时间戳**：战报卡只展示真实分支；标题与耗时只从 `task_started → completed/failed` 计算，缺失显示“未记录”。不会从 prompt、workspace path 或当前时钟伪造这些字段。
- 没有过程事件时，四段剧本仍显示“会话未记录”这一事实；终态与验证只来自结果信封。
- 单条任务过程拍上限 24（均匀抽样且保留首末），全播放器只有一个计时器；镜头复用既有 `replay.beat`、建筑层和相机补间。

## 只读边界

- 读取口只发 GET；只接受终态任务。
- 演示开关期间，HUD 唯一命令入口拦截派单、审批、会话续跑、角色/任务修改等业务写命令。
- 项目进入/退出、屏位、选择与相机是观众导航，仍允许。
- 回放只发本机 `replay.beat` / `demo.focus` 表现事件，绝不重放 `task.*`，不上行 world-sync。

## 验证

```bash
mise exec -- npm run typecheck
mise exec -- npm run typecheck:tests
mise exec -- npm test -- --runInBand
mise exec -- npx tsx scripts/demo-mode-m0-acceptance.ts
```

验收脚本使用独立 7724/7725/7533 端口与临时数据目录，真实 gateway/core/task-service 驱动 Node 子进程产生 completed、failed 和 running 任务，再用正式 Vite 页面回放并导出 PNG。证据写入 `reports/demo-mode-m0/`；不会连接或修改既有 7524 用户实例。
