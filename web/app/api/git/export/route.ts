import { NextRequest, NextResponse } from 'next/server';
import { readToken, SESSION_COOKIE } from '@/lib/auth-edge';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { assistProject } from '@/lib/assist-access';
import { editPatch, editResult, getEdit } from '@/lib/assist-edits';
import { exportBranch, GitError } from '@/lib/github';
import { visibleMigration } from '@/lib/migration-access';
import { PatchError, stagePatch } from '@/lib/migration-patch';
import { runResultFiles } from '@/lib/run-result';
import { ID_RE, runs } from '@/lib/runs';
import { openableRun } from '@/lib/run-access';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * 결과를 GitHub 새 브랜치로 내보내기 (2026-12-27) — 로그인한 관리자. lib/github.ts
 * POST { repoId, base, branch, message?, folder?(실행: 넣을 폴더 · 코드 어시스턴트: 저장소 안 프로젝트 폴더),
 *        source: { kind: 'run', id } | { kind: 'migration', id, stage } | { kind: 'assist', id, edit, files? } }
 *  → { branch, commit, changed, url, compare, repo }
 */
export async function POST(req: NextRequest) {
  const me = await readToken(req.cookies.get(SESSION_COOKIE)?.value);
  if (!me) return NextResponse.json({ error: '로그인이 필요합니다.' }, { status: 401 });
  let b: { repoId?: unknown; base?: unknown; branch?: unknown; message?: unknown; folder?: unknown; source?: { kind?: unknown; id?: unknown; stage?: unknown; edit?: unknown; files?: unknown } };
  try { b = await req.json(); } catch { return NextResponse.json({ error: '요청 형식이 잘못되었습니다.' }, { status: 400 }); }
  const src = b.source ?? {};
  const id = String(src.id ?? '');
  const common = { base: String(b.base ?? ''), branch: String(b.branch ?? '') };
  const msg = (def: string) => (typeof b.message === 'string' && b.message.trim() ? b.message.trim().slice(0, 2000) : def);
  try {
    if (src.kind === 'run') {
      if (!ID_RE.test(id)) return NextResponse.json({ error: '잘못된 실행 ID' }, { status: 400 });
      const g = await openableRun(req, id);   // 12-28: 볼 수 있는 실행만
      if (g instanceof NextResponse) return g;
      const m = g.meta;
      if (m.status !== 'passed') return NextResponse.json({ error: '성공한 실행만 내보낼 수 있습니다.' }, { status: 409 });
      const r = await runResultFiles(m, '');
      if (!r) return NextResponse.json({ error: '결과 파일이 없습니다.' }, { status: 404 });
      const folder = typeof b.folder === 'string' ? b.folder : `nch/${m.id}`;
      const res = await exportBranch(String(b.repoId ?? ''), {
        ...common, folder, files: r.files,
        message: msg(`NCH: ${m.task.replace(/\s+/g, ' ').slice(0, 60)}\n\nNCH 실행 ${m.id} 결과 (${m.mode}, 실행: ${m.createdBy ?? me})`),
      }, me, `run ${m.id}`);
      return NextResponse.json(res);
    }
    if (src.kind === 'migration') {
      const m = await visibleMigration(req, id);
      if (m instanceof NextResponse) return m;
      const stage = String(src.stage ?? '');
      const p = await stagePatch(m, stage);
      const res = await exportBranch(String(b.repoId ?? ''), {
        ...common, patchFile: p.file,
        message: msg(`NCH 마이그레이션: ${p.label} — ${m.name}\n\nNCH 마이그레이션 ${m.id} 의 "${p.label}" 결과(원본 대비 변경분). 빌드·테스트로 확인한 뒤 병합하세요.`),
      }, me, `migration ${m.id} ${stage}`);
      return NextResponse.json(res);
    }
    if (src.kind === 'assist') {
      // 12-31 코드 어시스턴트 ② 고치기 결과 — 고른 파일의 변경분(.patch)을 기준 브랜치에 적용. 전체 관리자만(assistProject)
      const g = await assistProject(req, id);
      if (g instanceof NextResponse) return g;
      const eid = String(src.edit ?? '');
      const e = getEdit(g.m.id, eid);
      const res0 = e?.status === 'done' ? editResult(g.m.id, eid) : null;
      if (!e || !res0) return NextResponse.json({ error: '끝난 고치기 결과가 없습니다.' }, { status: 404 });
      if (res0.built && !res0.ok) return NextResponse.json({ error: '빌드 확인을 통과하지 못한 결과는 내보낼 수 없습니다(.patch 로 받아 직접 확인하세요).' }, { status: 409 });
      const only = (Array.isArray(src.files) ? src.files : []).filter((x): x is string => typeof x === 'string');
      const text = editPatch(g.m.id, eid, only);
      if (!text) return NextResponse.json({ error: '내보낼 변경이 없습니다.' }, { status: 404 });
      const verdict = res0.built ? (res0.final?.tests ? `빌드·테스트 통과(테스트 ${res0.final.tests.run}개)` : '빌드 통과') : '빌드 확인 없음 — 병합 전에 직접 빌드·확인하세요';
      const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nch-assist-'));
      try {
        const pf = path.join(tmp, 'changes.patch');
        fs.writeFileSync(pf, text, 'utf8');
        const res = await exportBranch(String(b.repoId ?? ''), {
          ...common, patchFile: pf, patchDir: typeof b.folder === 'string' ? b.folder : '',
          message: msg(`NCH 코드 어시스턴트: ${e.request.replace(/\s+/g, ' ').slice(0, 60)}\n\n요청: ${e.request.slice(0, 1500)}\n\n${verdict} · 모델 ${e.model.replace(/^ollama\//, '')} · 프로젝트 ${g.m.name} · 고치기 ${e.id} (실행: ${e.by})`),
        }, me, `assist ${g.m.id} ${e.id}`);
        return NextResponse.json(res);
      } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
    }
    return NextResponse.json({ error: '내보낼 대상이 올바르지 않습니다.' }, { status: 400 });
  } catch (e) {
    const status = e instanceof PatchError ? e.status : e instanceof GitError ? 400 : 500;
    let msg = (e as Error).message;
    // 코드 어시스턴트: 경로가 아예 안 맞으면 대개 프로젝트가 저장소 하위 폴더에 있는 경우(12-31 시험에서 확인)
    if (src.kind === 'assist' && /No such file or directory|does not exist in index/.test(msg)) msg += ' — 프로젝트가 저장소의 하위 폴더에 있으면 "저장소 안 프로젝트 폴더"에 그 폴더(예: backend)를 적으세요.';
    return NextResponse.json({ error: msg }, { status });
  }
}
