import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { findPrivateRegistryUrls } from '../check-lockfile.mjs';

function inspectPackages(packages) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'check-lockfile-'));
  const lockfilePath = path.join(directory, 'package-lock.json');
  fs.writeFileSync(lockfilePath, JSON.stringify({ packages }));
  try {
    return findPrivateRegistryUrls(lockfilePath);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
}

test('accepts public registry URLs and npm local file links', () => {
  const offenders = inspectPackages({
    'node_modules/public-package': {
      resolved: 'https://registry.npmjs.org/public-package/-/public-package-1.0.0.tgz',
    },
    'node_modules/@stratix-rts/task-engine': {
      resolved: 'packages/task-engine',
      link: true,
    },
  });

  assert.deepEqual(offenders, []);
});

test('rejects non-public registry URLs even on link entries', () => {
  const offenders = inspectPackages({
    'node_modules/private-package': {
      resolved: 'https://npm.internal.example/private-package/-/private-package-1.0.0.tgz',
      link: true,
    },
  });

  assert.deepEqual(offenders, [{
    name: 'node_modules/private-package',
    resolved: 'https://npm.internal.example/private-package/-/private-package-1.0.0.tgz',
    reason: 'non-public registry',
  }]);
});

test('rejects relative resolved paths that are not npm links', () => {
  const offenders = inspectPackages({
    'node_modules/not-a-link': {
      resolved: 'packages/not-a-link',
    },
  });

  assert.deepEqual(offenders, [{
    name: 'node_modules/not-a-link',
    resolved: 'packages/not-a-link',
    reason: 'invalid URL',
  }]);
});
