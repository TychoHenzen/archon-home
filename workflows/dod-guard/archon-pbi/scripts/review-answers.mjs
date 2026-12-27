export function answerList(raw) {
  const wrapped = Array.isArray(raw?.value) && raw.Count === raw.value.length &&
    Object.keys(raw).length === 2;
  const list = wrapped ? raw.value : raw;
  if (!Array.isArray(list)) throw new Error("is not a JSON array of answers");
  return list;
}

export function batchAnswers(questions, byId) {
  const answers = [];
  for (const { id, slot } of questions) {
    const answer = byId.get(id);
    if (!answer) continue;
    if (answer.status === "answered" && slot === `file:${answer.path}`) {
      answers.push({ ...answer, slot });
    } else {
      answers.push(answer);
    }
  }
  return answers;
}

export function normalizeRulingPaths(result) {
  if (!Array.isArray(result.rulings)) return;
  for (const ruling of result.rulings) {
    if (typeof ruling?.slot === "string") ruling.slot = ruling.slot.replace(/^file\//u, "file:");
  }
}
