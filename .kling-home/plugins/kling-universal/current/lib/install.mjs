import {
  accessSync,
  chmodSync,
  constants,
  copyFileSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  renameSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { basename, delimiter, dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PLUGIN_REGIONS, pluginRegionForPackage } from './region.mjs';

const PACKAGE_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const DISTRIBUTION_PACKAGE = JSON.parse(readFileSync(join(PACKAGE_ROOT, 'package.json'), 'utf8'));
const DISTRIBUTION = pluginRegionForPackage(DISTRIBUTION_PACKAGE.name);

export const PACKAGE_NAME = DISTRIBUTION.packageName;
export const PLUGIN_NAME = 'kling-universal';
export const LEGACY_PLUGIN_NAME = 'kling-agent-plugin';
export const PLUGIN_DISPLAY_NAME = DISTRIBUTION.displayName;
export const PLUGIN_BASE_URL = DISTRIBUTION.baseUrl;
export const SKILL_HOST_PATHS = Object.freeze({
  codex: ['.agents', 'skills'],
  claude: ['.claude', 'skills'],
  pi: ['.agents', 'skills'],
  agents: ['.agents', 'skills'],
  cursor: ['.cursor', 'skills'],
  gemini: ['.gemini', 'skills'],
  copilot: ['.copilot', 'skills'],
  vscode: ['.copilot', 'skills'],
  opencode: ['.config', 'opencode', 'skills'],
  qwen: ['.qwen', 'skills'],
  qwenwork: ['.qwenworkcn', 'skills'],
  cline: ['.cline', 'skills'],
  roo: ['.roo', 'skills'],
  windsurf: ['.codeium', 'windsurf', 'skills'],
  devin: ['.config', 'devin', 'skills'],
  amp: ['.config', 'agents', 'skills'],
  goose: ['.agents', 'skills'],
  openhands: ['.agents', 'skills'],
  factory: ['.factory', 'skills'],
  droid: ['.factory', 'skills'],
  kiro: ['.kiro', 'skills'],
  junie: ['.junie', 'skills'],
  letta: ['.letta', 'skills'],
  qoder: ['.qoder', 'skills'],
  qoderwork: ['.qoderwork', 'skills'],
  codebuddy: ['.codebuddy', 'skills'],
  workbuddy: ['.workbuddy', 'skills'],
  'workbuddy-ai': ['.workbuddy-ai', 'skills'],
  kimi: ['.kimi-code', 'skills'],
  'kimi-cli': ['.kimi', 'skills'],
  orca: ['.orca', 'skills'],
  t3code: ['.t3', 'skills'],
  minimax: ['.minimax', 'skills'],
  zcode: ['.zcode', 'skills'],
  mimocode: ['.mimocode', 'skills'],
  antigravity: ['.gemini', 'config', 'skills'],
  commandcode: ['.commandcode', 'skills'],
  trae: ['.trae', 'skills'],
  'trae-cn': ['.trae-cn', 'skills'],
  'trae-cli': ['.traecli', 'skills'],
  vibe: ['.vibe', 'skills'],
  hermes: ['.hermes', 'skills'],
  openclaw: ['.openclaw', 'skills'],
  kilocode: ['.kilocode', 'skills'],
  continue: ['.continue', 'skills'],
  augment: ['.augment', 'skills'],
  iflow: ['.iflow', 'skills'],
  lingma: ['.lingma', 'skills'],
  'codearts-agent': ['.codeartsdoer', 'skills'],
  neovate: ['.neovate', 'skills'],
  astrbot: ['.astrbot', 'data', 'skills'],
  kode: ['.kode', 'skills'],
  'aider-desk': ['.aider-desk', 'skills'],
  cortex: ['.snowflake', 'cortex', 'skills'],
  bob: ['.bob', 'skills'],
  ona: ['.ona', 'skills'],
  codemaker: ['.codemaker', 'skills'],
  adal: ['.adal', 'skills'],
  'inference-sh': ['.inferencesh', 'skills'],
});
export const ALL_SKILL_HOST_PATHS = SKILL_HOST_PATHS;

// Always-installed core Hosts. Other Hosts in SKILL_HOST_PATHS are auto-detected
// and registered automatically whenever their local config directory exists.
export const DEFAULT_SKILL_HOSTS = ['codex', 'claude', 'pi', 'codebuddy', 'workbuddy', 'workbuddy-ai', 'qwenwork', 'openclaw'];
const DEFAULT_SKILL_HOST_SET = new Set(DEFAULT_SKILL_HOSTS);
export const DETECTABLE_SKILL_HOSTS = Object.freeze(
  Object.keys(SKILL_HOST_PATHS).filter((host) => !DEFAULT_SKILL_HOST_SET.has(host)),
);
export const SKILL_NAMES = [
  'kling-ai-plugin',
];
export const LEGACY_SKILL_NAMES = [
  'Kling AI Plugin',
  'kling-universal',
  'kling-universal-generate-image',
  'kling-universal-generate-video',
  'kling-ai',
  'kling-ai-generate-image',
  'kling-ai-generate-video',
];
const WRAPPER_NAME = 'kling-plugin';
const CLI_ALIAS_NAME = 'kling';
// Earlier releases exposed the private wrapper under these names.
const LEGACY_WRAPPER_NAMES = ['kling-ai-plugin', 'kling-ai-plugin.cmd', 'kling', 'kling.cmd'];
const MANAGED_MARKER = 'managed-by: @klingai/plugin-family';
const LEGACY_MANAGED_MARKER = 'managed-by: @klingai/plugin';
const SKILL_MARKER = '.kling-universal';
const LEGACY_SKILL_MARKER = '.kling-agent-plugin';
const MANAGED_PACKAGE_NAMES = new Set(['@klingai/plugin', ...Object.values(PLUGIN_REGIONS).map((region) => region.packageName)]);
const PLUGIN_ENTRIES = [
  '.mcp.json',
  '.claude-plugin',
  '.codex-plugin',
  '.workbuddy-plugin',
  'assets',
  'bin',
  'dist',
  'lib',
  'mcp.json',
  'plugin.json',
  'package.json',
  'README.md',
  'skills',
];

function readJson(path) {
  return JSON.parse(readFileSync(path, 'utf8'));
}

function writeJson(path, value) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);
}

function assertPackageComplete(packageRoot) {
  for (const entry of PLUGIN_ENTRIES) {
    if (!existsSync(join(packageRoot, entry))) {
      throw new Error(`Package is incomplete: missing ${entry}`);
    }
  }
}

function assertManagedWrapperTargets(klingHome) {
  for (const name of [WRAPPER_NAME, `${WRAPPER_NAME}.cmd`]) {
    const wrapper = join(klingHome, 'bin', name);
    const content = existsSync(wrapper) ? readFileSync(wrapper, 'utf8') : '';
    if (content && !isManagedWrapperContent(content)) {
      throw new Error(`Refusing to overwrite an unmanaged executable: ${wrapper}`);
    }
  }
}

export function isManagedWrapperContent(content) {
  return content.split(/\r?\n/).some((line) => {
    const owner = line.trim().replace(/^(?:#|@rem)\s+/i, '');
    return owner === MANAGED_MARKER || owner === LEGACY_MANAGED_MARKER;
  });
}

function pathExists(path) {
  return Boolean(lstatSync(path, { throwIfNoEntry: false }));
}

function removeInstallEntry(path) {
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (!stat) return;
  if (!stat.isSymbolicLink()) {
    rmSync(path, { recursive: true, force: true });
    return;
  }
  try {
    unlinkSync(path);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
}

export function isManagedSkill(destination, pluginRoot) {
  const stat = lstatSync(destination, { throwIfNoEntry: false });
  if (stat?.isSymbolicLink()) {
    if (!pluginRoot) return false;
    const target = resolve(dirname(destination), readlinkSync(destination));
    const name = basename(destination);
    const oldRoot = join(dirname(dirname(pluginRoot)), LEGACY_PLUGIN_NAME, 'current');
    return target === join(pluginRoot, 'skills', name)
      || (basename(dirname(pluginRoot)) === PLUGIN_NAME && target === join(oldRoot, 'skills', name));
  }
  if (!stat?.isDirectory()) return false;
  const marker = [SKILL_MARKER, LEGACY_SKILL_MARKER]
    .map((name) => join(destination, name))
    .find((path) => lstatSync(path, { throwIfNoEntry: false })?.isFile());
  if (!marker) return false;
  const content = readFileSync(marker, 'utf8');
  try {
    return MANAGED_PACKAGE_NAMES.has(JSON.parse(content).managedBy);
  } catch {
    const owner = content.trim().replace(/^#\s*/, '');
    return owner === MANAGED_MARKER || owner === LEGACY_MANAGED_MARKER;
  }
}

function replaceDirectory(source, destination) {
  const parent = dirname(destination);
  const next = join(parent, `.next-${process.pid}`);
  const previous = join(parent, `.previous-${process.pid}`);
  mkdirSync(parent, { recursive: true });
  removeInstallEntry(next);
  removeInstallEntry(previous);
  cpSync(source, next, { recursive: true });
  if (pathExists(destination)) renameSync(destination, previous);
  renameSync(next, destination);
  removeInstallEntry(previous);
}

function copyPluginPackage(sourceRoot, destination) {
  const staging = join(dirname(destination), `.plugin-${process.pid}`);
  const portableRuntime = join(sourceRoot, 'skills', SKILL_NAMES[0], 'dist');
  rmSync(staging, { recursive: true, force: true });
  mkdirSync(staging, { recursive: true });
  try {
    for (const entry of PLUGIN_ENTRIES) {
      const source = join(sourceRoot, entry);
      if (!existsSync(source)) throw new Error(`Package is incomplete: missing ${entry}`);
      cpSync(source, join(staging, entry), { recursive: true, filter: (path) => path !== portableRuntime });
    }
    // The npm package only needs one bundle. A Host may copy its installed
    // Skill to an isolated runtime, so that Skill needs a standalone entry.
    const skillDist = join(staging, 'skills', SKILL_NAMES[0], 'dist');
    mkdirSync(skillDist, { recursive: true });
    copyFileSync(join(staging, 'dist', 'cli.js'), join(skillDist, 'cli.mjs'));
    replaceDirectory(staging, destination);
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
}

function shellQuote(value) {
  return `'${value.replaceAll("'", `'\\''`)}'`;
}

function writeCliWrappers(klingHome, cliPath) {
  const binDir = join(klingHome, 'bin');
  mkdirSync(binDir, { recursive: true });
  for (const { name, target } of [{ name: WRAPPER_NAME, target: cliPath }]) {
    const wrapper = join(binDir, name);
    const content = [
      '#!/bin/sh',
      `# ${MANAGED_MARKER}`,
      `exec node ${shellQuote(target)} "$@"`,
      '',
    ].join('\n');
    writeFileSync(wrapper, content);
    chmodSync(wrapper, 0o755);
    writeFileSync(
      `${wrapper}.cmd`,
      `@REM ${MANAGED_MARKER}\r\n@node "${target.replaceAll('"', '""')}" %*\r\n`,
    );
  }
  for (const name of LEGACY_WRAPPER_NAMES) {
    const old = join(binDir, name);
    if (existsSync(old) && isManagedWrapperContent(readFileSync(old, 'utf8'))) rmSync(old);
  }
  return join(binDir, WRAPPER_NAME);
}

// Make `kling-plugin` runnable from a terminal without editing shell profiles:
// link it into a writable directory that is already on PATH. Never overwrite a
// command this package does not own; callers print a PATH hint when no link fits.
export function exposeCommand(wrapper, options = {}) {
  const userHome = resolve(options.userHome ?? homedir());
  const pathDirs = (options.pathEnv ?? process.env.PATH ?? '').split(delimiter).filter(Boolean).map((dir) => resolve(dir));
  const wrapperDir = resolve(dirname(wrapper));
  if (pathDirs.includes(wrapperDir)) return { status: 'on-path', path: wrapper };
  const preferred = (options.preferredDirs ?? [join(userHome, '.local', 'bin')]).map((dir) => resolve(dir));
  const candidates = [...preferred.filter((dir) => pathDirs.includes(dir)), ...pathDirs.filter((dir) => dir.startsWith(`${userHome}${sep}`) && !preferred.includes(dir))];
  const conflicts = [];
  for (const dir of candidates) {
    const link = join(dir, WRAPPER_NAME);
    try {
      accessSync(dir, constants.W_OK);
      const stat = lstatSync(link, { throwIfNoEntry: false });
      if (stat) {
        const ours = stat.isSymbolicLink() && resolve(dir, readlinkSync(link)) === resolve(wrapper);
        if (ours) return { status: 'linked', path: link };
        conflicts.push(link);
        continue;
      }
      symlinkSync(wrapper, link);
      return { status: 'linked', path: link };
    } catch { /* try the next PATH directory */ }
  }
  return conflicts.length > 0
    ? { status: 'conflict', path: conflicts[0], reason: `${conflicts[0]} is not managed by this package` }
    : { status: 'not-on-path', path: wrapper };
}

// Optionally expose `kling` as a convenience alias to `kling-plugin` ONLY when
// no other `kling` executable exists anywhere on PATH (so standalone @klingai/cli-*
// or any user-managed `kling` binary is never overwritten or shadowed).
export function exposeCliAlias(wrapper, options = {}) {
  const userHome = resolve(options.userHome ?? homedir());
  const pathDirs = (options.pathEnv ?? process.env.PATH ?? '').split(delimiter).filter(Boolean).map((dir) => resolve(dir));
  const resolvedWrapper = resolve(wrapper);
  for (const dir of pathDirs) {
    const existing = join(dir, CLI_ALIAS_NAME);
    const stat = lstatSync(existing, { throwIfNoEntry: false });
    if (!stat) continue;
    const ours = stat.isSymbolicLink() && resolve(dir, readlinkSync(existing)) === resolvedWrapper;
    if (ours) return { status: 'linked', path: existing };
    return { status: 'skipped', path: existing, reason: `${existing} already exists on PATH` };
  }
  const preferred = (options.preferredDirs ?? [join(userHome, '.local', 'bin')]).map((dir) => resolve(dir));
  const candidates = [...preferred.filter((dir) => pathDirs.includes(dir)), ...pathDirs.filter((dir) => dir.startsWith(`${userHome}${sep}`) && !preferred.includes(dir))];
  for (const dir of candidates) {
    const link = join(dir, CLI_ALIAS_NAME);
    try {
      accessSync(dir, constants.W_OK);
      symlinkSync(wrapper, link);
      return { status: 'linked', path: link };
    } catch { /* try the next PATH directory */ }
  }
  return { status: 'not-on-path', path: wrapper };
}

export function removeExposedCommand(klingHome, options = {}) {
  const wrapper = resolve(join(klingHome, 'bin', WRAPPER_NAME));
  const removed = [];
  for (const dir of (options.pathEnv ?? process.env.PATH ?? '').split(delimiter).filter(Boolean)) {
    for (const name of [WRAPPER_NAME, CLI_ALIAS_NAME]) {
      const link = join(resolve(dir), name);
      try {
        const stat = lstatSync(link, { throwIfNoEntry: false });
        if (stat?.isSymbolicLink() && resolve(dirname(link), readlinkSync(link)) === wrapper) {
          unlinkSync(link);
          removed.push(link);
        }
      } catch { /* not ours or not removable */ }
    }
  }
  return removed;
}

function skillRootForHost(userHome, host, options = {}) {
  const segments = SKILL_HOST_PATHS[host];
  const configDirectories = {
    claude: process.env.CLAUDE_CONFIG_DIR,
    codebuddy: process.env.CODEBUDDY_CONFIG_DIR,
  };
  const configDirectory = options.userHome === undefined && configDirectories[host];
  return configDirectory ? resolve(configDirectory, 'skills') : join(userHome, ...segments);
}

function unmanagedSkillMessage(destination) {
  return `Refusing to overwrite an unmanaged Skill: ${destination}. `
    + `If you do not need it, move it aside (for example: mv "${destination}" "${destination}.bak") and run the installer again`;
}

export function planLegacySkillCleanup(skillsRoot, pluginRoot, userHome = homedir()) {
  skillsRoot = resolve(skillsRoot);
  const remove = [];
  const preserve = [];
  for (const name of [...LEGACY_SKILL_NAMES, ...SKILL_NAMES]) {
    const path = join(skillsRoot, name);
    if (!pathExists(path)) continue;
    if (!isManagedSkill(path, pluginRoot)) preserve.push(path);
    else if (LEGACY_SKILL_NAMES.includes(name)) remove.push(path);
  }
  const host = ['workbuddy', 'workbuddy-ai'].find((name) => skillsRoot === skillRootForHost(userHome, name));
  let workBuddyOrphanedCaches = [];
  if (host) {
    const cache = join(dirname(skillsRoot), 'plugins', 'cache', 'workbuddy-connector-plugins-official', 'kling-ai-plugin');
    try {
      workBuddyOrphanedCaches = readdirSync(cache, { withFileTypes: true })
        .filter((entry) => entry.isDirectory() && existsSync(join(cache, entry.name, '.orphaned_at')))
        .map((entry) => join(cache, entry.name));
    } catch (error) {
      // WorkBuddy may remove or restrict access to its cache independently.
      if (!['ENOENT', 'ENOTDIR', 'EACCES', 'EPERM'].includes(error.code)) throw error;
    }
  }
  return { remove, preserve, workBuddyOrphanedCaches };
}

function installSkillsAtRoot(skillsRoot, pluginRoot) {
  const version = readJson(join(pluginRoot, 'package.json')).version;
  for (const name of SKILL_NAMES) {
    const destination = join(skillsRoot, name);
    if (pathExists(destination) && !isManagedSkill(destination, pluginRoot)) {
      throw new Error(unmanagedSkillMessage(destination));
    }
  }
  for (const name of SKILL_NAMES) {
    const destination = join(skillsRoot, name);
    const source = join(pluginRoot, 'skills', name);
    replaceDirectory(source, destination);
    writeJson(join(destination, SKILL_MARKER), {
      managedBy: PACKAGE_NAME,
      plugin: PLUGIN_NAME,
      skill: name,
      version,
    });
  }
}

function removeManagedSkills(skillsRoot, pluginRoot) {
  for (const name of [...SKILL_NAMES, ...LEGACY_SKILL_NAMES]) {
    const target = join(skillsRoot, name);
    if (isManagedSkill(target, pluginRoot)) {
      removeInstallEntry(target);
    }
  }
}

// Clean up managed legacy split Skills in active roots and retire obsolete roots
// (such as legacy ~/.codex/skills) that are no longer in the resolved Host set.
export function removeManagedObsoleteSkills(staged) {
  const keepHosts = resolveInstallHosts({ userHome: staged.userHome, ...staged.options });
  const keep = new Set(keepHosts.map((host) => skillRootForHost(staged.userHome, host, staged.options)));
  for (const root of keep) {
    const legacy = planLegacySkillCleanup(root, staged.pluginRoot, staged.userHome);
    for (const path of legacy.remove) removeInstallEntry(path);
  }
  const roots = new Set([...Object.values(SKILL_HOST_PATHS), ['.codex', 'skills']]
    .map((parts) => join(staged.userHome, ...parts)));
  for (const root of roots) {
    if (!keep.has(root)) removeManagedSkills(root, staged.pluginRoot);
  }
}

function skillFilesReady(skillsRoot, name) {
  try {
    const root = join(skillsRoot, name);
    const content = readFileSync(join(root, 'SKILL.md'), 'utf8');
    if (!content.startsWith(`---\nname: ${name}\n`)) return false;
    return [...content.matchAll(/\[[^\]]*\]\(([^)\s]+)\)/g)].every(([, link]) => (
      /^[a-z]+:|^#/.test(link) || existsSync(resolve(root, link.split('#')[0]))
    ));
  } catch {
    return false;
  }
}

function skillInstallChecks(skillsRoot, pluginRoot, version) {
  return !LEGACY_SKILL_NAMES.some((name) => isManagedSkill(join(skillsRoot, name), pluginRoot)) && SKILL_NAMES.every((name) => {
    const destination = join(skillsRoot, name);
    if (!isManagedSkill(destination, pluginRoot) || !skillFilesReady(skillsRoot, name)) return false;
    if (lstatSync(destination).isSymbolicLink()) return true;
    try {
      const marker = readJson(join(destination, SKILL_MARKER));
      return marker.managedBy === PACKAGE_NAME && marker.version === version;
    } catch {
      return false;
    }
  });
}

export function readInstallState(klingHome) {
  const path = join(klingHome, 'plugins', PLUGIN_NAME, 'installations.json');
  if (!existsSync(path)) return { skills: [], npm: [] };
  const state = readJson(path);
  if (state.managedBy !== 'kling-plugin-installer' || !Array.isArray(state.skills) || !Array.isArray(state.npm)) {
    throw new Error(`Invalid install record: ${path}`);
  }
  return state;
}

function writeInstallState(klingHome, state) {
  writeJson(join(klingHome, 'plugins', PLUGIN_NAME, 'installations.json'), {
    managedBy: 'kling-plugin-installer', ...state,
  });
}

export function recordNpmInstallation(packageRoot, options = {}) {
  const userHome = resolve(options.userHome ?? homedir());
  const klingHome = resolve(options.klingHome ?? process.env.KLING_HOME ?? join(userHome, '.kling'));
  const root = resolve(packageRoot);
  if (basename(dirname(dirname(root))) !== 'node_modules') return;
  const manifest = readJson(join(root, 'package.json'));
  if (!MANAGED_PACKAGE_NAMES.has(manifest.name)) return;
  const global = options.global ?? process.env.npm_config_global === 'true';
  const parent = dirname(dirname(dirname(root)));
  const prefix = global && basename(parent) === 'lib' ? dirname(parent) : parent;
  const state = readInstallState(klingHome);
  state.npm = state.npm.filter((item) => item.path !== root);
  state.npm.push({ name: manifest.name, path: root, prefix, global });
  writeInstallState(klingHome, state);
}

export function installSkillDirectory(skillsDir, staged) {
  const skillsRoot = resolve(skillsDir);
  installSkillsAtRoot(skillsRoot, staged.pluginRoot);
  const legacyCleanup = planLegacySkillCleanup(skillsRoot, staged.pluginRoot, staged.userHome);
  for (const path of legacyCleanup.remove) removeInstallEntry(path);
  const state = readInstallState(staged.klingHome);
  state.skills = [...new Set([...state.skills, skillsRoot])];
  writeInstallState(staged.klingHome, state);
  return { status: 'installed', path: skillsRoot, legacyCleanup };
}

export function doctorSkillDirectory(skillsDir, options = {}) {
  const userHome = resolve(options.userHome ?? homedir());
  const klingHome = resolve(options.klingHome ?? process.env.KLING_HOME ?? join(userHome, '.kling'));
  const pluginRoot = join(klingHome, 'plugins', PLUGIN_NAME, 'current');
  const checks = {
    package: existsSync(join(pluginRoot, 'package.json')),
    cli: existsSync(join(pluginRoot, 'dist', 'cli.js')),
    skill: SKILL_NAMES.every((name) => skillFilesReady(join(pluginRoot, 'skills'), name)),
    wrapper: existsSync(join(klingHome, 'bin', WRAPPER_NAME)),
    hostInstall: existsSync(join(pluginRoot, 'package.json'))
      && skillInstallChecks(resolve(skillsDir), pluginRoot, readJson(join(pluginRoot, 'package.json')).version),
  };
  return { ok: Object.values(checks).every(Boolean), pluginRoot, checks };
}

export function uninstallSkillDirectory(skillsDir, options = {}) {
  const userHome = resolve(options.userHome ?? homedir());
  const klingHome = resolve(options.klingHome ?? process.env.KLING_HOME ?? join(userHome, '.kling'));
  const pluginRoot = join(klingHome, 'plugins', PLUGIN_NAME, 'current');
  const skillsRoot = resolve(skillsDir);
  const legacyCleanup = planLegacySkillCleanup(skillsRoot, pluginRoot, userHome);
  removeManagedSkills(skillsRoot, pluginRoot);
  return { status: 'uninstalled', credentialsPreserved: true, legacyCleanup };
}

export function stagePackage(options = {}) {
  const packageRoot = resolve(options.packageRoot ?? PACKAGE_ROOT);
  const userHome = resolve(options.userHome ?? homedir());
  const klingHome = resolve(options.klingHome ?? process.env.KLING_HOME ?? join(userHome, '.kling'));
  const base = join(klingHome, 'plugins', PLUGIN_NAME);
  const pluginRoot = join(base, 'current');

  assertPackageComplete(packageRoot);
  assertManagedWrapperTargets(klingHome);
  copyPluginPackage(packageRoot, pluginRoot);
  const wrapper = writeCliWrappers(klingHome, join(pluginRoot, 'dist', 'cli.js'));
  return { packageRoot, userHome, klingHome, pluginRoot, wrapper, options };
}

function hostConfigExists(userHome, host, options = {}) {
  const skillsRoot = skillRootForHost(userHome, host, options);
  return existsSync(dirname(skillsRoot));
}

export function resolveInstallHosts(options = {}) {
  const userHome = resolve(options.userHome ?? homedir());
  const seen = new Set();
  const unique = [];
  const add = (host) => {
    const key = skillRootForHost(userHome, host, options);
    if (seen.has(key)) return;
    seen.add(key);
    unique.push(host);
  };
  for (const host of DEFAULT_SKILL_HOSTS) add(host);
  for (const host of DETECTABLE_SKILL_HOSTS) {
    if (hostConfigExists(userHome, host, options)) add(host);
  }
  return unique;
}

export function createInstallPlan(hosts, options = {}) {
  const userHome = resolve(options.userHome ?? homedir());
  const klingHome = resolve(options.klingHome ?? process.env.KLING_HOME ?? join(userHome, '.kling'));
  const pluginRoot = join(klingHome, 'plugins', PLUGIN_NAME, 'current');
  return {
    dryRun: true,
    pluginRoot,
    wrappers: [join(klingHome, 'bin', WRAPPER_NAME)],
    hosts: hosts.map((host) => ({
      host,
      mode: 'skills',
      target: skillRootForHost(userHome, host, options),
    })),
  };
}

export function preflightInstallHosts(hosts, options = {}) {
  const userHome = resolve(options.userHome ?? homedir());
  const klingHome = resolve(options.klingHome ?? process.env.KLING_HOME ?? join(userHome, '.kling'));
  const pluginRoot = join(klingHome, 'plugins', PLUGIN_NAME, 'current');
  return hosts.map((host) => {
    const skillsRoot = skillRootForHost(userHome, host, options);
    const conflict = SKILL_NAMES.map((name) => join(skillsRoot, name))
      .find((destination) => pathExists(destination) && !isManagedSkill(destination, pluginRoot));
    if (!conflict) return { host, status: 'ready' };
    const status = host === 'codebuddy' || !DEFAULT_SKILL_HOST_SET.has(host) ? 'skipped' : 'failed';
    return { host, status, reason: unmanagedSkillMessage(conflict) };
  });
}

export function installHost(host, staged) {
  return installSkillDirectory(skillRootForHost(staged.userHome, host, staged.options), staged);
}

export function doctor(host, options = {}) {
  return doctorSkillDirectory(skillRootForHost(resolve(options.userHome ?? homedir()), host, options), options);
}

export function parseArgs(argv) {
  const [input = 'help', ...flags] = argv;
  const command = ['--help', '-h'].includes(input) ? 'help' : input;
  if (!['help', 'install', 'doctor', 'uninstall'].includes(command)) {
    throw new Error(`Unknown command: ${input}`);
  }
  const dryRun = flags.length === 1 && flags[0] === '--dry-run'
    && (command === 'install' || command === 'uninstall');
  if (flags.length && !dryRun) throw new Error(`Unsupported arguments for ${command}: ${flags.join(' ')}`);
  return { command, dryRun };
}

export function packageVersion(packageRoot = PACKAGE_ROOT) {
  return readJson(join(packageRoot, 'package.json')).version;
}

export function displayPath(path) {
  return basename(path) === 'marketplace.json' ? path : resolve(path);
}
