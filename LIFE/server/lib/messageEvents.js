/**
 * Live message events (Server-Sent Events), so a new message, a "Seen", an unsent or pinned
 * message shows on the other screen at once instead of at the next refresh.
 *
 * Each signed-in page keeps one open GET /api/messages/stream. An event only says what changed and
 * in which conversation ({ type, with }); the page then loads the conversation the normal way, so
 * no message content goes through this channel and all permission checks stay in one place.
 */

const streams = new Map(); // user_id -> Set of open responses
const HEARTBEAT_MS = 25_000; // keeps proxies (e.g. Render) from closing an idle connection

export function openStream(userId, req, res) {
    res.status(200);
    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders?.();
    res.write('retry: 3000\n\n');
    res.write(`data: ${JSON.stringify({ type: 'hello' })}\n\n`);
    let set = streams.get(userId);
    if (!set) streams.set(userId, (set = new Set()));
    set.add(res);
    const heartbeat = setInterval(() => res.write(': ping\n\n'), HEARTBEAT_MS);
    heartbeat.unref?.();
    const close = () => {
        clearInterval(heartbeat);
        set.delete(res);
        if (!set.size) streams.delete(userId);
    };
    req.on('close', close);
    res.on('error', close);
}

/** Tells every open page of this account that something changed in its conversation with `withId`. */
export function notifyUser(userId, type, withId) {
    const set = streams.get(userId);
    if (!set) return;
    const line = `data: ${JSON.stringify({ type, with: withId })}\n\n`;
    for (const res of set) {
        try { res.write(line); } catch { /* closed: removed on its 'close' event */ }
    }
}

/** Both people in a conversation. */
export function notifyPair(a, b, type) {
    notifyUser(a, type, b);
    notifyUser(b, type, a);
}

export function openStreamCount() {
    let n = 0;
    for (const set of streams.values()) n += set.size;
    return n;
}

/** Ends every open stream (server shutdown, tests). */
export function closeAllStreams() {
    for (const set of streams.values()) for (const res of set) res.end();
    streams.clear();
}
