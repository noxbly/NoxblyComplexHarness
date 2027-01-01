import fs from 'fs';
import path from 'path';
import { NextRequest, NextResponse } from 'next/server';
import { requireFullAdmin } from '@/lib/admin-guard';
import { OLLAMA_URL } from '@/lib/config';
import { writeOllamaModelsDir } from '@/lib/harness-config';
import { detectModelsDir, diskInfo, inspectDir, ollamaModelsDir } from '@/lib/ollama-dir';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

async function ollamaNames(): Promise<string[] | null> {
  try {
    const r = await fetch(`${OLLAMA_URL}/api/tags`, { signal: AbortSignal.timeout(3000), cache: 'no-store' });
    if (!r.ok) return null;
    return ((await r.json()).models ?? []).map((m: { name: string }) => String(m.name));
  } catch {
    return null;
  }
}

/** 지금 쓰는 폴더·출처·자동으로 찾은 폴더와, 각 폴더가 Ollama 가 쓰는 폴더와 같은지 */
export async function GET(req: NextRequest) {
  const names = await ollamaNames();
  const cur = ollamaModelsDir();
  const det = detectModelsDir();
  // ?check=<경로> — 저장 전에 미리 점검 (읽기만)
  const check = req.nextUrl.searchParams.get('check');
  return NextResponse.json({
    current: { ...inspectDir(cur.path, names), source: cur.source },
    detected: { ...inspectDir(det.path, names), source: det.source },
    check: check && path.isAbsolute(check) ? inspectDir(check, names) : null,
    disk: diskInfo(),
    ollamaConnected: names !== null,
    platform: process.platform,
  });
}

/** 바꾸기 — 전체 관리자만. 본문 { path: 절대경로 } 또는 { path: null }(자동 찾기로) */
export async function PUT(req: NextRequest) {
  const g = await requireFullAdmin(req, 'Ollama 모델 폴더 변경');
  if (g instanceof NextResponse) return g;
  let body: { path?: unknown };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: '요청 형식이 올바르지 않습니다.' }, { status: 400 });
  }
  if (body.path === null) {
    writeOllamaModelsDir(null, g.me);
  } else {
    const p = typeof body.path === 'string' ? body.path.trim() : '';
    if (!p || p.length > 400 || !path.isAbsolute(p)) return NextResponse.json({ error: '전체 경로(절대 경로)를 입력하세요. 예: D:\\ollama\\models, /Users/me/.ollama/models' }, { status: 400 });
    let isDir = false;
    try { isDir = fs.statSync(p).isDirectory(); } catch { /* 없음 */ }
    if (!isDir) return NextResponse.json({ error: `폴더가 없습니다: ${p}` }, { status: 400 });
    writeOllamaModelsDir(path.normalize(p), g.me);
  }
  return GET(req);
}
