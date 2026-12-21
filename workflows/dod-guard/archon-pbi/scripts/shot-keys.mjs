// Which keys of a shot the capture tool knows, read from the tool's own scene
// script. The render check runs the default branch's tool on both sides, so a
// key that tool does not read is ignored without a word (archon-home #179).
import { cleanLine, functionsOf } from "./gdscript.mjs";
import { lineAt } from "./shot-uses.mjs";
import { keysOf, walk } from "./shot-walk.mjs";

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

// Throws at the first use of a value whose keys the script reads that the reader
// cannot follow, such as a loop over it or a key read through a variable.
function refuseLost(funcs, known, visited) {
  for (const { variable, uses } of visited) {
    const lost = known.has(variable.path) && uses.find(({ ok }) => !ok);
    if (lost) {
      const { name, fn } = variable;
      throw new Error(`it uses \`${name}\` in \`${fn}\` as \`${lineAt(funcs.get(fn).body, lost.index)}\``);
    }
  }
}

// ASSUMPTION: a tool knows the keys its scene script reads from a shot, as
// `shot.has("key")`, `shot.get("key", ...)`, `shot["key"]` or `shot.key`, from
// a key it passes to a function, and from a variable it binds a key to. Any
// other use of the shot, or of a value it reads a key of, makes readShotKeys
// throw. The check refuses a key that the list of a path lacks, so the list of
// each path that the script reads a key of has to be whole. A value that the
// script reads no key of may be a list or a number, so its uses are not examined.
//
// The keys that the capture script `source` reads, as { "": [keys of a shot],
// "wreck": [keys of the shot's wreck], ... }, each list sorted.
export function readShotKeys(source) {
  const text = source.split(/\r?\n/u).map(cleanLine).join("\n");
  const funcs = functionsOf(text);
  const visited = walk(funcs, rootOf(funcs, text));
  const known = keysOf(visited);
  if (!known.has("")) {
    throw new Error("it reads no key of a shot");
  }
  refuseLost(funcs, known, visited);
  return Object.fromEntries([...known].map(([path, keys]) => [path, [...keys].sort()]));
}
