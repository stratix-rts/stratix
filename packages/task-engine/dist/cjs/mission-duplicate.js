"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.MAX_MISSION_DUPLICATE_CANDIDATES = exports.DEFAULT_MISSION_DUPLICATE_THRESHOLD = void 0;
exports.findMissionDuplicates = findMissionDuplicates;
exports.DEFAULT_MISSION_DUPLICATE_THRESHOLD = 4;
exports.MAX_MISSION_DUPLICATE_CANDIDATES = 5;
const STOP_TERMS = new Set([
    'about', 'after', 'and', 'are', 'before', 'for', 'from', 'into', 'mission', 'task',
    'that', 'the', 'this', 'was', 'were', 'will', 'with', 'would',
    '一个', '以及', '不得', '不允许', '当前', '已经', '必须', '报告', '需求', '禁止',
    '相关', '交付', '任务', '验收', '编组', '进行', '需要',
]);
function normalize(value) {
    return value.normalize('NFKC').toLowerCase().trim();
}
function canonicalTitle(value) {
    return normalize(value).replace(/[^\p{Letter}\p{Number}]+/gu, '');
}
function termsOf(value) {
    const terms = new Set();
    for (const match of normalize(value).matchAll(/[\p{Script=Han}]+|[a-z0-9]+/gu)) {
        const segment = match[0];
        if (/^[\p{Script=Han}]+$/u.test(segment)) {
            const characters = Array.from(segment);
            for (let index = 0; index < characters.length - 1; index += 1) {
                const term = `${characters[index]}${characters[index + 1]}`;
                if (!STOP_TERMS.has(term))
                    terms.add(term);
            }
        }
        else if (segment.length >= 2 && !STOP_TERMS.has(segment)) {
            terms.add(segment);
        }
    }
    return terms;
}
function intersection(left, right) {
    return [...left].filter((term) => right.has(term)).sort();
}
function candidateFor(source, item, input, titleTerms, requirementTerms, threshold) {
    const exactTitle = canonicalTitle(input.title) === canonicalTitle(item.title);
    const titleMatches = intersection(titleTerms, termsOf(item.title));
    const requirementMatches = intersection(requirementTerms, termsOf(item.requirementText ?? ''));
    const weightedScore = titleMatches.length * 2 + requirementMatches.length;
    if (!exactTitle && weightedScore < threshold)
        return null;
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
function findMissionDuplicates(input) {
    const threshold = input.threshold ?? exports.DEFAULT_MISSION_DUPLICATE_THRESHOLD;
    const titleTerms = termsOf(input.title);
    const requirementTerms = termsOf(input.requirementText ?? '');
    const candidates = input.missions
        .filter((mission) => mission.phase !== 'done' && mission.phase !== 'cancelled')
        .map((mission) => candidateFor('active_mission', mission, input, titleTerms, requirementTerms, threshold))
        .concat((input.recentDelivered ?? []).map((task) => candidateFor('recent_terminal', task, input, titleTerms, requirementTerms, threshold)))
        .filter((candidate) => candidate !== null);
    return candidates
        .sort((left, right) => right.evidence.score - left.evidence.score
        || (left.evidence.source === right.evidence.source
            ? left.id.localeCompare(right.id)
            : left.evidence.source === 'active_mission' ? -1 : 1))
        .slice(0, exports.MAX_MISSION_DUPLICATE_CANDIDATES);
}
