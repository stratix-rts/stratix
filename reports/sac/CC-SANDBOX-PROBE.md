# CC 沙箱直连通路探针报告 —— 三判据全部命中（2026-12-11 22:46–22:48）

> 闭环：W9 评估「条件做」的段一真机探针。owner 22:46 裁决：「能直连的都建议直连，沙箱与安全策略 Harness 自己有做」——直连方向已定死。

## 实验环境
- bwrap 沙箱（--unshare-pid + ro-bind / + tmpfs /tmp + 探针目录 bind），CC CLI 走 new-api GLM 通道（settings 注入）
- 关键修正一：CC 用 passwd 定位真实 home，须 `--bind <探针目录> /home/hotjp/.claude`（CLAUDE_CONFIG_DIR 环境变量对会话存储无效——第一版零落盘实证）
- 关键修正二：`--tmpfs /tmp` 必须先于探针目录 bind（否则 mcp-config 被遮）

## 三判据结果

| 判据 | 结果 | 证据 |
|---|---|---|
| **P1 会话落盘 + 续接** | ✅ **完全命中** | 第一轮 `--session-id` 写暗号 BANANA-42（in=6011, cached_read=1984）；第二轮 `--resume` 问暗号 → **原样召回「BANANA-42」**（session_id 回执一致）；会话转写落盘 `<config>/projects/<slug>/<uuid>.jsonl`（352K） |
| **P2 认领协议可达** | ✅ **命中** | `--mcp-config`（http 指向 127.0.0.1:7724/mcp）+ `--strict-mcp-config`：CC 内成功调用 `stratix_task_list` 返回真实数据（1 条）——**worker 四拍工具从 CC 沙箱内可达** |
| **P3 缓存收益** | ✅ **实证** | 冷启动 input=6011 → 续接轮 input=**76**（降 98.7%），cache_read 7936 → 25728（MCP 工具面 schema 也吃缓存）——**上游前缀缓存真实工作，续接 = 省 token 实证成立** |

## 结论与立项
三判据全过 + owner 直连方向裁决 → **「混合通道」切片正式立项**（W9 §建议的三段式）：
- S1 通道注册表抽象（行为逐字节不变）
- S2 CC 打印形态构造器（-p/--resume/--mcp-config/--strict-mcp-config/settings 注入）
- S3 决策接线（cold→--session-id / reuse→--resume / fork→--resume --fork-session）+ 两级登记修正（E14-m3/m2）

## 沙箱形态备忘（实现 S2 时照抄）
```
bwrap --unshare-pid --ro-bind / / --tmpfs /tmp \
  --bind <探针目录> <探针目录> \
  --bind <探针目录>/cc-config /home/hotjp/.claude \
  --proc /proc --dev /dev \
  -- env HOME=/home/hotjp claude -p --session-id <uuid> --settings <settings.json> \
       --permission-mode bypassPermissions --output-format json [--mcp-config <mcp.json> --strict-mcp-config] <prompt>
```
注意：tmpfs /tmp 先挂；.claude 用 bind 遮蔽真实路径（写隔离）；mcp-config 必须放 bind 进沙箱的路径。
