// The owner's answers on an issue, and the gh reads and writes around them.
// The answer comes back as an issue comment with a marker. The next step's
// route hands a pending answer to its stage as the step's note, and settle
// marks it used once that step is recorded, so no later step follows it again.
import { ghCalls } from "../../archon-shared/scripts/gh-read.mjs";
import { clipped, refTarget } from "./parks.mjs";
import { oneLine } from "./route.mjs";

const PENDING = "<!-- pbi-answer state=pending -->";
const USED = "<!-- pbi-answer state=used -->";
const ASKED = "**The workflow asked:**";
const ANSWERED = "**The owner answered:**";

// ASSUMPTION: the answer comment quotes the question so the next stage reads
// both together; 600 characters keeps a question's point, while the owner's
// answer, which is theirs, is never cut.
const QUESTION_SHOWN = 600;

const shownQuestion = (question) => clipped(oneLine(question), QUESTION_SHOWN);

export function answerBody(question, answer) {
  const text = String(answer ?? "").trim() || "(no answer: the owner released the issue without one)";
  return `## Answer from the owner\n\n${ASKED} ${shownQuestion(question)}\n\n${ANSWERED} ${text}\n\n${PENDING}\n`;
}

function between(body, start, end) {
  const from = body.indexOf(start);
  const to = body.indexOf(end, from + start.length);
  return from === -1 || to === -1 ? "" : body.slice(from + start.length, to);
}

// The question an answer comment quotes, or null for any other comment.
export function askedIn(body) {
  const text = String(body ?? "");
  return text.includes(ASKED) && text.includes(ANSWERED) ? oneLine(between(text, ASKED, ANSWERED)) : null;
}

// The newest answer `login` posted that no step has followed yet, as the note
// its stage reads. `comments` is the issue's comment list, oldest first.
export function pendingAnswer(comments, login) {
  const last = comments.filter((comment) => comment.login === login && comment.body.includes(PENDING)).at(-1);
  if (!last) {
    return null;
  }
  const asked = oneLine(between(last.body, ASKED, ANSWERED));
  const answered = oneLine(between(last.body, ANSWERED, PENDING));
  return { id: last.id, note: `The workflow asked the owner: ${asked} The owner answered: ${answered}` };
}

export const usedBody = (body) => body.replace(PENDING, USED);

// gh for this file's reads and writes. A read is asked again after a failure
// that passes on its own, and a write runs once (gh-read.mjs tells them
// apart). A failed call's error keeps gh's stderr, which isNotFound reads.
// `seams` are the tests'.
export const askGh = (seams = {}) =>
  ghCalls({ ...seams, failure: (args, said) => `gh ${args.slice(0, 3).join(" ")} failed: ${said}` });

const gh = askGh();

// The issue's comments, oldest first, in the snapshot's shape plus each
// author's login. `run` is gh as askGh makes it; tests pass their own.
export function issueComments(repository, issue, run = gh) {
  const path = `repos/${repository}/issues/${issue}/comments?per_page=100`;
  const shape = ".[] | {id, body, login: .user.login, author_association}";
  return run(["api", "--paginate", path, "--jq", shape])
    .split("\n")
    .filter((line) => line.trim() !== "")
    .map((line) => JSON.parse(line));
}

export function readAnswer(repository, issue, run = gh) {
  const login = run(["api", "user", "--jq", ".login"]).trim();
  return pendingAnswer(issueComments(repository, issue, run), login);
}

// Marks the comment `id` used, with `used` turning its body's pending marker
// into a used one: usedBody for an answer, follow-up.mjs usedFollowUp for a
// follow-up. `run` is gh as askGh makes it; tests pass their own.
export function markUsed(repository, id, used = usedBody, run = gh) {
  const { body } = JSON.parse(run(["api", `repos/${repository}/issues/comments/${id}`]));
  run(["api", "--method", "PATCH", `repos/${repository}/issues/comments/${id}`, "-f", `body=${used(body)}`]);
}

export function postComment(repository, issue, body) {
  gh(["api", "--method", "POST", `repos/${repository}/issues/${issue}/comments`, "-f", `body=${body}`]);
}

// A post whose reply was lost may have reached GitHub, so an answer that is
// already there is not posted again. `run` is gh as askGh makes it.
export function postAnswer(repository, issue, question, answer, run = gh) {
  const body = answerBody(question, answer);
  const plain = (text) => String(text).replaceAll("\r\n", "\n").trim();
  if (issueComments(repository, issue, run).some((comment) => plain(comment.body) === plain(body))) {
    return;
  }
  run(["api", "--method", "POST", `repos/${repository}/issues/${issue}/comments`, "-f", `body=${body}`]);
}

// What the owner reads in Archon's attention queue: the repository, the
// issue's number and title, and a link to it, above the question. The
// resolver's message names the issue only by number, and the owner reads it
// away from GitHub, often weeks after they last saw the issue.
// ASSUMPTION: the attention queue shows plain text, so the link is a bare
// address on a line of its own.
export function headed({ repository, issue, title, question }) {
  const name = String(repository).split("/").at(-1);
  const where = title ? `${name} #${issue} "${title}"` : `${name} #${issue}`;
  return `${where}\nhttps://github.com/${repository}/issues/${issue}\n\n${question}`;
}

// The issue's title, or "" when GitHub would not give it.
// ASSUMPTION: a question shown without its title is better than a question
// that is never asked, so a failed read does not stop the run.
export function issueTitle(repository, issue, run = gh) {
  try {
    return oneLine(run(["api", `repos/${repository}/issues/${issue}`, "--jq", ".title"]));
  } catch {
    return "";
  }
}

// Whether the issue or pull request `ref` names is still open. GitHub serves
// a pull request as an issue too, closed once it merges.
export function issueOpen(repository, ref) {
  const target = refTarget(ref, repository);
  return gh(["api", `repos/${target.repository}/issues/${target.number}`, "--jq", ".state"]).trim() === "open";
}
