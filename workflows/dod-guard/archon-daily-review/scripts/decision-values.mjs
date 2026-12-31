export const REPOSITORY = /^[\w.-]+\/[\w.-]+$/u;
export const text = (value) =>
  typeof value === "string" ? value.trim() : "";
export const positive = (value) => Number.isInteger(value) && value > 0;
// A value as trimmed text of at most `max` characters, for the digest.
export const clip = (value, max) => {
  const whole = String(value ?? "").trim();
  return whole.length > max ? `${whole.slice(0, max)}...` : whole;
};

export const parksIncomplete = (digest) =>
  digest.parkRead?.complete === false || digest.collectionRead?.complete === false;
