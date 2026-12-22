# 自动驾驶服务凭据接线（LoadCredential）

> 适用单元：`stratix-autopilot.service`（systemd 用户级 transient 单元）。
> owner 纪律：**dsh 凭据只引用不复制** —— 密钥明文不得内联进 `systemd-run --setenv`，
> 否则会被复制进单元属性（`systemctl --user cat` 直接可见）。
> 术语按 [UBIQUITOUS-LANGUAGE.md](UBIQUITOUS-LANGUAGE.md)。
>
> 启动载体：包裹脚本 [scripts/run-autopilot-with-credentials.sh](../scripts/run-autopilot-with-credentials.sh)
> —— 在 `ExecStart` 位置把 `$CREDENTIALS_DIRECTORY/STRATIX_DSH_API_KEY` 导入进程环境后
> `exec npm run start:verified`。凭据值全程不落文件、不落日志、不落输出。

## 1. 单元准备：LoadCredential drop-in（一次性）

凭据经 `LoadCredential=` 挂进来：单元属性里只有**文件路径**，值留在 0600 单源文件里。

```bash
mkdir -p ~/.config/systemd/user/stratix-autopilot.service.d
cat > ~/.config/systemd/user/stratix-autopilot.service.d/creds.conf <<'EOF'
[Service]
LoadCredential=STRATIX_DSH_API_KEY:/home/hotjp/.openclaw/newapi-key
EOF
chmod 600 ~/.config/systemd/user/stratix-autopilot.service.d/creds.conf
systemctl --user daemon-reload
```

> 现网这台的 `creds.conf` 已含该行（另有 `DEEPSEEK_API_KEY` 同源行）；重建单元后要确认它还在。

## 2. systemd-run 启动样例（不带内联键）

```bash
systemd-run --user --unit=stratix-autopilot \
  --setenv=PORT=7724 --setenv=WS_PORT=7725 \
  --setenv=STRATIX_DATA_DIR=/home/hotjp/Work/stratix-autopilot-data \
  --setenv=DATA_DIR=/home/hotjp/Work/stratix-autopilot-data \
  --setenv=STANDALONE_MODE=true \
  --working-directory=/home/hotjp/Work/stratix-autopilot \
  npm run start:verified:credentials
```

要点：

- **没有 `--setenv=STRATIX_DSH_API_KEY=...`** —— 明文键不进单元属性。
- systemd 对 `LoadCredential=` 注入的凭据会设 `CREDENTIALS_DIRECTORY` 环境变量（指向只读挂载目录），
  包裹脚本从这里 `cat` 出值导进 `STRATIX_DSH_API_KEY` —— 值只走进程环境，与
  `src/stratix-gateway/service/credential-import.ts` 的导入链一致。
- `npm run start:verified:credentials` 是本次新增的 npm script（指向本包裹脚本）—— **若合同不允许改
  `package.json`（本次禁改），用下面等价形态替代**，效果逐字相同：

```bash
systemd-run --user --unit=stratix-autopilot \
  --setenv=PORT=7724 --setenv=WS_PORT=7725 \
  --setenv=STRATIX_DATA_DIR=/home/hotjp/Work/stratix-autopilot-data \
  --setenv=DATA_DIR=/home/hotjp/Work/stratix-autopilot-data \
  --setenv=STANDALONE_MODE=true \
  --working-directory=/home/hotjp/Work/stratix-autopilot \
  bash scripts/run-autopilot-with-credentials.sh
```

- `Restart=always`：transient 单元本身不带 Restart 策略，按 [GETTING-STARTED.md](GETTING-STARTED.md) §1.3
  用 override.conf 补（`~/.config/systemd/user/stratix-autopilot.service.d/override.conf`），重建单元后确认还在。

## 3. 验证方式

```bash
# ① 单元属性不再出现明文键（只允许出现 LoadCredential 的路径引用行）
systemctl --user cat stratix-autopilot.service | grep -F 'STRATIX_DSH_API_KEY'
# 期望命中：LoadCredential=STRATIX_DSH_API_KEY:/home/hotjp/.openclaw/newapi-key
# 不得命中：Environment=...STRATIX_DSH_API_KEY=<明文> / --setenv=STRATIX_DSH_API_KEY=... 行

# ② 单元活着且无值泄漏（看行形状，不看值）
systemctl --user show stratix-autopilot.service -p ActiveState -p SubState   # active / running
systemctl --user cat stratix-autopilot.service | grep -cE 'STRATIX_DSH_API_KEY=' \
  | grep -qv '^1$' && echo 'LEAK: 内联键仍在' || echo 'CLEAN: 仅 LoadCredential 路径行'
journalctl --user -u stratix-autopilot.service -n 50 --no-pager | grep -c 'newapi-key'  # 期望 0

# ③ 冒烟：网关活着
curl -fsS http://127.0.0.1:7724/api/tasks   # success=true + data.tasks 数组
```

## 4. 回滚步骤

回滚 = 回到「Environment 内联键」的旧形态（不推荐，仅作逃生门；执行后凭据明文会重新出现在
单元属性里，修完尽快切回 §2）：

```bash
# ① 停现役单元（禁 restart 纪律见派单合同；本步骤属 owner 会话操作）
systemctl --user stop stratix-autopilot.service

# ② 摘掉 LoadCredential drop-in
mv ~/.config/systemd/user/stratix-autopilot.service.d/creds.conf \
   ~/.config/systemd/user/stratix-autopilot.service.d/creds.conf.bak
systemctl --user daemon-reload

# ③ 按 docs/SAC-RELEASE.md §4 / docs/GETTING-STARTED.md §1.3 的旧 systemd-run 样例重建，
#    其中 STRATIX_DSH_API_KEY 由交互式 shell 从密钥文件读入后 --setenv 注入（不回显）：
#    systemd-run --user --unit=stratix-autopilot ... \
#      --setenv=STRATIX_DSH_API_KEY="$(cat /home/hotjp/.openclaw/newapi-key)" \
#      npm run start:verified

# ④ 验证旧形态可用
systemctl --user show stratix-autopilot.service -p ActiveState -p SubState
curl -fsS http://127.0.0.1:7724/api/tasks
```

> 回滚后 `systemctl --user cat` 会再次出现明文键 —— 这是回滚形态的已知代价，不是缺陷。

## 5. 与本仓其他凭据纪律的关系

- gateway 侧 `importSystemdCredentials()`（`src/stratix-gateway/index.ts`）在启动时把
  `$CREDENTIALS_DIRECTORY` 下的凭据导入 `process.env`：本包裹脚本针对的是「gateway 之外的
  `npm run start:verified` 前置链」与「cli-transport 子进程直接继承」两条路径，二者不冲突：
  变量已存在时导入逻辑按既有口径跳过（空值/缺失才判缺失）。
- 值单源：`/home/hotjp/.openclaw/newapi-key`（0600）。任何脚本 / 文档 / 报告只允许出现**路径引用**，
  不得出现值。
