// Values from local.json, which is not in the repository. esbuild puts them in at build time.
declare const LOCAL: { writableCalendars?: string[]; noteVaults?: string[] };

/** The only calendars this plugin may change. With no local.json it can't change any. */
export const WRITABLE_CALENDARS: readonly string[] = LOCAL.writableCalendars ?? [];
/** Vaults that `obsidian://open` links in events may point to. The first is the current name, the rest are old names of the same vault. */
export const NOTE_VAULTS: readonly string[] = LOCAL.noteVaults ?? [];
