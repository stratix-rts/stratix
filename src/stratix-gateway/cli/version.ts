// @ts-nocheck
import { CLI_API_RANGE, CLI_VERSION, McpClient, serviceBase } from './http'

function parts(version) {
  const match = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/.exec(String(version).trim())
  if (!match) return null
  return { major: Number(match[1]), minor: Number(match[2]), patch: Number(match[3]), prerelease: match[4] || '' }
}

function compare(left, right) {
  for (const key of ['major', 'minor', 'patch']) if (left[key] !== right[key]) return left[key] < right[key] ? -1 : 1
  if (left.prerelease === right.prerelease) return 0
  if (!left.prerelease) return 1
  if (!right.prerelease) return -1
  return left.prerelease < right.prerelease ? -1 : 1
}

function acceptsComparator(version, comparator) {
  const match = /^(<=|>=|<|>|=)?\s*(.+)$/.exec(comparator)
  if (!match) return false
  const target = parts(match[2])
  if (!target) return false
  const order = compare(version, target)
  switch (match[1] || '=') {
    case '>': return order > 0
    case '>=': return order >= 0
    case '<': return order < 0
    case '<=': return order <= 0
    default: return order === 0
  }
}

export function apiVersionSatisfies(version, range = CLI_API_RANGE) {
  const actual = parts(version)
  if (!actual) return false
  const normalized = range.trim()
  if (normalized.startsWith('^')) {
    const minimum = parts(normalized.slice(1))
    if (!minimum || compare(actual, minimum) < 0) return false
    return minimum.major > 0 ? actual.major === minimum.major : minimum.minor > 0
      ? actual.major === 0 && actual.minor === minimum.minor
      : actual.major === 0 && actual.minor === 0 && actual.patch === minimum.patch
  }
  if (normalized.startsWith('~')) {
    const minimum = parts(normalized.slice(1))
    return Boolean(minimum && compare(actual, minimum) >= 0 && actual.major === minimum.major && actual.minor === minimum.minor)
  }
  const comparators = normalized.split(/\s+/).filter(Boolean)
  if (comparators.length > 1 || /^(?:<=|>=|<|>|=)/.test(normalized)) {
    return comparators.every((comparator) => acceptsComparator(actual, comparator))
  }
  if (/^\d+\.x(?:\.x)?$/i.test(normalized)) return actual.major === Number(normalized.split('.')[0])
  if (/^\d+$/.test(normalized)) return actual.major === Number(normalized)
  const exact = parts(normalized)
  return Boolean(exact && compare(actual, exact) === 0)
}

export function faceOf(env = process.env) {
  const explicit = env.STRATIX_CLI_FACE || env.STRATIX_FACE
  if (explicit) return explicit === 'worker' ? 'worker' : 'ops'
  return env.STRATIX_WORKER_FACE === '1' || env.STRATIX_WORKER === '1' ? 'worker' : 'ops'
}

export async function versionReport({ json = false, env = process.env, client } = {}) {
  const face = faceOf(env)
  if (!json) return { text: `stratix ${CLI_VERSION} (${face} face)`, exitCode: 0 }
  const report = { cliVersion: CLI_VERSION, face }
  try {
    const initialized = await (client || new McpClient({ url: `${serviceBase(env)}/mcp` })).initialize()
    report.serverVersion = initialized?.serverInfo?.version || 'unknown'
    report.apiVersion = initialized?.apiVersion || 'unknown'
    report.apiRange = CLI_API_RANGE
    report.compatible = apiVersionSatisfies(report.apiVersion)
  } catch (error) {
    if (error?.exitCode !== 3) throw error
    report.offline = true
  }
  const incompatible = report.offline !== true && report.compatible === false
  return { report, exitCode: incompatible && face === 'worker' ? 2 : 0 }
}
