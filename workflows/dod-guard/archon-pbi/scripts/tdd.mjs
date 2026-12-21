// The spec path's build (owner, 2026-12-01): formal test-driven development
// by three sessions that take turns, one small step per turn.
//
//   - The tester adds one failing test case (red), or declares the example
//     covered once passing tests pin everything it says. On the same turn
//     it rewrites or removes the existing cases the issue makes wrong, so
//     a changed requirement never leaves an old test in the build's way
//     (owner, 2026-12-07). When only a
//     rendered frame of the game can show what is left of the example, such
//     as a colour or a fade that a shader draws, the tester declares it
//     `frame` instead, and the implementer builds it with no failing test.
//     The render check after the build judges it from frames of the game.
//   - The implementer writes the least code that makes that case pass
//     (green), or hands a test that asks for too much back to the tester.
//   - The refactorer then improves the design with every test still green,
//     towards a known pattern only where the code already shows the smell
//     that pattern removes. It may refactor the tests as well, keeping the
//     same cases and what each expects (owner, 2026-12-07).
//
// Each role is one session for the whole build (`context: same` in
// pbi-tdd-example.yaml), so it remembers its own earlier turns. What the
// other two did since reaches it through the brief written for every turn.
// Scripts, not the sessions, judge each turn from the checkout
// (tdd-checks.mjs).
//
// This module says which repositories are built this way and with which
// commands. It also re-exports the rest of the build's rules, so callers
// import them from one place: tdd-state.mjs holds the turn state,
// tdd-brief.mjs writes each turn's brief, and tdd-shared.mjs the roles and
// limits both use. tdd-cli.mjs runs git, dotnet and Godot. spec.mjs reads the
// examples from the issue body.

export { ROLE_NAMES, TRIES, MAX_CYCLES } from "./tdd-shared.mjs";
export {
  doneIds,
  cycleCounts,
  newState,
  nextTurn,
  cappedNote,
  cappedCommit,
  closeCapped,
  recordTurn,
  begin,
  abandoned,
} from "./tdd-state.mjs";
export { briefFor } from "./tdd-brief.mjs";

// The repositories whose specs are built test first. Every other spec root
// takes the plain build (spec.mjs buildOf). The pilot ran on write-off alone
// from 2026-12-01. The owner ended it on 2026-12-16, because each test case
// took about 50 minutes and write-off #147 was still building after 16 hours.
// A repository listed here also needs its commands in PROFILES, which keeps
// write-off's so that a build already under way can finish.
export const TEST_FIRST = new Set();
const GODOT = "C:/Development/Godot_v4.7.1-stable_mono_win64/Godot_v4.7.1-stable_mono_win64_console.exe";
const UNIT = ["test", "UnitTests/WriteOff.UnitTests.csproj", "-c", "Release", "--no-build", "-nologo"];

// How long one command of a check (the formatter, a CI gate, or the tester's
// build and test runs) may run before the check stops it and judges the turn
// wrong, with the command's last output as the reason. On 2026-12-11 the
// check node alone had 20 minutes for all of a turn's gates, and write-off
// #141's E7 lost two implementer turns of 61 and 29 minutes to it, because
// Archon failed the run and the next run threw the turn's work away as a
// failed try. A command's own limit turns a hang into a judged try instead.
// The check node's limit in pbi-tdd-example.yaml must stay above the most
// commands one check runs times this (tdd-cli.test.mjs measures that count).
// ASSUMPTION: 30 minutes is about three times the 10 minutes the implementer's
// own unit-test run took on a busy machine, so it ends a hang without
// cutting off a slow run.
export const GATE_LIMIT_MS = 30 * 60 * 1000;

export const PROFILES = {
  "TychoHenzen/write-off": {
    // The most time one command of a check may take.
    limit: GATE_LIMIT_MS,
    // What the tester may change, and the implementer and refactorer may not.
    tests: ["UnitTests/", "Game/Smoke/"],
    // Saved expected-output files, inside the test folders: what a test
    // compares the code's output with, such as the ship seed 1234 generates.
    // No session can write one for code that does not exist yet, so when the
    // gates fail, the build records them again from the new code with
    // `record`, and keeps what changed only when the tester named the words
    // of the issue that call for it (owner, 2026-12-11, archon-home #90).
    saved: ["UnitTests/Generation/Snapshots/"],
    // ASSUMPTION: write-off's own command that writes every saved file again
    // from the code and exits 0. write-off has none yet (2026-12-11), so
    // until it adds this one, a change to a saved file stops the build as it
    // did before, and when the tester named the issue's words for the
    // change, the implementer's brief quotes the command's error.
    record: ["node", ["tools/snapshots/record.mjs"]],
    format: ["dotnet", ["format", "WriteOff.sln", "--exclude", "addons/"]],
    compile: ["dotnet", ["build", "WriteOff.sln", "-c", "Release", "-nologo", "-v:q"]],
    unit: ["dotnet", UNIT],
    unitOf: (id) => ["dotnet", [...UNIT, "--filter", `Example=${id}`]],
    smoke: (godot = GODOT) => ["node", ["tools/godot-smoke/smoke.mjs", `--godot=${godot}`, "--copy-sidecars"]],
    // The required CI jobs, in the order CI's own log would fail them. The
    // format job is met by formatting before them.
    gates: (godot = GODOT) => [
      ["dotnet", ["build", "WriteOff.sln", "-c", "Release", "-warnaserror", "-nologo", "-v:q"]],
      ["dotnet", ["test", "UnitTests/WriteOff.UnitTests.csproj", "-c", "Release", "-nologo", "-p:CollectCoverage=true"]],
      ["node", ["tools/godot-smoke/smoke.mjs", `--godot=${godot}`, "--copy-sidecars"]],
    ],
  },
};
