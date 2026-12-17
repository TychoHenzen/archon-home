// How much room the disk has left, so the dispatch run can hold its stages
// back before the disk is full, as memory.mjs does for memory.
//
// On 2026-12-17 drive C: reached 0 bytes. Every run then died at whatever it
// was writing, stayed listed as running, and put its own card in the owner's
// attention queue, when the owner had one thing to do: free some space.
import { statfsSync } from "node:fs";
import { homedir } from "node:os";

const MB = 1024 * 1024;

// ASSUMPTION: 5 GB is room for the runs already under way to finish and for
// the owner to be told. Nobody has measured what one run needs. This laptop
// worked with 7.8 GB and 8.9 GB free in December 2026, so a higher reserve
// would stop the queues on days they can work.
export const DISK_RESERVE_MB = 5 * 1024;

// Every reason a full disk gives starts this way.
export const LOW_DISK = "This machine is low on disk space";

// The space left on the drive that holds `path`, in whole megabytes, or null
// when the machine does not say.
// ASSUMPTION: Archon's home, the checkouts and the temp folder share one
// drive, as they do on this laptop, so one drive answers for all of them.
export function freeDiskMb(path = homedir(), read = statfsSync) {
  try {
    const { bavail, bsize } = read(path);
    return Math.floor((bavail * bsize) / MB);
  } catch {
    return null;
  }
}

// Why the disk has too little room to start a run, or "" when it has enough.
// An unanswered question (null) is no reason to hold work back.
export function diskShortfall(free, reserve = DISK_RESERVE_MB) {
  if (free === null || free >= reserve) {
    return "";
  }
  return `${LOW_DISK} (${free} MB free, below the ${reserve} MB the queues keep free), so nothing starts until there is room`;
}
