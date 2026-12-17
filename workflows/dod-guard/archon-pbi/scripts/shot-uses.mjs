// How a capture script uses a variable that holds a shot, or a value inside
// one: the keys it reads, where it hands the variable on, and the uses that
// readShotKeys cannot follow (archon-home #179).
import { callsIn, inside } from "./gdscript.mjs";

const ARGUMENT = /^(\w+)(?:\.get\(\s*"(\w+)"[^)]*\)|\["(\w+)"\]|\.(\w+))?$/u;
// A key read, from the text after the variable: `.has("k"`, `.get("k"`, `["k"]`
// or `.k`, but not a method call such as `.keys()`.
const READ = /^(?:\.(?:has|get)\(\s*"(\w+)"|\["(\w+)"\]|\.(\w+)\b(?!\s*\())/u;
// A read straight after a read, as in `shot.wreck.at`: a key of a key.
const CHAINED = /^\s*(?:\.(?:has|get)\(|\["|\.\w+\b(?!\s*\())/u;
// A use that reads no key: an element of a list, or a count.
const NO_KEY = /^(?:\[\d+\]|\.(?:size|is_empty)\(\s*\))/u;
const STATEMENT_END = /^[ \t]*(?:as[ \t]+[\w.]+[ \t]*)?(?:\n|$)/u;
const TAKES_VALUE = /^[ \t]*(?:var[ \t]+)?(\w+)[ \t]*(?::[ \t]*[\w.]+[ \t]*)?:?=[ \t]*$/u;
const SETS_UP = /^[ \t]*(?:var[ \t]+)?$/u;
const BEING_SET = /^[ \t]*(?::[ \t]*[\w.]+[ \t]*)?:?=(?!=)/u;
const LOOP_HEAD = /\bfor[ \t]+$/u;
const LOOP_IN = /^[ \t]+in\b/u;

export const extend = (path, key) => [path, key].filter(Boolean).join(".");

// The variable an argument hands on, and the key of it that it hands on.
function handedOn(argument) {
  const found = ARGUMENT.exec(argument);
  return found ? { name: found[1], key: found[2] ?? found[3] ?? found[4] ?? "" } : null;
}

// What a call hands to each parameter of the function it calls.
function handedOver(funcs, { callee, args }) {
  const target = funcs.get(callee);
  const handed = ({ text, at }, index) => {
    const from = handedOn(text);
    const param = target.params[index];
    return from && param ? [{ from, fn: callee, param, at }] : [];
  };
  return target ? args.flatMap(handed) : [];
}

// The variables that a function's calls hand the variable `name`, at `path`, to.
export const handoffs = (funcs, body, { name, path }) =>
  callsIn(body)
    .flatMap((call) => handedOver(funcs, call))
    .filter(({ from }) => from.name === name)
    .map(({ fn, param, from, at }) => ({ fn, name: param, path: extend(path, from.key), at }));

// The uses that the reader follows, each judged from what it can see of one use.
const FOLLOWED = [
  ({ read, tail }) => read !== null && !CHAINED.test(tail),
  ({ rest }) => NO_KEY.test(rest),
  ({ before, rest }) => LOOP_HEAD.test(before) && LOOP_IN.test(rest),
  ({ before, rest }) => SETS_UP.test(before) && BEING_SET.test(rest),
  ({ bound }) => bound !== undefined,
  ({ handed }) => handed,
];

const keyOf = (read) => (read ? (read[1] ?? read[2] ?? read[3]) : null);
const lineStart = (body, index) => body.lastIndexOf("\n", index - 1) + 1;

// Where a read ends: a `has(` or `get(` call ends at its closing bracket.
function readEnd(body, after, read) {
  const open = read[0].indexOf("(");
  const from = after + open + 1;
  return open < 0 ? after + read[0].length : from + inside(body, from).length + 1;
}

// The variable that takes the whole value of a use, as in `var wreck = shot.wreck`.
function boundBy(before, tail) {
  const taken = STATEMENT_END.test(tail) ? TAKES_VALUE.exec(before) : null;
  return taken ? taken[1] : undefined;
}

function useAt({ body, name, handedAt }, index) {
  const after = index + name.length;
  const rest = body.slice(after);
  const read = READ.exec(rest);
  const tail = body.slice(read ? readEnd(body, after, read) : after);
  const before = body.slice(lineStart(body, index), index);
  const bound = boundBy(before, tail);
  const use = { read, tail, before, rest, bound, handed: handedAt.has(index) };
  return { index, key: keyOf(read), bound, ok: FOLLOWED.some((rule) => rule(use)) };
}

// Each use of the variable `name` in `body`, as { index, key, bound, ok }: the
// key it reads, the variable it binds, and whether the reader can follow it.
// A name inside a string is no use, and neither is a name after a dot.
export function usesOf(body, name, handed) {
  const scope = { body, name, handedAt: new Set(handed.map(({ at }) => at)) };
  return [...body.matchAll(new RegExp(`(?<![\\w."'])${name}(?!\\w)`, "gu"))].map(({ index }) => useAt(scope, index));
}

// The line of `body` that holds `index`, for the error that names a use.
export const lineAt = (body, index) =>
  body.slice(lineStart(body, index), body.indexOf("\n", index)).trim().slice(0, 80);
