#!/usr/bin/env node

import {
  PACKAGE_NAME,
  PLUGIN_DISPLAY_NAME,
  createInstallPlan,
  displayPath,
  doctor,
  exposeCliAlias,
  exposeCommand,
  installHost,
  parseArgs,
  planLegacySkillCleanup,
  preflightInstallHosts,
  resolveInstallHosts,
  removeManagedObsoleteSkills,
  stagePackage,
} from '../lib/install.mjs';
import { uninstallAll } from '../lib/uninstall.mjs';

function reportCommand(wrapper) {
  console.log(`CLI: ${displayPath(wrapper)}`);
  if (process.platform === 'win32') return;
  const result = exposeCommand(wrapper);
  if (result.status === 'linked') console.log(`Command: ${displayPath(result.path)} -> kling-plugin is available in new terminals`);
  else if (result.status === 'conflict') console.log(`Command: kling-plugin was not linked (${result.reason}); run ${displayPath(wrapper)} directly or remove that file`);
  else if (result.status === 'not-on-path') console.log(`Command: add ~/.kling/bin to PATH to run kling-plugin, e.g. echo 'export PATH="$HOME/.kling/bin:$PATH"' >> ~/.zshrc`);
  const alias = exposeCliAlias(wrapper);
  if (alias.status === 'linked') console.log(`Alias: ${displayPath(alias.path)} -> kling is also available in new terminals`);
}

function reportLegacyCleanup(cleanup) {
  if (!cleanup) return;
  for (const path of cleanup.remove) console.log(`Removed legacy Skill: ${displayPath(path)}`);
  for (const path of cleanup.preserve) console.error(`Preserved legacy Skill with unknown ownership: ${displayPath(path)}`);
  for (const path of cleanup.workBuddyOrphanedCaches) console.error(`Preserved WorkBuddy-managed orphaned cache: ${displayPath(path)}`);
}

function usage() {
  const name = PACKAGE_NAME.split('/').at(-1);
  return [
    `${PLUGIN_DISPLAY_NAME} installer`,
    '',
    `  ${name} install    # Install the shared CLI and register the Skill with all supported Hosts`,
    `  ${name} doctor     # Check the shared CLI and all default Skill registrations`,
    `  ${name} uninstall  # Remove managed Skill registrations and the shared CLI`,
    '',
    'Use --dry-run with install or uninstall to preview changes.',
  ].join('\n');
}

try {
  const { command, dryRun } = parseArgs(process.argv.slice(2));
  if (command === 'help') {
    console.log(usage());
  } else if (command === 'install') {
    if (typeof AbortSignal.any !== 'function') {
      throw new Error(`Requires Node.js 18.17+ (18.x) or 20.3+. Current version: ${process.versions.node}. Upgrade Node.js and rerun the install.`);
    }
    const hosts = resolveInstallHosts();
    const preflight = preflightInstallHosts(hosts);
    if (dryRun) {
      const plan = createInstallPlan(hosts);
      const skipped = new Set(preflight.filter(({ status }) => status === 'skipped').map(({ host }) => host));
      const legacyCleanup = plan.hosts
        .filter(({ host }) => !skipped.has(host))
        .map(({ host, target }) => ({ host, ...planLegacySkillCleanup(target, plan.pluginRoot) }));
      console.log(JSON.stringify({ ...plan, preflight, legacyCleanup }, null, 2));
    } else {
      const conflicts = preflight.filter((result) => result.status === 'failed');
      if (conflicts.length) {
        throw new Error(`Install preflight failed: ${conflicts.map(({ host, reason }) => `${host}: ${reason}`).join('; ')}`);
      }

      const staged = stagePackage();
      const failures = [];
      console.log('Install summary:');
      for (const { host, status, reason } of preflight) {
        if (status === 'skipped') {
          console.error(`  [skipped] ${host}: ${reason}`);
          continue;
        }
        try {
          const { path, legacyCleanup } = installHost(host, staged);
          console.log(`  [written] ${host}: ${displayPath(path)}`);
          reportLegacyCleanup(legacyCleanup);
        } catch (error) {
          failures.push(host);
          console.error(`  [failed] ${host}: ${error.message}`);
        }
      }
      if (failures.length) throw new Error(`Could not register Skill with: ${failures.join(', ')}`);
      removeManagedObsoleteSkills(staged);
      reportCommand(staged.wrapper);
      console.log('Host discovery and invocation are not verified by installation. Restart the Host or reload Skills, then start a new session.');
      console.log('WorkBuddy: look for Kling AI Plugin under Installed Skills (user-defined); the plugin marketplace is separate.');
    }
  } else if (command === 'doctor') {
    const defaultHosts = resolveInstallHosts();
    const plan = createInstallPlan(defaultHosts);
    const skipped = new Map(preflightInstallHosts(defaultHosts)
      .filter(({ status }) => status === 'skipped')
      .map((item) => [item.host, item]));
    const hosts = plan.hosts.map(({ host, target }) => ({
      host, path: target, ...doctor(host), ...skipped.get(host),
    }));
    const result = { ok: hosts.every((item) => item.ok || item.status === 'skipped'), hosts };
    console.log(JSON.stringify(result, null, 2));
    if (!result.ok) process.exitCode = 1;
  } else {
    console.log(JSON.stringify(uninstallAll({ dryRun }), null, 2));
  }
} catch (error) {
  console.error(`Error: ${error.message}`);
  process.exitCode = 1;
}
