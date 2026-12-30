// A reply can end after its last complete row but omit the array's closing
// bracket. Recover only that delimiter, never an unfinished row or extra text.
// All rows still go through the ordinary exact slot and scanner checks below.
export function parsePayload(text) {
  try {
    return JSON.parse(text);
  } catch (error) {
    const trimmed = text.trim();
    if (trimmed.startsWith("[") && trimmed.endsWith("}")) {
      try {
        return JSON.parse(trimmed + "]");
      } catch {
        // This was not just a missing outer delimiter; retain the real error.
      }
    }
    throw error;
  }
}
