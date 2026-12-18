# 未合并分支 A∪C 删除执行 · 当场重算（任务 task_1797613054389_1）

- 任务号：task_1797613054389_1（受派 worker：验潮 · openclaw 通道 · 发版后真机验收角色）
- 执行日期：2026-12-19（本地时区）；基线 `origin/master = 1928d2b455a9cac8fc55b2ae4599e93a0ffbc93a`（与远端 `refs/heads/master` 一致，已用 `git ls-remote` 核对，未 fetch）
- 授权：owner checkpoint 2026-12-18 22:41/22:50（A/C 桶分支删除）；判据源 `reports/ops/unmerged-branch-triage.md` §判据 + `docs/design/branch-lifecycle.md` gate0-3
- 性质：纯运维单，**零代码改动**；删除动作只作用于本地分支引用，**未 push、未开 PR、未 merge、未写主检出**

## 0. 开工现场（原样贴出）

```console
$ cd /home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797613054389_1/worktree
$ pwd && git rev-parse --abbrev-ref HEAD
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797613054389_1/worktree
stratix/task_1797613054389_1
```

仓库归属：`git rev-parse --git-common-dir` = `/home/hotjp/Work/stratix/.git` ⇒ 本工作区、`/home/hotjp/Work/stratix`（主检出）、`/home/hotjp/Work/stratix-autopilot`（登记册 `sourceRoot`）是**同一个 git 仓的三个 worktree**，分支引用共享，删除落在共享的 `refs/heads/` 上。

## 1. 一句话结论

**当场对当前 `origin/master` 重算 A∪C 后，在派单文字范围（`stratix/task_*`）内的 268 条已逐条核验并删除**（A 222 + C 46），零失败；另 20 条同为 A/C 判定成立但分支名前缀是 `autopilot/*`（派单文字「只删本地 `stratix/task_*` 引用」范围外）**未删**，证据齐备待一句确认；保护清单零触碰。

## 2. 为什么没直接跑 `scripts/unmerged-branch-triage.ts`（重要口径变更）

开工时先跑了该脚本（只读、输出另存）：

```console
$ npx tsx --tsconfig tsconfig.test.json scripts/unmerged-branch-triage.ts --out /tmp/task_1797613054389_1/triage-baseline-cutoff.json
[triage] 对账：0(merged)+0(unmerged)=0(候选@cutoff)，基线 62+362=424 ⇒ 不一致（漂移，见 baseline 字段）
[triage] 三桶：A=0 B=0 C=0 error=0（和=0）
[triage] fail-closed：基线对账不成立（cutoff 快照漂移）
```

**原因不是口径错，是世界变了**：2026-12-19 00:21–00:24 CST 的真机批量回收单（task_1797610162708_9）把 451 条 retained 工作区全部回收 ⇒ 登记册 `state='retained'` 归零 ⇒ `sweepRetainedWorkspaces` 的候选集（判据只考察 retained 集）现在是 **0 条**（登记册实测：`reclaimed 1124 / active 12 / recycled 13`，无 retained）。

处置（按派单「或逐条同判据重算」这一条路走）：

- 候选集按 `docs/design/branch-lifecycle.md` §1.0 的 gate0 重建：`state ∈ {retained, reclaimed}` + 任务终态 + 编组终相 + 静默期 30 分钟已过 + 分支存在 + 未被任何工作区 checkout（`git worktree list --porcelain`）；
- 判据**逐字同源** triage 工具：A = `git cherry origin/master <b>` 无 `+` 行；C = 源任务 failed/cancelled ∧ `git diff origin/master...<b> --stat` 无实质内容；error = git 子进程失败（fail-closed）；脚本落在 `/tmp/task_1797613054389_1/recompute.mjs`（只读，临时文件按纪律放 /tmp）；
- **删除范围仍限定在审计的 362 条授权总体**（owner 22:50 checkpoint 的 A 238 / C 50），不外扩到登记册全量（外扩属超授权范围）。

## 3. 当场重算结果（基线 `origin/master = 1928d2b455a9cac8fc55b2ae4599e93a0ffbc93a`）

| 项 | 审计时点（基线 2aa8e266） | 当场重算（1928d2b4） |
|---|---|---|
| 授权总体 | 362 | 362 |
| A（可删，cherry 无 `+` 行） | 238 | 222 |
| B（有货，cherry 有 `+` 行） | 74 | 68 |
| C（废弃半成品，终态 ∧ 空 diff） | 50 | 46 |
| error（git 失败，fail-closed） | 0 | 0 |
| 翻桶（审计桶 ≠ 重算桶） | — | **0** |
| 范围外闸门（分支名前缀不在派单范围） | — | 26 |

重算明细（口径 JSON：`/tmp/task_1797613054389_1/recompute.json`）：

- 重算 A∪C = A 222 + C 46 = **268**（范围内 268 + 范围外 `autopilot/*` 20 条），与 owner 授权的 288 条逐桶吻合；
- **翻桶 0 条**：master 从 2aa8e266 前进到 1928d2b4 期间，288 条 A/C 的归桶结论没变（cherry 只增不减 ⇒ A 稳定；C 由终态 ∧ 空 diff 决定 ⇒ 稳定）；
- **error 桶 0 条** ⇒ 无 fail-closed 停手，不需要 `stratix_task_question`；
- 26 条范围外闸门里另有 B 6 条（`autopilot/*` 且 cherry 有 `+` 行）⇒ 既不在 A/C、也不在派单范围，不动。

## 4. 删除清单（当场重算的 A∪C，逐条 268 条）

| # | taskId | 分支名 | 桶 | 判据证据（一行） | tip |
|---:|---|---|---|---|---|
| 1 | task_1797160510730_1 | `stratix/task_1797158869514_18` | A | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `ea1f2040` |
| 2 | task_1797162483211_3 | `stratix/task_1797162483211_3` | A | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `fa229ea3` |
| 3 | task_1797168148552_12 | `stratix/task_1797168148552_12` | A | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `e104c821` |
| 4 | task_1797169200131_18 | `stratix/task_1797169200131_18` | A | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `17c8f19d` |
| 5 | task_1797172335292_1 | `stratix/task_1797172335292_1` | A | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `f338f550` |
| 6 | task_1797172338641_3 | `stratix/task_1797172338641_3` | A | cherry +0/-0；diff 5 files changed, 324 insertions(+), 10 deletions(-)；patch 等价覆盖（tip 非祖先） | `257d5bb5` |
| 7 | task_1797172387377_5 | `stratix/task_1797172387377_5` | A | cherry +0/-0；diff 5 files changed, 324 insertions(+), 10 deletions(-)；patch 等价覆盖（tip 非祖先） | `af7539fa` |
| 8 | task_1797175679203_1 | `stratix/task_1797175679203_1` | A | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `8b02da45` |
| 9 | task_1797175679268_3 | `stratix/task_1797175679268_3` | C | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `ff410f32` |
| 10 | task_1797177269497_6 | `stratix/task_1797177269497_6` | A | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `8abed0d6` |
| 11 | task_1797178257999_14 | `stratix/task_1797178257999_14` | C | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `b1a3f4ca` |
| 12 | task_1797178408926_16 | `stratix/task_1797178408926_16` | A | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `bfa5297f` |
| 13 | task_1797181743231_30 | `stratix/task_1797181743231_30` | C | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `cdd06733` |
| 14 | task_1797182028609_35 | `stratix/task_1797182028609_35` | C | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `6e2d0ff9` |
| 15 | task_1797182697845_38 | `stratix/task_1797182697845_38` | C | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `c9eef615` |
| 16 | task_1797183181983_40 | `stratix/task_1797183181983_40` | A | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `dba07d3f` |
| 17 | task_1797183428459_44 | `stratix/task_1797183428459_44` | A | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `5815fbb1` |
| 18 | task_1797184030939_47 | `stratix/task_1797184030939_47` | A | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `55fb5ca9` |
| 19 | task_1797185497045_59 | `stratix/task_1797185497045_59` | A | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `831af73c` |
| 20 | task_1797185741902_62 | `stratix/task_1797185741902_62` | A | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `7a1b2ffa` |
| 21 | task_1797187170991_66 | `stratix/task_1797187170991_66` | A | cherry +0/-1；diff 14 files changed, 2351 insertions(+), 53 deletions(-)；patch 等价覆盖（tip 非祖先） | `8223e97c` |
| 22 | task_1797188373044_1 | `stratix/task_1797188373044_1` | A | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `3327b89a` |
| 23 | task_1797188376878_3 | `stratix/task_1797188376878_3` | A | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `f54995ad` |
| 24 | task_1797193742429_3 | `stratix/task_1797193742429_3` | A | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `18349b42` |
| 25 | task_1797194520324_7 | `stratix/task_1797194520324_7` | A | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `baa80391` |
| 26 | task_1797197781610_1 | `stratix/task_1797197781610_1` | A | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `a40dc8f7` |
| 27 | task_1797197932150_4 | `stratix/task_1797197932150_4` | A | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `aa391975` |
| 28 | task_1797199053322_1 | `stratix/task_1797199053322_1` | A | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `687f74c0` |
| 29 | task_1797199111114_3 | `stratix/task_1797199111114_3` | A | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `8d4980f0` |
| 30 | task_1797200489517_9 | `stratix/task_1797200489517_9` | A | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `a4f7b55e` |
| 31 | task_1797202256678_20 | `stratix/task_1797202256678_20` | A | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `44574d21` |
| 32 | task_1797203120291_23 | `stratix/task_1797203120291_23` | A | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `c2a91e7d` |
| 33 | task_1797204510300_27 | `stratix/task_1797204510300_27` | A | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `0eb6edbf` |
| 34 | task_1797205767669_33 | `stratix/task_1797205767669_33` | A | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `453bae4f` |
| 35 | task_1797205777337_35 | `stratix/task_1797205777337_35` | A | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `144e17a1` |
| 36 | task_1797208212809_39 | `stratix/task_1797208212809_39` | A | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `9bd2270c` |
| 37 | task_1797209582192_45 | `stratix/task_1797209582192_45` | A | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `2ad652d4` |
| 38 | task_1797212020026_48 | `stratix/task_1797212020026_48` | A | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `7d6ff264` |
| 39 | task_1797214550031_62 | `stratix/task_1797214550031_62` | A | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `6b41e786` |
| 40 | task_1797217288472_1 | `stratix/task_1797217288472_1` | A | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `753157f2` |
| 41 | task_1797217288789_5 | `stratix/task_1797217288789_5` | A | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `c48ff212` |
| 42 | task_1797221265801_10 | `stratix/task_1797221265801_10` | A | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `a76006a2` |
| 43 | task_1797221265946_12 | `stratix/task_1797221265946_12` | A | cherry +0/-1；diff 24 files changed, 1805 insertions(+)；patch 等价覆盖（tip 非祖先） | `d994ef22` |
| 44 | task_1797225421652_16 | `stratix/task_1797225421652_16` | A | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `2fb29b30` |
| 45 | task_1797225421795_18 | `stratix/task_1797225421795_18` | A | cherry +0/-1；diff 2 files changed, 533 insertions(+), 6 deletions(-)；patch 等价覆盖（tip 非祖先） | `fc12907d` |
| 46 | task_1797229384641_22 | `stratix/task_1797229384641_22` | A | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `7eed2368` |
| 47 | task_1797229384787_24 | `stratix/task_1797229384787_24` | A | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `088adb73` |
| 48 | task_1797232279463_33 | `stratix/task_1797232279463_33` | A | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `03a091fb` |
| 49 | task_1797233195237_36 | `stratix/task_1797233195237_36` | A | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `14b590c9` |
| 50 | task_1797233198894_38 | `stratix/task_1797233198894_38` | A | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `6b102ba0` |
| 51 | task_1797234245337_42 | `stratix/task_1797234245337_42` | A | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `96da2791` |
| 52 | task_1797235389754_46 | `stratix/task_1797235389754_46` | C | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `50698542` |
| 53 | task_1797235640313_48 | `stratix/task_1797235640313_48` | A | cherry +0/-1；diff 11 files changed, 273 insertions(+), 9 deletions(-)；patch 等价覆盖（tip 非祖先） | `e4a5dc22` |
| 54 | task_1797237493981_51 | `stratix/task_1797237493981_51` | C | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `99b30f21` |
| 55 | task_1797239355519_55 | `stratix/task_1797239355519_55` | A | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `788b4947` |
| 56 | task_1797240350850_1 | `stratix/task_1797240350850_1` | A | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `5c33b04b` |
| 57 | task_1797244256407_1 | `stratix/task_1797244256407_1` | A | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `eff08f22` |
| 58 | task_1797244286679_3 | `stratix/task_1797244286679_3` | A | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `04788b68` |
| 59 | task_1797244944220_6 | `stratix/task_1797244944220_6` | A | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `ec62ec93` |
| 60 | task_1797245012670_8 | `stratix/task_1797245012670_8` | A | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `a9972ddc` |
| 61 | task_1797245033445_10 | `stratix/task_1797245033445_10` | A | cherry +0/-2；diff 7 files changed, 468 insertions(+)；patch 等价覆盖（tip 非祖先） | `e76975c0` |
| 62 | task_1797246923398_16 | `stratix/task_1797246923398_16` | A | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `239300e4` |
| 63 | task_1797246927565_18 | `stratix/task_1797246927565_18` | A | cherry +0/-2；diff 8 files changed, 1403 insertions(+)；patch 等价覆盖（tip 非祖先） | `93e06faf` |
| 64 | task_1797248226109_22 | `stratix/task_1797248226109_22` | A | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `12a9b446` |
| 65 | task_1797248612698_26 | `stratix/task_1797248612698_26` | A | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `d0dee9d6` |
| 66 | task_1797248631889_28 | `stratix/task_1797248631889_28` | C | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `a25b957f` |
| 67 | task_1797249892137_31 | `stratix/task_1797249892137_31` | A | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `c4082c2f` |
| 68 | task_1797255319629_41 | `stratix/task_1797255319629_41` | A | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `6bb81718` |
| 69 | task_1797257811653_48 | `stratix/task_1797257811653_48` | C | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `a0b7c273` |
| 70 | task_1797257833770_50 | `stratix/task_1797257833770_50` | A | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `c93f497d` |
| 71 | task_1797262065908_56 | `stratix/task_1797262065908_56` | C | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `d7ed605b` |
| 72 | task_1797262069402_58 | `stratix/task_1797262069402_58` | A | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `efa0fed2` |
| 73 | task_1797263227873_61 | `stratix/task_1797263227873_61` | A | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `6c42a472` |
| 74 | task_1797267447128_81 | `stratix/task_1797267447128_81` | A | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `93333240` |
| 75 | task_1797267467672_83 | `stratix/task_1797267467672_83` | A | cherry +0/-1；diff 5 files changed, 704 insertions(+), 6 deletions(-)；patch 等价覆盖（tip 非祖先） | `bdcc4872` |
| 76 | task_1797267488127_85 | `stratix/task_1797267488127_85` | C | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `7d62764f` |
| 77 | task_1797268131392_88 | `stratix/task_1797268131392_88` | C | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `b250aaa1` |
| 78 | task_1797268523202_91 | `stratix/task_1797268523202_91` | A | cherry +0/-0；diff 6 files changed, 914 insertions(+), 8 deletions(-)；patch 等价覆盖（tip 非祖先） | `5fec756d` |
| 79 | task_1797269887015_99 | `stratix/task_1797269887015_99` | A | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `51e226ac` |
| 80 | task_1797270333466_103 | `stratix/task_1797270333466_103` | A | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `d5386d15` |
| 81 | task_1797270673953_105 | `stratix/task_1797270673953_105` | A | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `5d6c4041` |
| 82 | task_1797270741536_107 | `stratix/task_1797270741536_107` | A | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `419acde8` |
| 83 | task_1797271373430_111 | `stratix/task_1797271373430_111` | C | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `06338124` |
| 84 | task_1797271684415_113 | `stratix/task_1797271684415_113` | A | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `16fcd49e` |
| 85 | task_1797271711630_115 | `stratix/task_1797271711630_115` | A | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `cf380520` |
| 86 | task_1797272497602_119 | `stratix/task_1797272497602_119` | A | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `69ccc43e` |
| 87 | task_1797274250204_3 | `stratix/task_1797274250204_3` | A | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `1cfffe9d` |
| 88 | task_1797277801300_10 | `stratix/task_1797277801300_10` | A | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `14d272ee` |
| 89 | task_1797280770590_6 | `stratix/task_1797280770590_6` | A | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `35a8265d` |
| 90 | task_1797281818154_13 | `stratix/task_1797281818154_13` | A | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `03f6d1df` |
| 91 | task_1797287014854_12 | `stratix/task_1797287014854_12` | A | cherry +0/-1；diff 69 files changed, 1278 insertions(+), 50 deletions(-)；patch 等价覆盖（tip 非祖先） | `afc6823a` |
| 92 | task_1797287352897_15 | `stratix/task_1797287352897_15` | A | cherry +0/-1；diff 4 files changed, 174 insertions(+), 7 deletions(-)；patch 等价覆盖（tip 非祖先） | `32b5cdb9` |
| 93 | task_1797287725502_18 | `stratix/task_1797287725502_18` | A | cherry +0/-2；diff 9 files changed, 294 insertions(+), 8 deletions(-)；patch 等价覆盖（tip 非祖先） | `ed146fdc` |
| 94 | task_1797288622279_22 | `stratix/task_1797288622279_22` | A | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `27be0488` |
| 95 | task_1797288696915_24 | `stratix/task_1797288696915_24` | A | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `4576f7b3` |
| 96 | task_1797290279638_3 | `stratix/task_1797290279638_3` | A | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `b412138f` |
| 97 | task_1797291938262_10 | `stratix/task_1797291938262_10` | A | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `2696599c` |
| 98 | task_1797294485098_1 | `stratix/task_1797294485098_1` | C | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `f9991db2` |
| 99 | task_1797294922559_3 | `stratix/task_1797294922559_3` | A | cherry +0/-1；diff 21 files changed, 301 insertions(+), 57 deletions(-)；patch 等价覆盖（tip 非祖先） | `a22652a1` |
| 100 | task_1797297457670_6 | `stratix/task_1797297457670_6` | A | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `562a5921` |
| 101 | task_1797298183459_10 | `stratix/task_1797298183459_10` | A | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `bcbb0a39` |
| 102 | task_1797299821301_4 | `stratix/task_1797299821301_4` | A | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `b03005a1` |
| 103 | task_1797304699299_13 | `stratix/task_1797304699299_13` | A | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `8da7a381` |
| 104 | task_1797308769819_1 | `stratix/task_1797308769819_1` | A | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `c95cfb8d` |
| 105 | task_1797312952823_1 | `stratix/task_1797312952823_1` | C | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `5a0c99fc` |
| 106 | task_1797313713300_6 | `stratix/task_1797313713300_6` | A | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `4e7333d3` |
| 107 | task_1797315487323_12 | `stratix/task_1797315487323_12` | A | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `08750850` |
| 108 | task_1797315546311_14 | `stratix/task_1797315546311_14` | A | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `d7e59fd2` |
| 109 | task_1797316977083_18 | `stratix/task_1797316977083_18` | A | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `f67a01a0` |
| 110 | task_1797318461179_25 | `stratix/task_1797318461179_25` | A | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `bb5a3ac0` |
| 111 | task_1797320297060_32 | `stratix/task_1797320297060_32` | A | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `8e16462f` |
| 112 | task_1797322202840_1 | `stratix/task_1797322202840_1` | A | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `ad8db6ee` |
| 113 | task_1797322398086_4 | `stratix/task_1797322398086_4` | A | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `a2ff7fbf` |
| 114 | task_1797322548309_10 | `stratix/task_1797322548309_10` | A | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `6f94307f` |
| 115 | task_1797326206263_30 | `stratix/task_1797326206263_30` | C | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `55a1768d` |
| 116 | task_1797345040499_19 | `stratix/task_1797345040499_19` | C | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `3c5e3492` |
| 117 | task_1797368994516_1 | `stratix/task_1797368994516_1` | A | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `9b0ee9f0` |
| 118 | task_1797370184848_1 | `stratix/task_1797370184848_1` | A | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `912b0d98` |
| 119 | task_1797370444751_1 | `stratix/task_1797370444751_1` | C | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `c25a5cda` |
| 120 | task_1797371059343_3 | `stratix/task_1797371059343_3` | A | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `2c1102ab` |
| 121 | task_1797375845100_10 | `stratix/task_1797375845100_10` | A | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `9f61d21e` |
| 122 | task_1797377409906_4 | `stratix/task_1797377409906_4` | A | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `dd3e6611` |
| 123 | task_1797379261474_6 | `stratix/task_1797379261474_6` | A | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `8d1e6a6f` |
| 124 | task_1797379937955_10 | `stratix/task_1797379937955_10` | A | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `4d2e1455` |
| 125 | task_1797381363436_13 | `stratix/task_1797381363436_13` | A | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `93e9f720` |
| 126 | task_1797381429050_17 | `stratix/task_1797381429050_17` | C | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `794b8cef` |
| 127 | task_1797383873834_24 | `stratix/task_1797383873834_24` | A | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `1eb7fbcc` |
| 128 | task_1797384140042_27 | `stratix/task_1797384140042_27` | C | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `014abab1` |
| 129 | task_1797386391433_32 | `stratix/task_1797386391433_32` | A | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `1ddb8856` |
| 130 | task_1797386946409_35 | `stratix/task_1797386946409_35` | A | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `e8cec43c` |
| 131 | task_1797390045006_1 | `stratix/task_1797390045006_1` | A | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `e057dff7` |
| 132 | task_1797391388263_3 | `stratix/task_1797391388263_3` | A | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `c95f395f` |
| 133 | task_1797394747202_12 | `stratix/task_1797394747202_12` | A | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `495d8373` |
| 134 | task_1797397195529_2 | `stratix/task_1797397195529_2` | A | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `2a136807` |
| 135 | task_1797397222409_4 | `stratix/task_1797397222409_4` | A | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `8180c3d7` |
| 136 | task_1797397222440_6 | `stratix/task_1797397222440_6` | A | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `1fa49a02` |
| 137 | task_1797399463686_10 | `stratix/task_1797399463686_10` | C | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `a5d74717` |
| 138 | task_1797399483740_12 | `stratix/task_1797399483740_12` | A | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `b96c4a3a` |
| 139 | task_1797399499333_14 | `stratix/task_1797399499333_14` | A | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `90a91854` |
| 140 | task_1797401552356_26 | `stratix/task_1797401552356_26` | A | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `792f54e5` |
| 141 | task_1797401720857_28 | `stratix/task_1797401720857_28` | A | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `9862bac5` |
| 142 | task_1797401755288_30 | `stratix/task_1797401755288_30` | A | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `02bdd0f0` |
| 143 | task_1797401796531_32 | `stratix/task_1797401796531_32` | C | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `63b50cd1` |
| 144 | task_1797404420493_35 | `stratix/task_1797404420493_35` | C | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `5d098967` |
| 145 | task_1797413847832_41 | `stratix/task_1797413847832_41` | C | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `2d7fccb3` |
| 146 | task_1797418339990_4 | `stratix/task_1797418339990_4` | A | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `a0c53487` |
| 147 | task_1797418411459_8 | `stratix/task_1797418411459_8` | A | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `c449f557` |
| 148 | task_1797421491856_15 | `stratix/task_1797421491856_15` | A | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `a6013657` |
| 149 | task_1797422322017_17 | `stratix/task_1797422322017_17` | A | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `4ce6ea2a` |
| 150 | task_1797423972769_19 | `stratix/task_1797423972769_19` | A | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `e54286f6` |
| 151 | task_1797423991219_21 | `stratix/task_1797423991219_21` | C | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `c14ffd63` |
| 152 | task_1797427668153_26 | `stratix/task_1797427668153_26` | A | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `80064be1` |
| 153 | task_1797429771733_1 | `stratix/task_1797429771733_1` | A | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `844bdcb3` |
| 154 | task_1797429806506_3 | `stratix/task_1797429806506_3` | C | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `dd5db420` |
| 155 | task_1797429837692_5 | `stratix/task_1797429837692_5` | A | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `9553c9bf` |
| 156 | task_1797434528762_10 | `stratix/task_1797434528762_10` | C | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `ee247d7c` |
| 157 | task_1797434559915_12 | `stratix/task_1797434559915_12` | C | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `63c35d23` |
| 158 | task_1797438685619_1 | `stratix/task_1797438685619_1` | A | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `17326ec4` |
| 159 | task_1797438716676_3 | `stratix/task_1797438716676_3` | A | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `99353273` |
| 160 | task_1797440603134_10 | `stratix/task_1797440603134_10` | A | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `bce280e9` |
| 161 | task_1797441254750_12 | `stratix/task_1797441254750_12` | A | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `84cd8658` |
| 162 | task_1797441293405_14 | `stratix/task_1797441293405_14` | A | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `0d3d2ada` |
| 163 | task_1797442487666_1 | `stratix/task_1797442487666_1` | A | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `5c46b944` |
| 164 | task_1797442490915_3 | `stratix/task_1797442490915_3` | A | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `04be2ee3` |
| 165 | task_1797443083226_5 | `stratix/task_1797443083226_5` | A | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `437dfb31` |
| 166 | task_1797443908028_9 | `stratix/task_1797443908028_9` | A | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `d38f5b46` |
| 167 | task_1797443968698_11 | `stratix/task_1797443968698_11` | A | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `419d4f05` |
| 168 | task_1797444857203_15 | `stratix/task_1797444857203_15` | A | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `81c07710` |
| 169 | task_1797444860067_17 | `stratix/task_1797444860067_17` | A | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `82ef6047` |
| 170 | task_1797448002479_1 | `stratix/task_1797448002479_1` | A | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `7415c852` |
| 171 | task_1797448002675_3 | `stratix/task_1797448002675_3` | A | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `95d03e6d` |
| 172 | task_1797448002857_5 | `stratix/task_1797448002857_5` | A | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `1ab2dc76` |
| 173 | task_1797450530609_11 | `stratix/task_1797450530609_11` | A | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `68ccaa96` |
| 174 | task_1797452793724_17 | `stratix/task_1797452793724_17` | C | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `978a28da` |
| 175 | task_1797456457006_1 | `stratix/task_1797456457006_1` | A | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `b49bc59a` |
| 176 | task_1797456478581_3 | `stratix/task_1797456478581_3` | A | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `1c75ac7a` |
| 177 | task_1797458489606_9 | `stratix/task_1797458489606_9` | A | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `de4c1128` |
| 178 | task_1797459579934_15 | `stratix/task_1797459579934_15` | A | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `59a57e19` |
| 179 | task_1797464265460_23 | `stratix/task_1797464265460_23` | A | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `75198521` |
| 180 | task_1797465708099_30 | `stratix/task_1797465708099_30` | A | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `b295f9e1` |
| 181 | task_1797465731287_32 | `stratix/task_1797465731287_32` | A | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `c6c52564` |
| 182 | task_1797472595468_44 | `stratix/task_1797472595468_44` | A | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `c9de035d` |
| 183 | task_1797474456779_50 | `stratix/task_1797474456779_50` | A | cherry +0/-1；diff 6 files changed, 633 insertions(+)；patch 等价覆盖（tip 非祖先） | `ca209f8a` |
| 184 | task_1797475772794_53 | `stratix/task_1797475772794_53` | A | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `418f91fd` |
| 185 | task_1797477892077_1 | `stratix/task_1797477892077_1` | A | cherry +0/-1；diff 15 files changed, 2620 insertions(+), 2 deletions(-)；patch 等价覆盖（tip 非祖先） | `2a44bc9e` |
| 186 | task_1797477898078_3 | `stratix/task_1797477898078_3` | A | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `97b2864f` |
| 187 | task_1797477902581_5 | `stratix/task_1797477902581_5` | A | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `45bb2cec` |
| 188 | task_1797478895454_9 | `stratix/task_1797478895454_9` | A | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `05920f3d` |
| 189 | task_1797480027087_12 | `stratix/task_1797480027087_12` | A | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `5b184964` |
| 190 | task_1797480260230_14 | `stratix/task_1797480260230_14` | A | cherry +0/-1；diff 12 files changed, 655 insertions(+), 11 deletions(-)；patch 等价覆盖（tip 非祖先） | `f3782a1b` |
| 191 | task_1797480392042_16 | `stratix/task_1797480392042_16` | A | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `39cb35c7` |
| 192 | task_1797483501639_1 | `stratix/task_1797483501639_1` | A | cherry +0/-1；diff 12 files changed, 655 insertions(+), 11 deletions(-)；patch 等价覆盖（tip 非祖先） | `b3e8cba0` |
| 193 | task_1797483782690_8 | `stratix/task_1797483782690_8` | A | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `42c7f4bc` |
| 194 | task_1797484483100_13 | `stratix/task_1797484483100_13` | A | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `41747449` |
| 195 | task_1797485592603_16 | `stratix/task_1797485592603_16` | A | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `17b0e0b4` |
| 196 | task_1797487274042_3 | `stratix/task_1797487274042_3` | A | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `dc7dfdae` |
| 197 | task_1797489309069_9 | `stratix/task_1797489309069_9` | A | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `34220d4b` |
| 198 | task_1797493369905_4 | `stratix/task_1797493369905_4` | A | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `0586568a` |
| 199 | task_1797493732943_7 | `stratix/task_1797493732943_7` | A | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `c4929771` |
| 200 | task_1797497591601_3 | `stratix/task_1797497591601_3` | A | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `f429743d` |
| 201 | task_1797497594922_5 | `stratix/task_1797497594922_5` | A | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `f615f8ea` |
| 202 | task_1797497598136_7 | `stratix/task_1797497598136_7` | A | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `a7d9a2ee` |
| 203 | task_1797500646940_13 | `stratix/task_1797500646940_13` | A | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `e8058cce` |
| 204 | task_1797500651161_15 | `stratix/task_1797500651161_15` | A | cherry +0/-2；diff 5 files changed, 891 insertions(+), 3 deletions(-)；patch 等价覆盖（tip 非祖先） | `e6a06183` |
| 205 | task_1797502218078_5 | `stratix/task_1797502218078_5` | A | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `1721d635` |
| 206 | task_1797502264775_7 | `stratix/task_1797502264775_7` | A | cherry +0/-1；diff 1 file changed, 150 insertions(+)；patch 等价覆盖（tip 非祖先） | `266b67d9` |
| 207 | task_1797504099445_16 | `stratix/task_1797504099445_16` | A | cherry +0/-1；diff 7 files changed, 736 insertions(+), 10 deletions(-)；patch 等价覆盖（tip 非祖先） | `c6fec1b1` |
| 208 | task_1797505613244_22 | `stratix/task_1797505613244_22` | A | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `0858ae31` |
| 209 | task_1797506235218_25 | `stratix/task_1797506235218_25` | A | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `8fe87625` |
| 210 | task_1797507367720_33 | `stratix/task_1797507367720_33` | A | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `2c158b94` |
| 211 | task_1797507663162_37 | `stratix/task_1797507663162_37` | A | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `c4883fad` |
| 212 | task_1797509378351_43 | `stratix/task_1797509378351_43` | A | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `833e820e` |
| 213 | task_1797509384517_45 | `stratix/task_1797509384517_45` | A | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `aa8c2ee8` |
| 214 | task_1797509389015_47 | `stratix/task_1797509389015_47` | A | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `6b222695` |
| 215 | task_1797510713462_54 | `stratix/task_1797510713462_54` | A | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `a1d0bb64` |
| 216 | task_1797510713645_56 | `stratix/task_1797510713645_56` | A | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `a846741d` |
| 217 | task_1797513029038_63 | `stratix/task_1797513029038_63` | C | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `87230532` |
| 218 | task_1797513034002_65 | `stratix/task_1797513034002_65` | A | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `79a84c4b` |
| 219 | task_1797513192022_68 | `stratix/task_1797513192022_68` | A | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `26ec3754` |
| 220 | task_1797514271846_72 | `stratix/task_1797514271846_72` | C | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `75e09aeb` |
| 221 | task_1797514443786_74 | `stratix/task_1797514443786_74` | A | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `14a37a1d` |
| 222 | task_1797515427097_81 | `stratix/task_1797515427097_81` | A | cherry +0/-1；diff 6 files changed, 1304 insertions(+), 2 deletions(-)；patch 等价覆盖（tip 非祖先） | `ea33e736` |
| 223 | task_1797516981055_87 | `stratix/task_1797516981055_87` | A | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `320d6b8a` |
| 224 | task_1797516984910_89 | `stratix/task_1797516984910_89` | A | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `12c404a7` |
| 225 | task_1797517045457_91 | `stratix/task_1797517045457_91` | C | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `d549e3ae` |
| 226 | task_1797517271044_95 | `stratix/task_1797517271044_95` | A | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `982f8d5d` |
| 227 | task_1797518246087_104 | `stratix/task_1797518246087_104` | A | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `aa99dcdc` |
| 228 | task_1797518886998_112 | `stratix/task_1797518886998_112` | A | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `fb1bad54` |
| 229 | task_1797519790348_115 | `stratix/task_1797519790348_115` | A | cherry +0/-1；diff 10 files changed, 637 insertions(+), 50 deletions(-)；patch 等价覆盖（tip 非祖先） | `004bacd7` |
| 230 | task_1797521401891_4 | `stratix/task_1797521401891_4` | A | cherry +0/-1；diff 1 file changed, 3 insertions(+)；patch 等价覆盖（tip 非祖先） | `d3fe72a7` |
| 231 | task_1797523673479_7 | `stratix/task_1797523673479_7` | A | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `5199dfd7` |
| 232 | task_1797523891956_9 | `stratix/task_1797523891956_9` | A | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `e8d8ea0f` |
| 233 | task_1797525542969_15 | `stratix/task_1797525542969_15` | A | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `b909bae8` |
| 234 | task_1797528781993_4 | `stratix/task_1797528781993_4` | A | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `d2fc305e` |
| 235 | task_1797528857056_6 | `stratix/task_1797528857056_6` | A | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `000f987a` |
| 236 | task_1797530690518_1 | `stratix/task_1797530690518_1` | A | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `faf1b67d` |
| 237 | task_1797532090065_7 | `stratix/task_1797532090065_7` | A | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `546c7fd6` |
| 238 | task_1797532214727_9 | `stratix/task_1797532214727_9` | A | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `af618278` |
| 239 | task_1797533242832_13 | `stratix/task_1797533242832_13` | A | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `dbafbb45` |
| 240 | task_1797533249492_15 | `stratix/task_1797533249492_15` | A | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `39b980cc` |
| 241 | task_1797533249752_17 | `stratix/task_1797533249752_17` | A | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `de88eee8` |
| 242 | task_1797546021157_1 | `stratix/task_1797546021157_1` | C | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `5e9f5a90` |
| 243 | task_1797546394637_3 | `stratix/task_1797546394637_3` | A | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `ef406709` |
| 244 | task_1797546444474_5 | `stratix/task_1797546444474_5` | A | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `6d0b3e0f` |
| 245 | task_1797548169606_10 | `stratix/task_1797548169606_10` | C | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `160d152c` |
| 246 | task_1797549487579_12 | `stratix/task_1797549487579_12` | A | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `ebb5f02b` |
| 247 | task_1797551191227_17 | `stratix/task_1797551191227_17` | C | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `cb0b0ac7` |
| 248 | task_1797551897906_20 | `stratix/task_1797551897906_20` | A | cherry +0/-1；diff 32 files changed, 5781 insertions(+), 3766 deletions(-)；patch 等价覆盖（tip 非祖先） | `08004020` |
| 249 | task_1797552253533_23 | `stratix/task_1797552253533_23` | C | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `23dda737` |
| 250 | task_1797552281228_25 | `stratix/task_1797552281228_25` | A | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `c9cb168f` |
| 251 | task_1797553535567_29 | `stratix/task_1797553535567_29` | A | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `cb41ab67` |
| 252 | task_1797555037295_33 | `stratix/task_1797555037295_33` | A | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `973a0eeb` |
| 253 | task_1797555065214_35 | `stratix/task_1797555065214_35` | C | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `fe4b4aa1` |
| 254 | task_1797558026121_43 | `stratix/task_1797558026121_43` | C | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `f805a0f1` |
| 255 | task_1797558052570_45 | `stratix/task_1797558052570_45` | A | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `5d46b9ca` |
| 256 | task_1797561094788_1 | `stratix/task_1797561094788_1` | C | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `e9aba04e` |
| 257 | task_1797562177964_12 | `stratix/task_1797562177964_12` | C | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `47aa6123` |
| 258 | task_1797562182197_14 | `stratix/task_1797562182197_14` | A | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `2316a17b` |
| 259 | task_1797563194469_18 | `stratix/task_1797563194469_18` | A | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `3367ed2b` |
| 260 | task_1797563834655_27 | `stratix/task_1797563834655_27` | C | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `a83a03d1` |
| 261 | task_1797576437869_4 | `stratix/task_1797576437869_4` | C | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `2871d4ed` |
| 262 | task_1797577352866_6 | `stratix/task_1797577352866_6` | C | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `ddbd1acd` |
| 263 | task_1797577921271_9 | `stratix/task_1797577921271_9` | A | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `7138e7d8` |
| 264 | task_1797578047410_12 | `stratix/task_1797578047410_12` | A | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `24a9866d` |
| 265 | task_1797579121501_1 | `stratix/task_1797579121501_1` | C | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `5d6bc0a9` |
| 266 | task_1797579133238_3 | `stratix/task_1797579133238_3` | C | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `bd49b34b` |
| 267 | task_1797580112563_6 | `stratix/task_1797580112563_6` | C | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `40960273` |
| 268 | task_1797580616406_9 | `stratix/task_1797580616406_9` | A | cherry +0/-0；diff (空 diff)；tip 已是 master 祖先 | `2b3e4dd4` |

> 证据列口径：`cherry +/- ` = `git cherry origin/master <b>` 的 `+`/`-` 行数；`diff` = `git diff origin/master...<b> --stat` 摘要；`tip 已是 master 祖先` = `git merge-base --is-ancestor <b> origin/master` rc=0（**祖先性 ⇒ 删支零信息损失**，本批 243 条）；其余 25 条是 patch-id 等价覆盖（非祖先，但内容已被 master 覆盖）。每条的 tip SHA 全量留痕在 `/tmp/task_1797613054389_1/delete-list.json`，需要时可按 tip 复原。

## 5. 抽查 10 条判据输出（原样贴出，独立于重算脚本重跑一遍）

### 抽查 1 · `stratix/task_1797158869514_18`（A 桶 · 源任务 completed）

```console
$ git cherry origin/master stratix/task_1797158869514_18
（空输出 ⇒ 无 `+` 行 ⇒ A 桶成立）

$ git diff origin/master...stratix/task_1797158869514_18 --stat
（空 diff ⇒ 0 文件 0 增删行）

$ git merge-base --is-ancestor stratix/task_1797158869514_18 origin/master
rc=0 ⇒ tip 已是 origin/master 祖先 ⇒ 删支零信息损失

# tip=ea1f20400f2f4407736583816723fa05da99db70
```

### 抽查 2 · `stratix/task_1797221265946_12`（A 桶 · 源任务 failed）

```console
$ git cherry origin/master stratix/task_1797221265946_12
- d994ef22be8562c5a905b0f17ec8f4aa50de68c9

$ git diff origin/master...stratix/task_1797221265946_12 --stat
 .../2026-12-14/narrow-rail/capture/nr-capture.mjs  | 262 +++++++++
 .../2026-12-14/narrow-rail/capture/nr-dev.mjs      |  42 ++
 .../narrow-rail/capture/nr-fixture-run.sh          |  50 ++
 .../ui-ab/2026-12-14/narrow-rail/capture/nr-run.sh |  58 ++
 .../capture/raw/after-narrow-detail.png            | Bin 0 -> 412410 bytes
 .../capture/raw/after-narrow-formOpen.png          | Bin 0 -> 402014 bytes
 .../capture/raw/after-narrow-pipeline.png          | Bin 0 -> 402047 bytes
 .../capture/raw/after-narrow-scrolled.png          | Bin 0 -> 402076 bytes
 .../narrow-rail/capture/raw/after-wide-detail.png  | Bin 0 -> 544177 bytes
 .../capture/raw/after-wide-formOpen.png            | Bin 0 -> 478866 bytes
 .../capture/raw/after-wide-pipeline.png            | Bin 0 -> 529222 bytes
 .../capture/raw/after-wide-scrolled.png            | Bin 0 -> 541851 bytes
 .../capture/raw/before-narrow-detail.png           | Bin 0 -> 412396 bytes
 .../capture/raw/before-narrow-formOpen.png         | Bin 0 -> 397828 bytes
 .../capture/raw/before-narrow-pipeline.png         | Bin 0 -> 393988 bytes
 .../capture/raw/before-narrow-scrolled.png         | Bin 0 -> 394009 bytes
 .../narrow-rail/capture/raw/before-wide-detail.png | Bin 0 -> 544170 bytes
 .../capture/raw/before-wide-formOpen.png           | Bin 0 -> 478882 bytes
 .../capture/raw/before-wide-pipeline.png           | Bin 0 -> 529220 bytes
 .../capture/raw/before-wide-scrolled.png           | Bin 0 -> 541856 bytes
 .../narrow-rail/capture/raw/nr-capture-after.json  | 650 +++++++++++++++++++++
 .../narrow-rail/capture/raw/nr-capture-before.json | 650 +++++++++++++++++++++
 .../main-screen-narrow-rail-height.test.ts         |  77 +++
 src/hud/screens/main-screen-style.ts               |  16 +
 24 files changed, 1805 insertions(+)

$ git merge-base --is-ancestor stratix/task_1797221265946_12 origin/master
rc=1 ⇒ tip 非祖先（patch 等价覆盖 ⇒ 仍属 A 桶）

# tip=d994ef22be8562c5a905b0f17ec8f4aa50de68c9
```

### 抽查 3 · `stratix/task_1797277801300_10`（A 桶 · 源任务 completed）

```console
$ git cherry origin/master stratix/task_1797277801300_10
（空输出 ⇒ 无 `+` 行 ⇒ A 桶成立）

$ git diff origin/master...stratix/task_1797277801300_10 --stat
（空 diff ⇒ 0 文件 0 增删行）

$ git merge-base --is-ancestor stratix/task_1797277801300_10 origin/master
rc=0 ⇒ tip 已是 origin/master 祖先 ⇒ 删支零信息损失

# tip=14d272ee022cf2755825a044da85b8ab0720479d
```

### 抽查 4 · `stratix/task_1797391388263_3`（A 桶 · 源任务 completed）

```console
$ git cherry origin/master stratix/task_1797391388263_3
（空输出 ⇒ 无 `+` 行 ⇒ A 桶成立）

$ git diff origin/master...stratix/task_1797391388263_3 --stat
（空 diff ⇒ 0 文件 0 增删行）

$ git merge-base --is-ancestor stratix/task_1797391388263_3 origin/master
rc=0 ⇒ tip 已是 origin/master 祖先 ⇒ 删支零信息损失

# tip=c95f395f34dba2432e80b2ac0152c8c38d9a50ca
```

### 抽查 5 · `stratix/task_1797459579934_15`（A 桶 · 源任务 completed）

```console
$ git cherry origin/master stratix/task_1797459579934_15
（空输出 ⇒ 无 `+` 行 ⇒ A 桶成立）

$ git diff origin/master...stratix/task_1797459579934_15 --stat
（空 diff ⇒ 0 文件 0 增删行）

$ git merge-base --is-ancestor stratix/task_1797459579934_15 origin/master
rc=0 ⇒ tip 已是 origin/master 祖先 ⇒ 删支零信息损失

# tip=59a57e19ef4bddf808b7dd58ee7ba302c32fa69a
```

### 抽查 6 · `stratix/task_1797510713462_54`（A 桶 · 源任务 completed）

```console
$ git cherry origin/master stratix/task_1797510713462_54
（空输出 ⇒ 无 `+` 行 ⇒ A 桶成立）

$ git diff origin/master...stratix/task_1797510713462_54 --stat
（空 diff ⇒ 0 文件 0 增删行）

$ git merge-base --is-ancestor stratix/task_1797510713462_54 origin/master
rc=0 ⇒ tip 已是 origin/master 祖先 ⇒ 删支零信息损失

# tip=a1d0bb644d2d7033c4696397877fc7059c5adba6
```

### 抽查 7 · `stratix/task_1797175679268_3`（C 桶 · 源任务 failed）

```console
$ git cherry origin/master stratix/task_1797175679268_3
（空输出 ⇒ 无 `+` 行 ⇒ A 桶成立）

$ git diff origin/master...stratix/task_1797175679268_3 --stat
（空 diff ⇒ 0 文件 0 增删行）

$ git merge-base --is-ancestor stratix/task_1797175679268_3 origin/master
rc=0 ⇒ tip 已是 origin/master 祖先 ⇒ 删支零信息损失

# tip=ff410f3267bcead8422c69ec7cadadfc5d259bb8
```

### 抽查 8 · `stratix/task_1797268131392_88`（C 桶 · 源任务 failed）

```console
$ git cherry origin/master stratix/task_1797268131392_88
（空输出 ⇒ 无 `+` 行 ⇒ A 桶成立）

$ git diff origin/master...stratix/task_1797268131392_88 --stat
（空 diff ⇒ 0 文件 0 增删行）

$ git merge-base --is-ancestor stratix/task_1797268131392_88 origin/master
rc=0 ⇒ tip 已是 origin/master 祖先 ⇒ 删支零信息损失

# tip=b250aaa1a0ab26853c82eab60b285d481c4e3361
```

### 抽查 9 · `stratix/task_1797404420493_35`（C 桶 · 源任务 failed）

```console
$ git cherry origin/master stratix/task_1797404420493_35
（空输出 ⇒ 无 `+` 行 ⇒ A 桶成立）

$ git diff origin/master...stratix/task_1797404420493_35 --stat
（空 diff ⇒ 0 文件 0 增删行）

$ git merge-base --is-ancestor stratix/task_1797404420493_35 origin/master
rc=0 ⇒ tip 已是 origin/master 祖先 ⇒ 删支零信息损失

# tip=5d0989677d522bf1f85725eafc46008dc4b71ad1
```

### 抽查 10 · `stratix/task_1797548169606_10`（C 桶 · 源任务 failed）

```console
$ git cherry origin/master stratix/task_1797548169606_10
（空输出 ⇒ 无 `+` 行 ⇒ A 桶成立）

$ git diff origin/master...stratix/task_1797548169606_10 --stat
（空 diff ⇒ 0 文件 0 增删行）

$ git merge-base --is-ancestor stratix/task_1797548169606_10 origin/master
rc=0 ⇒ tip 已是 origin/master 祖先 ⇒ 删支零信息损失

# tip=160d152c3606779b95dae8883152721c44c5ff17
```


> 抽查口径：A 桶 6 条 + C 桶 4 条，按 taskId 排序等距抽取（不挑好样本）。其中 `stratix/task_1797221265946_12` 的 diff 非空（24 files / +1805）但 cherry 无 `+` 行 ⇒ A 桶成立，**A ≠ 空 diff**，这条正好把「A 桶 = 内容已被 master 覆盖」和「C 桶 = 空 diff」两把尺的差别钉出来。

## 6. 执行后计数对账

| 计数项 | 执行前 | 执行后 | 差 |
|---|---:|---:|---:|
| `git branch --list 'stratix/task_*' \| wc -l` | 483 | 215 | **268** |
| 全部分支（`git branch --list`） | 977 | 709 | 268 |
| 远端引用（`refs/remotes/`） | 220 | 220 | 0 |
| `master` | 1928d2b4 | 1928d2b4 | 0 |

- 应删数 = 前后计数差：**268 = 实际删除 268 条** ⇒ 对账齐，删除失败 0 条。
- 引用级复核（`git for-each-ref refs/heads/` 前后 diff）：被删 268 条**全部**是 `refs/heads/stratix/task_*`（非该前缀者 0 条），新增引用 0 条，`refs/remotes/` 前后逐行一致（0 行差异）。

## 7. 保护清单核验（零触碰）

| 保护项 | 核验方式 | 结果 |
|---|---|---|
| `master` | `git rev-parse master` 前后一致 | ✅ 未动 |
| 一切 `origin/*` 远程引用 | `refs/remotes/` 前后逐行 diff | ✅ 0 行差异（未 push、未 `push --delete`） |
| 救回项 `stratix/task_1797326082335_28` | `git show-ref --verify` | ✅ 仍在 |
| B 桶全部（73 弃 + 1 救 = 74） | 逐条 `show-ref --verify` | ✅ 缺失 0 条 |
| 在办 / 保留态工作区占用分支 | `git worktree list --porcelain` 逐条比对 | ✅ 本批 268 条无一被工作区占用 |
| error 桶（git 失败） | 重算 error = 0 | ✅ 无失败条目，无需 fail-closed 停手 |
| 人工创建的分支（feat/*、autopilot/* 等） | 白名单 `^stratix/task_[0-9_]+(-r[0-9]+)?$` | ✅ 范围外一条未删 |

## 8. 范围外 20 条：A/C 判定成立，但前缀不在派单范围 ⇒ **本单未删**

派单原文：「逐条判据核验后 `git branch -D <branch>`，**只删本地 `stratix/task_*` 引用**」；而 owner 授权的 288 条里有 20 条是 `autopilot/*` 前缀。两句对不齐，本单取**更窄的那句**（少删不越界），这 20 条逐条证据如下，父会话/owner 一句确认即可删（命令在末尾）：

| # | taskId | 分支名 | 重算桶 | 判据证据（一行） | tip |
|---:|---|---|---|---|---|
| 1 | task_1797231258745_30 | `autopilot/mission-1797231246452-29` | A | cherry （无 + 行）；diff (空 diff) | `b5a43861` |
| 2 | task_1797332800898_54 | `autopilot/task-death-source-r5` | C | cherry （无 + 行）；diff (空 diff) | `47328250` |
| 3 | task_1797337285920_1 | `autopilot/task-death-source-r6` | C | cherry （无 + 行）；diff (空 diff) | `2466a919` |
| 4 | task_1797343931564_13 | `autopilot/task-death-source-r7` | C | cherry （无 + 行）；diff (空 diff) | `0c8936f4` |
| 5 | task_1797343942365_15 | `autopilot/escalation-chain-r3` | A | cherry （无 + 行）；diff (空 diff) | `90f925ed` |
| 6 | task_1797347812071_24 | `autopilot/task-death-source-r8` | A | cherry （无 + 行）；diff (空 diff) | `28116c60` |
| 7 | task_1797347815803_26 | `autopilot/d1-building-decouple-r2` | C | cherry （无 + 行）；diff (空 diff) | `0f6b3dac` |
| 8 | task_1797348503136_29 | `autopilot/project-register-r2` | A | cherry （无 + 行）；diff (空 diff) | `62063220` |
| 9 | task_1797349325457_36 | `autopilot/task-death-source-r9` | A | cherry （无 + 行）；diff (空 diff) | `d05933be` |
| 10 | task_1797349532932_39 | `autopilot/d1-building-decouple-r3` | A | cherry （无 + 行）；diff (空 diff) | `b3161bb4` |
| 11 | task_1797350065052_41 | `autopilot/mcp-interface-layering-r1` | A | cherry （无 + 行）；diff (空 diff) | `b19c30ba` |
| 12 | task_1797351203022_50 | `autopilot/units-hint-r2` | A | cherry （无 + 行）；diff (空 diff) | `cf71c653` |
| 13 | task_1797351233862_52 | `autopilot/workspace-gc-r2` | A | cherry （无 + 行）；diff (空 diff) | `361dc196` |
| 14 | task_1797352807368_57 | `autopilot/task-engine-extract-s1` | A | cherry （无 + 行）；diff  9 files changed, 1270 insertions(+), 641 deletions(-) | `10224638` |
| 15 | task_1797354499900_61 | `autopilot/evidence-collect-guard-r1` | A | cherry （无 + 行）；diff (空 diff) | `6a53462d` |
| 16 | task_1797355652337_4 | `autopilot/task-engine-extract-s1-r3` | A | cherry （无 + 行）；diff (空 diff) | `ddc51238` |
| 17 | task_1797357273520_19 | `autopilot/mission-lineage-reeval-r5` | A | cherry （无 + 行）；diff (空 diff) | `b2699c30` |
| 18 | task_1797360629046_25 | `autopilot/steer-race-queue-r4` | A | cherry （无 + 行）；diff (空 diff) | `26968016` |
| 19 | task_1797363153441_28 | `autopilot/baseline-preflight-fast-r3` | A | cherry （无 + 行）；diff (空 diff) | `551b0720` |
| 20 | task_1797364262794_1 | `autopilot/steer-receipt-outcome-r1` | A | cherry （无 + 行）；diff (空 diff) | `86450428` |

- 这 20 条重算桶与审计桶逐条一致（16 条 A→A、4 条 C→C），cherry 均无 `+` 行，未被任何工作区 checkout；
- 若确认要一并删（把 A∪C 补齐到 288），命令：

```bash
git branch -D autopilot/mission-1797231246452-29
git branch -D autopilot/task-death-source-r5
git branch -D autopilot/task-death-source-r6
git branch -D autopilot/task-death-source-r7
git branch -D autopilot/escalation-chain-r3
git branch -D autopilot/task-death-source-r8
git branch -D autopilot/d1-building-decouple-r2
git branch -D autopilot/project-register-r2
git branch -D autopilot/task-death-source-r9
git branch -D autopilot/d1-building-decouple-r3
git branch -D autopilot/mcp-interface-layering-r1
git branch -D autopilot/units-hint-r2
git branch -D autopilot/workspace-gc-r2
git branch -D autopilot/task-engine-extract-s1
git branch -D autopilot/evidence-collect-guard-r1
git branch -D autopilot/task-engine-extract-s1-r3
git branch -D autopilot/mission-lineage-reeval-r5
git branch -D autopilot/steer-race-queue-r4
git branch -D autopilot/baseline-preflight-fast-r3
git branch -D autopilot/steer-receipt-outcome-r1
```

- 另 6 条 `autopilot/*` 重算为 B（cherry 有 `+` 行）⇒ 本就不在 A∪C，且归 B 桶处置（分支生命周期实现收尾），一律不动。

## 9. 纪律自检

- 单 commit 禁 amend：✅ 本单只一次提交，未 amend；
- 随做随提交：✅ 口径 JSON / 清单 / 抽查输出全落 `/tmp/task_1797613054389_1/`，交付物落仓；
- 不 push / 不开 PR / 不 merge / 不写主检出：✅ 只动了共享仓的本地分支引用与本工作区两份报告；
- 临时文件：✅ 全在 `/tmp/task_1797613054389_1/`；
- 数字未手写：✅ 报告全部计数由口径 JSON 渲染生成（`/tmp/task_1797613054389_1/gen-report.mjs`）；
- 术语：✅ 按 `docs/UBIQUITOUS-LANGUAGE.md`（桶 / 判据 / 闸 / 口径）；
- 未为过关放宽门禁：✅ 范围外 20 条如实挂起，未擅自扩删。

## 10. 遗留与建议（交父会话 / 分支生命周期实现）

1. **`autopilot/*` 前缀的 A∪C 20 条**：证据齐备，待一句确认后删（§8）。
2. **B 桶 74 条**（73 弃 + 1 救）：本单不碰；归 `docs/design/branch-lifecycle.md` 的分支清扫实现收尾，其中 `stratix/task_1797326082335_28` 已另立 `mission_1797608651368_10` R2 返修，**分支必须留着**。
3. **机制缺口**（本单实测暴露，建议记 LRA 任务）：`sweepRetainedWorkspaces` 的候选集只考察 `state='retained'` ⇒ 工作区一旦被批量回收（登记态转 `reclaimed`），分支清扫就再也看不到这批分支（实测候选从 424 → 0）。分支清扫的候选口径必须按 `docs/design/branch-lifecycle.md` §1.0 的 gate0 取 `state ∈ {retained, reclaimed}`，不能复用「工作区可回收」这一个集合。
4. **删支与留痕**：本单只删引用、不写登记册 `branchDeletedAt`/`triageBucket`（设计稿 §3.2 的字段尚未落地）⇒ 本报告即当前唯一的删支留痕，落地实现后应回填登记册。
