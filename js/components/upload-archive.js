/* js/components/upload-archive.js — Reads a ZIP/CBZ inside the admin's browser so cloud uploads can send the pages one by one. */
// A Cloudflare Worker has too little memory and CPU time to unpack a whole chapter archive, so for the deployed site the browser opens the archive and sends
// each page as its own request. These checks give fast, clear feedback; the Worker repeats the ones that protect storage (it validates and stores only images,
// under names it generates, and never sees archive paths). Same rules as server/zip.mjs: no ZIP64, encryption, symlinks or unusual methods, bounded sizes.
const UploadArchive = (() => {
  const LIM = { entries: 1500, entry: 25 << 20, total: 400 << 20, pages: 600 },
    EXT = { png: 1, jpg: 1, jpeg: 1, webp: 1, gif: 1, avif: 1 },
    fail = (m) => { throw new Error(m); },
    CRC = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })(),
    crc32 = (b) => { let c = -1; for (let i = 0; i < b.length; i++) c = CRC[(c ^ b[i]) & 255] ^ (c >>> 8); return (c ^ -1) >>> 0; },
    natural = (a, b) => a.localeCompare(b, "en", { numeric: true, sensitivity: "base" }) || (a < b ? -1 : a > b ? 1 : 0);
  function safeName(name) {
    if (!name || name.length > 1024 || /[\u0000-\u001f\u007f\\]/.test(name)) fail("an archive entry has an invalid name");
    if (name.startsWith("/") || /^[A-Za-z]:/.test(name) || name.split("/").some((s) => s === ".." || s === ".")) fail("an archive entry has an unsafe path");
  }
  async function inflate(bytes, cap) { // raw deflate -> bytes, never more than cap
    const rd = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("deflate-raw")).getReader(), parts = [];
    let n = 0;
    for (;;) {
      const { done, value } = await rd.read();
      if (done) break;
      n += value.length;
      if (n > cap) { try { await rd.cancel(); } catch (_) {} fail("an archive entry is larger than it declares"); }
      parts.push(value);
    }
    const out = new Uint8Array(n); let o = 0;
    parts.forEach((p) => { out.set(p, o); o += p.length; });
    return out;
  }
  async function read(file) {
    if (typeof DecompressionStream !== "function") fail("this browser cannot open ZIP files (DecompressionStream is missing); use a current Chrome, Edge, Firefox or Safari");
    const size = file.size;
    if (size < 22) fail("not a ZIP/CBZ archive");
    const tailStart = Math.max(0, size - 65557), tail = new DataView(await file.slice(tailStart).arrayBuffer());
    let e = -1;
    for (let i = tail.byteLength - 22; i >= 0; i--) if (tail.getUint32(i, true) === 0x06054b50) { e = i; break; }
    if (e < 0 || e + 22 + tail.getUint16(e + 20, true) !== tail.byteLength) fail("not a ZIP/CBZ archive");
    const disk = tail.getUint16(e + 4, true), cdDisk = tail.getUint16(e + 6, true), cnt = tail.getUint16(e + 10, true), cdSize = tail.getUint32(e + 12, true), cdOff = tail.getUint32(e + 16, true);
    if (disk || cdDisk || tail.getUint16(e + 8, true) !== cnt) fail("multi-part archives are not supported");
    if (cnt === 0xffff || cdSize === 0xffffffff || cdOff === 0xffffffff) fail("ZIP64 archives are not supported");
    if (cnt > LIM.entries) fail("the archive has too many entries");
    if (cdOff + cdSize > size) fail("the archive is corrupted");
    const cd = new DataView(await file.slice(cdOff, cdOff + cdSize).arrayBuffer()), td = new TextDecoder("utf-8"), items = [];
    let p = 0, total = 0;
    for (let i = 0; i < cnt; i++) {
      if (p + 46 > cd.byteLength || cd.getUint32(p, true) !== 0x02014b50) fail("the archive is corrupted");
      const made = cd.getUint16(p + 4, true), flags = cd.getUint16(p + 8, true), method = cd.getUint16(p + 10, true), crc = cd.getUint32(p + 16, true), csize = cd.getUint32(p + 20, true), usize = cd.getUint32(p + 24, true),
        nl = cd.getUint16(p + 28, true), el = cd.getUint16(p + 30, true), cl = cd.getUint16(p + 32, true), ext = cd.getUint32(p + 38, true), lho = cd.getUint32(p + 42, true);
      if (p + 46 + nl + el + cl > cd.byteLength) fail("the archive is corrupted");
      const name = td.decode(new Uint8Array(cd.buffer, cd.byteOffset + p + 46, nl));
      p += 46 + nl + el + cl;
      if (flags & 0x41) fail("encrypted archives are not supported");
      if ((made >> 8) === 3 && ((ext >>> 16) & 0xf000) === 0xa000) fail("the archive contains a symbolic link");
      items.push({ name, method, crc, csize, usize, lho, dir: name.endsWith("/") });
    }
    const pages = [], seen = new Set();
    for (const it of items) {
      if (it.dir) { safeName(it.name.slice(0, -1) || "x"); continue; }
      safeName(it.name);
      const base = it.name.split("/").pop(), low = it.name.toLowerCase();
      if (/(^|\/)__macosx\//.test(low) || /^(\.ds_store|thumbs\.db)$/.test(base.toLowerCase()) || base.startsWith("._")) continue;
      if (base.toLowerCase() === "comicinfo.xml") continue;
      if (seen.has(low)) fail("the archive has two entries with the same name");
      seen.add(low);
      if (it.method !== 0 && it.method !== 8) fail("the archive uses an unsupported compression method");
      if (it.usize > LIM.entry) fail("a page is larger than " + (LIM.entry >> 20) + " MB");
      total += it.usize;
      if (total > LIM.total) fail("the archive is larger than " + (LIM.total >> 20) + " MB unpacked");
      const x = (base.split(".").pop() || "").toLowerCase();
      if (!base.includes(".") || !EXT[x]) fail('the archive contains a file that is not an image ("' + base.slice(0, 60) + '"); only PNG, JPEG, WebP, GIF and AVIF pages are accepted');
      pages.push(it);
    }
    if (!pages.length) fail("the archive contains no images");
    if (pages.length > LIM.pages) fail("too many pages (limit " + LIM.pages + ")");
    pages.sort((a, b) => natural(a.name, b.name)); // original page order
    pages.forEach((it) => {
      it.load = async () => {
        const lh = new DataView(await file.slice(it.lho, it.lho + 30).arrayBuffer());
        if (lh.byteLength < 30 || lh.getUint32(0, true) !== 0x04034b50) fail("the archive is corrupted");
        const start = it.lho + 30 + lh.getUint16(26, true) + lh.getUint16(28, true);
        if (start + it.csize > cdOff) fail("the archive is corrupted");
        const raw = new Uint8Array(await file.slice(start, start + it.csize).arrayBuffer()), data = it.method === 0 ? raw : await inflate(raw, it.usize);
        if (data.length !== it.usize) fail("an archive entry does not match its declared size");
        if (crc32(data) !== it.crc) fail("an archive entry is corrupted (checksum)");
        return data;
      };
    });
    return pages;
  }
  return { read };
})();
