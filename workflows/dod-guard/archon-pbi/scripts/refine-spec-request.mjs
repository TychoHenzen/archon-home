import { readFileSync } from "node:fs";
import { join } from "node:path";

export const REQUEST_FILE = "addressed-refine-request.json";

function readSelection(dir) {
  try {
    return JSON.parse(readFileSync(join(dir, REQUEST_FILE), "utf8"));
  } catch (error) {
    if (error?.code === "ENOENT") return null;
    throw error;
  }
}

function selectedCommentId(selection) {
  if (!Number.isSafeInteger(selection.commentId) || selection.commentId < 1) {
    throw new Error("addressed refine request must name a positive commentId");
  }
  return selection.commentId;
}

function preparedRequest(input, commentId) {
  const request = (input.refineRequests ?? []).find((item) => item.commentId === commentId);
  if (!request) {
    throw new Error("addressed refine request was not present in the prepared issue input");
  }
  return request;
}

function liveRequest(context, commentId) {
  const live = context.runRequestAction({ ...context.requestContext, action: "list" });
  if (!live.ok || !Array.isArray(live.requests)) {
    throw new Error(`Could not verify the live refine requests for issue #${context.requestContext.issue}`);
  }
  return live.requests.find((item) => item.commentId === commentId);
}

export function addressedRequest(context) {
  const selection = readSelection(context.dir);
  if (!selection) return null;

  const commentId = selectedCommentId(selection);
  const prepared = preparedRequest(context.input, commentId);
  const current = liveRequest(context, commentId);
  if (!current) return { commentId, alreadyCleared: true };
  if (current.reason !== prepared.reason) {
    throw new Error("addressed refine request no longer matches the prepared request");
  }
  return { commentId, alreadyCleared: false };
}

export function clearAddressedRequest(context) {
  if (!context.addressed || context.addressed.alreadyCleared) return;

  const cleared = context.runRequestAction({
    ...context.requestContext,
    action: "clear",
    comments: [context.addressed.commentId],
  });
  const requestRemains = cleared.requests.some(
    (item) => item.commentId === context.addressed.commentId,
  );
  if (!cleared.ok || requestRemains) {
    const message = [
      `GitHub did not clear addressed refine request ${context.addressed.commentId}`,
      `for issue #${context.requestContext.issue}`,
    ].join(" ");
    throw new Error(message);
  }
}
