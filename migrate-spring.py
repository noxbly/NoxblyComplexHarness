#!/usr/bin/env python3
"""
마이그레이션 Spring·Spring Boot 판 올리기 (2026-12-26, 마이그레이션 5단계)

사용자 결정(12-26): 자동 변환 목표는 javax 를 그대로 쓰는 마지막 판 — Spring Framework 5.3.39 · Spring Boot 2.7.18
(둘 다 JDK 21 호환: Boot 2.7.18 공식 문서 "Java 8 ~ 21", Spring 5.3.x 는 5.3.26 부터 JDK 8~21).
두 판 모두 공개 지원이 끝났으므로 Boot 3.5·4.x 로 갈 때 걸리는 곳은 '다음 판 진단'으로만 보여 준다.

글자만 바꾸고 아무것도 실행하지 않는다. 규칙(고를 수 있음):
  spring.version   Spring Framework 3.x·4.x·5.0~5.2 → 5.3.39 (pom 속성·직접 버전·spring-framework-bom, Gradle 좌표)
  boot.version     Spring Boot 1.x·2.0~2.6 → 2.7.18 (parent·BOM·플러그인, Gradle 플러그인·springBootVersion)
  spring.hibernate5 orm.hibernate3·4 → orm.hibernate5 (Spring 5 에서 빠짐) + Hibernate 3·4 → 5.6.15.Final
  spring.adapters  WebMvcConfigurerAdapter·HandlerInterceptorAdapter → 인터페이스 (super 호출은 어댑터가 하던 그대로: 빈 호출은 지우고 preHandle 은 true)
  spring.mvc31     AnnotationMethodHandlerAdapter·DefaultAnnotationHandlerMapping → RequestMapping… (Spring 3.1 부터 있는 대체)
  spring.jdbc      JdbcTemplate.queryForInt·queryForLong → queryForObject(…, Integer/Long.class) (Spring 4.2 에서 빠짐)
  boot.packages    Boot 1.x 에서 옮겨진 클래스 import (SpringBootServletInitializer·ErrorController·LocalServerPort·등록 빈)
  boot.props       바뀐 설정 이름(.properties): server.context-path → server.servlet.context-path 등
  boot.vintage     JUnit 4 테스트가 있으면 junit-vintage-engine 추가 (Boot 2.4 가 starter-test 에서 뺌)
  boot.idgen       Boot 1.x + JPA 면 spring.jpa.hibernate.use-new-id-generator-mappings=false (2.0 기본값 변경으로 ID 생성 방식이 바뀌는 것 방지)
  boot.migrator    spring-boot-properties-migrator(runtime) 추가 — 실행 때 바뀐 설정 이름을 로그로 알려 줌(확인 후 빼기)

  python migrate-spring.py source.zip --out outdir [--rules a,b,…]

결과: outdir/spring.json, outdir/spring.zip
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
SPRING_TO = "5.3.39"
BOOT_TO = "2.7.18"
HIBERNATE_TO = "5.6.15.Final"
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
vt, vless = S.vtuple, S.vless

RULES = {
    "spring.version": "Spring Framework → 5.3.39",
    "boot.version": "Spring Boot → 2.7.18",
    "spring.hibernate5": "orm.hibernate3·4 → hibernate5, Hibernate → 5.6.15.Final",
    "spring.adapters": "WebMvcConfigurerAdapter·HandlerInterceptorAdapter → 인터페이스",
    "spring.mvc31": "AnnotationMethodHandlerAdapter·DefaultAnnotationHandlerMapping → RequestMapping…",
    "spring.jdbc": "queryForInt·queryForLong → queryForObject",
    "boot.packages": "Boot 1.x 에서 옮겨진 클래스 import",
    "boot.props": "바뀐 설정 이름 (.properties)",
    "boot.vintage": "junit-vintage-engine 추가 (JUnit 4 테스트)",
    "boot.idgen": "use-new-id-generator-mappings=false (Boot 1.x + JPA)",
    "boot.migrator": "spring-boot-properties-migrator 추가",
}
FRAMEWORK_ARTIFACTS = {"spring-core", "spring-beans", "spring-context", "spring-context-support", "spring-aop", "spring-aspects",
                       "spring-expression", "spring-jdbc", "spring-jms", "spring-messaging", "spring-orm", "spring-oxm", "spring-tx",
                       "spring-web", "spring-webmvc", "spring-webflux", "spring-websocket", "spring-test", "spring-instrument",
                       "spring-jcl", "spring-framework-bom", "spring-webmvc-portlet"}
SPRING_PROPS = ("spring.version", "spring.framework.version", "springframework.version", "org.springframework.version", "spring-framework.version", "springVersion")
BOOT_MOVED = [
    ("org.springframework.boot.web.support.SpringBootServletInitializer", "org.springframework.boot.web.servlet.support.SpringBootServletInitializer"),
    ("org.springframework.boot.context.web.SpringBootServletInitializer", "org.springframework.boot.web.servlet.support.SpringBootServletInitializer"),
    ("org.springframework.boot.context.embedded.FilterRegistrationBean", "org.springframework.boot.web.servlet.FilterRegistrationBean"),
    ("org.springframework.boot.context.embedded.ServletRegistrationBean", "org.springframework.boot.web.servlet.ServletRegistrationBean"),
    ("org.springframework.boot.context.embedded.ServletListenerRegistrationBean", "org.springframework.boot.web.servlet.ServletListenerRegistrationBean"),
    ("org.springframework.boot.autoconfigure.web.ErrorController", "org.springframework.boot.web.servlet.error.ErrorController"),
    ("org.springframework.boot.autoconfigure.web.ErrorAttributes", "org.springframework.boot.web.servlet.error.ErrorAttributes"),
    ("org.springframework.boot.context.embedded.LocalServerPort", "org.springframework.boot.web.server.LocalServerPort"),
]
PROP_RENAMES = [   # (옛 이름 앞부분, 새 이름 앞부분) — 1:1 인 것만
    ("server.context-path", "server.servlet.context-path"),
    ("server.servlet-path", "spring.mvc.servlet.path"),
    ("server.session.", "server.servlet.session."),
    ("spring.http.multipart.", "spring.servlet.multipart."),
    ("spring.http.encoding.", "server.servlet.encoding."),
    ("management.port", "management.server.port"),
    ("management.address", "management.server.address"),
    ("spring.resources.", "spring.web.resources."),
    ("spring.datasource.initialization-mode", "spring.sql.init.mode"),
    ("spring.datasource.schema", "spring.sql.init.schema-locations"),
    ("spring.datasource.data", "spring.sql.init.data-locations"),
    ("spring.datasource.continue-on-error", "spring.sql.init.continue-on-error"),
    ("spring.datasource.separator", "spring.sql.init.separator"),
    ("spring.datasource.sql-script-encoding", "spring.sql.init.encoding"),
]

# ── 진단 (바꾸지 않음) — target: now(5.3·2.7 에서도 직접) · boot3(3.5 로 갈 때) · boot4(4.x 로 갈 때)
DIAG = [
    ("now.removed", "now", "critical", r"org\.springframework\.(web\.portlet|ui\.velocity|web\.servlet\.view\.velocity|orm\.jdo|cache\.guava|web\.servlet\.view\.tiles2|oxm\.xmlbeans|web\.servlet\.view\.jasperreports)\b",
     "Spring 5 에서 없어진 기능(Portlet·Velocity·JDO·Guava 캐시·Tiles 2·XMLBeans·JasperReports 뷰)",
     "대체 기술로 바꿔야 합니다: Velocity → Thymeleaf·FreeMarker, Guava 캐시 → Caffeine, Tiles 2 → Tiles 3, JasperReports 뷰 → 직접 JasperReports API 호출, Portlet → 일반 Spring MVC."),
    ("now.log4j1", "now", "warn", r"Log4jConfigListener|Log4jConfigurer|log4jConfigLocation",
     "Spring 의 log4j 1.x 설정 지원(Log4jConfigListener 등)",
     "log4j 1.x 는 지원이 끝났고 Spring 5 에서 이 지원 클래스를 쓸 수 없습니다. Logback 이나 Log4j 2 로 옮기고 web.xml 의 리스너를 지웁니다."),
    ("now.security", "now", "warn", r"<artifactId>\s*spring-security-[\w-]+\s*</artifactId>\s*<version>\s*[34]\.|spring-security-[\w-]+:[34]\.\d",
     "Spring Security 3·4 — Spring 5.3 과 함께 쓰려면 5.x 로",
     "Security 5 는 비밀번호에 {bcrypt} 같은 접두어를 요구(DelegatingPasswordEncoder)하는 등 동작이 바뀝니다. 기존 비밀번호 해시 형식을 확인한 뒤 올리세요(Boot 2.7 이면 Boot 가 맞춰 줌)."),
    ("now.errorpath", "now", "warn", r"\bString\s+getErrorPath\s*\(",
     "ErrorController.getErrorPath() — Boot 2.5 에서 없어짐",
     "@Override 가 붙어 있으면 컴파일 오류입니다. 메서드를 지우고 server.error.path 설정을 씁니다."),
    ("now.circular", "now", "info", r"@Autowired|<bean\s",
     "Boot 2.6 부터 빈 순환 참조가 기본 금지",
     "기동할 때 'The dependencies of some of the beans form a cycle' 오류가 나면 구조를 고치거나 임시로 spring.main.allow-circular-references=true 를 씁니다."),
    ("now.springfox", "now", "warn", r"springfox|@EnableSwagger2",
     "Springfox(Swagger 2) — Boot 2.6 경로 매칭 변경과 충돌",
     "Boot 2.6 부터 경로 매칭 기본값이 PathPatternParser 라 Springfox 가 기동에 실패합니다. springdoc-openapi 로 옮기거나 임시로 spring.mvc.pathmatch.matching-strategy=ant-path-matcher 를 씁니다."),
    ("boot3.javax", "boot3", "critical", r"\bjavax\.(servlet|persistence|validation|transaction(?!\.xa)|annotation\.(PostConstruct|PreDestroy|Resource)|mail|ws\.rs|websocket|el|jms)\b",
     "javax.* → jakarta.* (Boot 3·Spring 6)", "자동 변환의 'javax → jakarta' 규칙(Boot 3 진단을 고른 경우)으로 import 를 바꾸고, 같은 javax 를 쓰는 라이브러리도 jakarta 판으로 올립니다."),
    ("boot3.wsca", "boot3", "critical", r"\bWebSecurityConfigurerAdapter\b",
     "WebSecurityConfigurerAdapter — Spring Security 6 에서 없어짐", "SecurityFilterChain 을 돌려주는 @Bean 메서드로 바꿉니다."),
    ("boot3.matchers", "boot3", "critical", r"\.(antMatchers|mvcMatchers|regexMatchers)\s*\(|\.authorizeRequests\s*\(",
     "antMatchers·mvcMatchers·authorizeRequests — Security 6 에서 없어지거나 바뀜", "requestMatchers(…) 와 authorizeHttpRequests(…) 로 바꿉니다."),
    ("boot3.adapters", "boot3", "critical", r"\b(WebMvcConfigurerAdapter|HandlerInterceptorAdapter)\b",
     "WebMvcConfigurerAdapter·HandlerInterceptorAdapter — Spring 6 에서 없어짐", "이번 단계의 'spring.adapters' 규칙으로 인터페이스로 바꿉니다."),
    ("boot3.redis", "boot3", "warn", r"^\s*spring\.redis\.", "spring.redis.* → spring.data.redis.* (Boot 3)", "설정 이름 앞부분을 바꿉니다."),
    ("boot3.factories", "boot3", "critical", r"org\.springframework\.boot\.autoconfigure\.EnableAutoConfiguration\s*=",
     "spring.factories 의 자동 설정 등록 — Boot 3 에서 읽지 않음", "META-INF/spring/org.springframework.boot.autoconfigure.AutoConfiguration.imports 파일에 한 줄씩 옮깁니다."),
    ("boot3.hibernate", "boot3", "warn", r"@TypeDef\b|@Type\s*\(\s*type\s*=|\bcreateCriteria\s*\(|org\.hibernate\.Criteria\b",
     "Hibernate 5 전용 API(@TypeDef·@Type(type=)·Criteria) — Hibernate 6 에서 바뀌거나 없어짐", "@JdbcTypeCode·AttributeConverter, JPA Criteria 로 바꿉니다."),
    ("boot3.httpclient4", "boot3", "warn", r"\borg\.apache\.http\.(client|impl)\b", "Apache HttpClient 4 — Boot 3 의 RestTemplate 은 HttpClient 5", "org.apache.httpcomponents.client5 로 바꿉니다(패키지 org.apache.hc.client5)."),
    ("boot3.trailing", "boot3", "info", r"@(Request|Get|Post|Put|Delete|Patch)Mapping\b",
     "끝 슬래시 매칭 꺼짐 (Spring 6)", "/users/ 처럼 끝에 / 를 붙인 요청이 더 이상 /users 와 맞지 않습니다. 필요한 경로는 둘 다 적습니다."),
    ("boot4.jackson", "boot4", "warn", r"\bcom\.fasterxml\.jackson\.(databind|core)\b",
     "Jackson 2 → Jackson 3 (Boot 4, 패키지 tools.jackson)", "Boot 4 는 Jackson 3 을 씁니다(애너테이션 com.fasterxml.jackson.annotation 은 그대로). 옮기는 동안은 spring-boot-jackson2 모듈로 버틸 수 있습니다."),
    ("boot4.testslice", "boot4", "info", r"@(WebMvcTest|DataJpaTest|WebFluxTest|JsonTest|RestClientTest|WebClientTest|JdbcTest)\b",
     "테스트 조각 애너테이션 — Boot 4 는 기능별 test 스타터 필요", "Boot 4 는 스타터가 모듈로 나뉘어 @WebMvcTest 등을 쓰려면 해당 spring-boot-starter-*-test 를 추가해야 합니다."),
    ("boot4.undertow", "boot4", "critical", r"spring-boot-starter-undertow|io\.undertow\b", "Undertow — Boot 4 에서 빠짐(Servlet 6.1 기준)", "Tomcat 이나 Jetty 로 바꿉니다."),
]


def add_dep(text, g, a, v=None, scope=None, comment=""):
    """pom 에 의존성 하나 (이미 있으면 그대로). dependencyManagement·plugin·profile 안은 피함"""
    if re.search(rf"<artifactId>\s*{re.escape(a)}\s*</artifactId>", text):
        return text, False
    nl = F.nl_of(text)
    avoid = F.block_spans(text, "dependencyManagement") + F.block_spans(text, "plugin") + F.block_spans(text, "profile")
    target = next((m for m in re.finditer(r"<dependencies>", text) if not any(s <= m.start() < e for s, e in avoid)), None)
    if not target:
        return text, False
    sib = re.match(r"[ \t]*\r?\n([ \t]*)<", text[target.end():])
    ind = sib.group(1) if sib else "    "
    body = f"{nl}{ind}<!-- NCH 마이그레이션: {comment} -->{nl}{ind}<dependency>{nl}{ind}  <groupId>{g}</groupId>{nl}{ind}  <artifactId>{a}</artifactId>"
    if v:
        body += f"{nl}{ind}  <version>{v}</version>"
    if scope:
        body += f"{nl}{ind}  <scope>{scope}</scope>"
    body += f"{nl}{ind}</dependency>"
    return text[:target.end()] + body + text[target.end():], True


def set_version_in_blocks(text, pred, to, older_than):
    """<dependency>·<plugin>·<parent> 안에서 pred(groupId, artifactId) 가 참이고 버전이 older_than 보다 낮으면 to 로.
    ${속성} 이면 속성 이름을 돌려줌"""
    n, props = 0, set()

    def blk(m):
        nonlocal n
        body = m.group(0)
        g = re.search(r"<groupId>\s*([^<]+?)\s*</groupId>", body)
        a = re.search(r"<artifactId>\s*([^<]+?)\s*</artifactId>", body)
        v = re.search(r"(<version>\s*)([^<]+?)(\s*</version>)", body)
        if not a or not v or not pred(g.group(1) if g else "", a.group(1)):
            return body
        pm = re.fullmatch(r"\$\{([\w.\-]+)\}", v.group(2))
        if pm:
            props.add(pm.group(1))
            return body
        if vless(vt(v.group(2)), older_than):
            n += 1
            return body[:v.start(2)] + to + body[v.end(2):]
        return body
    text = re.sub(r"<(dependency|plugin|parent)>.*?</\1>", blk, text, flags=re.S)
    return text, n, props


def set_props(text, names, to, older_than):
    n = 0
    for p in names:
        def rep(m):
            nonlocal n
            if vless(vt(m.group(2)), older_than):
                n += 1
                return m.group(1) + to + m.group(3)
            return m.group(0)
        text = re.sub(rf"(<{re.escape(p)}>\s*)([^<$]+?)(\s*</{re.escape(p)}>)", rep, text)
    return text, n


# 어댑터의 메서드는 비어 있거나 정해진 값만 돌려주므로 super 호출을 그 값으로 정확히 바꿀 수 있음
ADAPTER_SUPER = {
    "HandlerInterceptorAdapter": {"preHandle": "true", "postHandle": None, "afterCompletion": None, "afterConcurrentHandlingStarted": None},
    "WebMvcConfigurerAdapter": {"getValidator": "null", "getMessageCodesResolver": "null"},  # 나머지(void)는 문장을 지움
}


def convert_adapters(text):
    """WebMvcConfigurerAdapter·HandlerInterceptorAdapter → 인터페이스. (새 글, 바꾼 수, 안내)"""
    k, why = 0, []
    for old, new, old_fqn, new_fqn in (
            ("WebMvcConfigurerAdapter", "WebMvcConfigurer", "org.springframework.web.servlet.config.annotation.WebMvcConfigurerAdapter", "org.springframework.web.servlet.config.annotation.WebMvcConfigurer"),
            ("HandlerInterceptorAdapter", "HandlerInterceptor", "org.springframework.web.servlet.handler.HandlerInterceptorAdapter", "org.springframework.web.servlet.HandlerInterceptor")):
        if not re.search(rf"\bextends\s+{old}\b", text):
            continue
        vals = ADAPTER_SUPER[old]
        unknown = [m.group(1) for m in re.finditer(r"\bsuper\.(\w+)\s*\(", text) if m.group(1) not in vals and old == "HandlerInterceptorAdapter"]
        if unknown:
            why.append({"t": "{c} 를 상속하는데 알 수 없는 super.{m}() 호출이 있어 바꾸지 않았습니다.", "v": {"c": old, "m": unknown[0]}})
            continue
        args = r"\((?:[^()]|\([^()]*\))*\)"
        # 문장 전체가 super 호출이면(값을 쓰지 않음) 지움 — 줄 맨 앞이면 줄째, '{'·';' 뒤면 그 문장만
        text = re.sub(rf"(^|[{{;])([ \t]*)super\.\w+\s*{args}\s*;[ \t]*(\r?\n)?", lambda m: "" if m.group(1) == "" else m.group(1) + m.group(2) + (m.group(3) or ""), text, flags=re.M)
        # 값으로 쓰는 super 호출(return super.preHandle(…) 등) → 어댑터가 돌려주던 값
        text = re.sub(rf"\bsuper\.(\w+)\s*{args}", lambda m: vals.get(m.group(1)) or m.group(0), text)
        text = re.sub(rf"\bextends\s+{old}\b", f"implements {new}", text)
        text = re.sub(rf"^(\s*import\s+){re.escape(old_fqn)}\s*;", rf"\1{new_fqn};", text, flags=re.M)
        k += 1
    return text, k, why


def run(src, out, rules):
    t0 = time.time()
    os.makedirs(out, exist_ok=True)
    entries = []
    total = 0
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
        low = n.lower()
        if len(data) <= S.MAX_TEXT and (low.endswith((".java", ".xml", ".properties", ".yml", ".yaml", ".gradle", ".kts", ".factories")) or low.endswith("pom.xml")):
            t, enc = S.decode(data)
            if enc != "unknown":
                texts[n] = (t, enc)
    poms = [n for n in texts if n.lower().rsplit("/", 1)[-1] == "pom.xml"]
    gradles = [n for n in texts if n.lower().rsplit("/", 1)[-1] in ("build.gradle", "build.gradle.kts")]
    allbuild = "\n".join(texts[n][0] for n in poms + gradles)
    # 지금 판
    boot_from = None
    m = re.search(r"<parent>.*?<artifactId>\s*spring-boot-starter-parent\s*</artifactId>.*?<version>\s*([^<]+?)\s*</version>.*?</parent>", allbuild, re.S) \
        or re.search(r"<artifactId>\s*spring-boot-dependencies\s*</artifactId>\s*<version>\s*([^<$]+?)\s*</version>", allbuild) \
        or re.search(r"id\s*\(?\s*['\"]org\.springframework\.boot['\"]\s*\)?\s*version\s*['\"]([^'\"]+)['\"]", allbuild) \
        or re.search(r"springBootVersion\s*=\s*['\"]([^'\"]+)['\"]", allbuild)
    if m:
        boot_from = m.group(1)
    spring_from = None
    for p in SPRING_PROPS:
        mm = re.search(rf"<{re.escape(p)}>\s*([^<$]+?)\s*</{re.escape(p)}>", allbuild) or re.search(rf"\b{re.escape(p)}\s*=\s*['\"]([^'\"]+)['\"]", allbuild)
        if mm:
            spring_from = mm.group(1)
            break
    if not spring_from:
        mm = re.search(r"<artifactId>\s*spring-(core|context|webmvc|web|beans)\s*</artifactId>\s*<version>\s*([^<$]+?)\s*</version>", allbuild) \
            or re.search(r"org\.springframework:spring-(core|context|webmvc|web|beans):([\d.]+(?:\.RELEASE)?)", allbuild)
        if mm:
            spring_from = mm.group(2)
    is_boot = boot_from is not None or "spring-boot" in allbuild
    boot1 = bool(boot_from and vless(vt(boot_from), (2, 0)))
    uses_jpa = bool(re.search(r"spring-boot-starter-data-jpa|hibernate-core|hibernate-entitymanager", allbuild))
    has_junit4 = any(n.endswith(".java") and re.search(r"^\s*import\s+org\.junit\.(Test|Before|After|runner)\b", t, re.M) for n, (t, _) in texts.items())
    has_starter_test = "spring-boot-starter-test" in allbuild
    project = {"kind": "boot" if is_boot else ("spring" if spring_from else "none"), "bootFrom": boot_from, "springFrom": spring_from,
               "to": {"boot": BOOT_TO if is_boot else None, "spring": SPRING_TO}, "uses_jpa": uses_jpa, "junit4": has_junit4}

    counts = {r: 0 for r in RULES}
    notes = {}
    new_texts = {}

    def bump(rule, k=1):
        counts[rule] += k

    for n, (text, enc) in texts.items():
        cur = text
        low = n.lower()
        base = low.rsplit("/", 1)[-1]
        if base == "pom.xml":
            if "spring.version" in rules:
                cur, k, props = set_version_in_blocks(cur, lambda g, a: g == "org.springframework" and a in FRAMEWORK_ARTIFACTS, SPRING_TO, (5, 3, 39))
                bump("spring.version", k)
                cur, k = set_props(cur, set(SPRING_PROPS) | props, SPRING_TO, (5, 3, 39))
                bump("spring.version", k)
            if "boot.version" in rules:
                cur, k, props = set_version_in_blocks(cur, lambda g, a: g == "org.springframework.boot", BOOT_TO, (2, 7, 18))
                bump("boot.version", k)
                cur, k = set_props(cur, props | {"spring-boot.version", "spring.boot.version", "springboot.version"}, BOOT_TO, (2, 7, 18))
                bump("boot.version", k)
            if "spring.hibernate5" in rules and re.search(r"orm\.hibernate[34]|<artifactId>\s*hibernate-(core|entitymanager)\s*</artifactId>", allbuild):
                cur, k, props = set_version_in_blocks(cur, lambda g, a: g in ("org.hibernate",) and a in ("hibernate-core", "hibernate-entitymanager", "hibernate-ehcache"), HIBERNATE_TO, (5, 0))
                bump("spring.hibernate5", k)
                cur, k = set_props(cur, props | {"hibernate.version", "hibernate-core.version", "org.hibernate.version"}, HIBERNATE_TO, (5, 0))
                bump("spring.hibernate5", k)
            if is_boot and "boot.vintage" in rules and has_junit4 and has_starter_test:
                cur, ok = add_dep(cur, "org.junit.vintage", "junit-vintage-engine", None, "test", "Boot 2.4 부터 JUnit 4 테스트를 돌리려면 필요")
                if ok:
                    bump("boot.vintage")
            if is_boot and "boot.migrator" in rules and ("<artifactId>spring-boot-starter" in cur.replace(" ", "")):
                cur, ok = add_dep(cur, "org.springframework.boot", "spring-boot-properties-migrator", None, "runtime", "바뀐 설정 이름을 기동 로그로 알려 줌 — 확인 후 빼세요")
                if ok:
                    bump("boot.migrator")
        elif base in ("build.gradle", "build.gradle.kts"):
            if "spring.version" in rules:
                def r1(mm):
                    if vless(vt(mm.group(2)), (5, 3, 39)):
                        bump("spring.version")
                        return mm.group(1) + SPRING_TO + mm.group(3)
                    return mm.group(0)
                cur = re.sub(r"(['\"]org\.springframework:spring-[\w-]+:)([\d.]+(?:\.RELEASE)?)(['\"])", r1, cur)
                for p in SPRING_PROPS:
                    cur = re.sub(rf"(\b{re.escape(p)}\s*=\s*['\"])([^'\"]+)(['\"])", r1, cur)
            if "boot.version" in rules:
                for rx in (r"(id\s*\(?\s*['\"]org\.springframework\.boot['\"]\s*\)?\s*version\s*['\"])([^'\"]+)(['\"])", r"(springBootVersion\s*=\s*['\"])([^'\"]+)(['\"])"):
                    def r2(mm):
                        if vless(vt(mm.group(2)), (2, 7, 18)):
                            bump("boot.version")
                            return mm.group(1) + BOOT_TO + mm.group(3)
                        return mm.group(0)
                    cur = re.sub(rx, r2, cur)
        if n.endswith(".java") or n.endswith(".xml"):
            if "spring.hibernate5" in rules:
                cur, k = re.subn(r"\borg\.springframework\.orm\.hibernate[34]\b", "org.springframework.orm.hibernate5", cur)
                bump("spring.hibernate5", k)
            if "spring.mvc31" in rules:
                cur, k1 = re.subn(r"\borg\.springframework\.web\.servlet\.mvc\.annotation\.AnnotationMethodHandlerAdapter\b", "org.springframework.web.servlet.mvc.method.annotation.RequestMappingHandlerAdapter", cur)
                cur, k2 = re.subn(r"\borg\.springframework\.web\.servlet\.mvc\.annotation\.DefaultAnnotationHandlerMapping\b", "org.springframework.web.servlet.mvc.method.annotation.RequestMappingHandlerMapping", cur)
                cur, k3 = re.subn(r"\bAnnotationMethodHandlerAdapter\b", "RequestMappingHandlerAdapter", cur) if n.endswith(".java") else (cur, 0)
                cur, k4 = re.subn(r"\bDefaultAnnotationHandlerMapping\b", "RequestMappingHandlerMapping", cur) if n.endswith(".java") else (cur, 0)
                bump("spring.mvc31", k1 + k2 + k3 + k4)
        if n.endswith(".java"):
            if "spring.adapters" in rules:
                cur, k, why = convert_adapters(cur)
                bump("spring.adapters", k)
                for w in why:
                    notes.setdefault(n, []).append(w)
            if "spring.jdbc" in rules:
                def jdbc(mm):
                    line_end = cur.find("\n", mm.start())
                    line = cur[mm.start(): line_end if line_end > 0 else None]
                    if "new int[]" in line or "Types." in line:
                        jdbc_notes.add("skip")
                        return mm.group(0)
                    jdbc_notes.add("null")
                    bump("spring.jdbc")
                    typ = "Integer" if mm.group(1) == "Int" else "Long"
                    return f".queryForObject({mm.group(2)}, {typ}.class{mm.group(3)}"
                jdbc_notes = set()
                cur = re.sub(r"\.queryFor(Int|Long)\(\s*(\w+|\"[^\"\n]*\")\s*([,)])", jdbc, cur)
                if "null" in jdbc_notes:
                    notes.setdefault(n, []).append({"t": "queryForInt·queryForLong 은 결과가 NULL 이면 0 이었지만 queryForObject 는 null 을 돌려줍니다 — int·long 으로 받으면 NullPointerException 이 날 수 있으니 확인하세요.", "v": {}})
                if "skip" in jdbc_notes:
                    notes.setdefault(n, []).append({"t": "인자 형식(int[])을 함께 넘기는 queryForInt·queryForLong 은 바꾸지 않았습니다 — queryForObject(sql, args, argTypes, Integer.class) 로 직접 바꾸세요.", "v": {}})
            if "boot.packages" in rules and is_boot:
                for old, new in BOOT_MOVED:
                    cur, k = re.subn(rf"\b{re.escape(old)}\b", new, cur)
                    bump("boot.packages", k)
        if "boot.props" in rules and is_boot and base.startswith("application") and base.endswith(".properties"):
            nl = F.nl_of(cur)
            lines = cur.split(nl)
            for i, line in enumerate(lines):
                st = line.lstrip()
                if st.startswith(("#", "!")):
                    continue
                for old, new in PROP_RENAMES:
                    if st.startswith(old) and (old.endswith(".") or re.match(rf"{re.escape(old)}\s*[=:.\s]", st)):
                        lines[i] = line.replace(old, new, 1)
                        bump("boot.props")
                        break
            cur = nl.join(lines)
        if cur != text:
            new_texts[n] = cur
    # Boot 1.x + JPA: ID 생성 방식 유지
    added = {}
    if "boot.idgen" in rules and boot1 and uses_jpa:
        props = [n for n in texts if re.search(r"(^|/)src/main/resources/application\.properties$", n)]
        line = "spring.jpa.hibernate.use-new-id-generator-mappings=false"
        if props:
            p = props[0]
            base_text = new_texts.get(p, texts[p][0])
            if "use-new-id-generator-mappings" not in base_text:
                nl = F.nl_of(base_text)
                new_texts[p] = base_text.rstrip("\r\n") + f"{nl}# NCH 마이그레이션: Boot 2.0 기본값이 바뀌어 @GeneratedValue(AUTO) 의 ID 생성 방식이 달라지는 것 방지{nl}{line}{nl}"
                bump("boot.idgen")
        else:
            root = next((n.rsplit("pom.xml", 1)[0] for n in sorted(poms, key=len)), "")
            p = f"{root}src/main/resources/application.properties"
            added[p] = f"# NCH 마이그레이션: Boot 2.0 기본값이 바뀌어 @GeneratedValue(AUTO) 의 ID 생성 방식이 달라지는 것 방지\n{line}\n"
            bump("boot.idgen")

    # 진단
    findings = []
    for did, target, sev, rx, title, advice in DIAG:
        crx = re.compile(rx, re.M)
        hits = []
        cnt = 0
        for n, (text, enc) in texts.items():
            t2 = new_texts.get(n, text)
            if did == "now.circular" and not is_boot:
                break
            if did == "boot3.redis" and not n.lower().rsplit("/", 1)[-1].startswith("application"):
                continue
            for mm in crx.finditer(t2):
                cnt += 1
                if len(hits) < MAX_HITS:
                    ln = t2[: mm.start()].count("\n") + 1
                    hits.append({"file": n, "line": ln, "text": t2.splitlines()[ln - 1].strip()[:200] if t2.splitlines() else ""})
        if did == "now.circular":
            if not is_boot or not boot_from or not vless(vt(boot_from), (2, 6)):
                continue
            hits, cnt = [], 1
        if cnt:
            findings.append({"id": did, "target": target, "severity": sev, "title": title, "advice": advice, "count": cnt, "hits": hits})

    # 결과 zip·diff
    files = []
    with zipfile.ZipFile(os.path.join(out, "spring.zip.tmp"), "w", zipfile.ZIP_DEFLATED) as z:
        for n, data in entries:
            if n in new_texts:
                z.writestr(n, F.encode_like(new_texts[n], texts[n][1], False))
            else:
                z.writestr(n, data)
        for p, t in added.items():
            z.writestr(p, t.encode("utf-8"))
    os.replace(os.path.join(out, "spring.zip.tmp"), os.path.join(out, "spring.zip"))
    for n in sorted(new_texts):
        d = "".join(difflib.unified_diff(texts[n][0].splitlines(keepends=True), new_texts[n].splitlines(keepends=True), f"a/{n}", f"b/{n}", n=2))
        if len(d) > MAX_DIFF:
            d = d[:MAX_DIFF] + "\n… (너무 길어 줄임)\n"
        files.append({"file": n, "diff": d, "notes": notes.get(n, [])})
    for p, t in added.items():
        files.append({"file": p, "diff": "".join(difflib.unified_diff([], t.splitlines(keepends=True), "/dev/null", f"b/{p}", n=2)), "notes": [{"t": "새 파일", "v": {}}]})
    for n, ns in notes.items():
        if n not in new_texts:
            files.append({"file": n, "diff": "", "notes": ns})
    res = {"version": VERSION, "createdAt": time.strftime("%Y-%m-%dT%H:%M:%S"), "project": project, "rules": [{"id": r, "label": RULES[r], "on": r in rules, "count": counts[r]} for r in RULES],
           "files": files, "findings": findings,
           "summary": {"files": len(new_texts) + len(added), "edits": sum(counts.values()),
                       "now": sum(1 for f in findings if f["target"] == "now"), "boot3": sum(1 for f in findings if f["target"] == "boot3"), "boot4": sum(1 for f in findings if f["target"] == "boot4")},
           "seconds": round(time.time() - t0, 2)}
    p = os.path.join(out, "spring.json")
    with open(p + ".tmp", "w", encoding="utf-8") as f:
        json.dump(res, f, ensure_ascii=False, indent=1)
    os.replace(p + ".tmp", p)
    s = res["summary"]
    print(f"MIGRATE_SPRING kind={project['kind']} boot={boot_from} spring={spring_from} files={s['files']} edits={s['edits']} now={s['now']} boot3={s['boot3']} boot4={s['boot4']} seconds={res['seconds']}")
    return 0


def main():
    for st in (sys.stdout, sys.stderr):
        try:
            st.reconfigure(encoding="utf-8")
        except (AttributeError, ValueError):
            pass
    ap = argparse.ArgumentParser(description="마이그레이션 Spring·Spring Boot 판 올리기 (5.3.39·2.7.18)")
    ap.add_argument("archive")
    ap.add_argument("--out", required=True)
    ap.add_argument("--rules", default=",".join(RULES), help="쉼표로 (기본: 전부)")
    a = ap.parse_args()
    rules = [r for r in a.rules.split(",") if r in RULES]
    return run(a.archive, a.out, set(rules))


if __name__ == "__main__":
    sys.exit(main())
