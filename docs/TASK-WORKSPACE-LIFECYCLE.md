# 任务级 Worktree 生命周期

派单时可声明 `workspace`，由 service 进程创建并托管隔离工作区：

```json
{
  "character": "ch_kimi",
  "prompt": "实现并验证这个功能",
  "workspace": {
    "base_ref": "HEAD",
    "branch": "stratix/my-change",
    "retain": true
  }
}
```

- `workspace` 整体缺省：保持旧行为，agent 使用活跃实例目录。
- `base_ref` 缺省为 `HEAD`，创建前解析成不可变 commit；`branch` 缺省为 `stratix/<task_id>`。
- 两个活跃任务的路径或分支冲突时，后到的任务如实失败，不复用前者目录。
- `node_modules` 从源项目根软链；源项目根可放置 `.worktreeinclude`，每行声明一个要复制到工作区的 gitignored 小文件（如 `.env`），支持 `#` 注释，单文件上限 1 MiB。
- 两侧 `package-lock.json` 不一致时不建软链，新工作区的依赖形态保持 `absent`，并登记 `nodeModulesDependency: "exempt_real"`。同一份 `nodeModulesDependencyNotice` 写入登记处、随租约追加到 worker 的【任务工作区】prompt：告知在工作区执行 `npm ci` 或安全物化共享依赖，并说明本地实装形成的 `real_directory` 已获本次豁免，交付审计会留下 `nodeModules.exemption: "exempt_real"`，不会仅因该形态拒收。
- 锁文件一致时建立软链并登记 `nodeModulesDependency: "symlink"`，worker prompt 追加软链告知：禁止在 worktree 内执行 `npm ci` / `npm install`，需要本地实装时改用隔离副本验证。若任务中途软链仍被合法 npm 操作替换为 `real_directory`，复核会凭 prep 的软链登记转记 `exempt_real` 并留下审计依据；没有 prep 软链登记的实目录照旧拒收。`overlay` 的既有自动豁免不变。
- 任务终态（完成或失败）先在托管目录执行 WIP commit，再复用失败现场保存器写入 `commit.txt`、`workspace.diff`、`session.log` 等证据。自动提交只发生在托管目录，主检出不执行 `git add/commit`。
- `retain` 缺省为 `true`，终态后保留目录。设为 `false` 时，只有证据保存成功后才执行 `git worktree remove`；分支、WIP commit 和登记记录不删除。证据保存或回收失败会自动降级为保留。

登记处位于 `<dataDir>/task-workspaces/registry.json`。每条记录包含任务 id、源项目根、工作区路径、分支、固定基点、最终 commit、终态、现场目录以及 `active / retained / recycled` 状态。现场文件仍位于 `<dataDir>/task-artifacts/<task_id>/`。
