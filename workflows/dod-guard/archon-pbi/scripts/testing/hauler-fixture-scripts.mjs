// Reads each case from its .cs file: the method name, the example's trait,
// and an `// expects:` line the runner checks against the generated ship.
// It prints dotnet test's summary line, which the build's checks read.
export const RUNNER = `import { readdirSync, readFileSync } from "node:fs";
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
export const recorder = (saved) => `import { writeFileSync } from "node:fs";
import { generate } from "../../Core/Generation/ShipGenerator.mjs";

writeFileSync("${saved}", \`\${JSON.stringify(generate(1234), null, 2)}\\n\`);
`;

export const snapshotTests = (saved) => `public sealed class GeneratedShipSnapshotTests
{
    [Fact]
    public static void Define_Seed1234_GivesTheSnapshotsRooms() {}
    // expects: snapshot ${saved}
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
