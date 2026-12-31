// Servidor do Gilla: entrega os arquivos da página e roda as salas multijogador (WebSocket em /ws).
//   npm start      só nesta máquina
//   npm run lan    também para a rede local (node server.js --lan)
//   No Render      o próprio Render define RENDER e PORT; npm start já atende para fora
import { createServer } from 'node:http';
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { pipeline } from 'node:stream';
import { networkInterfaces } from 'node:os';
import { extname, join, normalize, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { WebSocketServer } from 'ws';
import { Room } from './src/net/room.js';
import { cleanRoom, cleanName, cleanKey } from './src/net/protocol.js';

const ROOT = fileURLToPath(new URL('.', import.meta.url));
const PUBLIC = ['index.html', 'src', 'config', 'assets', 'vendor'];     // o resto não sai daqui
const MAX_ROOMS = 50;
const MAX_LAG = 64 * 1024;          // bytes parados na saída (~2 s de retratos): acima disto descarta, não acumula atraso
// Um cliente normal manda ~60 mensagens curtas por segundo. O saldo cobre rajadas; quem estoura muito é desligado.
const RATE = { messages: 200, bytes: 200e3, burst: 3, kick: 2000 };
const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.glb': 'model/gltf-binary', '.png': 'image/png', '.svg': 'image/svg+xml', '.jpg': 'image/jpeg',
  '.mp3': 'audio/mpeg', '.ogg': 'audio/ogg', '.wav': 'audio/wav', '.m4a': 'audio/mp4',
};

async function serveFile(req, res) {
  const fail = (code) => { if (!res.headersSent) res.writeHead(code, { 'Content-Type': 'text/plain; charset=utf-8' }).end(String(code)); };
  if (req.method !== 'GET' && req.method !== 'HEAD') return fail(405);
  try {
    const path = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    const file = normalize(join(ROOT, path === '/' ? 'index.html' : path));
    const parts = file.startsWith(ROOT) ? file.slice(ROOT.length).split(sep) : [];
    if (!PUBLIC.includes(parts[0])) return fail(404);
    const info = await stat(file);
    if (!info.isFile()) return fail(404);
    res.writeHead(200, {
      'Content-Type': TYPES[extname(file)] ?? 'application/octet-stream',
      'Content-Length': info.size, 'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff',
    });
    if (req.method === 'HEAD') return res.end();
    pipeline(createReadStream(file), res, () => {});      // fecha o arquivo também quando o navegador desiste
  } catch { fail(404); }
}

/** Endereço desta máquina para quem está na mesma rede (prefere a rede doméstica a redes virtuais). */
function lanAddresses() {
  const list = Object.values(networkInterfaces()).flat().filter((a) => a && a.family === 'IPv4' && !a.internal).map((a) => a.address);
  const rank = (a) => (a.startsWith('192.168.') ? 0 : a.startsWith('10.') ? 1 : 2);
  return list.sort((a, b) => rank(a) - rank(b));
}

/** keepEmpty: segundos que uma sala vazia espera, parada, por quem caiu ou recarregou a página. */
export function startServer({ port = 5178, host = '127.0.0.1', keepEmpty = 30, hosted = false } = {}) {
  const rooms = new Map();
  const http = createServer(serveFile);
  const wss = new WebSocketServer({ noServer: true, maxPayload: 32 * 1024 });

  http.on('upgrade', (req, socket, head) => {
    socket.on('error', () => socket.destroy());
    if (!URL.canParse(req.url, 'http://x')) { socket.end('HTTP/1.1 400 Bad Request\r\n\r\n'); return; }
    const url = new URL(req.url, 'http://x');
    const origin = req.headers.origin;
    // Só páginas servidas por este mesmo endereço podem abrir a conexão.
    const sameOrigin = !origin || URL.canParse(origin) && new URL(origin).host === req.headers.host;
    const code = cleanRoom(url.searchParams.get('sala'));
    if (url.pathname !== '/ws' || !sameOrigin || code.length < 3) {
      socket.end('HTTP/1.1 400 Bad Request\r\n\r\n');
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => enter(ws, code, cleanName(url.searchParams.get('nome')), cleanKey(url.searchParams.get('chave'))));
  });

  function openRoom(code) {
    if (rooms.size >= MAX_ROOMS) for (const [k, r] of rooms) if (r.empty) { rooms.delete(k); break; }
    if (rooms.size >= MAX_ROOMS) return null;
    const room = new Room(code);
    rooms.set(code, room);
    return room;
  }

  function enter(ws, code, name, key) {
    ws.on('error', () => ws.terminate());
    const room = rooms.get(code) ?? openRoom(code);
    if (!room) { ws.send(JSON.stringify({ t: 'full', why: 'server' })); ws.close(); return; }
    const send = (s) => {
      if (ws.readyState !== ws.OPEN || ws.bufferedAmount > MAX_LAG) return false;
      ws.send(s);
      return true;
    };
    const client = room.join({ send, close: () => ws.close() }, name, key);
    if (!client) { ws.close(); return; }
    if (lan) send(JSON.stringify({ t: 'lan', url: lan }));
    room.emptyFor = 0;
    ws.isAlive = true;
    ws.on('pong', () => { ws.isAlive = true; });

    let messages = RATE.messages * RATE.burst, bytes = RATE.bytes * RATE.burst, dropped = 0, at = performance.now();
    ws.on('message', (data) => {
      const now = performance.now(), dt = (now - at) / 1000;
      at = now;
      messages = Math.min(messages + dt * RATE.messages, RATE.messages * RATE.burst) - 1;
      bytes = Math.min(bytes + dt * RATE.bytes, RATE.bytes * RATE.burst) - data.length;
      if (messages < 0 || bytes < 0) { if (++dropped > RATE.kick) ws.terminate(); return; }
      dropped = 0;
      try { room.receive(client, data.toString()); } catch (e) {      // mensagem que ninguém previu: sai só quem mandou
        console.error(`Sala ${code}, mensagem recusada:`, e.message);
        ws.terminate();
      }
    });
    ws.on('close', () => room.leave(client));
  }

  let last = performance.now();
  const clock = setInterval(() => {
    const now = performance.now(), dt = (now - last) / 1000;
    last = now;
    for (const [code, room] of rooms) {
      if (room.empty) {
        room.emptyFor = (room.emptyFor ?? 0) + dt;
        if (room.emptyFor > keepEmpty) rooms.delete(code);
        continue;
      }
      try { room.update(dt); } catch (e) {          // uma sala com defeito não derruba as outras
        console.error(`Sala ${code}:`, e);
        rooms.delete(code);
        for (const c of room.clients.values()) c.socket.close();
      }
    }
  }, 8);
  const heartbeat = setInterval(() => {
    for (const ws of wss.clients) {
      if (!ws.isAlive) { ws.terminate(); continue; }
      ws.isAlive = false; ws.ping();
    }
  }, 5000);
  let lan = '';

  return new Promise((resolve, reject) => {
    http.once('error', reject);
    http.listen(port, host, () => {
      const real = http.address().port, address = host === '0.0.0.0' && !hosted ? lanAddresses()[0] : null;      // hospedado: o endereço interno não serve a ninguém
      if (address) lan = `http://${address}:${real}`;
      resolve({
        port: real, rooms,
        close() {
          clearInterval(clock); clearInterval(heartbeat);
          for (const ws of wss.clients) ws.terminate();
          return new Promise((r) => { http.close(r); http.closeAllConnections(); });
        },
      });
    });
  });
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const hosted = !!process.env.RENDER;
  const host = hosted || process.argv.includes('--lan') ? '0.0.0.0' : '127.0.0.1';
  const wanted = Number(process.env.PORT) || 5178;
  try {
    const { port } = await startServer({ port: wanted, host, hosted });
    console.log(hosted ? `Gilla no Render, porta ${port}` : `Gilla em http://localhost:${port}`);
    if (host === '0.0.0.0' && !hosted) for (const a of lanAddresses()) console.log(`Na rede local: http://${a}:${port}`);
  } catch (e) {
    if (e.code !== 'EADDRINUSE') throw e;
    console.error(`A porta ${wanted} já está em uso. O jogo já deve estar aberto em http://localhost:${wanted}; para usar outra: PORT=5180 npm start`);
    process.exit(1);
  }
}
