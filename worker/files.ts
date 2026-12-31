/**
 * The files that the page loads besides the population data: borders, the place search and the backup map.
 *
 * Usage: node worker/files.ts      copies them to public/data/files/<version>/, ready to publish
 *
 * Their folder is named after what is in them, so a page never gets files that it wasn't made for. Versions
 * that were there before stay, for pages that are still open.
 */
import { createHash } from "node:crypto";
import { copyFileSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

const ROOT = join(import.meta.dirname, "..", "public");
const OUT = join(ROOT, "data", "files");

const names = () => ["backup-map.bin", "search.bin", ...readdirSync(join(ROOT, "places")).map((name) => `places/${name}`)].sort();

/** A short code that changes when any of the files does. */
export function filesVersion(): string {
  const hash = createHash("sha256");
  for (const name of names()) hash.update(`${name}\0`).update(createHash("sha256").update(readFileSync(join(ROOT, name))).digest());
  return hash.digest("hex").slice(0, 10);
}

if (import.meta.main ?? process.argv[1] === import.meta.filename) {
  const version = filesVersion();
  for (const name of names()) {
    const to = join(OUT, version, name);
    mkdirSync(dirname(to), { recursive: true });
    copyFileSync(join(ROOT, name), to);
  }
  writeFileSync(
    join(OUT, "_headers"),
    "/*\n  Access-Control-Allow-Origin: *\n  X-Content-Type-Options: nosniff\n  Cache-Control: public, max-age=31536000, immutable\n",
  );
  console.log(`Version ${version}: ${names().length} files. In public/data/files: ${readdirSync(OUT).join(", ")}`);
}
