// The bindings of the digest's tests of stopped bindings and stuck runs, as
// the trigger files hold them (testing/window-digest.mjs).
export const BUILD = { id: "dod-guard-pbi-build-queue", workflow: "pbi-build-queue", seconds: 900 };
export const METRICS = { id: "dod-guard-pbi-metrics", workflow: "pbi-metrics", seconds: 86_400 };
export const DISPATCH = { id: "dod-guard-pbi-dispatch", workflow: "pbi-dispatch", seconds: 900 };

export const rowOf = (digest, binding) => digest.workflows.find((row) => row.binding === binding);
