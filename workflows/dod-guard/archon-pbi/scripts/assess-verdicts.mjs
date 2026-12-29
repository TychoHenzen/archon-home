// What assess-rules.mjs and assess-pulls.mjs return: the decision the script
// made, or why the session has to make it.
export const short = (sha) => String(sha).slice(0, 7);

export function decided(owner, { pull, branch, findings = "" }, reason) {
  return {
    by: "script",
    owner,
    pull_request: pull?.number ?? 0,
    branch: branch?.name ?? "",
    ...(owner === "repair-check" && pull?.headRefOid ? { head_sha: pull.headRefOid } : {}),
    finding_ids: findings,
    reason,
  };
}

export function undecided(reason) {
  return { by: "session", owner: "blocked", pull_request: 0, branch: "", finding_ids: "", reason };
}
