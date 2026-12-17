// What a combined housekeeping issue holds so that it stays within
// COMBINED_BODY_LIMIT and refinement can quote it whole. `lay({ items, moved })`
// is the issue's text for those items and the corrections moved into it
// (issue-text.mjs).
import { COMBINED_BODY_LIMIT, itemsOf } from "./decisions.mjs";

const fits = (made) => made.problem === "" && made.body.length <= COMBINED_BODY_LIMIT;

function tooLong({ body }) {
  const size = `${body.length} characters with only its first item`;
  const limit = `over the ${COMBINED_BODY_LIMIT} a combined housekeeping issue may take`;
  return `the issue is ${size}, ${limit}: shorten its idea, context and questions`;
}

// The corrections carried from a split issue that still fit after `kept`, in
// order, and the ones that do not. No record waits for a correction, since it
// sits on the split issue, so one that does not fit is left over for a comment
// on the new issue, and it does not stop a later one from fitting.
function moveCarried(lay, kept, carried) {
  const moved = [];
  const over = [];
  for (const item of carried) {
    const room = fits(lay({ items: kept, moved: [...moved, item] }));
    (room ? moved : over).push(item);
  }
  return { moved, over };
}

// The first item, then the others in order while the body still fits. A record
// whose item is left out waits for a later run.
function keepItems(lay, items, moved) {
  const kept = items.slice(0, 1);
  for (const item of items.slice(1)) {
    if (!fits(lay({ items: [...kept, item], moved }))) {
      break;
    }
    kept.push(item);
  }
  return kept;
}

// The combined issue for `decision`, as `lay` makes it. The first item always
// goes in (a body that cannot hold even that is a problem), then the carried
// corrections, then the other items. The result's `refs` are the records whose
// items made it in, `moved` the corrections that did, and `over` those that did
// not.
export function combinedText(lay, decision, carried) {
  const items = itemsOf(decision);
  const first = lay({ items: items.slice(0, 1), moved: [] });
  if (first.problem !== "") {
    return first;
  }
  if (first.body.length > COMBINED_BODY_LIMIT) {
    return { ...first, problem: tooLong(first) };
  }
  const { moved, over } = moveCarried(lay, items.slice(0, 1), carried);
  return { ...lay({ items: keepItems(lay, items, moved), moved }), over };
}
