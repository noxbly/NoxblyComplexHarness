/** @type {import('next').NextConfig} */
const nextConfig = {
  // 확인용 빌드는 NEXT_DIST_DIR=.next-verify* 로 따로 — 개발 서버(next dev)가 쓰는 .next 를 덮어쓰면
  // "Cannot find module './991.js'" 처럼 깨진다(실제로 겪은 일)
  distDir: process.env.NEXT_DIST_DIR || '.next',
  reactStrictMode: true,
  poweredByHeader: false,
};

export default nextConfig;
