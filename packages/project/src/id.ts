let counter = 0;
/** A short id that is unique for this run of the app: the prefix, the time and a counter. */
export const newId = (prefix: string) => `${prefix}${Date.now().toString(36)}${(counter++).toString(36)}`;
