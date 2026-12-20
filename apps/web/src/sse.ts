export interface StreamEvent {
  id: number;
  type: string;
  data: Record<string, unknown>;
}

const TERMINAL = new Set(['turn.completed', 'turn.failed']);

/**
 * Follow a turn's event stream. EventSource can't send an Authorization header, so this reads
 * the SSE body with fetch. If the connection drops, it reconnects with Last-Event-ID and
 * continues exactly where it stopped.
 */
export async function followTurn(
  url: string,
  token: string,
  onEvent: (e: StreamEvent) => void,
  signal: AbortSignal,
): Promise<void> {
  let lastId = 0;
  let failures = 0;
  while (!signal.aborted) {
    try {
      const r = await fetch(url, {
        headers: { authorization: `Bearer ${token}`, 'last-event-id': String(lastId) },
        signal,
      });
      if (!r.ok || !r.body) throw new Error(`stream HTTP ${r.status}`);
      const reader = r.body.pipeThrough(new TextDecoderStream()).getReader();
      let buf = '';
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += value;
        let i;
        while ((i = buf.indexOf('\n\n')) >= 0) {
          const frame = buf.slice(0, i);
          buf = buf.slice(i + 2);
          const e = parse(frame);
          if (!e) continue;
          lastId = e.id;
          failures = 0;
          onEvent(e);
          if (TERMINAL.has(e.type)) return;
        }
      }
    } catch (err) {
      if (signal.aborted) return;
      if (++failures > 10) throw err;
    }
    // Stream ended without a terminal event (dropped connection): resume after a pause.
    await new Promise((r) => setTimeout(r, Math.min(500 * 2 ** failures, 5000)));
  }
}

function parse(frame: string): StreamEvent | undefined {
  let id: number | undefined;
  let type = 'message';
  let data = '';
  for (const line of frame.split('\n')) {
    if (line.startsWith(':')) continue;
    const [field, ...rest] = line.split(':');
    const value = rest.join(':').replace(/^ /, '');
    if (field === 'id') id = Number(value);
    else if (field === 'event') type = value;
    else if (field === 'data') data += value;
  }
  if (id === undefined || !data) return undefined;
  return { id, type, data: JSON.parse(data) as Record<string, unknown> };
}
