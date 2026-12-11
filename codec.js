// Plan für Windows: Bytes-Felder der SwiftData-Datensätze lesen (labels, steps, repeatRule).
// SwiftData legt Arrays und Codable-Werte als Bytes ab. Dieser Leser versteht binäre Property-Lists
// (bplist00, auch NSKeyedArchiver) und JSON. Schreiben siehe Codec.encode* unten.
'use strict';

const Codec = (() => {
  const b64ToBytes = s => { const bin = atob(s); const a = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) a[i] = bin.charCodeAt(i); return a; };
  const bytesToB64 = a => { let s = ''; for (let i = 0; i < a.length; i += 0x8000) s += String.fromCharCode.apply(null, a.subarray(i, i + 0x8000)); return btoa(s); };

  /** binäre Property-List (bplist00) -> JS-Wert. UIDs werden zu {UID:n}. */
  function parseBplist(buf) {
    const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
    const n = buf.length;
    const offSize = buf[n - 26], refSize = buf[n - 25];
    const num = Number(dv.getBigUint64(n - 24)), top = Number(dv.getBigUint64(n - 16)), tbl = Number(dv.getBigUint64(n - 8));
    const uint = (pos, size) => { let v = 0; for (let i = 0; i < size; i++) v = v * 256 + buf[pos + i]; return v; };
    const offsets = []; for (let i = 0; i < num; i++) offsets.push(uint(tbl + i * offSize, offSize));
    const len = (pos, info) => {
      if (info !== 0xF) return [info, pos + 1];
      const m = buf[pos + 1]; const sz = 1 << (m & 0xF);
      return [uint(pos + 2, sz), pos + 2 + sz];
    };
    const obj = i => {
      const pos = offsets[i], m = buf[pos], type = m >> 4, info = m & 0xF;
      switch (type) {
        case 0x0: return info === 8 ? false : info === 9 ? true : null;
        case 0x1: { const sz = 1 << info; if (sz === 8) return Number(dv.getBigInt64(pos + 1)); return uint(pos + 1, sz); }
        case 0x2: return info === 2 ? dv.getFloat32(pos + 1) : dv.getFloat64(pos + 1);
        case 0x3: return new Date((978307200 + dv.getFloat64(pos + 1)) * 1000);
        case 0x4: { const [l, p] = len(pos, info); return buf.slice(p, p + l); }
        case 0x5: { const [l, p] = len(pos, info); let s = ''; for (let k = 0; k < l; k++) s += String.fromCharCode(buf[p + k]); return s; }
        case 0x6: { const [l, p] = len(pos, info); let s = ''; for (let k = 0; k < l; k++) s += String.fromCharCode(dv.getUint16(p + k * 2)); return s; }
        case 0x8: return { UID: uint(pos + 1, info + 1) };
        case 0xA: { const [l, p] = len(pos, info); const a = []; for (let k = 0; k < l; k++) a.push(obj(uint(p + k * refSize, refSize))); return a; }
        case 0xD: { const [l, p] = len(pos, info); const o = {}; for (let k = 0; k < l; k++) o[obj(uint(p + k * refSize, refSize))] = obj(uint(p + (l + k) * refSize, refSize)); return o; }
      }
      throw new Error('bplist: Typ ' + type);
    };
    return obj(top);
  }

  /** NSKeyedArchiver-Archiv auflösen (NSArray, NSDictionary, NSString, NSData, Zahlen) */
  function unarchive(root) {
    const objs = root.$objects;
    const res = (v, depth = 0) => {
      if (depth > 50) return null;
      if (v && typeof v === 'object' && 'UID' in v && Object.keys(v).length === 1) return res(objs[v.UID], depth + 1);
      if (v === '$null') return null;
      if (Array.isArray(v)) return v.map(x => res(x, depth + 1));
      if (v && typeof v === 'object' && !(v instanceof Uint8Array) && !(v instanceof Date)) {
        if ('NS.objects' in v && 'NS.keys' in v) { const o = {}; v['NS.keys'].forEach((k, i) => { o[res(k, depth + 1)] = res(v['NS.objects'][i], depth + 1); }); return o; }
        if ('NS.objects' in v) return v['NS.objects'].map(x => res(x, depth + 1));
        if ('NS.string' in v) return v['NS.string'];
        if ('NS.bytes' in v) return v['NS.bytes'];
        const o = {}; for (const k of Object.keys(v)) if (k !== '$class') o[k] = res(v[k], depth + 1); return o;
      }
      return v;
    };
    const top = root.$top && (root.$top.root || Object.values(root.$top)[0]);
    return res(top);
  }

  /** Bytes-Feld (Base64) -> {value, format}. format: 'bplist', 'keyed', 'json', 'leer', 'unbekannt' */
  function decode(b64) {
    if (b64 == null || b64 === '') return { value: null, format: 'leer' };
    let bytes;
    try { bytes = b64ToBytes(b64); } catch { return { value: null, format: 'unbekannt' }; }
    const head = String.fromCharCode(...bytes.slice(0, 8));
    try {
      if (head === 'bplist00') {
        const v = parseBplist(bytes);
        if (v && typeof v === 'object' && v.$archiver === 'NSKeyedArchiver') return { value: unarchive(v), format: 'keyed' };
        return { value: v, format: 'bplist' };
      }
      const txt = new TextDecoder().decode(bytes).trim();
      if (txt.startsWith('[') || txt.startsWith('{') || txt.startsWith('"')) return { value: JSON.parse(txt), format: 'json' };
    } catch (e) { return { value: null, format: 'unbekannt', error: String(e) }; }
    return { value: null, format: 'unbekannt' };
  }

  // ---- Schreiben -------------------------------------------------------------------------------
  // Nur das Format, das in Stefans Daten nachgewiesen ist, wird geschrieben (siehe docs/SPEC.md, Abschnitt 16).
  // Solange es nicht nachgewiesen ist, schreibt die PC-Version diese Felder nicht (sie bleiben unverändert).
  let writeFormat = null;     // 'json' oder 'bplist', gesetzt in cloud.js nach der Prüfung

  /** einfacher bplist00-Schreiber für Arrays, Dictionaries, Strings, Ganzzahlen, Bool */
  function writeBplist(value) {
    const objs = [];
    const flat = v => {
      const idx = objs.length; objs.push(null);
      if (Array.isArray(v)) objs[idx] = { a: v.map(flat) };
      else if (v && typeof v === 'object') { const ks = Object.keys(v); objs[idx] = { d: ks.map(flat), v: ks.map(k => flat(v[k])) }; }
      else objs[idx] = { p: v };
      return idx;
    };
    flat(value);
    const refSize = objs.length < 256 ? 1 : 2;
    const out = [...'bplist00'].map(c => c.charCodeAt(0));
    const lenHead = (type, l) => l < 15 ? [type << 4 | l] : [type << 4 | 0xF, 0x11, l >> 8, l & 255];
    const ref = r => refSize === 1 ? [r] : [r >> 8, r & 255];
    const offsets = [];
    for (const o of objs) {
      offsets.push(out.length);
      if (o.a) { out.push(...lenHead(0xA, o.a.length)); o.a.forEach(r => out.push(...ref(r))); }
      else if (o.d) { out.push(...lenHead(0xD, o.d.length)); o.d.forEach(r => out.push(...ref(r))); o.v.forEach(r => out.push(...ref(r))); }
      else {
        const p = o.p;
        if (p === null || p === undefined) out.push(0x00);
        else if (p === false) out.push(0x08);
        else if (p === true) out.push(0x09);
        else if (typeof p === 'number') { const b = new Uint8Array(8); new DataView(b.buffer).setBigInt64(0, BigInt(Math.trunc(p))); out.push(0x13, ...b); }
        else {
          const s = String(p);
          if (/^[\x00-\x7f]*$/.test(s)) { out.push(...lenHead(0x5, s.length)); for (const c of s) out.push(c.charCodeAt(0)); }
          else { out.push(...lenHead(0x6, s.length)); for (let i = 0; i < s.length; i++) { const c = s.charCodeAt(i); out.push(c >> 8, c & 255); } }
        }
      }
    }
    const offSize = out.length < 256 ? 1 : out.length < 65536 ? 2 : 4;
    const tbl = out.length;
    for (const o of offsets) for (let i = offSize - 1; i >= 0; i--) out.push((o >> (8 * i)) & 255);
    const trailer = new Uint8Array(32); const dv = new DataView(trailer.buffer);
    trailer[6] = offSize; trailer[7] = refSize;
    dv.setBigUint64(8, BigInt(objs.length)); dv.setBigUint64(16, 0n); dv.setBigUint64(24, BigInt(tbl));
    out.push(...trailer);
    return new Uint8Array(out);
  }

  function encode(value) {
    if (writeFormat === 'json') return bytesToB64(new TextEncoder().encode(JSON.stringify(value)));
    if (writeFormat === 'bplist') return bytesToB64(writeBplist(value));
    return undefined;   // nicht schreiben
  }

  return {
    decode, encode, parseBplist, writeBplist, b64ToBytes, bytesToB64,
    get canWrite() { return writeFormat != null; },
    setWriteFormat(f) { writeFormat = f; },
  };
})();

if (typeof module !== 'undefined') module.exports = { Codec };
