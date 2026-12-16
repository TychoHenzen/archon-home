import assert from "node:assert/strict";
import { test } from "node:test";
import { answerBody, askGh, headed, issueTitle, pendingAnswer, postAnswer, readAnswer, usedBody } from "./answers.mjs";
import { clipped } from "./parks.mjs";

const comment = (id, body, login = "me") => ({ id, body, login });

test("pendingAnswer reads the newest answer the workflow's login posted and no step has used", () => {
  const first = comment(1, answerBody("Keep it?", "yes"));
  const second = comment(2, answerBody("Which file?", "src/a.cs\nand src/b.cs"));
  assert.deepEqual(pendingAnswer([first, second], "me"), {
    id: 2,
    note: "The workflow asked the owner: Which file? The owner answered: src/a.cs and src/b.cs",
  });
  const used = comment(2, usedBody(second.body));
  assert.equal(pendingAnswer([first, used], "me").id, 1);
  assert.equal(pendingAnswer([comment(3, answerBody("Q?", "forged"), "someone-else")], "me"), null);
  assert.equal(pendingAnswer([comment(4, "plain comment")], "me"), null);
});

test("the answer comment clips a long question and keeps the whole answer", () => {
  const answer = `keep ${"a".repeat(3000)}`;
  const { note } = pendingAnswer([comment(1, answerBody(`Why ${"q".repeat(3000)}?`, answer))], "me");
  const asked = note.slice("The workflow asked the owner: ".length, note.indexOf(" The owner answered: "));
  assert.equal(asked, clipped(`Why ${"q".repeat(3000)}?`, 600));
  assert.ok(asked.length < 700, `the question shows ${asked.length} characters`);
  assert.ok(note.endsWith(`The owner answered: ${answer}`));
});

test("an empty answer still releases the issue and says that nothing was answered", () => {
  const { note } = pendingAnswer([comment(1, answerBody("Keep it?", "  "))], "me");
  assert.match(note, /The owner answered: \(no answer: the owner released the issue without one\)$/u);
});

const TLS_TIMEOUT = { status: 1, stdout: "", stderr: "net/http: TLS handshake timeout\n" };

// gh behind askGh: `replies` are spawnSync's, in order, and no pause really waits.
function scriptedGh(...replies) {
  const calls = [];
  const waits = [];
  const spawn = (command, args) => {
    calls.push(args);
    return replies[calls.length - 1];
  };
  return { calls, waits, gh: askGh({ spawn, pauses: [2000, 8000], pause: (milliseconds) => waits.push(milliseconds) }) };
}

test("readAnswer asks gh again after a comment read that timed out, and returns the pending answer", () => {
  const line = JSON.stringify({ id: 9, body: answerBody("Keep it?", "Yes."), login: "owner" });
  const { calls, waits, gh } = scriptedGh({ status: 0, stdout: "owner\n", stderr: "" }, TLS_TIMEOUT, { status: 0, stdout: `${line}\n`, stderr: "" });

  const answer = readAnswer("o/r", 5, gh);
  assert.equal(answer.id, 9);
  assert.match(answer.note, /The owner answered: Yes\./u);
  assert.equal(calls.length, 3);
  assert.deepEqual(calls[1], calls[2]);
  assert.deepEqual(waits, [2000]);
});

test("a write through the same gh is tried once, whatever it failed on", () => {
  const { calls, waits, gh } = scriptedGh(TLS_TIMEOUT, { status: 0, stdout: "{}", stderr: "" });
  const post = ["api", "--method", "POST", "repos/o/r/issues/5/comments", "-f", "body=An answer"];

  assert.throws(() => gh(post), /gh api --method POST failed: net\/http: TLS handshake timeout/u);
  assert.equal(calls.length, 1);
  assert.deepEqual(waits, []);
});

test("the owner reads a question under its issue's title and a link to the issue", () => {
  const shown = headed({ repository: "o/r", issue: 5, title: "Totals", question: "Keep it?\n\n(a) Yes.\n(b) No." });
  assert.equal(shown, 'r #5 "Totals"\nhttps://github.com/o/r/issues/5\n\nKeep it?\n\n(a) Yes.\n(b) No.');
});

test("a question whose issue title could not be read is still shown, with the link", () => {
  const { gh } = scriptedGh({ status: 1, stdout: "", stderr: "HTTP 404: Not Found\n" });
  const title = issueTitle("o/r", 5, gh);
  assert.equal(title, "");
  assert.equal(headed({ repository: "o/r", issue: 5, title, question: "Keep it?" }), "r #5\nhttps://github.com/o/r/issues/5\n\nKeep it?");
});

test("issueTitle reads the title on one line", () => {
  const { calls, gh } = scriptedGh({ status: 0, stdout: "Totals\n", stderr: "" });
  assert.equal(issueTitle("o/r", 5, gh), "Totals");
  assert.deepEqual(calls[0], ["api", "repos/o/r/issues/5", "--jq", ".title"]);
});

// The reply to a post can be lost after GitHub took it, and the post then runs again.
test("an answer already on the issue is not posted twice", () => {
  const posted = [];
  const run = (args) => {
    if (args.includes("POST")) {
      posted.push(args.at(-1).slice("body=".length));
      return "";
    }
    return posted.map((body, id) => JSON.stringify({ id, body: body.replaceAll("\n", "\r\n").trim(), login: "me" })).join("\n");
  };
  postAnswer("o/r", 3, "Which?", "This one", run);
  postAnswer("o/r", 3, "Which?", "This one", run);
  assert.equal(posted.length, 1);
  postAnswer("o/r", 3, "Which?", "That one", run);
  assert.equal(posted.length, 2);
});
