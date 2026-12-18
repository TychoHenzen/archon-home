// Whether the sub-issue links around the issues a patch changed still agree at both ends (patch.mjs).
import { sameRepository } from "./record.mjs";

// The [parent, child] records of every sub-issue link that a record of `here` names at either end.
function linksOf(here, ours) {
  return [...here.values()].flatMap((one) => [
    ...one.children.filter(ours).map((child) => [one, here.get(child.number)]),
    ...(ours(one.parent) ? [[here.get(one.parent.number), one]] : []),
  ]);
}

const bothEnds = (parent, child) =>
  parent?.children.some(({ number }) => number === child?.number) && child?.parent?.number === parent.number;

// Whether the issues around a changed one still agree on who is whose child. The classifier reads the
// Project's Parent issue field, a parent's children and a child's parent, and holds a root whose three
// disagree, so a link the pick read at one end only (a sub-issue that is Done, or a parent that is not
// active) cannot be patched. Only the links that touch a changed issue are checked.
export function agrees(issues, repository, changed) {
  const numbers = new Set(changed.map(({ number }) => number));
  const ours = (link) => Boolean(link) && sameRepository(link.repository, repository);
  const here = new Map(issues.filter(ours).map((one) => [one.number, one]));
  const touching = ([parent, child]) => numbers.has(parent?.number) || numbers.has(child?.number);
  return linksOf(here, ours).filter(touching).every(([parent, child]) => bothEnds(parent, child));
}
