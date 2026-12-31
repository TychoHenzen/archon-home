// Leave time inside the collect node's ten-minute limit to write its digest
// and return the collected result to Archon.
export const COLLECTION_BUDGET_MS = 8 * 60 * 1000;

function invoke(run, { command, args, options }) {
  try {
    return run(command, args, options);
  } catch (error) {
    if (error?.code !== "ETIMEDOUT") throw error;
    return { error };
  }
}

function withinBudget(run, { clock, deadline, expire }) {
  return (command, args, options = {}) => {
    const remaining = deadline - clock();
    if (remaining <= 0) expire();
    const timeout = Math.min(remaining, options.timeout ?? remaining);
    const reply = invoke(run, { command, args, options: { ...options, timeout: Math.max(1, Math.floor(timeout)) } });
    if (reply?.error?.code === "ETIMEDOUT" || clock() >= deadline) expire();
    return reply;
  };
}

export function collectionBudget({ clock = Date.now, started = clock() } = {}) {
  const deadline = started + COLLECTION_BUDGET_MS;
  let expired = false;
  const expire = () => {
    expired = true;
    throw Object.assign(new Error("daily review collection budget ended"), { collectionDeadline: true });
  };
  return {
    expired: () => expired || clock() >= deadline,
    run: (run) => withinBudget(run, { clock, deadline, expire }),
  };
}

// A collection deadline leaves earlier evidence intact; other errors still fail.
export function untilCollectionDeadline(action) {
  try {
    return action();
  } catch (error) {
    if (!error?.collectionDeadline) throw error;
    return null;
  }
}
