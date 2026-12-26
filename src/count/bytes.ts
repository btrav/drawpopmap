/** Unzip a file here in the browser, because some hosts can't be told to mark it as compressed. */
export async function unzip(
  zipped: Uint8Array<ArrayBuffer>,
  what: string,
  format: CompressionFormat = "gzip",
): Promise<Uint8Array<ArrayBuffer>> {
  try {
    const unzipped = new Blob([zipped]).stream().pipeThrough(new DecompressionStream(format));
    return new Uint8Array(await new Response(unzipped).arrayBuffer());
  } catch (cause) {
    throw new Error(`${what} is damaged: it doesn't unzip`, { cause });
  }
}

/**
 * Read n whole numbers of 4 bytes, lowest byte first. The file has the first byte of every
 * number, then every second byte and so on, which compresses far better.
 */
export function readNumbers(bytes: Uint8Array, start: number, n: number): Uint32Array {
  return Uint32Array.from(
    { length: n },
    (_, i) =>
      bytes[start + i]! |
      (bytes[start + n + i]! << 8) |
      (bytes[start + 2 * n + i]! << 16) |
      (bytes[start + 3 * n + i]! << 24),
  );
}

export const fromBase64 = (text: string) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
