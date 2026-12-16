// ---------------------------------------------------------------------------
// zip-writer.js - a small ZIP writer for the records pack (v232).
//
// WHY       The records pack (records-pack.js) hands one job's records to an
//           insurer, a tribunal or a solicitor as ONE file. A .zip opens on
//           every computer and phone with nothing to install. No library:
//           this is the plain "stored" kind of ZIP (no compression; photos
//           and PDFs are compressed already), which is a few headers around
//           each file and a list at the end.
//
// MEMORY    A phone with 300 photos must not run out of memory. Each file is
//           read once, on its own, to work out its CRC-32 (and SHA-256 when
//           asked), and then let go: the ZIP is a Blob made of the small
//           headers and the original Blobs, which the browser keeps on disk.
//           Nothing is ever copied into base64 or one big buffer. Between
//           files the page gets a turn (a phone screen keeps moving).
//
// FORMAT    PKWARE APPNOTE 6.3: a local file header before each file, then
//           the central directory and its end record. File names are UTF-8
//           (general purpose bit 11). Sizes and offsets are 32-bit, so a
//           pack is at most 4 GB less a little; past that it says so rather
//           than writing a broken file (ZIP64 is not needed for one job).
//
// EXPOSES   window.ZipWriter = { create, crc32, crcUpdate, dosDateTime,
//           LIMIT, encodeName }
//           const z = ZipWriter.create();
//           const info = await z.add('photos/a.jpg', blobOrStringOrBytes,
//             { date, sha256: true });   // { name, size, crc, sha256 }
//           const blob = z.finish({ first: ['00-Contents.html'] });
// TESTS     tests/run-tests.js "(v232 pack ...)": a zip written here is read
//           back by a separate reader in the suite, byte for byte.
// ---------------------------------------------------------------------------
(() => {
  'use strict';

  if (window.ZipWriter) return;

  const LIMIT = 0xFFFFFFFF;

  // CRC-32 (the ZIP polynomial, 0xEDB88320), one table built once.
  let table = null;
  function crcTable() {
    if (table) return table;
    table = new Uint32Array(256);
    for (let n = 0; n < 256; n += 1) {
      let c = n;
      for (let k = 0; k < 8; k += 1) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
      table[n] = c >>> 0;
    }
    return table;
  }
  // Carries a running CRC on over more bytes (start with 0).
  function crcUpdate(crc, bytes) {
    const t = crcTable();
    let c = (crc ^ 0xFFFFFFFF) >>> 0;
    for (let i = 0; i < bytes.length; i += 1) c = t[(c ^ bytes[i]) & 0xFF] ^ (c >>> 8);
    return (c ^ 0xFFFFFFFF) >>> 0;
  }
  const crc32 = (bytes) => crcUpdate(0, bytes);

  // MS-DOS date and time, local, to two seconds (what every zip tool shows).
  function dosDateTime(when) {
    const d = new Date(Number.isFinite(Number(when)) ? Number(when) : Date.now());
    const year = Math.min(2107, Math.max(1980, d.getFullYear()));
    const time = ((d.getHours() & 31) << 11) | ((d.getMinutes() & 63) << 5) | (Math.floor(d.getSeconds() / 2) & 31);
    const date = (((year - 1980) & 127) << 9) | (((d.getMonth() + 1) & 15) << 5) | (d.getDate() & 31);
    return { time, date };
  }

  const encodeName = (name) => new TextEncoder().encode(String(name));

  // The bytes of whatever was given, read once.
  // (Checked without instanceof: bytes made in another window of the same
  // page, a frame, are still bytes.)
  async function bytesOf(data) {
    if (ArrayBuffer.isView(data)) return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
    if (Object.prototype.toString.call(data) === '[object ArrayBuffer]') return new Uint8Array(data);
    if (typeof data === 'string') return new TextEncoder().encode(data);
    if (data && typeof data.arrayBuffer === 'function') return new Uint8Array(await data.arrayBuffer());
    throw new Error('A file in the pack had nothing in it to add.');
  }

  async function sha256Hex(bytes) {
    try {
      const s = window.crypto && window.crypto.subtle;
      if (!s) return '';
      const digest = new Uint8Array(await s.digest('SHA-256', bytes));
      return Array.from(digest, (b) => b.toString(16).padStart(2, '0')).join('');
    } catch (e) { return ''; }
  }

  const nextTurn = () => new Promise((resolve) => setTimeout(resolve, 0));

  function create() {
    const parts = [];      // headers (Uint8Array) and file bodies (Blob)
    const entries = [];    // for the central directory
    const names = new Set();
    let offset = 0;
    let finished = false;

    async function add(name, data, opts) {
      if (finished) throw new Error('The pack is already finished.');
      const o = opts || {};
      const clean = String(name || '').replace(/\\/g, '/').replace(/^\/+/, '');
      if (!clean || clean.split('/').some((seg) => seg === '..' || seg === '.')) throw new Error(`Not a file name a pack can use: ${clean}`);
      if (names.has(clean.toLowerCase())) throw new Error(`Two files in the pack are called ${clean}`);
      names.add(clean.toLowerCase());
      const nameBytes = encodeName(clean);
      let bytes = await bytesOf(data);
      const size = bytes.length;
      const crc = crc32(bytes);
      const sha256 = o.sha256 ? await sha256Hex(bytes) : '';
      // The body is kept as a Blob (the original one when there was one), so
      // these bytes can be let go now.
      const body = (data && typeof data.arrayBuffer === 'function' && typeof data.slice === 'function') ? data : new Blob([bytes]);
      bytes = null;
      if (offset + 30 + nameBytes.length + size > LIMIT) {
        throw new Error('This pack would be over 4 GB, which a zip file cannot hold.');
      }
      const { time, date } = dosDateTime(o.date);
      const head = new Uint8Array(30 + nameBytes.length);
      const v = new DataView(head.buffer);
      v.setUint32(0, 0x04034b50, true);   // local file header
      v.setUint16(4, 20, true);           // version needed: 2.0
      v.setUint16(6, 0x0800, true);       // flags: names are UTF-8
      v.setUint16(8, 0, true);            // method: stored
      v.setUint16(10, time, true);
      v.setUint16(12, date, true);
      v.setUint32(14, crc, true);
      v.setUint32(18, size, true);        // compressed size
      v.setUint32(22, size, true);        // uncompressed size
      v.setUint16(26, nameBytes.length, true);
      v.setUint16(28, 0, true);           // extra field length
      head.set(nameBytes, 30);
      parts.push(head, body);
      entries.push({ name: clean, nameBytes, crc, size, time, date, offset });
      offset += head.length + size;
      await nextTurn();
      return { name: clean, size, crc, sha256 };
    }

    // `opts.first`: names listed first in the zip's directory (the order a
    // zip program shows them in), whatever order they were added in. The
    // records pack adds its contents page last, as it lists every file
    // before it, and shows it first.
    function finish(opts) {
      if (finished) throw new Error('The pack is already finished.');
      finished = true;
      const first = (opts && Array.isArray(opts.first)) ? opts.first.map(String) : [];
      const rank = (e) => { const i = first.indexOf(e.name); return i < 0 ? first.length : i; };
      const listed = entries.map((e, i) => ({ e, i })).sort((a, b) => (rank(a.e) - rank(b.e)) || (a.i - b.i)).map((x) => x.e);
      const dirStart = offset;
      let dirSize = 0;
      for (const e of listed) {
        const rec = new Uint8Array(46 + e.nameBytes.length);
        const v = new DataView(rec.buffer);
        v.setUint32(0, 0x02014b50, true); // central directory header
        v.setUint16(4, 0x0314, true);     // made by: Unix, 2.0 (so permissions read as plain files)
        v.setUint16(6, 20, true);
        v.setUint16(8, 0x0800, true);
        v.setUint16(10, 0, true);
        v.setUint16(12, e.time, true);
        v.setUint16(14, e.date, true);
        v.setUint32(16, e.crc, true);
        v.setUint32(20, e.size, true);
        v.setUint32(24, e.size, true);
        v.setUint16(28, e.nameBytes.length, true);
        v.setUint16(30, 0, true);         // extra
        v.setUint16(32, 0, true);         // comment
        v.setUint16(34, 0, true);         // disk number
        v.setUint16(36, 0, true);         // internal attributes
        v.setUint32(38, (0o100644 << 16) >>> 0, true); // external: a plain file, rw-r--r--
        v.setUint32(42, e.offset, true);
        rec.set(e.nameBytes, 46);
        parts.push(rec);
        dirSize += rec.length;
      }
      if (entries.length > 0xFFFF) throw new Error('Too many files for one pack.');
      if (dirStart + dirSize + 22 > LIMIT) throw new Error('This pack would be over 4 GB, which a zip file cannot hold.');
      const end = new Uint8Array(22);
      const v = new DataView(end.buffer);
      v.setUint32(0, 0x06054b50, true);   // end of central directory
      v.setUint16(4, 0, true);
      v.setUint16(6, 0, true);
      v.setUint16(8, entries.length, true);
      v.setUint16(10, entries.length, true);
      v.setUint32(12, dirSize, true);
      v.setUint32(16, dirStart, true);
      v.setUint16(20, 0, true);
      parts.push(end);
      return new Blob(parts, { type: 'application/zip' });
    }

    return {
      add,
      finish,
      count: () => entries.length,
      bytes: () => offset,
      names: () => entries.map((e) => e.name),
    };
  }

  window.ZipWriter = { create, crc32, crcUpdate, dosDateTime, LIMIT, encodeName };
})();
