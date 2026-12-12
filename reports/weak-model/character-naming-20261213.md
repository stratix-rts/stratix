```text
$ pwd
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797113421161_53/worktree
$ git rev-parse --abbrev-ref HEAD
stratix/task_1797113421161_53
```

# 角色命名规范裁决：人格名校验 + 安全改名不断链

任务：`mission_1796617749498_73`（S1）  
日期：2026-12-13

## 结论

人格名规则已落到 `src/core/character/name.ts` 的纯函数 `validateCharacterName`。既有 `resolveCharacterName` 保留原返回形状并委托给新纯函数，因此 core 建档、`core/character/manager.ts` 改名、MCP 新建与 MCP 改名共用同一裁决，不存在工具侧另写正则的第二套规则。

MCP 非法名统一返回 `invalid_arguments`，并在 `error.details.reason` 透出 core 原因码；整改建议统一为「名字应是人格局名，不含型号/评价；请换一个有辨识度的人名或中文人格名」。只改 `name` 的回归用例已证明 `character_id` 不变，旧 id 的在档任务仍能通过 `findCharacterRecord` 解析到改名后的档案。

## 规则与判定顺序

按下列顺序短路，首个命中项决定原因码：

| 顺序 | 规则 | 精确口径 | 原因码 |
| --- | --- | --- | --- |
| 1 | 既有非空约束 | 非字符串或 trim 后为空均拒绝 | `empty-name` |
| 2 | 既有长度约束 | trim 后超过 24 个 Unicode 码点拒绝；恰好 24 个通过 | `name-too-long` |
| 3 | 模型 / CLI 词根 | 对 trim 后名字做大小写不敏感子串匹配 | `model-or-cli-name` |
| 4 | 能力评价 / 占位词 | 全部按大小写不敏感**子串**匹配，不设英文全词例外 | `capability-or-placeholder` |
| 5 | 型号样式 | `v\d+`、`\d+\.\d+`、`\d+b\b` 任一命中；或命中短大写型号缩写 | `model-pattern` |
| 6 | 合法 | 以上均通过，返回 trim 后名字 | `{ ok: true, name }` |

短大写型号缩写的落地正则：`/^(?=.*[A-Z])[A-Z0-9._-]{1,6}$/`。即长度 1–6、纯 ASCII、至少一个大写字母，只允许大写字母、数字、点、下划线与连字符。全角字母不属于纯 ASCII，不受这一条拒绝；超过 6 字符的全大写人名也不受这一条拒绝。

## 每条拒绝词的依据

这些词描述模型、执行通道、能力高低或临时用途，不是角色的人格身份。词表各自只有一份常量：`MODEL_CLI_NAME_ROOTS` 与 `CAPABILITY_PLACEHOLDER_WORDS`。

| 拒绝词 | 类别 | 依据 |
| --- | --- | --- |
| `kimi` | 模型 / CLI | Kimi 模型及 worker 池标识 |
| `glm` | 模型 / CLI | GLM 模型族标识 |
| `gpt` | 模型 / CLI | GPT 模型族标识 |
| `qwen` | 模型 / CLI | Qwen 模型及 qwen-code 通道词根 |
| `minimax` | 模型 / CLI | MiniMax 模型及通道标识 |
| `dsh` | 模型 / CLI | DSH 执行通道名 |
| `claude` | 模型 / CLI | Claude 模型及 claude-code 通道词根 |
| `deepseek` | 模型 / CLI | DeepSeek 模型族标识 |
| `gemini` | 模型 / CLI | Gemini 模型族标识 |
| `llama` | 模型 / CLI | Llama 模型族标识 |
| `mistral` | 模型 / CLI | Mistral 模型族标识 |
| `openclaw` | 模型 / CLI | OpenClaw 执行通道标识 |
| `cc` | 模型 / CLI | Claude Code 一类 CLI 通道缩写；按合同作为子串拒绝 |
| `最强` | 能力评价 | 直接评价能力强弱，不是人格名 |
| `最快` | 能力评价 | 直接评价执行速度，不是人格名 |
| `专用` | 功能占位 | 描述用途限定，不提供人格身份 |
| `测试` | 测试占位 | 描述试验用途，不是稳定人格名 |
| `临时` | 临时占位 | 描述临时用途，不是稳定人格名 |
| `backup` | 备份占位 | 描述备份副本用途 |
| `test` | 测试占位 | 英文测试占位词 |
| `dev` | 开发占位 | 开发环境 / 开发用途占位词；按子串处理，因此 `Devon` 也拒绝 |
| `draft` | 草稿占位 | 描述草稿状态，不是稳定人格名 |

型号样式的依据：`v2` 是版本片段，`4.5` 是十进制版本片段，`35b` 是参数规模片段；短全大写 ASCII 串具有型号缩写特征。它们都把注意力导向后端规格，而不是角色人格。

## 拒绝原因码与 MCP 契约

| 原因码 | 含义 | MCP 对外位置 |
| --- | --- | --- |
| `empty-name` | 缺失、非字符串或 trim 后为空 | `error.details.reason` |
| `name-too-long` | 超过 24 码点 | `error.details.reason` |
| `model-or-cli-name` | 命中模型 / CLI 词根 | `error.details.reason` |
| `capability-or-placeholder` | 命中评价 / 占位词 | `error.details.reason` |
| `model-pattern` | 命中版本、参数规模或短大写型号缩写 | `error.details.reason` |

失败信封的机器可读部分形状：

```json
{
  "ok": false,
  "error": {
    "code": "invalid_arguments",
    "details": { "reason": "model-or-cli-name" }
  }
}
```

`stratix_character_create` 与 `stratix_character_edit` 都经 `resolvePersonaName` 转换 core 结果，因此原因码、错误文案与整改建议一致。重名仍沿用既有大小写不敏感判定，不属于单名纯函数。

## diff 映射

| 文件与位置 | 改动 |
| --- | --- |
| `src/core/character/name.ts:9` | 模型 / CLI 词根单一常量及依据注释 |
| `src/core/character/name.ts:26` | 能力评价 / 占位词单一常量及子串口径 |
| `src/core/character/name.ts:38` | 五类 `CharacterNameErrorCode` 与结构化返回类型 |
| `src/core/character/name.ts:50` | 版本 / 参数规模 / 短大写缩写裁决 |
| `src/core/character/name.ts:55` | `validateCharacterName` 纯函数；无异常、无 store / bus |
| `src/core/character/profile.ts:56` | `ProfileErrorCode` 纳入统一名字原因码 |
| `src/core/character/profile.ts:139` | `resolveCharacterName` 委托新纯函数，保留旧返回形状 |
| `src/core/character/profile.ts:186` | `createAgentProfile` 继续走统一名字入口 |
| `src/core/character/manager.ts:187` | 改名结果类型纳入全部人格名原因码 |
| `src/core/character/manager.ts:354` | core Notice 对非法人格名给出统一整改文案 |
| `src/core/character/manager.ts:665` | `updateName` 继续走 `resolveCharacterName`，与建档同轨 |
| `src/core/character/index.ts:34` | core/character 统一出口再导出 `name.ts` |
| `src/stratix-gateway/mcp/tools/character.ts:104` | 原因码到 MCP 文案的穷尽映射与统一 hint |
| `src/stratix-gateway/mcp/tools/character.ts:114` | `resolvePersonaName` 产生 `invalid_arguments + details.reason` |
| `src/stratix-gateway/mcp/tools/character.ts:187` | `stratix_character_create` 接统一校验 |
| `src/stratix-gateway/mcp/tools/character.ts:758` | `stratix_character_edit` 的 `name` 接同一校验，再判其它角色重名 |
| `src/core/character/__tests__/name.test.ts:29` | 形状、全部词根、全部占位词、型号样式与合法反例 |
| `src/core/character/__tests__/name.test.ts:94` | 在册 18 名逐个通过用例 |
| `src/stratix-gateway/mcp/__tests__/character.test.ts:153` | create 四类非法人格名、结构化原因与零建档副作用 |
| `src/stratix-gateway/mcp/__tests__/character-edit.test.ts:122` | 只改名不动 id、历史任务读口不断链 |
| `src/stratix-gateway/mcp/__tests__/character-edit.test.ts:192` | 保留大小写真改名回归；示例改为合法的七字母 `Trinity → TRINITY` |
| `src/stratix-gateway/mcp/__tests__/character-edit.test.ts:290` | edit 与 create 同码拒绝且档案不变 |

## 在册 18 名逐个通过证明

`src/core/character/__tests__/name.test.ts:94` 使用 `it.each(REGISTERED_NAMES)` 逐个调用 `validateCharacterName`，不是只断言数组长度。Jest 输出逐项显示以下 18 条均通过：

| 在册名 | 实际断言结果 |
| --- | --- |
| 拾薪 | `{ ok: true, name: '拾薪' }` |
| 执矩 | `{ ok: true, name: '执矩' }` |
| 观澜 | `{ ok: true, name: '观澜' }` |
| 衡宇 | `{ ok: true, name: '衡宇' }` |
| 砚青 | `{ ok: true, name: '砚青' }` |
| 织云 | `{ ok: true, name: '织云' }` |
| 衡镜 | `{ ok: true, name: '衡镜' }` |
| 绘岚 | `{ ok: true, name: '绘岚' }` |
| 织素 | `{ ok: true, name: '织素' }` |
| 垒青 | `{ ok: true, name: '垒青' }` |
| 砌墨 | `{ ok: true, name: '砌墨' }` |
| 试墨 | `{ ok: true, name: '试墨' }` |
| 验潮 | `{ ok: true, name: '验潮' }` |
| 验枢 | `{ ok: true, name: '验枢' }` |
| 试锋 | `{ ok: true, name: '试锋' }` |
| 问初 | `{ ok: true, name: '问初' }` |
| 筑衡 | `{ ok: true, name: '筑衡' }` |
| 负暄 | `{ ok: true, name: '负暄' }` |

另有全角 `ＮＥＯ`、汉字 `绘岚`、混合大小写 `Neo`、七字符全大写 `TRINITY` 的合法反例，防止 ASCII 型号规则误伤其它文字或较长人名。

## 安全改名证据

`src/stratix-gateway/mcp/__tests__/character-edit.test.ts:122` 走真实 `characterCreateTool`、core 总线与 `characterEditTool`：

1. 建立「旧名」，记录返回的 `character_id` 与 `unit_id`；
2. 写入一条 `characterId` 等于该旧 id 的已完成任务；
3. edit 只传 `character_id + name: '绘岚'`；
4. 断言回执 id 与创建时相同，`changed` 只有 `name`；
5. 断言任务记录仍保存原 id；
6. 用任务里的旧 id 调 `host.findCharacterRecord`，断言解析结果为同一 id、名字已是「绘岚」；
7. 断言角色 id 与战场单位 id 均未变化。

这条链路没有重写任务外键，也没有创建替代档案，钉住「改名不动 id、不断历史链」。

## 验收命令与数字

| 命令 | 结果 |
| --- | --- |
| `npm run typecheck` | 通过；含 task-engine 构建与 `tsc --noEmit` |
| `npx jest src/core/character --silent` | 通过；1 套件，63 测试，0 失败 |
| `npx jest src/stratix-gateway/mcp --silent` | 通过；41 套件，844 测试，0 失败 |
| `git diff --check` | 通过；无空白错误 |

补充核对：MCP 全套件未出现因旧样例名触发的回归。`git status --short` 只显示本报告及合同允许的角色域、角色 MCP 工具与对应测试；typecheck 的 task-engine 构建产物未进入 git 状态。

## 证据异常与明确缺口

- SPEC 要求先读的 `docs/UBIQUITOUS-LANGUAGE.md` 在当前任务分支不存在；`Read` 返回文件不存在，`docs/**/*UBIQUITOUS*` 与语言 / 术语相关文件名检索也无结果。因此本单没有把未读文档当作证据，命名口径直接依据 SPEC、现有 `profile.ts` 与在册名册。
- **协作面名字投影未实现**：交接 / 复核信封的协作方名字投影位于 app 层 `task-service` / `task-result` 任务域，与在途 `mission_1797008960244_21` 文件域冲突。本单遵守 G1，不改 `src/app/`；待该在途合同释放后另立子单处理。
- 未修改 worker 首轮 prompt；`src/app/services/task-service.ts` 已有「你将扮演「<名字>」」与人设注入，且属于禁止写范围。
