// A queue's pick starts a few hundred processes in a row, and the steps after it start agent sessions.
// On a machine that is out of memory every one of those starts pages, and on 2026-12-09 and 2026-12-10
// fifteen queue runs failed that way while a game held 8 to 16 GB of this laptop's 32: the pick took
// three to five times its usual two minutes and passed its ten minute limit, and Archon timed out
// creating two workspaces. So a pick first asks how much memory is available, and when too little is,
// it skips this tick instead of failing, as it does for a low GitHub API budget (gh-budget.mjs). The
// next tick asks again.
import { freemem } from "node:os";

const MB = 1024 * 1024;

// ASSUMPTION: under 1024 MB available means the machine is paging hard. Nobody measured it during the
// failed runs. The laptop had about 4400 MB available with the queues running and no game open, so a
// reserve this low never skips a tick on an ordinary day. pick writes what it measured to memory.json,
// so the folders of runs that still fail say what the reserve should be.
export const RESERVE_MB = 1024;

// Every reason low memory gives starts this way, so daily-review can count the ticks it cost.
export const LOW_MEMORY = "This machine is low on memory";

// The memory a new process can use without paging, in whole megabytes. On Windows os.freemem() is the
// available memory, which counts the standby cache as well as the free pages.
export function availableMb(read = freemem) {
  return Math.floor(read() / MB);
}

// Why the machine has too little memory to start a pick, or "" when it has enough.
export function memoryShortfall(available, reserve = RESERVE_MB) {
  if (available >= reserve) {
    return "";
  }
  return `${LOW_MEMORY} (${available} MB available, below the ${reserve} MB a queue keeps free), so this tick waits for the next`;
}
