# 演示模式 M0：真实任务回放

## 使用

1. 顶栏 `⋯ → 演示模式`。
2. 在右侧控制条输入一个真实终态 task id（`completed` / `failed` / `cancelled`），点“读取并回放”。
3. 播放条支持播放、暂停、0.5/1/2/4 倍速、上一条/下一条；`Esc` 退出。
4. 最后一拍显示战报卡，可导出 PNG。
5. Atlas 双击项目格会进入项目并平滑推进镜头；有在办任务时高亮对应真实任务建筑。

## 数据与取舍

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
