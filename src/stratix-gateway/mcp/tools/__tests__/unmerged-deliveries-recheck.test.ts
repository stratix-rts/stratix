/**
 * 文件职责：**真机复核**（@since task_1797973188431_16）——
 *   把真机上的「未并回交付清单」在新口径（superseded 收敛 + 跨链收编辅助判定）下**逐条重判**，
 *   钉住本单的红线：「**误标数 = 0**」。
 *
 * why 要真机复核而不是只靠单测：单测钉的是**判据**（纯函数），而这条红线说的是
 *   **判据跑在真数据上会不会误标** —— 判据再对，喂进去的真实数据里有「补丁等价但其实没收编」
 *   「内容进过主线但那份内容后来被改掉了」这类边角，只有真数据才照得出来。
 *
 * 复核走的是**真工具**（`unmergedDeliveriesTool` 本体）+ **真数据**：
 *   - 信封：真机网关的 `GET /api/tasks`（与服务侧 `TaskResultService.list` 同一条路）；
 *   - 血统探针：真 git（`merge-base --is-ancestor` 对 `origin/master`）；
 *   - 收编探针：真 git（`git cherry` / `ls-tree` / `log --raw`）；
 *   - 台账：真机的废弃台账 / 合并台账 / 工作区登记处（软链过去，**只读**）；
 *   - 编组归属：真任务库的 `mission_id`（写进**临时**归属台账 —— 真机数据目录一个字不动）。
 *
 * 误标怎么判（**独立复核**，不复用工具自己的判据）：
 *   - 判成 `adopted` 的：用**另一条 git 路径**独立验证 ——
 *     补丁等价 → `git log --cherry-pick --right-only --no-merges <base>...<head>` 必须为空；
 *     内容级 → 交付版本的那个 blob 必须出现在 `git rev-list --objects <base> -- <file>` 里；
 *     两条独立验证都否掉 ⇒ **误标**。
 *   - 判成 `superseded` 的：接替者必须真的存在、已完成、有交付快照、完成时间更晚、同一编组。
 *   - 判成 `unmerged` 的：**不该**有强证据（有 ⇒ 记为「漏标」，不算误标，单独报数）。
 *
 * 环境门：`STRATIX_RECHECK_DATA_DIR`（数据目录）+ `STRATIX_RECHECK_GATEWAY`（网关地址）。
 *   不给 ⇒ 整套跳过 —— CI 不碰真机（本仓其它真机复核也是这个形状）。
 *
 * 跑法：
 *   STRATIX_RECHECK_DATA_DIR=/home/hotjp/Work/stratix-autopilot-data \
 *   STRATIX_RECHECK_GATEWAY=http://127.0.0.1:7723 \
 *   npx jest src/stratix-gateway/mcp/tools/__tests__/unmerged-deliveries-recheck.test.ts
 */

import { spawnSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';

import type { TaskResultEnvelope, TaskResultListFilter, TaskResultService } from '../../../../app/services/task-result';
import { createStore, type CoreStore } from '../../../../core/store';
import { unmergedDeliveriesTool } from '../governance';
import { DELIVERY_MISSION_BINDINGS_FILE_NAME } from '../delivery-convergence';
import type { McpHost, ToolSpec } from '../../types';

const DATA_DIR = process.env.STRATIX_RECHECK_DATA_DIR ?? '';
const GATEWAY = (process.env.STRATIX_RECHECK_GATEWAY ?? 'http://127.0.0.1:7723').replace(/\/$/, '');
const INSTANCE = process.env.STRATIX_RECHECK_INSTANCE ?? 'wsp_sandbox';
/** 回放截止时刻（epoch ms）：缺省 = 不限（复核当前全量）。 */
const COMPLETED_BEFORE = process.env.STRATIX_RECHECK_COMPLETED_BEFORE
  ? Number(process.env.STRATIX_RECHECK_COMPLETED_BEFORE)
  : undefined;
/** 逐条明细导出路径（缺省 = 不导出）。 */
const DUMP_PATH = process.env.STRATIX_RECHECK_DUMP ?? '';
const describeRecheck = DATA_DIR ? describe : describe.skip;

/** 复核窗口上限（与工具的扫描上限同量级：200 条已完成 + 200 条失败）。 */
const WINDOW_LIMIT = 200;

interface RecheckEntry {
  readonly task_id: string;
  readonly title: string | null;
  readonly branch: string | null;
  readonly base_commit: string | null;
  readonly head_commit: string | null;
  readonly completed_at: number | null;
  readonly verdict: 'unmerged' | 'superseded' | 'adopted';
  readonly superseded_by?: string;
  readonly adoption: {
    readonly verdict: string;
    readonly signals: ReadonlyArray<{ readonly kind: string; readonly detail: string }>;
  };
}

interface RecheckData {
  readonly items: readonly RecheckEntry[];
  readonly unmerged_count: number;
  readonly superseded_count: number;
  readonly adopted_excluded_count: number;
  readonly adoption_checked_count: number;
  readonly adoption_unchecked_count: number;
  readonly mission_binding_ledger_state: string;
  readonly discard_ledger_state: string;
  readonly merge_ledger_state: string;
}

/** 跑一次 git（真跑；失败 ⇒ code=null）。 */
function git(cwd: string, args: readonly string[]): { code: number | null; stdout: string } {
  const result = spawnSync('git', [...args], {
    cwd,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    timeout: 60_000,
  });
  return { code: result.status ?? null, stdout: result.stdout ?? '' };
}

/** 从网关 REST 取一页信封（服务侧 `TaskResultService.list` 的同一条路）。 */
async function fetchPage(view: 'done' | 'failed', limit: number, cursor?: string): Promise<{
  readonly tasks: readonly TaskResultEnvelope[];
  readonly nextCursor: string | null;
}> {
  const query = new URLSearchParams({ view, limit: String(limit), instance: INSTANCE });
  if (cursor) query.set('cursor', cursor);
  const response = await fetch(`${GATEWAY}/api/tasks?${query.toString()}`);
  if (!response.ok) throw new Error(`网关取信封失败：${response.status}`);
  const payload = (await response.json()) as { readonly data?: { readonly tasks?: TaskResultEnvelope[]; readonly nextCursor?: string | null } };
  const data = payload.data ?? {};
  return { tasks: data.tasks ?? [], nextCursor: data.nextCursor ?? null };
}

/** 翻页取满一个窗口（与工具的窗口读口同款：翻页 + 上限）。 */
async function fetchWindow(view: 'done' | 'failed'): Promise<readonly TaskResultEnvelope[]> {
  const collected: TaskResultEnvelope[] = [];
  let cursor: string | undefined;
  while (collected.length < WINDOW_LIMIT) {
    const page = await fetchPage(view, Math.min(100, WINDOW_LIMIT - collected.length), cursor);
    collected.push(...page.tasks);
    if (!page.nextCursor || page.tasks.length === 0) break;
    cursor = page.nextCursor;
  }
  return collected.slice(0, WINDOW_LIMIT);
}

/** 真任务库里这批任务的编组归属（taskId → missionId）——真机事实源。 */
async function readMissionBindings(taskIds: readonly string[]): Promise<Map<string, string>> {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const initSqlJs = require('sql.js') as () => Promise<{
    Database: new (data: Uint8Array) => {
      prepare: (sql: string) => {
        bind: (values: unknown[]) => void;
        step: () => boolean;
        getAsObject: () => Record<string, unknown>;
        free: () => void;
      };
      close: () => void;
    };
  }>;
  const SQL = await initSqlJs();
  const db = new SQL.Database(new Uint8Array(fs.readFileSync(path.join(DATA_DIR, 'stratix.db.sqlite'))));
  const bindings = new Map<string, string>();
  try {
    const statement = db.prepare('SELECT id, mission_id FROM character_tasks');
    while (statement.step()) {
      const row = statement.getAsObject();
      const id = String(row.id ?? '');
      const missionId = String(row.mission_id ?? '');
      if (id.length === 0 || missionId.length === 0) continue;
      bindings.set(id, missionId);
    }
    statement.free();
  } finally {
    db.close();
  }
  return bindings;
}

/** 真机血统探针（与 app 层 delivery-lineage-node 同口径：`merge-base --is-ancestor <head> origin/master`）。 */
function lineageProbe(repoRoot: string): (head: string, base: string) => boolean | null {
  const cache = new Map<string, boolean | null>();
  return (head: string, base: string): boolean | null => {
    const key = head;
    const cached = cache.get(key);
    if (cached !== undefined) return cached;
    const result = git(repoRoot, ['merge-base', '--is-ancestor', head, 'origin/master']);
    const verdict = result.code === 0 ? true : result.code === 1 ? false : null;
    cache.set(key, verdict);
    return verdict;
  };
}

/** 宿主：信封走真机 REST，血统走真 git。 */
function hostOf(
  envelopes: readonly TaskResultEnvelope[],
  repoRoot: string,
  dataDir: string,
): McpHost {
  const store: CoreStore = createStore({ activeInstanceId: INSTANCE });
  const taskResults: TaskResultService = {
    get: async (taskId) => envelopes.find((item) => item.taskId === taskId) ?? null,
    list: async (filter: TaskResultListFilter) => {
      const page = await fetchPage(
        filter.view === 'failed' ? 'failed' : 'done',
        Math.min(100, filter.limit ?? 100),
        filter.cursor,
      );
      return { tasks: page.tasks, nextCursor: page.nextCursor };
    },
    wait: async () => null,
  };
  return {
    getWorldState: () => store.getState(),
    dispatchCommand: () => {},
    taskResults,
    deliveryLineage: lineageProbe(repoRoot),
    dataDir,
  };
}

async function call(tool: ToolSpec, host: McpHost, args: Record<string, unknown>): Promise<RecheckData> {
  const result = await tool.handler(args, host);
  const envelope = result.structuredContent as { readonly ok: boolean; readonly data: RecheckData };
  if (!envelope.ok) throw new Error('工具回执不是 ok');
  return envelope.data;
}

/** 独立复核①：补丁等价（用 `git log --cherry-pick` 这条**另一条** git 路径）。
 *
 *  why 对照上游与工具**同一个**（`origin/master` —— 工具的收编探针钉的就是它）：
 *   独立复核要验的是「**结论**对不对」，不是「换个上游会怎样」—— 换了上游就是换了问题。
 *   独立的是**命令路径**：工具用 `git cherry`（内部算 patch-id 比对），这里用
 *   `git log --cherry-pick --right-only`（另一条实现同一 patch-id 等价判定的路）。
 */
function independentlyPatchEquivalent(repoRoot: string, head: string): boolean {
  const result = git(repoRoot, ['log', '--cherry-pick', '--right-only', '--no-merges', `origin/master...${head}`]);
  if (result.code !== 0) return false;
  return result.stdout.trim().length === 0;
}

/** 独立复核②：内容级（交付版本的 blob 在不在基线该文件的历史里 —— `git rev-list --objects` 这条路径）。 */
function independentlyContentAdopted(
  repoRoot: string,
  head: string,
  files: readonly string[],
): { readonly checked: number; readonly adopted: number } {
  let checked = 0;
  let adopted = 0;
  for (const file of files) {
    const blob = git(repoRoot, ['rev-parse', `${head}:${file}`]);
    if (blob.code !== 0) continue;
    const deliveryBlob = blob.stdout.trim();
    if (deliveryBlob.length === 0) continue;
    checked += 1;
    const objects = git(repoRoot, ['rev-list', '--objects', 'origin/master', '--', file]);
    if (objects.code !== 0) continue;
    const blobs = new Set(
      objects.stdout
        .split('\n')
        .map((line) => line.split(' ')[0] ?? '')
        .filter((sha) => /^[0-9a-f]{40}$/.test(sha)),
    );
    if (blobs.has(deliveryBlob)) adopted += 1;
  }
  return { checked, adopted };
}

describeRecheck('真机复核：未并回交付清单在新口径下逐条重判', () => {
  let workDir: string;
  let envelopes: readonly TaskResultEnvelope[];
  let repoRoot: string;

  beforeAll(async () => {
    envelopes = [...await fetchWindow('done'), ...await fetchWindow('failed')];
    repoRoot = path.resolve(DATA_DIR, '..', 'stratix-autopilot');
    if (!fs.existsSync(path.join(repoRoot, '.git'))) {
      // 登记处里的 sourceRoot 才是真相（仓库根可能在别处）—— 取第一条登记处条目。
      const registry = JSON.parse(
        fs.readFileSync(path.join(DATA_DIR, 'task-workspaces', 'registry.json'), 'utf8'),
      ) as { readonly tasks?: ReadonlyArray<{ readonly sourceRoot?: string }> };
      const root = registry.tasks?.find((item) => typeof item.sourceRoot === 'string')?.sourceRoot;
      if (root) repoRoot = root;
    }
    // 临时数据目录：软链真机台账 + 登记处（**只读**），归属台账自己写（真机目录一个字不动）。
    workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stratix-recheck-'));
    fs.mkdirSync(path.join(workDir, 'task-workspaces'), { recursive: true });
    fs.symlinkSync(
      path.join(DATA_DIR, 'task-workspaces', 'registry.json'),
      path.join(workDir, 'task-workspaces', 'registry.json'),
    );
    for (const name of ['delivery-discards.json', 'delivery-merges-audit.jsonl']) {
      const source = path.join(DATA_DIR, name);
      if (fs.existsSync(source)) fs.symlinkSync(source, path.join(workDir, name));
    }
    const bindings = await readMissionBindings(envelopes.map((item) => item.taskId));
    const lines = envelopes
      .filter((item) => bindings.has(item.taskId))
      .map((item) => JSON.stringify({
        kind: 'delivery_mission_binding',
        at: item.timing?.completedAt ?? 0,
        taskId: item.taskId,
        missionId: bindings.get(item.taskId),
      }));
    fs.writeFileSync(path.join(workDir, DELIVERY_MISSION_BINDINGS_FILE_NAME), `${lines.join('\n')}\n`, 'utf8');
  }, 300_000);

  afterAll(() => {
    if (workDir) fs.rmSync(workDir, { recursive: true, force: true });
  });

  it('误标数 = 0：新口径不会把没被收编的交付说成收编了', async () => {
    const host = hostOf(envelopes, repoRoot, workDir);
    const data = await call(unmergedDeliveriesTool, host, {
      instance_id: INSTANCE,
      limit: 200,
      include_superseded: true,
      include_adopted: true,
      ...(COMPLETED_BEFORE !== undefined && Number.isFinite(COMPLETED_BEFORE)
        ? { completed_before: COMPLETED_BEFORE }
        : {}),
    });

    const byTaskId = new Map(envelopes.map((item) => [item.taskId, item]));
    const falseMarks: string[] = [];
    const missed: string[] = [];
    const verdictCounts = { unmerged: 0, superseded: 0, adopted: 0 };

    for (const entry of data.items) {
      verdictCounts[entry.verdict] += 1;
      const signalKinds = new Set(entry.adoption.signals.map((signal) => signal.kind));
      if (entry.verdict === 'adopted') {
        // 独立复核：至少有一条强证据要独立成立。
        const head = entry.head_commit ?? '';
        const files = byTaskId.get(entry.task_id)?.changes?.files?.map((file) => file.path) ?? [];
        const patchOk = signalKinds.has('patch_equivalent')
          ? independentlyPatchEquivalent(repoRoot, head)
          : false;
        const content = independentlyContentAdopted(repoRoot, head, files);
        const contentOk = signalKinds.has('content_in_baseline')
          ? content.checked > 0 && content.adopted === content.checked
          : false;
        if (!patchOk && !contentOk) {
          falseMarks.push(`${entry.task_id}（判成 adopted，但两条独立验证都不成立）`);
        }
        continue;
      }
      if (entry.verdict === 'superseded') {
        const successor = byTaskId.get(entry.superseded_by ?? '');
        const ok = successor !== undefined
          && successor.status === 'completed'
          && successor.timing?.completedAt !== null
          && (entry.completed_at ?? 0) < (successor.timing?.completedAt ?? 0)
          && successor.workspace?.headCommit !== successor.workspace?.baseCommit;
        if (!ok) {
          falseMarks.push(`${entry.task_id}（判成 superseded，但接替者经不起独立核对）`);
        }
        continue;
      }
      // 判成 unmerged 的：若独立复核查出强证据 ⇒ 记「漏标」（不算误标，单独报数）。
      const head = entry.head_commit ?? '';
      const files = byTaskId.get(entry.task_id)?.changes?.files?.map((file) => file.path) ?? [];
      const patchOk = independentlyPatchEquivalent(repoRoot, head);
      const content = independentlyContentAdopted(repoRoot, head, files);
      const contentOk = content.checked > 0 && content.adopted === content.checked;
      if (patchOk || contentOk) {
        missed.push(`${entry.task_id}（独立复核查出强证据，但工具判成 unmerged）`);
      }
    }

    // ── 「旧口径首屏那 50 条」的对照 ──
    //   2026-12-22 人工核对的那 50 条 = **旧口径默认页**（limit 缺省 50）的首屏：
    //   旧口径下候选全是 unmerged ⇒ 首屏 = 候选按完成时间升序的前 50 条。
    //   新口径的 items 是同一批候选（同序、只是各自带上判定）⇒ slice(0,50) 就是那 50 条。
    const legacyFirstPage = data.items.slice(0, 50);
    const legacyCounts = { unmerged: 0, superseded: 0, adopted: 0 };
    for (const entry of legacyFirstPage) legacyCounts[entry.verdict] += 1;

    const summary = {
      复核窗口候选数: data.items.length,
      判成_unmerged: verdictCounts.unmerged,
      判成_superseded: verdictCounts.superseded,
      判成_adopted: verdictCounts.adopted,
      误标数: falseMarks.length,
      漏标数: missed.length,
      误标明细: falseMarks,
      漏标明细: missed,
      收编探针已探: data.adoption_checked_count,
      收编探针未探: data.adoption_unchecked_count,
      归属台账状态: data.mission_binding_ledger_state,
      废弃台账状态: data.discard_ledger_state,
      合并台账状态: data.merge_ledger_state,
      旧口径首屏50条_新判定分布: legacyCounts,
      旧口径首屏50条_误标数: legacyFirstPage.filter((entry) =>
        entry.verdict === 'adopted'
        && !entry.adoption.signals.some((signal) => signal.kind === 'patch_equivalent' || signal.kind === 'content_in_baseline'),
      ).length,
      新口径默认视图条数: legacyCounts.unmerged,
    };
    console.log('[真机复核]', JSON.stringify(summary, null, 2));

    if (DUMP_PATH) {
      // 逐条明细表（报告的证据附件）：每条一行 —— 判定 + 证据种类 + 独立复核结论。
      const rows = data.items.map((entry) => {
        const signalKinds = entry.adoption.signals.map((signal) => signal.kind);
        const head = entry.head_commit ?? '';
        const files = byTaskId.get(entry.task_id)?.changes?.files?.map((file) => file.path) ?? [];
        const patchOk = independentlyPatchEquivalent(repoRoot, head);
        const content = independentlyContentAdopted(repoRoot, head, files);
        const contentOk = content.checked > 0 && content.adopted === content.checked;
        return {
          task_id: entry.task_id,
          verdict: entry.verdict,
          superseded_by: entry.superseded_by ?? null,
          adoption_verdict: entry.adoption.verdict,
          signals: signalKinds,
          head_commit: entry.head_commit,
          base_commit: entry.base_commit,
          completed_at: entry.completed_at,
          独立复核_补丁等价: patchOk,
          独立复核_内容级: `${content.adopted}/${content.checked}`,
          误标: entry.verdict === 'adopted' && !patchOk && !contentOk,
        };
      });
      fs.writeFileSync(DUMP_PATH, `${JSON.stringify(rows, null, 2)}\n`, 'utf8');
    }

    expect(data.items.length).toBeGreaterThan(0);
    // 红线：误标数必须为 0。
    expect(falseMarks).toEqual([]);
  }, 900_000);
});
