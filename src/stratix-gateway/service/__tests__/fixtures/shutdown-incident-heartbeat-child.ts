/**
 * 夹具：**被 SIGKILL 的「上一个运行」** —— 跑真实的心跳节点，然后站着等死。
 *
 * why 需要一个真进程（而不是在测试进程里造文件）：
 *   验收要求「kill -9 后重启 ⇒ 产生事故件」。事故件的判据要读「上次心跳 + 上次进程是否还活着」，
 *   只有**真被 SIGKILL 过**的进程才能把这三件事凑齐（心跳是它写的、进程真的没了）。
 *   在测试进程里手写一份心跳文件 ⇒ 那是「造现场」，验不到判据的真形状。
 *
 * 跑法（父进程这样拉起它，然后 SIGKILL）：
 *   node --import tsx <此文件> <dataDir>
 *
 * 纪律：
 *   - 走**生产同款**节点（`../../shutdown-incident` = boot 用的那个）⇒ 验的是真接线；
 *   - **不做**优雅退出（不调 `node.stop()`）⇒ 留给父进程 SIGKILL ⇒ 复刻真机「被杀零留痕」；
 *   - 心跳文件落盘后往 stdout 写一行 `heartbeat-ready` ⇒ 父进程据此知道可以下手了。
 */

import { createShutdownIncidentNode } from '../../shutdown-incident';

const dataDir = process.argv[2];
if (dataDir === undefined || dataDir === '') {
  process.stderr.write('用法：node --import tsx shutdown-incident-heartbeat-child.ts <dataDir>\n');
  process.exit(2);
}

// 生产同款节点（心跳窗口给 1 秒：夹具只要心跳落得快，不需要生产节奏）。
const node = createShutdownIncidentNode({ dataDir, heartbeatIntervalMs: 1_000 });
node.start();

process.stdout.write('heartbeat-ready\n');

// 站着等死：定时器不 unref ⇒ 进程一直活着，直到父进程 SIGKILL。
setInterval(() => undefined, 1_000);
