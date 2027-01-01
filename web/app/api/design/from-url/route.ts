import { NextRequest, NextResponse } from 'next/server';
import { isFullAdmin } from '@/lib/auth';
import { readToken, SESSION_COOKIE } from '@/lib/auth-edge';
import { designJobs, URL_RATE } from '@/lib/design-jobs';
import { designPorts } from '@/lib/harness-config';
import { harnessDefaults } from '@/lib/env';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** NCH 자기 주소와 VIZ_DENY_HOSTS(쉼표 — 같은 회사의 관리 서버 등)는 참고 대상에서 뺌 (design-url.js 의 기본 거부 목록에 더함) */
function selfHosts(req: NextRequest): string[] {
  const out = new Set<string>();
  for (const h of (process.env.VIZ_PUBLIC_HOSTS || '').split(',')) if (h.trim()) out.add(h.trim().toLowerCase().split(':')[0]);
  for (const h of (process.env.VIZ_DENY_HOSTS || '').split(',')) if (h.trim()) out.add(h.trim().toLowerCase().split(':')[0]);
  const host = (req.headers.get('host') || '').toLowerCase().split(':')[0];
  if (host) out.add(host);
  return [...out].filter((h) => /^[a-z0-9.-]+$/.test(h));
}

/**
 * 사이트 주소에서 디자인 값 추출 시작 (2026-12-25, 디자인 참고 수정 2단계) — 로그인한 관리자 전원(12-25 결정).
 * 본문 { url }. 주소 검사·DNS 고정·브라우저 격리는 VIZ_ROOT/design-url.js 가 함. 계정당 10분에 5번, 한 번에 하나.
 * 결과는 GET /api/design/<id> (캡처는 /api/design/<id>/image?shot=desktop|mobile).
 */
export async function POST(req: NextRequest) {
  const me = await readToken(req.cookies.get(SESSION_COOKIE)?.value);
  if (!me) return NextResponse.json({ error: '로그인이 필요합니다.' }, { status: 401 });
  let body: { url?: unknown };
  try { body = await req.json(); } catch { return NextResponse.json({ error: '요청 형식이 올바르지 않습니다.' }, { status: 400 }); }
  let url = typeof body.url === 'string' ? body.url.trim() : '';
  if (!url) return NextResponse.json({ error: '사이트 주소를 입력하세요.' }, { status: 400 });
  if (url.length > 2000) return NextResponse.json({ error: '주소가 너무 깁니다.' }, { status: 400 });
  // 스킴 없이 쓴 주소(example.com, localhost:8443 등)는 https:// 로 — 다른 스킴(file:// 등)은 design-url.js 가 거부
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(url)) url = `https://${url}`;
  // 12-27: 주소가 이미지면 이미지 탭과 같은 비전 모델 추출로 이어 감 — 모델·제한 시간은 from-image 와 같게
  const vt = Number(process.env.HARNESS_VISION_TIMEOUT || 900);
  const job = designJobs.startUrl({ by: me, url, ports: designPorts(), deny: selfHosts(req), visionModel: harnessDefaults().visionModel, visionTimeout: Number.isInteger(vt) ? Math.max(60, Math.min(vt, 7200)) : 900 });
  if (typeof job === 'string') return NextResponse.json({ error: job }, { status: job.includes('진행 중') ? 409 : 429 });
  return NextResponse.json({ job, quota: designJobs.urlQuota(me) }, { status: 202 });
}

/** 남은 횟수·허용 포트 (+ 전체 관리자에게는 최근 추출 기록) */
export async function GET(req: NextRequest) {
  const me = await readToken(req.cookies.get(SESSION_COOKIE)?.value);
  if (!me) return NextResponse.json({ error: '로그인이 필요합니다.' }, { status: 401 });
  const full = await isFullAdmin(me);
  return NextResponse.json({ quota: designJobs.urlQuota(me), rate: URL_RATE, ports: designPorts(), log: full ? designJobs.urlLog(30) : undefined });
}
