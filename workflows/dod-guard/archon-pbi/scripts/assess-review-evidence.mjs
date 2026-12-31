// Preserve the provider's original reviewed-head identity, not the current PR head.
function reviewIdentity(review) {
  return { id: review.databaseId, body: review.body, commit_id: review.commit?.oid,
    user: { id: review.author?.databaseId } };
}

function rootIdentity(thread) {
  const root=thread.comments.nodes[0];
  return { id: root?.databaseId, body: root?.body, pull_request_review_id: root?.pullRequestReview?.databaseId,
    original_commit_id: root?.originalCommit?.oid, path: root?.path,
    subject_type: typeof root?.subjectType === "string" ? root.subjectType.toLowerCase() : undefined,
    user: { id: root?.author?.databaseId } };
}

export function reviewEvidence(pull) {
  return { reviews: pull.reviews.nodes.map(reviewIdentity), comments: pull.reviewThreads.nodes.map(rootIdentity) };
}
