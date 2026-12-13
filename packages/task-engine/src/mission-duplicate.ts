export const DEFAULT_MISSION_DUPLICATE_THRESHOLD = 4;
export const MAX_MISSION_DUPLICATE_CANDIDATES = 5;

export type MissionDuplicateSource = 'active_mission' | 'recent_terminal';

export interface MissionDuplicateMission {
  readonly id: string;
  readonly title: string;
  readonly phase: string;
  readonly requirementText?: string;
}

export interface MissionDuplicateDeliveredTask {
  readonly id: string;
  readonly title: string;
  readonly phase: string;
  readonly requirementText?: string;
}

export interface MissionDuplicateEvidence {
  readonly source: MissionDuplicateSource;
  readonly exact_title: boolean;
  readonly title_terms: readonly string[];
  readonly requirement_terms: readonly string[];
  readonly score: number;
}

export interface MissionDuplicateCandidate {
  readonly id: string;
  readonly title: string;
  readonly phase: string;
  readonly evidence: MissionDuplicateEvidence;
}

export interface FindMissionDuplicatesInput {
  readonly title: string;
  readonly requirementText?: string;
  readonly missions: readonly MissionDuplicateMission[];
  readonly recentDelivered?: readonly MissionDuplicateDeliveredTask[];
  readonly threshold?: number;
}

const STOP_TERMS: ReadonlySet<string> = new Set([
  'about', 'after', 'and', 'are', 'before', 'for', 'from', 'into', 'mission', 'task',
  'that', 'the', 'this', 'was', 'were', 'will', 'with', 'would',
  '一个', '以及', '不得', '不允许', '当前', '已经', '必须', '报告', '需求', '禁止',
  '相关', '交付', '任务', '验收', '编组', '进行', '需要',
]);

function normalize(value: string): string {
  return value.normalize('NFKC').toLowerCase().trim();
}

function canonicalTitle(value: string): string {
  return normalize(value).replace(/[^\p{Letter}\p{Number}]+/gu, '');
}

function termsOf(value: string): ReadonlySet<string> {
  const terms = new Set<string>();
  for (const match of normalize(value).matchAll(/[\p{Script=Han}]+|[a-z0-9]+/gu)) {
    const segment = match[0];
    if (/^[\p{Script=Han}]+$/u.test(segment)) {
      const characters = Array.from(segment);
      for (let index = 0; index < characters.length - 1; index += 1) {
        const term = `${characters[index]}${characters[index + 1]}`;
        if (!STOP_TERMS.has(term)) terms.add(term);
      }
    } else if (segment.length >= 2 && !STOP_TERMS.has(segment)) {
      terms.add(segment);
    }
  }
  return terms;
}

function intersection(
  left: ReadonlySet<string>,
  right: ReadonlySet<string>,
): readonly string[] {
  return [...left].filter((term) => right.has(term)).sort();
}

function candidateFor(
  source: MissionDuplicateSource,
  item: MissionDuplicateMission | MissionDuplicateDeliveredTask,
  input: FindMissionDuplicatesInput,
  titleTerms: ReadonlySet<string>,
  requirementTerms: ReadonlySet<string>,
  threshold: number,
): MissionDuplicateCandidate | null {
  const exactTitle = canonicalTitle(input.title) === canonicalTitle(item.title);
  const titleMatches = intersection(titleTerms, termsOf(item.title));
  const requirementMatches = intersection(requirementTerms, termsOf(item.requirementText ?? ''));
  const weightedScore = titleMatches.length * 2 + requirementMatches.length;
  if (!exactTitle && weightedScore < threshold) return null;
  return {
    id: item.id,
    title: item.title,
    phase: item.phase,
    evidence: {
      source,
      exact_title: exactTitle,
      title_terms: titleMatches,
      requirement_terms: requirementMatches,
      score: exactTitle ? Math.max(weightedScore, threshold) : weightedScore,
    },
  };
}

export function findMissionDuplicates(
  input: FindMissionDuplicatesInput,
): readonly MissionDuplicateCandidate[] {
  const threshold = input.threshold ?? DEFAULT_MISSION_DUPLICATE_THRESHOLD;
  const titleTerms = termsOf(input.title);
  const requirementTerms = termsOf(input.requirementText ?? '');
  const candidates = input.missions
    .filter((mission) => mission.phase !== 'done' && mission.phase !== 'cancelled')
    .map((mission) => candidateFor(
      'active_mission', mission, input, titleTerms, requirementTerms, threshold,
    ))
    .concat((input.recentDelivered ?? []).map((task) => candidateFor(
      'recent_terminal', task, input, titleTerms, requirementTerms, threshold,
    )))
    .filter((candidate): candidate is MissionDuplicateCandidate => candidate !== null);
  return candidates
    .sort((left, right) => right.evidence.score - left.evidence.score
      || (left.evidence.source === right.evidence.source
        ? left.id.localeCompare(right.id)
        : left.evidence.source === 'active_mission' ? -1 : 1))
    .slice(0, MAX_MISSION_DUPLICATE_CANDIDATES);
}
