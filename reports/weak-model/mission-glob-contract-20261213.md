# G1 合同 glob 归一化：展开 `dir/**`，拒收其它通配形态

任务：task_1797145411397_30 / mission_1797143431584_19  
执行角色：衡镜（kimi-code / k3.1-pro）  
日期：2026-12-13

## 开工工作区与分支（实际输出）

```text
$ pwd
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797145411397_30/worktree
$ git rev-parse --abbrev-ref HEAD
stratix/task_1797145411397_30
```

开工时 `git status --short` 无输出，工作区干净。

## 路线选择与理由

选择 **路线 1：展开**。

- `normalizeTaskDeliveryContract` 原实现（改动前 `packages/task-engine/src/delivery-gates.ts:81-87`）只做 repo-relative POSIX 归一化；`matchesPathPrefix`（改动前同文件 `:124-126`）只做纯前缀匹配，所以 `dir/**` 会被收下却永不命中。
- 三张既有事故合同已经采用 `dir/**`。展开能直接恢复 SPEC 原本声明的写范围，避免把既有派单全部转成硬失败。
- 只展开末尾 `/**`：`dir/**` 变成 `dir`，随后仍走原有 `matchesPathPrefix`，没有引入 glob 匹配器或跨段通配语义。
- `dir/*.ts`、`dir/?`、`dir/**/tests`、`dir/**.ts`、`**`、`dir/**/**` 均拒绝，错误点名归一化后的不合法条目并提示改用纯前缀。
- allowedPaths 与 forbiddenPaths 使用同一规则。forbidden 的 `dir/**` 同样展开，避免禁写 glob 静默失配；既有 forbidden 优先规则不变。
- 不含通配符的路径仍先经过原 `normalizeRepoRelativePath` 并原样返回；`matchesPathPrefix` 未改，纯前缀合同归一结果与匹配行为保持原样。

## 实现位置

- `packages/task-engine/src/delivery-gates.ts:81`：新增合同路径归一化助手；`:93` 起 allowed/forbidden 统一使用；`:136` 的原前缀匹配函数未改。
- `packages/task-engine/tests/delivery-gates.test.ts:21`：展开、G2 匹配、forbidden 优先及非法 glob 用例；既有纯前缀回归用例保留并通过。
- `src/stratix-gateway/mcp/tools/task.ts:368`：assign 错误 hint 同步展开规则；`:1075`、`:1162`、`:1168` 的工具描述与 schema 描述同步。
- `src/stratix-gateway/mcp/__tests__/task.test.ts:300`：真实 core 派单链路验证展开落库、回执回显、非法 glob 的 `invalid_arguments` 与零新增任务副作用。

## 实现 diff（报告文件自身除外）

```diff
diff --git a/packages/task-engine/src/delivery-gates.ts b/packages/task-engine/src/delivery-gates.ts
index 536faed1..32101628 100644
--- a/packages/task-engine/src/delivery-gates.ts
+++ b/packages/task-engine/src/delivery-gates.ts
@@ -78,13 +78,25 @@ export function normalizeRepoRelativePath(raw: string): string {
   return withoutTrailingSlash;
 }
 
+function normalizeTaskContractPath(raw: string): string {
+  const path = normalizeRepoRelativePath(raw);
+  if (path.endsWith('/**')) {
+    const prefix = path.slice(0, -3);
+    if (!prefix.includes('*') && !prefix.includes('?')) return prefix;
+  }
+  if (path.includes('*') || path.includes('?')) {
+    throw new Error(`写范围路径含不支持的通配符：${path}；仅允许结尾的 /** 展开为目录前缀，其它 * 或 ? 形态请改用纯前缀`);
+  }
+  return path;
+}
+
 export function normalizeTaskDeliveryContract(contract: TaskDeliveryContract): TaskDeliveryContract {
   if (contract.allowedPaths.length === 0) throw new Error('allowedPaths 必须是非空数组');
   if (contract.verificationCommands.length === 0) {
     throw new Error('verificationCommands 必须是非空数组');
   }
-  const allowedPaths = contract.allowedPaths.map(normalizeRepoRelativePath);
-  const forbiddenPaths = contract.forbiddenPaths.map(normalizeRepoRelativePath);
+  const allowedPaths = contract.allowedPaths.map(normalizeTaskContractPath);
+  const forbiddenPaths = contract.forbiddenPaths.map(normalizeTaskContractPath);
   const verificationCommands = contract.verificationCommands.map((command) => command.trim());
   if (verificationCommands.some((command) => command.length === 0)) {
     throw new Error('verificationCommands 不能包含空命令');
diff --git a/packages/task-engine/tests/delivery-gates.test.ts b/packages/task-engine/tests/delivery-gates.test.ts
index bb19f495..b7869ddb 100644
--- a/packages/task-engine/tests/delivery-gates.test.ts
+++ b/packages/task-engine/tests/delivery-gates.test.ts
@@ -18,6 +18,44 @@ describe('G1 delivery contract', () => {
     });
   });
 
+  it('expands trailing directory globs and keeps prefix matching semantics', () => {
+    const contract = normalizeTaskDeliveryContract({
+      allowedPaths: [' packages/task-engine/tests/**/ '],
+      forbiddenPaths: ['packages/task-engine/tests/fixtures/**'],
+      verificationCommands: ['npm test'],
+    });
+    expect(contract).toEqual({
+      allowedPaths: ['packages/task-engine/tests'],
+      forbiddenPaths: ['packages/task-engine/tests/fixtures'],
+      verificationCommands: ['npm test'],
+    });
+    expect(auditTaskWriteScope([
+      'packages/task-engine/tests/delivery-gates.test.ts',
+      'packages/task-engine/tests/nested/case.test.ts',
+    ], contract)).toMatchObject({ status: 'passed', violations: [] });
+    expect(auditTaskWriteScope([
+      'packages/task-engine/tests/fixtures/case.ts',
+      'packages/task-engine/src/delivery-gates.ts',
+    ], contract)).toMatchObject({
+      status: 'failed',
+      violations: [
+        'packages/task-engine/src/delivery-gates.ts',
+        'packages/task-engine/tests/fixtures/case.ts',
+      ],
+    });
+  });
+
+  it.each(['dir/*.ts', 'dir/?', 'dir/**/tests', 'dir/**.ts', '**', 'dir/**/**'])(
+    'rejects unsupported glob path %s and names the offending entry',
+    (candidate) => {
+      const normalize = () => normalizeTaskDeliveryContract({
+        allowedPaths: ['src', candidate], forbiddenPaths: [], verificationCommands: ['npm test'],
+      });
+      expect(normalize).toThrow(candidate);
+      expect(normalize).toThrow('纯前缀');
+    },
+  );
+
   it('defaults empty delivery to rejected and preserves explicit true', () => {
     const legacy = normalizeTaskDeliveryContract({
       allowedPaths: ['src'], forbiddenPaths: [], verificationCommands: ['npm test'],
diff --git a/src/stratix-gateway/mcp/__tests__/task.test.ts b/src/stratix-gateway/mcp/__tests__/task.test.ts
index ba2be6bf..ffcaff2b 100644
--- a/src/stratix-gateway/mcp/__tests__/task.test.ts
+++ b/src/stratix-gateway/mcp/__tests__/task.test.ts
@@ -297,6 +297,36 @@ describe('stratix_task_assign / stratix_task_status', () => {
     });
   });
 
+  it('G1 合同只展开结尾 dir/**，其它通配形态点名拒收', async () => {
+    const host = makeHost();
+    const data = await callAssign(host, {
+      character: 'ch_kimi', prompt: '展开目录 glob', workspace: {},
+      allowedPaths: ['packages/task-engine/tests/**'],
+      forbiddenPaths: ['packages/task-engine/tests/fixtures/**'],
+      verificationCommands: ['npm test'],
+    });
+    expect(data.workspace).toMatchObject({
+      allowed_paths: ['packages/task-engine/tests'],
+      forbidden_paths: ['packages/task-engine/tests/fixtures'],
+    });
+    expect(store.getState().tasks?.[0]?.workspace?.delivery).toMatchObject({
+      allowedPaths: ['packages/task-engine/tests'],
+      forbiddenPaths: ['packages/task-engine/tests/fixtures'],
+    });
+
+    await expect(taskAssignTool.handler({
+      character: 'ch_kimi', prompt: '拒收跨段 glob', workspace: {},
+      allowedPaths: ['src/app/*.ts'], forbiddenPaths: [], verificationCommands: ['npm test'],
+    }, host)).rejects.toMatchObject({
+      code: 'invalid_arguments',
+      message: expect.stringContaining('src/app/*.ts'),
+      hint: expect.stringContaining('dir/**'),
+    });
+    expect(store.getState().tasks).toHaveLength(1);
+    expect(taskAssignTool.description).toContain('dir/**');
+    expect(taskAssignTool.inputSchema.properties?.allowedPaths?.description).toContain('dir/**');
+  });
+
   it('派单落进 core 状态，回执含标识 + 角色 + 状态 + 查法', async () => {
     const host = makeHost();
     const data = await callAssign(host, { character: 'ch_kimi', prompt: '  补一条单测  ' });
diff --git a/src/stratix-gateway/mcp/tools/task.ts b/src/stratix-gateway/mcp/tools/task.ts
index ac333155..adb550ee 100644
--- a/src/stratix-gateway/mcp/tools/task.ts
+++ b/src/stratix-gateway/mcp/tools/task.ts
@@ -365,7 +365,7 @@ function requiredDelivery(args: Readonly<Record<string, unknown>>) {
     });
   } catch (error) {
     throw new McpToolError('invalid_arguments', error instanceof Error ? error.message : String(error), {
-      hint: '路径只接受非空 repo-relative POSIX 文件/目录前缀；禁止绝对路径、..、反斜杠和 .git',
+      hint: '路径只接受非空 repo-relative POSIX 文件/目录前缀；仅 dir/** 会展开为 dir，其它 * 或 ? 形态拒收；禁止绝对路径、..、反斜杠和 .git',
     });
   }
   // 自洽预检（mission_1797119057482_6）：放在归一**之后**判 —— 归一后的路径
@@ -1072,7 +1072,7 @@ export const taskAssignTool: ToolSpec = {
     'idle_timeout_ms 是连续无输出判死阈值：缺省不启用（保持旧行为）；传 0 启用推荐默认 180000ms，正整数表示自定义阈值。',
     'max_output_events 是输出事件数预算：缺省不限；传 0 使用默认 10000，正整数表示自定义上限；超额以 output_budget_exceeded 失败。',
     'workspace 必填并声明隔离工作区：base_ref 缺省 HEAD，branch 缺省 stratix/<task_id>；Stratix 创建 git worktree 并以其为 agent cwd。',
-    'allowedPaths（非空）与 verificationCommands（非空）必填，forbiddenPaths 可缺省 []：它们是持久化交付合同，不是提示词建议。',
+    'allowedPaths（非空）与 verificationCommands（非空）必填，forbiddenPaths 可缺省 []：它们是持久化交付合同，不是提示词建议。写范围路径使用纯前缀；唯一的 glob 例外是 dir/**，归一化时展开为等价前缀 dir，其它含 * 或 ? 的形态均 invalid_arguments 拒收并点名原条目。',
     '派单前写范围自洽预检：任一 allowedPaths 条目等于某条 forbiddenPaths、或落在其路径段前缀之下（src/a/b 压住 src/a/b/c，但不压住 src/a/bc），直接 invalid_arguments 零副作用拒收（不建单、不建工作区、不占角色），message 与 details 点名「哪一条 allowed 被哪一条 forbidden 压住」。forbidden 落在 allowed 之内（收窄写范围）不算矛盾，照旧受理。',
     '派单前通道凭据预检：目标角色绑定的内置通道在 Adapter Manifest 声明的 requiredEnv 有任何缺失或空值，直接 invalid_arguments 零副作用拒收；message 点名通道与缺失变量，details 带 reason/agentKind/requiredEnv。dsh 配了合法自定义模型端点时按其 apiKeyEnv 检查；无凭据要求的通道与 custom 通道照旧受理。',
     '派单前静态预检默认开启：ESLint 验收命令若引用仓库 ignore 规则覆盖的路径，直接 invalid_arguments 零副作用拒收，并指出命令序号、路径与 ignore 规则。',
@@ -1159,13 +1159,13 @@ export const taskAssignTool: ToolSpec = {
       allowedPaths: {
         type: 'array',
         items: { type: 'string', minLength: 1 },
-        description: '允许写入的 repo-relative 精确文件或目录前缀；禁止绝对路径、..、反斜杠和 .git。',
+        description: '允许写入的 repo-relative 精确文件或目录前缀；dir/** 会展开为 dir，其它含 * 或 ? 的形态拒收；禁止绝对路径、..、反斜杠和 .git。',
       },
       forbiddenPaths: {
         type: 'array',
         items: { type: 'string', minLength: 1 },
         default: [],
-        description: '禁止写入的 repo-relative 精确文件或目录前缀；优先级高于 allowedPaths，缺省 []。',
+        description: '禁止写入的 repo-relative 精确文件或目录前缀；dir/** 会展开为 dir，其它含 * 或 ? 的形态拒收；优先级高于 allowedPaths，缺省 []。',
       },
       verificationCommands: {
         type: 'array',
```

## 用例证据

定向命令：

```text
npx jest --silent packages/task-engine/tests/delivery-gates.test.ts src/stratix-gateway/mcp/__tests__/task.test.ts --runInBand
```

相关原始输出与汇总：

```text
PASS src/stratix-gateway/mcp/__tests__/task.test.ts
  stratix_task_assign / stratix_task_status
    ✓ G1 缺 prompt、workspace、allowedPaths、verificationCommands 或路径非法均零副作用拒单
    ✓ G1 合法合同完整落入 core 快照与回执
    ✓ G1 合同只展开结尾 dir/**，其它通配形态点名拒收

PASS packages/task-engine/tests/delivery-gates.test.ts
  G1 delivery contract
    ✓ normalizes directory slashes and verification commands
    ✓ expands trailing directory globs and keeps prefix matching semantics
    ✓ rejects unsupported glob path dir/*.ts and names the offending entry
    ✓ rejects unsupported glob path dir/? and names the offending entry
    ✓ rejects unsupported glob path dir/**/tests and names the offending entry
    ✓ rejects unsupported glob path dir/**.ts and names the offending entry
    ✓ rejects unsupported glob path ** and names the offending entry
    ✓ rejects unsupported glob path dir/**/** and names the offending entry
  G2 write scope audit
    ✓ allows exact files and descendants but not similar prefixes
    ✓ gives forbidden paths priority over allowed paths
    ✓ sorts and deduplicates every disallowed changed path

Test Suites: 2 passed, 2 total
Tests:       122 passed, 122 total
Snapshots:   0 total
Time:        5.8 s
```

覆盖结论：

- `dir/**`：归一为 `dir`，子文件可写；范围外文件仍违规。
- `dir/*.ts`：拒绝且错误包含 `dir/*.ts`；assign 透出 `invalid_arguments`，没有新增任务。
- forbidden glob 展开后仍优先于 allowed。
- 既有纯前缀归一、精确文件/后代匹配、相似前缀不误命中等原用例全部通过。

## 规定验证（原始输出）

### 1. `npm run typecheck`

```text
> stratix@0.1.0 typecheck
> npm run build:task-engine && tsc --noEmit


> stratix@0.1.0 build:task-engine
> npm --prefix packages/task-engine run build


> @stratix-rts/task-engine@0.1.0 build
> tsc -p tsconfig.json && tsc -p tsconfig.esm.json && node -e "require('node:fs').writeFileSync('dist/esm/package.json', '{\"type\":\"module\"}\n')" && node scripts/write-dist-manifest.mjs

[task-engine dist] 清单已写入 /home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797145411397_30/worktree/packages/task-engine/dist/build-manifest.json fingerprint=a9b2cac04d36cd94a4bceb971506f3af89a5b1469d9819ab6a4fcb9a8f5668bb files=9
```

退出码 0。

### 2. `npx jest --silent`（全量，原始输出末尾汇总）

```text
Test Suites: 1 skipped, 711 passed, 711 of 712 total
Tests:       19 skipped, 11655 passed, 11674 total
Snapshots:   1 passed, 1 total
Time:        187.687 s
```

退出码 0。

### 3. `git diff --check`

```text
（无输出）
```

退出码 0。

## 写范围自查

最终改动只包括：

- `packages/task-engine/src/delivery-gates.ts` —— 明确允许。
- `packages/task-engine/tests/delivery-gates.test.ts` —— 位于明确允许的 `packages/task-engine/tests`。
- `src/stratix-gateway/mcp/tools/task.ts` —— 明确允许。
- `src/stratix-gateway/mcp/__tests__/task.test.ts` —— 位于明确允许的 `src/stratix-gateway/mcp/__tests__`。
- `reports/weak-model/mission-glob-contract-20261213.md` —— 位于明确允许的 `reports/weak-model`。

未修改 `packages/task-engine/src/` 其余文件、`src/app/services/**`、`src/stratix-gateway/service/**`、`src/hud/**`、`src/world/**`、`scripts/**`、`docs/**`。构建产物未进入 git diff。未 push、未开 PR、未 merge、未写主检出、未调用 MCP、未触碰运行实例。

真机探针按任务边界留给父会话：预期带 `dir/**` 的合同归一为 `dir` 后受理；带 `dir/*.ts` 的合同以 `invalid_arguments` 拒收并点名该路径。本报告只声明上述 worktree 内自动化验证结果，不冒充真机证据。
