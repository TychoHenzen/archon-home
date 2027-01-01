// A retention approval is bound to the exact preview, never inferred from cancellation.
import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";

export const digest = (value) => createHash("sha256").update(value).digest("hex");
const sha = (value) => typeof value === "string" && /^[0-9a-f]{40}$/u.test(value);
const uuid = (value) => /^[0-9a-f-]{36}$/u.test(value ?? "");
const requireThat = (ok, message) => { if (!ok) throw new Error(message); };

export function validateRequest(request) {
  requireThat(request.intent === "superseded", "explicit superseded intent is required");
  requireThat(/^[A-Za-z0-9][A-Za-z0-9-]*\/(?!\.{1,2}$)[\w.-]+$/u.test(request.repository), "invalid repository");
  requireThat(uuid(request.owner), "exact canceled owner UUID is required");
  requireThat(Number.isSafeInteger(request.issue) && request.issue > 0, "invalid issue");
  requireThat(Number.isSafeInteger(request.pull) && request.pull > 0, "invalid pull request");
  requireThat(sha(request.head), "exact replacement head is required");
}

function checkOwner(request, state) {
  const { owner, environment } = state;
  requireThat(owner.id === request.owner && owner.status === "cancelled", "owner is not the exact canceled run");
  requireThat(Number(owner.issue) === request.issue && owner.worktreeLive, "owner issue or retained checkout differs");
  requireThat(/^pbi-(?:build|merge|refine)-work$/u.test(owner.workflow), "not an agent-owned delivery worker");
  requireThat(owner.envId && owner.envId === environment.id, "owned environment mismatch");
}

function checkCheckout(request, { owner, environment, checkout, live }) {
  requireThat(owner.path === checkout.path && environment.path === checkout.path, "worktree path mismatch");
  requireThat(checkout.linked, "not the linked delivery worktree");
  requireThat(checkout.branch.startsWith(`codex/${request.issue}-`), "unexpected delivery branch");
  requireThat(!live, "newer, paused or active owner exists");
}

function checkPull(request, { pull, checkout }) {
  requireThat(pull.open && pull.draft, "replacement is not an open draft");
  requireThat(pull.sameRepository && pull.defaultBase, "replacement repository or base differs");
  requireThat(pull.issue === request.issue && pull.branch === checkout.branch, "replacement scope differs");
  requireThat(pull.unreviewed && pull.green, "replacement must be unreviewed and exact checks green");
}

function checkReplacement(request, { pull, checkout, comparison }) {
  requireThat(pull.head === request.head && pull.remoteHead === request.head, "replacement head changed");
  requireThat(comparison.base === checkout.head && comparison.mergeBase === checkout.head,
    "replacement does not contain the retained HEAD");
  requireThat(comparison.descendant, "replacement ancestry is not verified");
}
export function planRetention(request, state) {
  validateRequest(request);
  checkOwner(request, state);
  checkCheckout(request, state);
  checkPull(request, state);
  checkReplacement(request, state);
  const { checkout, owner, environment, pull, comparison } = state;
  const branch = `retained/${request.issue}-canceled-${owner.id.slice(0, 8)}-${checkout.head.slice(0, 12)}`;
  requireThat(!checkout.retainedExists, "retention branch already exists");
  const plan = { request, owner, environment, checkout, pull, comparison, branch };
  return { plan, authoritySha: digest(JSON.stringify(plan)) };
}

export function verifyAuthority(preview, authoritySha) {
  requireThat(preview.authoritySha === authoritySha, "retention preview changed or was not approved");
}

export function verifyRetained(before, after, branch) {
  const expected = { ...before, branch, retainedExists: true };
  requireThat(isDeepStrictEqual(expected, after),
    "retained checkout content or identity changed; stop without fallback");
}
