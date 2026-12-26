/** Give up on a download when nothing has arrived for this long, in milliseconds. */
const STALLED = 10_000;
/** How long to wait before the second try. */
const PAUSE = 500;

/** The server answered, but not with what was asked for. */
export class Refused extends Error {
  constructor(
    readonly status: number,
    url: string,
  ) {
    super(`${url} failed to load (${status})`);
  }
}

async function attempt(url: string, options: RequestInit, wanted: number): Promise<Uint8Array<ArrayBuffer>> {
  const control = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const wait = () => {
    clearTimeout(timer);
    timer = setTimeout(() => control.abort(new Error(`${url} stalled`)), STALLED);
  };
  wait();
  try {
    const response = await fetch(url, { ...options, signal: control.signal });
    if (response.status !== wanted) throw new Refused(response.status, url);
    const pieces: Uint8Array[] = [];
    let size = 0;
    const reader = response.body!.getReader();
    for (let next = await reader.read(); !next.done; next = await reader.read()) {
      pieces.push(next.value);
      size += next.value.length;
      wait();
    }
    const all = new Uint8Array(size);
    let at = 0;
    for (const piece of pieces) {
      all.set(piece, at);
      at += piece.length;
    }
    return all;
  } finally {
    clearTimeout(timer);
    control.abort(); // Stops the rest of an answer that isn't wanted.
  }
}

/** Download a file or a piece of one, trying once more if the connection drops or stalls. */
export async function download(url: string, options: RequestInit = {}, wanted = 200) {
  try {
    return await attempt(url, options, wanted);
  } catch (error) {
    // Asking again won't bring back a missing file.
    if (error instanceof Refused && error.status < 500) throw error;
    await new Promise((done) => setTimeout(done, PAUSE));
    return attempt(url, options, wanted);
  }
}
