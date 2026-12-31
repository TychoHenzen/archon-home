const REPORT_KEYS = ["asked", "unparked", "released", "retried", "stuck", "waiting", "problems", "later"];

export const emptySweepReport = () =>
  Object.fromEntries(REPORT_KEYS.map((key) => [key, []]));
