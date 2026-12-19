#!/usr/bin/env node
'use strict';
// 内部包零回归 diff 自证（task_1797678922719_3）：
//   /tmp/r3-base4（HEAD 版 pack-server.mjs 产物） vs /tmp/r3-after4（本任务改动版产物）
// 三项判据：package.json 逐字节相同 / tarball 文件清单相同 / pack-manifest 除新增 mode 字段外相同。
const fs = require('node:fs');
const { execSync } = require('node:child_process');

function untar(tarball, dir) {
  fs.mkdirSync(dir, { recursive: true });
  execSync(`tar -xzf ${JSON.stringify(tarball)} -C ${JSON.stringify(dir)}`);
}

untar('/tmp/r3-base4/stratix-service-0.1.0.tgz', '/tmp/eb');
untar('/tmp/r3-after4/stratix-service-0.1.0.tgz', '/tmp/ea');

const pkgA = fs.readFileSync('/tmp/eb/package/package.json', 'utf8');
const pkgB = fs.readFileSync('/tmp/ea/package/package.json', 'utf8');
const pkgAJson = JSON.parse(pkgA);
const pkgBJson = JSON.parse(pkgB);

const listA = execSync('tar -tzf /tmp/r3-base4/stratix-service-0.1.0.tgz').toString().trim().split('\n').sort().join('\n');
const listB = execSync('tar -tzf /tmp/r3-after4/stratix-service-0.1.0.tgz').toString().trim().split('\n').sort().join('\n');

const manifestA = JSON.parse(fs.readFileSync('/tmp/eb/package/pack-manifest.json', 'utf8'));
const manifestB = JSON.parse(fs.readFileSync('/tmp/ea/package/pack-manifest.json', 'utf8'));
const stripMode = (m) => {
  const { mode, ...rest } = m;
  return rest;
};

const verdict = {
  packageJsonByteIdentical: pkgA === pkgB,
  tarballFileListIdentical: listA === listB,
  tarballEntryCount: listA.split('\n').length,
  packManifestIdenticalExceptNewModeField: JSON.stringify(stripMode(manifestA)) === JSON.stringify(stripMode(manifestB)),
  internalName: pkgBJson.name,
  bin: pkgBJson.bin,
  private: pkgBJson.private,
  version: pkgBJson.version,
};
console.log(JSON.stringify(verdict, null, 2));
fs.writeFileSync(__dirname + '/internal-metadata-diff.json', JSON.stringify(verdict, null, 2) + '\n');
if (!(verdict.packageJsonByteIdentical && verdict.tarballFileListIdentical && verdict.packManifestIdenticalExceptNewModeField)) {
  console.error('[compare] 内部包出现非预期差异 ⇒ 失败');
  process.exit(1);
}
console.log('[compare] 内部包零回归：三项判据全过');
