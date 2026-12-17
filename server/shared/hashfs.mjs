// Read-only HashFS v2 (CityHash64) directory reader for SCS archives.
// Only the entry tables and directory listings are read: no file contents.
import {open} from 'node:fs/promises';
import {inflateSync} from 'node:zlib';

const M = (1n << 64n) - 1n;
const k0 = 0xc3a5c85c97cb3127n, k1 = 0xb492b66fbe98f273n, k2 = 0x9ae16a3b2f90404fn, k3 = 0xc949d7c7509e6557n;
const kMul = 0x9ddfea08eb382d69n;
const rot = (v, s) => s === 0 ? v : ((v >> BigInt(s)) | (v << BigInt(64 - s))) & M;
const mix = v => v ^ (v >> 47n);
const bswap = v => { let r = 0n; for (let i = 0; i < 8; i++) { r = (r << 8n) | (v & 0xffn); v >>= 8n; } return r; };
const h16 = (u, v) => { let a = ((u ^ v) * kMul) & M; a ^= a >> 47n; let b = ((v ^ a) * kMul) & M; b ^= b >> 47n; return (b * kMul) & M; };
const f64 = (b, o) => b.readBigUInt64LE(o);
const f32 = (b, o) => BigInt(b.readUInt32LE(o));
function weak(b, o, a, c) {
  const w = f64(b, o), x = f64(b, o + 8), y = f64(b, o + 16), z = f64(b, o + 24);
  a = (a + w) & M; c = rot((c + a + z) & M, 21); const d = a; a = (a + x + y) & M; c = (c + rot(a, 44)) & M;
  return [(a + z) & M, (c + d) & M];
}
/** CityHash64 as used by SCS archive path hashes (CityHash 1.0.3 variant). */
export function cityHash64(b) {
  const n = b.length;
  if (n <= 32) {
    if (n <= 16) {
      if (n > 8) { const a = f64(b, 0), c = f64(b, n - 8); return h16(a, rot((c + BigInt(n)) & M, n)) ^ c; }
      if (n >= 4) return h16((BigInt(n) + (f32(b, 0) << 3n)) & M, f32(b, n - 4));
      if (n > 0) { const a = BigInt(b[0]), c = BigInt(b[n >> 1]), d = BigInt(b[n - 1]); return (mix(((a + (c << 8n)) * k2 ^ (BigInt(n) + (d << 2n)) * k3) & M) * k2) & M; }
      return k2;
    }
    const a = (f64(b, 0) * k1) & M, c = f64(b, 8), d = (f64(b, n - 8) * k2) & M, e = (f64(b, n - 16) * k0) & M;
    return h16((rot((a - c) & M, 43) + rot(d, 30) + e) & M, (a + rot(c ^ k3, 20) - d + BigInt(n)) & M);
  }
  if (n <= 64) {
    let z = f64(b, 24), a = (f64(b, 0) + (BigInt(n) + f64(b, n - 16)) * k0) & M, c = rot((a + z) & M, 52), d = rot(a, 37);
    a = (a + f64(b, 8)) & M; d = (d + rot(a, 7)) & M; a = (a + f64(b, 16)) & M;
    const vf = (a + z) & M, vs = (c + rot(a, 31) + d) & M;
    a = (f64(b, 16) + f64(b, n - 32)) & M; z = f64(b, n - 8); c = rot((a + z) & M, 52); d = rot(a, 37);
    a = (a + f64(b, n - 24)) & M; d = (d + rot(a, 7)) & M; a = (a + f64(b, n - 16)) & M;
    const wf = (a + z) & M, ws = (c + rot(a, 31) + d) & M;
    const r = mix(((vf + ws) * k2 + (wf + vs) * k0) & M);
    return (mix((r * k0 + vs) & M) * k2) & M;
  }
  let x = f64(b, n - 40), y = (f64(b, n - 16) + f64(b, n - 56)) & M, z = h16((f64(b, n - 48) + BigInt(n)) & M, f64(b, n - 24));
  let v = weak(b, n - 64, BigInt(n), z), w = weak(b, n - 32, (y + k1) & M, x);
  x = (x * k1 + f64(b, 0)) & M;
  let len = (n - 1) & ~63, s = 0;
  do {
    x = (rot((x + y + v[0] + f64(b, s + 8)) & M, 37) * k1) & M; y = (rot((y + v[1] + f64(b, s + 48)) & M, 42) * k1) & M;
    x ^= w[1]; y = (y + v[0] + f64(b, s + 40)) & M; z = (rot((z + w[0]) & M, 33) * k1) & M;
    v = weak(b, s, (v[1] * k1) & M, (x + w[0]) & M); w = weak(b, s + 32, (z + y) & M, (y + f64(b, s + 16)) & M);
    [z, x] = [x, z]; s += 64; len -= 64;
  } while (len !== 0);
  return h16((h16(v[0], w[0]) + mix(y) * k1 + z) & M, (h16(v[1], w[1]) + x) & M);
}
export const pathHash = path => cityHash64(Buffer.from(path.replace(/^\/+|\/+$/g, ''), 'utf8'));

export class HashFsArchive {
  constructor(file, entries, metadata) { this.file = file; this.entries = entries; this.metadata = metadata; this.count = entries.length / 16; }
  static async open(path) {
    const file = await open(path, 'r');
    try {
      const header = Buffer.alloc(0x34);
      if ((await file.read(header, 0, header.length, 0)).bytesRead !== header.length || header.toString('ascii', 0, 4) !== 'SCS#') throw Error('not_hashfs');
      if (header.readUInt16LE(4) !== 2 || header.toString('ascii', 8, 12) !== 'CITY') throw Error('unsupported_hashfs');
      const count = header.readUInt32LE(12), entryLength = header.readUInt32LE(16), metaLength = header.readUInt32LE(24),
        entryStart = Number(header.readBigUInt64LE(28)), metaStart = Number(header.readBigUInt64LE(36));
      if (!count || count > 4_000_000 || entryLength > 256 * 1024 ** 2 || metaLength > 256 * 1024 ** 2) throw Error('hashfs_budget');
      const read = async (offset, length) => { const b = Buffer.alloc(length); if ((await file.read(b, 0, length, offset)).bytesRead !== length) throw Error('truncated_hashfs'); return b; };
      const entries = inflateSync(await read(entryStart, entryLength)), metadata = inflateSync(await read(metaStart, metaLength));
      if (entries.length !== count * 16) throw Error('invalid_hashfs_index');
      return new HashFsArchive(file, entries, metadata);
    } catch (error) { await file.close(); throw error; }
  }
  close() { return this.file.close(); }
  find(hash) {
    let lo = 0, hi = this.count - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1, value = this.entries.readBigUInt64LE(mid * 16);
      if (value === hash) return { metadata: this.entries.readUInt32LE(mid * 16 + 8), directory: (this.entries.readUInt16LE(mid * 16 + 14) & 1) === 1 };
      if (value < hash) lo = mid + 1; else hi = mid - 1;
    }
    return null;
  }
  has(path) { return this.find(pathHash(path)) !== null; }
  async directory(path) {
    const entry = this.find(pathHash(path));
    if (!entry?.directory) return null;
    const at = entry.metadata * 4, header = this.metadata.readUInt32LE(at);
    if (header >>> 24 !== 129) return null;
    const packed = this.metadata.readUInt32LE(at + 4), size = this.metadata.readUInt32LE(at + 8) & 0x0fffffff, compressedSize = packed & 0x0fffffff,
      offset = this.metadata.readUInt32LE(at + 16) * 16;
    if (size > 64 * 1024 ** 2 || compressedSize > 64 * 1024 ** 2) throw Error('hashfs_directory_budget');
    const raw = Buffer.alloc(compressedSize);
    if ((await this.file.read(raw, 0, compressedSize, offset)).bytesRead !== compressedSize) throw Error('truncated_hashfs');
    const data = packed >>> 28 & 1 ? inflateSync(raw) : raw;
    const count = data.readUInt32LE(0), names = [];
    let at2 = 4 + count;
    for (let i = 0; i < count; i++) { const length = data[4 + i]; names.push(data.toString('utf8', at2, at2 + length)); at2 += length; }
    return names;
  }
  /** Lists every file below a directory path (for example "def/vehicle"). Directories whose listing is absent are skipped. */
  async files(root, limit = 2_000_000) {
    const result = [], pending = [root.replace(/^\/+|\/+$/g, '')];
    while (pending.length) {
      const base = pending.pop(), names = await this.directory(base);
      if (!names) continue;
      for (const name of names) {
        if (name.startsWith('/')) pending.push(base ? `${base}/${name.slice(1)}` : name.slice(1));
        else { result.push(base ? `${base}/${name}` : name); if (result.length > limit) throw Error('hashfs_file_budget'); }
      }
    }
    return result;
  }
}
