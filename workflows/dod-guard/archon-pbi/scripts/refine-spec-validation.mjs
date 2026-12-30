const REQUIRED_HEADINGS = ["## Request", "## Goal", "## Acceptance criteria", "## Out of scope"];

function validateHeadings(text) {
  const missing = REQUIRED_HEADINGS.find(
    (heading) => !new RegExp(`^${heading.replaceAll(" ", "[ ]")}$`, "mu").test(text),
  );
  if (missing) throw new Error(`refined body needs ${missing}`);
}

function validateAcceptance(text) {
  const acceptance = text.split(/^## /mu).find((section) => section.startsWith("Acceptance criteria\n")) ?? "";
  if (!/^- \[[ x]\] .+$/mu.test(acceptance)) {
    throw new Error("refined body needs an acceptance checkbox");
  }
}

function validateNoHandoff(text) {
  if (/^## (?:Implementation handoff|Step plan)\s*$/mu.test(text)) {
    throw new Error("refined body must not contain implementation handoff or plan sections");
  }
}

export function validateSpec(body) {
  const text = String(body ?? "").replaceAll("\r\n", "\n");
  if (!/^<!-- archon:spec kind=(?:feature|design|bug|chore) -->$/mu.test(text)) {
    throw new Error("refined body needs a supported archon:spec marker");
  }
  validateHeadings(text);
  validateAcceptance(text);
  validateNoHandoff(text);
  return text;
}
