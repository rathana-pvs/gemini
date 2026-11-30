// Gemini daily quotas reset at midnight Pacific time.
const fmt = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/Los_Angeles',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

/** Current quota day as YYYY-MM-DD in America/Los_Angeles. */
export const pacificDay = (t: number = Date.now()): string => fmt.format(t);

export const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
