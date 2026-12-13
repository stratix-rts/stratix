"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.normalizeRepoRelativePath = normalizeRepoRelativePath;
exports.normalizeTaskDeliveryContract = normalizeTaskDeliveryContract;
exports.supplementTaskAllowedPaths = supplementTaskAllowedPaths;
exports.auditTaskWriteScope = auditTaskWriteScope;
exports.taskDeliveryFailureText = taskDeliveryFailureText;
function normalizeRepoRelativePath(raw) {
    const value = raw.trim();
    if (value.length === 0 || value.includes('\0') || value.includes('\\') ||
        value.startsWith('/') || /^[A-Za-z]:/.test(value)) {
        throw new Error(`路径必须是非空 repo-relative POSIX 路径：${raw}`);
    }
    const withoutTrailingSlash = value.replace(/\/+$/, '');
    const segments = withoutTrailingSlash.split('/');
    if (withoutTrailingSlash.length === 0 || withoutTrailingSlash === '.' ||
        segments.some((segment) => segment.length === 0 || segment === '.' || segment === '..')) {
        throw new Error(`路径不能包含空段、. 或 ..：${raw}`);
    }
    if (segments.includes('.git')) {
        throw new Error(`.git 永远禁止出现在写范围合同中：${raw}`);
    }
    return withoutTrailingSlash;
}
function normalizeTaskContractPath(raw) {
    const path = normalizeRepoRelativePath(raw);
    if (path.endsWith('/**')) {
        const prefix = path.slice(0, -3);
        if (!prefix.includes('*') && !prefix.includes('?'))
            return prefix;
    }
    if (path.includes('*') || path.includes('?')) {
        throw new Error(`写范围路径含不支持的通配符：${path}；仅允许结尾的 /** 展开为目录前缀，其它 * 或 ? 形态请改用纯前缀`);
    }
    return path;
}
function normalizeTaskDeliveryContract(contract) {
    if (contract.allowedPaths.length === 0)
        throw new Error('allowedPaths 必须是非空数组');
    if (contract.verificationCommands.length === 0) {
        throw new Error('verificationCommands 必须是非空数组');
    }
    const allowedPaths = contract.allowedPaths.map(normalizeTaskContractPath);
    const forbiddenPaths = contract.forbiddenPaths.map(normalizeTaskContractPath);
    const verificationCommands = contract.verificationCommands.map((command) => command.trim());
    if (verificationCommands.some((command) => command.length === 0)) {
        throw new Error('verificationCommands 不能包含空命令');
    }
    return {
        allowedPaths,
        forbiddenPaths,
        verificationCommands,
        ...(contract.allowEmptyDelivery !== undefined
            ? { allowEmptyDelivery: contract.allowEmptyDelivery }
            : {}),
    };
}
function supplementTaskAllowedPaths(contract, additionalPaths) {
    if (additionalPaths.length === 0)
        throw new Error('allowed_paths 必须是非空数组');
    const current = normalizeTaskDeliveryContract(contract);
    const addedPaths = [...new Set(additionalPaths.map(normalizeRepoRelativePath))]
        .filter((candidate) => !current.allowedPaths.includes(candidate));
    return {
        contract: normalizeTaskDeliveryContract({
            ...current,
            allowedPaths: [...current.allowedPaths, ...addedPaths],
        }),
        addedPaths,
    };
}
function matchesPathPrefix(candidate, prefix) {
    return candidate === prefix || candidate.startsWith(`${prefix}/`);
}
function auditTaskWriteScope(changes, contract) {
    const normalized = normalizeTaskDeliveryContract({
        ...contract,
        verificationCommands: ['true'],
    });
    const violations = [...new Set(changes.filter((candidate) => {
            if (normalized.forbiddenPaths.some((prefix) => matchesPathPrefix(candidate, prefix)))
                return true;
            return !normalized.allowedPaths.some((prefix) => matchesPathPrefix(candidate, prefix));
        }))].sort();
    return {
        status: violations.length === 0 ? 'passed' : 'failed',
        allowedPaths: normalized.allowedPaths,
        forbiddenPaths: normalized.forbiddenPaths,
        violations,
    };
}
function taskDeliveryFailureText(review) {
    const suffix = `审计：${review.auditPath}`;
    if (review.failureCode === 'write_scope_violation') {
        return `写范围越界：${review.audit.writeScope.violations.join(', ') || '见审计'}；${suffix}`;
    }
    if (review.failureCode === 'node_modules_real_directory') {
        return `依赖实目录未登记豁免：${review.audit.nodeModules?.path ?? 'node_modules'}；${suffix}`;
    }
    if (review.failureCode === 'verification_failed') {
        const failed = review.audit.verification
            .filter((record) => record.exitCode !== 0 || record.timedOut)
            .map((record) => `${record.command} (exit=${record.exitCode}, timedOut=${record.timedOut})`);
        return `交付验证失败：${failed.join('；') || '验证记录不完整'}；${suffix}`;
    }
    return `交付证据不完整：${review.audit.evidenceError ?? 'base/head/changes/verification/audit 未齐全'}；${suffix}`;
}
