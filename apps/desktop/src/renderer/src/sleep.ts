/** Waits this many milliseconds. */
export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
