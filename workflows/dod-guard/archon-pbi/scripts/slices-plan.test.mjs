// A split that would lose part of the request, or that could not be built in
// order, is refused with every fault named.
import assert from "node:assert/strict";
import { test } from "node:test";
import { bodyLines, lineNumbers, numberedText } from "./slices-lines.mjs";
import { planProblems } from "./slices-plan.mjs";
import { LABELS } from "./testing/slices-github.mjs";
import { planOf, REQUEST, sliceBody } from "./testing/slices-issue.mjs";

const problems = (plan, original = REQUEST) => planProblems(plan, { original, known: LABELS });
// The plan with `change` applied to the slice `key`.
const changed = (key, change, fields = {}) => {
  const plan = planOf(fields);
  return { ...plan, slices: plan.slices.map((slice) => (slice.key === key ? { ...slice, ...change } : slice)) };
};

test("the plan of the example has no fault", () => {
  assert.deepEqual(problems(planOf()), []);
});

test("every line of the request is taken by a slice, the context or a drop with a reason", () => {
  assert.deepEqual(problems(changed("parts", { lines: "3" })), [
    "no slice takes line 4: A part should show its part value next to its scrap value.",
  ]);
  assert.deepEqual(problems(planOf({ context: "", dropped: [{ lines: "8", why: "#11 owns it." }] })), []);
  assert.deepEqual(problems(planOf({ context: "", dropped: [{ lines: "8" }] })), [
    "lines 8 are dropped with no reason",
  ]);
  assert.deepEqual(problems(planOf({ context: "8, 40" })), ["the issue has no line 40"]);
});

test("a slice waits only for slices before it, and the one that shows the whole waits for all", () => {
  assert.match(
    problems(changed("boxes", { needs: ["parts"] })).join("\n"),
    /boxes needs parts, which is not a slice listed before it/u,
  );
  assert.deepEqual(problems(changed("parts", { needs: [] })), [
    "parts shows the parts together, so it must need boxes too",
  ]);
  assert.deepEqual(problems(changed("parts", { needs: [] }, { whole: { none: "Neither changes the other." } })), []);
  assert.match(
    problems(planOf({ whole: { slice: "parts", criterion: "E9: other" } })).join(),
    /no acceptance line that reads "E9: other"/u,
  );
  assert.match(problems(planOf({ whole: {} })).join(), /"whole" names neither/u);
});

test("a slice needs its labels, an example or the chore kind, and a body the build can take", () => {
  assert.match(
    problems(changed("boxes", { labels: ["Prio 3 - Normal", "Effort 13 - Epic", "enhancement"] })).join(),
    /below Effort 13/u,
  );
  assert.match(
    problems(changed("boxes", { labels: ["Prio 3 - Normal", "Effort 3 - Medium", "odd"] })).join(),
    /no label odd/u,
  );
  const chore =
    "<!-- archon:spec kind=chore -->\n\n## Goal\n\nx\n\n## Acceptance criteria\n\n- [ ] `npm run lint` exits 0\n";
  assert.deepEqual(problems(changed("boxes", { body: chore })), []);
  assert.match(
    problems(changed("boxes", { body: chore.replace("chore", "bug") })).join(),
    /no chore and has no example/u,
  );
  assert.match(
    problems(changed("boxes", { body: `${chore}\n## Request\n\n> x\n` })).join(),
    /leave ## Request to the script/u,
  );
});

test("only a split with 5 slices may leave one that is an epic itself", () => {
  const labels = ["Prio 3 - Normal", "Effort 13 - Epic", "enhancement"];
  const [boxes, parts] = planOf().slices;
  const more = ["bins", "racks", "tanks"].map((key) => ({ ...boxes, key }));
  const whole = { none: "Neither changes the other." };
  assert.deepEqual(problems(planOf({ slices: [{ ...boxes, labels }, parts, ...more], whole })), []);
  assert.match(problems(planOf({ slices: [{ ...boxes, labels }, parts], whole })).join(), /below Effort 13/u);
});

test("a split has 2 to 5 slices", () => {
  const [first] = planOf().slices;
  for (const slices of [undefined, [first], Array.from({ length: 6 }, () => first)]) {
    assert.match(problems(planOf({ slices })).join(), /a split has 2 to 5 slices/u);
  }
});

const SPEC = sliceBody(
  "E1",
  "the boxes show their worth.",
  "\n- [ ] E2: the parts show their worth.\n- [ ] Keeps: the grade still shows.",
).replace("\n\n## Goal", "\n\n## Request\n\n> A box and a part.\n\n## Goal");
const lineOf = (text) => bodyLines(SPEC).find((line) => line.text.includes(text)).number;

test("a spec is cut by its own sections, never by the request that a sibling may deliver", () => {
  assert.equal(bodyLines(SPEC).find(({ text }) => text.includes("A box and a part")).counts, false);
  assert.match(numberedText(SPEC), /^ +> A box and a part\.$/mu);
  assert.equal(bodyLines(REQUEST).find(({ text }) => text.includes("A box should")).counts, true);
});

test("a spec's result goes to one slice word for word, and a Keeps line may go to each", () => {
  const counted = bodyLines(SPEC)
    .filter(({ counts }) => counts)
    .map(({ number }) => number);
  const [e1, e2, keeps] = ["- [ ] E1:", "- [ ] E2:", "Keeps:"].map(lineOf);
  const rest = counted.filter((number) => ![e2, keeps].includes(number)).join(",");
  const keeping = "\n- [ ] Keeps: the grade still shows.";
  const cut = (parts) => {
    const plan = planOf({ context: "" });
    const [boxes, second] = plan.slices;
    boxes.body = sliceBody("E1", "the boxes show their worth.", keeping);
    boxes.lines = `${rest},${keeps}`;
    second.body = sliceBody("E2", "the parts show their worth.", keeping);
    second.lines = `${e2},${keeps}`;
    return { ...plan, slices: [boxes, { ...second, ...parts }] };
  };
  assert.deepEqual(problems(cut({}), SPEC), []);
  assert.match(
    problems(cut({ lines: `${e1},${e2}` }), SPEC).join("\n"),
    /is one result, so one slice delivers it, not boxes and parts/u,
  );
  const hidden = { ...cut({ lines: String(keeps) }), context: String(e2) };
  assert.match(problems(hidden, SPEC).join("\n"), /line \d+ is part of the spec's results, so it cannot be context/u);
  const loose = cut({ body: sliceBody("E2", "the parts show something.") });
  assert.match(problems(loose, SPEC).join("\n"), /parts takes line \d+ but its body does not hold it word for word/u);
});

test("a heading with nothing under it is itself a request, and a heading over text is not", () => {
  const counts = (body) =>
    bodyLines(body)
      .filter((line) => line.counts)
      .map(({ number }) => number);
  assert.deepEqual(counts("## Idea\n\n### Doors show their lock\n\n### Lamps dim\n\nThey dim at night."), [3, 7]);
});

test("line numbers read as numbers and ranges, and anything else is refused", () => {
  assert.deepEqual(lineNumbers("3-5, 9"), [3, 4, 5, 9]);
  assert.deepEqual(lineNumbers(undefined), []);
  for (const wrong of ["5-3", "x", "1-"]) {
    assert.throws(() => lineNumbers(wrong), /is not a line number/u);
  }
});
