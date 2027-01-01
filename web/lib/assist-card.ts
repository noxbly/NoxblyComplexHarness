/**
 * 코드 어시스턴트 프로젝트 요약 카드 (2027-01-01, 자체 보강 1단계 ②) — 모델 없이 규칙으로 뽑음.
 * 빌드 파일(pom.xml·build.gradle·package.json·.nvmrc·.java-version)·README·시작 지점·언어·폴더 구조를 모아
 * 모든 질문에 함께 넣음 → 버전·구조 질문은 파일 고르기와 상관없이 답할 수 있게(01-01 'jdk 버전' 이 pom.xml 을 못 읽던 일).
 * 근거는 '파일:줄' 로 같이 적어 모델이 그대로 인용할 수 있게 함.
 */
export interface CardDoc { path: string; text: string }
export interface ProjectCard { text: string; facts: Record<string, string>; sources: string[] }

const MAX = 1800;
const lineOf = (text: string, idx: number) => (idx < 0 ? 0 : text.slice(0, idx).split('\n').length);
const depth = (p: string) => p.split('/').length;

/** <tag>값</tag> 의 값과 줄 — parent 블록 안/밖 구분은 호출하는 쪽에서 */
function tag(text: string, name: string, from = 0): { v: string; line: number } | null {
  const re = new RegExp(`<${name.replace(/\./g, '\\.')}>\\s*([^<\\s][^<]*?)\\s*</${name.replace(/\./g, '\\.')}>`, 'g');
  re.lastIndex = from;
  const m = re.exec(text);
  return m ? { v: m[1], line: lineOf(text, m.index) } : null;
}

function maven(d: CardDoc, add: (k: string, v: string, src: string) => void, deps: string[]) {
  const t = d.text;
  const noComments = t.replace(/<!--[\s\S]*?-->/g, (c) => c.replace(/[^\n]/g, ' '));
  // ${속성} 은 같은 pom 의 <properties> 값으로
  const val = (v: string) => { const m = /^\$\{([\w.-]+)\}$/.exec(v.trim()); return m ? tag(noComments, m[1])?.v ?? v : v; };
  const parent = /<parent>([\s\S]*?)<\/parent>/.exec(noComments);
  if (parent) {
    const pa = /<artifactId>\s*([^<]+?)\s*<\/artifactId>/.exec(parent[1]);
    const pv = /<version>\s*([^<]+?)\s*<\/version>/.exec(parent[1]);
    const line = lineOf(t, parent.index);
    if (pa && /spring-boot-starter-parent|spring-boot-dependencies/.test(pa[1]) && pv) add('Spring Boot', val(pv[1]), `${d.path}:${line} (parent ${pa[1]})`);
    else if (pa) add('상위 POM', `${pa[1]}${pv ? ' ' + pv[1] : ''}`, `${d.path}:${line}`);
  }
  const body = parent ? noComments.slice(0, parent.index) + ' '.repeat(parent[0].length) + noComments.slice(parent.index + parent[0].length) : noComments;
  const g = tag(body, 'groupId'), a = tag(body, 'artifactId'), v = tag(body, 'version'), pk = tag(body, 'packaging');
  if (a) add('산출물', `${g ? g.v + ':' : ''}${a.v}${v ? ':' + v.v : ''}${pk ? ` (${pk.v})` : ''}`, `${d.path}:${a.line}`);
  for (const k of ['java.version', 'maven.compiler.release', 'maven.compiler.source', 'maven.compiler.target']) {
    const x = tag(noComments, k);
    if (x) { add('Java', x.v, `${d.path}:${x.line} (${k})`); break; }
  }
  const rel = /<artifactId>\s*maven-compiler-plugin\s*<\/artifactId>[\s\S]{0,600}?<(release|source)>\s*([^<]+?)\s*<\/\1>/.exec(noComments);
  if (rel) add('Java', val(rel[2]), `${d.path}:${lineOf(t, rel.index)} (maven-compiler-plugin ${rel[1]})`);
  const sbv = tag(noComments, 'spring-boot.version');
  if (sbv) add('Spring Boot', sbv.v, `${d.path}:${sbv.line} (spring-boot.version)`);
  const bom = /<artifactId>\s*spring-boot-dependencies\s*<\/artifactId>\s*<version>\s*([^<]+?)\s*<\/version>/.exec(noComments);
  if (bom) add('Spring Boot', val(bom[1]), `${d.path}:${lineOf(t, bom.index)} (spring-boot-dependencies)`);
  const depBlock = /<dependencies>([\s\S]*?)<\/dependencies>/g;
  let m: RegExpExecArray | null;
  while ((m = depBlock.exec(noComments))) {
    for (const dm of m[1].matchAll(/<dependency>([\s\S]*?)<\/dependency>/g)) {
      const art = /<artifactId>\s*([^<]+?)\s*<\/artifactId>/.exec(dm[1]);
      const ver = /<version>\s*([^<]+?)\s*<\/version>/.exec(dm[1]);
      const sc = /<scope>\s*(test|provided)\s*<\/scope>/.exec(dm[1]);
      if (art && !sc && deps.length < 18) deps.push(`${art[1]}${ver && !ver[1].startsWith('${') ? ' ' + ver[1] : ''}`);
    }
  }
  add('빌드', 'Maven', d.path);
}

function gradle(d: CardDoc, add: (k: string, v: string, src: string) => void, deps: string[]) {
  const t = d.text;
  const boot = /id\s*\(?\s*['"]org\.springframework\.boot['"]\s*\)?\s*version\s*['"]([^'"]+)['"]/.exec(t) || /spring-boot-gradle-plugin:([\d.]+[\w.-]*)/.exec(t);
  if (boot) add('Spring Boot', boot[1], `${d.path}:${lineOf(t, boot.index)}`);
  const jv = /languageVersion\s*(?:=|\.set\()\s*JavaLanguageVersion\.of\(\s*(\d+)\s*\)/.exec(t) || /sourceCompatibility\s*=\s*(?:JavaVersion\.VERSION_)?['"]?([\d._]+)['"]?/.exec(t) || /jvmTarget\s*=\s*['"]?([\d.]+)/.exec(t);
  if (jv) add('Java', jv[1].replace(/_/g, '.'), `${d.path}:${lineOf(t, jv.index)}`);
  for (const m of t.matchAll(/^\s*(implementation|api|compileOnly|runtimeOnly)\s*\(?\s*['"]([^'"]+)['"]/gm)) {
    if (deps.length < 18) deps.push(m[2].split(':').slice(1).join(' ') || m[2]);
  }
  add('빌드', /\.kts$/.test(d.path) ? 'Gradle (Kotlin DSL)' : 'Gradle', d.path);
}

function node(d: CardDoc, add: (k: string, v: string, src: string) => void, deps: string[]) {
  let j: { name?: string; version?: string; engines?: Record<string, string>; dependencies?: Record<string, string>; devDependencies?: Record<string, string>; scripts?: Record<string, string> };
  try { j = JSON.parse(d.text); } catch { return; }
  add('빌드', 'npm (package.json)', d.path);
  if (j.name) add('산출물', `${j.name}${j.version ? ' ' + j.version : ''}`, d.path);
  if (j.engines?.node) add('Node', j.engines.node, `${d.path} (engines.node)`);
  const all = { ...(j.dependencies ?? {}), ...(j.devDependencies ?? {}) };
  for (const [k, label] of [['next', 'Next.js'], ['react', 'React'], ['vue', 'Vue'], ['@angular/core', 'Angular'], ['svelte', 'Svelte'], ['express', 'Express'], ['@nestjs/core', 'NestJS'], ['typescript', 'TypeScript'], ['vite', 'Vite']] as const) {
    if (all[k]) add(label, all[k], `${d.path} (${k})`);
  }
  for (const [k, v] of Object.entries(j.dependencies ?? {})) if (deps.length < 18) deps.push(`${k} ${v}`);
  if (j.scripts && Object.keys(j.scripts).length) add('npm 스크립트', Object.keys(j.scripts).slice(0, 8).join(', '), `${d.path} (scripts)`);
}

const LANG: Record<string, string> = { java: 'Java', kt: 'Kotlin', ts: 'TypeScript', tsx: 'TypeScript', js: 'JavaScript', jsx: 'JavaScript', py: 'Python', go: 'Go', cs: 'C#', vue: 'Vue', html: 'HTML', jsp: 'JSP', xml: 'XML', sql: 'SQL', css: 'CSS', scss: 'CSS', yml: 'YAML', yaml: 'YAML', properties: 'properties', sh: 'Shell', md: 'Markdown' };

export function projectCard(docs: CardDoc[]): ProjectCard {
  const facts: Record<string, string> = {};
  const srcOf: Record<string, string> = {};
  const sources = new Set<string>();
  const add = (k: string, v: string, src: string) => {
    if (facts[k] !== undefined) return;      // 가장 얕은 빌드 파일 값이 먼저
    facts[k] = v.trim().slice(0, 120);
    srcOf[k] = src;
    sources.add(src.split(/[:( ]/)[0]);
  };
  const deps: string[] = [];
  const builds = docs.filter((d) => /(^|\/)(pom\.xml|build\.gradle(\.kts)?|package\.json)$/.test(d.path) && !d.path.includes('node_modules/')).sort((a, b) => depth(a.path) - depth(b.path));
  for (const d of builds.slice(0, 4)) {
    if (d.path.endsWith('pom.xml')) maven(d, add, deps);
    else if (d.path.endsWith('package.json')) node(d, add, deps);
    else gradle(d, add, deps);
  }
  for (const d of docs) {
    const n = d.path.split('/').pop()!;
    if (n === '.nvmrc') add('Node', d.text.trim().split('\n')[0], d.path);
    if (n === '.java-version') add('Java', d.text.trim().split('\n')[0], d.path);
    if (n === '.tool-versions') for (const m of d.text.matchAll(/^(java|nodejs)\s+(\S+)/gm)) add(m[1] === 'java' ? 'Java' : 'Node', m[2], d.path);
  }
  // 언어·폴더
  const langs: Record<string, number> = {};
  const dirs: Record<string, number> = {};
  for (const d of docs) {
    const ext = d.path.includes('.') ? d.path.split('.').pop()!.toLowerCase() : '';
    if (LANG[ext]) langs[LANG[ext]] = (langs[LANG[ext]] ?? 0) + 1;
    const parts = d.path.split('/');
    if (parts.length > 1) {
      // 소스 폴더는 패키지 깊이까지 한 줄로(src/main/java/com/x/demo) — 그 밖은 맨 위 폴더
      const m = /^(.*?\/(?:java|kotlin|ts|src)\/(?:[^/]+\/){0,3})/.exec(d.path);
      const key = m && /src\//.test(d.path) ? m[1].replace(/\/$/, '') : parts[0];
      dirs[key] = (dirs[key] ?? 0) + 1;
    }
  }
  // 시작 지점
  const entries: string[] = [];
  for (const d of docs) {
    if (entries.length >= 4) break;
    if (/@SpringBootApplication\b/.test(d.text)) entries.push(`${d.path} (@SpringBootApplication)`);
    else if (/\.(java|kt)$/.test(d.path) && /public\s+static\s+void\s+main\s*\(/.test(d.text) && !/\/test\//.test(d.path)) entries.push(`${d.path} (main)`);
    else if (/(^|\/)(app\/layout\.tsx|pages\/_app\.tsx|src\/main\.tsx?|src\/index\.tsx?)$/.test(d.path)) entries.push(d.path);
  }
  // README 첫 머리
  const readme = docs.filter((d) => /(^|\/)readme(\.md|\.txt)?$/i.test(d.path)).sort((a, b) => depth(a.path) - depth(b.path))[0];
  let intro = '';
  if (readme) {
    const lines = readme.text.split('\n').map((l) => l.trim()).filter((l) => l && !/^(!\[|<img|\[!\[|---)/.test(l));
    intro = lines.slice(0, 4).join(' ').replace(/^#+\s*/, '').slice(0, 260);
    sources.add(readme.path);
  }
  const out: string[] = [];
  const order = ['빌드', 'Java', 'Spring Boot', '상위 POM', 'Node', 'Next.js', 'React', 'Vue', 'Angular', 'Svelte', 'Express', 'NestJS', 'TypeScript', 'Vite', '산출물', 'npm 스크립트'];
  for (const k of order) if (facts[k] !== undefined) out.push(`- ${k}: ${facts[k]}  ← ${srcOf[k]}`);
  if (deps.length) out.push(`- 주요 의존성: ${deps.slice(0, 14).join(', ')}${deps.length > 14 ? ' …' : ''}`);
  const lang = Object.entries(langs).sort((a, b) => b[1] - a[1]).slice(0, 5).map(([k, v]) => `${k} ${v}`).join(' · ');
  if (lang) out.push(`- 언어(파일 수): ${lang}`);
  const top = Object.entries(dirs).sort((a, b) => b[1] - a[1]).slice(0, 8).map(([k, v]) => `${k} (${v})`).join(', ');
  if (top) out.push(`- 폴더: ${top}`);
  if (entries.length) out.push(`- 시작 지점: ${entries.join(', ')}`);
  if (intro) out.push(`- README(${readme!.path}): ${intro}`);
  let text = out.join('\n');
  if (text.length > MAX) text = text.slice(0, MAX).replace(/\n[^\n]*$/, '') + '\n- …';
  return { text, facts, sources: [...sources] };
}
