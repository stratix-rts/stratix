/**
 * 单测：**LPC 素材供应链**（安装脚本 / 元数据链 / 许可署名链）（@since task_213）。
 *
 * 覆盖四件事：
 *   1. **安装脚本的契约** —— 脚本在、钉住了上游 commit、带 gitignore 守卫、
 *      带布局体检、带幂等分支（同一 commit 不重下）；
 *   2. **元数据链自洽** —— 现生成的产物与已安装的产物**逐字节一致**（确定性），
 *      且运行时读的那份就在 `assets/spritesheets/`（旧断裂点 `public/spritesheets/` 不再被写）；
 *   3. **许可与署名真实** —— 许可**逐档**保留（不许统统 CC0）、作者/来源 URL 留档、
 *      署名文件与元数据里的 credits 对得上；
 *   4. **版本可追溯** —— 版本记录里写着精确的上游 commit 与素材体量。
 *
 * ★ 为什么素材缺失时是 skip 而不是 fail：
 *   素材 1.4G，.gitignore 排除 ⇒ 无网络的 CI 上根本没有。
 *   这类测试**不许逼 CI 去下载 1.4G**；但**装了素材的机器上必须真跑**
 *   （skip 会让「素材其实没接上」这件事悄无声息地过去 —— 所以 skip 条件写得很窄：
 *    只看「运行时元数据在不在」，在 ⇒ 一律真跑）。
 */

import { execFileSync, spawnSync } from 'child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join, resolve } from 'path';

const REPO_ROOT = resolve(__dirname, '../..');
const SETUP_SCRIPT = join(REPO_ROOT, 'scripts', 'setup-lpc-assets.sh');
const METADATA_PATH = join(REPO_ROOT, 'assets', 'spritesheets', 'item-metadata.json');
const ATTRIBUTION_PATH = join(REPO_ROOT, 'assets', 'spritesheets', 'ATTRIBUTION.md');
const CREDITS_JSON_PATH = join(REPO_ROOT, 'assets', 'spritesheets', 'credits.json');
const VERSION_RECORD_PATH = join(REPO_ROOT, 'assets', 'spritesheets', 'lpc-assets.json');
const SHEET_DEFINITIONS_DIR = join(REPO_ROOT, 'assets', 'sheet_definitions');

/** 真素材是否已安装（装了 ⇒ 下面所有真素材用例都必须真跑）。 */
const HAS_REAL_ASSETS = existsSync(METADATA_PATH);

/** 上游仓库（本仓素材的唯一来源）。 */
const UPSTREAM_URL = 'https://github.com/LiberatedPixelCup/Universal-LPC-Spritesheet-Character-Generator';

describe('LPC 素材供应链 · 安装脚本契约', () => {
  test('安装脚本存在、可执行', () => {
    expect(existsSync(SETUP_SCRIPT)).toBe(true);
    // 头部有 shebang ⇒ 可直接 bash 调用。
    const head = readFileSync(SETUP_SCRIPT, 'utf-8').split('\n')[0];
    expect(head).toContain('#!');
    expect(head).toContain('bash');
  });

  test('脚本钉住了上游仓库与精确 commit（素材可追溯）', () => {
    const source = readFileSync(SETUP_SCRIPT, 'utf-8');
    expect(source).toContain(UPSTREAM_URL);
    // 钉的是一个 40 位的 commit sha（不是分支名 —— 分支会漂）。
    const sha = source.match(/LPC_ASSETS_COMMIT:-([0-9a-f]{40})/);
    expect(sha).not.toBeNull();
  });

  test('脚本有 gitignore 守卫（不许把 1.4G 提交进仓）与布局体检', () => {
    const source = readFileSync(SETUP_SCRIPT, 'utf-8');
    expect(source).toContain('git check-ignore');
    expect(source).toContain('assets/spritesheets/');
    expect(source).toContain('assets/sheet_definitions/');
    // 布局体检：运行时关键样本必须存在（否则装出来的是「另一种布局」的素材）。
    expect(source).toContain('spritesheets/body/bodies/male/walk/light.png');
  });

  test('脚本有幂等分支（同一 commit 复用缓存，不重复下载）', () => {
    const source = readFileSync(SETUP_SCRIPT, 'utf-8');
    expect(source).toContain('复用缓存快照');
    expect(source).toContain('--force');
    // 浅取单个 commit —— 不拉全历史。
    expect(source).toContain('--depth 1');
  });

  test('脚本把元数据与署名生成串在安装流程里（生成一处、读的是同一处）', () => {
    const source = readFileSync(SETUP_SCRIPT, 'utf-8');
    expect(source).toContain('scripts/generate-metadata.ts');
    expect(source).toContain('scripts/generate-lpc-attribution.ts');
  });
});

/**
 * ★ fail closed 的**可执行**验证（task_213 R2 补）。
 *
 * why 不能只靠「读脚本源码找关键字」：
 *   源码里有 `die` / `exit 1` 不等于**真的**会非零退出。
 *   这里直接跑脚本，断言它的**退出码**与**副作用**——
 *   而且三条用例都**不碰网络**（要么在 fetch 之前就退出，要么用的只是本地假仓库）。
 */
describe('LPC 素材供应链 · 安装脚本 fail closed（可执行）', () => {
  /** 跑脚本，拿退出码与输出（不抛 —— 失败退出正是被断言的对象）。 */
  const run = (args: readonly string[]): { code: number; out: string } => {
    const result = spawnSync('bash', [SETUP_SCRIPT, ...args], {
      cwd: REPO_ROOT,
      encoding: 'utf-8',
      timeout: 60000,
    });
    return { code: result.status ?? -1, out: `${result.stdout ?? ''}${result.stderr ?? ''}` };
  };

  test('未知参数 ⇒ 非零退出（不猜、不吞）', () => {
    const { code } = run(['--no-such-flag']);
    expect(code).not.toBe(0);
  });

  test('缓存目录非空且不是 git 仓库 ⇒ 拒绝清空、**保留用户数据**、非零退出', () => {
    const dir = mkdtempSync(join(tmpdir(), 'lpc-cache-guard-'));
    try {
      const precious = join(dir, 'do-not-delete.txt');
      writeFileSync(precious, '这是用户的数据，不是缓存\n');

      const { code, out } = run(['--cache-dir', dir]);

      // 非零退出（fail closed）。
      expect(code).not.toBe(0);
      expect(out).toContain('缓存目录非空');
      // ★ 最要紧的一条：用户的文件**还在**。
      //   （R1 的实现是裸 rm -rf ⇒ 这一条会挂 —— 误指到 ~/Documents 就是一场事故。）
      expect(existsSync(precious)).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('上游快照布局对不上 ⇒ 非零退出（不装出坏素材），且不碰网络', () => {
    // 造一个**本地假上游**：是个 git 仓库、HEAD 可解析，但**没有** spritesheets/。
    const dir = mkdtempSync(join(tmpdir(), 'lpc-layout-guard-'));
    try {
      execFileSync('git', ['init', '-q', dir], { stdio: 'pipe' });
      execFileSync('git', ['-C', dir, 'config', 'user.email', 'test@example.com'], { stdio: 'pipe' });
      execFileSync('git', ['-C', dir, 'config', 'user.name', 'test'], { stdio: 'pipe' });
      writeFileSync(join(dir, 'README.md'), 'not an LPC asset repo\n');
      execFileSync('git', ['-C', dir, 'add', '.'], { stdio: 'pipe' });
      execFileSync('git', ['-C', dir, 'commit', '-q', '-m', 'empty'], { stdio: 'pipe' });
      const sha = execFileSync('git', ['-C', dir, 'rev-parse', 'HEAD'], {
        encoding: 'utf-8',
      }).trim();

      // 命中缓存分支（缓存 commit == 要求的 commit）⇒ **不联网**，直接进布局体检。
      const { code, out } = run(['--cache-dir', dir, '--commit', sha]);

      expect(code).not.toBe(0);
      expect(out).toMatch(/spritesheets|sheet_definitions|布局/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

const describeReal = HAS_REAL_ASSETS ? describe : describe.skip;
const skipReason = HAS_REAL_ASSETS
  ? ''
  : '（素材未安装：跑 bash scripts/setup-lpc-assets.sh 装上真素材后再跑）';

describeReal(`LPC 素材供应链 · 真素材 ${skipReason}`, () => {
  test('运行时读的那份元数据就在 assets/spritesheets/（vite publicDir 口径）', () => {
    expect(existsSync(METADATA_PATH)).toBe(true);
    // 旧断裂点：生成脚本曾写到 public/spritesheets/，而运行时读 assets/spritesheets/。
    expect(existsSync(join(REPO_ROOT, 'public', 'spritesheets'))).toBe(false);
    // 分类树与元数据同源同目录。
    expect(existsSync(join(REPO_ROOT, 'assets', 'spritesheets', 'category-tree.json'))).toBe(true);
  });

  test('元数据生成是确定性的：现生成与已安装的产物逐字节一致', () => {
    const outDir = mkdtempSync(join(tmpdir(), 'lpc-metadata-'));
    try {
      execFileSync(
        join(REPO_ROOT, 'node_modules', '.bin', 'tsx'),
        [
          join(REPO_ROOT, 'scripts', 'generate-metadata.ts'),
          '--sheet-definitions',
          SHEET_DEFINITIONS_DIR,
          '--out-dir',
          outDir,
        ],
        { cwd: REPO_ROOT, stdio: 'pipe' },
      );

      const fresh = readFileSync(join(outDir, 'item-metadata.json'), 'utf-8');
      const installed = readFileSync(METADATA_PATH, 'utf-8');
      expect(fresh).toBe(installed);

      const freshTree = readFileSync(join(outDir, 'category-tree.json'), 'utf-8');
      const installedTree = readFileSync(
        join(REPO_ROOT, 'assets', 'spritesheets', 'category-tree.json'),
        'utf-8',
      );
      expect(freshTree).toBe(installedTree);
    } finally {
      rmSync(outDir, { recursive: true, force: true });
    }
  }, 60000);

  test('元数据字段齐全（运行时 PartMetadata 的形状）', () => {
    const metadata = JSON.parse(readFileSync(METADATA_PATH, 'utf-8')) as Record<
      string,
      {
        itemId: string;
        name: string;
        typeName: string;
        variants: string[];
        required: string[];
        layers: Record<string, Record<string, unknown>>;
        credits: { authors: string[]; licenses: string[] }[];
      }
    >;

    const entries = Object.entries(metadata);
    expect(entries.length).toBeGreaterThan(500);

    for (const [itemId, item] of entries) {
      expect(item.itemId).toBe(itemId);
      expect(typeof item.name).toBe('string');
      expect(typeof item.typeName).toBe('string');
      expect(Array.isArray(item.variants)).toBe(true);
      expect(Array.isArray(item.required)).toBe(true);
      expect(Object.keys(item.layers).length).toBeGreaterThan(0);
    }

    // 运行时关键条目（品牌预设引用的那些）必须齐全。
    for (const key of [
      'body',
      'shadow',
      'eye_color',
      'hair_parted',
      'heads_human_male',
      'head_ears_medium',
      'head_nose_straight',
      'torso_clothes_longsleeve2_cardigan',
      'legs_pants',
      'feet_shoes_revised',
    ]) {
      expect(metadata[key]).toBeDefined();
    }
  });

  test('许可逐档保留（不是统统 CC0），作者与来源 URL 留档', () => {
    const metadata = JSON.parse(readFileSync(METADATA_PATH, 'utf-8')) as Record<
      string,
      { credits: { authors: string[]; licenses: string[]; urls?: string[] }[] }
    >;

    const licenses = new Set<string>();
    let credited = 0;
    for (const item of Object.values(metadata)) {
      for (const credit of item.credits ?? []) {
        credited += 1;
        expect(credit.authors.length).toBeGreaterThan(0);
        expect(credit.licenses.length).toBeGreaterThan(0);
        credit.licenses.forEach((license) => licenses.add(license));
      }
    }

    expect(credited).toBeGreaterThan(500);
    // 上游现实：多档许可并存（OGA-BY / GPL / CC-BY-SA / CC0 …）。
    expect(licenses.size).toBeGreaterThanOrEqual(5);
    expect(licenses.has('CC0')).toBe(true);
    expect(licenses.has('CC-BY-SA 3.0')).toBe(true);
    expect(licenses.has('GPL 3.0')).toBe(true);
    // 红线：不能只剩 CC0。
    expect([...licenses].every((license) => license === 'CC0')).toBe(false);
  });

  test('署名文件与元数据里的 credits 对得上（不多不少）', () => {
    expect(existsSync(ATTRIBUTION_PATH)).toBe(true);
    expect(existsSync(CREDITS_JSON_PATH)).toBe(true);

    const attribution = readFileSync(ATTRIBUTION_PATH, 'utf-8');
    const credits = JSON.parse(readFileSync(CREDITS_JSON_PATH, 'utf-8')) as {
      upstream: { url: string; commit: string };
      creditedItems: number;
      licenses: { raw: string; entries: number }[];
      authors: { author: string }[];
      items: Record<string, unknown>;
    };

    // 署名文件里写着上游地址与精确 commit。
    expect(attribution).toContain(UPSTREAM_URL);
    expect(attribution).toContain(credits.upstream.commit);

    // 每一档许可都在署名文件里出现（逐档，不是合并成一档）。
    for (const license of credits.licenses) {
      expect(attribution).toContain(license.raw);
    }
    expect(credits.licenses.length).toBeGreaterThanOrEqual(5);

    // 作者名单也逐个在署名文件里。
    for (const author of credits.authors) {
      expect(attribution).toContain(author.author);
    }

    // 条目数与元数据一致（署名不能漏条目）。
    const metadata = JSON.parse(readFileSync(METADATA_PATH, 'utf-8')) as Record<
      string,
      { credits: unknown[] }
    >;
    const creditedItems = Object.values(metadata).filter((item) => (item.credits ?? []).length > 0);
    expect(credits.creditedItems).toBe(creditedItems.length);
    expect(Object.keys(credits.items).length).toBe(creditedItems.length);
  });

  test('版本记录写着精确 commit 与素材体量', () => {
    expect(existsSync(VERSION_RECORD_PATH)).toBe(true);
    const record = JSON.parse(readFileSync(VERSION_RECORD_PATH, 'utf-8')) as {
      upstream: { url: string; commit: string };
      spritesheets: { pngFiles: number; bytes: number };
      sheetDefinitions: { jsonFiles: number };
      runtimePaths: { spritesheetRootUrl: string; metadataUrl: string };
    };

    expect(record.upstream.url).toBe(UPSTREAM_URL);
    expect(record.upstream.commit).toMatch(/^[0-9a-f]{40}$/);
    expect(record.spritesheets.pngFiles).toBeGreaterThan(100000);
    expect(record.spritesheets.bytes).toBeGreaterThan(100 * 1024 * 1024);
    expect(record.sheetDefinitions.jsonFiles).toBeGreaterThan(500);
    // 运行时口径：站点根下的 /spritesheets（vite publicDir: 'assets'）。
    expect(record.runtimePaths.spritesheetRootUrl).toBe('/spritesheets');
    expect(record.runtimePaths.metadataUrl).toBe('/spritesheets/item-metadata.json');
  });

  test('上游的逐图署名表与许可正文随素材一起落到运行时目录', () => {
    expect(existsSync(join(REPO_ROOT, 'assets', 'spritesheets', 'CREDITS.csv'))).toBe(true);
    expect(existsSync(join(REPO_ROOT, 'assets', 'spritesheets', 'UPSTREAM-LICENSE.txt'))).toBe(true);
  });
});
