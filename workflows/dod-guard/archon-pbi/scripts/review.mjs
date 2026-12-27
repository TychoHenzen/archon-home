// pbi-step's review-pr nodes. Each command runs the deterministic steps of
// skills/review-pr/SKILL.md through its review-findings.mjs, records where the
// review stands in a stage file in the review directory, and prints JSON for
// its node. A refusal is a "blocked" stage, never a failed node, so one bad
// review parks its root instead of ending the run.
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { runCli } from "../../archon-shared/scripts/cli.mjs";
import { tryGitFacts } from "./review-facts.mjs";
import { at, exec, findings, gh, git, headOf, inputs, readJson, stage, step, writeJson } from "./review-io.mjs";
import { build, judged, judgePlan, saveJudge, mergePlan, settledLoop } from "./review-judge.mjs";
import { post } from "./review-post.mjs";

// review-pr step 4's scan. `base` is the merge base the diff uses, so the scan
// marks each finding the code already had before the pull request, and those
// post as minor notes instead of threads.
export function scanArgs({ registry, repo, dir, base }) {
  return [
    "scan",
    "--client=codex",
    `--registry=${registry}`,
    `--root=${repo}`,
    `--out=${at(dir, "scan.json")}`,
    `--base=${base}`,
  ];
}

// review-pr steps 1 to 4: resolve the head, refuse a second review, then diff,
// slots and scan. The directory is this run's own, so a rerun starts it fresh.
function prep({ repository, pr, issue, repo, registry, root }) {
  let pull;
  try {
    pull = JSON.parse(gh(["api", `repos/${repository}/pulls/${pr}`]));
  } catch (error) {
    return JSON.stringify({ state: "blocked", dir: "", head: "", blocked: error.message });
  }
  const head = pull.head.sha;
  const dir = join(root, `review-pr-${pr}-${head.slice(0, 12)}`);
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  const done = (value) => {
    stage(dir, "prep", value);
    return JSON.stringify({ dir, head, ...value });
  };
  try {
    const local = git(repo, ["rev-parse", "HEAD"]);
    if (local !== head) {
      throw new Error(`HEAD ${local} is not pull request #${pr}'s head ${head}`);
    }
    if (git(repo, ["status", "--porcelain"]) !== "") {
      throw new Error("the checkout has uncommitted paths; the scanner and reviewers read the working tree");
    }
    const page = `repos/${repository}/pulls/${pr}`;
    writeFileSync(at(dir, "reviews.json"), gh(["api", "--paginate", "--slurp", `${page}/reviews?per_page=100`]));
    const existing = findings(["existing", `--reviews=${at(dir, "reviews.json")}`]);
    if (existing.found) {
      const summary = `review ${existing.url} is already posted at ${existing.headSha}: ${existing.recommendation}`;
      return done({ state: "exists", summary });
    }
    git(repo, ["fetch", "-q", "origin", pull.base.ref]);
    const base = git(repo, ["merge-base", `origin/${pull.base.ref}`, "HEAD"]);
    const diffArgs = ["diff", "--unified=0", "--no-ext-diff", "--no-color", "--src-prefix=a/", "--dst-prefix=b/"];
    writeFileSync(at(dir, "unified0.diff"), exec("git", [...diffArgs, base, "HEAD"], repo));
    writeFileSync(at(dir, "pbi.json"), gh(["api", `repos/${repository}/issues/${issue}`]));
    const subIssues = `repos/${repository}/issues/${issue}/sub_issues?per_page=100`;
    writeFileSync(at(dir, "sub-issues.json"), gh(["api", "--paginate", "--slurp", subIssues]));
    const files = inputs(dir);
    const slots = findings(["slots", files.diff, files.pbi, files.subIssues, `--out=${at(dir, "slots.json")}`]);
    findings(scanArgs({ registry, repo, dir, base }));
    const scanned = findings(["violations", files.scan, files.diff, `--out=${at(dir, "violations.json")}`]);
    const { gitFacts, note } = tryGitFacts({ dir, repo, base, baseRef: pull.base.ref, head });
    writeJson(at(dir, "brief.json"), {
      pullRequest: Number(pr),
      url: pull.html_url,
      base,
      head,
      root: repo,
      gitFacts,
      slots: at(dir, "slots.json"),
      diff: at(dir, "unified0.diff"),
      violations: at(dir, "violations.json"),
      pbi: at(dir, "pbi.json"),
      subIssues: at(dir, "sub-issues.json"),
      instructions: ["AGENTS.md", "CLAUDE.md"].map((name) => join(repo, name)).filter((path) => existsSync(path)),
    });
    return done({ state: "ready", summary: `${slots.slots} slots, ${scanned.violations} scanner violations${note}` });
  } catch (error) {
    return done({ state: "blocked", blocked: error.message });
  }
}

export function reviewScope({ phase, dir, artifacts, pack, plugin }) {
  const pinned = realpathSync(plugin);
  const review = realpathSync(dir);
  const scopes = {
    stage_rules: join(realpathSync(pack), "archon-pbi", "stage-rules.md"),
    role: join(pinned, "agents", "read-standard.md"),
    skill: join(pinned, "skills", "review-pr", "SKILL.md"),
  };
  if (phase === "plan") {
    const root = realpathSync(readJson(at(review, "brief.json")).root);
    for (const [name, file] of Object.entries({
      brief: "brief.json", slots: "slots.json", diff: "unified0.diff", violations: "violations.json",
      pbi: "pbi.json", sub_issues: "sub-issues.json", facts: "git-facts.txt",
    })) {
      if (existsSync(at(review, file))) scopes[name] = at(review, file);
    }
    for (const [name, file] of Object.entries({ agents: "AGENTS.md", claude: "CLAUDE.md" })) {
      const location = join(root, file);
      if (existsSync(location)) scopes[name] = location;
    }
  } else if (phase === "merge") {
    rmSync(at(review, "merge.json"), { force: true });
    scopes.candidates = at(review, "candidates.json");
    scopes.plan = at(review, "plan.json");
  } else {
    throw new Error("Expected review phase plan or merge");
  }
  const manifest = join(realpathSync(artifacts), "review-files.json");
  rmSync(manifest, { force: true });
  writeFileSync(manifest, JSON.stringify(scopes), { flag: "wx" });
  return "";
}

export function saveReviewReply({ phase, dir }, reply) {
  if (phase !== "plan" && phase !== "merge") throw new Error("Expected review phase plan or merge");
  if (reply.outcome === "written" && typeof reply.payload === "string" && reply.payload.trim()) {
    writeFileSync(at(dir, `${phase}.json`), reply.payload, { flag: "wx" });
  }
  return "";
}

// `batches` checks the plan's shape and the largest body and inline comment
// the review can post before any judge runs. It also cuts the plan into the
// batch files that review-findings.mjs checks answers by (review-judge.mjs
// checkAnswers).
function planCheck({ dir }) {
  return step(dir, "plan", () => {
    if (!existsSync(at(dir, "plan.json"))) {
      throw new Error("the planner wrote no plan.json");
    }
    findings(["check-plan", inputs(dir).plan, `--slots=${at(dir, "slots.json")}`, `--violations=${at(dir, "violations.json")}`]);
    const cut = findings(["batches", inputs(dir).plan, `--head=${headOf(dir)}`, `--out-dir=${at(dir, "batches")}`]);
    return stage(dir, "plan", {
      state: "ready",
      batches: cut.batches.length,
      bodyBound: cut.body.bound,
      commentBound: cut.comment.bound,
    });
  });
}

runCli({
  url: import.meta.url,
  name: "review.mjs",
  commands: {
    prep,
    scope: reviewScope,
    "save-reply": (options) => saveReviewReply(options, JSON.parse(readFileSync(0, "utf8"))),
    "plan-check": planCheck,
    "judge-plan": judgePlan,
    "save-judge": (options) => saveJudge(options, JSON.parse(readFileSync(0, "utf8"))),
    judged,
    "judge-left": ({ dir }) => settledLoop(dir, "judge"),
    "merge-plan": mergePlan,
    build,
    "build-left": ({ dir }) => settledLoop(dir, "build"),
    post,
  },
});
