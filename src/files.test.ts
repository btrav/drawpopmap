import { afterEach, expect, test, vi } from "vitest";
import { loadFile } from "./files";

afterEach(() => vi.unstubAllGlobals());

const good = () => Promise.resolve(new Response(new Uint8Array([1, 2])));
/** Never answers, until it is stopped. */
const silent = (signal: AbortSignal) => new Promise<Response>((_, reject) => signal.addEventListener("abort", () => reject(new Error("stopped"))));

test("a file comes from the first host, or from the next if that one fails", async () => {
  const first = { good, missing: () => Promise.resolve(new Response("", { status: 404 })), offline: () => Promise.reject(new Error("offline")), silent };
  for (const [name, answer] of Object.entries(first)) {
    const asked: string[] = [];
    vi.stubGlobal("fetch", (url: string, { signal }: { signal: AbortSignal }) => {
      asked.push(url);
      return url.startsWith("https://a-") ? answer(signal) : good();
    });
    const [a, b] = [`https://a-${name}/`, `https://b-${name}/`];
    expect([...(await loadFile("x.bin", [a, b], 20))], name).toEqual([1, 2]);
    expect(asked, name).toEqual(name === "good" ? [`${a}x.bin`] : [`${a}x.bin`, `${b}x.bin`]);
    // The next file goes straight to the one that worked.
    asked.length = 0;
    await loadFile("y.bin", [a, b], 20);
    expect(asked, name).toEqual([`${name === "good" ? a : b}y.bin`]);
  }
});

test("it fails when no host has the file", async () => {
  vi.stubGlobal("fetch", () => Promise.resolve(new Response("", { status: 404 })));
  await expect(loadFile("x.bin", ["https://c/", "https://d/"])).rejects.toThrow("404");
});
