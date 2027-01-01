/**
 * 요청 Host 헤더 풀기 — 미들웨어(엣지 번들)와 API 라우트가 같이 씀. Node 전용 API 를 import 하지 말 것.
 * 서버는 127.0.0.1 에만 뜨므로, 외부 주소(VIZ_PUBLIC_HOSTS)로 온 요청은 nginx 등 앞단을 거친 것이다.
 */
export const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

export function hostOf(h: string | null): { name: string; port: string } | null {
  if (!h) return null;
  const m = h.match(/^(\[[^\]]+\]|[^:]+)(?::(\d+))?$/);
  return m ? { name: m[1].toLowerCase(), port: m[2] || '' } : null;
}

/** 이 PC 에서 직접 연 요청인가(Host 가 localhost·127.0.0.1·[::1]) */
export function isLocalRequest(headers: Headers): boolean {
  const h = hostOf(headers.get('host'));
  return !!h && LOCAL_HOSTS.has(h.name);
}
