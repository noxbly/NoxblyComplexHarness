/**
 * 마이그레이션 진단 보고서 — 고객 제출용 HTML (2026-12-27, 사용자 요청 "추가 기능 검토 ⑥")
 * Markdown 보고서(reportMarkdown)는 작업자용 원문이고, 이것은 표지·요약(난이도·핵심 숫자)·진행 결과·상세·부록을 갖춘
 * 인쇄용(A4) 문서. 한 파일에 CSS 를 다 넣고 스크립트·외부 자원은 쓰지 않음(그대로 메일로 보내거나 PDF 로 바꿔도 같게).
 * PDF 는 NCH/report-pdf.js(Playwright Chromium page.pdf)로 이 HTML 을 그대로 인쇄.
 * 값은 전부 고객 프로젝트에서 나온 글자라 반드시 esc() 로 이스케이프.
 */
import type { MigrationMeta } from './migrations';
import { FIX_RULES, SEVERITIES, TARGET_LABEL, type MigrationReport, type Severity } from './migration-types';

const esc = (v: unknown) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));
const SEV_PLAIN: Record<Severity, string> = { critical: '바로 고칠 것', warn: '확인 필요', info: '참고' };
const SEV_DESC: Record<Severity, string> = {
  critical: '그대로 두면 새 환경에서 빌드·기동이 실패합니다.',
  warn: '동작이 바뀌거나 환경에 따라 실패할 수 있어 확인이 필요합니다.',
  info: '당장 문제는 아니지만 알아 두면 좋은 항목입니다.',
};
const fmtDate = (iso?: string) => {
  if (!iso) return '-';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return esc(iso);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
};
/** 자동 변환(2단계) 규칙이 고쳐 주는 진단 항목 */
const AUTO = new Set(FIX_RULES.flatMap((r) => r.covers));

export function reportHtml(m: MigrationMeta, r: MigrationReport): string {
  const p = r.project;
  const base = m.name.replace(/\.(zip|tar|tar\.gz|tgz)$/i, '');
  const targets = r.targets.map((t) => TARGET_LABEL[t] ?? t).join(' · ');
  const crit = r.findings.filter((f) => f.severity === 'critical');
  const manualCrit = crit.filter((f) => !AUTO.has(f.id));
  const autoItems = r.findings.filter((f) => AUTO.has(f.id));
  const autoHits = autoItems.reduce((a, f) => a + f.count, 0);
  const level = manualCrit.length > 0 ? 'high' : crit.length > 0 || r.summary.warn > 0 ? 'mid' : 'low';
  const LEVEL = {
    high: ['높음', `자동 변환으로 고칠 수 없는 "바로 고칠 것" 항목이 ${manualCrit.length}개 있어 개발자의 수정·검증이 필요합니다.`],
    mid: ['보통', crit.length ? `"바로 고칠 것" 항목은 모두 자동 변환 대상입니다. 변환 후 빌드·테스트 확인과 "확인 필요" 항목 검토가 필요합니다.` : '"바로 고칠 것" 항목은 없고, "확인 필요" 항목 검토가 필요합니다.'],
    low: ['낮음', '전환을 막는 항목이 발견되지 않았습니다. 새 환경에서 빌드·테스트 확인을 권장합니다.'],
  }[level];

  // ── 진행 결과(돌려 본 단계만) ──
  const steps: string[] = [];
  const row = (name: string, state: string, detail: string, ok: boolean | null) =>
    `<tr><td>${esc(name)}</td><td><span class="pill ${ok === null ? 'gray' : ok ? 'ok' : 'bad'}">${esc(state)}</span></td><td>${detail}</td></tr>`;
  if (m.fix) {
    const s = m.fix.summary;
    steps.push(row('자동 변환 (JDK 21)', m.fix.status === 'done' ? '완료' : '실패', s ? `파일 ${s.files}개 · ${s.edits}곳 수정 → 남은 항목: 바로 고칠 것 ${s.afterCritical} · 확인 필요 ${s.afterWarn}` : esc(m.fix.error ?? ''), m.fix.status === 'done'));
  }
  for (const [k, label] of [['spring', 'Spring 판 올리기'], ['boot35', 'Spring Boot 3.5 올리기'], ['boot4', 'Spring Boot 4.2 올리기']] as const) {
    const st = m[k];
    if (!st) continue;
    const s = st.summary;
    steps.push(row(label, st.status === 'done' ? '완료' : '실패', s ? `파일 ${s.files}개 · ${s.edits}곳 수정` : esc(st.error ?? ''), st.status === 'done'));
  }
  if (m.build) {
    const b = m.build;
    const tests = b.tests ? ` · 테스트 ${b.tests.run}개 중 실패 ${b.tests.failures + b.tests.errors}` : '';
    steps.push(row('JDK 21 빌드 확인', b.status !== 'done' ? '실패' : b.ok ? '빌드 성공' : '빌드 실패',
      b.status === 'done' ? `${esc(b.kind ?? '')}${b.errorCount ? ` · 컴파일 오류 ${b.errorCount}개` : ''}${tests}` : esc(b.error ?? ''), b.status === 'done' ? !!b.ok : false));
  }
  if (m.repair) {
    const x = m.repair;
    steps.push(row('남은 오류 고치기', x.status !== 'done' ? '실패' : x.ok ? '해결' : '일부 남음',
      x.status === 'done' ? `오류 ${x.before ?? '-'} → ${x.after ?? '-'} · 파일 ${x.changed ?? 0}개 수정${x.compiled ? ' · 컴파일 성공' : ''}` : esc(x.error ?? ''), x.status === 'done' ? !!x.ok : false));
  }
  if (m.linux) {
    const s = m.linux.summary;
    steps.push(row('Linux 전환', m.linux.status === 'done' ? '완료' : '실패', s ? `스크립트 ${s.scripts}개 · 자동 변환 ${s.auto}곳 · 확인 제안 ${s.suggest}곳${s.units ? ` · systemd 초안 ${s.units}개` : ''}` : esc(m.linux.error ?? ''), m.linux.status === 'done'));
  }
  if (m.encoding) {
    const s = m.encoding.summary;
    steps.push(row('인코딩 변환', m.encoding.status === 'done' ? '완료' : '실패', s ? `글자 파일 ${s.text}개 중 ${s.converted}개 UTF-8 로 변환` : esc(m.encoding.error ?? ''), m.encoding.status === 'done'));
  }

  // ── 상세 ──
  const detail = SEVERITIES.map((s) => {
    const fs = r.findings.filter((f) => f.severity === s);
    if (!fs.length) return '';
    // 제목·안내와 첫 항목을 한 덩어리로 — 쪽 끝에 제목만 남고 내용이 다음 쪽으로 넘어가지 않게
    const head = `<h2>${esc(SEV_PLAIN[s])} <small>${fs.length}개 항목</small></h2><p class="lead">${esc(SEV_DESC[s])}</p>`;
    return `<section class="sev sev-${s}">
${fs.map((f, i) => `${i === 0 ? `<div class="keep">${head}` : ''}<article class="finding">
  <h3><span class="no">${s === 'critical' ? 'C' : s === 'warn' ? 'W' : 'I'}${i + 1}</span>${esc(f.title)}${AUTO.has(f.id) ? '<span class="pill ok">자동 변환 대상</span>' : '<span class="pill gray">수동 확인</span>'}</h3>
  <table class="kv"><tr><th>분류</th><td>${esc(f.category)} · ${esc(TARGET_LABEL[f.target] ?? f.target)}</td></tr>
  <tr><th>영향 범위</th><td>${f.count}곳 · 파일 ${f.fileCount}개</td></tr>
  <tr><th>조치 방안</th><td>${esc(f.advice)}${f.note ? `<div class="note">${esc(f.note)}</div>` : ''}</td></tr></table>
  ${f.hits.length ? `<div class="hits"><div class="hits-h">발견 위치${f.count > Math.min(8, f.hits.length) ? ` (일부 — 전체 ${f.count}곳)` : ''}</div><ul>${f.hits.slice(0, 8).map((h) =>
    `<li><code>${esc(h.file)}${h.line ? `:${h.line}` : ''}</code>${h.text ? `<span class="src">${esc(h.text.slice(0, 160))}</span>` : ''}</li>`).join('')}</ul></div>` : ''}
</article>${i === 0 ? '</div>' : ''}`).join('\n')}</section>`;
  }).join('\n');

  const libs = p.libs.slice(0, 60);
  const enc = r.encoding;
  const css = `
@page { size: A4; margin: 16mm 14mm 18mm; }
* { box-sizing: border-box; }
body { font-family: 'Malgun Gothic','Apple SD Gothic Neo','Noto Sans KR','Noto Sans CJK KR',sans-serif; color: #1c2430; font-size: 10.5pt; line-height: 1.6; margin: 0; }
.wrap { max-width: 820px; margin: 0 auto; padding: 24px; }
@media print { .wrap { padding: 0; max-width: none; } .noprint { display: none; } }
.cover { min-height: 250mm; display: flex; flex-direction: column; justify-content: space-between; border-top: 6px solid #2f4fb5; padding-top: 28mm; page-break-after: always; }
.cover .kicker { color: #2f4fb5; font-weight: 700; letter-spacing: .08em; font-size: 10pt; }
.cover h1 { font-size: 26pt; line-height: 1.25; margin: 10px 0 6px; }
.cover .proj { font-size: 15pt; color: #3b4656; }
.cover table { border-collapse: collapse; margin-top: 18mm; font-size: 10.5pt; }
.cover th { text-align: left; color: #6b7686; font-weight: 600; padding: 5px 18px 5px 0; vertical-align: top; }
.cover .foot { color: #8a94a3; font-size: 9pt; border-top: 1px solid #e3e6eb; padding-top: 8px; }
h2 { font-size: 15pt; margin: 26px 0 8px; padding-bottom: 4px; border-bottom: 2px solid #1c2430; page-break-after: avoid; }
h2 small { font-size: 10pt; color: #6b7686; font-weight: 600; margin-left: 6px; }
h3 { font-size: 11.5pt; margin: 0 0 6px; display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.lead { color: #4a5564; margin: 0 0 10px; }
.grade { display: flex; gap: 16px; align-items: stretch; margin: 10px 0 14px; }
.grade .badge { min-width: 120px; border-radius: 10px; padding: 12px 16px; color: #fff; display: flex; flex-direction: column; justify-content: center; }
.grade .badge span { font-size: 9pt; opacity: .9; } .grade .badge b { font-size: 20pt; }
.lv-high { background: #c2382f; } .lv-mid { background: #c7861a; } .lv-low { background: #1f8a4c; }
.grade p { margin: 0; align-self: center; }
.nums { display: grid; grid-template-columns: repeat(4, 1fr); gap: 8px; margin: 8px 0 14px; }
.nums div { border: 1px solid #e3e6eb; border-radius: 8px; padding: 8px 10px; }
.nums span { display: block; color: #6b7686; font-size: 9pt; } .nums b { font-size: 16pt; }
.nums .c b { color: #c2382f; } .nums .w b { color: #b8790f; }
table.grid { width: 100%; border-collapse: collapse; margin: 6px 0 12px; font-size: 10pt; }
table.grid th, table.grid td { border: 1px solid #dfe3e8; padding: 6px 8px; text-align: left; vertical-align: top; }
table.grid th { background: #f3f5f8; font-weight: 700; width: 26%; }
table.list { width: 100%; border-collapse: collapse; font-size: 9.5pt; margin: 6px 0 12px; }
table.list th, table.list td { border-bottom: 1px solid #e6e9ee; padding: 5px 6px; text-align: left; vertical-align: top; }
table.list th { color: #6b7686; font-weight: 700; }
.pill { display: inline-block; font-size: 8.5pt; font-weight: 700; padding: 1px 8px; border-radius: 99px; border: 1px solid; white-space: nowrap; }
.pill.ok { color: #1f8a4c; border-color: #9fd3b4; background: #effaf3; } .pill.bad { color: #c2382f; border-color: #eab3ae; background: #fdf1f0; }
.pill.gray { color: #5b6573; border-color: #cfd5dd; background: #f5f6f8; }
.keep { break-inside: avoid; page-break-inside: avoid; }
.finding { border: 1px solid #e3e6eb; border-left: 4px solid #cfd5dd; border-radius: 8px; padding: 10px 12px; margin: 0 0 10px; page-break-inside: avoid; }
.sev-critical .finding { border-left-color: #c2382f; } .sev-warn .finding { border-left-color: #d9962a; }
.finding .no { font-family: Consolas, monospace; font-size: 9pt; color: #fff; background: #5b6573; border-radius: 4px; padding: 0 5px; }
.sev-critical .no { background: #c2382f; } .sev-warn .no { background: #c7861a; }
table.kv { border-collapse: collapse; width: 100%; font-size: 10pt; } table.kv th { color: #6b7686; text-align: left; width: 80px; padding: 2px 8px 2px 0; vertical-align: top; font-weight: 600; } table.kv td { padding: 2px 0; }
.note { color: #6b7686; font-size: 9.5pt; margin-top: 2px; }
.hits { margin-top: 6px; background: #f7f8fa; border-radius: 6px; padding: 6px 10px; }
.hits-h { font-size: 9pt; color: #6b7686; font-weight: 700; } .hits ul { margin: 2px 0 0; padding-left: 16px; } .hits li { font-size: 9pt; word-break: break-all; }
code { font-family: Consolas, 'D2Coding', monospace; font-size: 9pt; }
.src { display: block; font-family: Consolas, monospace; font-size: 8.5pt; color: #4a5564; white-space: pre-wrap; }
.disclaimer { margin-top: 26px; font-size: 9pt; color: #6b7686; border-top: 1px solid #e3e6eb; padding-top: 8px; }
`;
  const now = new Date().toISOString();
  return `<!DOCTYPE html>
<html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>마이그레이션 진단 보고서 — ${esc(base)}</title><style>${css}</style></head>
<body><div class="wrap">
<section class="cover">
  <div>
    <div class="kicker">MIGRATION ASSESSMENT REPORT</div>
    <h1>마이그레이션 진단 보고서</h1>
    <div class="proj">${esc(base)}</div>
    <table>
      <tr><th>전환 목표</th><td>${esc(targets)}</td></tr>
      <tr><th>진단 일시</th><td>${fmtDate(r.scannedAt)}</td></tr>
      <tr><th>대상 파일</th><td>${esc(m.name)} (파일 ${r.counts.files ?? 0}개)</td></tr>
      <tr><th>보고서 번호</th><td>${esc(m.id)}</td></tr>
      <tr><th>작성</th><td>NCH (Noxbly Complex Harness) · ${fmtDate(now)}</td></tr>
    </table>
  </div>
  <div class="foot">이 보고서는 소스 코드를 실행하지 않고 분석한 정적 진단 결과입니다. 고객사 내부 검토용으로만 사용해 주십시오.</div>
</section>

<h2>1. 요약</h2>
<div class="grade"><div class="badge lv-${level}"><span>전환 난이도</span><b>${LEVEL[0]}</b></div><p>${esc(LEVEL[1])}</p></div>
<div class="nums">
  <div class="c"><span>바로 고칠 것</span><b>${r.summary.critical}</b></div>
  <div class="w"><span>확인 필요</span><b>${r.summary.warn}</b></div>
  <div><span>참고</span><b>${r.summary.info}</b></div>
  <div><span>발견 위치</span><b>${r.summary.hits}</b></div>
</div>
<table class="grid">
  <tr><th>빌드 도구</th><td>${esc(p.build.join(', ') || '찾지 못함')}${p.gradle ? ` (Gradle ${esc(p.gradle)})` : ''}</td></tr>
  <tr><th>현재 Java 설정</th><td>${esc(p.javaVersion?.join(', ') ?? '-')}</td></tr>
  <tr><th>Spring / Spring Boot</th><td>${esc(p.spring ?? '-')} / ${esc(p.springBoot ?? '-')}</td></tr>
  <tr><th>파일 구성</th><td>소스 ${r.counts.java ?? 0} · 스크립트 ${r.counts.script ?? 0} · 설정 ${r.counts.config ?? 0} · jar ${r.counts.jar ?? 0}</td></tr>
  <tr><th>자동 변환 가능</th><td>${autoItems.length}개 항목 · ${autoHits}곳 (전체 ${r.findings.length}개 항목 중)</td></tr>
</table>
${r.truncated ? '<p class="lead">※ 파일이 너무 많거나 커서 일부만 진단했습니다.</p>' : ''}

${steps.length ? `<div class="keep"><h2>2. 진행 결과</h2><p class="lead">진단 뒤 실제로 수행한 작업의 결과입니다.</p>
<table class="list"><tr><th>작업</th><th>결과</th><th>내용</th></tr>${steps.join('')}</table></div>` : ''}

<h2>${steps.length ? 3 : 2}. 상세 발견 사항</h2>
${detail || '<p class="lead">발견된 항목이 없습니다.</p>'}

<h2>${steps.length ? 4 : 3}. 부록</h2>
${libs.length ? `<h3>주요 라이브러리 (${p.libs.length}개${p.libs.length > libs.length ? `, 앞 ${libs.length}개` : ''})</h3>
<table class="list"><tr><th>라이브러리</th><th>버전</th><th>정의 위치</th></tr>${libs.map((l) => `<tr><td><code>${esc(l.name)}</code></td><td>${esc(l.version)}</td><td><code>${esc(l.from)}</code></td></tr>`).join('')}</table>` : ''}
<h3>파일 인코딩</h3>
<table class="list"><tr><th>ASCII</th><th>UTF-8</th><th>EUC-KR</th><th>알 수 없음</th></tr><tr><td>${enc.ascii}</td><td>${enc['utf-8']}</td><td>${enc['euc-kr']}</td><td>${enc.unknown}</td></tr></table>
${r.natives.length ? `<h3>네이티브 라이브러리</h3><table class="list"><tr><th>파일</th><th>아키텍처</th><th>바이트 순서</th><th>Linux 사용</th></tr>${r.natives.map((n) => `<tr><td><code>${esc(n.file)}</code></td><td>${esc(n.arch)}</td><td>${esc(n.endian)}</td><td>${n.linuxOk ? '가능' : '<b>재빌드 필요</b>'}</td></tr>`).join('')}</table>` : ''}

<div class="disclaimer">
  · 이 보고서는 소스 코드·설정 파일을 실행하지 않고 분석한 정적 진단 결과로, 실제 동작은 새 환경에서의 빌드·테스트로 확인해야 합니다.<br>
  · "자동 변환 대상"은 NCH 의 자동 변환 규칙이 고칠 수 있는 항목이며, 변환 결과도 빌드·테스트로 확인이 필요합니다.<br>
  · 진단 소요 ${r.seconds}초 · 규칙 판 ${r.version} · 보고서 번호 ${esc(m.id)}
</div>
</div></body></html>`;
}
