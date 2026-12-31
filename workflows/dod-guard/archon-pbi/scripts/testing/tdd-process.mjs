import assert from "node:assert/strict";
import process from "node:process";

export const thrown = (call) => {
  try {
    call();
  } catch (error) {
    return error;
  }
  return assert.fail("the call did not throw");
};

export const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
