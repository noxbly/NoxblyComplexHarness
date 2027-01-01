/**
 * 아주 작은 PNG 읽기·쓰기 (2026-12-28 디자인 3단계 — 부분 수정 합성용, 외부 라이브러리 없이 zlib 만)
 * 읽기: 8비트, 겹침(interlace) 없음, 회색·회색+투명·RGB·RGBA·팔레트. 쓰기: RGB 또는 회색 8비트(필터 없음).
 * sd-cli(stb_image_write) 출력 PNG 와 브라우저 canvas.toDataURL('image/png') 를 읽는 데 충분하다.
 */
import zlib from 'zlib';

export interface Raster { width: number; height: number; /** RGBA 8비트, 길이 = width*height*4 */ data: Uint8Array; }

const SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

export function decodePng(buf: Buffer): Raster {
  if (buf.length < 33 || !buf.subarray(0, 8).equals(SIG)) throw new Error('PNG 가 아닙니다');
  let off = 8; let w = 0; let h = 0; let depth = 0; let ctype = 0; let interlace = 0;
  let palette: Buffer | null = null; let trns: Buffer | null = null;
  const idat: Buffer[] = [];
  while (off + 8 <= buf.length) {
    const len = buf.readUInt32BE(off); const type = buf.toString('latin1', off + 4, off + 8);
    const body = buf.subarray(off + 8, off + 8 + len);
    if (type === 'IHDR') { w = body.readUInt32BE(0); h = body.readUInt32BE(4); depth = body[8]; ctype = body[9]; interlace = body[12]; }
    else if (type === 'PLTE') palette = body;
    else if (type === 'tRNS') trns = body;
    else if (type === 'IDAT') idat.push(body);
    else if (type === 'IEND') break;
    off += 12 + len;
  }
  if (!w || !h || w > 8192 || h > 8192) throw new Error('PNG 크기를 읽지 못했습니다');
  if (depth !== 8 || interlace !== 0) throw new Error('8비트·겹침 없는 PNG 만 됩니다');
  const ch = ({ 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 } as Record<number, number>)[ctype];
  if (!ch) throw new Error('모르는 PNG 색 형식');
  const raw = zlib.inflateSync(Buffer.concat(idat));
  const stride = w * ch;
  if (raw.length < (stride + 1) * h) throw new Error('PNG 데이터가 모자랍니다');
  const px = new Uint8Array(stride * h);
  for (let y = 0; y < h; y++) {
    const f = raw[y * (stride + 1)];
    const src = y * (stride + 1) + 1; const dst = y * stride; const prev = dst - stride;
    for (let x = 0; x < stride; x++) {
      const a = x >= ch ? px[dst + x - ch] : 0;
      const b = y > 0 ? px[prev + x] : 0;
      const c = x >= ch && y > 0 ? px[prev + x - ch] : 0;
      const v = raw[src + x];
      let r: number;
      if (f === 0) r = v;
      else if (f === 1) r = v + a;
      else if (f === 2) r = v + b;
      else if (f === 3) r = v + ((a + b) >> 1);
      else if (f === 4) { const p = a + b - c; const pa = Math.abs(p - a); const pb = Math.abs(p - b); const pc = Math.abs(p - c); r = v + (pa <= pb && pa <= pc ? a : pb <= pc ? b : c); }
      else throw new Error('모르는 PNG 필터');
      px[dst + x] = r & 255;
    }
  }
  const out = new Uint8Array(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    const s = i * ch; const d = i * 4;
    if (ctype === 0) { out[d] = out[d + 1] = out[d + 2] = px[s]; out[d + 3] = 255; }
    else if (ctype === 4) { out[d] = out[d + 1] = out[d + 2] = px[s]; out[d + 3] = px[s + 1]; }
    else if (ctype === 2) { out[d] = px[s]; out[d + 1] = px[s + 1]; out[d + 2] = px[s + 2]; out[d + 3] = 255; }
    else if (ctype === 6) { out[d] = px[s]; out[d + 1] = px[s + 1]; out[d + 2] = px[s + 2]; out[d + 3] = px[s + 3]; }
    else { const k = px[s]; out[d] = palette?.[k * 3] ?? 0; out[d + 1] = palette?.[k * 3 + 1] ?? 0; out[d + 2] = palette?.[k * 3 + 2] ?? 0; out[d + 3] = trns && k < trns.length ? trns[k] : 255; }
  }
  return { width: w, height: h, data: out };
}

const CRC_TABLE = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
function crc32(b: Buffer): number { let c = 0xffffffff; for (let i = 0; i < b.length; i++) c = CRC_TABLE[(c ^ b[i]) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; }
function chunk(type: string, body: Buffer): Buffer {
  const len = Buffer.alloc(4); len.writeUInt32BE(body.length);
  const tb = Buffer.concat([Buffer.from(type, 'latin1'), body]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(tb));
  return Buffer.concat([len, tb, crc]);
}

/** RGB(gray=false) 또는 회색(gray=true, R 채널 사용) PNG 로 */
export function encodePng(r: Raster, gray = false): Buffer {
  const ch = gray ? 1 : 3; const stride = r.width * ch;
  const raw = Buffer.alloc((stride + 1) * r.height);
  for (let y = 0; y < r.height; y++) {
    raw[y * (stride + 1)] = 0;
    for (let x = 0; x < r.width; x++) {
      const s = (y * r.width + x) * 4; const d = y * (stride + 1) + 1 + x * ch;
      if (gray) raw[d] = r.data[s];
      else { raw[d] = r.data[s]; raw[d + 1] = r.data[s + 1]; raw[d + 2] = r.data[s + 2]; }
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(r.width, 0); ihdr.writeUInt32BE(r.height, 4); ihdr[8] = 8; ihdr[9] = gray ? 0 : 2; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  return Buffer.concat([SIG, chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw, { level: 6 })), chunk('IEND', Buffer.alloc(0))]);
}

/** 칠한 정도 0~1 (흰색·불투명일수록 1 — 투명 바탕에 칠한 canvas·흑백 마스크 둘 다) */
export function maskAlpha(m: Raster): Float32Array {
  const a = new Float32Array(m.width * m.height);
  for (let i = 0; i < a.length; i++) { const d = i * 4; a[i] = (Math.max(m.data[d], m.data[d + 1], m.data[d + 2]) / 255) * (m.data[d + 3] / 255); }
  return a;
}

/** 가로·세로 상자 흐림(2번 = 삼각 가중) — 경계 부드럽게 */
export function blurAlpha(a: Float32Array, w: number, h: number, r: number): Float32Array {
  if (r < 1) return a;
  let cur = a;
  for (let pass = 0; pass < 2; pass++) {
    const tmp = new Float32Array(cur.length); const out = new Float32Array(cur.length);
    for (let y = 0; y < h; y++) {
      let s = 0; const row = y * w;
      for (let x = -r; x <= r; x++) s += cur[row + Math.min(w - 1, Math.max(0, x))];
      for (let x = 0; x < w; x++) {
        tmp[row + x] = s / (2 * r + 1);
        s += cur[row + Math.min(w - 1, x + r + 1)] - cur[row + Math.max(0, x - r)];
      }
    }
    for (let x = 0; x < w; x++) {
      let s = 0;
      for (let y = -r; y <= r; y++) s += tmp[Math.min(h - 1, Math.max(0, y)) * w + x];
      for (let y = 0; y < h; y++) {
        out[y * w + x] = s / (2 * r + 1);
        s += tmp[Math.min(h - 1, y + r + 1) * w + x] - tmp[Math.max(0, y - r) * w + x];
      }
    }
    cur = out;
  }
  return cur;
}


/** 사각형 잘라 내기 (12-28 칠한 곳 지우기 — 칠한 곳 둘레만 엔진에 넘김) */
export function cropRaster(r: Raster, x: number, y: number, w: number, h: number): Raster {
  const out = new Uint8Array(w * h * 4);
  for (let j = 0; j < h; j++) {
    const s = ((y + j) * r.width + x) * 4;
    out.set(r.data.subarray(s, s + w * 4), j * w * 4);
  }
  return { width: w, height: h, data: out };
}

/** 쌍선형 크기 바꾸기 — 큰 그림의 칠한 둘레를 엔진 크기(긴 변 512)로 줄였다가 되돌릴 때 */
export function resizeBilinear(r: Raster, w: number, h: number): Raster {
  if (w === r.width && h === r.height) return { width: w, height: h, data: r.data.slice() };
  const out = new Uint8Array(w * h * 4);
  const sx = r.width / w; const sy = r.height / h;
  for (let j = 0; j < h; j++) {
    const fy = Math.min(r.height - 1, Math.max(0, (j + 0.5) * sy - 0.5)); const y0 = Math.floor(fy); const y1 = Math.min(r.height - 1, y0 + 1); const ty = fy - y0;
    for (let i = 0; i < w; i++) {
      const fx = Math.min(r.width - 1, Math.max(0, (i + 0.5) * sx - 0.5)); const x0 = Math.floor(fx); const x1 = Math.min(r.width - 1, x0 + 1); const tx = fx - x0;
      for (let c = 0; c < 4; c++) {
        const a = r.data[(y0 * r.width + x0) * 4 + c]; const b = r.data[(y0 * r.width + x1) * 4 + c];
        const d = r.data[(y1 * r.width + x0) * 4 + c]; const e = r.data[(y1 * r.width + x1) * 4 + c];
        out[(j * w + i) * 4 + c] = Math.round((a * (1 - tx) + b * tx) * (1 - ty) + (d * (1 - tx) + e * tx) * ty);
      }
    }
  }
  return { width: w, height: h, data: out };
}
