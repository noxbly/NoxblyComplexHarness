'use client';

import { useT } from '@/components/I18nProvider';

/**
 * 마이그레이션 시작 화면의 진단 목표별 안내 (2026-12-26) — 목표마다 진단이 찾는 것, 자동으로 바꾸는 것,
 * 진단 뒤 상세 화면에서 이어지는 탭을 보여 준다. 고른 목표는 강조, 고르지 않은 목표는 흐리게.
 */
type Sel = { jdk21: boolean; linux: boolean; boot3: boolean };

const GUIDE: { key: keyof Sel; title: string; find: string[]; auto: string[]; next: string[]; note?: string }[] = [
  {
    key: 'jdk21',
    title: 'JDK 1.8 → 21',
    find: [
      'JDK 11 이후 빠진 API — JAXB·JAX-WS·Activation·javax.annotation·CORBA·Nashorn',
      'JDK 내부 API — sun.misc.BASE64Encoder·Unsafe·sun.* 클래스',
      '없어진 JVM 옵션 — CMS·PermSize·PrintGC*·보안 관리자',
      'JDK 21 을 지원하지 않는 낮은 판 — Spring 5.3·Boot 2.7·Lombok 1.18.30·Gradle 8.5 미만 등',
      '실행은 되지만 결과가 바뀌는 곳 — "KST" 시간대·Locale·기본 문자 집합(UTF-8)·TLS 기본값',
    ],
    auto: [
      '빌드의 자바 버전을 21 로, 라이브러리·플러그인 판 올리기',
      '빠진 모듈 의존성 넣기, sun.misc.BASE64 → java.util.Base64, new Integer() → valueOf()',
      '"KST" → "Asia/Seoul", 없어진 JVM 옵션 지우기',
    ],
    next: ['자동 변환', 'Spring 판 올리기', 'JDK 21 빌드 확인', '남은 오류 고치기'],
    note: '빌드 확인에서 남은 컴파일 오류·테스트 실패는 "남은 오류 고치기"에서 이 PC 의 모델이 고칩니다(테스트 코드는 바꾸지 않음).',
  },
  {
    key: 'linux',
    title: 'Unix(AIX·Solaris·HP-UX) → Linux',
    find: [
      'IBM J9 전용 JVM 옵션·API',
      'JNI 네이티브 라이브러리·바이트 순서(빅 엔디언)에 기대는 코드',
      'Runtime.exec 로 부르는 외부 명령, /opt·/usr/ucb 같은 고정 경로',
      'ksh·csh 문법과 Unix 전용 명령 — nawk·psrinfo·prstat·svcadm 등',
      'EUC-KR 로 저장된 소스·설정·데이터 파일',
    ],
    auto: [
      'J9 옵션 → HotSpot 옵션',
      '결과가 같은 명령만 1:1 로 — nawk → awk, psrinfo | wc -l → nproc, tail +N → tail -n +N',
      '기동 스크립트에서 systemd 서비스 파일 초안 만들기',
    ],
    next: ['자동 변환', 'Linux 전환', '인코딩 변환'],
    note: '출력 형식이 다른 명령은 줄마다 바꿀 방법만 제안합니다. 스크립트 동작은 실제 Linux 서버에서 확인해 주세요.',
  },
  {
    key: 'boot3',
    title: 'Spring Boot 3 전환까지 (javax → jakarta)',
    find: [
      'javax.servlet·persistence·validation 등 jakarta 로 바뀌는 import',
      '지금 쓰는 Spring·Spring Boot 판',
    ],
    auto: [
      'javax.* → jakarta.* (Java·JSP·XML·설정)',
      'Boot 3.5: Security 6 설정·Thymeleaf 3.1·Hibernate 6 방언·바뀐 설정 이름',
      '(선택) Boot 4.2: Spring 7·Security 7 람다 설정·Jackson 3·옮겨진 Boot 클래스',
    ],
    next: ['Spring 판 올리기', 'Boot 3.5 올리기', 'Boot 4.2 올리기', 'JDK 21 빌드 확인'],
    note: 'Boot 3 은 Java 17 이상이라 보통 JDK 21 목표와 함께 고릅니다. Boot 2.7 보다 낮으면 "Spring 판 올리기"를 먼저 합니다.',
  },
];

export default function MigrateGuide({ sel }: { sel: Sel }) {
  const t = useT();
  return (
    <section className="card mg-guide" aria-labelledby="mg-guide-h">
      <h2 id="mg-guide-h" style={{ marginBottom: 4 }}>{t('진단 목표별 작업 안내')}</h2>
      <p className="muted small" style={{ margin: '0 0 12px' }}>
        {t('진단은 코드를 바꾸지 않고 고칠 곳만 찾습니다. 진단이 끝나면 상세 화면의 탭에서 단계를 하나씩 실행하고, 단계마다 결과 압축을 내려받을 수 있습니다.')}
      </p>
      <div className="mg-guide-grid">
        {GUIDE.map((g) => (
          <article key={g.key} className={`mg-guide-col${sel[g.key] ? ' on' : ''}`}>
            <h3>
              {t(g.title)}
              <span className="tag">{sel[g.key] ? t('선택함') : t('선택 안 함')}</span>
            </h3>
            <h4>{t('🔍 진단에서 찾는 것')}</h4>
            <ul>{g.find.map((x) => <li key={x}>{t(x)}</li>)}</ul>
            <h4>{t('🛠 자동으로 바꾸는 것')}</h4>
            <ul>{g.auto.map((x) => <li key={x}>{t(x)}</li>)}</ul>
            <h4>{t('➡️ 진단 뒤 이어지는 탭')}</h4>
            <p className="mg-guide-flow">
              {g.next.map((x, i) => (
                <span key={x}>{i > 0 && <span className="muted" aria-hidden> → </span>}<span className="tag">{t(x)}</span></span>
              ))}
            </p>
            {g.note && <p className="muted small">{t(g.note)}</p>}
          </article>
        ))}
      </div>
      <ul className="muted small mg-notes" style={{ marginTop: 12, marginBottom: 0 }}>
        <li>{t('EUC-KR 파일을 UTF-8 로 바꾸는 규칙은 어느 목표를 골라도 "자동 변환"에 들어 있고, "인코딩 변환" 탭은 섞인 파일·고정 길이 레코드까지 살펴 더 조심스럽게 바꿉니다.')}</li>
        <li>{t('코드를 실제로 실행하는 것은 "JDK 21 빌드 확인"과 "남은 오류 고치기"뿐입니다(이 PC 또는 컨테이너). 나머지 단계는 글자만 바꿉니다.')}</li>
      </ul>
    </section>
  );
}
