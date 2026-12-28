# world 订阅契约（world-subscription-contract）

> **状态**：v1 契约设计（task_1798448643902_1 · mission_1798417632770_53，2026-12-28）
> **owner 决策（2026-12-28）**：服务不依赖 world，world 依赖服务，改为**订阅机制**。
> **本单范围**：主仓**消费端** + 本契约。发布端与 world 侧守卫迁移是另立的 world 侧执行单（本单不碰 world 仓）。
> **术语**：按 docs/UBIQUITOUS-LANGUAGE.md（门禁 = 交付门禁，见 docs/SAC-GATES.md；任务工作区生命周期见 docs/TASK-WORKSPACE-LIFECYCLE.md）。

---

## 0. 一句话

world 构建完成后，向**约定位置**发布一份产物清单 **manifest**（构建指纹 / 产物路径 / 健康状态）；
主仓**只读这份 manifest**，不探 world 仓、不读宿主环境变量：
**有则消费**（等价替换过去 `STRATIX_WORLD_PATH` reach-in 提供的信息），**无则跳过**（等价「world 不可达」档）。

---

## 1. why（被替换的旧形态）

repo-split 后主仓仍经环境变量 `STRATIX_WORLD_PATH` **reach-in** 读 world 仓路径：

- 守卫 `src/app/services/cli-transport/__tests__/lane-idle-profile-wiring.test.ts` 在模块顶层解析 world 根，
  shell 没设 env 就整文件红（2026-12-28 实证，曾被误判「全量 flake」）；
- 门禁 / 验收环境自持靠 `env → <仓>/stratix-world → <仓父目录>/stratix-world` 探邻居目录 ——
  主仓服务**自己去找 world 仓**，依赖方向反了。

订阅形态把依赖方向掰正：world **主动告诉**服务自己在哪、构建产物是什么、健康不健康；服务**只听**。

---

## 2. 约定位置（消费端只认这几处，按序）

manifest 文件名固定：**`.stratix/world-manifest.json`**（相对各基目录；`.stratix/` 已是网关运行时目录，`.gitignore` 已排除，不入库）。

| 序 | 基目录 | 谁用 | 说明 |
|---|---|---|---|
| ① | `<dataDir>`（服务数据目录） | 门禁管线 / 任务工作区生命周期 | **运行时订阅槽**：world 发布端向它所依赖的服务实例发布。多实例各发各的。 |
| ② | `<repoRoot>`（主仓检出根 / 任务工作区） | 同上（① 未命中时） | **开发期订阅槽**：本机开发手工放一份，零 env 即全功能（omakase：缺省即全功能）。 |
| ③ | 显式 `manifestPath`（函数参数） | 测试 / 显式装配 | 不探测别的槽，直接读这一份。 |

查槽顺序 = ① → ②（按传入顺序）→ 都没有 = **无 manifest**。**不存在**任何「读环境变量找 world」的路径（服务侧）。

---

## 3. Schema（v1）

```json
{
  "schema": "stratix.world-manifest/v1",
  "publishedAt": "2026-12-28T09:00:00.000Z",
  "build": {
    "commit": "3f2a9c1e7b8d4a6f0c1e2d3b4a596877e8f9a0b1",
    "fingerprint": "9d1f4c2e7b8a6d3f0c1e2d3b4a596877e8f9a0b1c2d3e4f5a6b7c8d9e0f1a2b",
    "builtAt": "2026-12-28T08:59:30.000Z"
  },
  "health": "ok",
  "world": { "root": "/home/hotjp/Work/stratix-world" },
  "artifacts": [
    { "kind": "source-tree", "path": "/home/hotjp/Work/stratix-world", "status": "ok" },
    { "kind": "hud-dist", "path": "/home/hotjp/Work/stratix-world/dist/hud", "status": "ok" }
  ]
}
```

| 字段 | 类型 | 必填 | 语义 |
|---|---|---|---|
| `schema` | 字面量 `"stratix.world-manifest/v1"` | 是 | 不匹配 ⇒ 整份 manifest **不消费**（不猜语义）。 |
| `publishedAt` | ISO-8601 字符串 | 是 | 发布时刻（可读性；消费端不做时效判断）。 |
| `build.commit` | 字符串 | 是 | world 仓 HEAD（发布时）。 |
| `build.fingerprint` | 64 位 hex（sha256） | 是 | **构建指纹**：world HEAD + 构建输入的摘要；同指纹 = 同产物。消费端 v1 只透传不校验。 |
| `build.builtAt` | ISO-8601 字符串 | 是 | 构建完成时刻。 |
| `health` | `"ok" \| "degraded" \| "failed"` | 是 | **健康状态**：`failed` ⇒ 消费端视同「无 manifest」（跳过）；`degraded` ⇒ 仍消费（日志留痕）。 |
| `world.root` | 绝对路径字符串 | 是 | world 仓根。消费端仍按 `src/hud` 标记层校验（空壳/失联 ⇒ 跳过）。 |
| `artifacts[]` | 数组 | 是（可空） | 产物路径清单；`kind` 自由字符串（v1 约定值见下）；`status` 同 `health` 枚举。 |
| `artifacts[].path` | 绝对路径字符串 | 是 | 产物路径（目录或文件）。 |

`artifacts[].kind` v1 约定值：`source-tree`（world 源码树，= dev 回退物化的源）、`hud-dist`、`world-dist`、`sprites`。
未识别的 `kind` 原样保留，消费端忽略。

**校验口径**（消费端 `readWorldManifest`）：任一必填缺失 / 类型不符 / `schema` 不符 ⇒ 该槽**无效**，继续下一槽（不抛、不猜）。

---

## 4. 发布时机（world 侧执行单落地；这里只定口径）

1. world 构建**成功**后（含 HUD / world 面产物）发布 `health: "ok"`；
2. 构建失败也发（`health: "failed"` + 失败时的 `world.root`），**让消费端知道「world 在但坏了」而不是「没 world」**；
3. 发布 = 原子写（临时文件 + rename），先写 `<dataDir>/.stratix/world-manifest.json`，再视需要写检出槽；
4. 发布端**不删除**旧 manifest（失败用 `health` 表达；删除 = 「world 不可达」，只在卸载时发生）。

---

## 5. 消费语义（主仓，本单实现）

```
resolveWorldPath(options):
  显式配置 worldPath（非空 = 覆盖不探测；null/空 = 关闭）   ← 运行时显式配置面，不是 env
  否则 ⇒ 按序查槽读 manifest：
       有效（schema 对 / 必填齐 / health≠failed / world.root 过 src/hud 标记校验）⇒ 返回 world.root
       无效或不存在 ⇒ 继续下一槽
  都没有 ⇒ null ⇒ 调用方「跳过」（不注入、不物化、守卫不读 world 源）
```

消费点（主仓）与「无 manifest 则跳过」的落点：

| 消费点 | 有 manifest | 无 manifest（跳过） |
|---|---|---|
| 交付门禁 `delivery-gate-service`（门禁 env 自持） | 门禁命令 env 带契约传递键（§6） | 不注入；证据 `worldPath: null` |
| 任务工作区生命周期 `task-workspace-lifecycle-node` | `executionEnvironment.worldPath` 进租约 | 键缺席（executionEnvironment 形状不变） |
| 验收环境自持 `task-delivery-node`（G2 审计面） | 命令 env 带契约传递键，dev 回退物化可定位 world | 不注入；物化补不齐 ⇒ `verification_environment_unavailable`（判不了，不冤杀） |
| 守卫 `lane-idle-profile-wiring.test.ts`（③ 源文本段） | 读 world 检出的 `src/electron/main.ts` | **显式 skip + 指针**（不红） |

测试钉：`src/app/services/__tests__/world-manifest.test.ts`（无 manifest / 坏 manifest / `health:failed` / 标记层缺失 ⇒ null）。

---

## 6. 契约传递键（服务 → 脚本）：`STRATIX_WORLD_PATH`

键名**保留**，语义**变了**：它不再是「宿主指路给服务」，而是**服务把从 manifest 解出的 world 根交给脚本**（npm pre-hook 的 `scripts/sync-dev-fallback.mjs` 没法收 argv，env 是唯一通道）。

- 服务侧：**不读**该键（`resolveWorldPath` 已无 env 分支）；只写（注入门禁命令 / 验收命令 / worker 会话 env）。
- 脚本侧：读该键 = **契约消费点**（值来自 manifest）。脚本自带的 `--world` / 邻居目录候选链是**本机开发兜底**，不是服务 reach-in（迁移候选，见战报清单）。
- 合同里逐条内联 `STRATIX_WORLD_PATH=` 的旧做法**作废**（门禁 env 自持已替代）。

---

## 7. 迁移清单（不在本单动，交 world 侧执行单）

| 项 | 现状 | 迁移去向 |
|---|---|---|
| 发布端 | 不存在 | world 构建后写 `<dataDir>/.stratix/world-manifest.json`（§4） |
| systemd drop-in `world.conf`（`Environment=STRATIX_WORLD_PATH=…`） | 仍给服务进程 env（服务已不读，**可删**） | 删 drop-in；改由发布端落 manifest |
| 守卫 `lane-idle-profile-wiring.test.ts` ③ 段 | 订阅消费 + 缺省 skip（本单） | 整段迁 world 仓（world 守自己的生产源） |
| `scripts/**` 的邻居目录候选链 | 本机开发兜底（本单逐条标注） | world 侧执行单裁决：改读 `.stratix/world-manifest.json` 或保留为纯开发兜底 |

**上线顺序警告**：本单合并后，若 `<dataDir>/.stratix/world-manifest.json` 尚未发布，生产门禁里需要 World 面的步骤会落到「world 不可达」档（typecheck 前置红 / 验收判不了）。过渡止损：`<dataDir>/gate-world.json` 写 `{"worldPath": "<world 根>"}`（显式配置面，门禁管线专用）。
