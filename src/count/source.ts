import type { Source } from "pmtiles";

/**
 * Reads pieces of a data file in parallel.
 *
 * "no-store" matters: with the browser cache on, Chrome fetches pieces of one file one at
 * a time, which made a 100-tile lasso take over 4 seconds instead of under half a second.
 */
export class ParallelSource implements Source {
  constructor(private readonly url: string) {}

  getKey(): string {
    return this.url;
  }

  async getBytes(offset: number, length: number, signal?: AbortSignal) {
    const response = await fetch(this.url, {
      cache: "no-store",
      headers: { range: `bytes=${offset}-${offset + length - 1}` },
      ...(signal && { signal }),
    });
    // Anything but 206 means an error, or a host that ignored the range and sent it all.
    if (response.status !== 206) throw new Error(`Data request failed (${response.status})`);
    return { data: await response.arrayBuffer() };
  }
}
