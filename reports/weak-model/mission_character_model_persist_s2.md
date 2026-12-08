# S2 接线：改绑 / 解绑写穿 + 世界态快照带 model — 施工报告

- 任务：工作区目录 `task_1796750621014_6`（任务号按目录名原样，未对真源核实 —— 合同不许打开专用实例的快照，主会话日记里也没查到）；编组任务 `mission_1796737326195_6`（派单给出）｜分支 `autopilot/mission-character-model-persist-s2`
- 自报模型标识：`newapi/glm-5.4`（运行时上下文 Current model identity）
- 运行时：`node v23.11.1` / `npm 10.9.2`（每条命令前置 `env PATH="$(mise where node@23.11.1)/bin:$PATH"`）
- 基线：HEAD = `635bc279`；`origin/master` = `1196bb9c` 是它的父提交，无漂移
- 轮数：第 1 轮；一次通过率待父会话复核

## 0. 先看这里：真机验证怎么做

本单把两处接线补上了，单测里的重启往返已证「绑定还在」。但**升级后第一次重启不救回旧绑定**：
盘上已有的老快照不带 model，这次开机仍按老快照恢复（未绑定），并把库里的 model 回写成 NULL
（boot.ts 的恢复顺序本单不动，合同也写明「老档缺键 = 未绑定」）。所以真机上：
**先重启到新版 → 重新绑一次 → 再重启一次**，第二次重启才是对本单的验证。

## 1. `git log --oneline -3`（施工前）

```
635bc279 feat(persistence): characters 增 model 列（schema v18），角色级模型绑定落库（mission_1796737326195_6）
1196bb9c Merge pull request #166 from stratix-rts/autopilot/reports-20261209-acc
4a7d34f9 Merge branch 'autopilot/closeout-714de9cf-queue-summary' into autopilot/reports-20261209-acc
```

## 2. 改动文件清单（5 个 + 本报告）

源码（2）：
- `src/stratix-gateway/service/stratix-service.ts`：文件头 `@since`（`:78`）；写穿说明补「第六条」（`:345`）；包装层补 `updateModel`（`:417-424`）—— 先 `characterBase.updateModel(characterId, model)`，再 `writeThroughCharacter(result, characterId)`，返回 result；被拒（`result.ok` 为 false）走既有守门、一行不落，没有另写分支。
- `src/stratix-gateway/service/world-snapshot.ts`：文件头 `@since`（`:26`）；`buildWorldSnapshot` 加 `...(character.model ? { model: character.model } : {})`（`:141`，注释 `:137`）；`parseCharacterRecord` 加 `...(typeof obj.model === 'string' && obj.model.length > 0 ? { model: obj.model } : {})`（`:330`，注释 `:328`）；`WORLD_SNAPSHOT_VERSION` 仍是 1（`:60`）。

测试（3）：
- `src/stratix-gateway/service/__tests__/character-write-through.test.ts`（+70 / −20）
- `src/stratix-gateway/service/__tests__/world-persist.test.ts`（+111 / −1）
- `src/stratix-gateway/service/__tests__/boot.test.ts`（+51 / −3）

没碰：`src/core/`、`src/app/`、`src/stratix-database/`、`boot.ts`、MCP 工具、自动驾驶实例的库与快照。

## 3. 翻了哪两条用例（`character-write-through.test.ts`）

| 原标题（S1 断言 bug 现状） | 现标题（严格口径） | 行 |
|---|---|---|
| 【现状缺口】改绑 / 解绑（character.model.update）没接同步写穿：命令返回后库行 model 仍是旧值 | 改绑 / 解绑（character.model.update）接同步写穿：命令返回后库行 model 立即与新绑定一致 | `:287` |
| 【现状缺口】world-snapshot 的角色记录不带 model：按快照恢复回来的是「未绑定」 | world-snapshot 的角色记录带 model：序列化 → 反序列化后，恢复出来的视图仍带绑定 | `:351` |

- 第一条：改绑后 `rowOf(id)?.model` 是 `'newapi/glm-5.3-flash'`，解绑后是 `null`；两步之后各跟一次 `expectRowMatchesView`（既有口径 `model: expected.model ?? null`）；另断言读口读回的记录不带 `model` 键。
- 第二条：`snapshot.characters[0]` 有 `model`；`parseWorldSnapshot(JSON.parse(JSON.stringify(snapshot)))` 后仍有；`buildSnapshotInjection(...)` 与 `recordToCharacterView(...)` 恢复出来的视图 `model` 都是 `'newapi/qwen4-35b-a3b'`。
- 两条的旧标题都含「【现状缺口】」，翻后文件里该词只剩注释里的一句来历说明（`:283`）。

## 4. 新增用例清单（4 条）

| 文件 | 用例 | 行 |
|---|---|---|
| `character-write-through.test.ts` | 改绑 / 解绑被 core 拒 ⇒ 不落库（角色不在档 / 标识形状非法） | `:322` |
| `world-persist.test.ts` | 往返（schema v18 / S2）：带 model ⇄ 不带 model 的角色，真实写盘后原样读回 | `:217` |
| `world-persist.test.ts` | 老档（角色记录里没有 model 键）读回后视图不带 model、不抛 | `:268` |
| `boot.test.ts` | 重启往返（schema v18 / S2）：角色带 model ⇒ stop 落盘 ⇒ 新 store 重启后绑定还在，开机回写没清库 | `:108` |

- `characterRecord` 夹具加了可选 `model` 参数（`boot.test.ts:43`，`:57` 有值才带键）；既有调用点没传它，形状不变。
- `world-persist` 往返用例是三个角色（绑定 / 从没绑定 / 绑定后解绑）；老档用例盖四种形态（缺键 / `null` / 空串 / 非字符串 `123`），解析后的记录与恢复出的视图都不带 `model` 键。
- `boot` 重启往返：临时目录里 `snapshotPath` 先不存在；`upsertCharacters` 写一行带 model 的角色 → 第一次 boot（`snapshot.characters` = 0，角色从库恢复）→ `stop()` → 快照文件里该角色记录带 `model` → 新空 store 第二次 boot ⇒ store 里 `model` 与 `loadCharacters(db)` 行的 `model` 都是 `'newapi/qwen4-35b-a3b'`。落盘是同步的（`WorldPersister.stop` → `writeNow`），不需要等待。

## 5. 验收（最后一次代码改动之后，按派单顺序）

本机 `date -u` 实测 2026-12-08T17:31:09Z – 17:33:03Z；全量 jest 之前 `nproc` = 20，load average 3.53 / 3.47 / 3.31，未与其它重命令并行。

| # | 命令 | 退出码 | 关键行 |
|---|---|---|---|
| 1 | `npm run typecheck && npm run typecheck:app && npm run typecheck:tests` | 0 | 三条都过 |
| 2 | `npx jest src/stratix-gateway/service/__tests__ src/app/__tests__/persistence src/core/__tests__/character-model.test.ts --runInBand` | 0 | `Test Suites: 75 passed, 75 total`；`Tests: 625 passed, 625 total` |
| 3 | `npx jest src/architecture --runInBand` | 0 | `Test Suites: 5 passed, 5 total`；`Tests: 31 passed, 31 total` |
| 4 | `npx jest --maxWorkers=4` | 0 | `Test Suites: 1 skipped, 530 passed, 530 of 531 total`；`Tests: 19 skipped, 8618 passed, 8637 total` |
| 5 | `git diff --check` | 0 | 无输出；暂存后 `git diff --cached --check` 同样 0 |

- 改动前基线：命令 2 是 `75 suites / 621 tests`；落盘后 `625`，`+4` = 新增用例数。全量 `8614` → `8618`，`+4`，套件数不变（与 S1 基线 `530 passed / 1 skipped` 一致）。
- 没有任何既有断言因本合同变红，也没有改、删、skip 任何既有断言。

### 重启往返用例的真实输出

取数方式：在该用例里临时加一行 `console.log` 探针，跑完即删（`grep -c S2-PROBE` = 0），随后才跑上面五条验收。探针那一轮的输出（`/tmp/mp2_02.log`）：

```
    [S2-PROBE] 第二次 boot 后 store model = newapi/qwen4-35b-a3b | 库行 model = newapi/qwen4-35b-a3b
    ✓ 重启往返（schema v18 / S2）：角色带 model ⇒ stop 落盘 ⇒ 新 store 重启后绑定还在，开机回写没清库 (42 ms)
```

无探针的最终代码状态下单跑该文件（`--verbose`，`Tests: 9 passed, 9 total`）：

```
    ✓ 重启往返（schema v18 / S2）：角色带 model ⇒ stop 落盘 ⇒ 新 store 重启后绑定还在，开机回写没清库 (48 ms)
```

## 6. 变异抽检（写报告之前做；五处都确认改上，跑完从备份恢复、`cmp` 一致）

| 变异 | 结果 | 被谁杀死 |
|---|---|---|
| M1 包装层去掉 `updateModel` 的写穿 | 杀死（1 failed） | 改绑 / 解绑接同步写穿 |
| M2 `buildWorldSnapshot` 不写 `model` 键 | 杀死（3 failed） | 写穿文件的快照用例、world-persist 往返、boot 重启往返 |
| M3 `parseCharacterRecord` 不认 `model` | 杀死（3 failed） | 同上三条 |
| M4 `parseCharacterRecord` 守卫去掉「非空串」 | 杀死（1 failed） | 老档用例（空串那条记录） |
| M5 `buildWorldSnapshot` 改成 `!== undefined && !== null` | **存活** | 等价变异，见下 |

M5 为什么杀不死：可达状态里 `CharacterView.model` 只有「缺省 / `null` / 非空字符串」三种形态 —— 建档与改绑都经 `resolveCharacterModelBinding`（`src/core/character/profile.ts:179`，空串被拒），库与快照读回也都是「有值才带键」。原式（真值判断）与变异在这三种形态上逐一等值，只有 `model: ''` 能区分，而它进不了 store；要杀它得直接往 store 塞状态（该测试文件禁止事项 2），所以没为凑红改用例。这一条是读源码得出的结论，没跑动态探针。

## 7. 偏差（原条款 / 做法 / 理由）

1. **多加一条用例**：合同 C 只列了翻两条 + 新增三条。多加的是「改绑 / 解绑被 core 拒 ⇒ 不落库」（`:322`），为的是钉住新包装层的「被拒一行不落」这条分支。
2. **改了注释、没动断言**：写穿测试文件头（`:5`、`:7`）、原 ⑥ 段那句「改绑 / 解绑…本单给不了」（现 `:155`）、两个源码文件的 `@since`。原话在接线后已不成立，留着会误导。
3. **往返用例是三个角色而不是两个**：多一个「绑定后解绑」的，钉「显式 null 也不写键」。
4. **合同里的行号与源码不符**：包装层在 `stratix-service.ts:386-413` 附近（派单写法）、实际 `updateModel` 落在 `:420`；`world-snapshot.ts` 的角色映射在 `:109-130` → 实际新增行 `:141`，`parseCharacterRecord` `:293-316` → 实际 `:330`。都以源码为准。
5. **任务号未核实**：见文首。

## 8. 施工中红过的验收命令

- 三个测试文件合跑时「老档」用例红过一次（`Expected: 4 / Received: 0`）：是我写的用例在 `not.toThrow` 里已经恢复过一次、第二次调用幂等返回 0。只改了用例（`world-persist.test.ts:312`），产品代码没动。

## 9. 已知限制

1. 真机「重启后绑定还在」没验证（合同不许碰专用实例的库与快照）；验证步骤见 §0。
2. 升级后第一次重启会丢掉升级前做的绑定（§0），没有做迁移 —— 合同写明老档缺键 = 未绑定。
3. 与其它五条写命令同一口径：`updateModel` 的幂等路径也会写穿。store 未绑定而库里还有 model 时，调一次「解绑」会把库清成 NULL —— 以运行态为准。
4. M5 是等价变异，用例区分不了（§6）。
5. `roster-materializer.ts` 建行仍不带 model（S1 报告已记，本单写范围不变）。

## 10. 时间戳

- Stratix 时间戳：工作区目录 `task_1796750621014_6` = 2026-12-08T17:23:41Z。
- 本机 `date -u` 实测：施工中第一次打点 17:26:55Z；验收 17:31:09Z – 17:33:03Z。结束时间以 Stratix 交付回执为准。
