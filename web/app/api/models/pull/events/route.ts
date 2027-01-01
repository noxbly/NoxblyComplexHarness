import { pulls, PullJob } from '@/lib/ollama-pull';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** 모델 받기 진행 (SSE) — 지금 상태를 먼저 보내고 바뀔 때마다 보냄. 끝나면 'end' 후 닫음 */
export async function GET() {
  let off: () => void = () => {};
  let ping: ReturnType<typeof setInterval> | null = null;
  const stream = new ReadableStream({
    start(controller) {
      const enc = new TextEncoder();
      const send = (event: string, data: unknown) => {
        try { controller.enqueue(enc.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)); } catch { /* 끊김 */ }
      };
      const close = () => {
        if (ping) clearInterval(ping);
        off();
        try { controller.close(); } catch { /* 이미 닫힘 */ }
      };
      send('state', pulls.job);
      if (pulls.job?.state !== 'running') { send('end', pulls.job); close(); return; }
      const on = (j: PullJob | null) => {
        send('state', j);
        if (j?.state !== 'running') { send('end', j); close(); }
      };
      pulls.emitter.on('state', on);
      off = () => pulls.emitter.off('state', on);
      ping = setInterval(() => send('ping', null), 15000);
    },
    cancel() {
      off();
      if (ping) clearInterval(ping);
    },
  });
  return new Response(stream, { headers: { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive' } });
}
