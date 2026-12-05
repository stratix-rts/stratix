# 本机 New API Token 池部署与验证

> 验证日期：2026-12-05  
> 对应任务：Stratix `task_220`；计量结果供 `task_204` 成本账单读取。

## 部署结果

- 管理面与推理入口：`http://127.0.0.1:3000`
- 容器：`new-api`
- 镜像：`calciumion/new-api:latest`，实际版本 `v1.0.0-rc.52`
- 镜像 digest：`sha256:3015ce453f9a0cc1b4f332e145b5006a813f0b9a03e7c7573fde9a6ae528f015`
- 数据卷：`/home/hotjp/.local/share/new-api` → `/data`
- 常驻策略：`--restart unless-stopped`，Docker detached 运行，不依赖 agent/exec 会话
- 仅绑定 `127.0.0.1:3000:3000`；`ss` 只显示 `127.0.0.1:3000` LISTEN，本机非回环 IPv4 访问实测失败
- 数据目录权限为 `0700`，当前数据库及 WAL 文件权限为 `0600`

复现部署命令（建议固定上述 digest，避免 `latest` 漂移）：

```bash
install -d -m 700 "$HOME/.local/share/new-api"
sudo docker run -d \
  --name new-api \
  --restart unless-stopped \
  -p 127.0.0.1:3000:3000 \
  -v "$HOME/.local/share/new-api:/data" \
  calciumion/new-api@sha256:3015ce453f9a0cc1b4f332e145b5006a813f0b9a03e7c7573fde9a6ae528f015
```

## 管理与密钥边界

该版本首次启动使用显式 setup 流程，不存在可用的 `root/123456` 默认管理员。初始化时直接生成 48 字符强随机管理员口令；弱默认口令登录实测被拒绝，匿名读取管理日志返回 401。

- 管理员口令：系统钥匙串，`service=new-api`、`username=root`
- Stratix 推理令牌：系统钥匙串，`service=new-api`、`username=stratix-local`
- 上游凭据：MiniMax 从 owner 提供的 `~/.openclaw/credentials/minimax-plan.key`（权限 `0600`）读取；Kimi/GLM 从既有 OpenClaw/Claude 本机存储读取；均未打印、写入额外明文文件或发送到聊天
- 推理令牌限制为 `MiniMax-M4`、`kimi/k3.1-pro`、`glm-5.3-flash` 三个模型
- 已关闭公开密码注册；服务本身又只监听回环地址

管理口令读取方式（不要把输出贴入日志或聊天）：

```bash
secret-tool lookup service new-api username root
```

## 渠道配置与真实调用验证

三家均使用 New API 的 Anthropic 渠道类型（`type=14`），统一通过本机 `POST /v1/messages` 调用。请求均为非流式，提示词要求回答 `TOKEN_POOL_OK`。

| 渠道 | New API base URL | 对外模型 / 上游映射 | 实测结果 | 耗时 |
| --- | --- | --- | --- | --- |
| MiniMax Portal | `https://api.minimaxi.com/anthropic` | `MiniMax-M4` | HTTP 200；上游型号 `MiniMax-M4`；正文精确返回 `TOKEN_POOL_OK`；输入 14、缓存读 192、输出 15 tokens | **795 ms** |
| Kimi Coding | `https://api.kimi.com/coding` | `kimi/k3.1-pro` → `k3.1-pro` | HTTP 200；上游型号 `k3.1-pro`；正文精确返回 `TOKEN_POOL_OK`；缓存读输入 92、输出 48 tokens | **1596 ms** |
| GLM Coding | `https://open.bigmodel.cn/api/anthropic` | `glm-5.3-flash` | HTTP 200，上游型号一致并返回真实 usage；首轮输出 24 tokens，因思考预算达到 `max_tokens`，无可见正文 | **951 ms** |

GLM 也受支持，不存在需要跳过的渠道。其第二轮把 `max_tokens` 提至 128 后仍为 HTTP 200、真实计量可读，但仍在思考阶段达到 `max_tokens`；这不影响 MiniMax/Kimi 两项强制验收。

**MiniMax TokenPlan 订阅 Key 复测（2026-12-05 追加）**：渠道凭据已从原 OAuth 快照替换为 owner 提供的新订阅 Key。经 New API 调用 `MiniMax-M4` 返回 **HTTP 200**，耗时 **1113 ms**，正文精确返回 `TOKEN_POOL_OK`；同时新增一条消费日志，`quota=8138`、输入 14、缓存读 192、输出 11 tokens，确认更换凭据后的统一计量仍正常。

可复测示例（密钥只存入 shell 变量，不应 `echo`）：

```bash
NEW_API_KEY="$(secret-tool lookup service new-api username stratix-local)"
curl -sS http://127.0.0.1:3000/v1/messages \
  -H "Authorization: Bearer ${NEW_API_KEY}" \
  -H 'anthropic-version: 2023-06-01' \
  -H 'content-type: application/json' \
  -d '{
    "model": "MiniMax-M4",
    "max_tokens": 24,
    "messages": [{"role":"user","content":"Reply with exactly: TOKEN_POOL_OK"}]
  }'
unset NEW_API_KEY
```

## 统一计量读取（task_204 接口）

无需管理员权限，Stratix 可使用自己的受限令牌读取该令牌的消费日志：

```bash
NEW_API_KEY="$(secret-tool lookup service new-api username stratix-local)"
curl -sS http://127.0.0.1:3000/api/log/token \
  -H "Authorization: Bearer ${NEW_API_KEY}"
unset NEW_API_KEY
```

已验证返回 `success=true`，本次 5 条真实消费记录均可读，三个模型齐全，合计 `quota=25014`。每条记录含有：

- `created_at`、`type`（消费为 `2`）、`request_id`
- `token_name`、`model_name`、`channel`
- `prompt_tokens`、`completion_tokens`
- `quota`、`use_time`

管理员聚合接口 `GET /api/log/stat?type=2&start_timestamp=...&end_timestamp=...` 也已验证，返回相同的总 `quota=25014`，并提供 `rpm`、`tpm`。

因此 `task_204` 可以按 `request_id` 去重、按时间增量拉取，按模型/渠道聚合 tokens、quota 与耗时。**注意：`quota` 是 New API 根据其模型倍率计算的内部计量，不等于 TokenPlan 上游真实订阅账单；接入真实成本前必须在 `task_204` 校准价格/倍率。**

## 持久化与最终验收

执行过 `sudo docker restart new-api`，随后确认：

- setup、管理员强口令和三条渠道均保留
- 三条渠道状态均为 enabled
- 推理令牌账单日志仍可读取
- 弱默认口令仍被拒绝，匿名管理日志仍返回 401
- 监听地址仍只有 `127.0.0.1:3000`

验收结论：**全部通过，不需要触发撤除。**

## 遗留事项

1. MiniMax 渠道已改用 owner 的 TokenPlan 订阅 Key，不再依赖 OpenClaw OAuth 快照或其轮换；订阅 Key 本身若被撤销或更换，仍需同步更新渠道。
2. `latest` 是可变标签；升级前应记录当前 digest 并备份数据卷，不要把升级与渠道配置变更混在一起。
3. 统一日志可读已验证，但真实人民币/美元成本仍取决于 `task_204` 对 TokenPlan 价格及 New API 模型倍率的校准。

## 完整撤除预案（仅在验收失败或明确不再需要时执行）

```bash
sudo docker rm -f new-api
secret-tool clear service new-api username root
secret-tool clear service new-api username stratix-local
sudo rm -rf -- "$HOME/.local/share/new-api"
```

如需连镜像也撤除，再执行：

```bash
sudo docker rmi calciumion/new-api@sha256:3015ce453f9a0cc1b4f332e145b5006a813f0b9a03e7c7573fde9a6ae528f015
```

## 口径（owner 2026-12-05 18:43）
**只统计内部 token 计量，不做费用层。** task_204 成本账单相应收窄为"token 用量账"：按项目/角色/任务统计 token 与次数，不做价格校准、不显示金额。
