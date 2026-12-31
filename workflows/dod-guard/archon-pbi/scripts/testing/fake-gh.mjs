// A fake gh for the tests that run a script as a child process and need to
// see what it posts. `fakeGh(dir, replies)` returns the environment that
// loads fake-gh-preload.mjs into the child, and `calls()` to read back every
// gh call it made: its arguments, and the text of each file it named with
// --input or --body-file at that moment.
//
// `replies` is a list of [text, stdout]. The first one whose text is in a
// call's arguments, joined by spaces, answers it, and a call no reply names
// gets empty output with exit 0. A response array is consumed in order, then repeats its last response.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";

const PRELOAD = new URL("./fake-gh-preload.mjs", import.meta.url).href;

export function fakeGh(dir, replies = []) {
  const log = join(dir, "fake-gh-calls.jsonl");
  const answers = join(dir, "fake-gh-replies.json");
  writeFileSync(log, "");
  writeFileSync(answers, JSON.stringify(replies));
  const options = [process.env.NODE_OPTIONS, `--import=${PRELOAD}`];
  return {
    env: {
      NODE_OPTIONS: options.filter(Boolean).join(" "),
      FAKE_GH_LOG: log,
      FAKE_GH_REPLIES: answers,
    },
    calls: () =>
      readFileSync(log, "utf8")
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line)),
  };
}
