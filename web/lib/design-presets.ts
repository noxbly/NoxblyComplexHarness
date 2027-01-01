/**
 * 디자인 프리셋 (2026-12-27 D4, 사용자 요청) — 고르면 참고 디자인 값과 같은 형식(prompts/vision-design.txt)의 글이
 * 디자인 값으로 들어가고(하네스 --design-file), 명세 정리를 켜면 명세의 '## 디자인' 절도 이 값을 따른다.
 * 참고 디자인(이미지·사이트 주소)을 넣으면 그쪽이 먼저라 프리셋은 쓰지 않는다.
 * 글자색·배경 대비는 본문 4.5:1 이상으로 맞춰 둠(강조색은 굵은 큰 글자·버튼용). 화면(클라이언트)·서버 둘 다 이 파일을 씀.
 */
export interface DesignPreset {
  id: string; name: string; desc: string; swatches: string[]; text: string;
  /** 12-28 디자인 메뉴 2단계: 같은 프리셋으로 그림을 그릴 때 영어 프롬프트 끝에 붙이는 화풍(색·빛·분위기) — 화면과 배경 그림의 색을 맞춤 */
  image: string;
}

export const DESIGN_PRESETS: DesignPreset[] = [
  {
    id: 'glass', name: '유리', desc: '그라데이션·사진 위 반투명 유리 카드, 흰 글자·넓은 자간', swatches: ['#2f4f73', '#1f3f4c', '#ffffff', '#ffe08a'],
    image: 'deep navy blue and teal color palette, soft gradient light, gentle bokeh, calm evening mood, cinematic, uncluttered center',
    text: `분위기: 사진·그라데이션 배경 위 가운데 반투명 유리 카드(고급 카페·랜딩)
배경색: #2f4f73
배경 종류: 그라데이션 (#2f4f73 → #1f3f4c, 위에서 아래) — 결과용 배경 사진을 올렸으면 그 사진 위에 rgba(0,0,0,0.35) 어두운 덧칠
면 색(카드·패널·메뉴): 흰색 12% 반투명 rgba(255,255,255,0.12) (더 밝게 하면 흰 글자가 안 읽힘)
글자색: #ffffff
보조 글자색: #f1f5f9
강조색(버튼·링크·선택 표시): #ffe08a (가격·버튼 등 굵은 글자에만)
보조 강조색: 없음
테두리: rgba(255,255,255,0.45), 굵기 1px
모서리: 20px
그림자: 강함
글꼴: 고딕(sans-serif), 제목 굵기 700
글자 크기: 큰 제목 40px / 작은 제목 18px / 본문 16px / 작은 글씨 13px
간격: 기본 단위 8px, 카드 안쪽 여백 40px
효과: 반투명 면(뒤 흐림 14px), 글자 그림자(0 1px 3px rgba(0,0,0,0.45))
글자 모양: 제목 자간 4px, 제목 대문자
레이아웃: 화면 가운데 카드 하나(max-width 520px), 배경은 화면 전체`,
  },
  {
    id: 'minimal', name: '미니멀', desc: '흰 바탕·넉넉한 여백·얇은 선, 파란 강조 하나', swatches: ['#ffffff', '#f6f6f4', '#1d1d1f', '#0a66c2'],
    image: 'clean minimal style, lots of white space, soft natural daylight, muted neutral colors, simple composition',
    text: `분위기: 밝은 문서형, 여백이 넉넉한 미니멀
배경색: #ffffff
배경 종류: 단색
면 색(카드·패널·메뉴): #f6f6f4
글자색: #1d1d1f
보조 글자색: #6e6e73
강조색(버튼·링크·선택 표시): #0a66c2
보조 강조색: 없음
테두리: #e5e5e5, 굵기 1px
모서리: 8px
그림자: 없음
글꼴: 고딕(sans-serif), 제목 굵기 600
글자 크기: 큰 제목 36px / 작은 제목 20px / 본문 16px / 작은 글씨 13px
간격: 기본 단위 8px, 카드 안쪽 여백 24px
효과: 없음
글자 모양: 보통
레이아웃: 본문 최대 폭 약 880px 가운데 정렬, 영역 사이 여백 크게`,
  },
  {
    id: 'vintage', name: '빈티지', desc: '크림색 종이·명조 글꼴·갈색 강조, 얇은 테두리', swatches: ['#f3ead8', '#fbf6ec', '#3b2f2f', '#9a4a1f'],
    image: 'vintage film photo, warm cream and brown tones, soft film grain, nostalgic classic atmosphere',
    text: `분위기: 밝은 크림색 종이 느낌의 빈티지(오래된 카페 메뉴판·안내문)
배경색: #f3ead8
배경 종류: 단색
면 색(카드·패널·메뉴): #fbf6ec
글자색: #3b2f2f
보조 글자색: #6b5744
강조색(버튼·링크·선택 표시): #9a4a1f
보조 강조색: 없음
테두리: #c8b79a, 굵기 1px (카드 안쪽에 한 줄 더 — 이중선 느낌)
모서리: 4px
그림자: 약함
글꼴: 명조(serif), 제목 굵기 700
글자 크기: 큰 제목 38px / 작은 제목 20px / 본문 17px / 작은 글씨 13px
간격: 기본 단위 8px, 카드 안쪽 여백 32px
효과: 없음
글자 모양: 제목 자간 2px, 제목 대문자
레이아웃: 본문 최대 폭 약 760px 가운데 정렬, 분류 제목 아래 얇은 선`,
  },
  {
    id: 'dark', name: '다크', desc: '짙은 남색 바탕·밝은 글자·파란 보라 강조', swatches: ['#0f1115', '#1a1d24', '#f2f4f8', '#8ea6ff'],
    image: 'dark moody night scene, deep navy and black tones, soft blue and purple glow, subtle highlights',
    text: `분위기: 어두운 대시보드·앱 화면
배경색: #0f1115
배경 종류: 단색
면 색(카드·패널·메뉴): #1a1d24
글자색: #f2f4f8
보조 글자색: #a3acb9
강조색(버튼·링크·선택 표시): #8ea6ff
보조 강조색: 없음
테두리: #2a2f3a, 굵기 1px
모서리: 12px
그림자: 강함
글꼴: 고딕(sans-serif), 제목 굵기 700
글자 크기: 큰 제목 36px / 작은 제목 20px / 본문 16px / 작은 글씨 13px
간격: 기본 단위 8px, 카드 안쪽 여백 24px
효과: 테두리 빛(강조색을 옅게)
글자 모양: 보통
레이아웃: 본문 최대 폭 약 1100px 가운데 정렬, 카드 격자`,
  },
  {
    id: 'pastel', name: '파스텔', desc: '연분홍 바탕·둥근 카드·분홍·하늘 강조', swatches: ['#fff7fb', '#ffffff', '#3d3550', '#c2185b'],
    image: 'soft pastel colors, light pink and sky blue, dreamy bright light, gentle and cute',
    text: `분위기: 밝고 부드러운 파스텔(디저트·어린이·이벤트)
배경색: #fff7fb
배경 종류: 단색
면 색(카드·패널·메뉴): #ffffff
글자색: #3d3550
보조 글자색: #6b6182
강조색(버튼·링크·선택 표시): #c2185b
보조 강조색: #8ecae6
테두리: 없음
모서리: 16px
그림자: 약함
글꼴: 고딕(sans-serif), 제목 굵기 700
글자 크기: 큰 제목 34px / 작은 제목 20px / 본문 16px / 작은 글씨 13px
간격: 기본 단위 8px, 카드 안쪽 여백 24px
효과: 없음
글자 모양: 보통
레이아웃: 본문 최대 폭 약 960px 가운데 정렬, 둥근 카드 격자`,
  },
  {
    id: 'business', name: '비즈니스', desc: '회색 바탕·흰 카드·파란 강조, 상단 막대', swatches: ['#f5f7fa', '#ffffff', '#1f2937', '#2563eb'],
    image: 'clean professional corporate photo, bright even light, cool gray and blue tones, sharp modern look',
    text: `분위기: 밝은 업무용 화면(회사 소개·관리 화면)
배경색: #f5f7fa
배경 종류: 단색
면 색(카드·패널·메뉴): #ffffff
글자색: #1f2937
보조 글자색: #6b7280
강조색(버튼·링크·선택 표시): #2563eb
보조 강조색: 없음
테두리: #e5e7eb, 굵기 1px
모서리: 8px
그림자: 약함
글꼴: 고딕(sans-serif), 제목 굵기 700
글자 크기: 큰 제목 32px / 작은 제목 18px / 본문 15px / 작은 글씨 13px
간격: 기본 단위 8px, 카드 안쪽 여백 20px
효과: 없음
글자 모양: 보통
레이아웃: 상단 막대, 본문 최대 폭 약 1100px 가운데 정렬, 카드 격자`,
  },
];

export const presetById = (id: string | null | undefined) => DESIGN_PRESETS.find((p) => p.id === id) ?? null;
