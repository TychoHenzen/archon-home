// Shows which modules a script loads from one folder, so a test can say where
// a script's dod-guard comes from. A script that loads nothing from the
// owner's checkout leaves `loaded()` empty whether or not that checkout exists
// on the machine the test runs on, so CI and the owner's machine give the same
// answer.
//
// `env` goes to the process under test, or to the bash node that starts it
// (testing/nodes.mjs runNode), because NODE_OPTIONS reaches every node
// process the environment reaches.
import { existsSync, readFileSync } from "node:fs";
import { join, posix } from "node:path";
import process from "node:process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { OWNER_DOD_GUARD } from "../dod-guard.mjs";
import { scratch } from "../testing.mjs";

const PRELOAD = pathToFileURL(fileURLToPath(new URL("./watch-loads-preload.mjs", import.meta.url))).href;

// The owner's whole dod-guard checkout, not only its plugin folder: a queue
// run's pin is meant never to read any of it.
export const OWNER_CHECKOUT = posix.dirname(posix.dirname(OWNER_DOD_GUARD));

// Returns { env, loaded }: the environment that makes a node process record
// the modules it loads from `folder`, and a function that lists the URL of
// each module recorded so far.
export function watchLoads(t, folder) {
  const log = join(scratch(t, "watch-loads-"), "loaded.txt");
  const options = [process.env.NODE_OPTIONS, `--import=${PRELOAD}`].filter(Boolean).join(" ");
  return {
    env: { NODE_OPTIONS: options, WATCH_LOADS_FOLDER: folder, WATCH_LOADS_LOG: log },
    loaded: () => (existsSync(log) ? readFileSync(log, "utf8").split(/\r?\n/u).filter(Boolean) : []),
  };
}
