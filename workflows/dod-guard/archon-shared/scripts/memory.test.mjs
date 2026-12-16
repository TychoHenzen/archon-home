import assert from "node:assert/strict";
import { test } from "node:test";
import { askWindows, availableMb, headroomMb, LOW_MEMORY, memoryShortfall, RESERVE_MB } from "./memory.mjs";

const MB = 1024 * 1024;

test("available RAM is read in whole megabytes", () => {
  assert.equal(availableMb(() => 4392 * MB + 500_000), 4392);
});

test("on Windows the headroom is the kilobytes of RAM and page file left, in whole megabytes", () => {
  assert.equal(headroomMb({ system: "win32", ask: () => "19775488\r\n" }), 19312);
  assert.equal(headroomMb({ system: "win32", ask: () => "1048575" }), 1023);
});

test("full RAM with room in the page file is not a shortfall", () => {
  const headroom = headroomMb({ system: "win32", ask: () => String(19312 * 1024), read: () => 630 * MB });

  assert.equal(memoryShortfall(headroom), "");
});

test("a Windows machine that does not say its headroom has none to report", () => {
  const refuses = () => {
    throw new Error("powershell.exe timed out");
  };

  assert.equal(headroomMb({ system: "win32", ask: refuses }), null);
  assert.equal(headroomMb({ system: "win32", ask: () => "" }), null);
  assert.equal(headroomMb({ system: "win32", ask: () => "Get-CimInstance : Access denied" }), null);
});

test("another system answers with its available RAM", () => {
  const never = () => {
    throw new Error("asked Windows on another system");
  };

  assert.equal(headroomMb({ system: "linux", ask: never, read: () => 2048 * MB }), 2048);
});

// No test here starts a live PowerShell: on a loaded machine its answer can
// pass the 30 s deadline and fail the run at random (#142). This one checks
// what a queue run asks Windows and how long it waits, with the start stubbed.
test("Windows is asked for FreeVirtualMemory, waiting 30 s at most", () => {
  const started = [];
  const exec = (file, args, options) => {
    started.push({ file, args, options });
    return "19775488\r\n";
  };

  const printed = askWindows(exec);

  assert.equal(printed, "19775488\r\n");
  assert.equal(started.length, 1);
  const [{ file, args, options }] = started;
  assert.equal(file, "powershell.exe");
  const query = "(Get-CimInstance Win32_OperatingSystem).FreeVirtualMemory";
  assert.equal(args.at(-1), query);
  assert.ok(args.includes("-NoProfile"), args.join(" "));
  assert.ok(args.includes("-NonInteractive"), args.join(" "));
  assert.equal(options.timeout, 30_000);
  assert.equal(options.encoding, "utf8");
  const ask = () => askWindows(exec);
  assert.equal(headroomMb({ system: "win32", ask }), 19312);
});

test("headroom at or above the reserve has no shortfall", () => {
  assert.equal(memoryShortfall(RESERVE_MB), "");
  assert.equal(memoryShortfall(19312), "");
});

test("unknown headroom has no shortfall", () => {
  assert.equal(memoryShortfall(null), "");
});

test("headroom below the reserve says how much is left and how much a queue keeps free", () => {
  const reason = memoryShortfall(RESERVE_MB - 1);

  assert.ok(reason.startsWith(LOW_MEMORY));
  assert.match(reason, new RegExp(`${RESERVE_MB - 1} MB left of RAM and page file together, below the ${RESERVE_MB} MB`, "u"));
  assert.match(reason, /this tick waits for the next/u);
});

test("the reserve can be set for one question", () => {
  assert.equal(memoryShortfall(3000, 2000), "");
  assert.match(memoryShortfall(1500, 2000), /1500 MB left of RAM and page file together, below the 2000 MB/u);
});
