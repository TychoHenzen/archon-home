// A stand-in for write-off's checkout on the branch of write-off #138, where
// furnishing the rooms changes the ship seed 1234 generates. The generator,
// the test runner and the record tool are small node scripts, so the
// test-first build's checks run on it as they run on write-off, with the
// dotnet and Godot commands swapped for the runner.
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { commitAll, git, initRepo, scratch } from "../../../archon-shared/scripts/testing.mjs";
import { PROFILES } from "../tdd.mjs";

export const ISSUE = 138;
export const BRANCH = "codex/138-milestone-3-furnished-rooms-and-class-1-haulers";
export const GENERATOR = "Core/Generation/ShipGenerator.mjs";
export const SAVED = "UnitTests/Generation/Snapshots/seed-1234.json";
export const CASE = "UnitTests/Generation/ShipGeneratorKitsTests.cs";

// #138's own words, as its spec has them.
export const BODY = [
  "<!-- archon:spec kind=feature -->",
  "",
  "## Request",
  "",
  "> Layer 4 furnishes rooms from hand-built room kits.",
  "",
  "## Examples",
  "",
  "### E4: Rooms are furnished, and haulers come in two sizes",
  "",
  "A test generates the haulers of seeds 1 to 200. Some are Class 1, up to 30 m long, and the rest are Class 2, 30 to 80 m long.",
  "Every hauler's quarters hold bunks and its galley holds a galley kit, and two haulers with the same rooms do not hold the same furniture in the same places.",
  "",
  "## Acceptance criteria",
  "",
  "- [ ] E4: seeds 1 to 200 give Class 1 and Class 2 haulers with furnished rooms that vary",
  "- [ ] Keeps: the same seed gives the same ship, now with the same furniture in the same places",
  "",
].join("\n");

// The words of #138 the tester names as calling for the ship to change.
export const WORDS = "Every hauler's quarters hold bunks and its galley holds a galley kit";

// The generator before #138 (an empty galley) and after the implementer's
// change (a galley kit in it).
export const generator = (galley) => `export const generate = (seed) => ({ seed, quarters: ["bunk", "bunk"], galley: ${JSON.stringify(galley)} });\n`;
const savedShip = (galley) => `${JSON.stringify({ seed: 1234, quarters: ["bunk", "bunk"], galley }, null, 2)}\n`;

// Reads each case from its .cs file: the method name, the example's trait,
// and an `// expects:` line the runner checks against the generated ship.
// It prints dotnet test's summary line, which the build's checks read.
const RUNNER = `import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import { generate } from "../Core/Generation/ShipGenerator.mjs";

const only = /^Example=(.+)$/u.exec(process.argv[3] ?? "")?.[1];
const ship = generate(1234);
let failed = 0;
let passed = 0;
for (const file of readdirSync("UnitTests", { recursive: true }).filter((path) => path.endsWith(".cs"))) {
  const text = readFileSync(join("UnitTests", file), "utf8");
  if (only && /Trait\\("Example", "(E\\d+)"\\)/u.exec(text)?.[1] !== only) {
    continue;
  }
  const name = /void (\\w+)/u.exec(text)[1];
  const [, kind, first, second] = /\\/\\/ expects: (\\w+) (\\S+)(?: (\\S+))?/u.exec(text);
  const ok = kind === "snapshot" ? readFileSync(first, "utf8") === \`\${JSON.stringify(ship, null, 2)}\\n\` : ship[first].includes(second);
  if (ok) {
    passed += 1;
  } else {
    failed += 1;
    console.log(\`  Failed \${name}\`);
  }
}
console.log(\`\${failed ? "Failed!" : "Passed!"}  - Failed: \${failed}, Passed: \${passed}, Skipped: 0, Total: \${failed + passed}\`);
process.exit(failed ? 1 : 0);
`;

// The command the profile names in `record`. write-off has no such tool yet
// (2026-12-11), so this stand-in repository supplies one: the tests show what
// the build does once write-off has one, not that write-off does.
const RECORDER = `import { writeFileSync } from "node:fs";
import { generate } from "../../Core/Generation/ShipGenerator.mjs";

writeFileSync("${SAVED}", \`\${JSON.stringify(generate(1234), null, 2)}\\n\`);
`;

const SNAPSHOT_TESTS = `public sealed class GeneratedShipSnapshotTests
{
    [Fact]
    public static void Define_Seed1234_GivesTheSnapshotsRooms() {}
    // expects: snapshot ${SAVED}
}
`;

// The tester's case for E4: the galley of seed 1234 holds a galley kit.
export const GALLEY_CASE = `public sealed class ShipGeneratorKitsTests
{
    [Fact]
    [Trait("Example", "E4")]
    public static void Generate_Seed1234_PutsAGalleyKitInTheGalley() {}
    // expects: holds galley galley-kit
}
`;

const NOTHING = ["node", ["-e", ""]];
const RUN = ["node", ["tools/test.mjs"]];

// write-off's profile with its dotnet and Godot commands swapped for the
// runner. Its test folders, saved folders and the name of its record command
// are the profile's own.
export const PROFILE = {
  ...PROFILES["TychoHenzen/write-off"],
  // Every command in this stand-in is a tiny Node process, not a game
  // build. A broken guard must not stall this fixture for 30 minutes.
  limit: 60_000,
  format: NOTHING,
  compile: NOTHING,
  unit: RUN,
  unitOf: (id) => ["node", ["tools/test.mjs", "--filter", `Example=${id}`]],
  smoke: () => NOTHING,
  gates: () => [RUN],
};

export function put(repo, path, text) {
  mkdirSync(dirname(join(repo, path)), { recursive: true });
  writeFileSync(join(repo, path), text);
}

// The checkout on #138's branch, pushed to a bare origin, with `main` at the
// commit the branch starts from. Returns the checkout.
export function haulerRepo(t) {
  const origin = scratch(t, "tdd-hauler-origin-");
  git(origin, ["init", "-q", "--bare"]);
  const repo = initRepo(t, "tdd-hauler-");
  put(repo, GENERATOR, generator([]));
  put(repo, SAVED, savedShip([]));
  put(repo, "UnitTests/Generation/GeneratedShipSnapshotTests.cs", SNAPSHOT_TESTS);
  put(repo, "tools/test.mjs", RUNNER);
  put(repo, "tools/snapshots/record.mjs", RECORDER);
  commitAll(repo);
  git(repo, ["branch", "-M", "main"]);
  git(repo, ["remote", "add", "origin", origin]);
  git(repo, ["push", "-q", "origin", "main"]);
  git(repo, ["switch", "-q", "-c", BRANCH]);
  git(repo, ["push", "-q", "-u", "origin", BRANCH]);
  return repo;
}
