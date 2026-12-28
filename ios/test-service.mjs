import { fork } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer, request as forward } from 'node:http';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { freePort } from '../test/fixtures/free-port.ts';

const directory = process.argv[2];
if (!directory) throw new Error('Pass a scratch directory for the disposable service.');
const scratch = await mkdtemp(join(directory, '66-native-'));
const port = Number(process.argv[3] ?? 3966);
if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('Choose a nonprivileged loopback port.');
const origin = `http://127.0.0.1:${port}`;
const upstreamPort = await freePort();
const worker = fileURLToPath(new URL('../test/fixtures/chat-worker.ts', import.meta.url));
const watchTicks = new Map([
  ['/test/watch-unchanged', ['2031-05-05T13:00:00.000Z', 'v4']],
  ['/test/watch-unavailable', ['2031-05-06T13:00:00.000Z', 'unavailable']],
  ['/test/watch-changed', ['2031-05-07T13:00:00.000Z', 'v5']],
  ['/test/watch-repeat', ['2031-05-08T13:00:00.000Z', 'v5']],
]);
let child;
let state = await mkdtemp(join(scratch, 'run-'));
let rejected = false;
let silent = false;
let stopping = false;

async function stop() {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  const exited = once(child, 'exit');
  child.kill('SIGKILL');
  await exited;
}

async function start(hold = false) {
  child = fork(worker, [join(state, 'pi.sqlite'), String(upstreamPort), String(hold), origin], { execArgv: [] });
  await new Promise((resolve, reject) => {
    child.on('message', (message) => {
      if (message.ready) resolve();
      if (typeof message.question === 'string') console.log('Question:', message.question);
    });
    child.once('exit', (code) => reject(new Error(`66 test service exited: ${code}`)));
    child.once('error', reject);
  });
}

function advanceWatch(watchTime, watchVersion) {
  const fixture = child;
  const watchCheckId = crypto.randomUUID();
  return new Promise((resolve, reject) => {
    const deadline = setTimeout(() => finish(new Error('Watch check timed out')), 10_000);
    const receive = (message) => {
      if (message.watchCheckId !== watchCheckId) return;
      finish(message.watchChecked ? undefined : new Error(message.watchError ?? 'Watch check failed'));
    };
    const finish = (error) => {
      clearTimeout(deadline);
      fixture.off('message', receive);
      if (error) reject(error);
      else resolve();
    };
    fixture.on('message', receive);
    fixture.send({ watchTime, watchVersion, watchCheckId }, (error) => { if (error) finish(error); });
  });
}

const server = createServer(async (request, response) => {
  try {
    if (request.url?.startsWith('/test/')) {
      if (request.method !== 'POST') { response.writeHead(405).end(); return; }
      const watchTick = watchTicks.get(request.url);
      if (watchTick) {
        await advanceWatch(...watchTick);
        response.writeHead(204).end();
        return;
      }
      switch (request.url) {
        case '/test/multimodal':
        case '/test/reset':
          process.env.SIXTYSIX_TEST_REASONING = request.url === '/test/multimodal' ? '1' : '0';
          process.env.SIXTYSIX_TEST_IMAGES = process.env.SIXTYSIX_TEST_REASONING;
          await stop();
          await rm(state, { recursive: true, force: true });
          state = await mkdtemp(join(scratch, 'run-'));
          rejected = false;
          silent = false;
          await start();
          await connectFixtureSources();
          break;
        case '/test/hold': await stop(); await start(true); break;
        case '/test/disconnect': await stop(); break;
        case '/test/resume': await stop(); await start(false); break;
        case '/test/finish': child.send({ finish: true, finishResearch: true }); break;
        case '/test/finish-steer': child.send({ finishSteer: true }); break;
        case '/test/reject': rejected = true; break;
        case '/test/accept': rejected = false; break;
        case '/test/silent': silent = true; break;
        case '/test/audible': silent = false; break;
        default: response.writeHead(404).end(); return;
      }
      response.writeHead(204).end();
      return;
    }
    if (!child || child.exitCode !== null || child.signalCode !== null) { response.destroy(); return; }
    if (silent && request.url?.endsWith('/events')) return;
    const headers = { ...request.headers, host: `127.0.0.1:${upstreamPort}` };
    if (rejected) delete headers.authorization;
    const upstream = forward({ hostname: '127.0.0.1', port: upstreamPort, path: request.url,
      method: request.method, headers }, (reading) => {
      if (request.method === 'POST' || reading.statusCode >= 400) {
        console.log(`${request.method} ${request.url} → ${reading.statusCode}`);
      }
      response.writeHead(reading.statusCode, reading.headers);
      reading.on('error', () => response.destroy());
      if (request.url?.endsWith('/events')) {
        reading.on('data', (chunk) => { if (!silent && !response.destroyed) response.write(chunk); });
        reading.on('end', () => response.end());
      } else reading.pipe(response);
    });
    upstream.on('error', () => response.destroy());
    response.on('close', () => upstream.destroy());
    request.pipe(upstream);
  } catch {
    response.destroy();
  }
});

async function clean() {
  if (stopping) return;
  stopping = true;
  server.close();
  server.closeAllConnections();
  await stop();
  await rm(scratch, { recursive: true, force: true });
}
process.on('SIGINT', () => void clean());
process.on('SIGTERM', () => void clean());
async function connectFixtureSources() {
  const upstream = `http://127.0.0.1:${upstreamPort}`;
  const headers = { Authorization: 'Bearer synthetic-owner-token', Origin: upstream };
  for (const [service, code] of [['google', 'fixture-code'], ['gmail', 'fixture-gmail-code']]) {
    const issued = await fetch(`${upstream}/api/connections/${service}`, { method: 'POST', headers });
    if (!issued.ok) throw new Error(`Could not start fixture authorization: ${issued.status}`);
    const consent = new URL((await issued.json()).url);
    const callback = new URL(consent.searchParams.get('redirect_uri'));
    callback.search = new URLSearchParams({ state: consent.searchParams.get('state'), code }).toString();
    const connected = await fetch(callback, { redirect: 'manual' });
    if (connected.status < 200 || connected.status >= 400) throw new Error(`Could not connect fixture: ${connected.status}`);
  }
}

try {
  await start();
  await connectFixtureSources();
  server.listen(port, '127.0.0.1');
  await once(server, 'listening');
  console.log(`66 simulator test service: ${origin}`);
} catch (error) {
  await clean();
  throw error;
}
