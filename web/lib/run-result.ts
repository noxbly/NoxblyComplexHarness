/**
 * 실행 결과물 묶음 (2026-12-27 — 다운로드 route 에서 옮김, GitHub 브랜치 내보내기와 같이 씀)
 * 웹 페이지·시각화: HTML 한 파일 · 여러 페이지: 페이지·.css·.js · java: 소스·테스트·안내 · spa: 다시 빌드할 수 있는 프로젝트 + dist/index.html
 */
import fs from 'fs';
import path from 'path';
import { VIZ_ROOT } from './config';
import { runs } from './runs';
import { SPA_TARGET, type RunMeta, type SpaFramework } from './types';

export const ITER_RE = /^iter-(\d{1,2})-(\d{1,2})\.[\w]+$/;
const SPA_SKIP = new Set(['node_modules', 'dist', 'out', '.next']);

/** spa-templates/<fw>/ 의 파일 (설정·진입 파일 — 모델이 쓴 파일 위에 덮지 않음) */
function templateFiles(fw: SpaFramework): { name: string; data: Buffer }[] {
  const root = path.join(VIZ_ROOT, 'spa-templates', fw);
  const out: { name: string; data: Buffer }[] = [];
  const walk = (d: string, pre: string) => {
    let ents: fs.Dirent[];
    try { ents = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      if (SPA_SKIP.has(e.name)) continue;
      const rel = pre ? `${pre}/${e.name}` : e.name;
      if (e.isDirectory()) walk(path.join(d, e.name), rel);
      else if (e.isFile()) out.push({ name: rel, data: fs.readFileSync(path.join(d, e.name)) });
    }
  };
  walk(root, '');
  return out;
}

const README_SPA = (fw: string) => `이 폴더는 NCH(Noxbly Complex Harness) SPA(${fw}) 실행 결과입니다.

- dist/index.html : 빌드된 결과 (한 파일, 브라우저로 바로 열 수 있음)
- 나머지          : 다시 빌드할 수 있는 프로젝트 (package.json·잠금 파일 포함)

다시 빌드:
  npm ci
  npm run build${fw === 'next' ? '   (Next.js 는 out/index.html 이 생김)' : '   (dist/index.html 이 생김)'}
${'' }`;

const README_JAVA = (cls: string, test: boolean) => `이 폴더는 NCH(Noxbly Complex Harness) java 실행 결과입니다.

실행:
  javac -encoding UTF-8 ${cls}.java
  java -Dfile.encoding=UTF-8 ${cls}
${test ? `
JUnit 테스트(test/${cls}Test.java) 실행 — junit-platform-console-standalone jar 필요:
  javac -encoding UTF-8 -cp junit-platform-console-standalone.jar -d out ${cls}.java test/${cls}Test.java
  java -jar junit-platform-console-standalone.jar execute --class-path out --select-class ${cls}Test
` : ''}`;


export interface RunResult {
  /** 한 파일(html·viz)이면 true — 다운로드는 zip 없이 그대로 */
  single: boolean;
  /** 받을 때 파일 이름(zip 또는 html) */
  name: string;
  files: { name: string; data: Buffer }[];
}

/** sel: '' = 최종 작업 파일, 'iter-R-I.ext' = 그 시도. 결과 파일이 없으면 null */
export async function runResultFiles(m: RunMeta, sel: string): Promise<RunResult | null> {
  const it = sel.match(ITER_RE);
  if (sel && !it) return null;
  const mainRel = it ? sel : `work/${m.target}`;
  const main = await runs.readFile(m.id, mainRel);
  if (!main) return null;
  const tag = it ? `-${it[1]}-${it[2]}` : '';
  const base = path.basename(m.target);

  // 12-27 D2: 결과에 넣을 이미지 — 페이지가 assets/<이름> 으로 가리키므로 함께 묶음
  const assetFiles = async () => {
    const out: { name: string; data: Buffer }[] = [];
    for (const x of m.assets ?? []) {
      if (!/^[a-z0-9][a-z0-9_-]{0,40}\.(png|jpg|webp)$/.test(x.name)) continue;
      const b = (await runs.readFile(m.id, `work/assets/${x.name}`)) ?? (await runs.readFile(m.id, `assets/${x.name}`));
      if (b) out.push({ name: `assets/${x.name}`, data: b });
    }
    return out;
  };
  if ((m.mode === 'html' && !m.multiPage) || m.mode === 'viz') {
    const extra = await assetFiles();
    if (!extra.length) return { single: true, name: `${m.id}${tag}-${base}`, files: [{ name: m.target, data: main }] };
    return { single: false, name: `${m.id}${tag}-${base.replace(/\.[^.]+$/, '')}.zip`, files: [{ name: m.target, data: main }, ...extra] };
  }

  const { root, work } = await runs.filesAny(m.id, !!m.remote);
  if (m.mode === 'html') {
    // 여러 페이지 사이트(12-26): 첫 화면 + 다른 페이지·.css·.js 를 폴더 구조 그대로
    const files: { name: string; data: Buffer }[] = [{ name: m.target, data: main }];
    const prefix = it ? sel.replace(/\.[^.]+$/, '.files/') : 'work/';
    for (const f of (it ? root : work).filter((x) => x.name.startsWith(prefix) && /\.(html|css|js)$/.test(x.name))) {
      const rel = f.name.slice(prefix.length);
      if (rel === m.target || rel.startsWith('.aider')) continue;
      const b = await runs.readFile(m.id, f.name);
      if (b) files.push({ name: rel, data: b });
    }
    files.push(...(await assetFiles()));
    return { single: false, name: `${m.id}${tag}-site.zip`, files };
  }
  const files: { name: string; data: Buffer }[] = [];
  const add = async (rel: string, name: string) => { const b = await runs.readFile(m.id, rel); if (b) files.push({ name, data: b }); };

  if (m.mode === 'java') {
    files.push({ name: base, data: main });
    if (m.javaTest) await add(m.javaTest.file, m.javaTest.file);
    files.push({ name: 'README.txt', data: Buffer.from(README_JAVA(base.replace(/\.java$/, ''), !!m.javaTest), 'utf8') });
    return { single: false, name: `${m.id}${tag}-java.zip`, files };
  }

  // spa: 템플릿(설정) → 모델이 쓴 파일(대상 + 나눈 파일) → 빌드 결과 → 테스트·안내
  const fw = (m.spaFramework ?? 'react') as SpaFramework;
  const target = SPA_TARGET[fw];
  const mine = new Map<string, Buffer>([[target, main]]);
  const extraPrefix = it ? sel.replace(/\.[^.]+$/, '.files/') : 'work/';
  for (const f of (it ? root : work).filter((x) => x.name.startsWith(extraPrefix) && /\.(jsx|js|vue|css)$/.test(x.name))) {
    const rel = f.name.slice(extraPrefix.length);
    if (rel === target || rel.startsWith('.aider')) continue;
    const b = await runs.readFile(m.id, f.name);
    if (b) mine.set(rel, b);
  }
  for (const t of templateFiles(fw)) if (!mine.has(t.name)) files.push(t);
  for (const [name, data] of mine) files.push({ name, data });
  // 빌드 결과: 고른 시도의 build-R-I.html, 최종이면 마지막 빌드
  const builds = root.map((f) => f.name.match(/^build-(\d+)-(\d+)\.html$/)).filter((x): x is RegExpMatchArray => !!x)
    .sort((a, b) => Number(a[1]) - Number(b[1]) || Number(a[2]) - Number(b[2]));
  const build = it ? `build-${it[1]}-${it[2]}.html` : builds.length ? builds[builds.length - 1][0] : null;
  if (build) await add(build, 'dist/index.html');
  if (m.javaTest) await add(m.javaTest.file, m.javaTest.file);
  files.push({ name: 'README.txt', data: Buffer.from(README_SPA(fw), 'utf8') });
  return { single: false, name: `${m.id}${tag}-${fw}.zip`, files };
}
