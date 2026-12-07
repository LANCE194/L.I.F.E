/**
 * One live connection per tab to GET /api/messages/stream (Server-Sent Events), shared by the menu
 * badge and the Messages page. Events only say what changed ({ type, with }); listeners then load
 * the data the normal way. The connection is read with fetch (not EventSource) so it can send the
 * sign-in header, and it reconnects by itself (2 s, then up to 15 s apart) after any drop.
 */

export interface MessageEvent {
  type: 'hello' | 'message' | 'read' | 'changed';
  /** The other person in the conversation that changed. */
  with?: number;
}
type Listener = (event: MessageEvent) => void;

const listeners = new Set<Listener>();
let controller: AbortController | null = null;
let connected = false;
let retryTimer: number | null = null;
let retryDelay = 2000;

/** True while the live connection is open; pages then refresh much less often. */
export function isMessageStreamConnected(): boolean {
  return connected;
}

function emit(event: MessageEvent) {
  for (const listener of listeners) {
    try { listener(event); } catch { /* one listener must not stop the others */ }
  }
}

function scheduleReconnect() {
  connected = false;
  if (!listeners.size || retryTimer !== null) return;
  retryTimer = window.setTimeout(() => {
    retryTimer = null;
    void connect();
  }, retryDelay);
  retryDelay = Math.min(15000, retryDelay * 2);
}

async function connect() {
  if (controller || !listeners.size) return;
  const token = localStorage.getItem('life_token');
  if (!token) { scheduleReconnect(); return; }
  const current = new AbortController();
  controller = current;
  try {
    const response = await fetch('/api/messages/stream', { headers: { Authorization: `Bearer ${token}` }, signal: current.signal, cache: 'no-store' });
    if (!response.ok || !response.body) throw new Error(`stream ${response.status}`);
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let end = buffer.indexOf('\n\n');
      while (end !== -1) {
        const block = buffer.slice(0, end);
        buffer = buffer.slice(end + 2);
        end = buffer.indexOf('\n\n');
        const data = block.split('\n').filter(line => line.startsWith('data:')).map(line => line.slice(5).trim()).join('');
        if (!data) continue;
        try {
          const event = JSON.parse(data) as MessageEvent;
          if (event.type === 'hello') {
            const wasDown = !connected;
            connected = true;
            retryDelay = 2000;
            // Catch up on anything missed while disconnected.
            if (wasDown) emit({ type: 'changed' });
          } else {
            emit(event);
          }
        } catch { /* ignore a malformed line */ }
      }
    }
  } catch {
    /* network error, sign-out or abort: handled below */
  } finally {
    if (controller === current) controller = null;
    if (!current.signal.aborted) scheduleReconnect();
    else connected = false;
  }
}

/** Calls `listener` for every live event; returns a function that stops listening. */
export function subscribeToMessages(listener: Listener): () => void {
  listeners.add(listener);
  if (!controller && retryTimer === null) void connect();
  return () => {
    listeners.delete(listener);
    if (!listeners.size) {
      controller?.abort();
      controller = null;
      connected = false;
      if (retryTimer !== null) { window.clearTimeout(retryTimer); retryTimer = null; }
    }
  };
}
