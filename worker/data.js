/**
 * Serves the US and world data files from private R2 storage.
 *
 * This Worker is the only way in, and that is what keeps the bill at zero: on the Workers
 * Free plan Cloudflare stops it at 100,000 requests a day, about 3 million a month, well
 * under R2's 10 million free reads. Never make more than one R2 read per request, make the
 * bucket public, or move to the Paid plan without rethinking this.
 */
const PATH = /^\/drawpopmap\/((?:us|world)\/[\w.-]+)$/;
const ORIGIN = /^(https:\/\/benjamintravis\.com|http:\/\/localhost:\d+)$/;
const MAX_PIECE = 8_000_000;

export default {
  async fetch(request, env, ctx) {
    const origin = request.headers.get("origin") ?? "";
    const reply = (status, body, headers = {}) =>
      new Response(body, {
        status,
        headers: {
          ...headers,
          vary: "Origin",
          "x-content-type-options": "nosniff",
          ...(ORIGIN.test(origin) && { "access-control-allow-origin": origin }),
        },
      });

    if (request.method === "OPTIONS") {
      return reply(204, null, {
        "access-control-allow-methods": "GET",
        "access-control-allow-headers": "range",
        "access-control-max-age": "86400",
      });
    }
    if (request.method !== "GET") return reply(405, "Only GET works here");
    const url = new URL(request.url);
    const key = PATH.exec(url.pathname)?.[1];
    if (!key) return reply(404, "Not found");

    // The manifest keeps its name when the data changes. Every other name has a hash in it.
    if (key.endsWith("/manifest.json")) {
      const file = await env.DATA.get(key);
      if (!file) return reply(404, "Not found");
      return reply(200, file.body, { "content-type": "application/json", "cache-control": "max-age=60" });
    }

    let range;
    if (key.endsWith(".pmtiles")) {
      const [, first, last] = /^bytes=(\d+)-(\d+)$/.exec(request.headers.get("range") ?? "") ?? [];
      const length = last - first + 1;
      if (!(length > 0 && length <= MAX_PIECE)) return reply(416, "Ask for a piece of up to 8 MB");
      range = { offset: Number(first), length };
    }

    const cacheKey = `${url.origin}/${key}?${range ? `${range.offset}+${range.length}` : ""}`;
    let piece = await caches.default.match(cacheKey);
    if (!piece) {
      const file = await env.DATA.get(key, { range }).catch(() => null);
      if (!file) return reply(404, "Not found");
      const body = await file.arrayBuffer();
      const start = range?.offset ?? 0;
      piece = new Response(body, {
        headers: {
          "content-type": "application/octet-stream",
          "cache-control": "public, max-age=31536000, immutable",
          ...(range && { "content-range": `bytes ${start}-${start + body.byteLength - 1}/${file.size}` }),
        },
      });
      ctx.waitUntil(caches.default.put(cacheKey, piece.clone()));
    }
    return reply(range ? 206 : 200, piece.body, Object.fromEntries(piece.headers));
  },
};
