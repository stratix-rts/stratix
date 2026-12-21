'use strict';

const fs = require('node:fs');
const path = require('node:path');

const dir = process.argv[2] ? path.resolve(process.argv[2]) : __dirname;
const input = path.join(dir, 'baseline', 'gateway.heapsnapshot');
const snapshot = JSON.parse(fs.readFileSync(input, 'utf8'));
const { node_fields: fields, node_types: types } = snapshot.snapshot.meta;
const typeAt = fields.indexOf('type');
const nameAt = fields.indexOf('name');
const sizeAt = fields.indexOf('self_size');
const width = fields.length;
const byType = Object.create(null);
const byName = Object.create(null);
let total = 0;
for (let at = 0; at < snapshot.nodes.length; at += width) {
  const type = types[0][snapshot.nodes[at + typeAt]] ?? 'unknown';
  const name = snapshot.strings[snapshot.nodes[at + nameAt]] ?? '(unknown)';
  const size = snapshot.nodes[at + sizeAt];
  total += size;
  const typeBucket = (byType[type] ??= { nodes: 0, selfSizeBytes: 0 });
  typeBucket.nodes += 1;
  typeBucket.selfSizeBytes += size;
  const nameBucket = (byName[name] ??= { type, nodes: 0, selfSizeBytes: 0 });
  nameBucket.nodes += 1;
  nameBucket.selfSizeBytes += size;
}
const sort = (object) => Object.entries(object)
  .sort((a, b) => b[1].selfSizeBytes - a[1].selfSizeBytes)
  .map(([name, value]) => ({ name, ...value }));
const output = {
  input: path.basename(input),
  nodeCount: snapshot.node_count,
  edgeCount: snapshot.edge_count,
  totalSelfSizeBytes: total,
  byType: sort(byType),
  topNames: sort(byName).slice(0, 80),
  caveat: 'Shallow/self sizes only; no retained-size or module attribution claim. External, native, WASM and mapped pages are outside this total.',
};
fs.writeFileSync(path.join(dir, 'baseline', 'heap-summary.json'), `${JSON.stringify(output, null, 2)}\n`);
console.log(JSON.stringify({ nodeCount: output.nodeCount, totalSelfSizeBytes: total, byType: output.byType }, null, 2));
