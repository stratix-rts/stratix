/** Node 侧只读契约适配：每次只读取 `.stratix/contracts/` 下被点名的一个文件。 */

import { createHash } from 'crypto';
import fs from 'fs';
import path from 'path';

import type { AtlasProjectContractSnapshot } from '../../../core/project/atlas-collaboration';
import type { ProjectInstanceView } from '../../../core/types';

export const ATLAS_CONTRACT_MAX_BYTES = 16 * 1024;

function sha256(content: string): string {
  return createHash('sha256').update(content, 'utf8').digest('hex');
}

function relativeContractPath(contractPath: string): string {
  if (!contractPath || contractPath.includes('\0') || contractPath.includes('\\')
    || path.posix.isAbsolute(contractPath)) {
    throw new Error('contractPath 必须是 .stratix/contracts/ 内的相对 POSIX 路径');
  }
  const normalized = path.posix.normalize(contractPath);
  if (normalized !== contractPath || normalized === '.' || normalized.startsWith('../')) {
    throw new Error('contractPath 不允许越出 .stratix/contracts/');
  }
  return normalized;
}

function inside(parent: string, candidate: string): boolean {
  const relative = path.relative(parent, candidate);
  return relative !== '' && relative !== '..' && !relative.startsWith(`..${path.sep}`)
    && !path.isAbsolute(relative);
}

/**
 * 返回不可变内容快照。readOnly 是通道语义：本函数只有 open/read/stat，没有项目文件写口；
 * sha256 对 UTF-8 正文计算，目标方可对收到的正文独立重算并比较。
 */
export function readNodeAtlasProjectContract(
  source: ProjectInstanceView,
  rawContractPath: string,
): AtlasProjectContractSnapshot {
  const contractPath = relativeContractPath(rawContractPath);
  const contractsRoot = fs.realpathSync(path.join(source.path, '.stratix', 'contracts'));
  if (!fs.statSync(contractsRoot).isDirectory()) throw new Error('契约目录不是目录');
  const filePath = fs.realpathSync(path.join(contractsRoot, ...contractPath.split('/')));
  if (!inside(contractsRoot, filePath)) throw new Error('契约路径越出来源项目契约目录');
  const stat = fs.statSync(filePath);
  if (!stat.isFile()) throw new Error('契约路径不是普通文件');
  if (stat.size > ATLAS_CONTRACT_MAX_BYTES) {
    throw new Error(`契约文件超过 ${ATLAS_CONTRACT_MAX_BYTES} 字节上限`);
  }
  const content = fs.readFileSync(filePath, 'utf8');
  return Object.freeze({
    sourceInstanceId: source.instanceId,
    contractPath,
    content,
    sha256: sha256(content),
    readOnly: true as const,
  });
}

/** 校验一份已注入正文仍与快照摘要一致；可传候选正文来验证外部保存/传输后的内容。 */
export function verifyAtlasProjectContract(
  snapshot: AtlasProjectContractSnapshot,
  candidateContent: string = snapshot.content,
): boolean {
  return /^[a-f0-9]{64}$/.test(snapshot.sha256) && sha256(candidateContent) === snapshot.sha256;
}
