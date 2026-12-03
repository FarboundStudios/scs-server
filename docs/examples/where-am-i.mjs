// Find the HeavyMP server the local player is connected to. Node.js 22+, no dependency.
//   node where-am-i.mjs

const MONITOR = `http://127.0.0.1:${process.env.HEAVYMP_MONITOR_PORT ?? 34062}/events`;

// First event of the launcher's local stream, or null when the launcher is not connected to a game.
async function localStatus() {
  const abort = new AbortController(), timer = setTimeout(() => abort.abort(), 3000);
  try {
    const response = await fetch(MONITOR, {signal: abort.signal});
    if (!response.ok) return null;
    let text = '';
    for await (const chunk of response.body.pipeThrough(new TextDecoderStream())) {
      text += chunk;
      const end = text.indexOf('\n\n');
      if (end >= 0) return JSON.parse(text.slice(0, end).replace(/^data: /, ''));
    }
    return null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
    abort.abort();
  }
}

async function getJson(url) {
  const response = await fetch(url, {signal: AbortSignal.timeout(5000), redirect: 'error'});
  if (!response.ok) throw Error(`HTTP ${response.status}`);
  return response.json();
}

export async function whereAmI() {
  const status = await localStatus();
  if (!status?.connected || !status.server) return {connected: false};
  const {url} = status.server;
  // A server started without the Manager has no name route.
  const info = await getJson(new URL('/manager/api/public/v1/server', url)).catch(() => ({name: null, id: null}));
  return {connected: true, player: {name: status.name, sessionId: status.id}, server: {name: info.name, id: info.id, address: url}};
}

console.log(JSON.stringify(await whereAmI(), null, 2));
