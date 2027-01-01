#!/usr/bin/env python3
"""
마이그레이션 Spring Boot 3.5 올리기 (2026-12-26, 마이그레이션 6단계) — Boot 2.7 → 3.5.16 (Spring 6.2·Security 6.5·Hibernate 6.6·jakarta)

5단계(Spring 5.3·Boot 2.7) 다음 판. Boot 3.5.16 은 3.x 의 마지막 공개판이고(2026-06), Boot 4.x 공식 안내가 "3.5 를 먼저"라
4.x 로 가는 바탕이 된다. Boot 를 쓰지 않는 Spring 프로젝트는 Spring 6.2.19(6.2 의 마지막 공개판)로.
글자만 바꾸고 아무것도 실행하지 않는다. 규칙(고를 수 있음):
  b3.version    Boot 2.7.x → 3.5.16 (parent·BOM·플러그인·Gradle), Spring 5.x 속성 → 6.2.19 — Boot 2.7 보다 낮으면 하지 않음(5단계 먼저)
  b3.java       자바 버전 17 미만 → 21 (Boot 3 은 Java 17 이상)
  b3.jakarta    javax.* → jakarta.* (Java·JSP·XML·설정), JSTL taglib URI → jakarta.tags.*, web.xml·persistence.xml 네임스페이스·판
  b3.deps       javax 의존성 → jakarta 좌표(servlet·validation·persistence·annotation·JAXB·JSTL), hibernate-core → org.hibernate.orm,
                thymeleaf-extras-springsecurity5 → 6 (Boot 가 버전을 관리하면 <version> 을 뺌)
  b3.security   WebSecurityConfigurerAdapter(configure(HttpSecurity) 하나만) → SecurityFilterChain @Bean,
                antMatchers·mvcMatchers → requestMatchers, antMatcher → securityMatcher, authorizeRequests → authorizeHttpRequests(문자열 access 없을 때),
                @EnableGlobalMethodSecurity → @EnableMethodSecurity, @EnableWebSecurity 에 @Configuration
  b3.adapters   WebMvcConfigurerAdapter·HandlerInterceptorAdapter → 인터페이스 (5단계 규칙과 같음, Spring 6 에서 없어짐)
  b3.boot       @ConstructorBinding 위치, spring.factories 자동 설정 → AutoConfiguration.imports, 바뀐 설정 이름(spring.redis → spring.data.redis 등)
  b3.dialect    Hibernate 방언 이름 통합 (MySQL57Dialect·MySQL8Dialect → MySQLDialect 등 — Hibernate 6 은 DB 판을 스스로 앎)

  python migrate-boot3.py source.zip --out outdir [--rules a,b,…]
결과: outdir/boot3.json, outdir/boot3.zip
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
BOOT_TO = "3.5.16"
SPRING_TO = "6.2.19"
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
vt, vless = S.vtuple, S.vless

RULES = ["b3.version", "b3.java", "b3.jakarta", "b3.deps", "b3.security", "b3.adapters", "b3.boot", "b3.dialect"]
TEXT_EXT = (".java", ".kt", ".groovy", ".xml", ".properties", ".yml", ".yaml", ".gradle", ".kts", ".factories", ".jsp", ".jspf", ".tag", ".tld", ".imports")

# (옛 groupId, 옛 artifactId) → (새 groupId, 새 artifactId, Boot 없을 때 버전)
JAKARTA_DEPS = [
    (("javax.servlet", "javax.servlet-api"), ("jakarta.servlet", "jakarta.servlet-api", "6.0.0")),
    (("javax.servlet", "servlet-api"), ("jakarta.servlet", "jakarta.servlet-api", "6.0.0")),
    (("javax.validation", "validation-api"), ("jakarta.validation", "jakarta.validation-api", "3.0.2")),
    (("javax.persistence", "javax.persistence-api"), ("jakarta.persistence", "jakarta.persistence-api", "3.1.0")),
    (("org.hibernate.javax.persistence", "hibernate-jpa-2.1-api"), ("jakarta.persistence", "jakarta.persistence-api", "3.1.0")),
    (("javax.annotation", "javax.annotation-api"), ("jakarta.annotation", "jakarta.annotation-api", "2.1.1")),
    (("javax.xml.bind", "jaxb-api"), ("jakarta.xml.bind", "jakarta.xml.bind-api", "4.0.2")),
    (("javax.activation", "activation"), ("jakarta.activation", "jakarta.activation-api", "2.1.3")),
    (("com.sun.activation", "javax.activation"), ("jakarta.activation", "jakarta.activation-api", "2.1.3")),
    (("javax.servlet", "jstl"), ("jakarta.servlet.jsp.jstl", "jakarta.servlet.jsp.jstl-api", "3.0.0")),
    (("javax.servlet.jsp.jstl", "jstl-api"), ("jakarta.servlet.jsp.jstl", "jakarta.servlet.jsp.jstl-api", "3.0.0")),
    (("javax.servlet.jsp", "javax.servlet.jsp-api"), ("jakarta.servlet.jsp", "jakarta.servlet.jsp-api", "3.1.1")),
    (("org.thymeleaf.extras", "thymeleaf-extras-springsecurity5"), ("org.thymeleaf.extras", "thymeleaf-extras-springsecurity6", None)),
    (("org.thymeleaf", "thymeleaf-spring5"), ("org.thymeleaf", "thymeleaf-spring6", None)),
]
DIALECTS = [
    (r"MySQL(5|55|57|8)?(InnoDB)?Dialect|MySQL57InnoDBDialect", "MySQLDialect"),
    (r"MariaDB\d*Dialect", "MariaDBDialect"),
    (r"PostgreSQL\d+Dialect", "PostgreSQLDialect"),
    (r"Oracle\d+[gci]?Dialect", "OracleDialect"),
    (r"SQLServer\d+Dialect", "SQLServerDialect"),
    (r"DB2\d+Dialect", "DB2Dialect"),
]
PROP_RENAMES = [
    ("spring.redis.", "spring.data.redis."),
    ("server.max-http-header-size", "server.max-http-request-header-size"),
    ("spring.jpa.properties.javax.persistence.", "spring.jpa.properties.jakarta.persistence."),
]
JSTL_URI = re.compile(r"http://java\.sun\.com/(?:jsp/)?jstl/(core|fmt|functions|sql|xml)(?:_rt)?\b")

DIAG = [
    ("b3.idgen", "now", "critical", r"use-new-id-generator-mappings", "use-new-id-generator-mappings — Hibernate 6 에서 없어짐",
     "Hibernate 6 은 이 설정을 읽지 않아 @GeneratedValue(AUTO) 가 시퀀스(테이블명_seq)를 쓰게 됩니다. 기존 테이블이 AUTO_INCREMENT 면 @GeneratedValue(strategy = GenerationType.IDENTITY) 로 바꾸고 설정 줄은 지웁니다."),
    ("b3.access", "now", "warn", r"\.access\(\s*\"", "문자열 access(\"…\") — authorizeHttpRequests 에서 바로 못 씀",
     "authorizeHttpRequests 에서는 .access(new WebExpressionAuthorizationManager(\"…\")) 처럼 감싸거나 hasRole 등으로 바꿉니다. 이 파일은 authorizeRequests 를 그대로 두었습니다."),
    ("b3.wsca", "now", "critical", r"\bextends\s+WebSecurityConfigurerAdapter\b", "WebSecurityConfigurerAdapter 가 남음 — Security 6 에서 없어짐",
     "configure(AuthenticationManagerBuilder)·configure(WebSecurity)·authenticationManagerBean 등이 함께 있어 자동으로 바꾸지 않았습니다. SecurityFilterChain·WebSecurityCustomizer·AuthenticationManager @Bean 으로 나눕니다."),
    ("b3.multiauth", "now", "critical", r"\.setAllowMultipleAuthorizationRequests\s*\(", "setAllowMultipleAuthorizationRequests — Security 6 에서 없어짐",
     "여러 로그인 시작 요청을 세션에 함께 보관하던 설정입니다. 지우면 동작이 바뀌므로, 필요하면 state 별로 저장하는 AuthorizationRequestRepository 를 직접 구현합니다."),
    ("b3.status", "now", "warn", r"(?<!valueOf\()\b\w+\.getStatusCode\(\)(?!\.value\(\))", "getStatusCode() 가 HttpStatusCode 를 돌려줌 (Spring 6)",
     "HttpStatus 변수에 넣으면 컴파일 오류입니다. HttpStatusCode 로 받거나 HttpStatus.valueOf(x.getStatusCode().value()) 를 씁니다."),
    ("b3.multipart", "now", "critical", r"\bCommonsMultipartResolver\b", "CommonsMultipartResolver — Spring 6 에서 없어짐", "StandardServletMultipartResolver(서블릿 기본 multipart)로 바꾸고 spring.servlet.multipart.* 로 크기를 정합니다."),
    ("b3.httpclient4", "now", "warn", r"\borg\.apache\.http\.(client|impl)\b|<artifactId>\s*httpclient\s*</artifactId>", "Apache HttpClient 4 — Spring 6 의 RestTemplate 은 HttpClient 5",
     "HttpComponentsClientHttpRequestFactory 를 쓰면 org.apache.httpcomponents.client5:httpclient5 로 바꿉니다(패키지 org.apache.hc.client5)."),
    ("b3.ehcache2", "now", "critical", r"\bnet\.sf\.ehcache\b", "Ehcache 2 — Boot 3 에서 지원 안 함", "Ehcache 3(JCache)·Caffeine 으로 바꿉니다."),
    ("b3.springfox", "now", "critical", r"springfox|@EnableSwagger2", "Springfox — Boot 3 과 함께 못 씀", "springdoc-openapi-starter-webmvc-ui 로 바꿉니다."),
    ("b3.hibernate", "now", "warn", r"@TypeDef\b|@Type\s*\(\s*type\s*=|\bcreateCriteria\s*\(|org\.hibernate\.Criteria\b", "Hibernate 5 전용 API — Hibernate 6 에서 바뀌거나 없어짐",
     "@Type(type=) → @JdbcTypeCode·AttributeConverter, Criteria → JPA Criteria 로 바꿉니다. 남은 컴파일 오류는 '남은 오류 고치기'로도 고칠 수 있습니다."),
    ("b3.javaxleft", "now", "warn", r"\bjavax\.(mail|xml\.ws|jws|xml\.soap|faces|ejb)\b", "자동으로 바꾸지 않은 javax API (Mail·JAX-WS·JSF·EJB)",
     "jakarta.mail(Eclipse Angus)·jakarta.xml.ws 등 jakarta 판 라이브러리로 직접 바꿉니다."),
    ("b3.cloud", "now", "warn", r"spring-cloud-dependencies|spring-cloud-starter", "Spring Cloud — Boot 3.5 와 맞는 릴리스 트레인 필요", "Spring Cloud 호환표에서 Boot 3.5 에 맞는 판을 골라 spring-cloud-dependencies 를 올립니다."),
    ("b3.war", "now", "info", r"<packaging>\s*war\s*</packaging>", "WAR 배포 — 외부 Tomcat 은 10.1 이상", "jakarta(Servlet 6.0)를 쓰므로 Tomcat 9 이하에는 배포할 수 없습니다. Tomcat 10.1 이상 또는 내장 서버로 실행합니다."),
    ("b3.webcontext", "now", "warn", r"new\s+WebContext\s*\(\s*\w+\s*,", "Thymeleaf 3.1 의 WebContext — 요청·응답 대신 IWebExchange",
     "JakartaServletWebApplication.buildApplication(servletContext).buildExchange(request, response) 로 IWebExchange 를 만들어 new WebContext(exchange, locale) 로 넘깁니다."),
    ("b3.trailing", "now", "info", r"@(Request|Get|Post|Put|Delete|Patch)Mapping\b", "끝 슬래시 매칭 꺼짐 (Spring 6)", "/users/ 처럼 끝에 / 를 붙인 요청이 더 이상 /users 와 맞지 않습니다. 필요한 경로는 둘 다 적습니다."),
]


def nl_of(t):
    return F.nl_of(t)


def swap_dep(text, old, new, boot_managed):
    """<dependency> 안의 groupId·artifactId 를 새 좌표로. Boot 가 관리하면 <version> 을 빼고, 아니면 버전을 맞춤"""
    n = 0

    def blk(m):
        nonlocal n
        body = m.group(0)
        g = re.search(r"<groupId>\s*([^<]+?)\s*</groupId>", body)
        a = re.search(r"<artifactId>\s*([^<]+?)\s*</artifactId>", body)
        if not g or not a or (g.group(1), a.group(1)) != old:
            return body
        n += 1
        body = body[:g.start(1)] + new[0] + body[g.end(1):]
        a = re.search(r"<artifactId>\s*([^<]+?)\s*</artifactId>", body)
        body = body[:a.start(1)] + new[1] + body[a.end(1):]
        v = re.search(r"[ \t]*<version>\s*[^<]*</version>[ \t]*\r?\n?", body)
        if boot_managed:
            if v:
                body = body[:v.start()] + body[v.end():]
        elif new[2]:
            v = re.search(r"(<version>\s*)([^<]*?)(\s*</version>)", body)
            if v:
                body = body[:v.start(2)] + new[2] + body[v.end(2):]
        return body
    text = re.sub(r"<dependency>.*?</dependency>", blk, text, flags=re.S)
    return text, n


def find_block(text, start):
    """text[start] 이 '{' 일 때 짝 '}' 위치 (문자열·주석은 대충 건너뜀)"""
    depth, i, n = 0, start, len(text)
    while i < n:
        c = text[i]
        if c == '"':
            i += 1
            while i < n and text[i] != '"':
                i += 2 if text[i] == "\\" else 1
        elif c == "/" and text[i:i + 2] == "//":
            i = text.find("\n", i)
            if i < 0:
                return -1
        elif c == "/" and text[i:i + 2] == "/*":
            i = text.find("*/", i) + 1
            if i <= 0:
                return -1
        elif c == "{":
            depth += 1
        elif c == "}":
            depth -= 1
            if depth == 0:
                return i
        i += 1
    return -1


def add_import(text, fqn):
    if re.search(rf"^\s*import\s+{re.escape(fqn)}\s*;", text, re.M):
        return text
    m = re.search(r"^import\s", text, re.M) or re.search(r"^package\s[^;]+;\s*\n", text, re.M)
    if not m:
        return f"import {fqn};\n" + text
    if m.group(0).startswith("package"):
        return text[:m.end()] + f"\nimport {fqn};\n" + text[m.end():]
    return text[:m.start()] + f"import {fqn};\n" + text[m.start():]


def split_args(s):
    """괄호 안 글 s 를 최상위 쉼표로 나눔 (문자열·괄호 고려)"""
    out, depth, cur, i = [], 0, "", 0
    while i < len(s):
        c = s[i]
        if c == '"':
            j = i + 1
            while j < len(s) and s[j] != '"':
                j += 2 if s[j] == "\\" else 1
            cur += s[i:j + 1]
            i = j + 1
            continue
        if c in "([{":
            depth += 1
        elif c in ")]}":
            depth -= 1
        if c == "," and depth == 0:
            out.append(cur.strip())
            cur = ""
        else:
            cur += c
        i += 1
    if cur.strip():
        out.append(cur.strip())
    return out


def webcontext(text):
    """Thymeleaf 3.1: new WebContext(req, res, sc[, locale[, vars]]) → new WebContext(IWebExchange[, locale[, vars]])"""
    if not re.search(r"^\s*import\s+org\.thymeleaf\.context\.WebContext\s*;", text, re.M) and "org.thymeleaf.context.WebContext(" not in text:
        return text, 0
    n, out, pos = 0, [], 0
    for m in re.finditer(r"\bnew\s+(?:org\.thymeleaf\.context\.)?WebContext\s*\(", text):
        if m.start() < pos:
            continue
        end = paren_end(text, m.end() - 1)
        if end < 0:
            continue
        args = split_args(text[m.end():end - 1])
        if not 3 <= len(args) <= 5:
            continue
        ex = f"JakartaServletWebApplication.buildApplication({args[2]}).buildExchange({args[0]}, {args[1]})"
        out.append(text[pos:m.start()] + m.group(0) + ", ".join([ex] + args[3:]) + ")")
        pos = end
        n += 1
    if not n:
        return text, 0
    text = "".join(out) + text[pos:]
    return add_import(text, "org.thymeleaf.web.servlet.JakartaServletWebApplication"), n


def convert_wsca(text):
    """WebSecurityConfigurerAdapter → SecurityFilterChain @Bean. configure(HttpSecurity) 하나만 있을 때. (새 글, 바꿨는지, 이유)"""
    if not re.search(r"\bextends\s+WebSecurityConfigurerAdapter\b", text):
        return text, False, None
    others = re.findall(r"\b(configure\s*\(\s*(?:final\s+)?(?:AuthenticationManagerBuilder|WebSecurity)\b|authenticationManagerBean\s*\(|userDetailsServiceBean\s*\(|super\.)", text)
    if others:
        return text, False, "others"
    m = re.search(r"((?:@Override\s+)?)(protected|public)\s+void\s+configure\s*\(\s*(?:final\s+)?HttpSecurity\s+(\w+)\s*\)\s*(throws\s+Exception\s*)?\{", text)
    if not m:
        return text, False, "nomethod"
    open_i = m.end() - 1
    close_i = find_block(text, open_i)
    if close_i < 0:
        return text, False, "nomethod"
    var = m.group(3)
    body = text[open_i + 1:close_i]
    ls = text.rfind("\n", 0, m.start()) + 1
    ind = re.match(r"[ \t]*", text[ls:]).group(0)
    nl = nl_of(text)
    body = body.rstrip()
    new_method = (f"@Bean{nl}{ind}public SecurityFilterChain filterChain(HttpSecurity {var}) throws Exception {{"
                  f"{body}{nl}{ind}    return {var}.build();{nl}{ind}}}")
    text = text[:m.start()] + new_method + text[close_i + 1:]
    text = re.sub(r"\s+extends\s+WebSecurityConfigurerAdapter\b", "", text)
    text = re.sub(r"^\s*import\s+org\.springframework\.security\.config\.annotation\.web\.configuration\.WebSecurityConfigurerAdapter\s*;[ \t]*\r?\n", "", text, flags=re.M)
    text = add_import(text, "org.springframework.security.web.SecurityFilterChain")
    text = add_import(text, "org.springframework.context.annotation.Bean")
    return text, True, None


def paren_end(t, i):
    """t[i] == '(' 일 때 짝 ')' 다음 위치 (문자열은 건너뜀)"""
    depth = 0
    while i < len(t):
        c = t[i]
        if c == '"':
            i += 1
            while i < len(t) and t[i] != '"':
                i += 2 if t[i] == "\\" else 1
        elif c == "(":
            depth += 1
        elif c == ")":
            depth -= 1
            if depth == 0:
                return i + 1
        i += 1
    return -1


def security_matcher_chain(text):
    """Security 5 의 http.requestMatchers().antMatchers(…)[.and()] (이 체인이 맡을 요청) → http.securityMatcher(…)"""
    n = 0
    rx = re.compile(r"\.requestMatchers\(\s*\)\s*\.(antMatchers|mvcMatchers|requestMatchers)\s*\(")
    while True:
        m = rx.search(text)
        if not m:
            break
        end = paren_end(text, m.end() - 1)
        if end < 0:
            break
        args = text[m.end():end - 1]
        tail = re.match(r"\s*\.and\(\s*\)", text[end:])
        text = text[:m.start()] + f".securityMatcher({args})" + text[end + (tail.end() if tail else 0):]
        n += 1
    return text, n


def security_rules(text):
    k = 0
    notes = []
    text, c = security_matcher_chain(text)
    k += c
    text, ok, why = convert_wsca(text)
    if ok:
        k += 1
    elif why == "others":
        notes.append({"t": "WebSecurityConfigurerAdapter 에 configure(HttpSecurity) 말고 다른 재정의·super 호출이 있어 바꾸지 않았습니다 — SecurityFilterChain·WebSecurityCustomizer·AuthenticationManager @Bean 으로 직접 나누세요.", "v": {}})
    for rx, rep in ((r"\.(antMatchers|mvcMatchers)\s*\(", ".requestMatchers("), (r"\.antMatcher\s*\(", ".securityMatcher(")):
        text, c = re.subn(rx, rep, text)
        k += c
    if re.search(r"\.authorizeRequests\s*\(", text):
        if re.search(r"\.access\(\s*\"", text):
            notes.append({"t": "문자열 access(\"…\") 가 있어 authorizeRequests 를 authorizeHttpRequests 로 바꾸지 않았습니다(Security 6 에서 사용 중단, 7 에서 없어짐).", "v": {}})
        else:
            text, c = re.subn(r"\.authorizeRequests\s*\(", ".authorizeHttpRequests(", text)
            k += c
    def gms(m):
        args = m.group(1) or ""
        keep = [a.strip() for a in args.split(",") if a.strip() and not re.match(r"prePostEnabled\s*=\s*true", a.strip())]
        return "@EnableMethodSecurity" + (f"({', '.join(keep)})" if keep else "")
    text, c = re.subn(r"@EnableGlobalMethodSecurity\s*(?:\(([^)]*)\))?", gms, text)
    if c:
        k += c
        text = re.sub(r"\borg\.springframework\.security\.config\.annotation\.method\.configuration\.EnableGlobalMethodSecurity\b", "org.springframework.security.config.annotation.method.configuration.EnableMethodSecurity", text)
    if re.search(r"\.setAllowMultipleAuthorizationRequests\s*\(", text):
        notes.append({"t": "HttpSessionOAuth2AuthorizationRequestRepository.setAllowMultipleAuthorizationRequests 는 Security 6 에서 없어졌습니다 — 여러 개를 보관해야 하면 state 별로 저장하는 AuthorizationRequestRepository 를 직접 구현하세요(지우면 동작이 바뀜).", "v": {}})
    # @EnableWebSecurity 는 Security 6 부터 @Configuration 을 포함하지 않음
    if re.search(r"^\s*@EnableWebSecurity\b", text, re.M) and not re.search(r"^\s*@Configuration\b", text, re.M):
        text = re.sub(r"^([ \t]*)@EnableWebSecurity\b", r"\1@Configuration\n\1@EnableWebSecurity", text, count=1, flags=re.M)
        text = add_import(text, "org.springframework.context.annotation.Configuration")
        k += 1
    return text, k, notes


def jakarta_xml(name, text):
    k = 0
    low = name.lower()
    if low.endswith("web.xml") or low.endswith("web-fragment.xml"):
        text, c1 = re.subn(r"https?://(?:xmlns\.jcp\.org|java\.sun\.com)/xml/ns/(?:javaee|j2ee)", "https://jakarta.ee/xml/ns/jakartaee", text)
        text, c2 = re.subn(r"web-(app|fragment)_\d_\d\.xsd", r"web-\1_6_0.xsd", text)
        text, c3 = re.subn(r"(<web-(?:app|fragment)\b[^>]*\bversion\s*=\s*\")[\d.]+(\")", r"\g<1>6.0\2", text)
        k += c1 + c2 + c3
    if low.endswith("persistence.xml"):
        text, c1 = re.subn(r"https?://(?:xmlns\.jcp\.org|java\.sun\.com)/xml/ns/persistence", "https://jakarta.ee/xml/ns/persistence", text)
        text, c2 = re.subn(r"persistence_\d_\d\.xsd", "persistence_3_0.xsd", text)
        text, c3 = re.subn(r"(<persistence\b[^>]*\bversion\s*=\s*\")[\d.]+(\")", r"\g<1>3.0\2", text)
        text, c4 = re.subn(r"\bjavax\.persistence\.", "jakarta.persistence.", text)
        k += c1 + c2 + c3 + c4
    return text, k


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
        mm = re.search(rf"<{re.escape(p)}>\s*([^<$]+?)\s*</{re.escape(p)}>", allbuild) or re.search(rf"\b{re.escape(p)}\s*=\s*['\"]([^'\"]+)['\"]", allbuild)
        if mm:
            spring_from = mm.group(1)
            break
    if not spring_from:
        mm = re.search(r"<artifactId>\s*spring-(core|context|webmvc|web|beans)\s*</artifactId>\s*<version>\s*([^<$]+?)\s*</version>", allbuild)
        spring_from = mm.group(2) if mm else None
    blocked = None
    if is_boot and boot_from and vless(vt(boot_from), (2, 7)):
        blocked = {"t": "Spring Boot {v} 입니다 — 먼저 5단계 'Spring 판 올리기'로 2.7 까지 올린 결과를 입력으로 고르세요(아무것도 바꾸지 않았습니다).", "v": {"v": boot_from}}
    if blocked:
        rules = set()   # Boot 2.7 이전에 jakarta 등을 바꾸면 오히려 망가지므로 아무것도 바꾸지 않음
    project = {"kind": "boot" if is_boot else ("spring" if spring_from else "none"), "bootFrom": boot_from, "springFrom": spring_from,
               "to": {"boot": BOOT_TO if is_boot else None, "spring": SPRING_TO}, "blocked": blocked}
    counts = {r: 0 for r in RULES}
    notes = {}
    new_texts = {}
    added = {}
    removed = set()

    def bump(r, k=1):
        counts[r] += k

    for n, (text, enc) in texts.items():
        cur = text
        low = n.lower()
        base = low.rsplit("/", 1)[-1]
        if base == "pom.xml" and not blocked:
            if "b3.version" in rules:
                cur, k, props = P.set_version_in_blocks(cur, lambda g, a: g == "org.springframework.boot", BOOT_TO, (3, 5, 16))
                bump("b3.version", k)
                cur, k = P.set_props(cur, props | {"spring-boot.version", "spring.boot.version", "springboot.version"}, BOOT_TO, (3, 5, 16))
                bump("b3.version", k)
                cur, k, props = P.set_version_in_blocks(cur, lambda g, a: g == "org.springframework" and a in P.FRAMEWORK_ARTIFACTS, SPRING_TO, (6, 2, 19))
                bump("b3.version", k)
                cur, k = P.set_props(cur, set(P.SPRING_PROPS) | props, SPRING_TO, (6, 2, 19))
                bump("b3.version", k)
            if "b3.java" in rules:
                cur, k = F.pom_java_version(cur)
                bump("b3.java", k)
            if "b3.deps" in rules:
                for old, new in JAKARTA_DEPS:
                    cur, k = swap_dep(cur, old, new, is_boot)
                    bump("b3.deps", k)
                cur, k = re.subn(r"[ \t]*<dependency>\s*<groupId>\s*org\.thymeleaf\.extras\s*</groupId>\s*<artifactId>\s*thymeleaf-extras-java8time\s*</artifactId>.*?</dependency>[ \t]*\r?\n?", "", cur, flags=re.S)
                bump("b3.deps", k)
                if is_boot:
                    cur, k = swap_dep(cur, ("org.hibernate", "hibernate-core"), ("org.hibernate.orm", "hibernate-core", None), True)
                    bump("b3.deps", k)
                    cur, k = swap_dep(cur, ("org.glassfish.jaxb", "jaxb-runtime"), ("org.glassfish.jaxb", "jaxb-runtime", None), True)
                    bump("b3.deps", k)
                if re.search(r"jakarta\.servlet\.jsp\.jstl-api", cur) and not re.search(r"<artifactId>\s*jakarta\.servlet\.jsp\.jstl\s*</artifactId>", cur):
                    cur, ok = P.add_dep(cur, "org.glassfish.web", "jakarta.servlet.jsp.jstl", None if is_boot else "3.0.1", None, "JSTL 3.0 구현체(jakarta)")
                    bump("b3.deps", 1 if ok else 0)
        elif base in ("build.gradle", "build.gradle.kts") and not blocked:
            if "b3.version" in rules:
                def r1(mm, to=BOOT_TO, lim=(3, 5, 16)):
                    if vless(vt(mm.group(2)), lim):
                        bump("b3.version")
                        return mm.group(1) + to + mm.group(3)
                    return mm.group(0)
                cur = re.sub(r"(id\s*\(?\s*['\"]org\.springframework\.boot['\"]\s*\)?\s*version\s*['\"])([^'\"]+)(['\"])", r1, cur)
                cur = re.sub(r"(springBootVersion\s*=\s*['\"])([^'\"]+)(['\"])", r1, cur)
                cur = re.sub(r"(['\"]org\.springframework:spring-[\w-]+:)([\d.]+(?:\.RELEASE)?)(['\"])", lambda mm: r1(mm, SPRING_TO, (6, 2, 19)), cur)
            if "b3.java" in rules:
                cur, k = F.gradle_java_version(cur)
                bump("b3.java", k)
            if "b3.deps" in rules:
                for (og, oa), (ng, na, _v) in JAKARTA_DEPS:
                    cur, k = re.subn(rf"(['\"]){re.escape(og)}:{re.escape(oa)}(?::[\w.\-]+)?(['\"])", rf"\g<1>{ng}:{na}\2", cur)
                    bump("b3.deps", k)
        if "b3.jakarta" in rules and low.endswith((".java", ".kt", ".groovy", ".jsp", ".jspf", ".tag", ".xml", ".properties", ".yml", ".yaml")) and base != "pom.xml":
            cur, k = F.fix_jakarta(cur)
            bump("b3.jakarta", k)
            cur, k = jakarta_xml(n, cur)
            bump("b3.jakarta", k)
            # Thymeleaf 의 Spring 5 통합 패키지 → Spring 6 판(Boot 3 의 thymeleaf-spring6)
            # Thymeleaf 3.1(Boot 3): java8time(#temporals)가 코어에 들어가 extras 모듈·방언 등록이 필요 없음
            cur, k3 = re.subn(r"^[ \t]*[\w.()]+\.(?:addDialect|setAdditionalDialects)\(\s*new\s+(?:org\.thymeleaf\.extras\.java8time\.dialect\.)?Java8TimeDialect\(\s*\)\s*\)\s*;[ \t]*(?://[^\n]*)?\r?\n", "", cur, flags=re.M)
            if k3 and "Java8TimeDialect" not in re.sub(r"^\s*import[^;]+;", "", cur, flags=re.M):
                cur = re.sub(r"^[ \t]*import\s+org\.thymeleaf\.extras\.java8time\.dialect\.Java8TimeDialect\s*;[ \t]*\r?\n", "", cur, flags=re.M)
            bump("b3.jakarta", k3)
            if low.endswith(".java"):
                cur, k = webcontext(cur)
                bump("b3.jakarta", k)
            cur, k = re.subn(r"\borg\.thymeleaf\.spring5\b", "org.thymeleaf.spring6", cur)
            cur, k2 = re.subn(r"\borg\.thymeleaf\.extras\.springsecurity5\b", "org.thymeleaf.extras.springsecurity6", cur)
            bump("b3.jakarta", k + k2)
            if low.endswith((".jsp", ".jspf", ".tag", ".tld", ".xml")):
                cur, k = JSTL_URI.subn(lambda mm: f"jakarta.tags.{mm.group(1)}", cur)
                bump("b3.jakarta", k)
        if low.endswith(".java"):
            if "b3.adapters" in rules:
                cur, k, why = P.convert_adapters(cur)
                bump("b3.adapters", k)
                for w in why:
                    notes.setdefault(n, []).append(w)
            if "b3.security" in rules and re.search(r"org\.springframework\.security|WebSecurityConfigurerAdapter|EnableGlobalMethodSecurity", cur):
                cur, k, why = security_rules(cur)
                bump("b3.security", k)
                for w in why:
                    notes.setdefault(n, []).append(w)
            if "b3.security" in rules and "getStatusCode()" in cur and re.search(r"\bHttpStatus\s+\w+\s*=", cur):
                cur, k = re.subn(r"(\bHttpStatus\s+\w+\s*=\s*)([\w.()\[\]]+?)\.getStatusCode\(\)\s*;", r"\1HttpStatus.valueOf(\2.getStatusCode().value());", cur)
                bump("b3.security", k)
            if "b3.boot" in rules and is_boot and "ConstructorBinding" in cur:
                cur, k1 = re.subn(r"\borg\.springframework\.boot\.context\.properties\.ConstructorBinding\b", "org.springframework.boot.context.properties.bind.ConstructorBinding", cur)
                # 클래스·record 위에 붙인 @ConstructorBinding 은 Boot 3 에서 붙일 수 없음(생성자가 하나면 필요 없음) → 지움
                cur, k2 = re.subn(r"^[ \t]*@ConstructorBinding[ \t]*\r?\n(?=(?:[ \t]*@[\w.]+(?:\([^)]*\))?[ \t]*\r?\n)*[ \t]*(?:public\s+|final\s+|abstract\s+)*(?:class|record)\b)", "", cur, flags=re.M)
                bump("b3.boot", k1 + k2)
                if k2 and not re.search(r"@ConstructorBinding", cur):
                    cur = re.sub(r"^\s*import\s+org\.springframework\.boot\.context\.properties\.bind\.ConstructorBinding\s*;[ \t]*\r?\n", "", cur, flags=re.M)
        if "b3.dialect" in rules and low.endswith((".properties", ".yml", ".yaml", ".xml", ".java")):
            for rx, to in DIALECTS:
                cur, k = re.subn(rf"\borg\.hibernate\.dialect\.(?:{rx})\b", f"org.hibernate.dialect.{to}", cur)
                bump("b3.dialect", k)
        if "b3.boot" in rules and is_boot and base.startswith("application") and base.endswith(".properties"):
            lines = cur.split(nl_of(cur))
            for i, line in enumerate(lines):
                st = line.lstrip()
                for old, new in PROP_RENAMES:
                    if st.startswith(old) and not st.startswith(("#", "!")):
                        lines[i] = line.replace(old, new, 1)
                        bump("b3.boot")
                        break
            cur = nl_of(cur).join(lines)
        if "b3.boot" in rules and is_boot and base == "spring.factories":
            key = "org.springframework.boot.autoconfigure.EnableAutoConfiguration"
            mm = re.search(rf"^[ \t]*{re.escape(key)}\s*=\s*((?:[^\n\\]*\\\r?\n)*[^\n]*)\r?\n?", cur, re.M)
            if mm:
                classes = [c.strip() for c in re.split(r"[,\\\s]+", mm.group(1)) if c.strip()]
                d = n.rsplit("META-INF/", 1)[0] + "META-INF/spring/org.springframework.boot.autoconfigure.AutoConfiguration.imports"
                added[d] = "\n".join(classes) + "\n"
                cur = cur[:mm.start()] + cur[mm.end():]
                bump("b3.boot", len(classes))
                if not cur.strip() or not re.search(r"^[^#!\s][^=]*=", cur, re.M):
                    removed.add(n)
        if cur != text:
            new_texts[n] = cur

    findings = []
    for did, target, sev, rx, title, advice in DIAG + [(d[0], d[1], d[2], d[3], d[4], d[5]) for d in P.DIAG if d[1] == "boot4"]:
        crx = re.compile(rx, re.M)
        hits, cnt = [], 0
        for n, (text, enc) in texts.items():
            t2 = new_texts.get(n, text)
            if n in removed:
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
    with zipfile.ZipFile(os.path.join(out, "boot3.zip.tmp"), "w", zipfile.ZIP_DEFLATED) as z:
        for n, data in entries:
            if n in removed:
                continue
            z.writestr(n, F.encode_like(new_texts[n], texts[n][1], False) if n in new_texts else data)
        for p, t in added.items():
            z.writestr(p, t.encode("utf-8"))
    os.replace(os.path.join(out, "boot3.zip.tmp"), os.path.join(out, "boot3.zip"))
    for n in sorted(new_texts):
        if n in removed:
            files.append({"file": n, "diff": "", "notes": [{"t": "자동 설정 등록만 있던 파일이라 지웠습니다(AutoConfiguration.imports 로 옮김).", "v": {}}]})
            continue
        d = "".join(difflib.unified_diff(texts[n][0].splitlines(keepends=True), new_texts[n].splitlines(keepends=True), f"a/{n}", f"b/{n}", n=2))
        if len(d) > MAX_DIFF:
            d = d[:MAX_DIFF] + "\n… (너무 길어 줄임)\n"
        files.append({"file": n, "diff": d, "notes": notes.get(n, [])})
    for p, t in added.items():
        files.append({"file": p, "diff": "".join(difflib.unified_diff([], t.splitlines(keepends=True), "/dev/null", f"b/{p}", n=2)), "notes": [{"t": "새 파일", "v": {}}]})
    for n, ns in notes.items():
        if n not in new_texts:
            files.append({"file": n, "diff": "", "notes": ns})
    res = {"version": VERSION, "createdAt": time.strftime("%Y-%m-%dT%H:%M:%S"), "project": project,
           "rules": [{"id": r, "on": r in rules, "count": counts[r]} for r in RULES], "files": files, "findings": findings,
           "summary": {"files": len(new_texts) + len(added), "edits": sum(counts.values()),
                       "now": sum(1 for f in findings if f["target"] == "now"), "boot4": sum(1 for f in findings if f["target"] == "boot4")},
           "seconds": round(time.time() - t0, 2)}
    p = os.path.join(out, "boot3.json")
    with open(p + ".tmp", "w", encoding="utf-8") as f:
        json.dump(res, f, ensure_ascii=False, indent=1)
    os.replace(p + ".tmp", p)
    s = res["summary"]
    print(f"MIGRATE_BOOT3 kind={project['kind']} boot={boot_from} spring={spring_from} blocked={bool(blocked)} files={s['files']} edits={s['edits']} now={s['now']} boot4={s['boot4']} seconds={res['seconds']}")
    return 0


def main():
    for st in (sys.stdout, sys.stderr):
        try:
            st.reconfigure(encoding="utf-8")
        except (AttributeError, ValueError):
            pass
    ap = argparse.ArgumentParser(description="마이그레이션 Spring Boot 3.5 올리기 (3.5.16·Spring 6.2.19)")
    ap.add_argument("archive")
    ap.add_argument("--out", required=True)
    ap.add_argument("--rules", default=",".join(RULES))
    a = ap.parse_args()
    return run(a.archive, a.out, {r for r in a.rules.split(",") if r in RULES})


if __name__ == "__main__":
    sys.exit(main())
