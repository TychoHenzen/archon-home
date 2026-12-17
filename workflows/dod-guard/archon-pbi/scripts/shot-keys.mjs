// Which keys of a shot the capture tool knows, read from the tool's own scene
// script. The render check runs the default branch's tool on both sides, so a
// key that tool does not read is ignored without a word (archon-home #179).
import { callsIn, cleanLine, functionsOf } from "./gdscript.mjs";

// ASSUMPTION: a tool knows the keys its scene script reads from a shot, as
// `shot.has("key")`, `shot.get("key", ...)`, `shot["key"]` or `shot.key`, and
// from a key it passes to a function. A script that keeps shots another way
// makes readShotKeys throw, so the check never guesses what a tool knows.
const MAX_DEPTH = 4;
const ARGUMENT = /^(\w+)(?:\.get\(\s*"(\w+)"[^)]*\)|\["(\w+)"\]|\.(\w+))?$/u;

// The variable that holds one shot: the one a `for` loop takes from the list
// that JSON.parse_string filled, and the function that loop is in.
function rootOf(funcs, text) {
  const list = /(\w+)\s*=\s*JSON\.parse_string\(/u.exec(text)?.[1];
  if (!list) {
    throw new Error("it never fills a list of shots with JSON.parse_string");
  }
  const loop = new RegExp(`\\bfor\\s+(\\w+)\\s+in\\s+${list}\\b`, "u");
  for (const func of funcs.values()) {
    const found = loop.exec(func.body);
    if (found) {
      return { fn: func.name, name: found[1], path: "" };
    }
  }
  throw new Error(`it never loops over ${list}`);
}

// Only a key read from the variable itself counts: `bay.size` and `x.name.size`
// are not keys of the shot that `name` holds.
function keysRead(body, name) {
  const access = `\\.(?:has|get)\\(\\s*"(\\w+)"|\\["(\\w+)"\\]|\\.(\\w+)\\b(?!\\s*\\()`;
  const read = new RegExp(`(?<![\\w.])${name}(?:${access})`, "gu");
  return [...body.matchAll(read)].map((match) => match[1] ?? match[2] ?? match[3]);
}

// The variable an argument hands on, and the key of it that it hands on.
function handedOn(argument) {
  const found = ARGUMENT.exec(argument);
  return found ? { name: found[1], key: found[2] ?? found[3] ?? found[4] ?? "" } : null;
}

// What a call hands to each parameter of the function it calls.
function handedOver(funcs, { callee, args }) {
  const target = funcs.get(callee);
  const given = args.map(handedOn);
  const handed = (from, index) => {
    const param = target.params[index];
    return from && param ? [{ from, fn: callee, param }] : [];
  };
  return target ? given.flatMap(handed) : [];
}

// The variables that a function's calls hand the variable `name`, at `path`, to.
const passes = (funcs, body, { name, path }) =>
  callsIn(body)
    .flatMap((call) => handedOver(funcs, call))
    .filter(({ from }) => from.name === name)
    .map(({ fn, param, from }) => ({ fn, name: param, path: [path, from.key].filter(Boolean).join(".") }));

function remember(known, path, keys) {
  if (keys.length > 0) {
    known.set(path, new Set([...(known.get(path) ?? []), ...keys]));
  }
}

// The keys read at each path, from the root variable and from every variable
// it is handed to, until no new variable turns up.
function walk(funcs, root) {
  const known = new Map();
  const seen = new Set();
  const pending = [root];
  while (pending.length > 0) {
    const variable = pending.pop();
    const { body } = funcs.get(variable.fn);
    remember(known, variable.path, keysRead(body, variable.name));
    for (const next of passes(funcs, body, variable)) {
      const id = `${next.fn} ${next.name} ${next.path}`;
      if (!seen.has(id) && next.path.split(".").length <= MAX_DEPTH) {
        seen.add(id);
        pending.push(next);
      }
    }
  }
  return known;
}

// The keys that the capture script `source` reads, as { "": [keys of a shot],
// "wreck": [keys of the shot's wreck], ... }, each list sorted.
export function readShotKeys(source) {
  const text = source.split(/\r?\n/u).map(cleanLine).join("\n");
  const funcs = functionsOf(text);
  const known = walk(funcs, rootOf(funcs, text));
  if (!known.has("")) {
    throw new Error("it reads no key of a shot");
  }
  return Object.fromEntries([...known].map(([path, keys]) => [path, [...keys].sort()]));
}
