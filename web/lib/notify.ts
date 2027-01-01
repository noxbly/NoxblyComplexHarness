/**
 * 긴 작업 완료 알림 (2026-12-26, 사용자 요청 — "추가 기능 검토 ②")
 * 채널: Discord·Slack·웹훅·이메일.
 *
 * 보내는 때
 *   · 실행 하나가 끝났을 때(모델 비교에 속한 칸은 빼고 — 비교 전체가 끝날 때 한 번)
 *   · 모델 비교의 마지막 칸이 끝났을 때
 *   · 마이그레이션 단계(진단·자동 변환·빌드 확인·남은 오류 고치기·Linux·인코딩·Spring·Boot 3.5·Boot 4.2)가 끝났을 때
 *   · 디자인 이미지 작업(시안·고품질·이어서 수정·지우기·키우기)이 끝났을 때(12-28 사용자 요청) — 그림 자체는 보내지 않음(관리자별로만 보이는 그림이라)
 *   · 사용자가 취소한 것은 보내지 않음. 채널마다 "걸린 시간이 N초 이상일 때만"(기본 60초)·"성공·실패 모두 / 실패만"
 * 안전장치
 *   · 웹훅은 https 만, 이름이 가리키는 IP 가 전부 공인 주소여야 함(저장할 때·보낼 때 둘 다, design-url.js 와 같은 차단 목록)
 *     — 보낼 때는 검사한 IP 로만 접속(이름을 다시 풀지 않음), 리다이렉트 안 따라감, 5초 제한
 *   · 화면에는 웹훅 주소 끝 6자만(__masked__:…abc123), 그 값이 그대로 오면 기존 값 유지
 *   · 이메일은 서버 환경 변수 SMTP 로만(VIZ_SMTP_USER·VIZ_SMTP_PASSWORD, 없으면 MAIL_USERNAME·MAIL_PASSWORD)
 *   · 알림에는 작업 지시 앞부분·결과·걸린 시간·실행한 관리자·화면 주소만(코드·로그 내용은 넣지 않음)
 * 저장: 이 PC 파일 VIZ_ROOT/.viz-notify.json(git 제외) — 알림은 작업을 돌린 서버가 보내므로 PC별 설정
 * 환경 변수: VIZ_PUBLIC_URL(알림 속 화면 주소 앞부분, 예: https://nch.example.com — 없으면 링크 생략),
 *   MAIL_USERNAME·MAIL_PASSWORD(또는 VIZ_SMTP_USER·VIZ_SMTP_PASSWORD), VIZ_SMTP_HOST(기본 smtp.gmail.com)·VIZ_SMTP_PORT(587)·
 *   VIZ_SMTP_FROM(기본 계정 주소)·VIZ_SMTP_FROM_NAME(기본 NCH)
 */
import crypto from 'crypto';
import dns from 'dns';
import fs from 'fs';
import https from 'https';
import net from 'net';
import path from 'path';
import { VIZ_ROOT } from './config';

export const CHANNEL_KINDS = ['discord', 'slack', 'webhook', 'email'] as const;
export type ChannelKind = (typeof CHANNEL_KINDS)[number];

/** 알림 종류(12-28) — 채널마다 받을 것을 고름(없거나 비면 전부, 예전 채널과 같음) */
export const EVENT_KINDS = ['run', 'batch', 'migration', 'image'] as const;
export type EventKind = (typeof EVENT_KINDS)[number];

export interface Channel {
  id: string;
  name: string;
  kind: ChannelKind;
  target: string; // 웹훅 주소 또는 받는 사람(쉼표로 여러 명)
  on: 'all' | 'fail';
  minSeconds: number;
  /** 받을 알림 종류 — 없으면 전부 */
  events?: EventKind[];
  enabled: boolean;
  updatedBy: string;
  updatedAt: string;
}

export interface NotifyEvent {
  kind: 'run' | 'batch' | 'migration' | 'image';
  title: string; // 예: "실행 #12 · 웹 페이지" / "마이그레이션 · 남은 오류 고치기"
  subject: string; // 작업 지시 앞부분 또는 파일 이름
  ok: boolean;
  result: string; // 사람이 읽는 결과 한 줄(예: "성공", "실패 — 3회 시도")
  seconds: number;
  by?: string | null;
  link?: string | null; // /runs/<id> 처럼 화면 경로
}

export interface LogEntry { at: string; channel: string; kind: ChannelKind; event: string; ok: boolean; error?: string; test?: boolean }

const FILE = path.join(VIZ_ROOT, '.viz-notify.json');
const MASK = '__masked__:';
const LOG_MAX = 50;

interface FileData { channels: Channel[]; log: LogEntry[] }

function load(): FileData {
  try {
    const d = JSON.parse(fs.readFileSync(FILE, 'utf8'));
    return { channels: Array.isArray(d.channels) ? d.channels : [], log: Array.isArray(d.log) ? d.log : [] };
  } catch {
    return { channels: [], log: [] };
  }
}

function save(d: FileData): void {
  const tmp = `${FILE}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(d, null, 2), 'utf8');
  fs.renameSync(tmp, FILE);
}

// ── 주소 검사(design-url.js 와 같은 차단 목록) ─────────────────────────────

const BLOCK4 = new net.BlockList();
for (const [a, p] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12],
  ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24],
  ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4],
] as [string, number][]) BLOCK4.addSubnet(a, p, 'ipv4');
const GLOBAL6 = new net.BlockList();
GLOBAL6.addSubnet('2000::', 3, 'ipv6');
const BLOCK6 = new net.BlockList();
for (const [a, p] of [['2001::', 32], ['2001:db8::', 32], ['2002::', 16], ['2001:10::', 28], ['2001:20::', 28]] as [string, number][]) BLOCK6.addSubnet(a, p, 'ipv6');

export function ipProblem(ip: string): string | null {
  const fam = net.isIP(ip);
  if (fam === 4) return BLOCK4.check(ip, 'ipv4') ? `내부·예약 주소(${ip})` : null;
  if (fam === 6) {
    const low = ip.toLowerCase();
    if (/^::ffff:\d+\.\d+\.\d+\.\d+$/.test(low)) return `IPv4 매핑 주소(${ip})`;
    if (!GLOBAL6.check(low, 'ipv6')) return `내부·예약 IPv6 주소(${ip})`;
    if (BLOCK6.check(low, 'ipv6')) return `터널·문서용 IPv6 주소(${ip})`;
    return null;
  }
  return `IP 형식이 아님(${ip})`;
}

/** https 웹훅 주소 검사 — 문제가 있으면 Error, 괜찮으면 접속할 IP */
export async function checkWebhookUrl(raw: string): Promise<{ url: URL; ip: string; family: number }> {
  let u: URL;
  try { u = new URL(raw); } catch { throw new Error('웹훅 주소 형식이 아닙니다.'); }
  if (u.protocol !== 'https:') throw new Error('웹훅 주소는 https 만 쓸 수 있습니다.');
  if (u.username || u.password) throw new Error('웹훅 주소에 계정 정보를 넣을 수 없습니다.');
  const host = u.hostname.replace(/^\[|\]$/g, '');
  if (/^(localhost|.*\.(localhost|local|internal|lan|home\.arpa|intranet|corp))$/i.test(host)) throw new Error('내부망 주소로는 보낼 수 없습니다.');
  let list: { address: string; family: number }[];
  try {
    list = net.isIP(host) ? [{ address: host, family: net.isIP(host) }] : await dns.promises.lookup(host, { all: true, verbatim: true });
  } catch {
    throw new Error(`주소를 찾을 수 없습니다(${host}).`);
  }
  if (!list.length) throw new Error(`주소를 찾을 수 없습니다(${host}).`);
  const bad = list.map((x) => ipProblem(x.address)).find(Boolean);
  if (bad) throw new Error(`${host} → ${bad}: 내부망 주소로는 보낼 수 없습니다.`);
  return { url: u, ip: list[0].address, family: list[0].family };
}

const EMAIL_RE = /^[^\s@,;<>"]+@[^\s@,;<>"]+\.[^\s@,;<>"]+$/;
function parseRecipients(s: string): string[] {
  return s.split(/[,\s;]+/).map((x) => x.trim()).filter(Boolean);
}

// ── 채널 저장 ─────────────────────────────────────────────────────────

export function smtpSettings() {
  const user = process.env.VIZ_SMTP_USER || process.env.MAIL_USERNAME || '';
  return {
    host: process.env.VIZ_SMTP_HOST || 'smtp.gmail.com',
    port: Number(process.env.VIZ_SMTP_PORT || 587),
    user,
    password: process.env.VIZ_SMTP_PASSWORD || process.env.MAIL_PASSWORD || '',
    from: process.env.VIZ_SMTP_FROM || user,
    fromName: process.env.VIZ_SMTP_FROM_NAME || 'NCH',
  };
}
export const smtpConfigured = () => { const s = smtpSettings(); return !!(s.user && s.password); };

function mask(ch: Channel): string {
  return ch.kind === 'email' ? ch.target : `${MASK}…${ch.target.slice(-6)}`;
}

export function publicChannel(ch: Channel): Channel { return { ...ch, target: mask(ch) }; }
export function listChannels(): Channel[] { return load().channels; }
export function recentLog(): LogEntry[] { return load().log; }

export async function saveChannel(input: Record<string, unknown>, user: string): Promise<Channel> {
  const d = load();
  const id = typeof input.id === 'string' && input.id ? input.id : null;
  const prev = id ? d.channels.find((c) => c.id === id) : undefined;
  if (id && !prev) throw new Error('알림 채널을 찾을 수 없습니다.');
  const name = String(input.name ?? '').trim();
  if (name.length < 1 || name.length > 50) throw new Error('이름을 50자 이내로 적어 주세요.');
  const kind = String(input.kind ?? '') as ChannelKind;
  if (!CHANNEL_KINDS.includes(kind)) throw new Error('채널 종류는 Discord·Slack·웹훅·이메일 중 하나입니다.');
  let target = String(input.target ?? '').trim();
  if (prev && prev.kind === kind && target.startsWith(MASK)) target = prev.target; // 가린 값이 그대로 오면 기존 값 유지
  if (kind === 'email') {
    const list = parseRecipients(target);
    if (!list.length || list.length > 10 || list.some((x) => !EMAIL_RE.test(x))) throw new Error('받는 사람 이메일을 쉼표로 10명까지 적어 주세요.');
    target = list.join(', ');
  } else {
    if (target.length > 500) throw new Error('웹훅 주소가 너무 깁니다.');
    await checkWebhookUrl(target);
  }
  const on = input.on === 'fail' ? 'fail' : 'all';
  const minSeconds = Math.max(0, Math.min(86400, Math.round(Number(input.minSeconds ?? 60)) || 0));
  // 받을 알림: 요청에 events 가 없으면(예전 화면이 열린 채로 저장 등) 기존 값을 그대로 — 12-29 실측: 서버를 바꾼 뒤 예전 화면으로 'NCH 프롬프트'를 저장해
  // events 가 지워져 이미지 알림까지 받게 됨. 빈 배열을 보내면 '전부'로
  const evs = Array.isArray(input.events) ? EVENT_KINDS.filter((k) => (input.events as unknown[]).includes(k)) : prev?.events ?? [];
  const ch: Channel = {
    id: prev?.id ?? crypto.randomBytes(6).toString('hex'), name, kind, target, on, minSeconds,
    // 다 고르거나 하나도 안 고르면 '전부'(저장 안 함)
    ...(evs.length && evs.length < EVENT_KINDS.length ? { events: evs } : {}),
    enabled: input.enabled !== false, updatedBy: user, updatedAt: new Date().toISOString(),
  };
  d.channels = prev ? d.channels.map((c) => (c.id === ch.id ? ch : c)) : [...d.channels, ch];
  save(d);
  return ch;
}

export function deleteChannel(id: string): boolean {
  const d = load();
  const n = d.channels.length;
  d.channels = d.channels.filter((c) => c.id !== id);
  if (d.channels.length === n) return false;
  save(d);
  return true;
}

function addLog(e: LogEntry): void {
  try {
    const d = load();
    d.log = [e, ...d.log].slice(0, LOG_MAX);
    save(d);
  } catch { /* 기록 실패는 무시 */ }
}

// ── 보내기 ────────────────────────────────────────────────────────────

const fmtSec = (s: number) => (s >= 3600 ? `${Math.floor(s / 3600)}시간 ${Math.floor((s % 3600) / 60)}분`
  : s >= 60 ? `${Math.floor(s / 60)}분 ${s % 60}초` : `${s}초`);

function linkOf(ev: NotifyEvent): string | null {
  const base = (process.env.VIZ_PUBLIC_URL || '').replace(/\/+$/, '');
  return base && ev.link ? base + ev.link : null;
}

function textOf(ev: NotifyEvent, test: boolean): { subject: string; lines: string[] } {
  const mark = ev.ok ? '✅' : '❌';
  const subject = `${test ? '[테스트] ' : ''}[NCH] ${mark} ${ev.title} — ${ev.result}`;
  const lines = [
    `${mark} ${ev.title} — ${ev.result}`,
    `작업: ${ev.subject}`,
    `걸린 시간: ${fmtSec(ev.seconds)}${ev.by ? ` · 실행: ${ev.by}` : ''}`,
  ];
  const link = linkOf(ev);
  if (link) lines.push(`화면: ${link}`);
  if (test) lines.push('(알림 설정 확인용 테스트 메시지입니다)');
  return { subject, lines };
}

/** 검사한 IP 로만 접속하는 https POST — 리다이렉트는 따라가지 않음 */
async function postJson(raw: string, body: unknown): Promise<void> {
  const { url, ip, family } = await checkWebhookUrl(raw);
  const data = Buffer.from(JSON.stringify(body), 'utf8');
  await new Promise<void>((resolve, reject) => {
    const req = https.request({
      method: 'POST', hostname: url.hostname.replace(/^\[|\]$/g, ''), port: url.port || 443, path: url.pathname + url.search,
      headers: { 'Content-Type': 'application/json', 'Content-Length': data.length, 'User-Agent': 'NCH-notify' },
      timeout: 5000, agent: false,
      servername: net.isIP(url.hostname.replace(/^\[|\]$/g, '')) ? undefined : url.hostname,
      lookup: (_n, opts, cb) => ((opts as { all?: boolean })?.all
        ? (cb as unknown as (e: null, a: { address: string; family: number }[]) => void)(null, [{ address: ip, family }])
        : cb(null, ip, family)),
    }, (res) => {
      res.resume();
      res.on('end', () => (res.statusCode && res.statusCode >= 200 && res.statusCode < 300
        ? resolve() : reject(new Error(`응답 ${res.statusCode}`))));
    });
    req.on('timeout', () => req.destroy(new Error('5초 안에 응답이 없습니다.')));
    req.on('error', reject);
    req.end(data);
  });
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));

async function sendEmail(to: string, subject: string, lines: string[], ev: NotifyEvent): Promise<void> {
  const s = smtpSettings();
  if (!s.user || !s.password) throw new Error('서버에 메일 계정(MAIL_USERNAME·MAIL_PASSWORD)이 설정되지 않았습니다.');
  const nodemailer = (await import('nodemailer')).default;
  const tr = nodemailer.createTransport({
    host: s.host, port: s.port, secure: s.port === 465, requireTLS: s.port !== 465, auth: { user: s.user, pass: s.password },
    connectionTimeout: 5000, greetingTimeout: 5000, socketTimeout: 10000,
  });
  const color = ev.ok ? '#1f9d55' : '#d64545';
  const link = linkOf(ev);
  const html = `<div style="font-family:'Malgun Gothic',Arial,sans-serif;max-width:560px;margin:0 auto;border:1px solid #e3e6eb;border-radius:10px;overflow:hidden">
<div style="background:${color};color:#fff;padding:14px 18px;font-weight:700">${esc(lines[0])}</div>
<table style="width:100%;border-collapse:collapse;font-size:14px">${lines.slice(1).map((l) => {
    const i = l.indexOf(': ');
    const k = i > 0 ? l.slice(0, i) : '';
    const v = i > 0 ? l.slice(i + 2) : l;
    const vv = k === '화면' && link ? `<a href="${esc(link)}">${esc(link)}</a>` : esc(v);
    return `<tr><td style="padding:8px 18px;color:#6b7686;width:90px;border-top:1px solid #eef0f3">${esc(k)}</td><td style="padding:8px 18px;border-top:1px solid #eef0f3">${vv}</td></tr>`;
  }).join('')}</table>
<div style="padding:10px 18px;color:#9aa3b0;font-size:12px;border-top:1px solid #eef0f3">NCH — Noxbly Complex Harness · 알림 설정 메뉴에서 바꿀 수 있습니다</div></div>`;
  await tr.sendMail({ from: { name: s.fromName, address: s.from }, to: parseRecipients(to), subject, text: lines.join('\n'), html });
}

async function sendOne(ch: Channel, ev: NotifyEvent, test: boolean): Promise<void> {
  const { subject, lines } = textOf(ev, test);
  if (ch.kind === 'discord') return postJson(ch.target, { content: lines.join('\n').slice(0, 1900), allowed_mentions: { parse: [] } });
  if (ch.kind === 'slack') return postJson(ch.target, { text: lines.join('\n').replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]!)) });
  if (ch.kind === 'webhook') return postJson(ch.target, { source: 'nch', test, ...ev, link: linkOf(ev), text: lines.join('\n') });
  return sendEmail(ch.target, subject, lines, ev);
}

async function deliver(ch: Channel, ev: NotifyEvent, test: boolean): Promise<LogEntry> {
  const entry: LogEntry = { at: new Date().toISOString(), channel: ch.name, kind: ch.kind, event: `${ev.title} — ${ev.result}`, ok: true, test: test || undefined };
  try {
    await sendOne(ch, ev, test);
  } catch (e) {
    entry.ok = false;
    entry.error = String((e as Error).message || e).slice(0, 200);
  }
  addLog(entry);
  return entry;
}

/** 작업이 끝났을 때 — 기다리지 않음(실패해도 작업에는 영향 없음) */
export function notifyDone(ev: NotifyEvent): void {
  let chans: Channel[];
  try { chans = listChannels(); } catch { return; }
  const pick = chans.filter((c) => c.enabled && ev.seconds >= c.minSeconds && (c.on === 'all' || !ev.ok) && (!c.events?.length || c.events.includes(ev.kind)));
  for (const ch of pick) void deliver(ch, ev, false);
}

/** 알림 설정 화면의 "테스트 보내기" — 조건과 상관없이 보냄 */
export async function sendTest(id: string, user: string): Promise<LogEntry> {
  const ch = listChannels().find((c) => c.id === id);
  if (!ch) throw new Error('알림 채널을 찾을 수 없습니다.');
  return deliver(ch, {
    kind: 'run', title: '실행 #0 · 웹 페이지', subject: '알림 테스트', ok: true, result: '성공', seconds: 75, by: user, link: '/',
  }, true);
}

export const secondsBetween = (from?: string | null, to?: string | null) => {
  const a = from ? Date.parse(from) : NaN;
  const b = to ? Date.parse(to) : Date.now();
  return Number.isFinite(a) && Number.isFinite(b) ? Math.max(0, Math.round((b - a) / 1000)) : 0;
};

export const clip = (s: string, n = 80) => { const x = s.replace(/\s+/g, ' ').trim(); return x.length > n ? `${x.slice(0, n)}…` : x; };
