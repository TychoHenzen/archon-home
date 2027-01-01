function blocked(blocked, unblocksWhen) {
  return { outcome: "blocked", blocked, unblocks_when: unblocksWhen };
}

function renderedBuild(raw) {
  if (raw.show?.outcome !== "advanced") return raw.show ?? null;
  if (raw.renderFinish?.outcome !== "ready") return raw.renderFinish ?? null;
  return raw.buildSubmit ?? null;
}

function rendered(raw) {
  const start = raw.renderStart;
  if (!start) return null;
  if (start.outcome === "skip") return raw.buildSubmit ?? null;
  if (start.outcome !== "ready") return start;
  return renderedBuild(raw);
}

function testFirst(raw) {
  const start = raw.tddStart;
  if (start.outcome !== "ready") return start;
  if (raw.tddState === null) return null;
  if (raw.tddState.state === "blocked") {
    return {
      ...blocked(
        raw.tddState.blocked,
        "Someone corrects the example on the issue, or the code it needs, " +
          "then sends the root back to implementation.",
      ),
      summary: start.summary,
    };
  }
  if (raw.tddFinish?.outcome !== "ready") return raw.tddFinish ?? null;
  return rendered(raw);
}

function plain(raw) {
  if (raw.plainStart.outcome !== "ready") return raw.plainStart;
  if (raw.implement?.outcome !== "advanced") return raw.implement ?? null;
  if (raw.plainFinish?.outcome !== "ready") return raw.plainFinish ?? null;
  return rendered(raw);
}

function plannedTicket(raw) {
  if (raw.start === null) return null;
  if (raw.start.outcome !== "ready") return raw.start;
  if (raw.tasks?.state === "plan-defect") {
    return { outcome: "plan-defect", blocked: raw.tasks.blocked, summary: raw.tasks.blocked };
  }
  if (raw.tasks?.state === "blocked") {
    return blocked(
      raw.tasks.blocked,
      "Someone corrects that task's step plan on the issue or implements the task by hand.",
    );
  }
  return raw.finish;
}

export function nextTicket(raw) {
  if (raw.tddStart) return testFirst(raw);
  if (raw.plainStart) return plain(raw);
  return plannedTicket(raw);
}
