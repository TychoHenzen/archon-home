// The shots the render check refuses before it renders: a shot with a key the
// default branch's capture tool does not know. That tool ignores such a key, so
// every frame would come out the same before and after, with nothing to say why
// (TychoHenzen/write-off#145). The error names them, and so does the comment.
import { existsSync, readFileSync, writeFileSync } from "node:fs";

// The keys of a shot that the render check reads itself: the name that the
// frame's file takes, and the examples the shot means to show.
export const CHECK_KEYS = ["name", "examples"];

const isObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const keysAt = (keys, path) => (Object.hasOwn(keys, path.join(".")) ? keys[path.join(".")] : null);

// The paths of the keys of `value` that the tool does not read at `path`, and,
// below each key it does read, of the keys of what that key holds. A key that
// holds no keys of the tool's own is a value, and the check leaves values alone.
function unknownIn(value, path, keys) {
  const allowed = keysAt(keys, path);
  if (!allowed || !isObject(value)) {
    return [];
  }
  return Object.entries(value).flatMap(([key, inner]) =>
    allowed.includes(key) ? unknownIn(inner, [...path, key], keys) : [[...path, key]],
  );
}

// Each key of the shots that the tool, whose keys `keys` lists (readShotKeys),
// would ignore: { shot, path }, with the key last and the keys holding it before.
export function unknownKeys(shots, keys) {
  const known = { ...keys, "": [...(keys[""] ?? []), ...CHECK_KEYS] };
  return shots.flatMap((shot) => unknownIn(shot, [], known).map((path) => ({ shot: shot.name, path })));
}

const keyText = (path) => {
  const holders = path.slice(0, -1).reverse();
  return `\`${path.at(-1)}\`${holders.map((holder) => ` inside \`${holder}\``).join("")}`;
};

// The sentence that names a refused shot and key, in the error and in the
// issue comment.
export const refusalOf = ({ shot, path }) =>
  `The shot \`${shot}\` asked for ${keyText(path)}, a key the default branch's capture tool does not know.`;

const WAY_ON =
  "The tool that renders both sides is the default branch's on purpose, because a build must not change the tool " +
  "that judges it, so a key counts once it has landed there. Reach the game's state with keys the tool knows, " +
  "such as a debug input action through `press`, or land the new key first in a pull request of its own.";

// The error that stops the capture before it renders a frame. One error names
// every shot and key, because the show session renders four times at most.
export const refusalError = (refused) =>
  [
    "nothing was rendered, because the capture tool ignores a key it does not know, so each frame would come out " +
      "the same before and after, with no sign of why:",
    ...refused.map((item) => `- ${refusalOf(item)}`),
    WAY_ON,
  ].join("\n");

// The lines the verdict comment adds when the check refused a shot, whether
// the build then passed or was held back.
export const refusalLines = (refused) =>
  refused.length === 0
    ? []
    : [
        "",
        "The check refused these shots before it rendered them, because the capture tool ignores a key it does " +
          "not know, so no frame could show what the key sets:",
        ...refused.map((item) => `- ${refusalOf(item)}`),
        WAY_ON,
      ];

export const readRefusals = (file) => (existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : []);

// Adds `refused` to the refusals of this run that `file` holds. The show
// session may render four times, and the comment names every refusal.
export function recordRefusals(file, refused) {
  const all = [...readRefusals(file), ...refused];
  const unique = [...new Map(all.map((item) => [`${item.shot} ${item.path.join(".")}`, item])).values()];
  writeFileSync(file, `${JSON.stringify(unique, null, 2)}\n`);
}
