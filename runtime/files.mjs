// File contents live in the same transaction and backup as the record.
// Only a random reference goes through views and drawings.
import { randomBytes } from "node:crypto";
import { crc32, inflateSync } from "node:zlib";

export const isFile = (f) => f.type === "Image" || f.type === "File";
export const MAX = 10_000_000;
// The whole database of a space is about 10 MB.
export const MAX_SPACE = 2_000_000;
export const TABLE = `CREATE TABLE IF NOT EXISTS _files (
  ref TEXT PRIMARY KEY, field TEXT NOT NULL, record INTEGER NOT NULL,
  sender TEXT NOT NULL, size INTEGER NOT NULL, content BLOB NOT NULL,
  UNIQUE(field, record)
)`;
function check(ok) {
  if (!ok) throw new Error("Invalid file");
}
// The largest cameras in phones take 50 million pixels.
const dimensions = (w, h) => check(w && h && w * h <= 64_000_000);
const exif = Buffer.from("Exif\0\0");

// Rebuild only the orientation tag. No offsets into the original metadata survive.
function orientation(b) {
  if (b.subarray(0, 6).equals(exif)) b = b.subarray(6);
  const little = b.toString("latin1", 0, 2) === "II";
  const u16 = (p) => little ? b.readUInt16LE(p) : b.readUInt16BE(p);
  const u32 = (p) => little ? b.readUInt32LE(p) : b.readUInt32BE(p);
  check((little || u16(0) === 0x4d4d) && u16(2) === 42);
  const start = u32(4);
  const count = u16(start);
  check(start >= 8 && start + 2 + 12 * count <= b.length);
  for (let i = 0; i < count; i++) {
    const p = start + 2 + i * 12;
    if (u16(p) !== 274) continue;
    const turn = u16(p + 8);
    check(u16(p + 2) === 3 && u32(p + 4) === 1 && turn <= 8);
    // Some cameras write 0, which says nothing.
    if (turn < 2) return;
    const clean = Buffer.from("4d4d002a00000008000101120003000000010000000000000000", "hex");
    clean[19] = turn;
    return clean;
  }
}

function jpeg(b) {
  const parts = [b.subarray(0, 2)];
  let p = 2, turn, frame, scan, tables;
  while (p < b.length) {
    check(parts.length < 8192 && b[p++] === 255);
    while (b[p] === 255) p++;
    const tag = b[p++];
    if (tag === 217) {
      // Phones put more pictures or a film after the end. None of it is kept.
      check(frame && scan && tables);
      if (turn) parts.splice(1, 0, Buffer.from([255, 225, 0, 34]), exif, turn);
      return Buffer.concat([...parts, b.subarray(p - 2, p)]);
    }
    const n = b.readUInt16BE(p);
    check(n >= 2 && p + n <= b.length);
    const data = b.subarray(p + 2, p + n);
    if (tag === 225 && data.subarray(0, 6).equals(exif)) turn = orientation(data);
    // Without these two the colours are wrong. They say how to read them, and nothing about the picture.
    const colours = (tag === 226 && data.toString("latin1", 0, 12) === "ICC_PROFILE\0") || (tag === 238 && data.toString("latin1", 0, 5) === "Adobe");
    if (colours) parts.push(b.subarray(p - 2, p + n));
    if (tag < 224 || (tag > 239 && tag !== 254)) {
      check([192, 193, 194, 196, 218, 219, 221].includes(tag));
      if (tag <= 194) {
        check(!frame && data[0] === 8 && data[5] > 0 && n === 8 + 3 * data[5]);
        dimensions(data.readUInt16BE(1), data.readUInt16BE(3));
        frame = true;
      }
      if (tag === 219) {
        check(n >= 67);
        tables = true;
      }
      parts.push(b.subarray(p - 2, p + n));
    }
    p += n;
    if (tag === 218) {
      check(frame && data[0] && n === 6 + 2 * data[0]);
      const start = p;
      while (p < b.length) {
        if (b[p] !== 255) p++;
        else if (b[p + 1] === 0 || (b[p + 1] >= 208 && b[p + 1] <= 215)) p += 2;
        else break;
      }
      check(p > start);
      parts.push(b.subarray(start, p));
      scan = true;
    }
  }
  check(false);
}

const signature = Buffer.from("89504e470d0a1a0a", "hex");
function png(b) {
  const parts = [signature], pixels = [];
  let p = 8, turn, stride, height, palette, indexed;
  while (p < b.length) {
    check(parts.length < 8192);
    const n = b.readUInt32BE(p);
    const tag = b.toString("latin1", p + 4, p + 8);
    const end = p + 8 + n;
    check(end + 4 <= b.length && crc32(b.subarray(p + 4, end)) === b.readUInt32BE(end));
    const data = b.subarray(p + 8, end);
    check(p !== 8 || tag === "IHDR");
    if (tag === "IHDR") {
      check(p === 8 && n === 13);
      const width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      dimensions(width, height);
      const depth = data[8], color = data[9];
      indexed = color === 3;
      const channels = [1, 0, 3, 1, 2, 0, 4][color];
      check(channels && [1, 2, 4, 8, 16].includes(depth) && (!indexed || depth <= 8) &&
        (color === 0 || indexed || depth >= 8) && !data[10] && !data[11] && !data[12]);
      stride = 1 + Math.ceil(width * channels * depth / 8);
      check(stride * height <= 64_000_000);
    } else if (tag === "PLTE") {
      check(!palette && !pixels.length && n && n <= 768 && n % 3 === 0);
      palette = true;
    } else if (tag === "IDAT") pixels.push(data);
    else if (tag === "eXIf") turn = orientation(data);
    else if (tag === "IEND") {
      check(!n && end + 4 === b.length && (!indexed || palette));
      const rows = inflateSync(Buffer.concat(pixels), { maxOutputLength: stride * height });
      check(rows.length === stride * height);
      for (let i = 0; i < rows.length; i += stride) check(rows[i] <= 4);
      if (turn) {
        const chunk = Buffer.alloc(12 + turn.length);
        chunk.writeUInt32BE(turn.length);
        chunk.write("eXIf", 4);
        turn.copy(chunk, 8);
        chunk.writeUInt32BE(crc32(chunk.subarray(4, -4)), chunk.length - 4);
        parts.splice(2, 0, chunk);
      }
      return Buffer.concat([...parts, b.subarray(p)]);
    } else check(/^[a-z][A-Za-z]{3}$/.test(tag) && !["acTL", "fdAT", "fcTL"].includes(tag));
    if (["IHDR", "iCCP", "sRGB", "gAMA", "cHRM", "PLTE", "IDAT", "tRNS"].includes(tag)) parts.push(b.subarray(p, end + 4));
    p = end + 4;
  }
  check(false);
}

function webp(b) {
  check(b.readUInt32LE(4) + 8 === b.length && b.toString("latin1", 8, 12) === "WEBP");
  let turn, alpha, picture, width, height, transparent = false;
  for (let p = 12; p < b.length;) {
    const tag = b.toString("latin1", p, p + 4);
    const n = b.readUInt32LE(p + 4);
    const end = p + 8 + n + (n % 2);
    check(end <= b.length);
    const data = b.subarray(p + 8, p + 8 + n);
    if (tag === "EXIF") turn = orientation(data);
    else if (tag === "ALPH") {
      check(!alpha && !picture && n > 1);
      alpha = b.subarray(p, end);
    } else if (tag === "VP8 " || tag === "VP8L") {
      check(!picture);
      picture = b.subarray(p, end);
      if (tag === "VP8 ") {
        check(n > 10 && !(data[0] & 1) && data.readUIntBE(3, 3) === 0x9d012a && (data.readUIntLE(0, 3) >>> 5) <= n - 10);
        width = data.readUInt16LE(6) & 16383;
        height = data.readUInt16LE(8) & 16383;
      } else {
        check(!alpha && n > 5 && data[0] === 47 && data[4] < 32);
        const bits = data.readUInt32LE(1);
        width = (bits & 16383) + 1;
        height = ((bits >>> 14) & 16383) + 1;
        transparent = Boolean(bits & (1 << 28));
      }
      dimensions(width, height);
    } else check(["VP8X", "ICCP", "XMP "].includes(tag) && (tag !== "VP8X" || (p === 12 && n === 10 && !(data[0] & 2))));
    p = end;
  }
  check(picture);
  const parts = [Buffer.from(b.subarray(0, 12))];
  if (turn || alpha) {
    const header = Buffer.alloc(18);
    header.write("VP8X");
    header.writeUInt32LE(10, 4);
    header[8] = (turn ? 8 : 0) | (alpha || transparent ? 16 : 0);
    header.writeUIntLE(width - 1, 12, 3);
    header.writeUIntLE(height - 1, 15, 3);
    parts.push(header);
  }
  if (alpha) parts.push(alpha);
  parts.push(picture);
  if (turn) parts.push(Buffer.from("455849461a000000", "hex"), turn);
  const result = Buffer.concat(parts);
  result.writeUInt32LE(result.length - 8, 4);
  return result;
}

export function inspect(b, image) {
  check(Buffer.isBuffer(b) && b.length <= MAX);
  if (b.subarray(0, 8).equals(signature)) return ["image/png", png(b)];
  if (b.readUInt16BE() === 0xffd8) return ["image/jpeg", jpeg(b)];
  if (b.toString("latin1", 0, 4) === "RIFF") return ["image/webp", webp(b)];
  check(!image && /^%PDF-(1\.[0-7]|2\.0)[\r\n]/.test(b.toString("latin1", 0, 10)));
  const tail = b.toString("latin1", Math.max(0, b.length - 1024));
  const offset = Number(/startxref\s+(\d+)\s+%%EOF\s*$/.exec(tail)?.[1]);
  check(offset > 0 && offset < b.length && /^(xref\s|\d+\s+\d+\s+obj\b)/.test(b.toString("latin1", offset, offset + 64)));
  return ["application/pdf", b];
}

// One bounded message: a JSON line with the usual command and lengths, then raw bytes.
// No name, temporary disk file, reusable upload ticket or separate commit.
export function unpack(bytes, limit) {
  const end = bytes.indexOf(10);
  check(end > 0 && end <= limit);
  const [input, sizes] = JSON.parse(bytes.toString("utf8", 0, end));
  let p = end + 1;
  check(Array.isArray(sizes) && sizes.length > 0 && sizes.length <= 32);
  for (const [name, size] of sizes) {
    check(typeof name === "string" && Object.hasOwn(input.values, name) && input.values[name] === null);
    check(Number.isInteger(size) && size > 0 && size <= MAX && p + size <= bytes.length);
    input.values[name] = bytes.subarray(p, p + size);
    p += size;
  }
  check(p === bytes.length);
  return input;
}

export function upload(raw, image, most = MAX) {
  check(raw.length <= most);
  const [type, bytes] = inspect(raw, image);
  check(bytes.length <= MAX);
  return { ref: randomBytes(24).toString("hex"), type, bytes };
}

function forget(statement, field, id) {
  statement("DELETE FROM _files WHERE field = ? AND record = ?").run(field.at, id);
}

// Also those in a field that the app no longer has. `at` is the part of the name before the field.
export function forgetAll(statement, at, id) {
  statement("DELETE FROM _files WHERE record = ? AND substr(field, 1, length(?)) = ?").run(id, at, at);
}

const at = (field, id, ref) => `file:${field.at}:${id}:${ref}`;
export function save(statement, vault, field, id, value, user, full) {
  forget(statement, field, id);
  if (!value) return "";
  const { ref, type, bytes } = value;
  const sender = String(user?.id ?? user?.role ?? "");
  const used = statement("SELECT sum(size) AS total, sum(IIF(sender = ?, size, 0)) AS mine FROM _files").get(sender);
  if (used.total + bytes.length > 100 * MAX || used.mine + bytes.length > (sender ? 10 : 50) * MAX) throw full;
  const plain = Buffer.concat([Buffer.from(type + "\n"), bytes]);
  const content = vault.seal(plain, at(field, id, ref));
  statement("INSERT INTO _files VALUES (?, ?, ?, ?, ?, ?)").run(ref, field.at, id, sender, bytes.length, content);
  return ref;
}

// So many at the same time, and fewer from one place, so that somebody slow does not hold up the others.
// Gives what to call when it is done, or nothing when there is no room.
export function turns(most, each) {
  const held = new Map();
  let all = 0;
  return (place) => {
    const mine = held.get(place) ?? 0;
    if (all >= most || (place && mine >= each)) return null;
    all++;
    held.set(place, mine + 1);
    return () => {
      all--;
      const left = held.get(place) - 1;
      if (left) held.set(place, left);
      else held.delete(place);
    };
  };
}

// A browser asks for six at a time.
const sending = turns(24, 8);
const LONGEST = 120_000;
export function serve(statement, vault, response, field, id, ref, inline, place) {
  const done = sending(place);
  if (!done) {
    response.writeHead(429, { "cache-control": "no-store" }).end();
    return true;
  }
  const row = statement("SELECT content FROM _files WHERE ref = ? AND field = ? AND record = ?").get(ref, field.at, id);
  if (!row) {
    done();
    return false;
  }
  const late = setTimeout(() => response.destroy(), LONGEST);
  response.once("close", () => {
    clearTimeout(late);
    done();
  });
  const bytes = vault.openBytes(row.content, at(field, id, ref));
  const split = bytes.indexOf(10);
  const type = bytes.toString("ascii", 0, split);
  const show = inline && type.startsWith("image/");
  response.writeHead(200, {
    "content-type": type,
    "content-disposition": show ? "inline" : `attachment; filename="file.${type.split("/")[1]}"`,
    "content-security-policy": "default-src 'none'; sandbox; frame-ancestors 'none'",
    "x-content-type-options": "nosniff",
    "cross-origin-resource-policy": "same-origin",
    "referrer-policy": "no-referrer",
    "cache-control": "private, no-store",
  });
  response.end(bytes.subarray(split + 1));
  return true;
}
