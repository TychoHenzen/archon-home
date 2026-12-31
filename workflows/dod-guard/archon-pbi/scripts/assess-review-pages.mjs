// A single first-review result can have hundreds of comments and replies.
import { REVIEW_NODE_FIELDS, REVIEW_THREAD_NODE_FIELDS } from "./assess-queries.mjs";

const PAGE_SELECTION = {
  reviews: `nodes { ${REVIEW_NODE_FIELDS} }`,
  reviewThreads: `nodes { ${REVIEW_THREAD_NODE_FIELDS} }`,
};

function connectionQuery(kind) {
  return `query($owner: String!, $name: String!, $number: Int!, $after: String!) {
    repository(owner: $owner, name: $name) { pullRequest(number: $number) {
      headRefOid page: ${kind}(first: 100, after: $after) {
        pageInfo { hasNextPage endCursor } ${PAGE_SELECTION[kind]}
      }
    } }
  }`;
}

function nextPage({ pull, kind, after }, readPage) {
  const next = readPage(connectionQuery(kind), { number: pull.number, after });
  if (next.headRefOid !== pull.headRefOid) throw new Error(`PR #${pull.number} head changed during ${kind} pagination`);
  if (!Array.isArray(next.page?.nodes) || typeof next.page.pageInfo?.hasNextPage !== "boolean") {
    throw new Error(`Malformed ${kind} pagination`);
  }
  return next.page;
}

function requireIdentities(kind, nodes) {
  const ids = nodes.map((node) => kind === "reviews" ? node.databaseId : node.id);
  if (ids.some((id) => !id) || new Set(ids).size !== nodes.length) {
    throw new Error(`Duplicate or missing ${kind} identity`);
  }
}

function requireCursor(kind, after, cursors) {
  if (typeof after !== "string" || !after || cursors.has(after)) throw new Error(`Incomplete ${kind} pagination`);
  cursors.add(after);
}

function fullConnection(pull, kind, readPage) {
  let page = pull[kind];
  if (!page?.pageInfo?.hasNextPage) return page;
  const nodes = [...page.nodes];
  const cursors = new Set();
  while (page.pageInfo.hasNextPage) {
    const after = page.pageInfo.endCursor;
    requireCursor(kind, after, cursors);
    page = nextPage({ pull, kind, after }, readPage);
    nodes.push(...page.nodes);
  }
  requireIdentities(kind, nodes);
  return { nodes, pageInfo: { hasNextPage: false } };
}

export function completePullReview(pull, readPage) {
  return {
    ...pull,
    reviews: fullConnection(pull, "reviews", readPage),
    reviewThreads: fullConnection(pull, "reviewThreads", readPage),
  };
}

