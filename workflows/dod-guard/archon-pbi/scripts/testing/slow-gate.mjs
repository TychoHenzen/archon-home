// A stand-in for one command of a repository's check, for tdd-gates.test.mjs:
// prints that it started, waits `ms` milliseconds, prints that it finished
// and exits with `code`. A wait longer than the check's limit is a hang.
// With `pidFile` it first starts a process of its own that outlives it, as a
// test host outlives `dotnet test`, and writes that process's id there.
import { spawn } from "node:child_process";
import { writeFileSync } from "node:fs";
import process from "node:process";

const [name, ms, code = "0", pidFile] = process.argv.slice(2);
if (pidFile) {
  const descendant = spawn(process.execPath, ["-e", "setTimeout(() => {}, 3600000)"], { stdio: ["ignore", "inherit", "inherit"] });
  writeFileSync(pidFile, String(descendant.pid));
}
console.log(`${name} started`);
setTimeout(() => {
  console.log(`${name} finished`);
  process.exit(Number(code));
}, Number(ms));
