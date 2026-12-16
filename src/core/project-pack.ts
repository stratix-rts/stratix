/**
 * 文件职责：**项目类型包（Project Type Pack）**的数据形状层 —— 类型 + 运行时校验器 + 缺省回落。
 * 输入/输出：类型按 {@link ProjectTypePack}（形状见 INTERACTION-LAYER §I.1）；校验器吃 unknown、
 *   吐 {@link PackValidationResult}（逐条拒收，错误带**字段路径**）；回落函数吐「通用工坊」设施。
 *
 * 依据：reports/design/task-214/concepts/INTERACTION-LAYER.md §I（:583 起）——
 *   硬约束「包只含三样」：① 任务类型词表（KindDef）② 设施配方（FacilityDef）③ 成果查看（ViewerDef）。
 *   **不含流程模板**（管线内容无关）；**不含 personaTemplates**（人设模板归名册模板化单，本单不建该字段）。
 *   设施配方里的 `BuildingRecipe` 按同文档 §H.2（:528-535）在本文件内定义（见 {@link BuildingRecipe}）。
 *
 * 禁止事项：
 *   1. **不接线** —— 本单只做数据形状层：包怎么被选中（`.stratix/pack.json` 等）、怎么投影成建筑，
 *      都是后续单的事；本文件不被任何 runtime / world / hud / gateway 引用。
 *   2. **绝不从 prompt 猜任务类型** —— kind 缺失 / 不在词表 / 整包缺失，一律落「通用工坊」（§I 缺省口径）。
 *   3. **不预置工序顺序** —— 工序链自下而上由 dependsOn 投影（UBIQUITOUS-LANGUAGE.md:129「依赖投影」），
 *      包里的 `order` 只是**街区内槽位序**（设施在街区里的排布），不是工序先后。
 *   4. 不依赖 task-engine / app / world 任何模块 —— 本文件是零依赖纯数据 + 纯函数。
 */

/* ============================================================================
 * 一、形状（§I.1）
 * ========================================================================== */

/**
 * 建筑层名 —— 六层，配方必须逐层给全。
 *
 * why 名字带 `Pack` 前缀：§H.2 里这层叫 `BuildingLayer`，但该名已被 world 层占用
 *   （`src/world/objects/building-layer.ts:222` 是同名**类**，`building-part-registry.ts:133`
 *   占着同名常量）。core 是被依赖方、不得反向依赖 world（src/core/README.md「Forbidden」），
 *   两边各写一份同名契约又违反 LAW-5「契约单一事实源」（`src/architecture/law-scanner.ts:597`）——
 *   所以本文件用带前缀的名字，**形状**照 §H.2 不变。
 */
export const PACK_BUILDING_LAYERS = ['base', 'wall', 'opening', 'roof', 'dress', 'state'] as const;

/** 建筑层名。 */
export type PackBuildingLayer = (typeof PACK_BUILDING_LAYERS)[number];

/** 一层要用的素材（§H.2 `LayerPick`）：`itemId` 空串 = 该层无素材（占位用）。 */
export interface LayerPick {
  readonly itemId: string;
  readonly variant: string;
}

/**
 * 设施配方（§H.2 `BuildingRecipe`）—— 一栋楼的**外观**怎么拼。
 *
 * why 在本文件内定义而不去 import world 层：core 是被依赖方，禁止反向依赖 `src/world/`
 *   （src/core/README.md「Forbidden」铁律）；且本单不接线，配方只是**数据形状**。
 */
export interface BuildingRecipe {
  readonly packId: string;
  readonly facilityId: string;
  readonly layers: Readonly<Record<PackBuildingLayer, LayerPick>>;
  readonly anchor: {
    readonly doorX: number;
    readonly roofY: number;
    readonly signX: number;
    readonly signY: number;
  };
  /** 占地边长（px）—— **恒 48**（沿用 `BUILDING_SIZE`，§H.2）。 */
  readonly footprintPx: 48;
  readonly framePx: {
    readonly w: number;
    readonly h: number;
  };
}

/**
 * ① 任务类型词表的一行（§I.1 `KindDef`）。
 *
 * why `kind` 是裸字符串而不是枚举：词表**由包定义**（开发 / 教学 / 漫剧 / 调研 各带各的），
 *   core 不认识任何一份具体词表。
 */
export interface KindDef {
  readonly kind: string;
  readonly label: string;
  readonly icon?: string;
}

/** ② 设施配方的一行（§I.1 `FacilityDef`）—— 哪种 kind 进哪种楼。 */
export interface FacilityDef {
  readonly id: string;
  readonly label: string;
  /** 哪些 kind 进这栋楼（**必须**指向本包词表内已定义的 kind —— 悬空引用拒收）。 */
  readonly servesKinds: readonly string[];
  /** 街区内槽位序（数值；**不是**工序先后 —— 工序链由 dependsOn 投影）。 */
  readonly order: number;
  readonly recipe: BuildingRecipe;
  /** 一栋楼的工位数（窗位数）—— 缺省 4。 */
  readonly slotCapacity: number;
}

/** 成果查看的打开方式（§I.1 `ViewerDef.open`）—— 封闭集合，不许自造。 */
export const VIEWER_OPEN_MODES = [
  'in-app-html',
  'image-preview',
  'video-preview',
  'report-render',
] as const;

/** 成果查看的打开方式。 */
export type ViewerOpen = (typeof VIEWER_OPEN_MODES)[number];

/** ③ 成果查看的一行（§I.1 `ViewerDef`）—— 成果物怎么打开。 */
export interface ViewerDef {
  readonly id: string;
  readonly label: string;
  /** 认领规则：按 mime 或 ext 匹配；**至少一项非空**。 */
  readonly match: {
    readonly mime?: readonly string[];
    readonly ext?: readonly string[];
  };
  readonly open: ViewerOpen;
  /** 老师 agent 对话入口（教学包用）—— 可选。 */
  readonly withAgentChat?: string;
}

/**
 * 项目类型包（§I.1 `ProjectTypePack`）—— **只含三样**：任务类型词表 / 设施配方 / 成果查看。
 *
 * why 没有 `personaTemplates`：人设模板归名册模板化单（§I 硬约束），本单不建该字段。
 * why 没有流程模板：管线内容与项目类型无关（教学 / 漫剧 / 调研原样走
 *   「任务 → worktree → 改文件 → 评审 → 合并」），工序顺序由 dependsOn 自下而上投影。
 */
export interface ProjectTypePack {
  readonly id: string;
  readonly name: string;
  readonly version: string;
  readonly kinds: readonly KindDef[];
  readonly facilities: readonly FacilityDef[];
  readonly viewers: readonly ViewerDef[];
}

/* ============================================================================
 * 二、校验器（坏包逐条拒收，错误指明字段）
 * ========================================================================== */

/** 校验失败的原因码。 */
export type PackValidationCode =
  /** 值不是对象。 */
  | 'not_an_object'
  /** 必填字段缺失（undefined / null）。 */
  | 'missing_field'
  /** 字符串为空 / 全空白。 */
  | 'empty_string'
  /** 类型不对（该是数组不是数组，该是字符串不是字符串…）。 */
  | 'wrong_type'
  /** 数组为空（本该至少有一项）。 */
  | 'empty_list'
  /** 包内 id 重复。 */
  | 'duplicate_id'
  /** 任务类型词表里 kind 重复。 */
  | 'duplicate_kind'
  /** 悬空引用：指向的 kind 不在本包词表内。 */
  | 'dangling_kind_reference'
  /** 数值不是有限数。 */
  | 'not_finite_number'
  /** 不是正整数。 */
  | 'not_positive_integer'
  /** 枚举值不在封闭集合内。 */
  | 'invalid_enum'
  /** 配方缺某一层。 */
  | 'missing_layer'
  /** 占地边长不是 48。 */
  | 'invalid_footprint';

/** 一条校验错误 —— `path` 指明字段（`facilities[0].servesKinds[1]` 这种）。 */
export interface PackValidationError {
  /** 字段路径（`''` = 整包级）。 */
  readonly path: string;
  readonly code: PackValidationCode;
  /** 人读的一句话，指明字段。 */
  readonly message: string;
}

/** 校验结论：`ok` 为 false 时 `pack` 不给（坏包不半信半疑地放行）。 */
export interface PackValidationResult {
  readonly ok: boolean;
  readonly errors: readonly PackValidationError[];
  /** 校验通过时的包（`ok` 为 false 时缺席）。 */
  readonly pack?: ProjectTypePack;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** 必填非空字符串。 */
function readRequiredString(
  value: unknown,
  path: string,
  errors: PackValidationError[],
): string | undefined {
  if (value === undefined || value === null) {
    errors.push({ path, code: 'missing_field', message: `${path} 必填` });
    return undefined;
  }
  if (typeof value !== 'string') {
    errors.push({ path, code: 'wrong_type', message: `${path} 必须是字符串` });
    return undefined;
  }
  if (value.trim().length === 0) {
    errors.push({ path, code: 'empty_string', message: `${path} 不能为空` });
    return undefined;
  }
  return value;
}

/** 可选字符串：给了就必须是（非空）字符串；没给 = 不给。 */
function readOptionalString(
  value: unknown,
  path: string,
  errors: PackValidationError[],
): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'string') {
    errors.push({ path, code: 'wrong_type', message: `${path} 必须是字符串` });
    return undefined;
  }
  if (value.trim().length === 0) {
    errors.push({ path, code: 'empty_string', message: `${path} 不能为空` });
    return undefined;
  }
  return value;
}

/**
 * 配方里一层的素材名 —— **允许空串**（空串 = 该层无素材，回落设施就是这么占位的）。
 * 与别的字符串字段不同：这里的空串是**有含义的**，不是缺字段。
 */
function readLayerText(
  value: unknown,
  path: string,
  errors: PackValidationError[],
): string | undefined {
  if (value === undefined || value === null) {
    errors.push({ path, code: 'missing_field', message: `${path} 必填` });
    return undefined;
  }
  if (typeof value !== 'string') {
    errors.push({ path, code: 'wrong_type', message: `${path} 必须是字符串` });
    return undefined;
  }
  return value;
}

/** 必填数组（可为空数组，但键必须在）。 */
function readRequiredArray(
  value: unknown,
  path: string,
  errors: PackValidationError[],
): unknown[] | undefined {
  if (value === undefined || value === null) {
    errors.push({ path, code: 'missing_field', message: `${path} 必填` });
    return undefined;
  }
  if (!Array.isArray(value)) {
    errors.push({ path, code: 'wrong_type', message: `${path} 必须是数组` });
    return undefined;
  }
  return value;
}

/** 可选数组：没给 = 空数组（缺省合法，与 slotCapacity 缺省同一口径）。 */
function readOptionalArray(
  value: unknown,
  path: string,
  errors: PackValidationError[],
): unknown[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) {
    errors.push({ path, code: 'wrong_type', message: `${path} 必须是数组` });
    return [];
  }
  return value;
}

/** ① 任务类型词表：非空、kind 唯一、label 必填、icon 可选。 */
function readKinds(raw: unknown, errors: PackValidationError[]): KindDef[] {
  const list = readRequiredArray(raw, 'kinds', errors);
  if (list === undefined) return [];
  if (list.length === 0) {
    errors.push({
      path: 'kinds',
      code: 'empty_list',
      message: 'kinds 不能为空（任务类型词表至少要有一种任务类型）',
    });
    return [];
  }
  const kinds: KindDef[] = [];
  const seen = new Set<string>();
  list.forEach((item, index) => {
    const path = `kinds[${index}]`;
    if (!isRecord(item)) {
      errors.push({ path, code: 'wrong_type', message: `${path} 必须是对象` });
      return;
    }
    const kind = readRequiredString(item.kind, `${path}.kind`, errors);
    const label = readRequiredString(item.label, `${path}.label`, errors);
    const icon = readOptionalString(item.icon, `${path}.icon`, errors);
    if (kind !== undefined) {
      if (seen.has(kind)) {
        errors.push({
          path: `${path}.kind`,
          code: 'duplicate_kind',
          message: `${path}.kind 重复：任务类型词表里 kind「${kind}」出现两次`,
        });
      } else {
        seen.add(kind);
      }
    }
    if (kind === undefined || label === undefined) return;
    kinds.push(icon === undefined ? { kind, label } : { kind, label, icon });
  });
  return kinds;
}

/** 设施配方（§H.2）—— 形状逐项校验；`footprintPx` 恒 48。 */
function readRecipe(raw: unknown, path: string, errors: PackValidationError[]): BuildingRecipe | undefined {
  if (!isRecord(raw)) {
    errors.push({
      path,
      code: raw === undefined || raw === null ? 'missing_field' : 'wrong_type',
      message: `${path} 必须是对象`,
    });
    return undefined;
  }
  const packId = readRequiredString(raw.packId, `${path}.packId`, errors);
  const facilityId = readRequiredString(raw.facilityId, `${path}.facilityId`, errors);

  const layers: Partial<Record<PackBuildingLayer, LayerPick>> = {};
  if (!isRecord(raw.layers)) {
    errors.push({
      path: `${path}.layers`,
      code: raw.layers === undefined || raw.layers === null ? 'missing_field' : 'wrong_type',
      message: `${path}.layers 必须是对象`,
    });
  } else {
    for (const layer of PACK_BUILDING_LAYERS) {
      const pick = raw.layers[layer];
      if (!isRecord(pick)) {
        errors.push({
          path: `${path}.layers.${layer}`,
          code: pick === undefined ? 'missing_layer' : 'wrong_type',
          message: `${path}.layers.${layer} 必须是对象`,
        });
        continue;
      }
      const itemId = readLayerText(pick.itemId, `${path}.layers.${layer}.itemId`, errors);
      const variant = readLayerText(pick.variant, `${path}.layers.${layer}.variant`, errors);
      if (itemId === undefined || variant === undefined) continue;
      layers[layer] = { itemId, variant };
    }
  }

  const anchor = readAnchor(raw.anchor, `${path}.anchor`, errors);

  if (raw.footprintPx !== 48) {
    errors.push({
      path: `${path}.footprintPx`,
      code: 'invalid_footprint',
      message: `${path}.footprintPx 必须恒为 48`,
    });
  }

  const framePx = readFramePx(raw.framePx, `${path}.framePx`, errors);

  if (
    packId === undefined ||
    facilityId === undefined ||
    anchor === undefined ||
    framePx === undefined ||
    !isRecord(raw.layers) ||
    PACK_BUILDING_LAYERS.some((layer) => layers[layer] === undefined)
  ) {
    return undefined;
  }
  return {
    packId,
    facilityId,
    layers: layers as Readonly<Record<PackBuildingLayer, LayerPick>>,
    anchor,
    footprintPx: 48,
    framePx,
  };
}

function readAnchor(
  raw: unknown,
  path: string,
  errors: PackValidationError[],
): BuildingRecipe['anchor'] | undefined {
  if (!isRecord(raw)) {
    errors.push({
      path,
      code: raw === undefined || raw === null ? 'missing_field' : 'wrong_type',
      message: `${path} 必须是对象`,
    });
    return undefined;
  }
  const doorX = readFiniteNumber(raw.doorX, `${path}.doorX`, errors);
  const roofY = readFiniteNumber(raw.roofY, `${path}.roofY`, errors);
  const signX = readFiniteNumber(raw.signX, `${path}.signX`, errors);
  const signY = readFiniteNumber(raw.signY, `${path}.signY`, errors);
  if (doorX === undefined || roofY === undefined || signX === undefined || signY === undefined) {
    return undefined;
  }
  return { doorX, roofY, signX, signY };
}

function readFramePx(
  raw: unknown,
  path: string,
  errors: PackValidationError[],
): BuildingRecipe['framePx'] | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (!isRecord(raw)) {
    errors.push({ path, code: 'wrong_type', message: `${path} 必须是对象` });
    return undefined;
  }
  const w = readFiniteNumber(raw.w, `${path}.w`, errors);
  const h = readFiniteNumber(raw.h, `${path}.h`, errors);
  if (w === undefined || h === undefined) return undefined;
  return { w, h };
}

function readFiniteNumber(
  value: unknown,
  path: string,
  errors: PackValidationError[],
): number | undefined {
  if (value === undefined || value === null) {
    errors.push({ path, code: 'missing_field', message: `${path} 必填` });
    return undefined;
  }
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    errors.push({ path, code: 'not_finite_number', message: `${path} 必须是有限数值` });
    return undefined;
  }
  return value;
}

/** ② 设施配方：id/label 必填、servesKinds 必指本包词表、order 有限数、slotCapacity 正整数（缺省 4）。 */
function readFacilities(
  raw: unknown,
  knownKinds: ReadonlySet<string>,
  errors: PackValidationError[],
): FacilityDef[] {
  const list = readOptionalArray(raw, 'facilities', errors);
  const facilities: FacilityDef[] = [];
  list.forEach((item, index) => {
    const path = `facilities[${index}]`;
    if (!isRecord(item)) {
      errors.push({ path, code: 'wrong_type', message: `${path} 必须是对象` });
      return;
    }
    const id = readRequiredString(item.id, `${path}.id`, errors);
    const label = readRequiredString(item.label, `${path}.label`, errors);

    const servesKinds = readRequiredArray(item.servesKinds, `${path}.servesKinds`, errors);
    const serves: string[] = [];
    if (servesKinds !== undefined) {
      if (servesKinds.length === 0) {
        errors.push({
          path: `${path}.servesKinds`,
          code: 'empty_list',
          message: `${path}.servesKinds 不能为空`,
        });
      }
      servesKinds.forEach((kindItem, kindIndex) => {
        const kindPath = `${path}.servesKinds[${kindIndex}]`;
        const kind = readRequiredString(kindItem, kindPath, errors);
        if (kind === undefined) return;
        if (!knownKinds.has(kind)) {
          errors.push({
            path: kindPath,
            code: 'dangling_kind_reference',
            message: `${kindPath} 指向的 kind「${kind}」不在本包任务类型词表内`,
          });
          return;
        }
        serves.push(kind);
      });
    }

    const order = readFiniteNumber(item.order, `${path}.order`, errors);

    let slotCapacity = DEFAULT_SLOT_CAPACITY;
    if (item.slotCapacity !== undefined && item.slotCapacity !== null) {
      const value = item.slotCapacity;
      if (typeof value !== 'number' || !Number.isInteger(value) || value <= 0) {
        errors.push({
          path: `${path}.slotCapacity`,
          code: typeof value === 'number' ? 'not_positive_integer' : 'wrong_type',
          message: `${path}.slotCapacity 必须是正整数`,
        });
      } else {
        slotCapacity = value;
      }
    }

    const recipe = readRecipe(item.recipe, `${path}.recipe`, errors);

    if (id === undefined || label === undefined || order === undefined || recipe === undefined) return;
    facilities.push({ id, label, servesKinds: serves, order, recipe, slotCapacity });
  });
  return facilities;
}

/** ③ 成果查看：match 至少一项非空、open 限封闭集合、withAgentChat 可选。 */
function readViewers(raw: unknown, errors: PackValidationError[]): ViewerDef[] {
  const list = readOptionalArray(raw, 'viewers', errors);
  const viewers: ViewerDef[] = [];
  list.forEach((item, index) => {
    const path = `viewers[${index}]`;
    if (!isRecord(item)) {
      errors.push({ path, code: 'wrong_type', message: `${path} 必须是对象` });
      return;
    }
    const id = readRequiredString(item.id, `${path}.id`, errors);
    const label = readRequiredString(item.label, `${path}.label`, errors);
    const match = readViewerMatch(item.match, `${path}.match`, errors);
    const open = readViewerOpen(item.open, `${path}.open`, errors);
    const withAgentChat = readOptionalString(item.withAgentChat, `${path}.withAgentChat`, errors);
    if (id === undefined || label === undefined || match === undefined || open === undefined) return;
    viewers.push(
      withAgentChat === undefined
        ? { id, label, match, open }
        : { id, label, match, open, withAgentChat },
    );
  });
  return viewers;
}

function readViewerMatch(
  raw: unknown,
  path: string,
  errors: PackValidationError[],
): ViewerDef['match'] | undefined {
  if (!isRecord(raw)) {
    errors.push({
      path,
      code: raw === undefined || raw === null ? 'missing_field' : 'wrong_type',
      message: `${path} 必须是对象`,
    });
    return undefined;
  }
  const mime = readStringList(raw.mime, `${path}.mime`, errors);
  const ext = readStringList(raw.ext, `${path}.ext`, errors);
  if ((mime === undefined || mime.length === 0) && (ext === undefined || ext.length === 0)) {
    errors.push({
      path,
      code: 'empty_list',
      message: `${path} 的 mime / ext 至少要有一项非空`,
    });
    return undefined;
  }
  const match: { mime?: readonly string[]; ext?: readonly string[] } = {};
  if (mime !== undefined && mime.length > 0) match.mime = mime;
  if (ext !== undefined && ext.length > 0) match.ext = ext;
  return match;
}

function readStringList(
  value: unknown,
  path: string,
  errors: PackValidationError[],
): string[] | undefined {
  if (value === undefined || value === null) return undefined;
  if (!Array.isArray(value)) {
    errors.push({ path, code: 'wrong_type', message: `${path} 必须是数组` });
    return undefined;
  }
  const out: string[] = [];
  value.forEach((item, index) => {
    const itemPath = `${path}[${index}]`;
    const text = readRequiredString(item, itemPath, errors);
    if (text !== undefined) out.push(text);
  });
  return out;
}

function readViewerOpen(
  value: unknown,
  path: string,
  errors: PackValidationError[],
): ViewerOpen | undefined {
  if (value === undefined || value === null) {
    errors.push({ path, code: 'missing_field', message: `${path} 必填` });
    return undefined;
  }
  if (typeof value !== 'string' || !VIEWER_OPEN_MODES.includes(value as ViewerOpen)) {
    errors.push({
      path,
      code: 'invalid_enum',
      message: `${path} 只能是 ${VIEWER_OPEN_MODES.join(' / ')} 之一`,
    });
    return undefined;
  }
  return value as ViewerOpen;
}

/** 全体 id 在包内唯一（设施配方与成果查看两段共用一个 id 空间）。 */
function readUniqueIds(
  facilities: readonly FacilityDef[],
  viewers: readonly ViewerDef[],
  errors: PackValidationError[],
): void {
  const seen = new Map<string, string>();
  const claim = (id: string, path: string): void => {
    const previous = seen.get(id);
    if (previous !== undefined) {
      errors.push({
        path,
        code: 'duplicate_id',
        message: `包内 id「${id}」重复（${previous} 与 ${path}）`,
      });
      return;
    }
    seen.set(id, path);
  };
  facilities.forEach((facility, index) => claim(facility.id, `facilities[${index}].id`));
  viewers.forEach((viewer, index) => claim(viewer.id, `viewers[${index}].id`));
}

/**
 * 校验一个项目类型包。
 *
 * 坏包**逐条拒收**：一次把所有问题列出来（不短路），每条错误都带字段路径。
 * 绝不放行「半坏」的包 —— 半坏的包会让读口按猜测补缺，猜出来的东西不可复现。
 */
export function validateProjectTypePack(value: unknown): PackValidationResult {
  const errors: PackValidationError[] = [];
  if (!isRecord(value)) {
    errors.push({ path: '', code: 'not_an_object', message: '项目类型包必须是对象' });
    return { ok: false, errors };
  }
  const id = readRequiredString(value.id, 'id', errors);
  const name = readRequiredString(value.name, 'name', errors);
  const version = readRequiredString(value.version, 'version', errors);
  const kinds = readKinds(value.kinds, errors);
  const knownKinds = new Set(kinds.map((kind) => kind.kind));
  const facilities = readFacilities(value.facilities, knownKinds, errors);
  const viewers = readViewers(value.viewers, errors);
  readUniqueIds(facilities, viewers, errors);

  if (errors.length > 0 || id === undefined || name === undefined || version === undefined) {
    return { ok: false, errors };
  }
  return { ok: true, errors: [], pack: { id, name, version, kinds, facilities, viewers } };
}

/* ============================================================================
 * 三、缺省口径：通用工坊（§I「缺省口径」）
 * ========================================================================== */

/** 一栋楼的工位数缺省值（§I.1 `slotCapacity` 默认 4）。 */
export const DEFAULT_SLOT_CAPACITY = 4;

/** 回落设施的 id。 */
export const FALLBACK_FACILITY_ID = 'general-workshop';

/** 回落设施的名字 —— 「通用工坊」。 */
export const FALLBACK_FACILITY_LABEL = '通用工坊';

/**
 * 回落用的 kind。
 *
 * why 与 task-engine 的 `DEFAULT_TASK_KIND`（`'general'`）同值却不 import：core 数据形状层
 *   不该依赖任务契约包；两侧口径靠本注释对齐（都是「没有专属类型」的意思）。
 */
export const FALLBACK_KIND = 'general';

/** 逐层空素材（占位设施没有美术资源）。 */
function emptyLayers(): Readonly<Record<PackBuildingLayer, LayerPick>> {
  const layers = {} as Record<PackBuildingLayer, LayerPick>;
  for (const layer of PACK_BUILDING_LAYERS) layers[layer] = { itemId: '', variant: '' };
  return layers;
}

/**
 * 每包内置的回落设施 —— 「通用工坊」。
 *
 * why 每包一份而不是全局一份：回落设施的配方里带 `packId`，且不同包的街区布局不同；
 *   「通用工坊」是**这个包**里没有专属设施时的那一栋楼。
 * why 配方是空素材：回落设施是**占位**——没有专属配方可拼时用它，不代表任何美术资产。
 */
export function fallbackFacilityFor(pack: ProjectTypePack): FacilityDef {
  return {
    id: FALLBACK_FACILITY_ID,
    label: FALLBACK_FACILITY_LABEL,
    servesKinds: [],
    order: 0,
    slotCapacity: DEFAULT_SLOT_CAPACITY,
    recipe: {
      packId: pack.id,
      facilityId: FALLBACK_FACILITY_ID,
      layers: emptyLayers(),
      anchor: { doorX: 0, roofY: 0, signX: 0, signY: 0 },
      footprintPx: 48,
      framePx: { w: 64, h: 80 },
    },
  };
}

/**
 * 内置缺省包 —— 只有「通用工坊」一栋楼、一种 kind。
 *
 * why 不预置开发 / 教学 / 漫剧 / 调研四包：那是**内容**（各带各的词表与素材），
 *   不属于本单的数据形状层；本单只保证「包没了也不会炸」。
 */
export function defaultProjectTypePack(): ProjectTypePack {
  const pack: ProjectTypePack = {
    id: FALLBACK_KIND,
    name: FALLBACK_FACILITY_LABEL,
    version: '1',
    kinds: [{ kind: FALLBACK_KIND, label: '通用任务' }],
    facilities: [],
    viewers: [],
  };
  const facility = fallbackFacilityFor(pack);
  return {
    ...pack,
    facilities: [{ ...facility, servesKinds: [FALLBACK_KIND] }],
  };
}

/**
 * 给一个包（或一个坏包 / 没有包）找一份**能用的**包。
 *
 * 坏包 → 内置缺省包；缺省包 → 所有 kind 落「通用工坊」。**不抛**。
 */
export function resolvePackOrDefault(pack: unknown): ProjectTypePack {
  const result = validateProjectTypePack(pack);
  return result.ok && result.pack !== undefined ? result.pack : defaultProjectTypePack();
}

/**
 * 把任务类型落到**设施**上：kind 在词表里且有设施承接 ⇒ 那个设施；
 * kind 没定义 / 不在词表 / 整包缺失 ⇒「通用工坊」。
 *
 * why 绝不从 prompt 猜类型：类型决定设施配方，猜出来的类型不可复现（同一份工作在不同批次
 *   落进不同配方）。没给就是没给 —— 明确落回通用工坊，让读口知道它没有专属配方。
 * why 不抛：回落是**读口**的常规路径，不是异常 —— 缺省任务类型在 task-engine 侧
 *   （`resolveTaskKind`）也是同样的固定回落。
 */
export function resolveKindOrFallback(pack: unknown, kind?: string | null): FacilityDef {
  const resolved = resolvePackOrDefault(pack);
  if (typeof kind === 'string') {
    const trimmed = kind.trim();
    if (trimmed.length > 0 && resolved.kinds.some((def) => def.kind === trimmed)) {
      const candidates = resolved.facilities.filter((facility) =>
        facility.servesKinds.includes(trimmed),
      );
      if (candidates.length > 0) {
        // 多个设施承接同一 kind ⇒ 取街区内槽位序最小者；并列取包内先出现者（确定性）。
        return candidates.reduce((best, current) =>
          current.order < best.order ? current : best,
        );
      }
    }
  }
  return fallbackFacilityFor(resolved);
}

/* ============================================================================
 * 四、成果路由（§I.1 `ViewerDef.open` 四式 —— 成果物怎么打开）
 * ========================================================================== */

/** mime 归一：去参数（`;` 之后那段）、去空白、转小写。 */
function normalizeMime(value: string): string {
  const semi = value.indexOf(';');
  const head = semi >= 0 ? value.slice(0, semi) : value;
  return head.trim().toLowerCase();
}

/** ext 归一：去前导点、去空白、转小写。 */
function normalizeExt(value: string): string {
  return value.trim().replace(/^\.+/, '').toLowerCase();
}

/** 命中通道的认领宽度 —— 该通道列表里**有几条**认领规则（越少越特异）。 */
function claimWidth(list: readonly string[] | undefined): number {
  return list === undefined ? Number.POSITIVE_INFINITY : list.length;
}

/**
 * 成果路由：给定一份包的查看器表 + 成果的 mime / ext ⇒ 命中哪一条 `ViewerDef`。
 *
 * 口径（三层，逐层比较，取更优者）：
 *   1. **通道优先**：mime 通道命中 > 仅 ext 通道命中 —— mime 更精确地描述内容类型。
 *      两个通道独立判断，任一命中即入候选（mime 与 ext 双通道）。
 *   2. **窄认领优先**：同通道多条命中时，取**认领列表更短**的那条（窄的更特异）。
 *      一条 viewer 同时命中两通道时，宽度取两通道列表长度的较小者。
 *   3. **声明序**：仍并列 ⇒ 取 `viewers` 数组里**先出现**的那条（包作者靠声明序表达优先级）。
 *
 * why 要有裁决口径：同一份成果可能被多条 viewer 认领（开发包里 `html` 既被「报告渲染」
 *   又被「应用内 HTML」认领 —— §I.3 ① 原文两边都写）。没有裁决口径，读口就得靠
 *   「碰巧先遍历到谁」——那样同一份成果在不同侧（HUD / Gateway）可能开成两种样子。
 * why 命中不到就返回 undefined（不猜）：没有查看器认领 ⇒ 调用侧自己决定回落（下载 / 外部打开），
 *   路由层不替调用侧发明第五种打开方式。
 */
export function resolveViewer(
  viewers: readonly ViewerDef[],
  mime?: string | null,
  ext?: string | null,
): ViewerDef | undefined {
  const wantMime = typeof mime === 'string' ? normalizeMime(mime) : '';
  const wantExt = typeof ext === 'string' ? normalizeExt(ext) : '';
  if (wantMime === '' && wantExt === '') return undefined;

  let best: { viewer: ViewerDef; channel: number; width: number; index: number } | undefined;
  viewers.forEach((viewer, index) => {
    const mimeHit =
      wantMime !== '' &&
      (viewer.match.mime ?? []).some((item) => normalizeMime(item) === wantMime);
    const extHit =
      wantExt !== '' &&
      (viewer.match.ext ?? []).some((item) => normalizeExt(item) === wantExt);
    if (!mimeHit && !extHit) return;

    const channel = mimeHit ? 0 : 1;
    const width =
      mimeHit && extHit
        ? Math.min(claimWidth(viewer.match.mime), claimWidth(viewer.match.ext))
        : mimeHit
          ? claimWidth(viewer.match.mime)
          : claimWidth(viewer.match.ext);

    if (
      best === undefined ||
      channel < best.channel ||
      (channel === best.channel && width < best.width) ||
      (channel === best.channel && width === best.width && index < best.index)
    ) {
      best = { viewer, channel, width, index };
    }
  });
  return best?.viewer;
}
