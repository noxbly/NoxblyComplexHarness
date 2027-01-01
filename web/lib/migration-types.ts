/** 마이그레이션 진단 보고서 형식 (migrate-scan.py 출력, 2026-12-26) — 화면·API 가 같이 씀(파일 접근 없음) */

export type Severity = 'critical' | 'warn' | 'info';
export const SEVERITIES: Severity[] = ['critical', 'warn', 'info'];
export const SEV_LABEL: Record<Severity, string> = { critical: '🚨 바로 고칠 것', warn: '⚠️ 확인 필요', info: '참고' };
export const SEV_HINT: Record<Severity, string> = {
  critical: '그대로 두면 빌드·기동이 실패합니다',
  warn: '동작이 바뀌거나 환경에 따라 실패합니다',
  info: '당장 문제는 없지만 알아 둘 것',
};
export const TARGET_LABEL: Record<string, string> = { jdk21: 'JDK 1.8 → 21', linux: 'Unix → Linux', boot3: 'Spring Boot 3' };

export interface Hit { file: string; line: number; text: string }
export interface Finding {
  id: string;
  target: string;
  severity: Severity;
  category: string;
  title: string;
  /** 버전이 들어간 제목의 틀(번역용) — t(titleTpl, vars) */
  titleTpl?: string;
  vars?: Record<string, string>;
  advice: string;
  note: string | null;
  count: number;
  fileCount: number;
  hits: Hit[];
}
export interface MigrationReport {
  version: number;
  targets: string[];
  scannedAt: string;
  seconds: number;
  truncated: boolean;
  counts: Record<string, number>;
  project: {
    build: string[];
    javaVersion: string[] | null;
    springBoot: string | null;
    spring: string | null;
    gradle?: string;
    buildFiles: string[];
    libs: { name: string; version: string; from: string }[];
    classMajors: Record<string, number>;
  };
  summary: { critical: number; warn: number; info: number; hits: number; files: number };
  findings: Finding[];
  encoding: { ascii: number; 'utf-8': number; 'euc-kr': number; unknown: number; files: { file: string; encoding: string }[] };
  natives: { file: string; arch: string; endian: string; linuxOk: boolean }[];
}

/** 파일 크기 표시 */
export const fmtSize = (n: number) => (n < 1024 * 1024 ? `${Math.max(1, Math.round(n / 1024))}KB` : `${(n / 1024 / 1024).toFixed(1)}MB`);
/** 올릴 수 있는 압축 형식 (서버 lib/migrations.ts 의 MIGRATION_EXT 와 같음) */
export const ARCHIVE_RE = /\.(zip|tar|tar\.gz|tgz)$/i;

/** class 파일 major 버전 → Java 버전 (52 = 8) */
export const javaOfMajor = (m: number) => (m >= 45 ? (m <= 48 ? `1.${m - 44}` : String(m - 44)) : '?');

/** 보고서 → Markdown (받기용, 한국어 원문) */
export function reportMarkdown(name: string, r: MigrationReport): string {
  const L: string[] = [];
  const p = r.project;
  L.push(`# 마이그레이션 진단 보고서 — ${name}`, '');
  L.push(`- 목표: ${r.targets.map((t) => TARGET_LABEL[t] ?? t).join(', ')}`);
  L.push(`- 진단 시각: ${r.scannedAt} (${r.seconds}초, 코드 실행 없이 정적 진단)`);
  L.push(`- 파일: 전체 ${r.counts.files} · 소스 ${r.counts.java} · 스크립트 ${r.counts.script} · 설정 ${r.counts.config} · jar ${r.counts.jar} · 네이티브 ${r.counts.native}`);
  L.push(`- 빌드: ${p.build.join(', ') || '못 찾음'} · 자바 설정 ${p.javaVersion?.join(', ') ?? '-'} · Spring Boot ${p.springBoot ?? '-'} · Spring ${p.spring ?? '-'}`);
  L.push(`- 결과: 바로 고칠 것 ${r.summary.critical} · 확인 필요 ${r.summary.warn} · 참고 ${r.summary.info} (발견 ${r.summary.hits}곳)`);
  if (r.truncated) L.push('- ⚠️ 파일이 너무 많거나 커서 일부만 진단했습니다.');
  L.push('');
  for (const s of SEVERITIES) {
    const fs = r.findings.filter((f) => f.severity === s);
    if (!fs.length) continue;
    L.push(`## ${SEV_LABEL[s]} (${fs.length})`, '');
    for (const f of fs) {
      L.push(`### ${f.title}`, '');
      L.push(`- 분류: ${f.category} · ${TARGET_LABEL[f.target] ?? f.target} · ${f.count}곳 / 파일 ${f.fileCount}개${f.note ? ` · ${f.note}` : ''}`);
      L.push(`- 조치: ${f.advice}`, '');
      for (const h of f.hits.slice(0, 50)) L.push(`  - \`${h.file}${h.line ? `:${h.line}` : ''}\`${h.text ? ` — \`${h.text.replace(/`/g, "'")}\`` : ''}`);
      if (f.hits.length > 50 || f.count > f.hits.length) L.push(`  - … 외 ${f.count - Math.min(50, f.hits.length)}곳`);
      L.push('');
    }
  }
  if (r.natives.length) {
    L.push('## 네이티브 라이브러리', '');
    for (const n of r.natives) L.push(`- \`${n.file}\` — ${n.arch} · ${n.endian}${n.linuxOk ? ' ✅' : ''}`);
    L.push('');
  }
  L.push('---', '정적 진단 결과입니다. 빌드·테스트 확인(JDK 21 컨테이너)은 2단계에서 합니다.');
  return L.join('\n');
}

// ── 2단계: 자동 변환·빌드 확인 (12-26) ───────────────────────────────────

/** 자동 변환 규칙 — migrate-fix.py 의 FIX_RULES 와 같음(covers = 고쳐 주는 진단 항목) */
export const FIX_RULES: { id: string; target: string; covers: string[]; label: string; desc: string }[] = [
  { id: 'fix.java-version', target: 'jdk21', covers: ['build.java'], label: '빌드의 자바 버전을 21 로', desc: 'pom 의 java.version·maven.compiler.source/target·컴파일러 플러그인, Gradle 의 sourceCompatibility·toolchain' },
  { id: 'fix.libs', target: 'jdk21', covers: ['lib.lombok', 'lib.jacoco', 'lib.asm', 'lib.aspectj', 'lib.compiler', 'lib.surefire', 'lib.gradle'], label: '라이브러리·플러그인 버전 올리기', desc: 'Lombok 1.18.36·JaCoCo 0.8.12·ASM 9.7·AspectJ 1.9.22.1·compiler 3.13.0·Surefire 3.2.5·Gradle 8.10.2 (최소 버전보다 낮은 것만)' },
  { id: 'fix.deps', target: 'jdk21', covers: ['jdk.jaxb', 'jdk.jaxws', 'jdk.activation', 'jdk.annotation', 'jdk.nashorn'], label: 'JDK 11 에서 빠진 모듈 의존성 넣기', desc: 'JAXB·JAX-WS·Activation·javax.annotation·Nashorn 을 쓰는 모듈의 빌드 파일에 (이미 있으면 건너뜀)' },
  { id: 'fix.base64', target: 'jdk21', covers: ['jdk.base64'], label: 'sun.misc.BASE64 → java.util.Base64', desc: '76자 줄바꿈이 같은 getMimeEncoder 로 바꿈 — encodeBuffer 등 다른 쓰임은 직접' },
  { id: 'fix.boxctor', target: 'jdk21', covers: ['jdk.boxctor'], label: 'new Integer() → Integer.valueOf()', desc: 'Integer·Long·Short·Byte·Double·Float·Boolean·Character' },
  { id: 'fix.tz', target: 'jdk21', covers: ['jdk.tz'], label: '시간대 "KST"·"ROK" → "Asia/Seoul"', desc: 'TimeZone.getTimeZone("KST") 처럼 상수로 쓴 곳만' },
  { id: 'fix.jvm', target: 'jdk21', covers: ['jvm.removed'], label: '없어진 JVM 옵션 지우기', desc: 'CMS·PermSize·PrintGC* 등은 지우고 -Xloggc 는 -Xlog:gc* 로 (설정·스크립트 파일, 주석 줄 제외)' },
  { id: 'fix.j9', target: 'linux', covers: ['jvm.ibm'], label: 'IBM J9 옵션 → HotSpot', desc: '-Xverbosegclog → -Xlog:gc*, -Xdisableexplicitgc → -XX:+DisableExplicitGC, 나머지 J9 전용 옵션은 지움' },
  { id: 'fix.unixcmd', target: 'linux', covers: ['linux.cmd'], label: 'Unix 전용 명령 바꾸기(일부)', desc: 'nawk → awk, /usr/xpg4/bin·/usr/ucb 경로 빼기, psrinfo | wc -l → nproc (셸 스크립트)' },
  { id: 'fix.utf8', target: 'any', covers: ['enc.euckr', 'build.encoding'], label: 'EUC-KR 파일 → UTF-8', desc: '글자 파일을 UTF-8 로 다시 저장하고 JSP pageEncoding·XML 머리글·빌드의 sourceEncoding 도 UTF-8 로 (DB·연계 파일은 직접)' },
  { id: 'fix.jakarta', target: 'boot3', covers: ['boot3.jakarta'], label: 'javax.* → jakarta.* (Boot 3)', desc: 'servlet·persistence·validation 등 import 를 jakarta 로 — Spring Boot 3·Tomcat 10 으로 올리는 것은 직접' },
];

export interface FixFile { file: string; rules: string[]; edits: number; notes: string[]; encoding: string; diff: string }
export interface FixChanges {
  version: number; createdAt: string; seconds: number; rules: string[];
  perRule: Record<string, { files: number; edits: number }>;
  files: FixFile[]; skipped: { file: string; reason: string }[];
  summary: { files: number; edits: number };
  after: MigrationReport;
}
export interface BuildResult {
  ok: boolean; mode: string; kind: string | null; tool: string | null; root: string | null; phase: string; exitCode: number | null; seconds: number;
  errors: { file: string; line: number; col: number; msg: string }[];
  tests: { run: number; failures: number; errors: number; skipped: number } | null;
  failedTests: { test: string; msg: string }[];
  reason: string | null; hint: string | null; failure?: string | null; withTests: boolean;
}

/** 3단계 남은 오류 고치기 결과 — migrate-repair.py 의 repair.json */
export type RepairFileResult = 'fixed' | 'partial' | 'rolledback' | 'reverted' | 'unchanged' | 'timeout' | 'edited';
export interface RepairRound {
  n: number; model: string; before: number; after: number | null; accepted: boolean; note: string | null; vars?: Record<string, string | number>; seconds: number;
  files: { file: string; errors: number; result: RepairFileResult; seconds: number; call: number; note?: string; vars?: Record<string, string | number>; left?: number; far?: number }[];
}
export interface RepairResult {
  version: number; ok: boolean; compiled: boolean; kind: string; tool: string | null; root: string | null;
  models: string[]; allowCloud: boolean; withTests: boolean; before: number | null; after: number | null;
  rounds: RepairRound[];
  files: { file: string; diff: string; adds: number; dels: number; rounds: (number | string)[]; models: string[]; far: number }[];
  skipped: { file: string; reason: string; vars?: Record<string, string | number>; errors: number }[];
  final: BuildResult | null; reason: string | null; reasonVars?: Record<string, string | number>; seconds: number; calls: number;
  /** 8단계 테스트 실패 고치기 */
  testsBefore?: { failed: number; run: number; ids: string[] } | null; testsAfter?: { failed: number; ids: string[] } | null; testRounds?: RepairRound[];
}
export interface RepairProgress { step: 'prepare' | 'extract' | 'build' | 'model' | 'judge' | 'tests' | 'zip'; round: number; rounds: number; model: string | null; file: string | null; errors: number | null; before: number | null; seconds: number }
export const REPAIR_RESULT_LABEL: Record<RepairFileResult, string> = {
  fixed: '✅ 고침', partial: '⚠️ 일부 고침', rolledback: '되돌림(다시 빌드했더니 나빠짐)', reverted: '되돌림(안전 확인 실패)',
  unchanged: '바꾸지 못함', timeout: '시간 초과', edited: '고침',
};

/** 4단계 Linux 전환 결과 — migrate-linux.py 의 linux.json */
export type Note = { t: string; v: Record<string, string | number> };
export interface LinuxSuggest { line: number; code: string; rule: string; title: string; suggestion: string; vars?: Record<string, string | number>; raw?: boolean }
export interface LinuxResult {
  version: number; createdAt: string; todo: boolean; systemd: boolean;
  summary: { scripts: number; files: number; auto: number; suggest: number; units: number; changed: number };
  autoRules: { id: string; desc: string; count: number }[];
  files: { file: string; shell: string; encoding: string; auto: Record<string, number>; suggest: LinuxSuggest[]; diff: string }[];
  units: { name: string; from: string; path: string; text: string; notes: Note[] }[];
  seconds: number;
}
/** 4단계 인코딩 일괄 변환 결과 — migrate-encoding.py 의 encoding.json */
export interface EncodingResult {
  version: number; createdAt: string; options: { bom: string[]; eol: string; escapeProperties: boolean };
  summary: { files: number; text: number; converted: number; already: number; skipped: number; bom: number; escaped: number; decls: number; renamed: number; eol: number; fixedWidth: number };
  counts: Record<string, number>;
  files: { file: string; from: string; action: 'converted' | 'edited' | 'skipped'; reason?: string; vars?: Record<string, string | number>; notes?: Note[]; sample?: { line: number; text: string } | null; lines?: { line: number; text: string }[] }[];
  runtime: { file: string; line: number; text: string }[];
  seconds: number;
}
export const SOURCE_LABEL: Record<string, string> = { original: '원본', converted: '변환한 결과', spring: 'Spring 판 올린 결과', boot35: 'Boot 3.5 올린 결과', boot4: 'Boot 4.2 올린 결과', repaired: '고친 결과', linux: 'Linux 전환 결과' };

/** 5단계 Spring 판 올리기 — migrate-spring.py 의 RULES 와 같음 (기본: 전부 켬) */
export const SPRING_RULES: { id: string; boot: boolean; label: string; desc: string; off?: boolean }[] = [
  { id: 'spring.version', boot: false, label: 'Spring Framework → 5.3.39', desc: 'pom 속성·직접 버전·spring-framework-bom, Gradle 좌표 (5.3.39 보다 낮은 것만)' },
  { id: 'boot.version', boot: true, label: 'Spring Boot → 2.7.18', desc: 'parent·spring-boot-dependencies·플러그인, Gradle 플러그인·springBootVersion' },
  { id: 'spring.hibernate5', boot: false, label: 'orm.hibernate3·4 → hibernate5, Hibernate → 5.6.15.Final', desc: 'Spring 5 에 hibernate3·4 지원이 없음 — Hibernate 4→5 는 API·동작이 바뀌므로 테스트 필수' },
  { id: 'spring.adapters', boot: false, label: 'WebMvcConfigurerAdapter·HandlerInterceptorAdapter → 인터페이스', desc: 'Spring 6 에서 없어지는 클래스 — super 호출은 어댑터가 하던 그대로(빈 호출은 지우고 preHandle 은 true)' },
  { id: 'spring.mvc31', boot: false, label: 'AnnotationMethodHandlerAdapter·DefaultAnnotationHandlerMapping → RequestMapping…', desc: 'Java·XML 빈 정의 (Spring 3.1 부터 있는 대체 클래스)' },
  { id: 'spring.jdbc', boot: false, label: 'queryForInt·queryForLong → queryForObject', desc: 'Spring 4.2 에서 없어진 메서드 — 결과가 NULL 일 때 동작이 다름(안내)' },
  { id: 'boot.packages', boot: true, label: 'Boot 1.x 에서 옮겨진 클래스 import', desc: 'SpringBootServletInitializer·ErrorController·LocalServerPort·Filter/ServletRegistrationBean' },
  { id: 'boot.props', boot: true, label: '바뀐 설정 이름 (.properties)', desc: 'server.context-path → server.servlet.context-path, spring.http.multipart → spring.servlet.multipart 등 1:1 인 것만' },
  { id: 'boot.vintage', boot: true, label: 'junit-vintage-engine 추가', desc: 'Boot 2.4 가 starter-test 에서 빼서 JUnit 4 테스트가 실행되지 않는 것 방지' },
  { id: 'boot.idgen', boot: true, label: 'use-new-id-generator-mappings=false (Boot 1.x + JPA)', desc: 'Boot 2.0 기본값 변경으로 @GeneratedValue(AUTO) 의 ID 생성 방식이 바뀌는 것 방지' },
  { id: 'boot.migrator', boot: true, label: 'spring-boot-properties-migrator 추가', desc: '기동할 때 바뀐 설정 이름을 로그로 알려 줌 — 확인 후 빼기' },
];
export interface SpringFinding { id: string; target: 'now' | 'boot3' | 'boot4'; severity: Severity; title: string; advice: string; count: number; hits: Hit[] }
export interface SpringResult {
  version: number; createdAt: string;
  project: { kind: 'boot' | 'spring' | 'none'; bootFrom: string | null; springFrom: string | null; to: { boot: string | null; spring: string }; blocked?: Note | null; pre?: Note | null };
  rules: { id: string; label?: string; on: boolean; count: number }[];
  files: { file: string; diff: string; notes: Note[] }[];
  findings: SpringFinding[];
  summary: { files: number; edits: number; now: number; boot3?: number; boot4: number };
  seconds: number;
}

/** 6단계 Boot 3.5 올리기 — migrate-boot3.py 의 RULES 와 같음 (기본: 전부 켬) */
export const BOOT3_RULES: { id: string; boot: boolean; label: string; desc: string; off?: boolean }[] = [
  { id: 'b3.version', boot: false, label: 'Spring Boot → 3.5.16 · Spring → 6.2.19', desc: 'parent·BOM·플러그인·Gradle, Spring 속성 — Boot 2.7 보다 낮으면 아무것도 바꾸지 않음(5단계 먼저)' },
  { id: 'b3.java', boot: false, label: '자바 버전 → 21', desc: 'Boot 3·Spring 6 은 Java 17 이상' },
  { id: 'b3.jakarta', boot: false, label: 'javax.* → jakarta.*', desc: 'Java·JSP·XML·설정의 import·클래스 이름, JSTL taglib → jakarta.tags.*, web.xml·persistence.xml 네임스페이스·판' },
  { id: 'b3.deps', boot: false, label: 'javax 의존성 → jakarta 좌표', desc: 'servlet·validation·persistence·annotation·JAXB·JSTL(+구현체), hibernate-core → org.hibernate.orm, thymeleaf springsecurity5 → 6 (Boot 가 관리하면 버전을 뺌)' },
  { id: 'b3.security', boot: false, label: 'Spring Security 6', desc: 'WebSecurityConfigurerAdapter(configure(HttpSecurity) 하나만) → SecurityFilterChain @Bean, antMatchers → requestMatchers, authorizeRequests → authorizeHttpRequests, @EnableGlobalMethodSecurity → @EnableMethodSecurity' },
  { id: 'b3.adapters', boot: false, label: 'WebMvcConfigurerAdapter·HandlerInterceptorAdapter → 인터페이스', desc: 'Spring 6 에서 없어짐 — super 호출은 어댑터가 하던 그대로(빈 호출은 지우고 preHandle 은 true)' },
  { id: 'b3.boot', boot: true, label: 'Boot 3 변경', desc: '@ConstructorBinding 위치, spring.factories 자동 설정 → AutoConfiguration.imports, spring.redis → spring.data.redis 등 설정 이름' },
  { id: 'b3.dialect', boot: false, label: 'Hibernate 방언 이름 통합', desc: 'MySQL57Dialect·MySQL8Dialect → MySQLDialect, PostgreSQL10Dialect → PostgreSQLDialect 등 (Hibernate 6 은 DB 판을 스스로 앎)' },
];

/** 7단계 Boot 4.2 올리기 — migrate-boot4.py 의 RULES 와 같음 (off: 기본으로 끔) */
export const BOOT4_RULES: { id: string; boot: boolean; label: string; desc: string; off?: boolean }[] = [
  { id: 'b4.version', boot: false, label: 'Spring Boot → 4.2.1 · Spring → 7.1.1', desc: 'parent·BOM·플러그인·Gradle, Spring 속성 — Boot 3 보다 낮으면 아무것도 바꾸지 않음(6단계 먼저)' },
  { id: 'b4.starters', boot: true, label: '스타터 이름·기능별 테스트 스타터', desc: 'web → webmvc, aop → aspectj, oauth2-* → security-oauth2-*, batch → batch-jdbc, starter-test 가 있으면 쓰는 스타터의 -test 짝(webmvc-test·data-jpa-test 등), CLASSIC 로더·실행 스크립트 설정 지움' },
  { id: 'b4.classes', boot: true, label: 'Boot 클래스 이동', desc: 'Boot 3.5.16 과 4.2.1 의 공개 jar 를 비교한 표(1,097개) — @WebMvcTest·@DataJpaTest·@AutoConfigureMockMvc·ErrorController·@EntityScan·자동 설정 클래스 등' },
  { id: 'b4.removed', boot: false, label: 'Spring 7·Jackson 3 에서 없어진 메서드', desc: 'UriComponentsBuilder.fromHttpUrl → fromUriString, getStatusCodeValue()·getRawStatusCode() → getStatusCode().value(), JsonNode.fields() → properties().iterator(), Jackson 직렬화기의 throws IOException 지움 (jar 로 확인한 대체만)' },
  { id: 'b4.test', boot: true, label: '@MockBean·@SpyBean → @MockitoBean·@MockitoSpyBean', desc: '필드에 붙은 것(클래스에 붙은 것은 안내), TestRestTemplate 을 쓰면 spring-boot-resttestclient 의존성' },
  { id: 'b4.security', boot: false, label: 'Spring Security 7 람다 DSL', desc: 'http.csrf().disable() → http.csrf(csrf -> csrf.disable()), …and() 로 이은 설정 → 람다, 인자 없는 formLogin() 등 → Customizer.withDefaults() (7.2 에는 람다형만 있음)' },
  { id: 'b4.jackson', boot: false, label: 'Jackson 3', desc: 'com.fasterxml.jackson.* → tools.jackson.*(애너테이션은 그대로), JsonProcessingException → JacksonException 등 이름 변경, jsr310·jdk8 모듈 의존성 지움(내장), @JsonComponent → @JacksonComponent' },
  { id: 'b4.jackson2', boot: true, off: true, label: 'Jackson 2 로 버티기 (spring-boot-jackson2)', desc: 'Jackson 3 로 바꾸지 않고 사용 중단 예정인 대체 모듈을 넣음 — 켜면 위 Jackson 3 규칙은 하지 않음' },
  { id: 'b4.props', boot: true, label: '바뀐 설정 이름', desc: 'spring.jackson.read → json.read, spring.data.mongodb.host → spring.mongodb.host, spring.session.redis → spring.session.data.redis, server.tomcat.* → server.tomcat.servlet.* 등' },
];
