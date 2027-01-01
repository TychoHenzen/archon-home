import assert from "node:assert/strict";
import { test } from "node:test";
import { reviewEvidence } from "./assess-review-evidence.mjs";
import { REVIEW_NODE_FIELDS, REVIEW_THREAD_NODE_FIELDS, PULLS_QUERY } from "./assess-queries.mjs";

const original = "9d0b74db5aa723bc20f5cc73d767d8d1a6f7addb";
const current = "d7be082301f5a33073600c6ab9e6ced572b46876";
const review = {databaseId:55,body:"original",commit:{oid:original},author:{databaseId:101}};
const root = {databaseId:100,body:"finding",path:"src/a.js",subjectType:"FILE",originalCommit:{oid:original},
  author:{databaseId:101},pullRequestReview:{databaseId:55}};
const pull = {headRefOid:current,reviews:{nodes:[review]},reviewThreads:{nodes:[{comments:{nodes:[root]}}]}};

test("assessment preserves exact original provider identity rather than the current repaired head",()=>{
  const evidence=reviewEvidence(pull);
  assert.deepEqual(evidence.reviews,[{id:55,body:"original",commit_id:original,user:{id:101}}]);
  assert.deepEqual(evidence.comments,[{id:100,body:"finding",path:"src/a.js",subject_type:"file",
    original_commit_id:original,user:{id:101},pull_request_review_id:55}]);
  assert.ok(PULLS_QUERY.includes(REVIEW_NODE_FIELDS));
  assert.ok(PULLS_QUERY.includes(REVIEW_THREAD_NODE_FIELDS));
});

test("missing original identity remains missing rather than inferred from the current head",()=>{
  const missing = { ...pull, reviews: { nodes: [{ databaseId: 55 }] },
    reviewThreads: { nodes: [{ comments: { nodes: [{}] } }] } };
  const evidence = reviewEvidence(missing);
  assert.equal(evidence.reviews[0].commit_id,undefined);
  assert.equal(evidence.reviews[0].user.id,undefined);
  assert.equal(evidence.comments[0].original_commit_id,undefined);
  assert.equal(evidence.comments[0].subject_type,undefined);
});
