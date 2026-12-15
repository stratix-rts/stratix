# dev 内置包数据交付报告（task_1797322548309_10）

- **worker**：负暄（openclaw，本地模型；本回合未读到进程侧模型标识字段，标识以派单档案为准，runtime 侧记 unknown）
- **日期**：2026-12-15
- **分支**：`stratix/task_1797322548309_10`（独立 worktree，未 push、未开 PR、未 merge）
- **开工现场**：`pwd` = `/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797322548309_10/worktree`；`git rev-parse --abbrev-ref HEAD` = `stratix/task_1797322548309_10`

## 交付物

| 文件 | 动作 |
|---|---|
| `src/core/dev-pack.ts` | 新增 —— `DEV_PROJECT_TYPE_PACK` 纯数据，零依赖（只 import 同目录 `project-pack` 的类型） |
| `src/core/__tests__/dev-pack.test.ts` | 新增 —— 18 个用例 |
| `reports/weak-model/dev-pack-data-20261215.md` | 本报告（§6 交付物明列） |

既有文件一行未动（`git status --short` 只有两个新增源码文件 + 本报告）。

## 六映射表（§I.3 ① 开发包权威原文直译）

| kind | 设施（id / label） | 成果类型 | 怎么看（viewer） |
|---|---|---|---|
| `research` | `library` / 图书馆 | Markdown / HTML 报告 | 报告渲染（`report-render`） |
| `design` | `design-studio` / 画室 | 设计稿（图 / HTML） | 图片预览（`image-preview`）/ 应用内 HTML（`in-app-html`） |
| `code` | `machine-room` / 机房 | 源码 diff | 应用内 HTML · diff 视图（`diff-view` → `in-app-html`） |
| `test` | `laboratory` / 实验室 | 测试报告 | 报告渲染（`report-render`） |
| `review` | `review-room` / 评审室 | 评审意见 | 报告渲染（`report-render`） |
| `release` | `release-dock` / 发布台 | 变更集 | 原文「—」⇒ **不给 viewer**（不猜） |

`order` 0–5 按 §I.3 ① 表行序排，只是**街区内槽位序**，不是工序先后（工序链由 dependsOn 投影）。
缺省回落「通用工坊」归 `defaultProjectTypePack()`，本单未动。

## 每设施一句话理由

- **图书馆**：research 的成果是 Markdown / HTML 资料报告，图书馆 = 查阅与成文的地方（§I.3 ① 原文行 1）。
- **画室**：design 的成果是图 / HTML 设计稿，画室是视觉产出的工位（§I.3 ① 原文行 2）。
- **机房**：code 的成果是源码 diff，机房是写代码的地方（§I.3 ① 原文行 3；与 schema 层测试样例里 `machine-room`/机房 同 id 同 label，口径一致）。
- **实验室**：test 的成果是测试报告，实验室是跑实验验证的地方（§I.3 ① 原文行 4）。
- **评审室**：review 的成果是评审意见，评审室是过评审的地方（§I.3 ① 原文行 5）。
- **发布台**：release 的成果是变更集，发布台是出货的地方（§I.3 ① 原文行 6）。

配方说明：六设施全部给全六层（base/wall/opening/roof/dress/state），`itemId` 全空串占位 ——
建筑素材包**许可未核、未下载**（INTERACTION-LAYER「附：本文未做的事」），预挂资产名会让读口
以为素材存在；anchor / framePx 沿用 schema 层 `fallbackFacilityFor` 的占位姿势（anchor 全 0、64×80）。
占地恒 48，schema 硬校验。

## 校验输出（验收命令实跑）

`npm run -s typecheck`（通过，无错误输出）：

```
[task-engine dist] 清单已写入 .../packages/task-engine/dist/build-manifest.json fingerprint=dcde963feddc0aada74f29a2ca93e5a35e6dd1e6bc0153347d72ab5bfd017aa2 files=14
```

`npx jest src/core/__tests__/dev-pack.test.ts --silent=false 2>&1 | tail -6`：

```
Test Suites: 1 passed, 1 total
Tests:       18 passed, 18 total
Snapshots:   0 total
Time:        3.171 s
Ran all test suites matching /src\/core\/__tests__\/dev-pack.test.ts/i.
```

测试钉住（SPEC §4 四条 + 附加）：
① `validateProjectTypePack(DEV_PROJECT_TYPE_PACK)` 零错误放行；
② 六个 kind→facility 映射逐条断言（id + label + servesKinds，走 `resolveKindOrFallback` 真读口）；
③ 六设施配方逐层齐全（六层 key 都在、itemId 空串占位、占地 48、packId/facilityId 对齐）；
④ viewer open 值都在 `VIEWER_OPEN_MODES` 合法词表内；
附加：六 kind 全进词表、每设施只承接自己那一种 kind、release 不给变更集 viewer 但设施存在。

## 如实记录（拿不准 / 对不上的地方）

1. **SPEC 引用的 OWNER-REVIEW §十六/§十七/§十八不存在**：`OWNER-REVIEW-2026-12-14.md` 全文 168 行，
   只到 §十五（20:42 记忆轻量化）。没有按不存在的章节猜口径；实际依据是 §I.3 原文 + schema 层 +
   UBIQUITOUS-LANGUAGE（「依赖投影」「位置即状态」词条）。§一–§十五 里与数据相关的定案
   （§九-4「kind→facility 多:1」、§十一「位置即状态」）与本数据不冲突。**请父会话确认是否另有
   修订版文档**。
2. **html 认领重叠**：§I.3 ① 表里 research 的「Markdown / HTML 报告」怎么看是报告渲染，design 的
   「设计稿（图 / HTML）」怎么看是应用内 HTML —— 同一个 `html` 成果被两个 viewer 的 match 覆盖是
   原文的直接后果。谁优先是**接线单**读口的裁决，数据单不发明规则；已在 dev-pack.ts 头注记录。
3. **mime / ext 明细是常识填充**：§I.3 原文只给成果类型（图 / HTML / diff / 报告），没给 mime 明细；
   match 列表按通用取值填（md/markdown/html/png/jpg/jpeg/webp/gif/bmp/diff/patch + 常规 MIME）。
   接线单若要收紧由它裁决。
4. **stop 条款未触发**：§I.3 原文与 schema 形状核对过，六 kind / 六设施 / viewer open 封闭集合
   都放得下，无缺字段冲突。

## 边界自查

- 允许范围：`src/core/dev-pack.ts`（新增）、`src/core/__tests__/dev-pack.test.ts`（新增）、本报告。
- `src/core/project-pack.ts` 只读参照，一行未动；`packages/**`、`src/app/**`、`src/world/**` 未碰。
- 不 push、不开 PR、不 merge；未伪造测试或模型身份；core 零依赖（dev-pack.ts 只 import 同目录类型）。
