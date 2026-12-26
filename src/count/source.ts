import type { Source } from "pmtiles";
import { download } from "./download";

/** Download up to this many unneeded bytes rather than make another request. */
const GAP = 65_536;
/** Longest piece to ask for, so that big shapes still download several pieces at once. */
const LONGEST = 1_000_000;

interface Wanted {
  start: number;
  end: number;
  resolve(data: { data: ArrayBuffer }): void;
  reject(error: unknown): void;
}

/** Split what is wanted into groups that are close enough together to download as one piece. */
export function group<T extends { start: number; end: number }>(wanted: T[]): T[][] {
  const groups: T[][] = [];
  let [start, end] = [0, -Infinity];
  for (const piece of [...wanted].sort((a, b) => a.start - b.start)) {
    if (piece.start - end <= GAP && Math.max(end, piece.end) - start <= LONGEST) {
      groups.at(-1)!.push(piece);
      end = Math.max(end, piece.end);
    } else {
      groups.push([piece]);
      ({ start, end } = piece);
    }
  }
  return groups;
}

/**
 * Reads pieces of a data file in parallel, asking for pieces that are close together in one
 * request. Neighboring tiles are, and the number of requests a day is limited.
 *
 * "no-store" matters: with the browser cache on, Chrome fetches pieces of one file one at
 * a time, which made a 100-tile lasso take over 4 seconds instead of under half a second.
 */
export class ParallelSource implements Source {
  private waiting: Wanted[] = [];

  constructor(private readonly url: string) {}

  getKey(): string {
    return this.url;
  }

  getBytes(offset: number, length: number): Promise<{ data: ArrayBuffer }> {
    return new Promise((resolve, reject) => {
      // A shape asks for all its tiles at once, so wait until it has.
      if (!this.waiting.length) setTimeout(() => this.send());
      this.waiting.push({ start: offset, end: offset + length, resolve, reject });
    });
  }

  private send(): void {
    const wanted = this.waiting;
    this.waiting = [];
    for (const pieces of group(wanted)) void this.fetchTogether(pieces);
  }

  private async fetchTogether(pieces: Wanted[]): Promise<void> {
    const start = pieces[0]!.start;
    const end = Math.max(...pieces.map((piece) => piece.end));
    try {
      // Anything but 206 means an error, or a host that ignored the range and sent it all.
      const options: RequestInit = { cache: "no-store", headers: { range: `bytes=${start}-${end - 1}` } };
      const data = await download(this.url, options, 206);
      for (const piece of pieces) piece.resolve({ data: data.slice(piece.start - start, piece.end - start).buffer });
    } catch (error) {
      for (const piece of pieces) piece.reject(error);
    }
  }
}
