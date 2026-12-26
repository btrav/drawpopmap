import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { download, Refused } from "./download";

const file = Uint8Array.from({ length: 1000 }, (_, i) => i % 251);
const calls = vi.fn<typeof fetch>();

beforeEach(() => {
  vi.useFakeTimers();
  calls.mockReset().mockImplementation(async () => new Response(file));
  vi.stubGlobal("fetch", calls);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

/** A server that never answers, until the browser gives up. */
const silence: typeof fetch = (_, init) =>
  new Promise((_, reject) => init!.signal!.addEventListener("abort", () => reject(init!.signal!.reason)));

test("a dropped or stalled download is tried once more", async () => {
  for (const problem of [async () => Promise.reject(new TypeError("Failed to fetch")), silence]) {
    calls.mockClear().mockImplementationOnce(problem);
    const wanted = download("https://example.com/a");
    await vi.runAllTimersAsync();
    expect(await wanted).toEqual(file);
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
