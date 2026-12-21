# extra_rw_paths 真机探针（m119 发版验证）

- 任务：task_1797879679729_1（沙箱可写域真机探针，零代码改动）
- 探针角色：执矩（worker 沙箱内直接观测）
- 执行时间：2026-12-22 03:01（本机时区 +0800）
- 探针目标仓：`/home/hotjp/Work/stratix-world`
- 探针工作区（本报告落点）：`/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797879679729_1/worktree`

## 结论（先看这里）

**附加可写仓 `stratix-world` 在 worker 沙箱内真可写。**

三步探针全部实测通过：

| 探针 | 期望 | 实测 | 判定 |
|------|------|------|------|
| ① `git status --porcelain` 在 world 仓可跑通 | 无 EROFS / 无只读报错 | 正常输出两条未跟踪项，exit=0 | ✅ |
| ② `touch .rw-probe-<epoch>` 可创建、`ls -la` 可见、`rm` 可删 | 可写、可确认存在、删干净不留痕 | touch/ls/stat/rm 全部 exit=0，文件确实存在过，删后 `ls` 报「没有那个文件或目录」 | ✅ |
| ③ `/proc/self/mountinfo` 有 `stratix-world` bind 行 | 有 rw bind 记录 | 第 48 行存在，`rw,nosuid,nodev,relatime`，root=`/@home/hotjp/Work/stratix-world` | ✅ |

即：m119 的 `workspace.extra_rw_paths` 合同字段在真机上确实把附加仓以 **可写 bind** 形式挂进了沙箱挂载命名空间，写入路径通畅，无残留。

## 探针 ① — world 仓 git status

```
$ git -C /home/hotjp/Work/stratix-world status --porcelain
?? src/spike/planet-lod/VERDICT.md
?? src/spike/planet-lod/run-video.mjs
[exit=0]
```

说明：

- 命令**未**报 `fatal: detected dubious ownership` / `could not open .git/index` / `Read-only file system`，索引可读可写，git 在该仓内可正常工作。
- 两条未跟踪项是探针前即已存在的存量内容（探针前后两次 `git status` 输出完全一致），**不是**本探针产生的；本探针的临时文件在第 ② 步即建即删。

> 备注：`git status` 可能刷新 `.git/index` 的 stat 缓存（索引内容语义不变）。这是第 ① 步被派单明确指定的动作，属预期副作用，非代码/内容改动。

## 探针 ② — 附加可写域写穿测试（即建即删）

```
$ cd /home/hotjp/Work/stratix-world
$ EPOCH=$(date +%s); F=".rw-probe-${EPOCH}"
=== ② probe file: .rw-probe-1797879692 (epoch=1797879692) ===
[touch exit=0]
-rw-r--r-- 1 hotjp hotjp 0 12月22日 03:01 .rw-probe-1797879692
[ls exit=0]
--- stat ---
.rw-probe-1797879692 size=0 mode=-rw-r--r-- mtime=2026-12-22 03:01:32.121502327 +0800
--- git status after touch (probe visible to git?) ---
?? .rw-probe-1797879692
[grep exit=0]
[rm exit=0]
--- confirm removed ---
ls: 无法访问 '.rw-probe-*': 没有那个文件或目录
--- git status after rm ---
?? src/spike/planet-lod/VERDICT.md
?? src/spike/planet-lod/run-video.mjs
```

说明：

- `touch` 返回 0 ⇒ 目录项可创建（写穿），若沙箱只读会以 `EROFS` 失败。
- `ls -la` 与 `stat` 都确认文件真实存在、属主 `hotjp`、大小 0、权限 `-rw-r--r--`。
- 探针期间 `git status` 把它列为 `??` ⇒ 它确实落在 world 仓的工作树里（不是写到了别处或 overlay 的另一层）。
- `rm` 返回 0，随后 `ls .rw-probe-*` 报「没有那个文件或目录」，最后一次 `git status` 与探针前逐字一致 ⇒ **不留痕**。
- 全程只用了 `.rw-probe-<epoch>` 一个临时文件，文件名含 epoch 便于事后辨认，且已确认不存在残留。

## 探针 ③ — mountinfo bind 行证据

```
$ grep -n 'stratix-world' /proc/self/mountinfo
48:883 864 0:30 /@home/hotjp/Work/stratix-world /home/hotjp/Work/stratix-world rw,nosuid,nodev,relatime master:162 - btrfs /dev/mapper/root rw,compress=zstd:3,ssd,discard=async,space_cache=v2,subvol=/@home
```

（`grep -c 'stratix-world' /proc/self/mountinfo` = **1**）

字段解读：

- 第 6 段挂载点 = `/home/hotjp/Work/stratix-world`，**挂载源 root = `/@home/hotjp/Work/stratix-world`** —— 即该目录被从 btrfs 子卷 `@home` 单独 bind 出来，与工作区根（`/@home` 整棵）分离。
- 挂载选项含 **`rw`** ⇒ 该 bind 在当前挂载命名空间内以可读写方式挂载；`nosuid,nodev,relatime` 为沙箱常规加固项，不影响写入。
- 全量 `/home/hotjp/Work` 下的挂载点对照（可见 world 仓是**独立于**工作区 worktree 的单独条目）：

```
33: /home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797879679729_1/worktree  | btrfs | root=/@home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797879679729_1/worktree
34: /home/hotjp/Work/stratix-autopilot/node_modules  | btrfs | root=/@home/hotjp/Work/stratix-autopilot/node_modules
35: /home/hotjp/Work/stratix/.git/worktrees/worktree2  | btrfs | root=/@home/hotjp/Work/stratix/.git/worktrees/worktree2
36: /home/hotjp/Work/stratix/.git  | btrfs | root=/@home/hotjp/Work/stratix/.git
37: .../task_1797879679729_1/execution/data  | btrfs | root=.../execution/data
38: .../task_1797879679729_1/execution/logs  | btrfs | root=.../execution/logs
48: /home/hotjp/Work/stratix-world  | btrfs | root=/@home/hotjp/Work/stratix-world      ← 附加可写仓
```

## 改动面声明

- 本任务除**本报告**（`reports/weak-model/probe-extra-rw-paths-20261222.md`）外，在 autopilot 工作区内**零改动**。
- world 仓内的探针文件 `.rw-probe-1797879692` 已删除；world 仓 `git status --porcelain` 探针前后一致（两条存量未跟踪项），**无残留**。
- 未执行 npm ci / npm install，未触碰共享检出的依赖。

## 探针边界（诚实声明）

1. 本探针在 **worker 沙箱内**观测，mountinfo 反映的是**当前 worker 进程所在挂载命名空间**——这正是要验证的对象（附加可写域是否被注入沙箱），因此证据链自洽；但它不能替代「宿主机 / 其他 worker 的挂载视图」的旁证。
2. 第 ③ 步只证明 world 仓以 rw bind 存在于本命名空间；「该 bind 由 `extra_rw_paths` 字段产生」的归因，依赖 m119 已合入 master 的实现（`checkExtraWritablePath` 派单面 + 沙箱面纵深防御），本次未做代码走读复核（派单明确要求零代码改动）。
3. 第 ① 步 `git status` 可能刷新 world 仓 `.git/index` 的 stat 缓存，内容语义无变化。
