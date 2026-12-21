'use strict';

const fs = require('node:fs');
const path = require('node:path');

const file = path.join(__dirname, 'baseline', 'proc-smaps.txt');
const lines = fs.readFileSync(file, 'utf8').split('\n');
const groups = Object.create(null);
const mappings = [];
let current = null;
function category(pathname) {
  if (!pathname || pathname === '(anonymous)' || pathname.startsWith('[')) return 'anonymous-and-special';
  if (/\/node$/.test(pathname)) return 'node-binary';
  if (pathname.includes('/dist/')) return 'dist-files';
  if (pathname.includes('/node_modules/')) return 'dependency-files';
  if (pathname.includes('.so')) return 'shared-libraries';
  return 'other-files';
}
for (const line of lines) {
  const header = line.match(/^[0-9a-f]+-[0-9a-f]+\s+\S+\s+\S+\s+\S+\s+\S+\s*(.*)$/);
  if (header) {
    current = { pathname: header[1].trim() || '(anonymous)', rssKb: 0, pssKb: 0, anonymousKb: 0 };
    mappings.push(current);
    continue;
  }
  const metric = line.match(/^(Rss|Pss|Anonymous):\s+(\d+) kB/);
  if (!metric || !current) continue;
  const key = { Rss: 'rssKb', Pss: 'pssKb', Anonymous: 'anonymousKb' }[metric[1]];
  current[key] = Number(metric[2]);
}
for (const mapping of mappings) {
  const name = category(mapping.pathname);
  const group = (groups[name] ??= { mappings: 0, rssKb: 0, pssKb: 0, anonymousKb: 0 });
  group.mappings += 1;
  group.rssKb += mapping.rssKb;
  group.pssKb += mapping.pssKb;
  group.anonymousKb += mapping.anonymousKb;
}
const result = {
  groups,
  topMappings: mappings.sort((a, b) => b.rssKb - a.rssKb).slice(0, 40),
  caveat: 'Anonymous V8/WASM allocations cannot be attributed to individual JS modules from smaps alone.',
};
fs.writeFileSync(path.join(__dirname, 'baseline', 'proc-smaps-summary.json'), `${JSON.stringify(result, null, 2)}\n`);
console.log(JSON.stringify(groups, null, 2));
