/**
 * 文件职责：**ply2d 切片条资产的构造与编码**（task_1797584415990_20 spike；不进生产路径）。
 *
 * 做的是哪一段：把 §三十七 色板与形制的体素模型 → ply2d 体素体 → `encodeStrip` 出
 *   **水平切片条 PNG**（适配器与 core 渲染器共用的**同一份资产**）→ 再把这份 PNG 的字节
 *   用 ply2d 自己的 `decodePng` + `decodeStripVolume` 解回体素体（core 路径的输入）。
 *   ⇒ A/B 两侧吃的是同一个 PNG 文件的同一批字节，不是「两份看起来差不多的素材」。
 *
 * 为什么资产在浏览器里现构造而不是入库一张 PNG：
 *   - 切片条是 `encodeStrip` 的产物（ply2d 自带零依赖 PNG 编解码器），现构造 = 走真实管线；
 *   - 体素模型的尺寸/形制是显式参数，改一个数字就重跑，不必回仓库改二进制；
 *   - 入库二进制反而要回答「这份 PNG 是谁产的、什么时候产的」，追溯成本更高。
 *
 * 色板来源：OWNER-REVIEW-2026-12-14.md §三十七（小镇视觉语言定稿 · 7 条）。
 *   色值取 owner 验证载体 `~/Work/stratix-town/town.c` 的 `mat_set(...)` 逐字值
 *   （本仓不引用仓外路径，只把数值抄进下面的常量表，并在每条上注明 town.c 的行号）。
 *
 * 禁止事项：
 *   1. 把这里的模型接到生产渲染路径 —— 本文件只服务 spike 页面；
 *   2. 换掉色板另立一套 —— §三十七 的色板是 owner 拍板事实，数值只抄不改。
 */

import {
  createVolume,
  decodeStripVolume,
  encodeStrip,
  type Color3,
  type RgbaImage,
  type Volume,
} from '../../../../spike/vendor/ply2d/package/dist/index';
import {
  decodePng,
  encodePng,
} from '../../../../spike/vendor/ply2d/package/dist/importers/png';

/** §三十七 色板（数值逐字取自 owner 验证载体 town.c 的 mat_set 行）。 */
export const SPIKE_PALETTE: Readonly<Record<string, Color3>> = Object.freeze({
  /** town.c:60 M_PL1 灰泥墙 */
  plaster: [0xff, 0xe3, 0xac],
  /** town.c:63 M_TIMBER 木构 */
  timber: [0x76, 0x50, 0x35],
  /** town.c:64 M_ROOF_T 红瓦顶 */
  roofRed: [0xdc, 0x62, 0x4b],
  /** town.c:65 M_ROOF_S 蓝瓦顶 */
  roofBlue: [0x52, 0x7f, 0xa4],
  /** town.c:66 M_ROOF_TH 茅草/木檐 */
  roofTrim: [0xe2, 0xb4, 0x45],
  /** town.c:67 M_DOOR 门 */
  door: [0x69, 0x43, 0x26],
  /** town.c:68 M_GLASS 窗玻璃（自发光） */
  glass: [0xff, 0xd9, 0x8a],
  /** town.c:69 M_WOOD 木地板 */
  wood: [0xa8, 0x75, 0x3d],
  /** town.c:71 M_STONE 石基 */
  stone: [0xaa, 0xa3, 0x92],
  /** town.c:72 M_STONED 深石（烟囱） */
  stoneDark: [0x74, 0x6f, 0x64],
  /** town.c:74 M_BARKT 树干 */
  bark: [0x72, 0x50, 0x34],
  /** town.c:75 M_LEAF1 树叶（暗） */
  leafDark: [0x28, 0x6c, 0x3b],
  /** town.c:76 M_LEAF2 树叶（中） */
  leafMid: [0x42, 0x94, 0x45],
  /** town.c:77 M_LEAF3 树叶（亮） */
  leafLight: [0x70, 0xb8, 0x4f],
  /** town.c:94 M_BLS1 花（暗） */
  blossomDark: [0xe5, 0x8c, 0xa8],
  /** town.c:95 M_BLS2 花（中） */
  blossomMid: [0xf3, 0xad, 0xc2],
  /** town.c:96 M_BLS3 花（亮） */
  blossomLight: [0xff, 0xd0, 0xdd],
  /** town.c:104 M_BOARD 书架板 */
  board: [0x4a, 0x38, 0x26],
  /** town.c:103 M_PAPER 书页 */
  paper: [0xf6, 0xef, 0xdd],
});

/** 切片条资产：适配器（Phaser spritesheet）与 core 渲染器（体素体）共用的同一份来源。 */
export interface SpikeStripAsset {
  /** 资产名（同时是 Phaser 纹理键与 manifest 里的 name）。 */
  readonly name: string;
  /** 构造出来的原始体素体（用于「编码前」核对占用量）。 */
  readonly source: Volume;
  /** 从 PNG 字节解回来的体素体 —— core 渲染路径的输入。 */
  readonly decoded: Volume;
  /** 切片条 PNG 的字节（两边共用的那份资产）。 */
  readonly pngBytes: Uint8Array;
  /** 单帧宽（= 体素体 X 尺寸）。 */
  readonly frameWidth: number;
  /** 单帧高（= 体素体 Y 尺寸）。 */
  readonly frameHeight: number;
  /** 切片数（= 体素体 Z 尺寸）。 */
  readonly slices: number;
  /** 树冠起始层（仅树模型有；其余为 -1）。 */
  readonly crownStartZ: number;
}

/** 把体素体编码成切片条 PNG，再把 PNG 字节解回体素体（保证两侧吃同一份字节）。 */
async function buildStripAsset(
  name: string,
  volume: Volume,
  crownStartZ = -1,
): Promise<SpikeStripAsset> {
  const encoded = encodeStrip(volume, { normals: true, materials: true, emissive: true });
  const pngBytes = await encodePng(encoded.slices);

  // ★ 关键一步：core 路径不直接吃内存里的体素体，而是把 **PNG 字节** 解回体素体。
  //   于是「适配器读的 PNG」与「core 读的 PNG」在字节层面是同一份资产。
  const decodedImage: RgbaImage = await decodePng(pngBytes);
  const decoded = decodeStripVolume(
    decodedImage,
    {
      name,
      w: volume.w,
      l: volume.l,
      h: volume.h,
      pivot: volume.pivot,
      offset: volume.offset,
    },
    { normals: null },
  );

  return {
    name,
    source: volume,
    decoded,
    pngBytes,
    frameWidth: volume.w,
    frameHeight: volume.l,
    slices: volume.h,
    crownStartZ,
  };
}

/**
 * 六设施之一「图书馆」（§三十七.2 research→图书馆）的体素模型。
 *
 * 形制：石基 + 灰泥墙 + 木构（转角柱 / 腰线）+ 红瓦坡顶 + 深石烟囱 + 门 + 亮窗 + 室内书架。
 * 尺寸：28×28 占地、20 层高 ⇒ 切片条 20 帧、单帧 28×28 像素。
 */
export function buildLibraryVolume(): Volume {
  const W = 28;
  const L = 28;
  const H = 20;
  const v = createVolume(W, L, H, { name: 'spike-library' });
  const P = SPIKE_PALETTE;

  // 石基
  v.fillBox(0, 0, 0, W - 1, L - 1, 0, P.stone);
  // 木地板（室内）
  v.fillBox(1, 1, 1, W - 2, L - 2, 1, P.wood);

  // 墙体（1..10 层的空心墙圈）
  for (let z = 2; z <= 10; z += 1) {
    for (let x = 0; x < W; x += 1) {
      v.set(x, 0, z, P.plaster);
      v.set(x, L - 1, z, P.plaster);
    }
    for (let y = 0; y < L; y += 1) {
      v.set(0, y, z, P.plaster);
      v.set(W - 1, y, z, P.plaster);
    }
  }
  // 转角木柱
  for (let z = 1; z <= 10; z += 1) {
    v.set(0, 0, z, P.timber);
    v.set(W - 1, 0, z, P.timber);
    v.set(0, L - 1, z, P.timber);
    v.set(W - 1, L - 1, z, P.timber);
  }
  // 腰线（z=6 木箍）
  for (let x = 0; x < W; x += 1) {
    v.set(x, 0, 6, P.timber);
    v.set(x, L - 1, 6, P.timber);
  }
  for (let y = 0; y < L; y += 1) {
    v.set(0, y, 6, P.timber);
    v.set(W - 1, y, 6, P.timber);
  }

  // 门（南面 y=0，z=2..6）
  v.fillBox(11, 0, 2, 15, 0, 6, P.door);
  // 门框
  v.set(10, 0, 2, P.timber);
  v.set(16, 0, 2, P.timber);
  v.fillBox(10, 0, 7, 16, 0, 7, P.timber);

  // 亮窗（南面两侧 + 东西两面）
  v.fillBox(3, 0, 4, 6, 0, 6, P.glass);
  v.fillBox(20, 0, 4, 23, 0, 6, P.glass);
  v.fillBox(W - 1, 6, 4, W - 1, 10, 6, P.glass);
  v.fillBox(0, 16, 4, 0, 20, 6, P.glass);
  // 窗框（上下木条）
  v.fillBox(3, 0, 7, 6, 0, 7, P.timber);
  v.fillBox(20, 0, 7, 23, 0, 7, P.timber);

  // 室内书架（§三十七.3 的身份道具：书堆）—— 俯视看被屋顶盖住，斜视（core pitch>0）可见
  v.fillBox(4, 4, 2, 8, 4, 4, P.board);
  v.fillBox(4, 4, 5, 8, 4, 5, P.paper);
  v.fillBox(17, 18, 2, 21, 18, 3, P.board);

  // 屋顶：z=11 木檐一圈 + z=12..17 逐层内收的红瓦坡顶
  for (let x = 0; x < W; x += 1) {
    v.set(x, 0, 11, P.roofTrim);
    v.set(x, L - 1, 11, P.roofTrim);
  }
  for (let y = 0; y < L; y += 1) {
    v.set(0, y, 11, P.roofTrim);
    v.set(W - 1, y, 11, P.roofTrim);
  }
  for (let z = 12; z <= 17; z += 1) {
    const inset = z - 11;
    v.fillBox(inset, inset, z, W - 1 - inset, L - 1 - inset, z, P.roofRed);
  }
  // 烟囱
  v.fillBox(4, 4, 18, 6, 6, 19, P.stoneDark);

  return v.build({ normals: true });
}

/**
 * 室外树的体素模型（§三十七.7 的遮挡对象）。
 *
 * 树干（半径 2 的圆柱）+ 树冠（半径 8 的球冠，三档叶色按高度分层）+ 几团粉色花。
 * 尺寸：24×24 占地、24 层高；树冠从 z=7 起 ⇒ 切片条前 7 层是树干、后 17 层是树冠。
 */
export function buildTreeVolume(): { volume: Volume; crownStartZ: number } {
  const W = 24;
  const L = 24;
  const H = 24;
  const v = createVolume(W, L, H, { name: 'spike-tree' });
  const P = SPIKE_PALETTE;

  // 树干
  v.fillCylinder(12, 12, 0, 11, 2, P.bark);
  // 树冠（三档叶色：越高越亮）
  v.fillSphere(12, 12, 15, 8, P.leafMid);
  v.fillSphere(12, 12, 18, 6, P.leafLight);
  v.fillSphere(12, 12, 12, 6, P.leafDark);
  // 花（粉樱）
  v.fillSphere(6, 12, 17, 2, P.blossomMid);
  v.fillSphere(18, 13, 16, 2, P.blossomLight);
  v.fillSphere(12, 19, 18, 2, P.blossomDark);

  return { volume: v.build({ normals: true }), crownStartZ: 7 };
}

/** 造两份资产：图书馆（描边 A/B 对象）与树（剪影 A/B 对象）。 */
export async function buildSpikeAssets(): Promise<{
  library: SpikeStripAsset;
  tree: SpikeStripAsset;
}> {
  const tree = buildTreeVolume();
  const [library, treeAsset] = await Promise.all([
    buildStripAsset('spike-library', buildLibraryVolume()),
    buildStripAsset('spike-tree', tree.volume, tree.crownStartZ),
  ]);
  return { library, tree: treeAsset };
}
