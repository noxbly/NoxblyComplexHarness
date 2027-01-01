/**
 * 결과에 넣을 이미지 (2026-12-27 D2, 사용자 요청 — "원하던 메뉴판"의 해변 사진 배경을 넣을 길이 없던 것)
 *
 * 참고 디자인(디자인 값만 뽑음, 결과에는 안 들어감)과 다르게, 여기 올린 이미지는 **결과 페이지가 직접 쓰는 파일**이다.
 *  · 저장: 실행 폴더 work/assets/<이름> (모델·검증이 보는 작업 폴더) + assets/<이름> (시도별 스냅샷 iter-*.html 미리보기가 같은 상대 경로로 보게)
 *  · 하네스: --assets-file <실행 폴더>/assets.json → 지시문에 "assets/<이름> (용도, 가로×세로)" 를 알려 그 경로로 쓰게 함
 *  · 이어서 수정·다시 실행은 같은 이미지를 그대로 이어 감, 받기(다운로드)·GitHub 내보내기는 assets/ 를 함께 묶음
 * 안전: PNG·JPG·WEBP 만(선언한 형식과 파일 첫 바이트가 맞아야 함), 한 장 5MB·최대 5장, 이름은 영문 소문자·숫자·-_ 로 바꿈
 * (경로 문자·한글 이름이 HTML 경로에서 깨지거나 밖으로 나가지 않게). html·시각화만 — SPA 는 빌드 템플릿에 파일을 안 넣어 제외.
 */
import fs from 'fs';
import path from 'path';

export const ASSET_MAX = { count: 5, bytes: 5 * 1024 * 1024 };
export const ASSET_ROLES = ['배경', '로고', '사진', '아이콘'] as const;
export type AssetRole = (typeof ASSET_ROLES)[number];
export const ASSET_NAME_RE = /^[a-z0-9][a-z0-9_-]{0,40}\.(png|jpg|webp)$/;

export interface AssetIn { name: string; role: AssetRole; buf: Buffer; }
export interface AssetMeta { name: string; role: AssetRole; bytes: number; width?: number; height?: number; }

const TYPE_EXT: Record<string, 'png' | 'jpg' | 'webp'> = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp' };

/** 파일 첫 바이트로 실제 형식 확인 (확장자·Content-Type 만 믿지 않음) */
export function sniff(buf: Buffer): 'png' | 'jpg' | 'webp' | null {
  if (buf.length >= 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'png';
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'jpg';
  if (buf.length >= 12 && buf.subarray(0, 4).toString('latin1') === 'RIFF' && buf.subarray(8, 12).toString('latin1') === 'WEBP') return 'webp';
  return null;
}

/** 가로×세로 — PNG IHDR, JPEG SOFn, WEBP VP8/VP8L/VP8X. 모르면 null */
export function imageSize(buf: Buffer): { width: number; height: number } | null {
  const k = sniff(buf);
  try {
    if (k === 'png' && buf.length >= 24) return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
    if (k === 'jpg') {
      let i = 2;
      while (i + 9 < buf.length) {
        if (buf[i] !== 0xff) { i++; continue; }
        const marker = buf[i + 1];
        const len = buf.readUInt16BE(i + 2);
        if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) return { height: buf.readUInt16BE(i + 5), width: buf.readUInt16BE(i + 7) };
        i += 2 + len;
      }
      return null;
    }
    if (k === 'webp' && buf.length >= 30) {
      const chunk = buf.subarray(12, 16).toString('latin1');
      if (chunk === 'VP8 ') return { width: buf.readUInt16LE(26) & 0x3fff, height: buf.readUInt16LE(28) & 0x3fff };
      if (chunk === 'VP8L') { const b = buf.readUInt32LE(21); return { width: (b & 0x3fff) + 1, height: ((b >> 14) & 0x3fff) + 1 }; }
      if (chunk === 'VP8X') return { width: 1 + buf.readUIntLE(24, 3), height: 1 + buf.readUIntLE(27, 3) };
    }
  } catch { /* 깨진 머리 */ }
  return null;
}

/** 원래 파일 이름 → 안전한 이름 (영문 소문자·숫자·-_, 없으면 용도 이름) + 겹치면 -2, -3 */
export function safeAssetName(original: string, role: AssetRole, ext: string, taken: Set<string>): string {
  const ROLE_SLUG: Record<AssetRole, string> = { 배경: 'background', 로고: 'logo', 사진: 'photo', 아이콘: 'icon' };
  let base = path.basename(original).replace(/\.[^.]*$/, '').toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^[-_]+|[-_]+$/g, '').slice(0, 32);
  if (!base || !/^[a-z0-9]/.test(base)) base = ROLE_SLUG[role];
  let name = `${base}.${ext}`;
  for (let n = 2; taken.has(name); n++) name = `${base}-${n}.${ext}`;
  taken.add(name);
  return name;
}

const toRole = (v: unknown): AssetRole => (ASSET_ROLES as readonly string[]).includes(String(v)) ? (String(v) as AssetRole) : '사진';

/**
 * 올린 파일들 검사 → AssetIn[] 또는 오류 문구. keep: 이어서 수정에서 이미 있는 이미지(이름 겹침 피하기·개수 합산)
 */
export function parseAssets(files: { name: string; type: string; buf: Buffer }[], roles: unknown[], keep: AssetIn[] = []): AssetIn[] | string {
  if (files.length + keep.length > ASSET_MAX.count) return `결과에 넣을 이미지는 ${ASSET_MAX.count}장까지입니다.`;
  const taken = new Set(keep.map((k) => k.name));
  const out: AssetIn[] = [];
  for (let i = 0; i < files.length; i++) {
    const f = files[i];
    const ext = TYPE_EXT[f.type];
    if (!ext) return `결과에 넣을 이미지는 PNG·JPG·WEBP 만 됩니다 (${f.name}).`;
    if (f.buf.length === 0) return `빈 파일입니다 (${f.name}).`;
    if (f.buf.length > ASSET_MAX.bytes) return `결과에 넣을 이미지는 한 장 ${ASSET_MAX.bytes / 1024 / 1024}MB 이하여야 합니다 (${f.name}).`;
    if (sniff(f.buf) !== ext) return `이미지 형식이 파일 내용과 맞지 않습니다 (${f.name}).`;
    const role = toRole(roles[i]);
    out.push({ name: safeAssetName(f.name, role, ext, taken), role, buf: f.buf });
  }
  return out;
}

/** 실행 폴더에 쓰기 — work/assets/ 와 assets/ 둘 다, assets.json(하네스용) */
export function writeAssets(runDir: string, assets: AssetIn[]): AssetMeta[] {
  if (!assets.length) return [];
  const meta: AssetMeta[] = [];
  for (const dir of [path.join(runDir, 'work', 'assets'), path.join(runDir, 'assets')]) fs.mkdirSync(dir, { recursive: true });
  for (const a of assets) {
    if (!ASSET_NAME_RE.test(a.name)) continue;
    fs.writeFileSync(path.join(runDir, 'work', 'assets', a.name), a.buf);
    fs.writeFileSync(path.join(runDir, 'assets', a.name), a.buf);
    const size = imageSize(a.buf);
    meta.push({ name: a.name, role: a.role, bytes: a.buf.length, ...(size ? { width: size.width, height: size.height } : {}) });
  }
  fs.writeFileSync(path.join(runDir, 'assets.json'), JSON.stringify(meta, null, 2), 'utf8');
  return meta;
}

/** 이전 실행의 이미지를 다시 읽음 (이어서 수정·다시 실행) — 이 PC 의 assets/ 우선, 없으면 work/assets/ */
export function readAssets(runDir: string, list: { name: string; role: string }[] | undefined | null): AssetIn[] {
  const out: AssetIn[] = [];
  for (const a of list ?? []) {
    if (!ASSET_NAME_RE.test(a.name)) continue;
    for (const p of [path.join(runDir, 'assets', a.name), path.join(runDir, 'work', 'assets', a.name)]) {
      try { out.push({ name: a.name, role: toRole(a.role), buf: fs.readFileSync(p) }); break; } catch { /* 다음 */ }
    }
  }
  return out;
}
