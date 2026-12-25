import { spawnSync } from 'node:child_process';
import { existsSync, lstatSync, readFileSync, readlinkSync, rmSync, unlinkSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import {
  ALL_SKILL_HOST_PATHS, LEGACY_PLUGIN_NAME, LEGACY_SKILL_NAMES, PLUGIN_NAME,
  SKILL_NAMES, isManagedSkill, isManagedWrapperContent, planLegacySkillCleanup, readInstallState,
  removeExposedCommand, uninstallSkillDirectory,
} from './install.mjs';
import { PLUGIN_REGIONS } from './region.mjs';

const PACKAGE_NAMES = ['@klingai/plugin', ...Object.values(PLUGIN_REGIONS).map((item) => item.packageName)];

function readJsonFile(path) {
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    throw new Error(`Cannot read JSON configuration: ${path}`);
  }
}

function manifest(path) {
  const file = join(path, 'package.json');
  return existsSync(file) ? readJsonFile(file) : undefined;
}

function npm(args, options) {
  if (options.runNpm) return options.runNpm(args);
  const cli = process.env.npm_execpath && join(dirname(process.env.npm_execpath), 'npm-cli.js');
  return cli && existsSync(cli)
    ? spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8' })
    : spawnSync('npm', args, { encoding: 'utf8' });
}

function nativeHomes(userHome, options) {
  const env = options.userHome === undefined ? process.env : {};
  return {
    codex: resolve(options.codexHome ?? env.CODEX_HOME ?? join(userHome, '.codex')),
    claude: resolve(options.claudeHome ?? env.CLAUDE_CONFIG_DIR ?? join(userHome, '.claude')),
    pi: resolve(options.piHome ?? env.PI_CODING_AGENT_DIR ?? join(userHome, '.pi', 'agent')),
  };
}

function nativeEnvironment(userHome, homes) {
  return { ...process.env, HOME: userHome, CODEX_HOME: homes.codex, CLAUDE_CONFIG_DIR: homes.claude, PI_CODING_AGENT_DIR: homes.pi };
}

function nativeJson(command, args, userHome, homes, options) {
  const result = options.captureNative
    ? options.captureNative(command, args)
    : spawnSync(command, args, { encoding: 'utf8', cwd: options.cwd, env: nativeEnvironment(userHome, homes) });
  if (result.status !== 0) throw new Error(`Cannot inspect ${command} registrations; no shared files were removed`);
  try { return JSON.parse(result.stdout); } catch { throw new Error(`Invalid registration response from ${command}`); }
}

function nativeActions(userHome, homes, pluginRoot, options, verify = false) {
  const actions = [];
  const marketplaces = Object.values(PLUGIN_REGIONS).map((item) => item.marketplaceName);
  const ids = marketplaces.flatMap((marketplace) => [PLUGIN_NAME, LEGACY_PLUGIN_NAME].map((name) => `${name}@${marketplace}`));
  const codexConfig = join(homes.codex, 'config.toml');
  const codex = existsSync(codexConfig) ? readFileSync(codexConfig, 'utf8') : '';
  const codexCache = marketplaces.some((marketplace) => [PLUGIN_NAME, LEGACY_PLUGIN_NAME].some((name) => existsSync(join(homes.codex, 'plugins', 'cache', marketplace, name))));
  if (codexCache || marketplaces.some((name) => codex.includes(name))) {
    const inventory = nativeJson('codex', ['plugin', 'list', '--json'], userHome, homes, options);
    const sources = nativeJson('codex', ['plugin', 'marketplace', 'list', '--json'], userHome, homes, options);
    if (!Array.isArray(inventory.installed) || !Array.isArray(sources.marketplaces)) throw new Error('Cannot verify Codex registration inventory');
    const installed = new Set(inventory.installed.filter((item) => item.installed).map((item) => item.pluginId));
    // Codex itself parses/removes TOML keys, including quoted and dotted forms.
    for (const id of ids) {
      if (installed.has(id) || (!verify && codex.includes(id))) actions.push({ command: 'codex', args: ['plugin', 'remove', id, '--json'] });
    }
    for (const item of sources.marketplaces) {
      if (marketplaces.includes(item.name)) actions.push({ command: 'codex', args: ['plugin', 'marketplace', 'remove', item.name] });
    }
  }
  const claudeSettings = join(homes.claude, 'settings.json');
  const claude = existsSync(claudeSettings) ? readJsonFile(claudeSettings).enabledPlugins ?? {} : {};
  const marketplaceFile = join(homes.claude, 'plugins', 'known_marketplaces.json');
  const claudeMarketplaces = existsSync(marketplaceFile) ? readJsonFile(marketplaceFile) : {};
  const installedFile = join(homes.claude, 'plugins', 'installed_plugins.json');
  const claudeInstalled = existsSync(installedFile) ? readJsonFile(installedFile).plugins ?? {} : {};
  if (ids.some((id) => Object.hasOwn(claude, id) || Object.hasOwn(claudeInstalled, id)) || marketplaces.some((name) => Object.hasOwn(claudeMarketplaces, name))) {
    const inventory = nativeJson('claude', ['plugin', 'list', '--json'], userHome, homes, options);
    if (!Array.isArray(inventory)) throw new Error('Cannot verify Claude registration inventory');
    for (const item of inventory) {
      if (ids.includes(item.id) && (item.scope ?? 'user') === 'user') actions.push({ command: 'claude', args: ['plugin', 'uninstall', item.id, '--scope', 'user'] });
    }
    for (const marketplace of marketplaces) {
      if (Object.hasOwn(claudeMarketplaces, marketplace)) actions.push({ command: 'claude', args: ['plugin', 'marketplace', 'remove', marketplace] });
    }
  }
  const piSettings = join(homes.pi, 'settings.json');
  if (existsSync(piSettings)) {
    const packages = readJsonFile(piSettings).packages ?? [];
    for (const item of packages) {
      const source = typeof item === 'string' ? item : item.source;
      const npmSource = PACKAGE_NAMES.some((name) => source === `npm:${name}` || source?.startsWith(`npm:${name}@`));
      const localSource = typeof source === 'string' && resolve(homes.pi, source.startsWith('~/') ? join(userHome, source.slice(2)) : source) === pluginRoot;
      if (localSource || npmSource) {
        actions.push({ command: 'pi', args: ['remove', localSource ? pluginRoot : source] });
      }
    }
  }
  return actions;
}

function npmLinks(item) {
  const bin = item.global ? (process.platform === 'win32' ? item.prefix : join(item.prefix, 'bin')) : join(item.prefix, 'node_modules', '.bin');
  const entries = [
    [item.name.split('/').at(-1), 'bin/plugin.mjs'], ['kling-agent-plugin', 'bin/plugin.mjs'],
    ['kling-ai-plugin', 'dist/cli.js'], ['kling', 'dist/cli.js'],
  ];
  return entries.flatMap(([name, target]) => {
    const path = join(bin, name);
    return lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink()
      && resolve(dirname(path), readlinkSync(path)) === join(item.path, target) ? [path] : [];
  });
}

const DEPENDENCY_FIELDS = ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies'];
function declared(prefix, name, options, cache = new Map()) {
  if (!cache.has(prefix)) {
    const project = manifest(prefix);
    let projects = [project];
    if (project?.workspaces) {
      const result = npm(['pkg', 'get', ...DEPENDENCY_FIELDS, '--prefix', prefix, '--workspaces', '--include-workspace-root', '--json'], options);
      if (result.status !== 0) throw new Error(`Cannot inspect workspace dependencies: ${prefix}`);
      try { projects = Object.values(JSON.parse(result.stdout)); } catch { throw new Error(`Invalid workspace dependency response: ${prefix}`); }
    }
    cache.set(prefix, new Set(projects.flatMap((item) => DEPENDENCY_FIELDS.flatMap((field) => Object.keys(item?.[field] ?? {})))));
  }
  return cache.get(prefix).has(name);
}

export function createUninstallPlan(options = {}) {
  const userHome = resolve(options.userHome ?? homedir());
  const klingHome = resolve(options.klingHome ?? process.env.KLING_HOME ?? join(userHome, '.kling'));
  const base = join(klingHome, 'plugins', PLUGIN_NAME);
  const pluginRoot = join(base, 'current');
  const state = readInstallState(klingHome);
  if (existsSync(pluginRoot) && !PACKAGE_NAMES.includes(manifest(pluginRoot)?.name)) {
    throw new Error(`Refusing to remove an unmanaged package: ${pluginRoot}`);
  }
  const homes = nativeHomes(userHome, options);
  const skillsRoots = [...new Set([
    ...Object.values(ALL_SKILL_HOST_PATHS).map((parts) => join(userHome, ...parts)),
    join(homes.codex, 'skills'), join(homes.claude, 'skills'), join(homes.pi, 'skills'),
    ...state.skills,
  ])];
  const npmPackages = new Map();
  const declarations = new Map();
  function add(path, global = false, prefix, recordedName) {
    const data = manifest(path);
    if (data && !PACKAGE_NAMES.includes(data.name)) return;
    if (basename(dirname(dirname(path))) !== 'node_modules') return;
    const parent = dirname(dirname(dirname(path)));
    const expectedPrefix = global && basename(parent) === 'lib' ? dirname(parent) : parent;
    if (prefix && resolve(prefix) !== expectedPrefix) throw new Error(`Invalid npm install prefix: ${path}`);
    const name = data?.name ?? recordedName ?? PACKAGE_NAMES.find((name) => path.endsWith(join(...name.split('/'))));
    if (!PACKAGE_NAMES.includes(name)) return;
    const item = { name, path: resolve(path), prefix: expectedPrefix, global };
    const cliName = name.replace('/plugin-', '/cli-');
    const recordedCli = recordedName && !global && cliName !== name
      && manifest(join(expectedPrefix, 'node_modules', ...cliName.split('/')))?.name === cliName;
    if (!data && (global || !declared(expectedPrefix, name, options, declarations)) && npmLinks(item).length === 0 && !recordedCli) return;
    npmPackages.set(resolve(path), item);
  }
  for (const item of state.npm) add(item.path, item.global, item.prefix, item.name);
  // Existing releases did not record npm installs. Find the current project,
  // its ancestors, and npm's active global prefix without scanning user files.
  for (let cwd = resolve(options.cwd ?? process.cwd()); ; cwd = dirname(cwd)) {
    for (const name of PACKAGE_NAMES) add(join(cwd, 'node_modules', ...name.split('/')));
    if (dirname(cwd) === cwd) break;
  }
  const global = npm(['root', '--global'], options);
  if (global.status !== 0 || !global.stdout.trim()) throw new Error('Cannot locate global npm packages; no files were removed');
  for (const name of PACKAGE_NAMES) add(join(global.stdout.trim(), ...name.split('/')), true);
  return {
    userHome, klingHome, base, pluginRoot, skillsRoots, nativeHomes: homes,
    npmPackages: [...npmPackages.values()], nativeActions: nativeActions(userHome, homes, pluginRoot, options),
    preserved: [join(klingHome, '.credentials'), join(klingHome, 'logs')],
  };
}

function hasLegacyCleanup(cleanup) {
  return cleanup.remove.length > 0 || cleanup.preserve.length > 0 || cleanup.workBuddyOrphanedCaches.length > 0;
}

export function uninstallAll(options = {}) {
  const plan = createUninstallPlan(options);
  if (options.dryRun) {
    const legacyCleanup = plan.skillsRoots
      .map((root) => planLegacySkillCleanup(root, plan.pluginRoot, plan.userHome))
      .filter(hasLegacyCleanup);
    return { dryRun: true, ...plan, legacyCleanup };
  }
  for (const action of plan.nativeActions) {
    const result = options.runNative
      ? options.runNative(action.command, action.args)
      : spawnSync(action.command, action.args, { encoding: 'utf8', cwd: options.cwd, env: nativeEnvironment(plan.userHome, plan.nativeHomes) });
    if (result.status !== 0) throw new Error(`Unable to unregister ${action.command}; shared CLI and Skills were preserved`);
  }
  if (plan.nativeActions.length > 0 && nativeActions(plan.userHome, plan.nativeHomes, plan.pluginRoot, options, true).length > 0) {
    throw new Error('Native registrations remain after uninstall; shared CLI and Skills were preserved');
  }
  // npm failures leave the durable installer and all Skills available for retry.
  for (const item of plan.npmPackages) {
    const args = ['uninstall', item.name, '--prefix', item.prefix, '--ignore-scripts', '--no-audit', '--no-fund'];
    args.push(item.global ? '--global' : '--no-global');
    if (!item.global && manifest(item.prefix)?.workspaces) args.push('--workspaces', '--include-workspace-root');
    if (npm(args, options).status !== 0 || PACKAGE_NAMES.includes(manifest(item.path)?.name) || (!item.global && declared(item.prefix, item.name, options))) {
      throw new Error(`npm uninstall failed: ${item.name} at ${item.prefix}; shared CLI and Skills were preserved`);
    }
    for (const path of npmLinks(item)) unlinkSync(path);
    // A manually deleted workspace Plugin can leave its hoisted CLI behind.
    // Let npm retain shared dependencies; never remove a declared standalone CLI.
    const cliName = item.name.replace('/plugin-', '/cli-');
    const cliPath = join(item.prefix, 'node_modules', ...cliName.split('/'));
    if (!item.global && cliName !== item.name && manifest(cliPath)?.name === cliName && !declared(item.prefix, cliName, options)) {
      const result = npm(['uninstall', cliName, '--prefix', item.prefix, '--no-global', '--no-save', '--ignore-scripts', '--no-audit', '--no-fund'], options);
      if (result.status !== 0) throw new Error(`npm CLI dependency cleanup failed at ${item.prefix}; shared CLI and Skills were preserved`);
      if (!existsSync(cliPath)) for (const path of npmLinks({ ...item, name: cliName, path: cliPath })) unlinkSync(path);
    }
  }
  const legacyCleanup = plan.skillsRoots.map((root) => uninstallSkillDirectory(root, {
    userHome: plan.userHome, klingHome: plan.klingHome,
  }).legacyCleanup).filter(hasLegacyCleanup);
  for (const skillsRoot of plan.skillsRoots) {
    for (const name of [...SKILL_NAMES, ...LEGACY_SKILL_NAMES]) {
      if (isManagedSkill(join(skillsRoot, name), plan.pluginRoot)) throw new Error(`Managed Skill remains: ${join(skillsRoot, name)}`);
    }
  }
  const preservedExecutables = [];
  for (const name of ['kling-plugin', 'kling-plugin.cmd', 'kling-ai-plugin', 'kling-ai-plugin.cmd', 'kling', 'kling.cmd']) {
    const path = join(plan.klingHome, 'bin', name);
    if (!existsSync(path)) continue;
    if (isManagedWrapperContent(readFileSync(path, 'utf8'))) rmSync(path);
    else preservedExecutables.push(path);
  }
  removeExposedCommand(plan.klingHome, options);
  rmSync(plan.base, { recursive: true, force: true });
  return {
    status: 'uninstalled', skillDirectories: plan.skillsRoots.length,
    npmPackages: plan.npmPackages, preserved: plan.preserved, preservedExecutables, legacyCleanup,
  };
}
