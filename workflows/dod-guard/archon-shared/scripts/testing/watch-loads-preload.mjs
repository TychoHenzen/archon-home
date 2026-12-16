// Preloaded with `node --import` by watch-loads.mjs. Appends the URL of every
// module the process loads from the folder in WATCH_LOADS_FOLDER to the file in
// WATCH_LOADS_LOG, one per line, and changes nothing about the load itself.
//
// ASSUMPTION: Node 22.15 or later, which has module.registerHooks. CI's
// `node-version: 22` takes the newest 22, and the owner runs Node 24.
import { appendFileSync } from "node:fs";
import { registerHooks } from "node:module";
import process from "node:process";
import { pathToFileURL } from "node:url";

// A file URL names a Windows drive in either case, so the two are compared in
// lower case.
const inside = `${pathToFileURL(process.env.WATCH_LOADS_FOLDER).href}/`.toLowerCase();
const log = process.env.WATCH_LOADS_LOG;

registerHooks({
  load(url, context, nextLoad) {
    if (url.toLowerCase().startsWith(inside)) {
      appendFileSync(log, `${url}\n`);
    }
    return nextLoad(url, context);
  },
});
