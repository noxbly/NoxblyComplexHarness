import { NextRequest, NextResponse } from 'next/server';
import { readToken, SESSION_COOKIE } from '@/lib/auth-edge';
import { LIMITS } from '@/lib/config';
import { designJobs } from '@/lib/design-jobs';
import { harnessDefaults } from '@/lib/env';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const IMAGE_EXT: Record<string, string> = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp' };

/**
 * 참고 이미지에서 디자인 값 추출 시작 — 로그인한 관리자 누구나. FormData: image(필수), palette(픽셀 주요 색 글, 선택),
 * visionTimeout(초, 선택). 한 번에 하나(다른 추출 중이면 409). 결과는 GET /api/design/<id> 로 확인.
 */
export async function POST(req: NextRequest) {
  const me = await readToken(req.cookies.get(SESSION_COOKIE)?.value);
  if (!me) return NextResponse.json({ error: '로그인이 필요합니다.' }, { status: 401 });
  const { visionModel } = harnessDefaults();
  if (!visionModel) return NextResponse.json({ error: 'harness.py 에서 비전 모델 이름을 읽지 못했습니다.' }, { status: 500 });
  let fd: FormData;
  try { fd = await req.formData(); } catch { return NextResponse.json({ error: '요청 형식이 올바르지 않습니다.' }, { status: 400 }); }
  const file = fd.get('image');
  if (!(file instanceof File) || file.size === 0) return NextResponse.json({ error: '참고 이미지를 고르세요.' }, { status: 400 });
  const ext = IMAGE_EXT[file.type];
  if (!ext) return NextResponse.json({ error: '참고 이미지는 PNG·JPG·WEBP 만 됩니다.' }, { status: 400 });
  if (file.size > LIMITS.imageMaxBytes) return NextResponse.json({ error: `참고 이미지는 ${Math.round(LIMITS.imageMaxBytes / 1024 / 1024)}MB 이하여야 합니다.` }, { status: 400 });
  // 픽셀 색 힌트는 "#RRGGBB NN%" 줄만 받음 (프롬프트에 그대로 들어가므로 다른 글은 거름)
  const palette = String(fd.get('palette') ?? '').split('\n').map((l) => l.trim()).filter((l) => /^#[0-9a-f]{6}( \d{1,3}(\.\d)?%)?$/i.test(l)).slice(0, 12).join('\n');
  const vt = Number(fd.get('visionTimeout') || process.env.HARNESS_VISION_TIMEOUT || 900);
  const timeout = Number.isInteger(vt) ? Math.max(60, Math.min(vt, 7200)) : 900;
  const job = designJobs.start({ by: me, model: visionModel, image: { buf: Buffer.from(await file.arrayBuffer()), ext }, palette, timeout });
  if (typeof job === 'string') return NextResponse.json({ error: job }, { status: 409 });
  return NextResponse.json({ job }, { status: 202 });
}
