import { FILE_URLS } from "./config";

/** How long a host may take to answer before we try the next, in milliseconds. */
const PATIENCE = 6000;
/** Hosts that didn't have a file. For the rest of the visit, they are tried last. */
const failed = new Set<string>();

/** Load one of the page's own files, such as "search.bin", from the first place that has it. */
export async function loadFile(name: string, hosts = FILE_URLS, patience = PATIENCE): Promise<Uint8Array<ArrayBuffer>> {
  let last: unknown;
  for (const host of [...hosts].sort((a, b) => Number(failed.has(a)) - Number(failed.has(b)))) {
    const stop = new AbortController();
    const timer = setTimeout(() => stop.abort(), patience);
    try {
      const response = await fetch(host + name, { signal: stop.signal });
      clearTimeout(timer); // It answered, so let it take its time.
      if (response.ok) return new Uint8Array(await response.arrayBuffer());
      last = new Error(`${name} didn't load: ${response.status}`);
    } catch (error) {
      last = error;
    }
    clearTimeout(timer);
    failed.add(host);
  }
  throw last;
}
