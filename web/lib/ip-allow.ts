/**
 * 외부 주소(VIZ_PUBLIC_HOSTS)로 들어오는 접속의 허용 IP 목록 — Node 쪽(파일 읽기·쓰기).
 *
 * - 목록: VIZ_ROOT/.viz-ip-allow.json(환경설정 화면에서 전체 관리자가 관리) + 환경 변수 VIZ_ALLOWED_IPS(쉼표, 화면에서는 읽기 전용)
 * - 항목: IP 하나(203.0.113.7, 2001:db8::1) 또는 대역(203.0.113.0/24, 2001:db8::/32)
 * - 목록이 비어 있으면 외부 주소 접속은 모두 막힌다(이 앱은 요청 한 번으로 로컬 프로세스를 띄우므로).
 * - 이 PC(localhost) 접속은 목록과 상관없이 늘 된다(middleware.ts).
 * 미들웨어(엣지)는 파일을 못 읽으므로 /api/internal/ip-check 로 묻는다(lib/ipgate-edge.ts).
 */
import fs from 'fs';
import path from 'path';
import { VIZ_ROOT } from './config';
import { normalizeIp } from './ipgate-edge';

const FILE = path.join(VIZ_ROOT, '.viz-ip-allow.json');
const MAX_ENTRIES = 500;

export interface AllowEntry { cidr: string; note: string; addedBy: string; addedAt: string }

export class InvalidEntry extends Error {}

// ── 주소 풀기 ──────────────────────────────────────────────────────────

type Parsed = { v: 4 | 6; n: bigint; bits: number };

function v4(s: string): bigint | null {
  const p = s.split('.');
  if (p.length !== 4 || p.some((x) => !/^\d{1,3}$/.test(x) || Number(x) > 255)) return null;
  return p.reduce((acc, x) => (acc << 8n) | BigInt(Number(x)), 0n);
}

function v6(s: string): bigint | null {
  let str = s.toLowerCase();
  // 끝이 IPv4 표기면(::ffff:1.2.3.4) 16비트 두 칸으로
  const m = str.match(/^(.*:)(\d+\.\d+\.\d+\.\d+)$/);
  if (m) {
    const x = v4(m[2]);
    if (x === null) return null;
    str = `${m[1]}${((x >> 16n) & 0xffffn).toString(16)}:${(x & 0xffffn).toString(16)}`;
  }
  const halves = str.split('::');
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(':') : [];
  const tail = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  const fill = 8 - head.length - tail.length;
  if (halves.length === 1 ? head.length !== 8 : fill < 1) return null;
  const groups = [...head, ...Array(halves.length === 2 ? fill : 0).fill('0'), ...tail];
  if (groups.some((g) => !/^[0-9a-f]{1,4}$/.test(g))) return null;
  return groups.reduce((acc, g) => (acc << 16n) | BigInt(parseInt(g, 16)), 0n);
}

/** 128비트 → 표준 줄임 표기(RFC 5952: 가장 긴 0 구간 하나를 ::, 길이 2 이상일 때만) */
function v6Text(n: bigint): string {
  const g = Array.from({ length: 8 }, (_, i) => Number((n >> BigInt((7 - i) * 16)) & 0xffffn));
  let best = -1, bestLen = 0;
  for (let i = 0; i < 8; ) {
    if (g[i] !== 0) { i++; continue; }
    let j = i;
    while (j < 8 && g[j] === 0) j++;
    if (j - i > bestLen) { best = i; bestLen = j - i; }
    i = j;
  }
  const hex = g.map((x) => x.toString(16));
  if (bestLen < 2) return hex.join(':');
  return `${hex.slice(0, best).join(':')}::${hex.slice(best + bestLen).join(':')}`;
}

function parseIp(s: string): { v: 4 | 6; n: bigint } | null {
  const a = v4(s);
  if (a !== null) return { v: 4, n: a };
  const b = v6(s);
  return b !== null ? { v: 6, n: b } : null;
}

/** "1.2.3.0/24" · "1.2.3.4" · "2001:db8::/32" → 정리된 표기. 틀리면 InvalidEntry */
export function normalizeCidr(raw: string): string {
  const s = raw.trim();
  const [ip, len, extra] = s.split('/');
  if (extra !== undefined || !ip) throw new InvalidEntry(`IP 또는 대역 형식이 아닙니다: ${raw}`);
  const p = parseIp(ip);
  if (!p) throw new InvalidEntry(`IP 또는 대역 형식이 아닙니다: ${raw}`);
  const max = p.v === 4 ? 32 : 128;
  const bits = len === undefined ? max : /^\d{1,3}$/.test(len) ? Number(len) : NaN;
  if (!Number.isInteger(bits) || bits < 0 || bits > max) throw new InvalidEntry(`대역 길이(/${len})가 올바르지 않습니다: ${raw}`);
  if (bits < (p.v === 4 ? 8 : 16)) throw new InvalidEntry(`너무 넓은 대역입니다(IPv4 /8, IPv6 /16 보다 좁게): ${raw}`);
  const net = bits === 0 ? 0n : (p.n >> BigInt(max - bits)) << BigInt(max - bits);
  const text = p.v === 4
    ? [24n, 16n, 8n, 0n].map((sh) => String((net >> sh) & 0xffn)).join('.')
    : v6Text(net);
  return bits === max ? text : `${text}/${bits}`;
}

function parseCidr(c: string): Parsed | null {
  const [ip, len] = c.split('/');
  const p = parseIp(ip);
  if (!p) return null;
  const max = p.v === 4 ? 32 : 128;
  return { ...p, bits: len === undefined ? max : Number(len) };
}

function contains(c: Parsed, ip: { v: 4 | 6; n: bigint }): boolean {
  if (c.v !== ip.v) return false;
  const max = c.v === 4 ? 32 : 128;
  const sh = BigInt(max - c.bits);
  return (c.n >> sh) === (ip.n >> sh);
}

// ── 목록 ───────────────────────────────────────────────────────────────

function readFile(): AllowEntry[] {
  try {
    const d = JSON.parse(fs.readFileSync(FILE, 'utf8'));
    return Array.isArray(d.entries) ? d.entries.filter((e: AllowEntry) => e && typeof e.cidr === 'string') : [];
  } catch {
    return [];
  }
}

function writeFile(entries: AllowEntry[]) {
  const tmp = `${FILE}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify({ entries }, null, 2), { encoding: 'utf8', mode: 0o600 });
  fs.renameSync(tmp, FILE);
}

/** 환경 변수 VIZ_ALLOWED_IPS 의 항목(틀린 항목은 건너뜀) */
export function envEntries(): string[] {
  return (process.env.VIZ_ALLOWED_IPS || '').split(',').map((x) => x.trim()).filter(Boolean).flatMap((x) => {
    try { return [normalizeCidr(x)]; } catch { return []; }
  });
}

export function listEntries(): AllowEntry[] {
  return readFile();
}

export function addEntry(raw: string, note: string, by: string): AllowEntry {
  const cidr = normalizeCidr(raw);
  const entries = readFile();
  if (entries.some((e) => e.cidr === cidr)) throw new InvalidEntry(`이미 있는 항목입니다: ${cidr}`);
  if (entries.length >= MAX_ENTRIES) throw new InvalidEntry(`허용 목록은 ${MAX_ENTRIES}개까지입니다.`);
  const e: AllowEntry = { cidr, note: note.trim().slice(0, 100), addedBy: by, addedAt: new Date().toISOString() };
  writeFile([...entries, e]);
  return e;
}

export function removeEntry(cidr: string): boolean {
  const entries = readFile();
  const next = entries.filter((e) => e.cidr !== cidr);
  if (next.length === entries.length) return false;
  writeFile(next);
  return true;
}

/** 이 IP 가 외부 주소로 들어와도 되는가 */
export function ipAllowed(raw: string | null | undefined): boolean {
  const norm = normalizeIp(raw);
  const ip = norm ? parseIp(norm) : null;
  if (!ip) return false;
  const all = [...readFile().map((e) => e.cidr), ...envEntries()];
  return all.some((c) => {
    const p = parseCidr(c);
    return !!p && contains(p, ip);
  });
}
