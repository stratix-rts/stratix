# minimax 车道 node 双腿漂移自持：rebuild 指引与验证步骤（派单方入口）

- 任务：task_1797821517227_1（重建 mission_1797792312046_11）
- 适用症状：minimax（试墨 · mcode 通道）派单第 2 步被 **native-preflight blocked** 拦下，
  reason 里同时出现**两个** node 版本/ABI（如 spawn env PATH 腿 v26.14.0 / NODE_MODULE_VERSION 147
  vs 真实 exec 腿 v24.22.1 / 137），文案含「双方各是什么」「差在哪」「怎么对齐」三段。
- 术语口径：`docs/UBIQUITOUS-LANGUAGE.md`（车道 / worker / native-preflight / 双腿）。

## 0. 这份指引解决什么

mcode 的启动命令是 `mise exec node@26.14.0 -- npx -y -p @minimax-ai/code@0.8.3 mcode exec …`。
这条命令里活着**两颗 node**：

| 腿 | 解析口径 | 正常形态 |
|---|---|---|
| **spawn env PATH 腿** | 探针按 spawn env 的 PATH 解析「CLI 进程会看到的 node」 | mise 钉版 node@26.14.0（ABI 147） |
| **exec 腿**（观测腿） | 探针真跑一次同款 mise 观测腿，从它回报的**内层 PATH** 解析 | 同一颗 26.14.0/147（双腿一致） |

两腿漂移 ⇒ 同一份 better-sqlite3 原生产物只可能满足一个 ABI ⇒ 车道不可用。
**修复目标永远是「腿同源」，不是把 preflight 拦截调松。**

## 1. 入口命令（漂移确诊后按序执行）

```bash
# ② 确认钉版 node 在位（adapter 钉死的版本是 26.14.0，不是最新版）
mise where node@26.14.0
#   输出 …/installs/node/26.14.0 ⇒ 在位；
#   落空 ⇒ mise install node@26.14.0

# ③ 按统一后的 ABI 重编 npx 缓存里的 better-sqlite3
#    （产物 ABI = 双腿统一后的那颗 node 的 ABI；_npx 缓存可能有多个目录 ⇒ 全部重编）
for d in ~/.npm/_npx/*/node_modules/better-sqlite3; do
  (cd "$d" && mise exec node@26.14.0 -- npm rebuild better-sqlite3) && echo "rebuilt: $d"
done

# ④ 复核：双腿与产物三方一致（第一条应打 v26.14.0；第二条应打 load-ok abi=147）
env PATH="$(mise where node@26.14.0)/bin:$PATH" node -v
mise exec node@26.14.0 -- node -e \
  "const D=require('$HOME/.npm/_npx/8b417379897a03ba/node_modules/better-sqlite3'); new D.Database(':memory:').exec('create table t(a)'); console.log('load-ok abi='+process.versions.modules)"
```

第 ④ 步 require 的缓存哈希目录（`8b417379897a03ba`）以 blocked reason / 探针报告里给的
包根为准；本机缓存目录不止一个时对每个都跑一遍。

## 2. 2026-12-21 复发形态的特殊说明（本单修的点）

12-21 的 blocked **不是**产物 ABI 又编错了（产物当时已是 147、可被 26.14.0 加载），而是
**探测的观测腿跑错了环境**：`defaultNodeRunner` 不传 env ⇒ mise 观测腿继承 gateway 进程 env
⇒ 观测出的「内层 PATH」不是 CLI 进程将看到的那份 ⇒ exec 腿解析到外来的 node-v24.22.1/137。
此形态自 **task_1797821517227_1** 起在代码层自持（探针每次跑腿强制带这次 spawn 的最终 env，
见 `src/app/services/cli-transport/native-preflight.ts` 的 `NativeNodeRunInput.env`）。

**遇到该形态（产物 ABI 正确仍 blocked）⇒ 升级 gateway 后重派即可，不需要 rebuild。**

## 2b. 分流表（先判断是哪一类，再动手）

| 现象 | 根因 | 动作 |
|---|---|---|
| blocked reason 里产物 ABI ≠ 实跑腿 ABI | 产物 ABI 编错 | §1 ③ 重编（全缓存目录） |
| 产物 ABI 正确仍 blocked，且双方 node 路径不同 | 观测腿 env 未同源（旧 gateway） | 升级 gateway 后重派；不必 rebuild |
| `mise where node@26.14.0` 落空 | 钉版 node 未安装 | `mise install node@26.14.0`（版本钉死，不可换） |
| 探针 unknown 放行 + warning | 探测基础设施出错 | 不拦是口径；看 gateway 日志 `[cli-transport]` 行定位 |

## 2c. per-character node 版本覆盖（可选、手动）

adapter 钉 26.14.0 是**车道级缺省**（`MINIMAX_NODE_VERSION`）。per-character 覆盖不读配置文件：
唯一入口是 adapter 装配处给工厂传 `createMinimaxAdapter({ nodeVersion: '…' })`。改版本必须连
产物 ABI 一起换（§1 ③ 用对应版本重编），否则双腿在「版本」上漂移、preflight 会拦——
那是预期行为，不是 bug。

## 3. 验证步骤（派单方）

1. §1 ④ 的复核命令对每个 npx 缓存目录都输出 `load-ok abi=147`（或与钉版腿一致的 ABI）；
2. 派一条试墨冒烟任务（minimax 车道），应不再出现 native-preflight blocked；
3. 若仍 blocked：读 blocked reason 里的「双方各是什么 / 差在哪 / 怎么对齐」三段，
   按分流表（§2b）归类处理；禁止放宽 preflight 判定来「修」它。
