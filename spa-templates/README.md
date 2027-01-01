# SPA 템플릿 (2026-12-26)

하네스 SPA 모드(`--mode spa --spa-framework react|vue|next`)의 고정 프로젝트. 모델은 **대상 파일 하나만** 고치고
(react `src/App.jsx` · vue `src/App.vue` · next `app/page.jsx`), 나머지(package.json·설정·진입 파일)는 빌드 때마다 이 템플릿으로 덮어쓴다.

- 의존성은 `python harness.py --install-spa <fw>` 가 `tools/spa/<fw>/` 에 `npm ci --ignore-scripts` 로 설치 (package-lock.json 고정)
- react·vue: Vite + vite-plugin-singlefile → `dist/index.html` 한 파일 (빌드는 변환만 하고 모델 코드를 실행하지 않음)
- next: 정적 내보내기(`output: 'export'`) → `out/index.html` 에 스크립트·스타일을 합쳐 한 파일로. `next build` 는 페이지 코드를 실행하므로 코드 실행 격리(컨테이너)를 따름
