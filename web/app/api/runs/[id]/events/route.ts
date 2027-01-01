import { NextResponse } from 'next/server';
import { openableRun } from '@/lib/run-access';
import { ID_RE, runs } from '@/lib/runs';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** 실시간 진행 (SSE) — 지금까지의 이벤트를 먼저 내보내고, 끝날 때까지 이어서 스트리밍 */
export async function GET(req: Request, { params }: { params: { id: string } }) {
  if (!ID_RE.test(params.id)) return new Response('잘못된 실행 ID', { status: 400 });
  const g = await openableRun(req, params.id);   // 12-28
  if (g instanceof NextResponse) return new Response('찾을 수 없습니다.', { status: g.status });
  const id = params.id;

  let unsubscribe: () => void = () => {};
  let ping: ReturnType<typeof setInterval> | null = null;

  const stream = new ReadableStream({
    start(controller) {
      const enc = new TextEncoder();
      const send = (event: string, data: unknown) => {
        try {
          controller.enqueue(enc.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
        } catch {
          /* 연결이 이미 끊김 */
        }
      };
      const sub = runs.subscribe(
        id,
        (e) => send('event', e),
        (meta) => {
          send('end', meta);
          if (ping) clearInterval(ping);
          controller.close();
        },
      );
      if (!sub.meta) {
        send('end', null);
        controller.close();
        return;
      }
      for (const e of sub.snapshot) send('event', e);
      if (sub.done) {
        send('end', sub.meta);
        controller.close();
        return;
      }
      unsubscribe = sub.unsubscribe;
      // 프록시·브라우저가 끊긴 연결로 여기지 않도록 주기적으로 빈 핑
      ping = setInterval(() => send('ping', null), 15000);
    },
    cancel() {
      unsubscribe();
      if (ping) clearInterval(ping);
    },
  });

  return new Response(stream, {
    headers: {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
    },
  });
}
