// A comparison session's rows, one per component, and its one lesson.

export const ROWS = [
  {
    id: "r1",
    component: "model",
    changed: "Run 2 ran on another model.",
    observed: "Run 2 skipped the readback.",
    where: "run 1 steps 2-3, run 2 steps 4-6",
    verdict: "confounded",
  },
  {
    id: "r2",
    component: "the stage's brief",
    changed: "Run 2 used an older brief.",
    observed: "Run 2 never read the issue back.",
    where: "run 2 step 5",
    verdict: "hurt",
  },
  {
    id: "r3",
    component: "the issue's text",
    changed: "Different issues.",
    observed: "Both read the issue first.",
    where: "run 1 step 1, run 2 step 1",
    verdict: "no observed effect",
  },
];
export const LESSON = {
  cue: "A stage that writes to GitHub, then declares.",
  change: "Read the text back before declaring.",
  component: "the stage's brief",
  evidence: ["r1", "r2"],
  confidence: "medium",
};
