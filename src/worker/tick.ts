/**
 * Resolves on the next macrotask, so messages that arrived in the meantime (page requests, cancel) get handled.
 * `setTimeout(0)` would be clamped to >= 4 ms after a few nested calls; a `MessageChannel` isn't. Node (tests, a
 * later CLI) has `setImmediate`, which also doesn't keep a port open.
 */
export function tick(): Promise<void> {
  if (typeof setImmediate === 'function') {
    return new Promise((resolve) => setImmediate(resolve));
  }
  return tickViaChannel();
}

let channel: MessageChannel | undefined;
const waiting: (() => void)[] = [];

function tickViaChannel(): Promise<void> {
  if (!channel) {
    channel = new MessageChannel();
    channel.port1.onmessage = () => waiting.shift()?.();
  }
  const port = channel.port2;
  return new Promise((resolve) => {
    waiting.push(resolve);
    port.postMessage(null);
  });
}
