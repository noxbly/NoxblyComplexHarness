/**
 * 코드 어시스턴트 모델 고르기 학습 (2027-01-01, 지속 교정 C단계 ⑤) — 질문 종류별로 모델마다 성적(성공률·시간)을 모아,
 * '🤖 자동' 이면 충분히 좋은 모델 중 가장 빠른 것을 고름. 새 저장소 없이 이미 쌓인 기록을 읽음:
 *  · 대화 기록(모든 프로젝트) — 답마다 모델·👍👎·정정(corrected)·인용 확인·'확인할 수 없음'·시간
 *  · 재평가 결과(assist/<id>/reeval.json, regress/results/assist-real-*.json) — 같은 질문을 여러 모델로 돌린 것(--models)
 * 성공 = 👍, 또는 인용 확인됐고 정정·👎·'확인할 수 없음'이 없는 답 / 재평가는 정답 낱말이 있으면(없으면 인용 확인).
 */
export type QType = 'version' | 'config' | 'where' | 'explain' | 'other';
export const QTYPE_LABEL: Record<QType, string> = { version: '버전·의존성', config: '설정값(포트·DB 등)', where: '위치(어디서)', explain: '동작 설명(어떻게·왜)', other: '그 밖' };

const RULES: [QType, RegExp][] = [
  ['version', /버전|버젼|version|jdk|의존성|dependenc|라이브러리|플러그인|spring\s*boot|스프링\s*부트|node\s*버전/i],
  ['config', /포트|port|\bdb\b|디비|데이터베이스|datasource|접속|프로필|profile|환경\s*변수|설정값|timeout|타임아웃/i],
  ['explain', /어떻게|왜|설명|흐름|동작|원리|how|why|explain|순서|과정/i],
  ['where', /어디|어느\s*\S+|위치|where|which file|찾아/i],
];
export function classify(q: string): QType {
  for (const [t, re] of RULES) if (re.test(q)) return t;
  return 'other';
}

export interface Sample { type: QType; model: string; ok: boolean; sec: number; src: 'chat' | 'reeval'; at?: string }
export interface ModelStat { model: string; n: number; ok: number; rate: number; avgSec: number }

/** 모델·질문 종류마다 최근 이만큼만 — 안내를 고치기 전의 성적이 오래 남지 않게(01-01: 고치기 전 'jdk 버전' 실패가 섞여 7b 가 75%로 보임) */
export const RECENT = 30;

export function aggregate(samples: Sample[]): Record<QType, ModelStat[]> {
  const out = { version: [], config: [], where: [], explain: [], other: [] } as Record<QType, ModelStat[]>;
  const acc = new Map<string, { n: number; ok: number; sec: number }>();
  const sorted = [...samples].sort((a, b) => (b.at ?? '').localeCompare(a.at ?? ''));
  const seen = new Map<string, number>();
  for (const s of sorted) {
    const sk = `${s.type}\t${s.model}`;
    const c = (seen.get(sk) ?? 0) + 1;
    seen.set(sk, c);
    if (c > RECENT) continue;
    const k = `${s.type}\t${s.model}`;
    const a = acc.get(k) ?? { n: 0, ok: 0, sec: 0 };
    a.n++; a.ok += s.ok ? 1 : 0; a.sec += s.sec;
    acc.set(k, a);
  }
  for (const [k, a] of acc) {
    const [type, model] = k.split('\t') as [QType, string];
    out[type].push({ model, n: a.n, ok: a.ok, rate: Math.round((a.ok / a.n) * 100), avgSec: Math.round(a.sec / a.n) });
  }
  for (const t of Object.keys(out) as QType[]) out[t].sort((a, b) => b.rate - a.rate || a.avgSec - b.avgSec);
  return out;
}

export const MIN_SAMPLES = 3;
export const NEAR_BEST = 10;   // 최고 성공률에서 이만큼(%p) 안이면 '충분히 좋음'

/**
 * 추천 — 설치된 모델 중 표본 MIN_SAMPLES 이상인 것만. 최고 성공률에서 NEAR_BEST 안인 모델 중 가장 빠른 것.
 * 자료가 모자라면 fallback(사용자가 고른 기본 모델)과 이유.
 */
export function recommend(stats: Record<QType, ModelStat[]>, type: QType, installed: string[], fallback: string): { model: string; reason: string; stat?: ModelStat } {
  const xs = (stats[type] ?? []).filter((s) => installed.includes(s.model) && s.n >= MIN_SAMPLES);
  if (!xs.length) return { model: fallback, reason: 'nodata' };
  const best = Math.max(...xs.map((s) => s.rate));
  const good = xs.filter((s) => s.rate >= best - NEAR_BEST).sort((a, b) => a.avgSec - b.avgSec);
  return { model: good[0].model, reason: good[0].rate === best ? 'best' : 'faster', stat: good[0] };
}
