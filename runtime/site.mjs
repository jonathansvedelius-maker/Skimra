// Only built files belong here. Check the names before a URL parser can fold away dots.
import { constants, realpathSync } from "node:fs";
import { lstat, open, realpath } from "node:fs/promises";
import { extname, join, relative, resolve, sep } from "node:path";
import { pipeline } from "node:stream/promises";

const MAX = 16 * 1024 * 1024;
// How Angular (main-ABCD1234.js), Vite (index-Bx3_zQ1a.js) and others name what never changes. A name that
// only looks a little like it must not match: the file would be kept for a year.
export const HASHED = /[.-](?:[a-f0-9]{8,}|[A-Z0-9]{8}|(?=[\w-]*[A-Z])(?=[\w-]*\d)[\w-]{8})\.[^.]+$/;
const types = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json",
  ".webmanifest": "application/manifest+json",
  ".txt": "text/plain; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".jpeg": "image/jpeg",
  ".jpg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".avif": "image/avif",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
  ".ttf": "font/ttf",
  ".otf": "font/otf",
};

// Browsers do not follow the word about webrtc yet, so a script can still get out that way. docs/api.md says so.
// Angular inserts component styles and React sets style attributes. Neither needs inline scripts.
const policy = [
  "default-src 'none'", "script-src 'self'", "style-src 'self' 'unsafe-inline'",
  "connect-src 'self'", "img-src 'self'", "font-src 'self'", "manifest-src 'self'",
  "base-uri 'self'", "form-action 'self'", "frame-ancestors 'none'", "worker-src 'none'", "webrtc 'block'",
].join("; ");

function pathOf(url) {
  const raw = url.split("?", 1)[0];
  if (!raw.startsWith("/") || /%2f/i.test(raw)) return;
  let path;
  try {
    path = decodeURIComponent(raw);
  } catch {
    return;
  }
  const parts = path.slice(1).split("/");
  if (!parts.at(-1)) parts.pop();
  if (parts.some((name) => !name || /^[.]|[. ]$|[\\:%\x00-\x1f]|[~]|^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(name))) return;
  if (!extname(parts.at(-1) ?? "")) return ["index.html"];
  return parts;
}

export function siteAt(folder, key) {
  // The folder itself may be reached through a link, but nothing in it may lead out.
  // Only `native` writes out the short names of Windows, such as RUNNER~1, as `realpath` below does.
  const root = realpathSync.native(resolve(folder));
  return async (url, response, live, protect) => {
    const parts = pathOf(url);
    if (!parts) return false;
    const name = parts.at(-1);
    const type = types[extname(name).toLowerCase()];
    if (!type || parts.length > 64) return false;
    let path = root;
    try {
      let info;
      for (const part of parts) {
        path = join(path, part);
        info = await lstat(path, { bigint: true });
        if (info.isSymbolicLink()) return false;
      }
      if (!info.isFile() || info.nlink !== 1n || info.size > MAX) return false;
      if (relative(root, await realpath(path)) !== parts.join(sep)) return false;
      if (key && !relative(path, await realpath(key))) return false;
      const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
      try {
        const opened = await file.stat({ bigint: true });
        if (opened.ino !== info.ino || opened.dev !== info.dev || opened.size !== info.size) return false;
        const hashed = HASHED.test(name);
        const cache = !live || type.startsWith("text/html") ? "no-store" : hashed ? "max-age=31536000, immutable" : "no-cache";
        response.writeHead(200, {
          ...protect,
          "content-type": type,
          "cache-control": cache,
          "x-content-type-options": "nosniff",
          "x-dns-prefetch-control": "off",
          "content-security-policy": policy,
        });
        if (!info.size) response.end();
        else await pipeline(file.createReadStream({ end: Number(info.size) - 1 }), response);
        return true;
      } finally {
        await file.close();
      }
    } catch (error) {
      if (response.destroyed && error.code === "ERR_STREAM_PREMATURE_CLOSE") return true;
      if (["ENOENT", "ENOTDIR", "EACCES", "ELOOP", "ENAMETOOLONG", "EPERM"].includes(error.code)) return false;
      throw error;
    }
  };
}
