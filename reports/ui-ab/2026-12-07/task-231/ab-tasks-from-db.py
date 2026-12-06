#!/usr/bin/env python3
"""只读导出专用实例 SQLite（stratix.db.sqlite）里的全部任务行，喂给 A/B 夹具的 world-sync 快照。

why：service 重启后 core 的有界快照里只剩重启后的任务，历史任务的 prompt / 起止时间在 HUD 的
WorldState 里就没了（任务看板的短标题 / 时间只能回退）；A/B 要在两版上喂同一份完整数据，
所以从库里取全量任务行。只读打开（mode=ro），不改任何数据。

用法：ab-tasks-from-db.py <stratix.db.sqlite> <tasks.json>
"""
import json
import sqlite3
import sys

src, out = sys.argv[1], sys.argv[2]
conn = sqlite3.connect(f"file:{src}?mode=ro", uri=True)
rows = conn.execute(
    "SELECT id, character_id, prompt, status, created_at, started_at, ended_at, instance_id, timeout_ms "
    "FROM character_tasks ORDER BY created_at"
).fetchall()
conn.close()
tasks = [
    {
        "id": r[0],
        "characterId": r[1],
        "prompt": r[2] or "",
        "status": r[3],
        "createdAt": r[4],
        "startedAt": r[5],
        "endedAt": r[6],
        "output": "",
        # 旧行 instance_id 为 NULL = 默认沙盒
        "instanceId": r[7] or "wsp_sandbox",
        "timeoutMs": r[8],
    }
    for r in rows
]
with open(out, "w", encoding="utf-8") as handle:
    json.dump(tasks, handle, ensure_ascii=False)
print(json.dumps({"tasks": len(tasks), "withPrompt": sum(1 for t in tasks if t["prompt"])}, ensure_ascii=False))
