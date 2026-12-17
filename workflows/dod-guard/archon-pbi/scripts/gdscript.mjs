// The few things shot-keys.mjs needs to read from a GDScript file without a
// parser: its code without comments and string contents, the text inside a
// bracket, a list split at its top-level commas, its calls and its functions.
const STRING = /"(?:[^"\\]|\\.)*(?:"|$)|'(?:[^'\\]|\\.)*(?:'|$)/gu;
const PLAIN_WORD = /^(["'])\w*\1$/u;
const FUNC_HEAD = /^(?:static\s+)?func\s+(\w+)\s*\(/u;

// A line without its comment, and with each string that is not a plain word
// blanked out, so that "%s.png" does not read as the key png of s. A key is
// always a plain word, so a key stays.
export const cleanLine = (line) =>
  line
    .replace(STRING, (text) => (PLAIN_WORD.test(text) ? text : " ".repeat(text.length)))
    .replace(/#.*$/u, "");

const opens = (char) => ("([{".includes(char) ? 1 : 0) - (")]}".includes(char) ? 1 : 0);

// The text inside the bracket that opens just before `from`, up to its match.
export function inside(text, from) {
  let depth = 1;
  for (let at = from; at < text.length; at += 1) {
    depth += opens(text[at]);
    if (depth === 0) {
      return text.slice(from, at);
    }
  }
  return text.slice(from);
}

// A list split at the commas that are not inside a bracket.
export function splitTop(text) {
  const parts = [];
  let depth = 0;
  let start = 0;
  for (let at = 0; at < text.length; at += 1) {
    depth += opens(text[at]);
    if (text[at] === "," && depth === 0) {
      parts.push(text.slice(start, at));
      start = at + 1;
    }
  }
  return [...parts, text.slice(start)].map((part) => part.trim()).filter((part) => part !== "");
}

// Each call in a body, with its arguments.
export const callsIn = (body) =>
  [...body.matchAll(/(?<![\w.])(\w+)\s*\(/gu)].map((match) => ({
    callee: match[1],
    args: splitTop(inside(body, match.index + match[0].length)),
  }));

const paramName = (param) => /^\w+/u.exec(param)?.[0] ?? "";
const continues = (line) => line.trim() === "" || /^\s/u.test(line);

function headOf(line) {
  const head = FUNC_HEAD.exec(line);
  const params = head ? splitTop(inside(line, head[0].length)).map(paramName) : [];
  return head && { name: head[1], params };
}

// The lines of each top-level statement: its first line, and the indented
// lines that follow it.
function chunksOf(text) {
  const chunks = [];
  for (const line of text.split("\n")) {
    const last = chunks.at(-1);
    if (last && continues(line)) {
      last.push(line);
      continue;
    }
    chunks.push([line]);
  }
  return chunks;
}

// Each function of the script by name, with its parameters and its body.
export function functionsOf(text) {
  const funcs = new Map();
  for (const [first, ...rest] of chunksOf(text)) {
    const head = headOf(first);
    if (head) {
      funcs.set(head.name, { ...head, body: `${rest.join("\n")}\n` });
    }
  }
  return funcs;
}
