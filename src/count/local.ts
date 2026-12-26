/** Opens a finished data set from disk with the site's own reader, for the scripts that check it. */
import { open, readFile } from "node:fs/promises";
import type { Source } from "pmtiles";
import { openData } from "./data";

/** Ways to read a finished data set's files. */
export function localFiles(name: string) {
  const folder = `public/data/${name}/`;
  const read = { bytes: 0 };
  const openTiles = (file: string): Source => {
    const handle = open(folder + file);
    return {
      getKey: () => file,
      async getBytes(offset, length) {
        const buffer = new Uint8Array(length);
        const { bytesRead } = await (await handle).read(buffer, 0, length, offset);
        read.bytes += bytesRead;
        return { data: buffer.buffer.slice(0, bytesRead) };
      },
    };
  };
  const readSmall = async (file: string) => new Uint8Array(await readFile(folder + file));
  return { readSmall, openTiles, read };
}

export async function openLocal(name: string) {
  const files = localFiles(name);
  return { ...(await openData(files.readSmall, files.openTiles)), ...files };
}
