'use client';

/**
 * 마이그레이션 판 올리기 화면 (2026-12-26) — 5단계(spring)·6단계(boot35) 공통. 글자만 바꾸고 실행하지 않음.
 *  5단계: 사용자 결정 — javax 를 그대로 쓰는 마지막 판 Spring 5.3.39·Boot 2.7.18 (JDK 21 호환), Boot 3.5·4.x 는 진단만
 *  6단계: Boot 3.5.16·Spring 6.2.19(jakarta, 3.x 마지막 공개판) — Boot 4.x 공식 안내가 "3.5 를 먼저", 4.x 는 진단만
 */
import GitExport from './GitExport';
import { useEffect, useMemo, useState } from 'react';
import { useT } from './I18nProvider';
import MigFinding from './MigFinding';
import MigSourcePicker, { latestSource } from './MigSourcePicker';
import { UDiff } from './MigrateFix';
import { fmtDuration } from './util';
import { BOOT3_RULES, BOOT4_RULES, MigrationReport, SOURCE_LABEL, SPRING_RULES, SpringResult } from '@/lib/migration-types';
import type { MigrationMeta, MigrationSource } from '@/lib/migrations';

type Group = { k: 'now' | 'boot3' | 'boot4'; title: string; desc: string };
const NOW_DESC = '자동으로 바꾸지 않은 곳 — 이 판에서도 컴파일·기동·동작에 영향이 있습니다.';
const BOOT4: Group = { k: 'boot4', title: 'Boot 4.x·Spring 7 로 갈 때', desc: '다음 판 진단 — Boot 4 는 3.5 를 거쳐 올리는 것이 공식 권장입니다.' };
const CFG = {
  spring: {
    api: 'spring', rules: SPRING_RULES, allowed: ['original', 'converted'] as MigrationSource[], title: 'Spring 판 올리기', zip: '바꾼 프로젝트 받기 (zip)',
    desc: 'javax 를 그대로 쓰는 마지막 판인 Spring Framework 5.3.39·Spring Boot 2.7.18 로 올립니다(둘 다 JDK 21 호환). 이 두 판은 공개 지원이 끝났으므로, Boot 3.5·4.x 로 갈 때 걸리는 곳은 진단으로 함께 보여 줍니다. 글자만 바꾸고 아무것도 실행하지 않습니다.',
    to: (boot: boolean) => (boot ? 'Spring Boot 2.7.18 (Spring 5.3.x)' : 'Spring 5.3.39'),
    groups: [{ k: 'now', title: '지금 직접 고칠 것 (5.3·2.7)', desc: NOW_DESC }, { k: 'boot3', title: 'Boot 3.5·Spring 6 으로 갈 때', desc: '다음 판 진단 — 지금은 바꾸지 않습니다(javax → jakarta 등).' }, BOOT4] as Group[],
  },
  boot35: {
    api: 'boot35', rules: BOOT3_RULES, allowed: ['original', 'converted', 'spring'] as MigrationSource[], title: 'Boot 3.5 올리기', zip: '바꾼 프로젝트 받기 (zip)',
    desc: 'Spring Boot 3.5.16(Spring 6.2·Security 6.5·Hibernate 6.6)으로 올리며 javax 를 jakarta 로 바꿉니다. Boot 를 쓰지 않으면 Spring 6.2.19 로 올립니다. 둘 다 3.x·6.2 의 마지막 공개판이고, Boot 4.x 는 3.5 를 거쳐 올리는 것이 공식 권장이라 4.x 로 갈 때 걸리는 곳은 진단으로 보여 줍니다. 보통은 5단계(Spring 판 올리기) 결과를 입력으로 고릅니다.',
    to: (boot: boolean) => (boot ? 'Spring Boot 3.5.16 (Spring 6.2.x)' : 'Spring 6.2.19'),
    groups: [{ k: 'now', title: '지금 직접 고칠 것 (3.5·6.2)', desc: NOW_DESC }, BOOT4] as Group[],
  },
  boot4: {
    api: 'boot4', rules: BOOT4_RULES, allowed: ['original', 'converted', 'spring', 'boot35'] as MigrationSource[], title: 'Boot 4.2 올리기', zip: '바꾼 프로젝트 받기 (zip)',
    desc: 'Spring Boot 4.2.1(Spring 7.1·Security 7.2·Hibernate 7.4·Jackson 3)로 올립니다. Boot 를 쓰지 않으면 Spring 7.1.1 로 올립니다(2026-12 최신 공개판). Security 7 은 람다형 설정만 남아 비람다 설정을 람다로 바꾸고, Boot 클래스 이동은 3.5.16·4.2.1 의 실제 jar 를 비교한 표로 바꿉니다. 보통은 6단계(Boot 3.5 올리기) 결과를 입력으로 고릅니다.',
    to: (boot: boolean) => (boot ? 'Spring Boot 4.2.1 (Spring 7.1.x)' : 'Spring 7.1.1'),
    groups: [{ k: 'now', title: '지금 직접 고칠 것 (4.2·7.1)', desc: NOW_DESC }] as Group[],
  },
};

export default function MigrateUpgrade({ kind, meta, rep, onChanged, onNext }: { kind: 'spring' | 'boot35' | 'boot4'; meta: MigrationMeta; rep: MigrationReport; onChanged: () => void; onNext: () => void }) {
  const t = useT();
  const cfg = CFG[kind];
  const ALLOWED = cfg.allowed;
  const GROUPS = cfg.groups;
  const j = meta[kind];
  const running = j?.status === 'running';
  const isBoot = !!rep.project.springBoot;
  const hasSpring = isBoot || !!rep.project.spring;
  const shownRules = cfg.rules.filter((r) => !r.boot || isBoot);
  const [source, setSource] = useState<MigrationSource>(j?.source ?? latestSource(meta, ALLOWED));
  const [rules, setRules] = useState<string[]>(j?.rules ?? shownRules.filter((r) => !r.off).map((r) => r.id));
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [res, setRes] = useState<SpringResult | null>(null);
  useEffect(() => {
    if (j?.status !== 'done') { setRes(null); return; }
    fetch(`/api/migrations/${meta.id}/${cfg.api}`, { cache: 'no-store' }).then((r) => r.json()).then((x) => setRes(x.result)).catch(() => {});
  }, [meta.id, j?.status, j?.finishedAt]); // eslint-disable-line react-hooks/exhaustive-deps

  async function start() {
    setErr(''); setBusy(true);
    const r = await fetch(`/api/migrations/${meta.id}/${cfg.api}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ source, rules }) });
    const x = await r.json().catch(() => ({}));
    setBusy(false);
    if (!r.ok) return setErr(x.error ? t(x.error) : t('작업을 시작하지 못했습니다.'));
    onChanged();
  }
  const toggle = (id: string) => setRules((cur) => (cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id]));
  const byGroup = useMemo(() => Object.fromEntries(GROUPS.map((g) => [g.k, (res?.findings ?? []).filter((f) => f.target === g.k)])), [res, GROUPS]);

  return (
    <div className="stack">
      <div className="card">
        <h2 style={{ marginBottom: 4 }}>{t(cfg.title)}</h2>
        <p className="muted small" style={{ margin: '0 0 10px' }}>
          {t(cfg.desc)}
        </p>
        <p className="small" style={{ margin: '0 0 10px' }}>
          <span className="muted">{t('지금 판')}:</span> {isBoot ? `Spring Boot ${rep.project.springBoot}` : rep.project.spring ? `Spring ${rep.project.spring}` : <span className="mg-c-bad">{t('Spring 을 찾지 못했습니다')}</span>}
          {hasSpring && <> → <b>{cfg.to(isBoot)}</b></>}{kind !== 'spring' && <span className="muted"> ({t('진단한 원본 기준 — 입력은 아래에서 고름')})</span>}
        </p>
        <ul className="mg-rules">
          {shownRules.map((r) => (
            <li key={r.id}>
              <label className="check"><input type="checkbox" checked={rules.includes(r.id)} onChange={() => toggle(r.id)} disabled={running} /> <b>{t(r.label)}</b></label>
              <div className="muted small mg-rule-desc">{t(r.desc)}</div>
            </li>
          ))}
        </ul>
        <div className="mg-build-opts" style={{ marginTop: 10 }}>
          <MigSourcePicker meta={meta} allowed={ALLOWED} value={source} onChange={setSource} disabled={running} />
          <span className="grow" />
          <button type="button" className="btn" disabled={busy || running || rules.length === 0} onClick={start}>{running ? t('바꾸는 중…') : j ? t('다시 바꾸기') : t('판 올리기 시작')}</button>
        </div>
        {running && j && <p className="notice" style={{ margin: '10px 0 0' }}>{t('바꾸는 중입니다… ({d})', { d: fmtDuration(j.startedAt) })}</p>}
        {err && <p className="err">{err}</p>}
        {j && (j.status === 'failed' || j.status === 'interrupted') && <p className="notice bad" style={{ margin: '10px 0 0' }}>{t(j.error ?? '')}</p>}
      </div>

      {j?.status === 'done' && res && (
        <>
          <div className="mg-tiles">
            <div className="card mg-tile"><span className="mg-tile-n ok-t">{res.summary.edits}</span><span className="mg-tile-l">{t('자동으로 바꾼 곳')}</span><span className="muted small">{t('파일 {n}개', { n: res.summary.files })}</span></div>
            <div className={`card mg-tile${res.summary.now ? ' mg-sev-warn' : ''}`}><span className="mg-tile-n">{res.summary.now}</span><span className="mg-tile-l">{res.summary.now ? '⚠️ ' : ''}{t('지금 직접 고칠 것')}</span><span className="muted small">{kind === 'spring' ? '5.3 · 2.7' : kind === 'boot35' ? '3.5 · 6.2' : '4.2 · 7.1'}</span></div>
            {kind === 'spring' && <div className="card mg-tile"><span className="mg-tile-n">{res.summary.boot3 ?? 0}</span><span className="mg-tile-l">{t('Boot 3.5 로 갈 때')}</span><span className="muted small">Spring 6 · jakarta</span></div>}
            {kind !== 'boot4' && <div className="card mg-tile"><span className="mg-tile-n">{res.summary.boot4}</span><span className="mg-tile-l">{t('Boot 4.x 로 갈 때')}</span><span className="muted small">Spring 7 · Jackson 3</span></div>}
          </div>

          <div className="card">
            <div className="row">
              <h2 style={{ margin: 0 }}>{t('결과')}</h2>
              <span className="muted small">{t(SOURCE_LABEL[j.source])} · {t('{n}초', { n: res.seconds })}</span>
              <span className="grow" />
              <a className="btn sm" href={`/api/migrations/${meta.id}/${cfg.api}?zip=1`}>{t('바꾼 프로젝트 받기 (zip)')}</a>
              <a className="btn ghost sm" href={`/api/migrations/${meta.id}/patch?stage=${cfg.api}`} title={t('원래 저장소에서 git apply 로 적용 — 바뀐·새 파일만, 지우는 내용 없음')}>{t('변경분 받기 (.patch)')}</a>
              <GitExport source={{ kind: 'migration', id: meta.id, stage: cfg.api }} small />
              <button type="button" className="btn ghost sm" onClick={onNext}>{t(kind === 'spring' ? '다음: Boot 3.5 올리기 →' : kind === 'boot35' ? '다음: Boot 4.2 올리기 →' : '다음: JDK 21 빌드 확인 →')}</button>
            </div>
            <p className="notice small" style={{ margin: '10px 0 0' }}>⚠️ {t('판을 올리면 Spring·Hibernate·Security 의 기본 동작도 바뀝니다. 빌드 확인(테스트까지)으로 확인하고, 남은 컴파일 오류는 \'남은 오류 고치기\'로 고칠 수 있습니다.')}</p>
            <ul className="q-list small" style={{ margin: '10px 0 0' }}>
              {res.rules.filter((r) => r.on && r.count).map((r) => <li key={r.id}>✅ {t(cfg.rules.find((x) => x.id === r.id)?.label ?? r.label ?? r.id)} — {t('{n}곳', { n: r.count })}</li>)}
            </ul>
            {res.project.blocked && <p className="notice bad" style={{ margin: '10px 0 0' }}>🚨 {t(res.project.blocked.t, res.project.blocked.v)}</p>}
            {res.project.pre && <p className="notice" style={{ margin: '10px 0 0' }}>⚠️ {t(res.project.pre.t, res.project.pre.v)}</p>}
            {res.project.bootFrom && !res.project.blocked && <p className="small" style={{ margin: '10px 0 0' }}><span className="muted">{t('입력의 판')}:</span> Spring Boot {res.project.bootFrom} → <b>{res.project.to.boot}</b></p>}
            {res.summary.edits === 0 && <p className="muted small" style={{ margin: '10px 0 0' }}>{t('바꿀 곳이 없었습니다(이미 목표 판이거나 Spring 을 쓰지 않음).')}</p>}
          </div>

          {res.files.length > 0 && (
            <div className="card">
              <h2>{t('바꾼 파일')}</h2>
              <ul className="mg-findings">
                {res.files.map((f) => (
                  <li key={f.file} className={`mg-finding${f.notes.length ? ' mg-sev-warn' : ''}`}>
                    <details>
                      <summary><span className="mono">{f.file}</span>{f.notes.length > 0 && <span className="muted small"> · ⚠️ {t('안내 {n}개', { n: f.notes.length })}</span>}</summary>
                      {f.notes.length > 0 && <ul className="mg-notes small">{f.notes.map((n, i) => <li key={i}>{t(n.t, n.v)}</li>)}</ul>}
                      {f.diff && <UDiff text={f.diff} />}
                    </details>
                  </li>
                ))}
              </ul>
            </div>
          )}

          {GROUPS.map((g) => byGroup[g.k].length > 0 && (
            <div className="card" key={g.k}>
              <h2>{t(g.title)}</h2>
              <p className="muted small" style={{ marginTop: 0 }}>{t(g.desc)}</p>
              <ul className="mg-findings">
                {byGroup[g.k].map((f) => (
                  <MigFinding key={f.id} f={{ id: f.id, target: g.k, severity: f.severity, category: g.k === 'now' ? '지금 판' : g.k === 'boot3' ? 'Boot 3.5 로 갈 때' : 'Boot 4.x 로 갈 때', title: f.title, advice: f.advice, note: null, count: f.count, fileCount: new Set(f.hits.map((h) => h.file)).size, hits: f.hits }} />
                ))}
              </ul>
            </div>
          ))}
        </>
      )}
    </div>
  );
}
