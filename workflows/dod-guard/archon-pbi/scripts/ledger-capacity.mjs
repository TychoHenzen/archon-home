// The capacity Archon holds for a queue's resource: what a fire that declares
// another one is refused for, and what a recent fire it accepted shows.

// Archon fixes a resource's capacity the first time a fire takes a slot on it,
// and refuses every later fire that declares another number.
export const CAPACITY_CONFLICT = "resource_capacity_conflict";

// A fire Archon admitted, skipped or queued passed the capacity check, so the
// capacity it declared is the one Archon holds.
const ACCEPTED = new Set(["admitted", "skipped", "queued"]);

// ASSUMPTION: the capacity Archon holds shows in one of a binding's few newest
// fires it did not refuse; looking further costs an inspect call per fire.
const HELD_LOOKBACK = 5;

// Why Archon refused a fire, in words the owner can act on.
export function refusalOf({ error, resource, capacity, held }) {
  if (error !== CAPACITY_CONFLICT) {
    return `${error || "it gave no reason"}`;
  }
  const declared = capacity ?? "another number";
  if (held === null || held === undefined) {
    return `it holds ${resource} at a capacity other than the ${declared} the binding declares. Set the binding's capacity to the one the resource first ran with, or give it a new resource name.`;
  }
  return `it holds ${resource} at capacity ${held}, and the binding declares ${declared}. Set the binding's capacity to ${held}, or give it a new resource name.`;
}

// The capacity that a fire of the binding declared, when Archon accepted that
// fire, or null.
function acceptedCapacity(binding, inspected) {
  const entry = (inspected.bindings ?? []).find((row) => row.bindingId === binding.name);
  const accepted =
    entry?.status === "complete" && ACCEPTED.has(entry.requestStatus) && entry.intent?.resource === binding.resource;
  return accepted && Number.isInteger(entry.intent.capacity) ? entry.intent.capacity : null;
}

// The capacity Archon holds for the binding's resource: the one a recent fire
// of the binding declared when Archon accepted it, or null when none of the
// newest such fires shows it. `inspect` reads one receipt in full.
export function heldCapacity(binding, receipts, inspect) {
  const refused = (receipt) => (receipt.refusedBindings ?? []).some((row) => row.bindingId === binding.name);
  const fires = receipts.filter((receipt) => receipt.sourceInstanceId === binding.name && !refused(receipt));
  for (const receipt of fires.slice(0, HELD_LOOKBACK)) {
    const capacity = acceptedCapacity(binding, inspect(receipt.id));
    if (capacity !== null) {
      return capacity;
    }
  }
  return null;
}
