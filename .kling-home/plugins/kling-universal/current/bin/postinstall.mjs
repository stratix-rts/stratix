import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { recordNpmInstallation } from '../lib/install.mjs';

// npm exec / npx runs the user's installer arguments after fetching the package.
// Installing here would turn --dry-run and single-Host operations into full installs.
if (process.env.npm_command !== 'exec') {
  const result = spawnSync(
    process.execPath,
    [fileURLToPath(new URL('./plugin.mjs', import.meta.url)), 'install'],
    { stdio: 'inherit' },
  );
  if (result.error) throw result.error;
  process.exitCode = result.status ?? 1;
  if (result.status === 0) recordNpmInstallation(fileURLToPath(new URL('..', import.meta.url)));
}
