// Leave time inside the collect node's ten-minute limit to write its digest
// and return the collected result to Archon.
export const COLLECTION_BUDGET_MS = 8 * 60 * 1000;

export function collectionBudget({ clock = Date.now, started = clock() } = {}) {
  const deadline = started + COLLECTION_BUDGET_MS;
  let expired = false;
  return {
    expired: () => expired || clock() >= deadline,
    run: (run) => (command, args, options = {}) => {
      const remaining = deadline - clock();
      if (remaining <= 0) {
        expired = true;
        throw Object.assign(new Error("daily review collection budget ended"), { collectionDeadline: true });
      }
      let reply;
      try {
        const timeout = Math.min(remaining, options.timeout ?? remaining);
        reply = run(command, args, { ...options, timeout: Math.max(1, Math.floor(timeout)) });
      } catch (error) {
        if (error?.code !== "ETIMEDOUT") throw error;
        expired = true;
        throw Object.assign(new Error("daily review collection budget ended"), { collectionDeadline: true });
      }
      if (reply?.error?.code === "ETIMEDOUT" || clock() >= deadline) {
        expired = true;
        throw Object.assign(new Error("daily review collection budget ended"), { collectionDeadline: true });
      }
      return reply;
    },
  };
}
