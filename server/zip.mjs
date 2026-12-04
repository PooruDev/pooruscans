// Minimal, strict ZIP/CBZ reader for chapter uploads (Node built-ins only). It never writes anything and never uses an archive entry name as a path:
// the caller gets entries (name, size, extract()) and decides what to keep. Anything unusual is rejected rather than interpreted:
// encryption, ZIP64, methods other than stored/deflate, symlinks, overlapping or out-of-range entries, wrong sizes or CRCs, trailing data, bombs.
import zlib from "node:zlib";

export class ZipError extends Error {}
const bad = (m) => { throw new ZipError(m); };
const CRC = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
export function crc32(buf, start = 0, end = buf.length) { let c = 0xffffffff; for (let i = start; i < end; i++) c = CRC[(c ^ buf[i]) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; }

// lim: { maxEntries, maxEntryBytes, maxTotalBytes }
export function readZip(buf, lim) {
  if (buf.length < 22 || buf.readUInt32LE(0) !== 0x04034b50) bad("not a ZIP/CBZ archive");
  // end of central directory: the last 22 + comment bytes; the comment must run exactly to the end of the file (no hidden trailing data)
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 65535); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50 && i + 22 + buf.readUInt16LE(i + 20) === buf.length) { eocd = i; break; }
  }
  if (eocd < 0) bad("archive is corrupted or has trailing data (no valid end record)");
  const disk = buf.readUInt16LE(eocd + 4), cdDisk = buf.readUInt16LE(eocd + 6), n = buf.readUInt16LE(eocd + 10), nAll = buf.readUInt16LE(eocd + 8),
    cdSize = buf.readUInt32LE(eocd + 12), cdOff = buf.readUInt32LE(eocd + 16);
  if (disk || cdDisk || n !== nAll) bad("multi-part archives are not supported");
  if (n === 0xffff || cdSize === 0xffffffff || cdOff === 0xffffffff) bad("ZIP64 archives are not supported");
  if (n > lim.maxEntries) bad("too many entries (limit " + lim.maxEntries + ")");
  if (cdOff + cdSize !== eocd) bad("archive is corrupted (central directory does not end at the end record)");
  const entries = [], ranges = []; let p = cdOff, total = 0;
  for (let i = 0; i < n; i++) {
    if (p + 46 > eocd || buf.readUInt32LE(p) !== 0x02014b50) bad("archive is corrupted (bad directory entry)");
    const made = buf.readUInt16LE(p + 4), flags = buf.readUInt16LE(p + 8), method = buf.readUInt16LE(p + 10), crc = buf.readUInt32LE(p + 16),
      csize = buf.readUInt32LE(p + 20), usize = buf.readUInt32LE(p + 24), nl = buf.readUInt16LE(p + 28), el = buf.readUInt16LE(p + 30), cl = buf.readUInt16LE(p + 32),
      dstart = buf.readUInt16LE(p + 34), ext = buf.readUInt32LE(p + 38), lo = buf.readUInt32LE(p + 42);
    if (p + 46 + nl + el + cl > eocd) bad("archive is corrupted (directory entry out of range)");
    const raw = buf.subarray(p + 46, p + 46 + nl), name = flags & 0x800 ? raw.toString("utf8") : raw.toString("latin1");
    p += 46 + nl + el + cl;
    if (dstart) bad("multi-part archives are not supported");
    if (flags & 0x41) bad("encrypted archives are not supported");
    if (csize === 0xffffffff || usize === 0xffffffff || lo === 0xffffffff) bad("ZIP64 archives are not supported");
    if (method !== 0 && method !== 8) bad("unsupported compression method " + method);
    if (made >> 8 === 3 && ((ext >>> 16) & 0o170000) === 0o120000) bad("symbolic links are not allowed in archives");
    const isDir = name.endsWith("/");
    if (isDir) { if (usize || csize) bad("archive is corrupted (directory with data)"); entries.push({ name, dir: true, size: 0 }); continue; }
    if (usize > lim.maxEntryBytes) bad("an entry is larger than the limit of " + (lim.maxEntryBytes >> 20) + " MB");
    if (method === 0 && csize !== usize) bad("archive is corrupted (stored entry with different sizes)");
    if (usize > 65536 && usize / Math.max(csize, 1) > 200) bad("an entry has a suspicious compression ratio");
    total += usize; if (total > lim.maxTotalBytes) bad("archive expands beyond the limit of " + (lim.maxTotalBytes >> 20) + " MB");
    // local header must agree with the directory and lie inside the data area
    if (lo + 30 > cdOff || buf.readUInt32LE(lo) !== 0x04034b50) bad("archive is corrupted (bad local header)");
    const lnl = buf.readUInt16LE(lo + 26), lel = buf.readUInt16LE(lo + 28), ds = lo + 30 + lnl + lel, de = ds + csize;
    if (de > cdOff) bad("archive is corrupted (entry data out of range)");
    ranges.push([lo, de]);
    entries.push({
      name, dir: false, size: usize,
      extract() {
        const data = buf.subarray(ds, de);
        let out;
        if (method === 0) out = Buffer.from(data);
        else { try { out = zlib.inflateRawSync(data, { maxOutputLength: usize + 1 }); } catch (_) { bad("an entry is corrupted or larger than declared"); } }
        if (out.length !== usize) bad("an entry's size does not match the directory");
        if (crc32(out) !== crc) bad("an entry failed its checksum (corrupted)");
        return out;
      },
    });
  }
  if (p !== eocd) bad("archive is corrupted (unexpected data after the directory)");
  ranges.sort((a, b) => a[0] - b[0]);
  for (let i = 1; i < ranges.length; i++) if (ranges[i][0] < ranges[i - 1][1]) bad("archive has overlapping entries");
  return entries;
}
