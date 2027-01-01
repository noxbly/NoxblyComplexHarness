#!/usr/bin/env python3
"""
마이그레이션 Spring Boot 4.2 올리기 (2026-12-26, 마이그레이션 7단계) — Boot 3.5 → 4.2.1 (Spring 7.1·Security 7.2·Hibernate 7.4·Jackson 3)

6단계(Boot 3.5) 다음 판. 2026-12-26 Maven Central 기준 최신 공개판 Boot 4.2.1 / Spring Framework 7.1.1(Boot 없는 프로젝트).
근거: Spring Boot 4.0 Migration Guide·4.1/4.2 Release Notes·Spring Security 7 준비 안내·Jackson 3 이전 안내, 그리고
      **실제 jar 비교** — Boot 3.5.16 과 4.2.1 의 공개 jar 를 받아 클래스 이름으로 맞춘 이동 표(migrate-boot4-relocations.json, 1,097개)
      와 javap 로 본 Security 7.2.1 HttpSecurity(람다형 Customizer 메서드만 남고 and()·authorizeRequests() 없음).
글자만 바꾸고 아무것도 실행하지 않는다. 규칙(고를 수 있음):
  b4.version    Boot 3.x → 4.2.1 (parent·BOM·플러그인·Gradle), Spring 6.x 속성 → 7.1.1 — Boot 3 보다 낮으면 아무것도 바꾸지 않음(6단계 먼저)
  b4.starters   이름이 바뀐 스타터(web → webmvc, web-services → webservices, oauth2-* → security-oauth2-*, aop → aspectj,
                batch → batch-jdbc(DB 메타데이터 유지)), 기능별 test 스타터 추가(starter-test 가 있으면 쓰는 스타터의 -test 짝),
                hibernate-jpamodelgen → hibernate-processor, 없어진 CLASSIC 로더·실행 스크립트 설정 지움
  b4.classes    Boot 클래스 이동(jar 비교 표) — import·전체 이름(Java·Kotlin·XML·spring.factories·imports 파일)
  b4.test       @MockBean·@SpyBean → @MockitoBean·@MockitoSpyBean (필드에 붙은 것), TestRestTemplate 쓰면 resttestclient 의존성
  b4.security   Security 7 람다 DSL — http.csrf().disable() → http.csrf(csrf -> csrf.disable()),
                authorizeHttpRequests().…and() → authorizeHttpRequests(auth -> auth.…), 인자 없는 formLogin() 등 → Customizer.withDefaults()
  b4.jackson    Jackson 3 — com.fasterxml.jackson.* → tools.jackson.*(애너테이션 제외), 이름이 바뀐 클래스(JsonProcessingException →
                JacksonException 등), jsr310·jdk8·parameter-names 모듈 의존성 지움(내장), Boot 의 Json* → Jackson*
  b4.jackson2   (선택, 기본 끔) Jackson 3 로 바꾸지 않고 spring-boot-jackson2(사용 중단 예정 대체 모듈)로 버팀 — 켜면 b4.jackson 은 하지 않음
  b4.props      바뀐 설정 이름(spring.jackson.read → json.read, spring.data.mongodb.host → spring.mongodb.host,
                server.forward-headers-strategy → server.request.header.forwarded.strategy 등)

  python migrate-boot4.py source.zip --out outdir [--rules a,b,…]
  python migrate-boot4.py --build-relocations <Boot 3.5 jar 폴더> <Boot 4.2 jar 폴더>   # 이동 표 다시 만들기
결과: outdir/boot4.json, outdir/boot4.zip
"""
import argparse
import difflib
import importlib.util
import json
import os
import re
import sys
import time
import zipfile

sys.dont_write_bytecode = True
ROOT = os.path.dirname(os.path.abspath(__file__))
VERSION = 1
BOOT_TO = "4.2.1"
SPRING_TO = "7.1.1"
RELOC_FILE = os.path.join(ROOT, "migrate-boot4-relocations.json")
MAX_OUT = 2 * 1024 * 1024 * 1024
MAX_DIFF = 60_000
MAX_HITS = 30


def _load(name, file):
    spec = importlib.util.spec_from_file_location(name, os.path.join(ROOT, file))
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


S = _load("migrate_scan", "migrate-scan.py")
F = _load("migrate_fix", "migrate-fix.py")
P = _load("migrate_spring", "migrate-spring.py")
B3 = _load("migrate_boot3", "migrate-boot3.py")
vt, vless = S.vtuple, S.vless

RULES = ["b4.version", "b4.starters", "b4.classes", "b4.removed", "b4.test", "b4.security", "b4.jackson", "b4.jackson2", "b4.props"]
DEFAULT_RULES = [r for r in RULES if r != "b4.jackson2"]
TEXT_EXT = (".java", ".kt", ".groovy", ".xml", ".properties", ".yml", ".yaml", ".gradle", ".kts", ".factories", ".imports", ".jsp")

STARTER_RENAMES = {
    "spring-boot-starter-web": "spring-boot-starter-webmvc",
    "spring-boot-starter-web-services": "spring-boot-starter-webservices",
    "spring-boot-starter-oauth2-authorization-server": "spring-boot-starter-security-oauth2-authorization-server",
    "spring-boot-starter-oauth2-client": "spring-boot-starter-security-oauth2-client",
    "spring-boot-starter-oauth2-resource-server": "spring-boot-starter-security-oauth2-resource-server",
    "spring-boot-starter-aop": "spring-boot-starter-aspectj",
    "spring-boot-starter-batch": "spring-boot-starter-batch-jdbc",
}
PROP_RENAMES = [
    ("spring.jackson.read.", "spring.jackson.json.read."),
    ("spring.jackson.write.", "spring.jackson.json.write."),
    ("spring.dao.exceptiontranslation.enabled", "spring.persistence.exceptiontranslation.enabled"),
    ("spring.session.redis.", "spring.session.data.redis."),
    ("spring.session.mongodb.", "spring.session.data.mongodb."),
    ("management.health.mongo.enabled", "management.health.mongodb.enabled"),
    ("management.metrics.mongo.command.enabled", "management.metrics.mongodb.command.enabled"),
    ("management.metrics.mongo.connectionpool.enabled", "management.metrics.mongodb.connectionpool.enabled"),
    ("server.tomcat.additional-tld-skip-patterns", "server.tomcat.servlet.additional-tld-skip-patterns"),
    ("server.tomcat.redirect-context-root", "server.tomcat.servlet.redirect-context-root"),
    ("server.tomcat.use-relative-redirects", "server.tomcat.servlet.use-relative-redirects"),
] + [(f"spring.data.mongodb.{k}", f"spring.mongodb.{k}") for k in
     ("additional-hosts", "authentication-database", "database", "host", "password", "port", "protocol", "replica-set-name",
      "representation.uuid", "ssl.bundle", "ssl.enabled", "uri", "username")]
# Jackson 3 — 이름이 바뀐 클래스 (옛 전체 이름, 새 전체 이름) — 새 이름은 jackson-databind·core 3.1.9 jar 로 확인
JACKSON_RENAMES = [
    ("com.fasterxml.jackson.core.JsonProcessingException", "tools.jackson.core.JacksonException"),
    ("com.fasterxml.jackson.databind.JsonMappingException", "tools.jackson.databind.DatabindException"),
    ("com.fasterxml.jackson.core.JsonParseException", "tools.jackson.core.exc.StreamReadException"),
    ("com.fasterxml.jackson.core.JsonGenerationException", "tools.jackson.core.exc.StreamWriteException"),
    ("com.fasterxml.jackson.databind.JsonSerializer", "tools.jackson.databind.ValueSerializer"),
    ("com.fasterxml.jackson.databind.JsonDeserializer", "tools.jackson.databind.ValueDeserializer"),
    ("com.fasterxml.jackson.databind.SerializerProvider", "tools.jackson.databind.SerializationContext"),
    ("com.fasterxml.jackson.databind.node.TextNode", "tools.jackson.databind.node.StringNode"),
    ("com.fasterxml.jackson.databind.Module", "tools.jackson.databind.JacksonModule"),
    # Boot 쪽 (4.2.1 jar 로 확인)
    ("org.springframework.boot.jackson.JsonComponent", "org.springframework.boot.jackson.JacksonComponent"),
    ("org.springframework.boot.jackson.JsonMixin", "org.springframework.boot.jackson.JacksonMixin"),
    ("org.springframework.boot.jackson.JsonObjectSerializer", "org.springframework.boot.jackson.ObjectValueSerializer"),
    ("org.springframework.boot.jackson.JsonObjectDeserializer", "org.springframework.boot.jackson.ObjectValueDeserializer"),
    ("org.springframework.boot.autoconfigure.jackson.Jackson2ObjectMapperBuilderCustomizer", "org.springframework.boot.jackson.autoconfigure.JsonMapperBuilderCustomizer"),
]
JACKSON_BUILTIN = ("jackson-datatype-jsr310", "jackson-datatype-jdk8", "jackson-module-parameter-names")
# Jackson 2 객체를 받는 Spring API — 이런 파일은 Jackson 2 로 두고 jackson-databind 2 의존성을 넣음(4.2.1 jar 로 확인: Redis 에 Jackson2·Jackson 판 둘 다 있음)
JACKSON2_SPRING = re.compile(r"\b(GenericJackson2JsonRedisSerializer|Jackson2JsonRedisSerializer|MappingJackson2HttpMessageConverter|Jackson2ObjectMapperBuilder|Jackson2JsonEncoder|Jackson2JsonDecoder|MappingJackson2JsonView|MappingJackson2MessageConverter|Jackson2JsonMessageConverter)\b")
# Spring 7·Jackson 3 에서 없어진 메서드 → 같은 뜻의 대체 (spring-web 7.1.1·jackson-databind 3.1.9 jar 의 javap 로 확인)
REMOVED_METHODS = [
    (r"\bUriComponentsBuilder\.fromHttpUrl\(", "UriComponentsBuilder.fromUriString("),
    (r"\.getStatusCodeValue\(\s*\)", ".getStatusCode().value()"),
    (r"\.getRawStatusCode\(\s*\)", ".getStatusCode().value()"),
]
JSONNODE_METHODS = [(r"\.fields\(\s*\)", ".properties().iterator()"), (r"\.fieldNames\(\s*\)", ".propertyNames().iterator()"), (r"\.elements\(\s*\)", ".values().iterator()")]
# Security 7 람다 안에 남은 하위 비람다 설정 (headers(h -> h.frameOptions().deny()) 등)
_NV = {"frameOptions": "frame", "xssProtection": "xss", "contentTypeOptions": "cto", "cacheControl": "cc", "httpStrictTransportSecurity": "hsts",
       "authorizationEndpoint": "authorization", "redirectionEndpoint": "redirection", "tokenEndpoint": "token", "userInfoEndpoint": "userInfo"}
NESTED_INLINE = [(r"\.(frameOptions|xssProtection|contentTypeOptions|cacheControl|httpStrictTransportSecurity)\(\s*\)\s*\.(deny|sameOrigin|disable)\(\s*\)", lambda m: f".{m.group(1)}({_NV[m.group(1)]} -> {_NV[m.group(1)]}.{m.group(2)}())"),
                 (r"\.(authorizationEndpoint|redirectionEndpoint|tokenEndpoint|userInfoEndpoint)\(\s*\)((?:\s*\.(?!and\b)\w+\([^()]*\))+)(\s*\.and\(\s*\))?", lambda m: f".{m.group(1)}({_NV[m.group(1)]} -> {_NV[m.group(1)]}{m.group(2)})")]
# Boot 3.x 에서 사용 중단돼 4.0 에서 없어진 메서드 (4.2.1 jar 의 javap 로 확인)
BOOT_METHOD_RENAMES = [("RestTemplateBuilder", r"\.setConnectTimeout\((\s*Duration\.)", r".connectTimeout(\1"),
                       ("RestTemplateBuilder", r"\.setReadTimeout\((\s*Duration\.)", r".readTimeout(\1")]
# Security 7 — 인자 없이 부르던 설정 메서드(HttpSecurity) — 7.2.1 에는 Customizer 받는 것만 있음
SEC_OPENERS = {"authorizeHttpRequests": "auth", "csrf": "csrf", "cors": "cors", "formLogin": "form", "httpBasic": "basic", "logout": "logout",
               "sessionManagement": "session", "headers": "headers", "exceptionHandling": "ex", "rememberMe": "remember", "anonymous": "anon",
               "requestCache": "cache", "securityContext": "ctx", "servletApi": "api", "x509": "x509", "jee": "jee", "oauth2Login": "oauth2",
               "oauth2Client": "oauth2", "oauth2ResourceServer": "rs", "saml2Login": "saml2", "portMapper": "ports", "passwordManagement": "pw"}
SEC_NESTED = {"headers": {"frameOptions": "frame", "xssProtection": "xss", "contentTypeOptions": "cto", "cacheControl": "cc",
                          "httpStrictTransportSecurity": "hsts", "referrerPolicy": "referrer", "contentSecurityPolicy": "csp"},
              "sessionManagement": {"sessionFixation": "fixation"}, "oauth2ResourceServer": {"jwt": "jwt", "opaqueToken": "opaque"},
              # 7.2.1 OAuth2LoginConfigurer 는 이 네 가지를 Customizer 로만 받음(javap 확인)
              "oauth2Login": {"authorizationEndpoint": "authorization", "tokenEndpoint": "token", "redirectionEndpoint": "redirection", "userInfoEndpoint": "userInfo"}}
# 인자를 받으며 하위 설정을 여는 것 — maximumSessions(n)…and() → sessionConcurrency(c -> c.maximumSessions(n)…) (ConcurrencyControlConfigurer 에 and() 없음)
SEC_NESTED_ARGS = {"sessionManagement": {"maximumSessions": ("sessionConcurrency", "concurrency")}}
SEC_TERMINAL_TOP = {"disable"}
SEC_TERMINAL_NESTED = {"disable", "sameOrigin", "deny", "migrateSession", "newSession", "none", "changeSessionId"}

DIAG = [
    ("b4.daoauth", "now", "critical", r"new\s+DaoAuthenticationProvider\(\s*\)|\.setUserDetailsService\(", "DaoAuthenticationProvider() — Security 7 은 UserDetailsService 를 받는 생성자만",
     "new DaoAuthenticationProvider(userDetailsService) 로 만들고 setUserDetailsService 호출을 지웁니다."),
    ("b4.authreq", "now", "critical", r"\.authorizeRequests\s*\(", "authorizeRequests — Security 7 에서 없어짐",
     "authorizeHttpRequests(auth -> …) 로 바꿉니다. 문자열 access(\"…\") 는 new WebExpressionAuthorizationManager(\"…\") 로 감싸거나 hasRole 등으로 바꿉니다."),
    ("b4.antmatcher", "now", "critical", r"\b(AntPathRequestMatcher|MvcRequestMatcher)\b", "AntPathRequestMatcher·MvcRequestMatcher — Security 7 에서 없어짐",
     "PathPatternRequestMatcher.withDefaults().matcher(\"/path\") 를 씁니다(org.springframework.security.web.servlet.util.matcher). 패턴 문법이 PathPattern 이라 /**/x 같은 가운데 ** 는 쓸 수 없습니다."),
    ("b4.secleft", "now", "warn", r"\.(?:csrf|cors|formLogin|httpBasic|logout|sessionManagement|headers|exceptionHandling|rememberMe|authorizeHttpRequests)\(\s*\)", "인자 없는 Security 설정 메서드가 남음 — Security 7 은 람다형만",
     "자동으로 바꾸지 못한 형태입니다(and() 없이 이어지거나 주석이 섞임). csrf(csrf -> csrf.disable()) 처럼 람다로, 기본값이면 Customizer.withDefaults() 로 바꿉니다."),
    ("b4.mockbeantype", "now", "warn", r"^\s*@(MockBean|SpyBean)\b[^\n]*\n(?:\s*@[\w.]+(?:\([^)]*\))?\s*\n)*\s*(?:public\s+|abstract\s+|final\s+)*class\b", "클래스에 붙인 @MockBean·@SpyBean — Boot 4 에서 없어짐",
     "@MockitoBean(types = {…}) 를 테스트 클래스에 붙이거나, @MockitoBean 을 붙인 사용자 애너테이션을 만듭니다(@Configuration 안의 목은 넘어가지 않음)."),
    ("b4.mockmvc", "now", "warn", r"\bMockMvc\b", "MockMvc — @SpringBootTest 가 더는 자동으로 만들지 않음",
     "@SpringBootTest 와 함께 쓰면 @AutoConfigureMockMvc(org.springframework.boot.webmvc.test.autoconfigure)를 붙이고 spring-boot-starter-webmvc-test 를 둡니다."),
    ("b4.testresttemplate", "now", "warn", r"\bTestRestTemplate\b", "TestRestTemplate — 자동으로 만들지 않음, 4.2 에서 사용 중단",
     "@AutoConfigureTestRestTemplate(org.springframework.boot.resttestclient.autoconfigure)를 붙이거나, RestTestClient 와 @AutoConfigureRestTestClient 로 옮깁니다."),
    ("b4.objectmapper", "now", "warn", r"\.(registerModule|configure|setSerializationInclusion|enable|disable|setDateFormat|findAndRegisterModules)\s*\(|new\s+ObjectMapper\s*\(", "ObjectMapper 설정 코드 — Jackson 3 의 ObjectMapper 는 바꿀 수 없는(immutable) 객체",
     "JsonMapper.builder()…build() 로 만들고, Boot 설정을 바꾸려면 JsonMapperBuilderCustomizer 빈을 씁니다. JavaTimeModule 등 jsr310·jdk8 모듈은 이제 내장이라 등록을 지웁니다."),
    ("b4.jacksonmod", "now", "warn", r"\bJavaTimeModule\b|\bJdk8Module\b|\bParameterNamesModule\b", "Jackson 2 의 jsr310·jdk8·parameter-names 모듈 — Jackson 3 에 내장",
     "registerModule(new JavaTimeModule()) 같은 등록을 지웁니다(날짜는 이제 기본으로 ISO 문자열 — WRITE_DATES_AS_TIMESTAMPS 기본값 끔)."),
    ("b4.resttemplate", "now", "info", r"\bRestTemplate(Builder)?\b", "RestTemplate — Boot 4.2 에서 자동 설정 사용 중단", "RestClient(RestClient.Builder·RestClientCustomizer)로 옮기는 것을 권장합니다. 지금 당장 동작은 합니다."),
    ("b4.undertow", "now", "critical", r"spring-boot-starter-undertow|io\.undertow\b", "Undertow — Boot 4 에서 빠짐(Servlet 6.1)", "Tomcat 이나 Jetty 로 바꿉니다."),
    ("b4.versionless", "now", "critical", r"<artifactId>\s*(spring-retry|rest-assured|spring-authorization-server)\s*</artifactId>(?![^<]*<version>)", "Boot 가 버전을 더는 관리하지 않는 의존성",
     "Spring Retry·REST Assured 는 <version> 을 직접 적어야 빌드됩니다. Spring Authorization Server 는 Spring Security 에 들어가 spring-security.version 을 씁니다."),
    ("b4.listenable", "now", "critical", r"\bListenableFuture\b", "ListenableFuture — Spring 7 에서 없어짐", "CompletableFuture 로 바꿉니다."),
    ("b4.pathmatch", "now", "warn", r"spring\.mvc\.pathmatch\.matching-strategy|AntPathMatcher|setPathMatcher\s*\(", "PathMatcher(AntPathMatcher) 경로 매칭 — Spring 7 에서 사용 중단",
     "PathPattern(기본)으로 옮깁니다. spring.mvc.pathmatch.matching-strategy 는 4.2 에서 사용 중단이고 대신할 설정이 없습니다."),
    ("b4.nullable", "now", "info", r"\borg\.springframework\.lang\.(Nullable|NonNull)\b|\bjavax\.annotation\.(Nonnull|Nullable|CheckForNull)\b", "Spring null 애너테이션 → JSpecify",
     "org.jspecify.annotations.Nullable 을 씁니다(Actuator 엔드포인트의 선택 인자는 반드시)."),
    ("b4.junit4", "now", "info", r"\bSpringRunner\b|SpringJUnit4ClassRunner", "JUnit 4 지원(SpringRunner) — Spring 7 에서 사용 중단",
     "지금은 junit-vintage-engine 으로 돌아갑니다. JUnit Jupiter(@ExtendWith(SpringExtension.class), @SpringBootTest 만으로 충분)로 옮기는 것을 권장합니다."),
    ("b4.forwarded", "now", "warn", r"server\.forward-headers-strategy", "server.forward-headers-strategy — 4.2 에서 사용 중단",
     "server.request.header.forwarded.strategy 로 바꿉니다(native → web-server). 둘 다 적으면 기동에 실패하고, X-Forwarded-Prefix 는 이제 기본으로 무시합니다."),
    ("b4.war", "now", "info", r"<packaging>\s*war\s*</packaging>", "WAR 배포 — 외부 Tomcat 은 11 이상(Servlet 6.1)", "Jakarta EE 11(Servlet 6.1)이라 Tomcat 10.1 에는 배포할 수 없습니다. spring-boot-starter-tomcat 은 spring-boot-starter-tomcat-runtime 으로 바꿉니다."),
]


# ── 이동 표 만들기 ──────────────────────────────────────────────────────
def build_relocations(d35, d42):
    import collections

    def classes(d):
        out = collections.defaultdict(set)
        for j in os.listdir(d):
            if not j.endswith(".jar"):
                continue
            for n in zipfile.ZipFile(os.path.join(d, j)).namelist():
                if n.endswith(".class") and "$" not in n and not n.startswith(("META-INF", "BOOT-INF")) and not n.endswith(("package-info.class", "module-info.class")):
                    fq = n[:-6].replace("/", ".")
                    out[fq.rsplit(".", 1)[1]].add(fq)
        return out
    a, b = classes(d35), classes(d42)
    moved, removed = {}, []
    for simple, olds in a.items():
        for old in olds:
            news = b.get(simple, set())
            if old in news:
                continue
            if len(news) == 1:
                moved[old] = next(iter(news))
            elif not news:
                removed.append(old)
            else:
                tail = old.rsplit(".", 2)[-2]
                c = [x for x in news if x.rsplit(".", 2)[-2] == tail]
                if len(c) == 1:
                    moved[old] = c[0]
    cur = json.load(open(RELOC_FILE, encoding="utf-8")) if os.path.exists(RELOC_FILE) else {}
    cur.update({"moved": {k: v for k, v in sorted(moved.items()) if ".jackson2." not in v},
                "jackson2": {k: v for k, v in sorted(moved.items()) if ".jackson2." in v}, "removed": sorted(removed)})
    json.dump(cur, open(RELOC_FILE, "w", encoding="utf-8"), indent=0, ensure_ascii=False)
    print(f"moved={len(cur['moved'])} jackson2={len(cur['jackson2'])} removed={len(removed)}")


# ── Security 7 람다 DSL ─────────────────────────────────────────────────
def skip_string(t, i):
    q = t[i]
    if t.startswith('"""', i):
        j = t.find('"""', i + 3)
        return len(t) if j < 0 else j + 3
    i += 1
    while i < len(t) and t[i] != q:
        i += 2 if t[i] == "\\" else 1
    return i + 1


def match_paren(t, i):
    """t[i] == '(' 일 때 짝 ')' 다음 위치. 실패하면 -1"""
    depth = 0
    while i < len(t):
        c = t[i]
        if c in "\"'":
            i = skip_string(t, i)
            continue
        if t.startswith("//", i):
            j = t.find("\n", i)
            i = len(t) if j < 0 else j
            continue
        if t.startswith("/*", i):
            j = t.find("*/", i + 2)
            i = len(t) if j < 0 else j + 2
            continue
        if c in "({[":
            depth += 1
        elif c in ")}]":
            depth -= 1
            if depth == 0:
                return i + 1
        i += 1
    return -1


def parse_chain(t, start, var):
    """t[start:] 이 'var.a(..).b(..)…;' 일 때 ([(이름, 인자)], 끝 위치(';' 포함)) — 모르는 형태면 None"""
    i = start + len(var)
    calls = []
    lead_rx = re.compile(r"((?:\s|//[^\n]*|/\*.*?\*/)*)\.\s*([A-Za-z_]\w*)\s*\(", re.S)
    while True:
        m = lead_rx.match(t, i)
        if not m:
            break
        open_i = m.end() - 1
        close = match_paren(t, open_i)
        if close < 0:
            return None
        calls.append((m.group(2), t[open_i + 1:close - 1], m.group(1)))   # (이름, 인자, 앞의 공백·주석)
        i = close
    m = re.compile(r"\s*;").match(t, i)
    if not m or not calls:
        return None
    return calls, m.end()


def render(calls):
    return "".join(f"{(c[2] if len(c) > 2 else '')}.{c[0]}({c[1]})" for c in calls)


def _is_and(c):
    return c[0] == "and" and not c[1].strip()


def _lead(c):
    return c[2] if len(c) > 2 else ""


def _collect(calls, j, nested, nested_args, terminals):
    """opener 다음부터 그 opener 의 and()(같은 깊이)까지 — 하위 opener 의 and() 는 건너뜀. (내용, 다음 위치, 지운 and() 주석)"""
    inner, depth, carry = [], 0, ""
    while j < len(calls):
        c = calls[j]
        if _is_and(c):
            if depth == 0:
                if "//" in _lead(c) or "/*" in _lead(c):
                    carry = _lead(c).rstrip()
                return inner, j + 1, carry
            depth -= 1
            inner.append(c)
            j += 1
            continue
        if (nested and c[0] in nested and not c[1].strip()) or (nested_args and c[0] in nested_args):
            depth += 1
        elif depth > 0 and c[0] in SEC_TERMINAL_NESTED and not c[1].strip():
            depth -= 1
        inner.append(c)
        j += 1
        if depth == 0 and c[0] in terminals:
            break
    return inner, j, carry


def group(calls, openers, terminals, top, args_openers=None):
    """인자 없는 opener 부터 그 and()·종결 메서드까지를 람다로 묶음(하위 설정도). 모르는 형태면 None"""
    out, i, used_defaults, carry = [], 0, False, ""
    while i < len(calls):
        c = calls[i]
        name, args, lead = c[0], c[1], _lead(c)
        if _is_and(c):
            return None   # 짝 없는 and()
        if name in openers and not args.strip():
            nested = SEC_NESTED.get(name) if top else None
            nested_args = SEC_NESTED_ARGS.get(name) if top else None
            inner, j, cr = _collect(calls, i + 1, nested, nested_args, terminals)
            if nested or nested_args:
                g = group(inner, nested or {}, SEC_TERMINAL_NESTED, False, nested_args or {})
                if g is None:
                    return None
                inner, d2 = g
                used_defaults = used_defaults or d2
            var = openers[name]
            if not inner:
                out.append((name, "Customizer.withDefaults()", carry + lead))
                used_defaults = True
            else:
                out.append((name, f"{var} -> {var}{render(inner)}", carry + lead))
            carry, i = cr, j
        elif args_openers and name in args_openers:
            wrapper, var = args_openers[name]
            j, inner = i + 1, [(name, args, "")]
            while j < len(calls) and not _is_and(calls[j]):
                inner.append(calls[j])
                j += 1
            if j < len(calls):
                j += 1
            out.append((wrapper, f"{var} -> {var}{render(inner)}", carry + lead))
            carry, i = "", j
        else:
            out.append((name, args, carry + lead))
            carry = ""
            i += 1
    return out, used_defaults


def removed_methods(text):
    n = 0
    for rx, to in REMOVED_METHODS:
        text, c = re.subn(rx, to, text)
        n += c
    if "JsonNode" in text and "tools.jackson" in text:
        for rx, to in JSONNODE_METHODS:
            text, c = re.subn(rx, to, text)
            n += c
    # Jackson 3 직렬화기: serialize·deserialize 는 JacksonException(unchecked)만 던짐 — throws IOException 이 있으면 재정의 오류
    if re.search(r"\b(StdSerializer|StdDeserializer|ValueSerializer|ValueDeserializer|StdScalarSerializer|StdScalarDeserializer)\b", text) and "tools.jackson" in text:
        text, c = re.subn(r"(\b(?:serialize|deserialize|serializeWithType|deserializeWithType)\s*\([^)]*\))\s*throws\s+[\w.,\s]+?(?=\s*\{)", r"\1", text)
        n += c
    return text, n


def security7_prep(text):
    """Security 7 에서 없어진 것 — authorizeRequests·문자열 access·antMatchers, DaoAuthenticationProvider() (7.2.1 jar 로 확인)"""
    k = 0
    for rx, fn in NESTED_INLINE:
        text, c = re.subn(rx, fn, text)
        k += c
    if re.search(r"\.authorizeRequests\s*\(", text):
        def acc(m):
            return f".access(new WebExpressionAuthorizationManager({m.group(1)}))"
        text, c = re.subn(r"\.access\(\s*(\"(?:[^\"\\]|\\.)*\")\s*\)", acc, text)
        if c:
            text = B3.add_import(text, "org.springframework.security.web.access.expression.WebExpressionAuthorizationManager")
            k += c
        text, c = re.subn(r"\.authorizeRequests\s*\(", ".authorizeHttpRequests(", text)
        k += c
    text, c = B3.security_matcher_chain(text)
    k += c
    text, c = re.subn(r"\.(antMatchers|mvcMatchers)\s*\(", ".requestMatchers(", text)
    k += c
    # new DaoAuthenticationProvider(); v.setUserDetailsService(x); → new DaoAuthenticationProvider(x);
    for m in list(re.finditer(r"\b(\w+)\s*=\s*new\s+DaoAuthenticationProvider\(\s*\)\s*;", text))[::-1]:
        var = m.group(1)
        sm = re.compile(rf"^[ \t]*{re.escape(var)}\.setUserDetailsService\(\s*([^;]+?)\s*\)\s*;[ \t]*\r?\n", re.M).search(text, m.end(), m.end() + 800)
        if sm:
            arg = sm.group(1)
            text = text[:sm.start()] + text[sm.end():]
            text = text[:m.start()] + f"{var} = new DaoAuthenticationProvider({arg});" + text[m.end():]
            k += 1
    return text, k


def security_lambda(text):
    """HttpSecurity 변수로 시작하는 문장의 비람다 DSL → 람다. (새 글, 바꾼 수, 남은 수)"""
    text, k0 = security7_prep(text)
    vars_ = set(re.findall(r"\bHttpSecurity\s+(\w+)\s*[,)]", text))
    k, used = k0, False
    for var in vars_:
        pos = 0
        while True:
            m = re.compile(rf"(?<![\w.]){re.escape(var)}(?=\s*\.)").search(text, pos)
            if not m:
                break
            pc = parse_chain(text, m.start(), var)
            if not pc:
                pos = m.end()
                continue
            calls, end = pc
            if not any(c[0] in SEC_OPENERS and not c[1].strip() for c in calls):
                pos = end
                continue
            g = group(calls, SEC_OPENERS, SEC_TERMINAL_TOP, True)
            if g is None:
                pos = end
                continue
            new_calls, d = g
            used = used or d
            rep = f"{var}{render(new_calls)};"
            text = text[:m.start()] + rep + text[end:]
            pos = m.start() + len(rep)
            k += 1
    if used:
        text = B3.add_import(text, "org.springframework.security.config.Customizer")
    return text, k


# ── 그 밖의 변환 ─────────────────────────────────────────────────────────
def relocate(text, moved, used=None):
    n = 0

    def rep(m):
        nonlocal n
        fq = m.group(0)
        if fq in moved:
            n += 1
            if used is not None:
                used.add(moved[fq])
            return moved[fq]
        return fq
    text = re.sub(r"\borg\.springframework\.boot\.[\w.]*[A-Z]\w*", rep, text)
    return text, n


def module_starter(fqn, starters):
    """org.springframework.boot.<모듈>… 클래스가 들어 있는 모듈의 스타터 (예: …restclient.RestTemplateBuilder → spring-boot-starter-restclient)"""
    parts = fqn.split(".")[3:-1]
    for j in range(len(parts), 0, -1):
        seg = "-".join(parts[:j])
        if f"spring-boot-starter-{seg}" in starters:
            return f"spring-boot-starter-{seg}"
    return None


MAPPER_BUILDER = {"registerModule": "addModule", "findAndRegisterModules": "findAndAddModules",
                  "enable": "enable", "disable": "disable", "configure": "configure"}


def mapper_chain(text):
    n, out, pos = 0, [], 0
    for m in re.finditer(r"\bnew\s+(?:com\.fasterxml\.jackson\.databind\.|tools\.jackson\.databind\.)?ObjectMapper\(\s*\)(?=\s*\.)", text):
        if m.start() < pos:
            continue
        i, calls = m.end(), []
        while True:
            mm = re.match(r"\s*\.\s*(\w+)\s*\(", text[i:])
            if not mm or mm.group(1) not in MAPPER_BUILDER:
                break
            end = B3.paren_end(text, i + mm.end() - 1)
            if end < 0:
                break
            calls.append((MAPPER_BUILDER[mm.group(1)], text[i + mm.end():end - 1]))
            i = end
        if not calls:
            continue
        out.append(text[pos:m.start()] + "JsonMapper.builder()" + "".join(f".{a}({b})" for a, b in calls) + ".build()")
        pos = i
        n += 1
    if not n:
        return text, 0
    text = "".join(out) + text[pos:]
    return B3.add_import(text, "tools.jackson.databind.json.JsonMapper"), n


def jackson3(text):
    n = 0
    # jsr310 은 Jackson 3 에서 databind 안(tools.jackson.databind.ext.javatime — 3.1.9 jar 로 확인), 모듈 등록은 필요 없음
    text, c = re.subn(r"\bcom\.fasterxml\.jackson\.datatype\.jsr310\.(ser|deser)\.", r"tools.jackson.databind.ext.javatime.\1.", text)
    n += c
    for mod in ("JavaTimeModule", "Jdk8Module", "ParameterNamesModule"):
        text, c = re.subn(rf"^[ \t]*[\w.()]+\.registerModule\(\s*new\s+{mod}\(\s*\)\s*\)\s*;[ \t]*\r?\n", "", text, flags=re.M)
        n += c
        text, c = re.subn(rf"\s*\.(?:addModule|registerModule)\(\s*new\s+{mod}\(\s*\)\s*\)", "", text)
        n += c
        if not re.search(rf"\b{mod}\b(?!;)", re.sub(r"^\s*import\s+[^;]+;", "", text, flags=re.M)):
            text, c = re.subn(rf"^[ \t]*import\s+com\.fasterxml\.jackson\.[\w.]+\.{mod}\s*;[ \t]*\r?\n", "", text, flags=re.M)
            n += c
    # 날짜 관련 기능 켜기·끄기는 Jackson 3 에서 DateTimeFeature 로 옮김(3.1.9 jar 로 확인)
    text, c = re.subn(r"\b(?:com\.fasterxml\.jackson\.databind\.|tools\.jackson\.databind\.)?(?:SerializationFeature|DeserializationFeature)\.(WRITE_DATES_AS_TIMESTAMPS|WRITE_DATE_KEYS_AS_TIMESTAMPS|WRITE_DATES_WITH_ZONE_ID|WRITE_DURATIONS_AS_TIMESTAMPS|WRITE_DATE_TIMESTAMPS_AS_NANOSECONDS|ADJUST_DATES_TO_CONTEXT_TIME_ZONE|READ_DATE_TIMESTAMPS_AS_NANOSECONDS)\b", r"DateTimeFeature.\1", text)
    if c:
        n += c
        text = B3.add_import(text, "tools.jackson.databind.cfg.DateTimeFeature")
    # ObjectMapper 는 Jackson 3 에서 바꿀 수 없음: new ObjectMapper().설정…  → JsonMapper.builder().설정….build()
    text, c = mapper_chain(text)
    n += c
    for old, new in JACKSON_RENAMES:
        if old in text:
            os_, ns = old.rsplit(".", 1)[1], new.rsplit(".", 1)[1]
            text, c = re.subn(rf"\b{re.escape(old)}\b", new, text)
            n += c
            if os_ != ns:
                text, c = re.subn(rf"(?<![\w.]){os_}\b", ns, text)
                n += c
    text, c = re.subn(r"\bcom\.fasterxml\.jackson\.(?!annotation\b)", "tools.jackson.", text)
    return text, n + c


def mockbean(text):
    n = 0
    for old, new in (("MockBean", "MockitoBean"), ("SpyBean", "MockitoSpyBean")):
        # 클래스에 붙은 것은 그대로 두고(진단), 필드·매개변수에 붙은 것만
        def rep(m):
            nonlocal n
            after = text[m.end(): m.end() + 400]
            if re.match(r"(?:\s*\([^)]*\))?(?:\s*@[\w.]+(?:\([^)]*\))?)*\s*(?:public\s+|abstract\s+|final\s+)*class\b", after):
                return m.group(0)
            n += 1
            return "@" + new
        text = re.sub(rf"@{old}\b", rep, text)
        if re.search(rf"@{new}\b", text):
            text = re.sub(rf"^(\s*import\s+)org\.springframework\.boot\.test\.mock\.mockito\.{old}\s*;", rf"\1org.springframework.test.context.bean.override.mockito.{new};", text, flags=re.M)
    return text, n


def pom_rules(text, rules, is_boot, has_tests_using):
    counts = {}

    def c(r, k=1):
        counts[r] = counts.get(r, 0) + k
    if "b4.version" in rules:
        text, k, props = P.set_version_in_blocks(text, lambda g, a: g == "org.springframework.boot", BOOT_TO, (4, 2, 1))
        c("b4.version", k)
        text, k = P.set_props(text, props | {"spring-boot.version", "spring.boot.version", "springboot.version"}, BOOT_TO, (4, 2, 1))
        c("b4.version", k)
        text, k, props = P.set_version_in_blocks(text, lambda g, a: g == "org.springframework" and a in P.FRAMEWORK_ARTIFACTS, SPRING_TO, (7, 1, 1))
        c("b4.version", k)
        text, k = P.set_props(text, set(P.SPRING_PROPS) | props, SPRING_TO, (7, 1, 1))
        c("b4.version", k)
    if "b4.starters" in rules and is_boot:
        for old, new in STARTER_RENAMES.items():
            text, k = B3.swap_dep(text, ("org.springframework.boot", old), ("org.springframework.boot", new, None), True)
            c("b4.starters", k)
        text, k = B3.swap_dep(text, ("org.hibernate", "hibernate-jpamodelgen"), ("org.hibernate.orm", "hibernate-processor", None), True)
        c("b4.starters", k)
        text, k = B3.swap_dep(text, ("org.hibernate.orm", "hibernate-jpamodelgen"), ("org.hibernate.orm", "hibernate-processor", None), True)
        c("b4.starters", k)
        text, k = re.subn(r"[ \t]*<loaderImplementation>\s*CLASSIC\s*</loaderImplementation>[ \t]*\r?\n?", "", text)
        c("b4.starters", k)
        text, k = re.subn(r"[ \t]*<executable>\s*true\s*</executable>[ \t]*\r?\n?", "", text)
        c("b4.starters", k)
        if re.search(r"<artifactId>\s*spring-boot-starter-test\s*</artifactId>", text):
            tests = set(RELOC.get("testStarters", []))
            mains = re.findall(r"<artifactId>\s*(spring-boot-starter-[\w-]+?)\s*</artifactId>", text)
            for a in sorted(set(mains)):
                if a.endswith("-test") or f"{a}-test" not in tests:
                    continue
                text, ok = P.add_dep(text, "org.springframework.boot", f"{a}-test", None, "test", "Boot 4 기능별 테스트 스타터")
                c("b4.starters", 1 if ok else 0)
    if "b4.test" in rules and is_boot and "TestRestTemplate" in has_tests_using:
        for a in ("spring-boot-resttestclient", "spring-boot-restclient"):
            text, ok = P.add_dep(text, "org.springframework.boot", a, None, "test", "TestRestTemplate 용(Boot 4)")
            c("b4.test", 1 if ok else 0)
    if "b4.jackson2" in rules and is_boot and "jackson" in has_tests_using:
        text, ok = P.add_dep(text, "org.springframework.boot", "spring-boot-jackson2", None, None, "Jackson 2 로 버티기(사용 중단 예정 — Jackson 3 로 옮길 때까지)")
        c("b4.jackson2", 1 if ok else 0)
    elif "b4.jackson" in rules and "keep-jackson2" not in has_tests_using:
        def jdep(m):
            body = m.group(0)
            a = re.search(r"<artifactId>\s*([^<]+?)\s*</artifactId>", body)
            g = re.search(r"<groupId>\s*([^<]+?)\s*</groupId>", body)
            if not a or not g or not g.group(1).startswith("com.fasterxml.jackson"):
                return body
            if a.group(1) in JACKSON_BUILTIN:
                c("b4.jackson")
                return ""
            if g.group(1) == "com.fasterxml.jackson.core" and a.group(1) == "jackson-annotations":
                return body
            c("b4.jackson")
            body = body.replace(g.group(1), g.group(1).replace("com.fasterxml.jackson", "tools.jackson"), 1)
            if is_boot:
                body = re.sub(r"[ \t]*<version>\s*[^<]*</version>[ \t]*\r?\n?", "", body)
            return body
        text = re.sub(r"[ \t]*<dependency>.*?</dependency>[ \t]*\r?\n?", jdep, text, flags=re.S)
    return text, counts


def run(src, out, rules):
    t0 = time.time()
    os.makedirs(out, exist_ok=True)
    if "b4.jackson2" in rules:
        rules = set(rules) - {"b4.jackson"}
    entries, total = [], 0
    for name, size, read in S.members(src):
        sn = F.safe_name(name)
        if not sn or any(p in S.SKIP_DIRS for p in sn.split("/")[:-1]):
            continue
        total += size
        if total > MAX_OUT:
            raise SystemExit("압축을 푼 크기가 너무 큽니다(2GB 초과).")
        entries.append((sn, read(-1)))
    texts = {}
    for n, data in entries:
        if len(data) <= S.MAX_TEXT and n.lower().endswith(TEXT_EXT):
            t, enc = S.decode(data)
            if enc != "unknown":
                texts[n] = (t, enc)
    poms = [n for n in texts if n.lower().rsplit("/", 1)[-1] == "pom.xml"]
    gradles = [n for n in texts if n.lower().rsplit("/", 1)[-1] in ("build.gradle", "build.gradle.kts")]
    allbuild = "\n".join(texts[n][0] for n in poms + gradles)
    m = re.search(r"<parent>.*?<artifactId>\s*spring-boot-starter-parent\s*</artifactId>.*?<version>\s*([^<]+?)\s*</version>.*?</parent>", allbuild, re.S) \
        or re.search(r"<artifactId>\s*spring-boot-dependencies\s*</artifactId>\s*<version>\s*([^<$]+?)\s*</version>", allbuild) \
        or re.search(r"id\s*\(?\s*['\"]org\.springframework\.boot['\"]\s*\)?\s*version\s*['\"]([^'\"]+)['\"]", allbuild) \
        or re.search(r"springBootVersion\s*=\s*['\"]([^'\"]+)['\"]", allbuild)
    boot_from = m.group(1) if m else None
    is_boot = boot_from is not None or "spring-boot" in allbuild
    spring_from = None
    for p in P.SPRING_PROPS:
        mm = re.search(rf"<{re.escape(p)}>\s*([^<$]+?)\s*</{re.escape(p)}>", allbuild)
        if mm:
            spring_from = mm.group(1)
            break
    blocked = None
    if is_boot and boot_from and vless(vt(boot_from), (3, 0)):
        blocked = {"t": "Spring Boot {v} 입니다 — 먼저 6단계 'Boot 3.5 올리기' 결과를 입력으로 고르세요(아무것도 바꾸지 않았습니다).", "v": {"v": boot_from}}
    elif not is_boot and spring_from and vless(vt(spring_from), (6, 0)):
        blocked = {"t": "Spring {v} 입니다 — 먼저 6단계 'Boot 3.5 올리기'(Spring 6.2)를 거치세요(아무것도 바꾸지 않았습니다).", "v": {"v": spring_from}}
    pre = None
    if is_boot and boot_from and not blocked and vless(vt(boot_from), (3, 5)):
        pre = {"t": "Spring Boot {v} 입니다 — 공식 안내는 3.5 를 거쳐 4 로 올리는 것입니다(3.x 에서 사용 중단된 API 는 4.0 에서 없어짐).", "v": {"v": boot_from}}
    if blocked:
        rules = set()
    alltext = "\n".join(t for t, _ in texts.values())
    uses = set()
    if "TestRestTemplate" in alltext:
        uses.add("TestRestTemplate")
    if "com.fasterxml.jackson" in alltext:
        uses.add("jackson")
    moved = RELOC.get("moved", {})
    if "b4.jackson2" in rules:
        moved = {**moved, **RELOC.get("jackson2", {})}
    counts = {r: 0 for r in RULES}
    notes, new_texts = {}, {}
    used_main, used_test = set(), set()
    keep2 = {n for n, (t, _) in texts.items() if n.endswith((".java", ".kt")) and "com.fasterxml.jackson" in t and JACKSON2_SPRING.search(t)}
    if "b4.jackson" in rules and keep2:
        uses.add("keep-jackson2")
        if any("jackson.datatype.jsr310" in texts[n][0] for n in keep2):
            uses.add("keep-jsr310")
    for n, (text, enc) in texts.items():
        cur = text
        low = n.lower()
        base = low.rsplit("/", 1)[-1]
        if base == "pom.xml":
            cur, c = pom_rules(cur, rules, is_boot, uses)
            for r, k in c.items():
                counts[r] += k
        elif base in ("build.gradle", "build.gradle.kts") and "b4.version" in rules:
            def r1(mm, to=BOOT_TO, lim=(4, 2, 1)):
                if vless(vt(mm.group(2)), lim):
                    counts["b4.version"] += 1
                    return mm.group(1) + to + mm.group(3)
                return mm.group(0)
            cur = re.sub(r"(id\s*\(?\s*['\"]org\.springframework\.boot['\"]\s*\)?\s*version\s*['\"])([^'\"]+)(['\"])", r1, cur)
            cur = re.sub(r"(springBootVersion\s*=\s*['\"])([^'\"]+)(['\"])", r1, cur)
            if "b4.starters" in rules:
                for old, new in STARTER_RENAMES.items():
                    cur, k = re.subn(rf"(['\"])org\.springframework\.boot:{re.escape(old)}(['\"])", rf"\1org.springframework.boot:{new}\2", cur)
                    counts["b4.starters"] += k
        if "b4.classes" in rules and low.endswith((".java", ".kt", ".groovy", ".xml", ".factories", ".imports")) and base != "pom.xml":
            cur, k = relocate(cur, moved, used_test if "/src/test/" in f"/{n}" else used_main)
            counts["b4.classes"] += k
            for cls, rx, to in BOOT_METHOD_RENAMES:
                if cls in cur:
                    cur, k = re.subn(rx, to, cur)
                    counts["b4.classes"] += k
        if low.endswith((".java", ".kt", ".groovy")):
            if "b4.test" in rules and re.search(r"@(MockBean|SpyBean)\b", cur):
                cur, k = mockbean(cur)
                counts["b4.test"] += k
            if "b4.security" in rules and ("HttpSecurity" in cur or "DaoAuthenticationProvider" in cur):
                cur, k = security_lambda(cur)
                counts["b4.security"] += k
            if "b4.removed" in rules:
                cur, k = removed_methods(cur)
                counts["b4.removed"] += k
            if "b4.jackson" in rules and n in keep2:
                notes.setdefault(n, []).append({"t": "Jackson 2 객체를 받는 Spring API({c})를 써서 이 파일은 Jackson 2 그대로 두고 jackson-databind 2 의존성을 넣었습니다 — 옮길 때는 Jackson 3 판(예: GenericJacksonJsonRedisSerializer)으로.", "v": {"c": JACKSON2_SPRING.search(cur).group(1)}})
            elif "b4.jackson" in rules and ("com.fasterxml.jackson" in cur or "org.springframework.boot.jackson" in cur or "Jackson2ObjectMapperBuilderCustomizer" in cur):
                cur, k = jackson3(cur)
                counts["b4.jackson"] += k
                if "b4.removed" in rules:
                    cur, k = removed_methods(cur)
                    counts["b4.removed"] += k
        if "b4.props" in rules and is_boot and base.startswith("application") and base.endswith(".properties"):
            nl = F.nl_of(cur)
            lines = cur.split(nl)
            for i, line in enumerate(lines):
                st = line.lstrip()
                if st.startswith(("#", "!")):
                    continue
                for old, new in PROP_RENAMES:
                    if st.startswith(old) and (old.endswith(".") or re.match(rf"{re.escape(old)}\s*[=:\s]", st)):
                        lines[i] = line.replace(old, new, 1)
                        counts["b4.props"] += 1
                        break
            cur = nl.join(lines)
        if cur != text:
            new_texts[n] = cur

    # 이동한 클래스가 든 모듈의 스타터(Boot 4 는 모듈로 나뉨 — 예: RestTemplateBuilder 는 spring-boot-restclient), Flyway·Liquibase 스타터, Jackson 2 유지
    if is_boot and not blocked and poms:
        root_pom = sorted(poms, key=lambda x: (x.count("/"), len(x)))[0]
        cur = new_texts.get(root_pom, texts[root_pom][0])
        starters = set(RELOC.get("starters", []))
        if "b4.starters" in rules:
            want = {}
            for fq in sorted(used_main):
                st = module_starter(fq, starters)
                if st and not st.endswith("-test"):
                    want.setdefault(st, None)
            for fq in sorted(used_test):
                st = module_starter(fq, starters)
                if st and st not in want:
                    want.setdefault(st, "test")
            for st, scope in want.items():
                if st in ("spring-boot-starter",) or re.search(rf"<artifactId>\s*{re.escape(st)}\s*</artifactId>", cur):
                    continue
                cur, ok = P.add_dep(cur, "org.springframework.boot", st, None, scope, "Boot 4 모듈 — 이 모듈의 클래스를 씀")
                counts["b4.starters"] += 1 if ok else 0
            for lib, st in (("flyway-core", "spring-boot-starter-flyway"), ("liquibase-core", "spring-boot-starter-liquibase")):
                if re.search(rf"<artifactId>\s*{lib}\s*</artifactId>", cur) and not re.search(rf"<artifactId>\s*{st}\s*</artifactId>", cur):
                    cur, ok = P.add_dep(cur, "org.springframework.boot", st, None, None, "Boot 4 는 스타터가 있어야 자동 설정됨")
                    counts["b4.starters"] += 1 if ok else 0
        if "keep-jackson2" in uses:
            for g, a2 in (("com.fasterxml.jackson.core", "jackson-databind"),) + ((("com.fasterxml.jackson.datatype", "jackson-datatype-jsr310"),) if "keep-jsr310" in uses else ()):
                cur, ok = P.add_dep(cur, g, a2, None, None, "Jackson 2 를 쓰는 파일이 있어 유지(버전은 Boot 가 관리)")
                counts["b4.jackson"] += 1 if ok else 0
        if cur != texts[root_pom][0]:
            new_texts[root_pom] = cur

    findings = []
    for did, target, sev, rx, title, advice in DIAG:
        crx = re.compile(rx, re.M)
        hits, cnt = [], 0
        for n, (text, enc) in texts.items():
            t2 = new_texts.get(n, text)
            if did in ("b4.objectmapper", "b4.jacksonmod") and "jackson" not in t2.lower():
                continue
            if did == "b4.resttemplate" and not n.endswith((".java", ".kt")):
                continue
            for mm in crx.finditer(t2):
                cnt += 1
                if len(hits) < MAX_HITS:
                    ln = t2[: mm.start()].count("\n") + 1
                    lines = t2.splitlines()
                    hits.append({"file": n, "line": ln, "text": lines[ln - 1].strip()[:200] if ln - 1 < len(lines) else ""})
        if cnt:
            findings.append({"id": did, "target": target, "severity": sev, "title": title, "advice": advice, "count": cnt, "hits": hits})

    files = []
    with zipfile.ZipFile(os.path.join(out, "boot4.zip.tmp"), "w", zipfile.ZIP_DEFLATED) as z:
        for n, data in entries:
            z.writestr(n, F.encode_like(new_texts[n], texts[n][1], False) if n in new_texts else data)
    os.replace(os.path.join(out, "boot4.zip.tmp"), os.path.join(out, "boot4.zip"))
    for n in sorted(new_texts):
        d = "".join(difflib.unified_diff(texts[n][0].splitlines(keepends=True), new_texts[n].splitlines(keepends=True), f"a/{n}", f"b/{n}", n=2))
        if len(d) > MAX_DIFF:
            d = d[:MAX_DIFF] + "\n… (너무 길어 줄임)\n"
        files.append({"file": n, "diff": d, "notes": notes.get(n, [])})
    project = {"kind": "boot" if is_boot else ("spring" if spring_from else "none"), "bootFrom": boot_from, "springFrom": spring_from,
               "to": {"boot": BOOT_TO if is_boot else None, "spring": SPRING_TO}, "blocked": blocked, "pre": pre}
    res = {"version": VERSION, "createdAt": time.strftime("%Y-%m-%dT%H:%M:%S"), "project": project,
           "rules": [{"id": r, "on": r in rules, "count": counts[r]} for r in RULES], "files": files, "findings": findings,
           "summary": {"files": len(new_texts), "edits": sum(counts.values()), "now": len(findings), "boot4": 0},
           "seconds": round(time.time() - t0, 2)}
    p = os.path.join(out, "boot4.json")
    with open(p + ".tmp", "w", encoding="utf-8") as f:
        json.dump(res, f, ensure_ascii=False, indent=1)
    os.replace(p + ".tmp", p)
    s = res["summary"]
    print(f"MIGRATE_BOOT4 kind={project['kind']} boot={boot_from} blocked={bool(blocked)} files={s['files']} edits={s['edits']} now={s['now']} seconds={res['seconds']}")
    return 0


RELOC = json.load(open(RELOC_FILE, encoding="utf-8")) if os.path.exists(RELOC_FILE) else {}


def main():
    for st in (sys.stdout, sys.stderr):
        try:
            st.reconfigure(encoding="utf-8")
        except (AttributeError, ValueError):
            pass
    ap = argparse.ArgumentParser(description="마이그레이션 Spring Boot 4.2 올리기 (4.2.1·Spring 7.1.1·Jackson 3)")
    ap.add_argument("archive", nargs="?")
    ap.add_argument("--out")
    ap.add_argument("--rules", default=",".join(DEFAULT_RULES))
    ap.add_argument("--build-relocations", nargs=2, metavar=("JARS_3_5", "JARS_4_2"))
    a = ap.parse_args()
    if a.build_relocations:
        build_relocations(*a.build_relocations)
        return 0
    if not a.archive or not a.out:
        ap.error("압축 파일과 --out 이 필요합니다")
    return run(a.archive, a.out, {r for r in a.rules.split(",") if r in RULES})


if __name__ == "__main__":
    sys.exit(main())
