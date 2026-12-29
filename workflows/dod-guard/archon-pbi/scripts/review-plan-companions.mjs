// A final-round plan may include Godot C# UID sidecars that the trusted
// selector deliberately excluded. Never drop a trusted slot or guess one.
export function discardUidCompanions(plan, slots) {
  if (!Array.isArray(plan) || !Array.isArray(slots)) return [];
  const expected = new Set(slots.map((entry) => entry?.slot));
  const supplied = new Set(plan.map((entry) => entry?.slot));
  if (expected.has(undefined) || supplied.has(undefined) ||
      expected.size !== slots.length || supplied.size !== plan.length ||
      [...expected].some((slot) => !supplied.has(slot))) return [];
  const extra = plan.filter(({ slot }) => !expected.has(slot));
  if (extra.some(({ slot }) => typeof slot !== "string" ||
      !slot.startsWith("file:") || !slot.endsWith(".cs.uid") ||
      !expected.has(slot.slice(0, -4)))) return [];
  for (let index = plan.length - 1; index >= 0; index--) {
    if (!expected.has(plan[index].slot)) plan.splice(index, 1);
  }
  return extra.map(({ slot }) => `removed untrusted generated companion slot ${slot}; its source slot remains`);
}
