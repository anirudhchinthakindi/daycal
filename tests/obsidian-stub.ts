(globalThis as { window?: unknown }).window ??= globalThis;
type Req = { url: string; method?: string; headers?: Record<string, string>; body?: string; contentType?: string };
type Res = { status: number; text: string };
let impl: (r: Req) => Promise<Res>;
export const setRequestUrl = (f: typeof impl) => { impl = f; };
export const requestUrl = (r: Req) => impl(r);
export const Platform = { isDesktopApp: true, isMobile: false };
export class Notice { constructor(public text: unknown) {} }
export class App {}
export class TFile {}
export const normalizePath = (path: string) => path.replace(/^\/+|\/+$/g, '');
