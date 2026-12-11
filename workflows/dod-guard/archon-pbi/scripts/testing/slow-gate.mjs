// A stand-in for one command of a repository's check, for tdd-gates.test.mjs:
// prints that it started, waits `ms` milliseconds, prints that it finished
// and exits with `code`. A wait longer than the check's limit is a hang.
import process from "node:process";

const [name, ms, code = "0"] = process.argv.slice(2);
console.log(`${name} started`);
setTimeout(() => {
  console.log(`${name} finished`);
  process.exit(Number(code));
}, Number(ms));
