# minimax 车道 native 预检拦截真机验证收口（mission_1797695419516_1）

- 收口单：task_1797723975773_16（dsh / 试锋，仅写本报告，零业务代码改动）
- 验证主体：三次实弹派单均发生在生产实例 stratix-autopilot @ c29e7313 上
- 证据源：`/home/hotjp/Work/stratix-autopilot-data/task-artifacts/task_1797723486884_5/session.log`、`task_1797723693788_10/session.log`、`task_1797723753507_13/session.log`（只读引用）
- 时间口径：下表时刻由 session.log 内 `createdAt` / `at` 毫秒时间戳换算为本地时间；与任务单原文所记时刻的出入在表后注明。

## 一、三次拦截证据表

| # | task id | 派单时刻（createdAt） | 判死时刻（spawn_failed at） | 死亡来源链 | 报错要点 |
|---|---------|----------------------|----------------------------|-----------|----------|
| R1 | task_1797723486884_5 | 2026-12-20 07:38:06.901 | 07:38:09.188 | `cat=spawn_failed`，`exit=null`；driver=miss，cgroup/audit/journal/dmesg=na；`idle=0;wall=0;reason=none`（拉起后 ~2.3s 即判死，非 idle/wall 超时） | `better_sqlite3.node` 编于 **NODE_MODULE_VERSION 137**，本次运行 node 要求 **147**；reason 链逐腿给出版本：mise `node@26.14.0` 腿 =147（本次失配腿）、PATH node 23.11.1 腿 =131，两腿各附 rebuild 命令 |
| R2 | task_1797723693788_10 | 2026-12-20 07:41:33.809 | 07:41:36.073 | 同上（spawn_failed，全探针 miss/na，idle=0 wall=0） | 上游报错变为编于 **131** / 要求 **147**（此时双腿 rebuild 仍在进行中）；修复口径仍逐腿列出 147 腿与 131 腿各自的 rebuild 命令 |
| R3 | task_1797723753507_13 | 2026-12-20 07:42:33.529 | 07:42:35.765 | 同上（spawn_failed，全探针 miss/na，idle=0 wall=0） | 上游报错同 R2（131 / 147）；reason 链两腿标注「探针未给出版本」但**逐腿给出版本要求与 rebuild 口径**（147 腿 mise 命令、131 腿 PATH 前缀命令） |

时刻出入说明：任务单原文记 R2 派于 07:41:35、R3 派于 07:47:35；按 session.log 毫秒戳换算 R2 = 07:41:33.8、R3 = 07:42:33.5。R3 与原文相差约 5 分钟，本表以日志戳为准；换算结果与 §二所述 07:40–07:43 两次 rebuild 窗口自洽（R3 落在窗口内仍被拦截）。

### session.log 原文关键行（摘录）

三次的「死亡来源链」step 同形（以 R1 为例）：

```json
{"label":"死亡来源链","detail":"{\"exit\":null,\"cat\":\"spawn_failed\",\"at\":1797723489188,\"paths\":{\"driver\":\"miss\",\"cgroup\":\"na\",\"audit\":\"na\",\"journal\":\"na\",\"dmesg\":\"na\"},\"timers\":\"idle=0;wall=0;reason=none\"}"}
```

R1 failed.reason 报错要点（原文截选）：

```
CLI 拉起失败：worker native 依赖 ABI 失配：better-sqlite3 的原生模块不能被本次运行用的 node 加载
⇒ 已在拉起前拦截（不建工作区、不落产物、不静默重试）。
上游原文：The module '/home/hotjp/.npm/_npx/8b417379897a03ba/node_modules/better-sqlite3/build/Release/better_sqlite3.node'
was compiled against a different Node.js version using NODE_MODULE_VERSION 137. This version of Node.js requires NODE_MODULE_VERSION 147. ...
本次 spawn 实际会用到 2 颗不同的 node（**每颗都要能加载它**；只重编探到的那颗会立刻复发）：
  · mise exec node@26.14.0 腿（实测 v26.14.0 / NODE_MODULE_VERSION 147）（本次失配的腿） ⇒ … mise exec node@26.14.0 -- npm rebuild better-sqlite3
  · PATH node …/23.11.1/bin/node 腿（实测 v23.11.1 / NODE_MODULE_VERSION 131） ⇒ env PATH="…/23.11.1/bin:$PATH" npm rebuild better-sqlite3
```

R2 / R3 差异仅在上游 ABI 数字（均变为编于 131 / 要求 147）与 R3 的逐腿标注（「探针未给出版本」，但 rebuild 口径两腿齐全），全文见各自 session.log `failed` 事件。

### 三次被拒后「spawn_failed 不连坐」实证

- 同一 mission 下 R1 failed 后仍能派 R2、R2 failed 后仍能派 R3 —— 编组任务未被单次 spawn_failed 连带终结；
- 任务单口径：三次被拒后编组任务均保持 running、可重派；
- reason 链明示「不建工作区、不落产物、不静默重试」，三次 task-artifacts 目录中均无产物级 diff（仅 session.log 等运行证据），与拦截语义一致。

## 二、结构性结论

minimax 车道的 spawn 命令含**两颗 node**：

1. mise 钉版腿：`mise exec node@26.14.0`（NODE_MODULE_VERSION **147**）；
2. mcode bin 腿 PATH node：23.11.1（NODE_MODULE_VERSION **131/137** 视宿主安装而定）。

两腿共用同一份 npx 缓存里的 better-sqlite3 原生产物（`~/.npm/_npx/8b417379897a03ba/.../better_sqlite3.node`）——**单一 .node 不可能同时满足两个 ABI，rebuild 一腿必然覆盖另一腿**。本轮 07:40–07:43 两次 rebuild 实测互相覆盖：R1 报编于 137、R2/R3 报编于 131，正是先按 147 腿重编（把产物刷成 147 后 R1 才报得出 137 旧值）与后按 131 腿重编互相冲掉的痕迹。

解法不在本单范围，归 **mission_1797693098495_84**：统一两腿到同一颗 node，再按该 ABI 重编一次。机制考据与双口径定案详见 `reports/ops/preflight-probe-vs-exec-node.md` §二–§七（mcode node 解析实证、双口径对照、R1/R2 对账、方案比选、落地回归、从严后果）。

## 三、结论

- **预检拦截 ✓**：三次派单均在拉起前被 native 依赖预检拦死（spawn_failed，~2.3s 判死，idle/wall 全 0），无假放行；
- **不连坐 ✓**：三次被拒后编组任务保持 running、连续重派成功，spawn_failed 只终结单次派单；
- **结构化 reason ✓**：三次报错均含上游 ABI 原文 + 逐腿版本 + 逐腿 rebuild 修复命令；
- **结构死结**：双腿共用一份 .node、rebuild 互覆，归 mission_1797693098495_84；
- **本机解禁两步**（统一 node 腿 + 按统一 ABI 重编一次）留给 _84 报告，本单不执行、不试解。

---
落款：收口单 task_1797723975773_16（试锋 / dsh）· mission_1797695419516_1 发版验收收口 · 2026-12-20 · 基点 c29e7313
