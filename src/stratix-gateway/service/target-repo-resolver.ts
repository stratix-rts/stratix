/**
 * 文件职责：**目标仓解析的共享单源**（@since task_1798687985493_76 · mission_1798616011994_44）。
 *
 * 背景（真机证据三族 · 见任务单「真机证据与用户影响」）：
 *   - `task_1798615901337_31/_33`：显式 `target_repo=world + base_ref=origin/master` 却**物化 server 仓**；
 *   - `task_1798616054113_37/_39`：`wsp_sandbox + target_repo=world` 未命中项目登记 ⇒ **静默回退 server**；
 *   - `task_1798636927069_4 → task_1798646299638_4`：`instance=wsp_world + target_repo=world + continueFromTaskId`
 *     ⇒ World 可达 WIP 却报 `wip_commit_unreachable`（WIP 在 world 仓查，代码却在 server 仓查）。
 *
 * 根因（三条同一条根）：**目标仓这件事没有单一事实源** —— 受理面读了 `workspace.target_repo`，
 *   物化面读的是「活跃实例的项目根」，合并面读的是「主根 / docs 检出」，续 WIP 面读的是「当前派单根」。
 *   四个面各读各的 ⇒ 一条 world 单可以在受理面声明 world、在物化面落进 server、在合并面被并回 master。
 *
 * 本模块给的是**唯一一份解析口**：`(target_repo 声明, 承接 instance) → 一份登记检出`。
 *   - 承接 instance = **已登记的项目 id**（新登记形态：项目 id 就是实例 id；旧形态 wsp_sandbox→stratix）；
 *   - server = 当前服务主仓（`stratix` 项目的登记检出）；
 *   - world  = projectRegistry 里该 instance 对应的项目检出（**另一份仓**）；
 *   - docs   = 同仓分支线（物化根 = 主仓；合并根另有 docs 检出，见 delivery-merge-node）。
 *
 * 口径（三条硬纪律）：
 *   1. **不得回退 server**：world 实例未登记 / 检出不可用 / 检出就是主仓 ⇒ 结构化拒绝，
 *      点名 instance / target_repo / 路径 —— 绝不「猜一个 server 仓先跑起来」；
 *   2. **判不了 ≠ 判没了**：探针缺席（宿主没挂注册表）时**不猜** —— 返回结构化失败，
 *      由调用方按自己的契约决定拒收还是放行（受理面 fail-closed，合并面另有既有口径）；
 *   3. **零 IO 判据 / IO 只在 loader**：判定语义是纯函数（可注入登记读口与检出探针），
 *      生产实现才碰 fs（判「检出可用」= 目录存在且是 git 仓）。
 *
 * 禁止事项：
 *   1. 不在本模块做 git 动作（不 checkout、不 fetch、不 merge）—— 只判「哪个检出」；
 *   2. 不把 world 的基点解析成 server 的同名 ref（**同 sha / 同名分支在 server 存在时不许误选**）；
 *   3. 不改词表（`TARGET_REPO_VALUES` 的单源在 `src/core/dispatch/target-repo.ts`，本模块只消费）。
 */

import fs from 'fs';
import path from 'path';

import { canonicalRegisteredProjectId, DEFAULT_PROJECT_ID } from '../../app/services/project-data-paths';
import type { TargetRepo } from '../../core/dispatch/target-repo';

/**
 * 结构化失败码 —— 稳定可机读（调用方据此分支，不解析文案）。
 *
 * 逐条的含义（文案在 resolver 里生成，这里只定词表）：
 *   - `target_repo_instance_required`：world 声明但**没给承接 instance**（无从解析检出）；
 *   - `target_repo_instance_unregistered`：承接 instance 在项目注册表里**查不到**（或已归档）；
 *   - `target_repo_checkout_unusable`：登记了，但检出路径**不可用**（不存在 / 不是 git 仓）；
 *   - `target_repo_checkout_mismatch`：登记检出的就是**主仓本身**（= 静默回退 server 的形态）。
 */
export const TARGET_REPO_RESOLUTION_CODES = [
  'target_repo_instance_required',
  'target_repo_instance_unregistered',
  'target_repo_checkout_unusable',
  'target_repo_checkout_mismatch',
] as const;
export type TargetRepoResolutionCode = (typeof TARGET_REPO_RESOLUTION_CODES)[number];

/** 一条项目登记的**最小形状**（本模块只读这三个字段；生产实现直接给注册表条目）。 */
export interface TargetRepoProjectFact {
  readonly projectId: string;
  readonly checkoutPath: string;
  readonly status: string;
}

/** 项目注册表的读口（生产 = `host.projectRegistry`；测试可注入假读口）。 */
export interface TargetRepoRegistryReader {
  list(): readonly TargetRepoProjectFact[];
}

/** 检出可用性探针（缺省实现 = 目录存在且是 git 仓；测试可注入）。 */
export type TargetRepoCheckoutProbe = (checkoutPath: string) => boolean;

/** 解析入参。 */
export interface TargetRepoResolutionRequest {
  /** 派单面声明的目标仓（`server` / `world` / `docs`）。 */
  readonly targetRepo: TargetRepo;
  /** 承接实例 id（world 必填；server / docs 缺省 = 主仓）。 */
  readonly instanceId?: string | null;
  /** 项目注册表读口（缺席 = 判不了 ⇒ 结构化失败，不猜）。 */
  readonly registry?: TargetRepoRegistryReader | null;
  /** 主仓根（server 线的登记检出；缺省 = 由注册表里的 `stratix` 项目给出）。 */
  readonly serverRoot?: string | null;
  /** 检出可用性探针（缺省 = fs 判目录 + git 目录存在）。 */
  readonly probeCheckout?: TargetRepoCheckoutProbe;
}

/** 解析成功。 */
export interface TargetRepoResolutionOk {
  readonly ok: true;
  readonly targetRepo: TargetRepo;
  /** 承接项目 id（server 缺省 = `stratix`；world = 命中的登记项目 id）。 */
  readonly projectId: string;
  /**
   * 派单 worktree 的基址（物化面用它建 worktree；合并面用它选集成根）。
   * world 线恒非空；server / docs 线在主仓根判不出来时为 null（由物化面按活跃实例解析，
   * 既有 server 单行为逐字不变）。
   */
  readonly checkoutPath: string | null;
  readonly instanceId: string | null;
}

/** 解析失败（结构化；`reason` 点名 instance / target_repo / 路径）。 */
export interface TargetRepoResolutionFail {
  readonly ok: false;
  readonly code: TargetRepoResolutionCode;
  readonly reason: string;
  readonly targetRepo: TargetRepo;
  readonly instanceId: string | null;
  readonly projectId: string | null;
  readonly checkoutPath: string | null;
}

export type TargetRepoResolution = TargetRepoResolutionOk | TargetRepoResolutionFail;

/**
 * **world 线的缺省基点**（本地分支 tip）—— 与 docs 线的 `DOCS_LINE_BASE_REF` 同一款口径：
 *   缺省 HEAD 是「检出当前停在哪」，不是「这条线的主线在哪」—— 显式 base_ref 优先，
 *   没给才落这里（基点**在目标检出里**解析，见派单面 base_ref 段）。
 *
 * why 不放 core：core/dispatch/target-repo.ts 是本仓**禁改目录**（本单写域只含
 *   src/stratix-gateway/** 等），docs 线的基点常量在 core、world 线的落在这里 ——
 *   两边各有一份，但**消费方只有一处**（派单面的 base_ref 缺省解析）。
 */
export const WORLD_LINE_BASE_REF = 'master';

/**
 * **world 线的主分支名** —— world 仓的主线（并回落点就在这条分支上）。
 *
 * 与 `WORLD_LINE_BASE_REF` 同值但**不同职责**：那一条是「派单基点钉在哪」，
 * 这一条是「并回落点必须在哪条分支上」（world 检出不在 master 上 ⇒ 不并，不猜意图）——
 * 与 docs 线的 `DOCS_LINE_BRANCH`（基点分支 + 并回落点分支同一条）同一款口径。
 */
export const WORLD_LINE_BRANCH = 'master';

/** 缺省检出探针：目录存在 **且** 是 git 仓（`.git` 文件或目录都算 —— linked worktree 的 .git 是文件）。 */
export const defaultTargetRepoCheckoutProbe: TargetRepoCheckoutProbe = (checkoutPath: string): boolean => {
  try {
    if (!fs.statSync(checkoutPath).isDirectory()) return false;
  } catch {
    return false;
  }
  return fs.existsSync(path.join(checkoutPath, '.git'));
};

/** 两条路径是否同一份检出（归一化后逐字比；跨平台的分隔符差异由 path.resolve 吸收）。 */
function sameCheckout(left: string, right: string): boolean {
  if (left === right) return true;
  try {
    return path.resolve(left) === path.resolve(right);
  } catch {
    return false;
  }
}

/**
 * **两份检出是不是同一份**（对外读口）—— 派单面 / 合并面 / 续 WIP 面共用这一把尺：
 *   「这条单声明的仓」与「登记的检出」必须逐字同一份，否则就是落错仓。
 *
 * why 导出：三条链各自抄一份 `path.resolve` 比对会漂（尾斜杠、符号链接、相对路径），
 *   且「同 sha 不等于同一份检出」这条硬纪律需要一个**单点**可引。
 */
export function sameCheckoutPath(left: string | null | undefined, right: string | null | undefined): boolean {
  if (typeof left !== 'string' || typeof right !== 'string') return false;
  const a = left.trim();
  const b = right.trim();
  if (a.length === 0 || b.length === 0) return false;
  return sameCheckout(a, b);
}

/**
 * 承接 instance → 登记项目条目（**读口口径**：字面优先，其次旧别名显式映射）。
 *
 * why 字面优先：`wsp_world` 这类**显式登记过**的项目 id 必须按本名命中 ——
 *   旧口径把**所有** `wsp_*` 通配映射到 `stratix`（宿主仓）⇒ world 单派进主仓（就是本单要修的事故）。
 * why 只认**显式**映射：旧别名 `wsp_sandbox` / `wsp_demo` 是迁移期的历史形状，
 *   映射表（`canonicalRegisteredProjectId` 的写口口径）只列这两条，不做前缀通配。
 */
export function registeredProjectForInstance(
  registry: TargetRepoRegistryReader | null | undefined,
  instanceId: string | null | undefined,
): TargetRepoProjectFact | null {
  if (!registry || typeof instanceId !== 'string') return null;
  const trimmed = instanceId.trim();
  if (trimmed.length === 0) return null;
  const projects = registry.list();
  // ① 字面命中（新登记形态：项目 id 就是实例 id）。
  const literal = projects.find((item) => item.projectId === trimmed);
  if (literal) return literal;
  // ② 旧别名的**显式**映射（wsp_sandbox / wsp_demo → stratix）；不做前缀通配。
  const canonical = canonicalRegisteredProjectId(trimmed);
  if (canonical === null) return null;
  const mapped = projects.find((item) => item.projectId === canonical);
  return mapped ?? null;
}

/** 主仓根：显式给的 `serverRoot` 优先；否则注册表里 `stratix` 项目的检出；都没有 ⇒ null（判不了）。 */
export function serverCheckoutPath(
  registry: TargetRepoRegistryReader | null | undefined,
  serverRoot?: string | null,
): string | null {
  if (typeof serverRoot === 'string' && serverRoot.trim().length > 0) return serverRoot.trim();
  if (!registry) return null;
  const host = registry.list().find((item) => item.projectId === DEFAULT_PROJECT_ID);
  return host && host.checkoutPath.trim().length > 0 ? host.checkoutPath.trim() : null;
}

/**
 * **目标仓解析的共享单源** —— `(target_repo 声明, 承接 instance) → 一份登记检出`。
 *
 * 失败一律**结构化**（不抛错）：调用方按自己的契约决定拒收 / 降级，
 * 但**任何消费方都不得在失败时回退到 server 仓**（那正是本单要修的静默回退）。
 */
export function resolveTargetRepoCheckout(
  request: TargetRepoResolutionRequest,
): TargetRepoResolution {
  const targetRepo = request.targetRepo;
  const instanceId =
    typeof request.instanceId === 'string' && request.instanceId.trim().length > 0
      ? request.instanceId.trim()
      : null;
  const probe = request.probeCheckout ?? defaultTargetRepoCheckoutProbe;

  // ── server / docs 线：同仓（主仓；docs 只是主仓上的一条长期分支）──
  //   主仓根判不出来时**不判死**（判不了 ≠ 判没了）：物化面本来就按「活跃实例的项目根」解析，
  //   缺省 server 单的既有行为逐字不变。world 线不同 —— 那里「判不出」= 「不许回退主仓」。
  if (targetRepo === 'server' || targetRepo === 'docs') {
    const serverRoot = serverCheckoutPath(request.registry, request.serverRoot);
    // 承接 instance 若**已登记**且主仓根判得出来 ⇒ 它的检出必须就是主仓 ——
    //   否则声明与承接副本矛盾（声明 server 却被派到 world 那本副本 ⇒ 物化落进 world 仓 =
    //   落错仓事故本身）。未登记的 instance 不在此处判死（server 线的既有语义）。
    if (serverRoot !== null && instanceId !== null && request.registry) {
      const project = registeredProjectForInstance(request.registry, instanceId);
      const checkout = project && project.status === 'active' ? project.checkoutPath.trim() : '';
      if (checkout.length > 0 && !sameCheckout(checkout, serverRoot)) {
        return {
          ok: false,
          code: 'target_repo_checkout_mismatch',
          reason:
            `target_repo=${targetRepo}：承接实例「${instanceId}」的项目「${project?.projectId ?? instanceId}」`
            + `登记检出「${checkout}」不是主仓「${serverRoot}」`
            + '（目标类型不匹配：声明与承接副本矛盾）—— 不按声明硬派',
          targetRepo,
          instanceId,
          projectId: project?.projectId ?? null,
          checkoutPath: checkout,
        };
      }
    }
    return { ok: true, targetRepo, projectId: DEFAULT_PROJECT_ID, checkoutPath: serverRoot, instanceId };
  }

  // ── world 线：另一份仓 —— 必须由**承接 instance 的登记检出**给出 ──
  if (instanceId === null) {
    return {
      ok: false,
      code: 'target_repo_instance_required',
      reason:
        'target_repo=world 必须同时给承接 instance（projectRegistry 里登记了 world 项目的那本副本）'
        + ' —— 没给 instance 就无从解析 world 检出，不回退主仓',
      targetRepo,
      instanceId: null,
      projectId: null,
      checkoutPath: null,
    };
  }
  if (!request.registry) {
    return {
      ok: false,
      code: 'target_repo_instance_unregistered',
      reason:
        `target_repo=world：当前宿主没有项目注册表读口（instance=${instanceId}）`
        + ' —— 判不出 world 检出，不回退主仓',
      targetRepo,
      instanceId,
      projectId: null,
      checkoutPath: null,
    };
  }
  const project = registeredProjectForInstance(request.registry, instanceId);
  if (project === null) {
    return {
      ok: false,
      code: 'target_repo_instance_unregistered',
      reason:
        `target_repo=world：承接实例「${instanceId}」在项目注册表里查不到`
        + ' —— 该实例没有登记的检出，不回退主仓',
      targetRepo,
      instanceId,
      projectId: null,
      checkoutPath: null,
    };
  }
  if (project.status !== 'active') {
    return {
      ok: false,
      code: 'target_repo_instance_unregistered',
      reason:
        `target_repo=world：承接实例「${instanceId}」对应的项目「${project.projectId}」状态是`
        + `「${project.status}」（非 active）—— 不用已归档项目的检出，不回退主仓`,
      targetRepo,
      instanceId,
      projectId: project.projectId,
      checkoutPath: project.checkoutPath,
    };
  }
  const checkoutPath = project.checkoutPath.trim();
  if (checkoutPath.length === 0 || !probe(checkoutPath)) {
    return {
      ok: false,
      code: 'target_repo_checkout_unusable',
      reason:
        `target_repo=world：承接实例「${instanceId}」的项目「${project.projectId}」登记检出不可用`
        + `（路径「${checkoutPath || '(空)'}」不存在或不是 git 仓）—— 不回退主仓`,
      targetRepo,
      instanceId,
      projectId: project.projectId,
      checkoutPath: checkoutPath.length > 0 ? checkoutPath : null,
    };
  }
  // 「类型不匹配」：登记检出的就是主仓本身 —— 这正是「静默回退 server」的形态（world 单落进主仓）。
  const serverRoot = serverCheckoutPath(request.registry, request.serverRoot);
  if (serverRoot !== null && sameCheckout(checkoutPath, serverRoot)) {
    return {
      ok: false,
      code: 'target_repo_checkout_mismatch',
      reason:
        `target_repo=world：承接实例「${instanceId}」的登记检出「${checkoutPath}」就是主仓本身`
        + '（目标类型不匹配：world 单不能物化在主仓里）—— 不回退主仓',
      targetRepo,
      instanceId,
      projectId: project.projectId,
      checkoutPath,
    };
  }
  return { ok: true, targetRepo, projectId: project.projectId, checkoutPath, instanceId };
}

/**
 * **按承接 instance 解析「目标仓 + 登记检出」**（合并面 / 血统面 / 续 WIP 面的**唯一**读口）。
 *
 * why 需要这条读口：任务行上**持久化**的是承接 instance（`character_tasks.instance_id`），
 *   显式 `target_repo` 声明没有落进任务记录（task-engine 的 `TaskWorkspaceSpec` 禁改）——
 *   所以下游面（合并 / 续 WIP / 交付读面）能拿到的**持久化事实**就是 instance
 *   ⇒ 由它 + 项目注册表反推目标仓与那份登记检出。
 *
 * 判定口径（三条）：
 *   1. instance 查不到登记条目 / 条目不是 active ⇒ **判不了**（targetRepo=null）——
 *      调用方按「判不了 ≠ 判没了」处置（world 线不许回退主仓 ⇒ 调用方零副作用拒收）；
 *   2. 命中的条目就是**默认项目**（`stratix` = 宿主仓）⇒ targetRepo='server'；
 *   3. 命中的是**另一个项目** ⇒ 它的登记检出就是另一份仓 ⇒ targetRepo='world'。
 *
 * 附一条硬校验：world 的登记检出**就是主仓本身** ⇒ 判不了（targetRepo=null）——
 *   那正是「静默回退 server」的形态，不许当成一条正常的 world 线放行。
 */
export interface TargetRepoInstanceResolution {
  /** 目标仓（null = 判不了）。 */
  readonly targetRepo: TargetRepo | null;
  /** 登记检出（null = 判不了）。 */
  readonly checkoutPath: string | null;
  /** 命中的项目 id（null = 没命中）。 */
  readonly projectId: string | null;
  /** 承接 instance（归一后；null = 没给）。 */
  readonly instanceId: string | null;
}

export function resolveTargetRepoOfInstance(
  registry: TargetRepoRegistryReader | null | undefined,
  instanceId: string | null | undefined,
  serverRoot?: string | null,
): TargetRepoInstanceResolution {
  const normalizedInstance =
    typeof instanceId === 'string' && instanceId.trim().length > 0 ? instanceId.trim() : null;
  if (normalizedInstance === null) {
    return { targetRepo: null, checkoutPath: null, projectId: null, instanceId: null };
  }
  const project = registeredProjectForInstance(registry, normalizedInstance);
  if (project === null || project.status !== 'active') {
    return { targetRepo: null, checkoutPath: null, projectId: project?.projectId ?? null, instanceId: normalizedInstance };
  }
  const checkoutPath = project.checkoutPath.trim();
  if (checkoutPath.length === 0) {
    return { targetRepo: null, checkoutPath: null, projectId: project.projectId, instanceId: normalizedInstance };
  }
  // 默认项目 = 宿主仓（server 线）；其它项目 = 另一份仓（world 线）。
  if (project.projectId === DEFAULT_PROJECT_ID) {
    return { targetRepo: 'server', checkoutPath, projectId: project.projectId, instanceId: normalizedInstance };
  }
  // world 线的登记检出**就是主仓本身** ⇒ 判不了（落错仓的形态，不许当正常 world 放行）。
  const host = serverCheckoutPath(registry, serverRoot);
  if (host !== null && sameCheckout(checkoutPath, host)) {
    return { targetRepo: null, checkoutPath: null, projectId: project.projectId, instanceId: normalizedInstance };
  }
  return { targetRepo: 'world', checkoutPath, projectId: project.projectId, instanceId: normalizedInstance };
}

/**
 * **按承接 instance 反推目标仓**（合并面 / 续 WIP 面的读口）——
 *   登记检出 == 主仓 ⇒ server；登记检出是**另一份仓** ⇒ world；查不到 ⇒ null（判不了）。
 */
export function targetRepoOfInstance(
  registry: TargetRepoRegistryReader | null | undefined,
  instanceId: string | null | undefined,
  serverRoot?: string | null,
): TargetRepo | null {
  return resolveTargetRepoOfInstance(registry, instanceId, serverRoot).targetRepo;
}

/**
 * 按承接 instance 取**登记检出**（合并面的集成根选择用）—— 查不到 ⇒ null（调用方按既有口径处置）。
 */
export function checkoutPathOfInstance(
  registry: TargetRepoRegistryReader | null | undefined,
  instanceId: string | null | undefined,
): string | null {
  return resolveTargetRepoOfInstance(registry, instanceId).checkoutPath;
}
