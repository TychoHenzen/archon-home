// What the spec build's checks conclude from git, dotnet and Godot output
// (tdd.mjs says what the build is). tdd-cli.mjs runs the commands; these
// pure functions read what they printed and say whether a turn did what its
// role allows.

// Compile errors that say only that a name the test uses does not exist yet:
// the test pins a type, member or signature the implementer still has to add.
export const MISSING_NAME = new Set(["CS0103", "CS0117", "CS0234", "CS0246", "CS1061", "CS1501", "CS1729", "CS7036"]);

export function compileErrors(output) {
  const codes = new Set();
  const lines = new Set();
  for (const line of String(output).split(/\r?\n/u)) {
    const code = /\berror (CS\d{4})\b/u.exec(line)?.[1];
    if (code) {
      codes.add(code);
      lines.add(line.trim());
    }
  }
  return { codes: [...codes], lines: [...lines] };
}

// dotnet test's summary line. A run that printed none (a filter that matched
// nothing, or a test host that crashed) counts no tests.
export function testCounts(output) {
  const match = /Failed:\s*(\d+),\s*Passed:\s*(\d+),\s*Skipped:\s*(\d+),\s*Total:\s*(\d+)/u.exec(String(output));
  if (!match) {
    return { failed: 0, total: 0 };
  }
  return { failed: Number(match[1]), total: Number(match[4]) };
}

// The smoke checks a smoke run says failed, by the scene name the runner prints.
export function failingSmoke(output) {
  return [...String(output).matchAll(/(\S+) never printed SMOKE OK/gu)].map((match) => match[1]);
}

// The last part of a long output, which is where dotnet and Godot say what failed.
export function tail(text, size = 1500) {
  const trimmed = String(text).trim();
  return trimmed.length > size ? `...${trimmed.slice(-size)}` : trimmed;
}

const shown = (lines) => tail(lines.slice(0, 4).join("\n"), 800);

// dotnet test opens with a banner of paths and versions, so a failure report
// starts at its first "Failed <test>" line and keeps what follows.
export function failures(output, size = 1200) {
  const text = String(output).trim();
  const at = text.search(/^\s*Failed \S/mu);
  if (at < 0) {
    return tail(text, size);
  }
  const report = text.slice(at).trim();
  return report.length > size ? `${report.slice(0, size)}...` : report;
}

// One test case per [Fact] or [Property], and per [InlineData] row. A
// [MemberData] or [ClassData] source hides how many cases it holds.
const CASE = /[[,]\s*(?:Xunit\.)?(?:Fact|Property|InlineData)\b/gu;
const HIDDEN = /[[,]\s*(?:Xunit\.)?(?:MemberData|ClassData)\b/u;

// The cases a `git diff -U0` of the unit tests adds and removes, read from
// the attribute lines alone.
export function caseCount(diff) {
  let added = 0;
  let removed = 0;
  let hidden = false;
  for (const line of String(diff).split(/\r?\n/u)) {
    const sign = line[0];
    const code = line.slice(1).trimStart();
    if ((sign !== "+" && sign !== "-") || line.startsWith("+++") || line.startsWith("---") || !code.startsWith("[")) {
      continue;
    }
    const count = [...code.matchAll(CASE)].length;
    if (sign === "+") {
      added += count;
      hidden ||= HIDDEN.test(code);
    } else {
      removed += count;
    }
  }
  return { added, removed, hidden };
}

export const wrong = (detail) => ({ outcome: "wrong", detail });
const red = (detail) => ({ outcome: "red", detail });

// The lines a `git diff --numstat` of the test folders says the turn took
// away or changed. A binary file prints "-", which counts as one.
export function linesRemoved(numstat) {
  let removed = 0;
  for (const line of String(numstat).split(/\r?\n/u)) {
    const count = line.split("\t")[1];
    if (count !== undefined) {
      removed += count === "-" ? 1 : Number(count);
    }
  }
  return removed;
}

// The tester's diff, before anything is built: at most one case more than
// it takes away, and a reason for every existing line it changed. An issue
// that changes a requirement makes the old cases for it wrong, so the tester
// rewrites or removes them (owner, 2026-12-07: write-off #128 was parked
// because no role could retire tests that expected what the issue removes).
// `scenes` are the smoke scenes the turn adds, and `smoke` says whether it
// changed anything in Game/Smoke/. `tagged` says whether a changed unit test
// file carries the example's trait. `edited` is how many existing test lines
// the turn changed or removed, and `retired` is the tester's reason for them.
export function caseVerdict({ cases, scenes, smoke, tagged, edited, retired, id }) {
  if (cases.hidden) {
    return wrong(
      "a new test takes its cases from [MemberData] or [ClassData], which hides how many it adds. Write the one case as a [Fact] or a single [InlineData] row.",
    );
  }
  if (edited > 0 && !String(retired ?? "").trim()) {
    return wrong(
      `the turn changed or removed ${edited} line(s) of existing tests and gave no reason. Name in \`retired\` each existing case you rewrote or removed, and what in the issue makes it wrong.`,
    );
  }
  const more = cases.added + scenes.length - cases.removed;
  if (more > 1) {
    return wrong(`the turn adds ${more} more test cases than it removes. Add at most one new case per turn: the smallest one that fails.`);
  }
  if (!smoke && !tagged) {
    return wrong(`no unit test file the turn changed carries [Trait("Example", "${id}")]. Tag the case you added or rewrote.`);
  }
  return null;
}

// The red verdict once the turn's tests are built and run. `build` is the
// compile ({ok, output}); `all` is the whole unit run and `own` the run of
// the example's tagged tests, both {failed, total, output} and null when the
// build failed; `smoke` is the smoke run ({failing, output}), or null when
// the turn changed nothing in Game/Smoke/; `scene` is the smoke scene the
// turn added, or "". The tester changes only tests, so a smoke check that
// fails here fails because of what the turn wrote.
export function redVerdict({ scene, build, all, own, smoke, id }) {
  if (!build.ok) {
    const { codes, lines } = compileErrors(build.output);
    if (codes.length > 0 && codes.every((code) => MISSING_NAME.has(code))) {
      return red(`the test does not compile yet, for names the code lacks: ${shown(lines)}`);
    }
    const why = lines.length > 0 ? shown(lines) : tail(build.output, 800);
    return wrong(`the test does not compile, for a reason other than a missing name: ${why}`);
  }
  if (all.total === 0) {
    return wrong(`the unit run printed no result: ${tail(all.output, 800)}`);
  }
  if (all.failed !== own.failed) {
    return wrong(
      `${all.failed - own.failed} failing unit test(s) do not carry [Trait("Example", "${id}")]. Only a case this turn added or rewrote may fail, so tag each case you rewrote, and leave alone a case the issue does not make wrong: ${failures(all.output, 800)}`,
    );
  }
  const failing = smoke?.failing ?? [];
  if (scene && !failing.includes(scene)) {
    return wrong(`the new smoke check ${scene} passes already, so it pins nothing the code lacks.`);
  }
  if (all.failed === 0 && failing.length === 0) {
    return wrong("every test passes already, so the turn pins nothing the code lacks. Write or rewrite a case the code gets wrong today.");
  }
  const seen = [];
  if (all.failed > 0) {
    seen.push(`${all.failed} test(s) of ${id} fail: ${failures(own.output)}`);
  }
  if (failing.length > 0) {
    seen.push(`the smoke check(s) ${failing.join(", ")} fail: ${tail(smoke.output, 800)}`);
  }
  return red(seen.join("\n"));
}

// A refactor turn that changed the tests: the refactorer may restructure
// them, and rename what a production rename renamed, but which cases exist
// is the tester's call (owner, 2026-12-07). So the turn leaves as many unit
// cases and smoke scenes as it found. `cases` is caseCount of the turn's
// diff, and `scenes` counts the smoke scenes it added and removed. Whether a
// case still expects the same thing is beyond a script: the gates run every
// case, and the pull request's review reads the diff.
export function refactoredTestsVerdict({ cases, scenes }) {
  if (cases.hidden) {
    return wrong(
      "the refactor moved test cases into [MemberData] or [ClassData], which hides how many cases there are. Keep each case a [Fact] or an [InlineData] row.",
    );
  }
  if (cases.added !== cases.removed) {
    return wrong(
      `the refactor added ${cases.added} unit test case(s) and removed ${cases.removed}. A refactoring may restructure tests but leaves the same cases: adding or removing one is the tester's step.`,
    );
  }
  if (scenes.added !== scenes.removed) {
    return wrong(
      `the refactor added ${scenes.added} smoke scene(s) and removed ${scenes.removed}. A refactoring leaves the same smoke checks: adding or removing one is the tester's step.`,
    );
  }
  return null;
}

// The tester's `frame` declaration: only a rendered frame of the game can
// show what is left of the example, so the implementer builds it with no
// failing test and the render check judges it. The turn changes nothing, and
// the repository needs a render check (render.mjs RENDER_PROFILES), which
// `rendered` says. `changed` is what the turn left in the checkout.
export function frameVerdict({ changed, rendered, id, repository, summary }) {
  if (changed.length > 0) {
    return wrong(`the tester declared ${id} frame-only but changed files: ${changed.slice(0, 5).join(", ")}. A frame turn changes nothing.`);
  }
  if (!rendered) {
    return {
      outcome: "blocked",
      detail: `the tester found that only a rendered frame of the game can show ${id}, but ${repository} has no render check that would show it.`,
    };
  }
  return { outcome: "frame", detail: oneLine(summary, 900) || `only a rendered frame of the game can show ${id}` };
}

export const under = (path, roots) => roots.some((r) => path.startsWith(r));

// Godot writes these beside a new script or asset on import; the gates make
// them, so any role may carry them.
export const isSidecar = (path) => /\.(uid|import)$/u.test(path);

// The tester's changes outside the test folders.
export const outsideTests = (changed, roots) => changed.filter((path) => !under(path, roots));

// The implementer's or the refactorer's changes inside them. The
// implementer may make none; the refactorer's are judged by
// refactoredTestsVerdict.
export const insideTests = (changed, roots) => changed.filter((path) => under(path, roots) && !isSidecar(path));

// One line of a session's own words, safe for a commit subject.
export function oneLine(text, size = 72) {
  const line = String(text ?? "")
    .replace(/\s+/gu, " ")
    .trim();
  return line.length > size ? `${line.slice(0, size - 3).trimEnd()}...` : line;
}
