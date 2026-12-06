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

const wrong = (detail) => ({ outcome: "wrong", detail });
const red = (detail) => ({ outcome: "red", detail });

// The tester's diff, before anything is built: exactly one new case, and
// nothing taken away. `scenes` are the smoke scenes the turn adds; `tagged`
// says whether a changed unit test file carries the example's trait.
export function caseVerdict({ cases, scenes, tagged, id }) {
  if (cases.hidden) {
    return wrong(
      "a new test takes its cases from [MemberData] or [ClassData], which hides how many it adds. Write the one case as a [Fact] or a single [InlineData] row.",
    );
  }
  if (cases.removed > 0) {
    return wrong(`the turn removed ${cases.removed} existing test case(s). The tester only adds, one case per turn.`);
  }
  const added = cases.added + scenes.length;
  if (added === 0) {
    return wrong("the turn added no test case: no [Fact], [Property] or [InlineData] row in UnitTests/, and no new scene in Game/Smoke/.");
  }
  if (added > 1) {
    return wrong(`the turn added ${added} test cases. Add exactly one per turn: the smallest one that fails.`);
  }
  if (scenes.length === 0 && !tagged) {
    return wrong(`the new test does not carry [Trait("Example", "${id}")].`);
  }
  return null;
}

// The red verdict once the one new case is built and run. `build` is the
// compile ({ok, output}); `all` is the whole unit run and `own` the run of
// the example's tagged tests, both {failed, total, output} and null when the
// build failed; `smoke` is the smoke run ({failing, output}), or null when
// the new case is a unit test.
export function redVerdict({ scene, build, all, own, smoke, id }) {
  if (!build.ok) {
    const { codes, lines } = compileErrors(build.output);
    if (codes.length > 0 && codes.every((code) => MISSING_NAME.has(code))) {
      return red(`the new test does not compile yet, for names the code lacks: ${shown(lines)}`);
    }
    const why = lines.length > 0 ? shown(lines) : tail(build.output, 800);
    return wrong(`the test does not compile, for a reason other than a missing name: ${why}`);
  }
  if (all.total === 0) {
    return wrong(`the unit run printed no result: ${tail(all.output, 800)}`);
  }
  if (scene) {
    if (all.failed > 0) {
      return wrong(`${all.failed} unit test(s) fail, and with a new smoke check every unit test must still pass: ${tail(all.output, 800)}`);
    }
    if (!smoke.failing.includes(scene)) {
      return wrong(`the new smoke check ${scene} passes already, so it pins nothing the code lacks.`);
    }
    const others = smoke.failing.filter((name) => name !== scene);
    if (others.length > 0) {
      return wrong(`other smoke checks fail too, and only the new one may: ${others.join(", ")}`);
    }
    return red(`the new smoke check ${scene} fails: ${tail(smoke.output, 800)}`);
  }
  if (all.failed === 0) {
    return wrong("the new test passes already, so it pins nothing the code lacks. Write a case the code gets wrong today.");
  }
  if (all.failed > 1) {
    return wrong(`${all.failed} unit tests fail, and only the new one may: ${failures(all.output, 800)}`);
  }
  if (own.failed !== 1) {
    return wrong(`the one failing test is not the new test tagged [Trait("Example", "${id}")]: ${failures(all.output, 800)}`);
  }
  return red(`the new test fails: ${failures(own.output)}`);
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

const under = (path, roots) => roots.some((root) => path.startsWith(root));

// Godot writes these beside a new script or asset on import; the gates make
// them, so any role may carry them.
export const isSidecar = (path) => /\.(uid|import)$/u.test(path);

// The tester's changes outside the test folders.
export const outsideTests = (changed, roots) => changed.filter((path) => !under(path, roots));

// The implementer's or the refactorer's changes inside them.
export const insideTests = (changed, roots) => changed.filter((path) => under(path, roots) && !isSidecar(path));

// One line of a session's own words, safe for a commit subject.
export function oneLine(text, size = 72) {
  const line = String(text ?? "")
    .replace(/\s+/gu, " ")
    .trim();
  return line.length > size ? `${line.slice(0, size - 3).trimEnd()}...` : line;
}
