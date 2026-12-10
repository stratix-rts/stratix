# mission_openclaw_model_passthrough —— OpenClaw 通道透传角色级模型绑定

执行者：砌墨（openclaw 通道）。分支 `autopilot/mission-openclaw-model-passthrough`，基线 `47658ab8`。

## 0. 需要父会话裁决的两件事（放最前面）

### A. 合同冲突：两条既有用例钉着本单要反转的旧行为，按合同没改 ⇒ 验收 2、4 各红这 2 条

目标 A（openclaw 带 model ⇒ 追加 `--model`）与 C「既有 openclaw 用例不动」「除点名的两处外其余既有断言一律不动」在这两条用例上互斥，二者不可能同时成立。按合同与 worker 技能的口径，**既有断言我没改、没 skip、没凑绿**，红着交付并附最小修法。

| # | 用例 | 位置 | 钉着的旧行为 |
|---|---|---|---|
| 1 | `openclaw / dsh / custom：**不映射** model（argv 里一个模型旗标都不带）` | `src/app/__tests__/cli-transport-adapters.test.ts:671`（断言 673–676） | `not.toContain('--model')` + `toEqual(['agent','--message','回复 pong','--json'])` |
| 2 | `openclaw：该 adapter 不映射 model ⇒ 绑了模型真 argv 里也没有模型旗标` | `src/app/__tests__/cli-transport.test.ts:95`（断言 100–101） | `not.toContain('--model')` / `not.toContain('-m')` |

用例 1 的函数体只造了 openclaw 一份参数，dsh / custom 从未被它执行；它们的「不映射」覆盖在 `src/app/__tests__/cli-transport-dsh.test.ts:69` 与 `src/app/__tests__/cli-transport-custom.test.ts:133`，不受本单影响。

**最小修法（未进提交）：**

```diff
--- a/src/app/__tests__/cli-transport-adapters.test.ts
@@ -671,7 +671,2 @@
-  test('openclaw / dsh / custom：**不映射** model（argv 里一个模型旗标都不带）', () => {
-    // 绑了模型也不静默吞掉 —— 派单侧（task-service）记一条「模型绑定未生效」埋点说出来。
-    const openclaw = createOpenclawAdapter().buildArgs('回复 pong', { model: 'glm-5.4' });
-    expect(openclaw).not.toContain('--model');
-    expect(openclaw).not.toContain('-m');
-    expect(openclaw).toEqual(['agent', '--message', '回复 pong', '--json']);
-  });
+  // （原「openclaw / dsh / custom：不映射 model」用例废止：openclaw 改为映射 --model，见下一条用例；
+  //   dsh / custom 的「不映射」覆盖在各家专属用例文件 cli-transport-dsh / -custom。）
--- a/src/app/__tests__/cli-transport.test.ts
@@ -95 +95 @@
-  test('openclaw：该 adapter 不映射 model ⇒ 绑了模型真 argv 里也没有模型旗标', async () => {
+  test('openclaw：该 adapter 映射 model ⇒ 绑了模型真 argv 里带 --model <model>（--message 之前）', async () => {
@@ -100,2 +100,4 @@
-    expect(fake.calls[0].args).not.toContain('--model');
-    expect(fake.calls[0].args).not.toContain('-m');
+    const args = fake.calls[0].args;
+    expect(args.filter((item) => item === '--model')).toHaveLength(1);
+    expect(args[args.indexOf('--model') + 1]).toBe('glm-5.4');
+    expect(args.indexOf('--model')).toBeLessThan(args.indexOf('--message'));
```

**两组结果：**

- **无修法（交付态）**：定向 jest exit 1，`Tests: 2 failed, 253 passed, 255 total`；全量 jest exit 1，`Tests: 2 failed, 19 skipped, 8576 passed, 8597 total`。两轮红的都只是上表 2 条。
- **有修法（暂存补丁，跑完按 sha256 还原）**：定向 jest exit 0，`Test Suites: 6 passed`、`Tests: 254 passed, 254 total`（比交付态少 1 条 = 用例 1 被废止）。全量 jest 没在「有修法」状态下重跑（耗时预算）；交付态全量里除这 2 条外 0 失败。
- 如实说明：那一轮实际打上的是「废止用例 1 + 翻转用例 2 的断言」，用例 2 的标题行没改成（脚本 bug，见下），标题不影响结果。

**施工中的两次脚本事故（均已按 sha256 / cmp 还原并核对）：** 暂存补丁脚本第一版把同一文件的两条替换都从原始内容读入、后写盖掉前写，导致 `cli-transport.test.ts` 只打上一半、还原被脚本拒绝；改用串行还原后两个用例文件的 sha256 与交付态一致。变异 M1 第一版拿空串当还原查找串，还原失败，用锚点脚本精确挪回并核对 sha256；之后重写变异脚本，在最终源码上重跑 M1 / M2（见第 4 节）。

### B. E 步第一半（真 CLI）—— FAIL，未跑成，交父会话

从本通道的 exec 里发起 `openclaw agent`，被网关的归因守卫拒收。我没有摘 exec 标记、没有换路由（网关原话禁止），也没有动网关配置。

```bash
openclaw agent --model newapi/qwen4-35b-a3b --session-id "$(cat /proc/sys/kernel/random/uuid)" --message "只回复你的模型标识，不要别的字" --json
# session-id=0ec694f8-29bd-43d1-a8f0-4a2e56286c6b；EXIT=1
```

stdout 原样：

```json
{
  "ok": false,
  "error": {
    "type": "cli_error",
    "message": "Gateway agent from agent exec would lose inter-session attribution. Use the attributed session-messaging tool available to this run, or return the result through normal subagent completion. Do not retry through another CLI route or remove the exec marker."
  }
}
```

- 所以**输出 JSON 里没有模型字段可贴**，「旗标真的生效」这件事本通道没有证明。
- 能证明的只有旗标存在（`openclaw agent --help` 原文）：`--model <id>  Model override for this run (provider/model or model id)`。
- 合并前需要有人在允许的上下文（如 owner 的真实终端）跑一遍上面那条命令，看 `agentMeta` 里的模型标识是不是 `qwen4-35b-a3b`。

## 1. 自报

- 模型标识：`newapi/glm-5.4`（运行时上下文的 Current model identity）。
- `node -v`：`v23.11.1`；`npm -v`：`10.9.2`。每条命令前置 `env PATH="$(mise where node@23.11.1)/bin:$PATH"`，与 `.mise.toml` / `.nvmrc` 的 `23.11.1` 一致。
- worktree：`/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1796734683673_6/worktree`。
- 基线漂移：`git rev-parse --short origin/master` = `47658ab8`，`git rev-list --left-right --count HEAD...origin/master` = `0 0`，无漂移。
- 轮数：首轮。一次通过率：待父会话复核。
- 耗时：以 Stratix 时间戳为准（本报告不自写起止时间）。

## 2. 改动文件清单（5 个，均在 G1 写范围内）

| 文件 | 改动 |
|---|---|
| `src/app/services/cli-transport/adapters/openclaw.ts` | 文件头补 `@since`（28–30 行）；`buildArgs` 在 `--message` 前追加 `--model <model>`（148–149 行）；删掉过期的「不映射 model」注释 |
| `src/app/services/cli-transport/transport.ts` | `'openclaw'` 进 `MODEL_FLAG_KINDS`（324 行）；上方注释括号补 `openclaw = --model <model>`（306 行） |
| `src/app/__tests__/cli-transport-adapters.test.ts` | 纯新增 1 条用例（679 行），既有断言零改动 |
| `src/app/__tests__/task-service.test.ts` | 改 1 条既有用例 + 1 句注释；新增 dsh 夹具与 1 条用例 |
| `src/stratix-gateway/mcp/tools/character.ts` | 5 处过期说明改为事实（117、154、459、495 行 + 文件头 23–25 行） |

未动：`docs/MCP-SPEC.md`、`docs/AGENT-MATRIX.md`（见第 5 节）、`src/app/services/task-service.ts`（埋点靠白名单自动生效）、其余 adapter、`src/stratix-gateway/mcp/__tests__/`（无用例钉着被改的说明文字）。

## 3. 改了哪些既有断言（逐条）

只有 `src/app/__tests__/task-service.test.ts` 一条既有用例的断言被改（合同点名的那条，合同行号 2759 → 现 2777 行）：

1. 标题：`不支持指定模型的种类（openclaw）：绑了模型 ⇒ 任务照常跑 + 恰好一条「模型绑定未生效」埋点` → `白名单内的种类（openclaw）：绑了模型 ⇒ spawn 入参带 model + 没有「模型绑定未生效」埋点`。
2. `expect(modelBindingSteps(h.sessionEvents())).toHaveLength(1)` → `.toHaveLength(0)`。
3. 删去 `expect(steps[0].detail).toBe('已绑定模型 glm-5.4，但 openclaw 的 CLI 不支持指定模型，按默认模型执行')`；这条断言原样搬到新增的 dsh 用例（2814 行，kind 换成 dsh）。
4. 保留不动：`h.calls` 长度 1、`status: 'completed'`、`options?.model === 'glm-5.4'`。
5. 注释（非断言）：`openclawModelCharacter` 上方那句改准（2685 行）。
6. 合同说「不变」的那条（`不支持指定模型的种类：没绑模型 ⇒ 没有「模型绑定未生效」埋点`，合同行号 2784 → 现 2818 行）一字未动。

`cli-transport-adapters.test.ts`：既有断言零改动。其余文件无既有断言改动。

## 4. 验收命令（最后一次代码改动之后的一轮）

基线（动手前，同一钉住运行时）：定向 jest exit 0，`Tests: 253 passed, 253 total`。

| # | 命令 | 退出码 | 关键行 |
|---|---|---|---|
| 1 | `npm run typecheck && npm run typecheck:app && npm run typecheck:tests` | 0 | 无 TS 报错 |
| 2 | 定向 jest（6 个文件，`--runInBand`） | **1** | `Test Suites: 2 failed, 4 passed, 6 total`；`Tests: 2 failed, 253 passed, 255 total`。255 = 253 + 2 条新增；失败 = 第 0 节 A 的 2 条 |
| 3 | `npx jest src/architecture --runInBand` | 0 | `Test Suites: 4 passed`；`Tests: 27 passed, 27 total` |
| 4 | `npx jest --maxWorkers=4` | **1** | 跑前 `nproc` = 20、load 1.74；`Test Suites: 2 failed, 1 skipped, 526 passed, 528 of 529 total`；`Tests: 2 failed, 19 skipped, 8576 passed, 8597 total`；失败 = 同 2 条 |
| 5 | `git diff --check` | 0 | 无输出 |

**变异抽检（最终源码上，2 处全部杀死，cp 备份还原、`cmp` 一致）：**

- M1：`openclaw.ts` 的 `--model` 改成 `--model-disabled` → 新 adapter 用例 `1 failed, 49 skipped`（杀死）。
- M2：`MODEL_FLAG_KINDS` 去掉 `'openclaw'` → task-service 的 openclaw 用例 `1 failed, 101 skipped`（杀死）。

## 5. E 步第二半：adapter 造出的参数数组

```bash
npx tsx -e "import { createOpenclawAdapter } from './src/app/services/cli-transport/adapters/openclaw'; console.log(JSON.stringify(createOpenclawAdapter().buildArgs('回复 pong', { sessionId: 'oc-m', model: 'newapi/qwen4-35b-a3b' })));"
# EXIT=0（node v23.11.1）
["agent","--model","newapi/qwen4-35b-a3b","--session-id","oc-m","--message","回复 pong","--json"]
# 不带 model（对照）：
["agent","--session-id","oc-m","--message","回复 pong","--json"]
```

与手敲命令 `openclaw agent --model <id> --session-id <id> --message <p> --json` 的旗标顺序一致。

## 6. 偏差（原条款 → 做法 → 理由）

1. 合同 D 写 `character.ts`「四处」；实际改了五处。文件头 23–25 行是同一句过期话的另一种写法（「运行期把 model 透传给 CLI 是第二半…不影响任何派单」），同文件、写范围内，一并改准。
2. `--model` 的位置：放在 `--local` 之后、会话旗标（`--session-id` / `--agent`）之前。合同只要求「在 `--message` 之前」；这样放与 claude / kimi / codex「旗标先于 session 参数」的既有先例、以及 E 步手敲命令同序。会话 id、`--agent`、`--local` 的既有分支一字未动。
3. `docs/MCP-SPEC.md`：没有重复那句过期话，未动。`docs/AGENT-MATRIX.md`：没有「OpenClaw 不支持指定模型」一类的说法，未动；OpenClaw 行（14 行）的命令列也没列 `--model`（矩阵里只有 Claude Code 行提到模型旗标），按「没有就不动」没补，留给父会话定。
4. 白名单外种类的样本选了 dsh（合同允许 dsh 或 custom）。

## 7. 已知限制与未验证项

1. **真 CLI 生效性未证明**（第 0 节 B）。
2. 写范围外的过期注释没动：`src/core/types.ts:901`、`:902` 与 `:1824`（「运行期把 model 透传给 CLI 是第二半…不影响任何派单」）。`src/core/` 禁改；全量 jest 的 2 条失败与它无关。建议另开任务改准。
3. 2818 行那条用例标题里的「不支持指定模型的种类」现在语义偏松（openclaw 已在白名单内）；它实际钉的是「`model: null` ⇒ 不记埋点」，按合同「不变」未动。
4. dsh 夹具的 `tier: 'T2'` / `version` / `path` 是照 openclaw 夹具形状造的样本值，没有断言依赖它们。
5. `--local` 路径下 `--model` 是否被内嵌 agent 接受没实测（既有注释也写明 `--local` 路径未实测）。
6. 「有修法」状态下的全量 jest 没重跑。
