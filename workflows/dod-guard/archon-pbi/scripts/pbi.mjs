// The script nodes of the pbi queues and the blocks they include. Each
// command reads the files and flags its node passes, decides through
// route.mjs, step.mjs or tasks.mjs, and prints JSON for the node's
// output_format. The commands themselves live in the pbi-*.mjs modules,
// grouped by the nodes that run them; this file only names them. The report
// node is not here: it runs after a failed dod-guard pin, so it has a script
// of its own that loads none of the modules these commands load (pbi-report.mjs).
import { runCli } from "../../archon-shared/scripts/cli.mjs";
import { reaskOf } from "./reask-tick.mjs";
import { reviewReaskOf } from "./review-reask-tick.mjs";
import { nextQuestion } from "./questions.mjs";
import { answerCommand, gateCommand, questionCommand, recordAnswersCommand } from "./pbi-ask.mjs";
import { closeCommand } from "./pbi-close.mjs";
import { pickCommand } from "./pbi-pick.mjs";
import { queuePreflight } from "./pick-checks.mjs";
import { busyReason } from "./runs.mjs";
import { fitCommand, routeCommand } from "./pbi-route.mjs";
import { actCommand, settleCommand } from "./pbi-settle.mjs";
import { leftCommand, nextCommand, recordCommand, statusCommand, tasksCommand } from "./pbi-tasks.mjs";
import { settleAside } from "./aside.mjs";
import { adoptCommand, tickCommand } from "./pbi-work.mjs";
import { guardedWorkCommand } from "./work-guard.mjs";

runCli({
  url: import.meta.url,
  name: "pbi.mjs",
  commands: {
    preflight: (args) => JSON.stringify(queuePreflight(args)),
    pick: pickCommand,
    reask: (args) => JSON.stringify(reaskOf(args, { busy: busyReason })),
    "review-reask": (args) => JSON.stringify(reviewReaskOf(args)),
    route: routeCommand,
    fit: fitCommand,
    close: closeCommand,
    adopt: adoptCommand,
    work: guardedWorkCommand,
    tick: tickCommand,
    settle: (args) => settleAside(args) ?? settleCommand(args),
    act: actCommand,
    question: questionCommand,
    answer: answerCommand,
    gate: gateCommand,
    "ask-next": (args) => JSON.stringify(nextQuestion(args)),
    "ask-record": recordAnswersCommand,
    tasks: tasksCommand,
    next: nextCommand,
    record: recordCommand,
    left: leftCommand,
    status: statusCommand,
  },
});

