// A final-round plan may include Godot C# UID sidecars that the trusted
// selector deliberately excluded. Never drop a trusted slot or guess one.
function hasUniqueSlots(entries, size) {
  const slots = entries.map((entry) => entry?.slot);
  return !slots.includes(undefined) && new Set(slots).size === size;
}

function hasRequiredSlots(expected, supplied) {
  return [...expected].every((slot) => supplied.has(slot));
}

function isAuthorizedCompanion({ slot }, expected) {
  return typeof slot === "string" &&
    slot.startsWith("file:") &&
    slot.endsWith(".cs.uid") &&
    expected.has(slot.slice(0, -4));
}

export function discardUidCompanions(plan, slots) {
  if (!Array.isArray(plan) || !Array.isArray(slots)) return [];
  if (!hasUniqueSlots(slots, slots.length) || !hasUniqueSlots(plan, plan.length)) return [];
  const expected = new Set(slots.map(({ slot }) => slot));
  const supplied = new Set(plan.map(({ slot }) => slot));
  if (!hasRequiredSlots(expected, supplied)) return [];
  const extra = plan.filter(({ slot }) => !expected.has(slot));
  if (!extra.every((entry) => isAuthorizedCompanion(entry, expected))) return [];
  for (let index = plan.length - 1; index >= 0; index--) {
    if (!expected.has(plan[index].slot)) plan.splice(index, 1);
  }
  return extra.map(({ slot }) => `removed untrusted generated companion slot ${slot}; its source slot remains`);
}
