// Validate the lens's result even when a different lens has a bad answer.
// The pinned dod-guard candidates/build still check the complete review.
const statuses = new Set(["VERIFIED", "FINDING"]);
const severities = new Set(["BLOCKER", "MAJOR", "MINOR"]);
const findingFields = ["file", "problem", "impact", "requirement", "correction", "rootCause", "evidence"];
const text = (value) => typeof value === "string" && value.trim() !== "";

function rulingProblem(ruling, assigned, seen) {
  const slot = ruling?.slot;
  if (!assigned.has(slot)) return `ruling for slot ${JSON.stringify(slot ?? null)} is not assigned to this lens`;
  if (seen.has(slot)) return `duplicate ruling for slot ${slot}`;
  if (!statuses.has(ruling.status)) return `unknown status ${JSON.stringify(ruling.status ?? null)} for slot ${slot}`;
  return text(ruling.evidence) ? null : `ruling for slot ${slot} needs evidence`;
}

function checkRulings(rulings, assigned) {
  const seen = new Map();
  const problems = [];
  for (const ruling of rulings) {
    const problem = rulingProblem(ruling, assigned, seen);
    if (problem) problems.push(problem);
    seen.set(ruling?.slot, ruling?.status);
  }
  for (const slot of assigned) {
    if (!seen.has(slot)) problems.push(`missing ruling for slot ${slot}`);
  }
  return { seen, problems };
}

function findingProblem(finding, assigned, seen) {
  const slot = finding?.slot;
  if (!assigned.has(slot)) {
    return `finding names slot ${JSON.stringify(slot ?? null)}, which is not assigned to this lens`;
  }
  if (seen.get(slot) !== "FINDING") return `finding names slot ${slot}, which was not ruled FINDING`;
  const missing = missingFindingFields(finding);
  return missing.length ? `finding for slot ${slot} needs ${missing.join(", ")}` : null;
}

function missingFindingFields(finding) {
  const missing = findingFields.filter((field) => !text(finding[field]));
  if (!severities.has(finding.severity)) missing.push("valid severity");
  if (!Number.isInteger(finding.line) || finding.line <= 0) missing.push("line");
  return missing;
}

function checkFindings(findings, assigned, seen) {
  const cited = new Set(findings.map((finding) => finding?.slot));
  const invalid = findings.map((finding) => findingProblem(finding, assigned, seen)).filter(Boolean);
  const missing = [...seen].filter(([slot, status]) => status === "FINDING" && !cited.has(slot));
  return [...invalid, ...missing.map(([slot]) => `FINDING ruling for slot ${slot} has no finding naming that slot`)];
}

export function requireLensResult(result, slots) {
  if (!Array.isArray(result?.rulings) || !Array.isArray(result.findings)) {
    throw new Error("needs a findings array and a rulings array");
  }
  const assigned = new Set(slots.map(({ slot }) => slot));
  const { seen, problems } = checkRulings(result.rulings, assigned);
  problems.push(...checkFindings(result.findings, assigned, seen));
  if (problems.length) throw new Error(problems.join("; "));
}
