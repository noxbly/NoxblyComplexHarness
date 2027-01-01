#!/usr/bin/env python3
"""
마이그레이션 진단기 (2026-12-26, 마이그레이션 1단계) — Java·Spring 프로젝트를
  · JDK 1.8 → JDK 21
  · Unix(AIX·Solaris·HP-UX) → Linux
  · (선택) Spring Boot 3 전환(javax → jakarta)
로 옮길 때 고쳐야 할 곳을 찾아 JSON 보고서로 낸다.

코드를 실행하지 않는다: 압축 파일(zip·tar·tar.gz)을 풀지 않고 안에서 바로 읽어(경로 탈출 걱정 없음)
글자 규칙·빌드 파일·인코딩·네이티브 라이브러리 머리글만 본다. 그래서 jdeps 처럼 컴파일된 결과가 필요한
검사는 하지 않는다(2단계 — 컨테이너 빌드와 함께).

  python migrate-scan.py project.zip --targets jdk21,linux [--boot3] --out report.json

결과 JSON: { version, targets, project{...}, summary{...}, findings[...], encoding{...}, natives[...] }
규칙 문구는 한국어 — 웹 화면이 같은 문구를 사전(i18n)으로 번역한다.
"""
import argparse
import json
import os
import re
import sys
import tarfile
import time
import zipfile

VERSION = 1
MAX_MEMBERS = 200_000            # 압축 안 파일 수
MAX_TEXT = 2 * 1024 * 1024       # 이보다 큰 글자 파일은 읽지 않음
MAX_TOTAL = 1536 * 1024 * 1024   # 읽는 양 합계(압축 폭탄 방지)
MAX_HITS = 200                   # 규칙마다 저장하는 위치 수(전체 개수는 계속 셈)
SKIP_DIRS = {".git", ".svn", ".hg", "node_modules", "target", ".gradle", ".idea", ".vscode", "__pycache__", ".settings"}

JAVA_EXT = {".java", ".jsp", ".jspf", ".groovy", ".kt", ".kts", ".tag"}
SCRIPT_EXT = {".sh", ".ksh", ".csh", ".bash", ".tcsh", ".zsh", ".profile", ".env"}
CONFIG_EXT = {".properties", ".xml", ".yml", ".yaml", ".conf", ".cfg", ".ini", ".config", ".policy", ".service", ".gradle", ".txt", ".sql", ".bat", ".cmd"}
NATIVE_EXT = {".so", ".sl", ".a", ".o", ".dll", ".dylib"}
SCRIPT_NAMES = re.compile(r"(^|/)(setenv|startup|start|stop|shutdown|run|catalina|startManagedWebLogic|startWebLogic|startServer|stopServer|jeus\w*|boot)[^/]*$", re.I)

# ── 규칙 ────────────────────────────────────────────────────────────────
# kinds: java(소스)·script(셸)·config(설정·빌드)·any(모든 글자 파일)
# target: jdk21 | linux | boot3 — 고른 목표에 해당하는 규칙만 돈다
# sev: critical(빌드·기동 실패) · warn(동작이 바뀌거나 확인 필요) · info(참고)
# dep: 빌드 파일에 이 의존성이 이미 있으면 info 로 낮춤
RULES = [
    # JDK 11 에서 빠진 Java EE·CORBA
    dict(id="jdk.jaxb", target="jdk21", sev="critical", kinds="java", cat="JDK 11 제거 API",
         re=r"\bjavax\.xml\.bind\b", dep=r"jaxb-api|jakarta\.xml\.bind|jaxb-runtime|jaxb-impl",
         title="JAXB(javax.xml.bind) — JDK 11 에서 제거",
         advice="jakarta.xml.bind-api 와 구현(org.glassfish.jaxb:jaxb-runtime) 의존성을 추가합니다. Boot 3 로 가면 패키지도 jakarta.xml.bind 로 바꿉니다."),
    dict(id="jdk.jaxws", target="jdk21", sev="critical", kinds="java", cat="JDK 11 제거 API",
         re=r"\bjavax\.(xml\.ws|jws|xml\.soap)\b", dep=r"jaxws-api|jakarta\.xml\.ws|jaxws-rt|cxf-",
         title="JAX-WS·SAAJ(javax.xml.ws·javax.jws·javax.xml.soap) — JDK 11 에서 제거",
         advice="jakarta.xml.ws-api 와 구현(com.sun.xml.ws:jaxws-rt 또는 Apache CXF) 의존성을 추가합니다. wsimport 등 빌드 도구도 플러그인으로 바꿉니다."),
    dict(id="jdk.activation", target="jdk21", sev="critical", kinds="java", cat="JDK 11 제거 API",
         re=r"\bjavax\.activation\b", dep=r"activation|jakarta\.activation",
         title="JavaBeans Activation(javax.activation) — JDK 11 에서 제거",
         advice="jakarta.activation(또는 com.sun.activation:jakarta.activation) 의존성을 추가합니다. JavaMail 을 쓰면 함께 확인합니다."),
    dict(id="jdk.annotation", target="jdk21", sev="critical", kinds="java", cat="JDK 11 제거 API",
         re=r"\bjavax\.annotation\.(PostConstruct|PreDestroy|Resource|Resources|Generated|ManagedBean|Priority|security)\b",
         dep=r"javax\.annotation-api|jakarta\.annotation-api|spring-boot-starter",
         title="javax.annotation(@PostConstruct·@PreDestroy·@Resource) — JDK 11 에서 제거",
         advice="javax.annotation-api 1.3.2(Boot 2) 또는 jakarta.annotation-api(Boot 3) 의존성을 추가합니다. Spring Boot 스타터에는 보통 들어 있습니다."),
    dict(id="jdk.corba", target="jdk21", sev="critical", kinds="java", cat="JDK 11 제거 API",
         re=r"\b(org\.omg\.(CORBA|CosNaming|PortableServer)|javax\.rmi\.(CORBA|PortableRemoteObject)|javax\.activity)\b",
         title="CORBA·RMI-IIOP — JDK 11 에서 제거",
         advice="연계 상대가 아직 CORBA 를 쓰면 GlassFish CORBA ORB 같은 별도 라이브러리가 필요합니다. 가능하면 REST·메시지 방식으로 바꿉니다."),
    dict(id="jdk.nashorn", target="jdk21", sev="critical", kinds="java", cat="JDK 15 이후 제거 API",
         re=r"jdk\.nashorn|getEngineByName\(\s*\"(nashorn|javascript|JavaScript|js|ecmascript|ECMAScript)\"",
         dep=r"nashorn-core|graaljs|org\.graalvm\.js",
         title="Nashorn 자바스크립트 엔진 — JDK 15 에서 제거",
         advice="org.openjdk.nashorn:nashorn-core(독립 배포판) 또는 GraalJS 의존성을 추가합니다. 엔진이 없으면 getEngineByName 이 null 을 돌려줘 NullPointerException 이 납니다."),
    dict(id="jdk.rmi.activation", target="jdk21", sev="critical", kinds="java", cat="JDK 15 이후 제거 API",
         re=r"\bjava\.rmi\.activation\b",
         title="RMI Activation(java.rmi.activation) — JDK 17 에서 제거",
         advice="RMI Activation 없이 일반 RMI 또는 다른 원격 호출 방식으로 바꿉니다."),
    dict(id="jdk.base64", target="jdk21", sev="critical", kinds="java", cat="JDK 내부 API",
         re=r"\bsun\.misc\.BASE64(En|De)coder\b",
         title="sun.misc.BASE64Encoder·Decoder — JDK 9 에서 제거",
         advice="java.util.Base64(getEncoder·getMimeEncoder)로 바꿉니다. BASE64Encoder 는 76자마다 줄바꿈을 넣었으므로 결과가 같아야 하면 getMimeEncoder 를 씁니다."),
    dict(id="jdk.internal", target="jdk21", sev="critical", kinds="java", cat="JDK 내부 API",
         re=r"\b(sun\.(?!misc\.(BASE64|Unsafe))(misc|reflect|security|nio|net|awt|font|util|io|print|swing)\.[A-Za-z]|com\.sun\.(image\.codec|org\.apache\.[a-z]+\.internal|xml\.internal|net\.ssl\.internal|crypto\.provider|security\.cert\.internal|imageio\.plugins))",
         title="JDK 내부 API(sun.*·com.sun.*.internal) — JDK 17 부터 기본 접근 차단",
         advice="공개 API 로 바꿉니다(예: com.sun.image.codec.jpeg → javax.imageio). 2단계 빌드 때 jdeps --jdk-internals 로 대체 API 를 확인합니다. 당장 못 바꾸면 --add-exports 로 임시 허용합니다."),
    dict(id="jdk.unsafe", target="jdk21", sev="warn", kinds="java", cat="JDK 내부 API",
         re=r"\bsun\.misc\.Unsafe\b",
         title="sun.misc.Unsafe — 아직 동작하지만 메모리 접근 메서드는 사용 중단 예정",
         advice="JDK 21 에서는 jdk.unsupported 모듈로 동작합니다. 직접 쓰는 곳은 VarHandle 등으로 바꾸고, 라이브러리가 쓰면 최신 버전으로 올립니다."),
    dict(id="jdk.ibm", target="linux", sev="critical", kinds="java", cat="JVM 전용 API",
         re=r"\bcom\.ibm\.(jvm|lang\.management|misc|crypto\.provider|security\.(auth|pkcs|x509|util)|jsse2|oti)\b|\"(IBMJCE|IBMJCEFIPS|IBMJSSE2|IBMJSSE|IbmX509|IBMCertPath|IBMPKCS11Impl)\"",
         title="IBM JDK 전용 클래스·보안 제공자 — OpenJDK 에 없음",
         advice="OpenJDK 표준으로 바꿉니다(예: IbmX509 → SunX509·PKIX, IBMJCE → SunJCE, com.ibm.jvm.Dump → jcmd·HotSpotDiagnosticMXBean)."),
    # 동작 변화
    dict(id="jdk.thread.stop", target="jdk21", sev="critical", kinds="java", cat="동작 변화",
         re=r"\b(Thread\.currentThread\(\)|\w*[Tt]hread\w*)\.(stop|suspend|resume)\(\s*\)",
         title="Thread.stop·suspend·resume — JDK 20 부터 UnsupportedOperationException",
         advice="interrupt() 와 종료 플래그로 스레드가 스스로 끝나게 바꿉니다."),
    dict(id="jdk.removed.method", target="jdk21", sev="critical", kinds="java", cat="JDK 11 제거 API",
         re=r"\brunFinalizersOnExit\s*\(|\.(traceInstructions|traceMethodCalls)\s*\(|\b\w*[Tt]hread\w*\.destroy\(\s*\)|\b(Thread\.currentThread\(\)|\w*[Tt]hread\w*)\.stop\(\s*[^)\s]|\.checkAwtEventQueueAccess\(|\.checkSystemClipboardAccess\(|\.checkTopLevelWindow\(|\.checkMemberAccess\(",
         title="JDK 11 에서 없어진 메서드 — 컴파일 실패",
         advice="runFinalizersOnExit·Thread.destroy·Thread.stop(Throwable)·Runtime.traceInstructions 등은 대신할 것이 없어 호출을 지우고 동작(종료 처리·스레드 종료)을 다른 방식(종료 훅·interrupt)으로 바꿉니다. 3단계 '남은 오류 고치기'로도 고칠 수 있습니다."),
    dict(id="jdk.underscore", target="jdk21", sev="critical", kinds="java", cat="문법",
         re=r"\b[A-Z][\w.]*(?:<[^<>;()]*>)?(?:\[\])*\s+_\s*[:=;,)]|[(,]\s*_\s*(?:,|\)\s*->)|\(\s*_\s*\)\s*->|\b(?:int|long|char|byte|short|boolean|double|float)\s+_\s*[:=;,)]",
         title="'_' 를 이름으로 씀 — JDK 9 부터 예약어라 컴파일 실패",
         advice="변수·매개변수 이름 '_' 를 뜻이 드러나는 이름으로 바꿉니다(JDK 22 의 이름 없는 변수와는 다름). 3단계 '남은 오류 고치기'로도 고칠 수 있습니다."),
    dict(id="jdk.secmgr", target="jdk21", sev="warn", kinds="java", cat="동작 변화",
         re=r"System\.(setSecurityManager|getSecurityManager)\(|extends\s+SecurityManager\b|AccessController\.doPrivileged",
         title="SecurityManager — JDK 17 사용 중단, JDK 24 에서 영구 비활성",
         advice="JDK 21 에서 setSecurityManager 를 쓰려면 -Djava.security.manager=allow 가 필요합니다. 장기적으로는 컨테이너·OS 권한으로 대신합니다. doPrivileged 는 그대로 동작합니다."),
    dict(id="jdk.charset", target="jdk21", sev="warn", kinds="java", cat="인코딩",
         re=r"\.getBytes\(\s*\)|new\s+(FileReader|FileWriter)\(|new\s+InputStreamReader\(\s*[\w.]+(\([^()]*\))?\s*\)|new\s+OutputStreamWriter\(\s*[\w.]+(\([^()]*\))?\s*\)|new\s+PrintWriter\(\s*(new\s+File\(|\"|[\w.]+(Path|File|Name)\b)|new\s+Scanner\(\s*(System\.in|new\s+File|[\w.]*[Ff]ile)\b",
         title="문자셋을 지정하지 않은 읽기·쓰기 — JDK 18 부터 기본값이 UTF-8",
         advice="Unix 의 EUC-KR 로캘에서 EUC-KR 로 읽고 쓰던 곳이 JDK 21 에서는 UTF-8 로 바뀝니다. StandardCharsets.UTF_8 이나 Charset.forName(\"EUC-KR\") 처럼 문자셋을 명시합니다. 당장은 -Dfile.encoding=COMPAT 로 예전 동작을 유지할 수 있습니다."),
    dict(id="jdk.charset.literal", target="jdk21", sev="info", kinds="java", cat="인코딩", flags=re.I,
         re=r"\"(EUC-KR|EUC_KR|KSC5601|KS_C_5601-1987|MS949|x-windows-949|CP949|8859_1|ISO8859_1)\"",
         title="레거시 인코딩 이름 직접 지정",
         advice="파일·DB·연계 시스템의 실제 인코딩과 맞는지 확인합니다. Linux 서버와 DB 를 UTF-8 로 바꾸면 함께 바꿔야 합니다."),
    dict(id="jdk.locale", target="jdk21", sev="info", kinds="java", cat="동작 변화",
         re=r"DateFormat\.get(Date|Time|DateTime)Instance\(|NumberFormat\.get(Currency|Number|Percent)?Instance\(|new\s+(java\.text\.)?SimpleDateFormat\(\s*\"[^\"]*[Ea][^\"]*\"",
         title="로캘 형식(요일·오전/오후·통화) — JDK 9 부터 CLDR 기준",
         advice="한국어 요일·오전/오후·날짜 기본 형식 등 출력이 달라질 수 있습니다. 화면·파일 결과를 비교하고, 임시로는 -Djava.locale.providers=COMPAT,CLDR 를 씁니다(COMPAT 은 JDK 23 에서 제거)."),
    dict(id="jdk.tz", target="jdk21", sev="info", kinds="java", cat="동작 변화",
         re=r"TimeZone\.getTimeZone\(\s*\"(KST|ROK|EST|PST|CST|JST|IST|MST|HST)\"",
         title="세 글자 시간대 ID(KST 등) — 사용 중단 예정",
         advice="\"Asia/Seoul\" 같은 지역 ID 또는 ZoneId 로 바꿉니다."),
    dict(id="jdk.tls", target="jdk21", sev="warn", kinds="any", cat="보안 기본값",
         re=r"\"(SSLv3|TLSv1|TLSv1\.1)\"|protocols?\s*[=:]\s*\"?(SSLv3|TLSv1(\.1)?)\b|sslProtocol\s*=\s*\"?TLSv1\b(?!\.)",
         title="TLS 1.0·1.1·SSLv3 — 기본 차단",
         advice="연계 서버·DB 드라이버가 TLS 1.2 이상을 지원하는지 확인합니다. 꼭 필요하면 java.security 의 jdk.tls.disabledAlgorithms 를 조정하지만 권장하지 않습니다."),
    dict(id="jdk.finalize", target="jdk21", sev="warn", kinds="java", cat="사용 중단",
         re=r"\bvoid\s+finalize\s*\(\s*\)|System\.runFinalization\(",
         title="finalize() — JDK 18 에서 제거 예정으로 사용 중단",
         advice="try-with-resources 나 java.lang.ref.Cleaner 로 바꿉니다."),
    dict(id="jdk.boxctor", target="jdk21", sev="info", kinds="java", cat="사용 중단",
         re=r"\bnew\s+(Integer|Long|Short|Byte|Double|Float|Boolean|Character)\s*\(",
         title="new Integer() 같은 기본형 래퍼 생성자 — 제거 예정",
         advice="Integer.valueOf() 등으로 바꿉니다. 컴파일 경고만 나고 아직 동작합니다."),
    dict(id="jdk.applet", target="jdk21", sev="warn", kinds="java", cat="사용 중단",
         re=r"\bjava\.applet\b|\bJApplet\b",
         title="Applet API — 제거 예정, 브라우저도 지원 안 함",
         advice="애플릿 화면은 웹 화면으로 다시 만들어야 합니다."),
    dict(id="jdk.reflect", target="jdk21", sev="info", kinds="java", cat="JDK 내부 API",
         re=r"\.setAccessible\(\s*true\s*\)",
         title="setAccessible(true) — JDK 클래스 대상이면 JDK 17 부터 실패",
         advice="자기 프로젝트 클래스라면 문제없습니다. java.* 클래스의 private 필드·메서드에 쓰면 InaccessibleObjectException 이 나므로 --add-opens 를 주거나 공개 API 로 바꿉니다."),
    # Spring Boot 3 (jakarta)
    dict(id="boot3.jakarta", target="boot3", sev="critical", kinds="java", cat="Spring Boot 3",
         re=r"\bjavax\.(servlet|persistence|validation|transaction|ws\.rs|faces|ejb|mail|websocket|inject|el|jms|batch|json)\b",
         title="javax.* → jakarta.* — Spring Boot 3·Spring 6 필수",
         advice="import 를 jakarta.* 로 바꿉니다(OpenRewrite 의 javax→jakarta 변환으로 대부분 자동). JSP 의 taglib·web.xml 네임스페이스와 Tomcat 10 이상도 함께 바꿉니다."),
    # Linux
    dict(id="linux.jni", target="linux", sev="warn", kinds="java", cat="네이티브",
         re=r"System\.(loadLibrary|load)\(|\bnative\s+[\w<>\[\]]+\s+\w+\s*\(",
         title="JNI 네이티브 코드 호출 — Linux x86_64 용으로 다시 빌드 필요",
         advice="SPARC·POWER·PA-RISC 용 .so 는 Linux 에서 쓸 수 없습니다. C 소스로 다시 빌드하거나 업체 Linux 판을 받습니다. 바이트 순서(빅엔디언) 가정도 확인합니다."),
    dict(id="linux.endian", target="linux", sev="warn", kinds="java", cat="네이티브",
         re=r"ByteOrder\.nativeOrder\(\)",
         title="플랫폼 바이트 순서 사용 — 빅엔디언(SPARC·POWER) → 리틀엔디언(x86)",
         advice="같은 코드가 Linux 에서 다른 바이트 순서로 읽고 씁니다. Unix 에서 만든 바이너리 파일을 읽으면 ByteOrder.BIG_ENDIAN 을 명시합니다."),
    dict(id="linux.exec", target="linux", sev="warn", kinds="java", cat="외부 명령",
         re=r"Runtime\.getRuntime\(\)\.exec\(|new\s+ProcessBuilder\(",
         title="외부 명령 실행 — 명령·옵션·경로가 Linux 에 있는지 확인",
         advice="ksh·nawk·/usr/xpg4 명령이나 Unix 전용 옵션(ps -o 등)을 쓰면 Linux 에서 실패하거나 결과 형식이 달라집니다."),
    dict(id="linux.path", target="linux", sev="warn", kinds="any", cat="경로",
         re=r"(?<![\w.])/(export/home|usr/openwin|usr/ucb|usr/xpg4|usr/sfw|opt/IBM|usr/lpp|opt/SUNW\w*|usr/ccs|var/opt/SUNW|opt/hpws|usr/contrib|usr/local/jdk1\.[5-8]|usr/java[5-8]|usr/jdk/instances|usr/j2se)\b",
         title="Unix 전용 경로",
         advice="Linux 에는 없는 경로입니다(Solaris /export/home·/usr/openwin, AIX /usr/lpp·/opt/IBM 등). 설정 값이나 환경 변수로 빼고 Linux 경로로 바꿉니다. 글꼴 경로는 보고서·PDF 출력에 영향을 줍니다."),
    dict(id="linux.shell", target="linux", sev="warn", kinds="script", cat="셸 스크립트", line1=True,
         re=r"^#!\s*/(usr/)?(bin|sbin)/(ksh|ksh93|csh|tcsh)\b|^#!\s*/usr/xpg4/|^#!\s*/sbin/sh\b",
         title="ksh·csh 스크립트 — Linux 기본 셸은 bash",
         advice="Linux 에 ksh(ksh93·mksh)를 설치하거나 bash 로 바꿉니다. csh 문법(setenv·foreach)은 bash 로 옮겨 써야 합니다."),
    dict(id="linux.cmd", target="linux", sev="warn", kinds="script", cat="셸 스크립트",
         re=r"(?<![\w./-])(nawk|/usr/xpg4/bin/\w+|/usr/ucb/\w+|psrinfo|prtconf|prtdiag|prstat|pfiles|pargs|ptree|truss|svcadm|svcs|pkginfo|pkgadd|isainfo|lsdev|lsattr|lscfg|oslevel|errpt|topas|smitty|lsps|bdf|swlist|ioscan|ndd|startsrc|stopsrc|lssrc|mkssys)(?![\w-])",
         title="Unix 전용 명령",
         advice="Linux 대체 명령으로 바꿉니다(prstat → top, truss → strace, bdf → df -h, nawk → awk, psrinfo → nproc·lscpu, svcadm·startsrc → systemctl)."),
    dict(id="linux.service", target="linux", sev="info", kinds="any", cat="운영 환경",
         re=r"svc_bundle|svccfg\s|mkssys\s|/etc/inittab|/etc/rc\d\.d|/etc/init\.d/",
         title="서비스 등록(SMF·SRC·init.d) — Linux 는 systemd",
         advice="기동·종료 스크립트를 systemd 유닛(.service)으로 옮기고 재시작 정책·ulimit·환경 변수를 유닛에 적습니다."),
    # JVM 옵션 (설정·스크립트)
    dict(id="jvm.removed", target="jdk21", sev="critical", kinds="script,config", cat="JVM 옵션",
         re=r"-XX:[+-]?(UseConcMarkSweepGC|UseParNewGC|CMS\w+|MaxPermSize|PermSize|PrintGCDateStamps|PrintGCTimeStamps|PrintGCApplicationStoppedTime|PrintHeapAtGC|PrintTenuringDistribution|UseGCLogFileRotation|NumberOfGCLogFiles|GCLogFileSize|AggressiveOpts|UseBiasedLocking|UseSplitVerifier|UseStringCache|UseCompressedStrings|UseAdaptiveSizePolicyWithSystemGC)\b|-Xincgc\b|-XX:\+?PrintGCDetails\b|(?<![\w-])-d(32|64)(?![\w-])",
         title="JDK 21 에서 없어진 JVM 옵션",
         advice="JDK 21 은 이런 옵션을 경고 후 무시하거나 'Unrecognized VM option' 으로 기동을 거부합니다. GC 는 G1(기본)을, GC 로그는 -Xlog:gc*:file=gc.log:time,uptime:filecount=5,filesize=20m 을 씁니다."),
    dict(id="jvm.dirs", target="jdk21", sev="critical", kinds="script,config", cat="JVM 옵션",
         re=r"-Djava\.(endorsed|ext)\.dirs\b|-Xbootclasspath/p\b",
         title="java.endorsed.dirs·java.ext.dirs·-Xbootclasspath/p — JDK 9 부터 기동 실패",
         advice="해당 jar 를 일반 클래스패스(또는 WEB-INF/lib)에 넣고, JDK 클래스를 덮어쓰던 것이면 --patch-module 이나 최신 라이브러리로 바꿉니다."),
    dict(id="jvm.ibm", target="linux", sev="critical", kinds="script,config", cat="JVM 옵션",
         re=r"(?<![\w-])-X(gcpolicy|shareclasses|jit|quickstart|dump|verbosegclog|compressedrefs|nocompressedrefs|lp\b|softrefthreshold|disableexplicitgc|mxcl|aggressive)",
         title="IBM J9 전용 JVM 옵션 — OpenJDK(HotSpot)에서 기동 실패",
         advice="HotSpot 옵션으로 바꿉니다(예: -Xgcpolicy:gencon → 기본 G1, -Xverbosegclog → -Xlog:gc*, -Xdump → -XX:+HeapDumpOnOutOfMemoryError)."),
    dict(id="jvm.illegal", target="jdk21", sev="warn", kinds="script,config", cat="JVM 옵션",
         re=r"--illegal-access\b",
         title="--illegal-access — JDK 17 에서 무시됨",
         advice="필요한 패키지마다 --add-opens 모듈/패키지=ALL-UNNAMED 를 적습니다."),
    dict(id="jvm.secmgr", target="jdk21", sev="warn", kinds="script,config", cat="JVM 옵션",
         re=r"-Djava\.security\.manager\b(?!=allow)",
         title="-Djava.security.manager — JDK 21 에서는 =allow 또는 정책 확인 필요",
         advice="SecurityManager 는 사용 중단되었습니다. 계속 쓰면 경고가 나고 JDK 24 부터는 켤 수 없습니다."),
]
RULE_BY_ID = {r["id"]: r for r in RULES}
for r in RULES:
    r["rx"] = re.compile(r["re"], r.get("flags", 0) | re.M)
    r["dep_rx"] = re.compile(r["dep"], re.I) if r.get("dep") else None
    r["kindset"] = set(r["kinds"].split(","))

# 라이브러리 최소 버전 — (이름 정규식, 최소 버전, 심각도, 목표, 제목, 안내)
LIBS = [
    ("lib.spring", r"spring-(core|context|webmvc|beans)", (5, 3), "critical", "jdk21", "Spring Framework {v} — JDK 21 지원은 5.3 이상",
     "Spring Framework 5.3.x(Boot 2.7)로 올립니다. 4.x 이하는 JDK 21 공식 지원이 없습니다."),
    ("lib.boot", r"spring-boot(-starter[\w-]*|-autoconfigure)?", (2, 7), "critical", "jdk21", "Spring Boot {v} — JDK 21 지원은 2.7 이상",
     "Spring Boot 2.7.x(JDK 8~21) 또는 3.x(JDK 17 이상)로 올립니다."),
    ("lib.lombok", r"lombok", (1, 18, 30), "critical", "jdk21", "Lombok {v} — JDK 21 컴파일은 1.18.30 이상",
     "1.18.30 미만은 JDK 21 에서 컴파일 오류가 납니다. 1.18.30 이상으로 올립니다."),
    ("lib.jacoco", r"(org\.)?jacoco[\w.-]*|jacoco-maven-plugin", (0, 8, 11), "warn", "jdk21", "JaCoCo {v} — Java 21 클래스는 0.8.11 이상",
     "테스트 커버리지 단계가 실패합니다. 0.8.11 이상으로 올립니다."),
    ("lib.asm", r"asm|asm-all", (9, 5), "warn", "jdk21", "ASM {v} — Java 21 클래스는 9.5 이상",
     "바이트코드를 다루는 라이브러리가 Java 21 클래스를 못 읽습니다. 9.5 이상으로 올립니다(이 라이브러리를 쓰는 상위 라이브러리도 확인)."),
    ("lib.aspectj", r"aspectj(weaver|rt|tools)", (1, 9, 21), "warn", "jdk21", "AspectJ {v} — Java 21 은 1.9.21 이상",
     "로드타임 위빙·AspectJ 컴파일을 쓰면 1.9.21 이상으로 올립니다."),
    ("lib.compiler", r"maven-compiler-plugin", (3, 8), "warn", "jdk21", "maven-compiler-plugin {v} — 3.8 이상 권장",
     "3.11 이상으로 올리고 <maven.compiler.release>21</maven.compiler.release> 을 씁니다."),
    ("lib.surefire", r"maven-surefire-plugin|maven-failsafe-plugin", (2, 22), "warn", "jdk21", "Surefire·Failsafe {v} — 2.22 이상 권장",
     "JUnit 5·JDK 21 에서 테스트가 실행되지 않거나 실패할 수 있습니다. 3.x 로 올립니다."),
]
LIBS = [(lid, re.compile(rf"^({p})$", re.I), mv, sev, tgt, ti, ad) for lid, p, mv, sev, tgt, ti, ad in LIBS]

ELF_MACHINE = {2: "SPARC", 18: "SPARC32+", 43: "SPARC V9", 20: "PowerPC", 21: "PowerPC64", 15: "PA-RISC", 50: "IA-64(Itanium)",
               3: "x86", 62: "x86_64", 183: "AArch64", 40: "ARM", 8: "MIPS", 22: "S/390"}
LINUX_OK = {"x86_64", "AArch64"}


def vtuple(s):
    nums = re.findall(r"\d+", s or "")
    return tuple(int(x) for x in nums[:4]) if nums else None


def vless(v, mn):
    if v is None:
        return False
    return v[:len(mn)] < mn


def fix_zip_name(info):
    """한글 파일 이름: UTF-8 표시가 없는 zip(Windows 탐색기 등)은 cp949 일 가능성이 큼"""
    name = info.filename
    if info.flag_bits & 0x800:
        return name
    try:
        raw = name.encode("cp437")
    except UnicodeEncodeError:
        return name
    for enc in ("utf-8", "cp949"):
        try:
            return raw.decode(enc)
        except UnicodeDecodeError:
            pass
    return name


def members(path):
    """(이름, 크기, 읽기 함수) — 압축을 풀어 디스크에 쓰지 않음"""
    if zipfile.is_zipfile(path):
        zf = zipfile.ZipFile(path)
        for info in zf.infolist():
            if info.is_dir():
                continue
            yield fix_zip_name(info), info.file_size, (lambda n, i=info: zf.open(i).read(n))
        return
    try:
        tf = tarfile.open(path, "r:*")
    except tarfile.TarError:
        raise SystemExit("zip 또는 tar(.tar·.tar.gz·.tgz) 파일이 아닙니다.")
    for m in tf:
        if not m.isfile():  # 링크·장치 파일은 무시
            continue
        yield m.name, m.size, (lambda n, mm=m: tf.extractfile(mm).read(n))


def kind_of(name, head):
    low = name.lower()
    base = low.rsplit("/", 1)[-1]
    ext = os.path.splitext(base)[1]
    if ext in JAVA_EXT:
        return "java"
    if ext in NATIVE_EXT or re.search(r"\.so(\.\d+)+$", base):
        return "native"
    if ext in SCRIPT_EXT or head.startswith(b"#!") or (SCRIPT_NAMES.search(low) and ext in ("", ".sh", ".bat", ".cmd")):
        return "script"
    if base in ("pom.xml", "dockerfile", "procfile", "jvm.options", "crontab") or ext in CONFIG_EXT:
        return "config"
    if base.startswith("crontab") or ext == ".cron":
        return "config"
    return None


def decode(b):
    if b.isascii():
        return b.decode("ascii"), "ascii"
    try:
        return b.decode("utf-8"), "utf-8"
    except UnicodeDecodeError:
        pass
    try:
        return b.decode("cp949"), "euc-kr"
    except UnicodeDecodeError:
        return b.decode("latin-1"), "unknown"


def native_arch(b):
    if b[:4] == b"\x7fELF" and len(b) >= 20:
        order = "little" if b[5] == 1 else "big"
        return ELF_MACHINE.get(int.from_bytes(b[18:20], order), f"ELF machine {int.from_bytes(b[18:20], order)}"), order
    if b[:2] in (b"\x01\xdf", b"\x01\xf7"):
        return "AIX XCOFF(POWER)", "big"
    if b[:4] in (b"\x02\x10\x01\x0e", b"\x02\x14\x01\x0e", b"\x02\x10\x01\x07", b"\x02\x14\x01\x07", b"\x02\x10\x01\x08", b"\x02\x14\x01\x08"):
        return "HP-UX SOM(PA-RISC)", "big"
    if b[:2] == b"MZ":
        return "Windows DLL", "little"
    if b[:7] == b"!<arch>":
        return "정적 라이브러리(.a)", "-"
    return None, None


GETBYTES_RX = re.compile(r"\.getBytes\(\s*\)")
RECV_RX = re.compile(r"(\"(?:[^\"\\]|\\.)*\"|[\w$]+(?:\(\s*\))?)\s*$")
STRVAR_RX = re.compile(r"\bString\s+([A-Za-z_$][\w$]*)\s*[=;,)]")


def charset_hit(line, strvars):
    """jdk.charset: getBytes() 는 받는 쪽이 문자열일 때만 — MultipartFile.getBytes() 같은 건 문자셋과 무관(12-26 실제 프로젝트 오탐)"""
    other = GETBYTES_RX.sub("", line)
    if RULE_BY_ID["jdk.charset"]["rx"].search(other):
        return True
    for m in GETBYTES_RX.finditer(line):
        r = RECV_RX.search(line[:m.start()])
        if not r:
            continue
        recv = r.group(1)
        if recv.startswith('"') or recv.endswith(("toString()", "trim()", "strip()", "toUpperCase()", "toLowerCase()")) or recv in strvars:
            return True
    return False


def is_comment(line):
    s = line.lstrip()
    return s.startswith("//") or s.startswith("*") or s.startswith("/*") or s.startswith("<!--")


def strip_script_comment(line):
    s = line.lstrip()
    return "" if s.startswith("#") and not s.startswith("#!") else line


def scan(path, targets, boot3):
    t0 = time.time()
    tg = set(targets) | ({"boot3"} if boot3 else set())
    rules = [r for r in RULES if r["target"] in tg]
    hits = {r["id"]: {"count": 0, "files": set(), "hits": []} for r in rules}
    enc = {"ascii": 0, "utf-8": 0, "euc-kr": 0, "unknown": 0}
    enc_files = []
    natives = []
    jars = []
    build_texts = []          # 의존성 확인용(빌드 파일 전체 글자)
    poms, gradles, wrappers = [], [], []
    counts = {"files": 0, "java": 0, "script": 0, "config": 0, "native": 0, "jar": 0, "class": 0, "skipped": 0}
    class_majors = {}
    total = 0
    truncated = False
    for name, size, read in members(path):
        counts["files"] += 1
        if counts["files"] > MAX_MEMBERS:
            truncated = True
            break
        name = re.sub(r"^(\./)+", "", name.replace("\\", "/")).lstrip("/")
        parts = name.split("/")
        if any(p in SKIP_DIRS for p in parts[:-1]):
            counts["skipped"] += 1
            continue
        low = name.lower()
        if low.endswith(".jar"):
            counts["jar"] += 1
            jars.append(name)
            continue
        if low.endswith(".class"):
            counts["class"] += 1
            if total < MAX_TOTAL:
                h = read(8)
                total += 8
                if len(h) == 8 and h[:4] == b"\xca\xfe\xba\xbe":
                    mj = int.from_bytes(h[6:8], "big")
                    class_majors[mj] = class_majors.get(mj, 0) + 1
            continue
        if total >= MAX_TOTAL:
            truncated = True
            break
        head = read(64) if size else b""
        k = kind_of(name, head)
        if k == "native":
            counts["native"] += 1
            arch, order = native_arch(head)
            natives.append({"file": name, "arch": arch or "알 수 없음", "endian": order or "-",
                            "linuxOk": arch in LINUX_OK})
            total += 64
            continue
        if k is None or size > MAX_TEXT:
            if k and size > MAX_TEXT:
                counts["skipped"] += 1
            continue
        data = read(MAX_TEXT + 1)
        total += len(data)
        text, e = decode(data)
        counts[k] += 1
        enc[e] += 1
        if e in ("euc-kr", "unknown") and len(enc_files) < 500:
            enc_files.append({"file": name, "encoding": e})
        base = low.rsplit("/", 1)[-1]
        if base == "pom.xml":
            poms.append((name, text))
        if base in ("build.gradle", "build.gradle.kts", "settings.gradle", "gradle.properties"):
            gradles.append((name, text))
        if base == "gradle-wrapper.properties":
            wrappers.append((name, text))
        if base in ("pom.xml", "build.gradle", "build.gradle.kts", "ivy.xml", "build.xml"):
            build_texts.append(text)
        lines = text.splitlines()
        strvars = set(STRVAR_RX.findall(text)) if k == "java" else set()
        for r in rules:
            if "any" not in r["kindset"] and k not in r["kindset"]:
                continue
            h = hits[r["id"]]
            scope = lines[:1] if r.get("line1") else lines
            for i, line in enumerate(scope, 1):
                if k == "java" and is_comment(line):
                    continue
                if k == "script":
                    line = strip_script_comment(line)
                if not line or not r["rx"].search(line):
                    continue
                if r["id"] == "jdk.charset" and not charset_hit(line, strvars):
                    continue
                h["count"] += 1
                h["files"].add(name)
                if len(h["hits"]) < MAX_HITS:
                    h["hits"].append({"file": name, "line": i, "text": line.strip()[:200]})

    deps_text = "\n".join(build_texts) + "\n" + "\n".join(jars)
    findings = []
    for r in rules:
        h = hits[r["id"]]
        if not h["count"]:
            continue
        sev = r["sev"]
        note = None
        if r["dep_rx"] and r["dep_rx"].search(deps_text):
            sev, note = "info", "빌드 파일·라이브러리에 대체 의존성이 이미 있어 참고로 낮춤"
        findings.append({"id": r["id"], "target": r["target"], "severity": sev, "category": r["cat"], "title": r["title"],
                         "advice": r["advice"], "note": note, "count": h["count"], "fileCount": len(h["files"]), "hits": h["hits"]})

    project, extra = build_info(poms, gradles, wrappers, jars, tg)
    findings += extra
    # 인코딩·네이티브
    if "linux" in tg or "jdk21" in tg:
        if enc["euc-kr"]:
            findings.append({"id": "enc.euckr", "target": "linux" if "linux" in tg else "jdk21", "severity": "critical", "category": "인코딩",
                             "title": "UTF-8 이 아닌 글자 파일(EUC-KR 로 보임)",
                             "advice": "소스·설정·SQL 파일이 EUC-KR 입니다. Linux 기본 로캘(UTF-8)과 JDK 18 이후 기본 인코딩(UTF-8)이 겹쳐 한글이 깨질 수 있습니다. 파일을 UTF-8 로 바꾸고 빌드의 sourceEncoding 도 UTF-8 로 맞춥니다(DB·연계 파일 인코딩은 따로 확인).",
                             "note": None, "count": enc["euc-kr"], "fileCount": enc["euc-kr"],
                             "hits": [{"file": f["file"], "line": 0, "text": ""} for f in enc_files if f["encoding"] == "euc-kr"][:MAX_HITS]})
    if "linux" in tg:
        bad = [n for n in natives if not n["linuxOk"] and n["arch"] != "Windows DLL"]
        if bad:
            findings.append({"id": "native.arch", "target": "linux", "severity": "critical", "category": "네이티브",
                             "title": "Linux x86_64 에서 못 쓰는 네이티브 라이브러리",
                             "advice": "SPARC·POWER·PA-RISC 등 다른 CPU 용으로 만든 파일입니다. Linux x86_64 용으로 다시 빌드하거나 업체에서 Linux 판을 받습니다.",
                             "note": None, "count": len(bad), "fileCount": len(bad),
                             "hits": [{"file": n["file"], "line": 0, "text": f'{n["arch"]} · {n["endian"]}'} for n in bad][:MAX_HITS]})
    project["classMajors"] = {str(k): v for k, v in sorted(class_majors.items())}

    order = {"critical": 0, "warn": 1, "info": 2}
    findings.sort(key=lambda f: (order[f["severity"]], -f["fileCount"], f["id"]))
    summary = {s: sum(1 for f in findings if f["severity"] == s) for s in order}
    summary["hits"] = sum(f["count"] for f in findings)
    summary["files"] = len({h["file"] for f in findings for h in f["hits"]})
    return {
        "version": VERSION, "targets": sorted(tg), "scannedAt": time.strftime("%Y-%m-%dT%H:%M:%S%z"),
        "seconds": round(time.time() - t0, 2), "truncated": truncated,
        "counts": counts, "project": project, "summary": summary, "findings": findings,
        "encoding": {**enc, "files": enc_files}, "natives": natives,
    }


def props_of(text):
    m = re.search(r"<properties>(.*?)</properties>", text, re.S)
    return dict(re.findall(r"<([\w.\-]+)>\s*([^<]*?)\s*</\1>", m.group(1))) if m else {}


def resolve(v, props):
    for _ in range(3):
        v2 = re.sub(r"\$\{([\w.\-]+)\}", lambda m: props.get(m.group(1), m.group(0)), v)
        if v2 == v:
            break
        v = v2
    return v


def build_info(poms, gradles, wrappers, jars, tg):
    """빌드 도구·자바 버전·Spring 버전, 그리고 라이브러리 버전 문제"""
    info = {"build": [], "javaVersion": None, "springBoot": None, "spring": None, "buildFiles": [], "libs": []}
    libs = []   # (이름, 버전, 출처)
    java_hits = []
    if poms:
        info["build"].append("Maven")
    if gradles:
        info["build"].append("Gradle")
    if not poms and not gradles and any("WEB-INF/lib/" in j for j in jars):
        info["build"].append("WEB-INF/lib(빌드 도구 없음)")
    enc_hits = []
    allprops = {}
    for name, text in poms:
        allprops.update(props_of(text))
    for name, text in poms:
        info["buildFiles"].append(name)
        props = {**allprops, **props_of(text)}
        se = props.get("project.build.sourceEncoding")
        if se and resolve(se, props).replace("-", "").upper() not in ("UTF8",):
            enc_hits.append({"file": name, "line": 0, "text": f"<project.build.sourceEncoding>{se}</project.build.sourceEncoding>"})
        for key in ("maven.compiler.release", "maven.compiler.source", "maven.compiler.target", "java.version", "jdk.version", "java.source.version"):
            if key in props:
                java_hits.append((name, f"<{key}>{props[key]}</{key}>", resolve(props[key], props)))
        for m in re.finditer(r"<(source|target|release)>\s*([^<]+?)\s*</\1>", text):
            java_hits.append((name, m.group(0), resolve(m.group(2), props)))
        pm = re.search(r"<parent>\s*<groupId>\s*org\.springframework\.boot\s*</groupId>\s*<artifactId>\s*spring-boot-starter-parent\s*</artifactId>\s*<version>\s*([^<]+?)\s*</version>", text, re.S)
        if pm:
            libs.append(("spring-boot", resolve(pm.group(1), props), name))
        for m in re.finditer(r"<(dependency|plugin)>(.*?)</\1>", text, re.S):
            body = m.group(2)
            a = re.search(r"<artifactId>\s*([^<]+?)\s*</artifactId>", body)
            v = re.search(r"<version>\s*([^<]+?)\s*</version>", body)
            if a and v:
                libs.append((a.group(1), resolve(v.group(1), props), name))
        for key in ("spring.version", "org.springframework-version", "spring-framework.version", "springframework.version"):
            if key in props:
                libs.append(("spring-core", resolve(props[key], props), name))
        for key in ("spring-boot.version", "spring.boot.version"):
            if key in props:
                libs.append(("spring-boot", resolve(props[key], props), name))
        for key in ("lombok.version",):
            if key in props:
                libs.append(("lombok", resolve(props[key], props), name))
    for name, text in gradles:
        info["buildFiles"].append(name)
        for m in re.finditer(r"options\.encoding\s*=\s*['\"]([\w-]+)['\"]", text):
            if m.group(1).replace("-", "").upper() != "UTF8":
                enc_hits.append({"file": name, "line": 0, "text": m.group(0)})
        for m in re.finditer(r"(sourceCompatibility|targetCompatibility)\s*=\s*['\"]?(JavaVersion\.VERSION_)?([\d._]+)['\"]?", text):
            java_hits.append((name, m.group(0), m.group(3).replace("_", ".")))
        for m in re.finditer(r"languageVersion\s*(=|\.set\()\s*JavaLanguageVersion\.of\(\s*(\d+)", text):
            java_hits.append((name, m.group(0), m.group(2)))
        for m in re.finditer(r"id\s*\(?\s*['\"]org\.springframework\.boot['\"]\s*\)?\s*version\s*['\"]([^'\"]+)['\"]", text):
            libs.append(("spring-boot", m.group(1), name))
        for m in re.finditer(r"['\"]([\w.\-]+):([\w.\-]+):([\w.\-]+)['\"]", text):
            libs.append((m.group(2), m.group(3), name))
        for m in re.finditer(r"(springBootVersion|spring_boot_version|lombokVersion)\s*=\s*['\"]([^'\"]+)['\"]", text):
            libs.append(("spring-boot" if "oot" in m.group(1) else "lombok", m.group(2), name))
    for name, text in wrappers:
        m = re.search(r"gradle-([\d.]+)-(bin|all)\.zip", text)
        if m:
            info["gradle"] = m.group(1)
            libs.append(("gradle", m.group(1), name))
    for j in jars:
        base = j.rsplit("/", 1)[-1][:-4]
        m = re.match(r"^(.+?)-(\d+(\.\d+)*)([.\-_].*)?$", base)
        if m:
            libs.append((m.group(1), m.group(2), j))
    if java_hits:
        info["javaVersion"] = sorted({h[2] for h in java_hits})
    seen = set()
    extra = []
    issues = {}
    for a, v, src in libs:
        if (a, v) in seen:
            continue
        seen.add((a, v))
        if len(info["libs"]) < 400:
            info["libs"].append({"name": a, "version": v, "from": src})
        if a == "spring-boot" and not info["springBoot"]:
            info["springBoot"] = v
        if a in ("spring-core", "spring-context", "spring-webmvc") and not info["spring"]:
            info["spring"] = v
        if a == "gradle" and "jdk21" in tg and vless(vtuple(v), (8, 5)):
            issues.setdefault("lib.gradle", {"title": f"Gradle {v} — JDK 21 로 실행하려면 8.5 이상", "tpl": "Gradle {v} — JDK 21 로 실행하려면 8.5 이상", "v": v, "sev": "critical", "target": "jdk21",
                                             "advice": "gradle-wrapper.properties 의 distributionUrl 을 8.5 이상으로 올립니다(gradle wrapper --gradle-version 8.x).", "hits": []})["hits"].append({"file": src, "line": 0, "text": f"gradle {v}"})
            continue
        for lid, rx, mn, sev, tgt, title, advice in LIBS:
            if tgt in tg and rx.match(a) and vless(vtuple(v), mn):
                it = issues.setdefault(lid, {"title": title.format(v=v), "tpl": title, "v": v, "sev": sev, "target": tgt, "advice": advice, "hits": []})
                it["hits"].append({"file": src, "line": 0, "text": f"{a} {v}"})
                break
    if "boot3" in tg and info["springBoot"] and vless(vtuple(info["springBoot"]), (3, 0)):
        issues["lib.boot3"] = {"title": f"Spring Boot {info['springBoot']} → 3.x 전환", "tpl": "Spring Boot {v} → 3.x 전환", "v": info["springBoot"], "sev": "warn", "target": "boot3",
                               "advice": "Boot 3 는 Java 17 이상·Jakarta EE 9 이상이 필요합니다. 먼저 2.7 최신으로 올려 사용 중단 경고를 정리한 뒤 3.x 로 갑니다(spring-boot-properties-migrator 로 바뀐 설정 이름 확인).",
                               "hits": [{"file": info["buildFiles"][0] if info["buildFiles"] else "", "line": 0, "text": f"spring-boot {info['springBoot']}"}]}
    for key, it in issues.items():
        extra.append({"id": key, "target": it["target"], "severity": it["sev"], "category": "라이브러리 버전",
                      "title": it["title"], "titleTpl": it["tpl"], "vars": {"v": it["v"]}, "advice": it["advice"], "note": None, "count": len(it["hits"]),
                      "fileCount": len({h["file"] for h in it["hits"]}), "hits": it["hits"][:MAX_HITS]})
    if enc_hits and ("jdk21" in tg or "linux" in tg):
        extra.append({"id": "build.encoding", "target": "jdk21" if "jdk21" in tg else "linux", "severity": "warn", "category": "인코딩",
                      "title": "빌드의 소스 인코딩이 UTF-8 이 아님", "note": None,
                      "advice": "소스 파일을 UTF-8 로 바꾼 뒤 project.build.sourceEncoding(Gradle 은 options.encoding)을 UTF-8 로 맞춥니다. 파일만 바꾸고 설정을 그대로 두면 한글이 깨집니다.",
                      "count": len(enc_hits), "fileCount": len({h["file"] for h in enc_hits}), "hits": enc_hits[:MAX_HITS]})
    old_java = [h for h in java_hits if vtuple(h[2]) and vtuple(h[2])[0] < 21]
    if old_java and "jdk21" in tg:
        extra.append({"id": "build.java", "target": "jdk21", "severity": "warn", "category": "빌드 설정",
                      "title": "빌드의 자바 버전 설정", "note": None,
                      "advice": "Maven 은 <maven.compiler.release>21</maven.compiler.release>(source·target 대신 release), Gradle 은 java { toolchain { languageVersion = JavaLanguageVersion.of(21) } } 로 바꿉니다.",
                      "count": len(old_java), "fileCount": len({h[0] for h in old_java}),
                      "hits": [{"file": h[0], "line": 0, "text": h[1][:200]} for h in old_java][:MAX_HITS]})
    return info, extra


def main():
    for st in (sys.stdout, sys.stderr):
        try:
            st.reconfigure(encoding="utf-8")  # Windows 콘솔(cp949)에서도 한국어·기호 출력
        except (AttributeError, ValueError):
            pass
    ap = argparse.ArgumentParser(description="Java·Spring 프로젝트 마이그레이션 진단 (코드 실행 없음)")
    ap.add_argument("archive", help="프로젝트 압축 파일 (.zip·.tar·.tar.gz·.tgz)")
    ap.add_argument("--targets", default="jdk21,linux", help="jdk21,linux 중 하나 이상 (쉼표)")
    ap.add_argument("--boot3", action="store_true", help="Spring Boot 3(jakarta) 전환까지 점검")
    ap.add_argument("--out", help="보고서 JSON 경로 (없으면 표준 출력)")
    a = ap.parse_args()
    targets = [t.strip() for t in a.targets.split(",") if t.strip()]
    if not targets or any(t not in ("jdk21", "linux") for t in targets):
        ap.error("--targets 는 jdk21, linux 중에서 고릅니다")
    try:
        rep = scan(a.archive, targets, a.boot3)
    except (zipfile.BadZipFile, tarfile.TarError, EOFError, OSError) as ex:
        print(f"압축 파일을 읽을 수 없습니다: {ex}", file=sys.stderr)
        return 2
    s = json.dumps(rep, ensure_ascii=False, indent=1)
    if a.out:
        tmp = a.out + ".tmp"
        with open(tmp, "w", encoding="utf-8") as f:
            f.write(s)
        os.replace(tmp, a.out)
        print(f"MIGRATE_RESULT critical={rep['summary']['critical']} warn={rep['summary']['warn']} info={rep['summary']['info']} files={rep['counts']['files']} seconds={rep['seconds']}")
    else:
        sys.stdout.reconfigure(encoding="utf-8")
        print(s)
    return 0


if __name__ == "__main__":
    sys.exit(main())
