// Values from local.json, which is not in the repository. esbuild puts them in at build time.
declare const LOCAL: { writableCalendars?: string[] };

/** For a test copy: the only calendars it may change. Without the list, Google's own permissions decide. */
export const TEST_CALENDARS: readonly string[] | null = LOCAL.writableCalendars ?? null;
