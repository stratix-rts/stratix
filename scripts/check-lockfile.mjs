#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** Return registry hosts that must not be committed to a public lockfile. */
export function findPrivateRegistryUrls(lockfilePath = path.join(root, 'package-lock.json')) {
  const lockfile = JSON.parse(fs.readFileSync(lockfilePath, 'utf8'));
  const offenders = [];
  const seen = new Set();

  function inspect(value) {
    if (!value || typeof value !== 'object') return;
    for (const [name, entry] of Object.entries(value)) {
      if (seen.has(entry)) continue;
      seen.add(entry);
      if (entry && typeof entry === 'object' && typeof entry.resolved === 'string') {
        let url;
        try {
          url = new URL(entry.resolved);
        } catch {
          if (entry.link === true && !path.isAbsolute(entry.resolved)) continue;
          offenders.push({ name, resolved: entry.resolved, reason: 'invalid URL' });
          continue;
        }
        if ((url.protocol === 'https:' || url.protocol === 'http:') && url.hostname !== 'registry.npmjs.org') {
          offenders.push({ name, resolved: entry.resolved, reason: 'non-public registry' });
        }
      }
      if (entry && typeof entry === 'object') inspect(entry);
    }
  }

  inspect(lockfile.packages);
  inspect(lockfile.dependencies);
  return offenders;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const offenders = findPrivateRegistryUrls();
  if (offenders.length > 0) {
    console.error('package-lock.json contains private or non-public package URLs:');
    for (const item of offenders) console.error(`- ${item.name}: ${item.resolved}`);
    console.error('Regenerate the entry with the public https://registry.npmjs.org/ registry.');
    process.exitCode = 1;
  } else {
    console.log('✓ package-lock.json uses public npm registry URLs');
  }
}
