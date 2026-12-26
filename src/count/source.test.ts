import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { download, Refused } from "./download";
import { group, ParallelSource } from "./source";

const file = Uint8Array.from({ length: 200_000 }, (_, i) => (i * 7) % 251);
const slice = (init?: RequestInit) => {
  const [, first, last] = /bytes=(\d+)-(\d+)/.exec(new Headers(init?.headers).get("range") ?? "") ?? [];
  return new Response(file.slice(Number(first), Number(last) + 1), { status: 206 });
};
const calls = vi.fn<typeof fetch>();

beforeEach(() => {
  vi.useFakeTimers();
  calls.mockReset().mockImplementation(async (_, init) => slice(init));
  vi.stubGlobal("fetch", calls);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

/** A server that never answers, until the browser gives up. */
const silence: typeof fetch = (_, init) =>
  new Promise((_, reject) => init!.signal!.addEventListener("abort", () => reject(init!.signal!.reason)));

test("pieces close together come in one request, and each caller gets its own", async () => {
  const source = new ParallelSource("https://example.com/a.pmtiles");
  const wanted = [[5000, 300], [0, 1000], [900, 200], [190_000, 10_000]] as const;
  const all = Promise.all(wanted.map(([offset, length]) => source.getBytes(offset, length)));
  await vi.runAllTimersAsync();
  (await all).forEach(({ data }, i) => {
    const [offset, length] = wanted[i]!;
    expect(new Uint8Array(data)).toEqual(file.slice(offset, offset + length));
  });
  expect(calls).toHaveBeenCalledTimes(2);
});

test("a group is never longer than the limit, unless one piece is", () => {
  const pieces = Array.from({ length: 50 }, (_, i) => ({ start: i * 60_000, end: i * 60_000 + 50_000 }));
  const groups = group([...pieces].reverse());
  expect(groups.flat()).toEqual(pieces);
  expect(groups.length).toBe(4);
  for (const g of groups) expect(g.at(-1)!.end - g[0]!.start).toBeLessThanOrEqual(1_000_000);
  expect(group([{ start: 0, end: 5e6 }]).length).toBe(1);
});

test("a dropped or stalled download is tried once more", async () => {
  for (const problem of [async () => Promise.reject(new TypeError("Failed to fetch")), silence]) {
    calls.mockClear().mockImplementationOnce(problem);
    const wanted = download("https://example.com/a", { headers: { range: "bytes=0-9" } }, 206);
    await vi.runAllTimersAsync();
    expect(await wanted).toEqual(file.slice(0, 10));
    expect(calls).toHaveBeenCalledTimes(2);
  }
});

test("a server that stays silent ends in an error, not a wait for ever", async () => {
  calls.mockImplementation(silence);
  const wanted = expect(download("https://example.com/a")).rejects.toThrow("stalled");
  await vi.advanceTimersByTimeAsync(25_000);
  await wanted;
});

test("a slow download that keeps moving is left alone", async () => {
  calls.mockImplementationOnce(async () => {
    let sent = 0;
    const body = new ReadableStream<Uint8Array>({
      async pull(controller) {
        await new Promise((done) => setTimeout(done, 8000));
        if (sent++ < 5) controller.enqueue(Uint8Array.of(sent));
        else controller.close();
      },
    });
    return new Response(body);
  });
  const wanted = download("https://example.com/a");
  await vi.runAllTimersAsync();
  expect([...(await wanted)]).toEqual([1, 2, 3, 4, 5]);
  expect(calls).toHaveBeenCalledTimes(1);
});

test("a missing file isn't asked for twice", async () => {
  calls.mockImplementation(async () => new Response("", { status: 404 }));
  const wanted = expect(download("https://example.com/a")).rejects.toBeInstanceOf(Refused);
  await vi.runAllTimersAsync();
  await wanted;
  expect(calls).toHaveBeenCalledTimes(1);
});
