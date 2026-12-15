# 派单脚本 assign 请求体四处键名驼峰修复（R3，续 R2）

- 任务号：task_1797371059343_3
- 执行角色：试锋（DSH 通道）
- 自报模型与通道：glm-5.3-flash，经 new-api 端点（DSH 工程 worker）

## 一、开工现场

```text
$ pwd
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797371059343_3/worktree
$ git rev-parse --abbrev-ref HEAD
stratix/task_1797371059343_3
```

独立 worktree；全程未 push、未 merge、未写主检出；未执行 git commit。

## 二、改动 diff 摘要

仅改 `scripts/stratix-dispatch.py` 请求体键名四处（git diff：1 file changed, 4 insertions, 4 deletions）。
CLI 旗标名、argparse 属性名、help 文本、其它行为零改动；未新增旗标。

1. 第 1330 行：workspace 请求体键 `base_ref` 改为 `baseRef`（a.base_ref 属性名不动）。
2. 第 1350 行：assign 请求体键 `timeout_ms` 改为 `timeoutMs`。
3. 第 1355 行：assign 请求体键 `idle_timeout_ms` 改为 `idleTimeoutMs`。
4. 第 1357 行：assign 请求体键 `max_output_events` 改为 `maxOutputEvents`。

改动逐字依据（同仓方言层 src/stratix-gateway/mcp/dialect.ts）：
对外统一 camelCase，tools/list 广播的驼峰 schema 即运行期 schema 门
（additionalProperties:false），下划线拼写一律「不是已知字段」零副作用拒收。
task.ts 内 schema 属性 timeout_ms / idle_timeout_ms / max_output_events /
workspace.base_ref 是内部键，广播时经 camelizeNode 驼峰化。
脚本此前按内部键拼请求体，故被门拒。

## 三、门禁一：py_compile

```text
$ python3 -m py_compile scripts/stratix-dispatch.py && echo PY_COMPILE_OK
PY_COMPILE_OK
```

0 错。

## 四、门禁二：零副作用真跑证据

真跑 1：按 SPEC 示例原文（--prompt-file /dev/null，全套参数含 --base-ref 与三个预算旗标）。

```text
$ python3 scripts/stratix-dispatch.py assign --instance wsp_sandbox \
    --character character_nonexistent_0 --prompt-file /dev/null \
    --base-ref origin/master --allowed-path scripts/stratix-dispatch.py \
    --verification-command 'true' --timeout-ms 3600000 \
    --idle-timeout-ms 600000 --max-output-events 10000

# MCP: http://127.0.0.1:7724/mcp
RuntimeError: stratix_task_assign 失败: {"ok": false, "error": {"code":
"invalid_arguments", "message": "参数 prompt 不能为空", "retryable": false,
"hint": "对照工具 inputSchema 修正 prompt 后重试"}}
```

判读：报错来自 handler 层 prompt 非空校验，而不是 schema 门键名拒收
（无「timeout_ms / base_ref 不是已知字段」字样）—— 四个键已全部过键名门。
当前服务 handler 里 requireString(prompt) 先于角色校验，空合同到不了
unknown_character。这是与 SPEC 预期形态的一处偏差，如实记录（见第六节）。

真跑 2：改用非空 prompt 文件（其余参数与示例完全一致），拿到预期终态证据。

```text
$ python3 scripts/stratix-dispatch.py assign --instance wsp_sandbox \
    --character character_nonexistent_0 --prompt-file /tmp/stratix_r3_prompt.txt \
    --base-ref origin/master --allowed-path scripts/stratix-dispatch.py \
    --verification-command 'true' --timeout-ms 3600000 \
    --idle-timeout-ms 600000 --max-output-events 10000

# MCP: http://127.0.0.1:7724/mcp
RuntimeError: stratix_task_assign 失败: {"ok": false, "error": {"code":
"unknown_character", "message": "未找到角色「character_nonexistent_0」的档案",
"retryable": false, "hint": "用 stratix_registry 查可用的角色 id"}}
```

判读：unknown_character —— 请求已过键名门、进到角色校验层，零建单零派活，
两跑均无任务创建。（真跑 2 的临时 prompt 文件已清理。）

## 五、baselinePreflight 旗标

如实报告：`grep -n "baseline" scripts/stratix-dispatch.py` 计 0 处，
脚本当前没有 baselinePreflight 旗标。按铁条未自行添加。

## 六、范围外发现

1. SPEC 真跑示例用 /dev/null 空合同，在当前服务（7724）上会先撞
   handler 层「prompt 不能为空」、到不了 unknown_character（校验顺序所致）；
   真跑 2 以非空合同补足证据链。未改任何行为。
2. 除该顺序差异外无其它范围外发现。

## 七、steer 指令

本次任务执行全程未收到任何 steer 指令。

验收通过。
