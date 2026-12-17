// Follows the variable that holds a shot through the functions of a capture
// script, so that shot-keys.mjs knows every use of every value it reads a key
// of (archon-home #179).
import { extend, handoffs, usesOf } from "./shot-uses.mjs";

const MAX_DEPTH = 4;

const idOf = ({ fn, name, path }) => `${fn} ${name} ${path}`;

// Whether the walk has yet to follow `next`, which it stops following at MAX_DEPTH.
function unseen(seen, next) {
  const fresh = !seen.has(idOf(next)) && next.path.split(".").length <= MAX_DEPTH;
  seen.add(idOf(next));
  return fresh;
}

// The variables that a use hands a variable to: the parameters of the functions
// it is passed to, and the variables that take a use's whole value.
const successors = ({ fn, path }, handed, uses) => [
  ...handed,
  ...uses.filter(({ bound }) => bound).map(({ bound, key }) => ({ fn, name: bound, path: extend(path, key) })),
];

// The root variable, every variable it is handed or bound to until no new
// variable turns up, and the uses of each.
export function walk(funcs, root) {
  const seen = new Set([idOf(root)]);
  const pending = [root];
  const visited = [];
  while (pending.length > 0) {
    const variable = pending.pop();
    const { body } = funcs.get(variable.fn);
    const handed = handoffs(funcs, body, variable);
    const uses = usesOf(body, variable.name, handed);
    visited.push({ variable, uses });
    pending.push(...successors(variable, handed, uses).filter((next) => unseen(seen, next)));
  }
  return visited;
}

// The keys read at each path.
export function keysOf(visited) {
  const known = new Map();
  for (const { variable, uses } of visited) {
    const keys = uses.flatMap(({ key }) => key ?? []);
    if (keys.length > 0) {
      known.set(variable.path, new Set([...(known.get(variable.path) ?? []), ...keys]));
    }
  }
  return known;
}
