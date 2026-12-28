// Shared by the transport tests, render suite and screenshot generator. A browser must only ever
// use the mock started by this process, even with Streamer.bot running beside it.
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));

export function browserMock(defaultHttp, defaultWs) {
  const http = Number(process.env.SB_HTTP_PORT ?? defaultHttp);
  const ws = Number(process.env.SB_WS_PORT ?? defaultWs);
  for (const port of [http, ws]) {
    if (!Number.isInteger(port) || port < 1 || port > 65535 || port === 7474 || port === 8080) {
      throw new Error('Use dedicated mock ports, outside the Streamer.bot defaults');
    }
  }
  if (http === ws) throw new Error('Mock HTTP and WebSocket ports must differ');

  const base = `http://127.0.0.1:${http}`;
  const socket = `ws://127.0.0.1:${ws}/`;

  async function start() {
    const child = spawn(process.execPath, ['mock-sb-server.mjs'], {
      cwd: root, stdio: ['ignore', 'pipe', 'pipe'],
      // A developer may have enabled a failure mode for a manual mock session.
      // Each automated check starts healthy and opts into faults via /mock/.
      env: { ...process.env, SB_HTTP_PORT: String(http), SB_WS_PORT: String(ws),
        MOCK_ARG_BLEED: '0', MOCK_PUSH_FAIL: '0' },
    });
    const stop = async () => {
      if (child.exitCode !== null || child.signalCode !== null || !child.pid) return;
      const exited = once(child, 'exit');
      child.kill();
      await exited;
    };
    let timer;
    try {
      // A listening port alone is not proof that our mock owns it. Wait for
      // both bind callbacks on this child's stdout before sending any request.
      await new Promise((resolve, reject) => {
        let out = '', errors = '';
        timer = setTimeout(() => reject(new Error('Mock startup timed out\n' + out + errors)), 8000);
        child.once('error', reject);
        child.once('close', (code) => reject(new Error('Mock exited during startup: ' + code + '\n' + out + errors)));
        child.stderr.setEncoding('utf8').on('data', (d) => { errors += d; });
        child.stdout.setEncoding('utf8').on('data', (d) => {
          out += d;
          if (out.includes(`[mock] HTTP  ${base}/`) && out.includes(`[mock] WS    ${socket.slice(0,-1)}`)) resolve();
        });
      });
      return stop;
    } catch (error) {
      await stop();
      throw error;
    } finally {
      clearTimeout(timer);
    }
  }

  async function newPage(browser, options) {
    const page = await browser.newPage({ ...options, serviceWorkers: 'block' });
    const context = page.context();
    await context.route('**/*', (route) =>
      new URL(route.request().url()).origin === base ? route.continue() : route.abort());
    // Only the exact mock socket may reach the network, even if a page loses
    // its sbport parameter or the URL parser regresses.
    await context.routeWebSocket((url) => url.href !== socket, (route) => route.close());
    return page;
  }

  return { base, ws, socket, start, newPage };
}
