// Dois caminhos com a mesma interface {send, onmessage, onclose, close}.
import { Room } from './room.js';

const OPEN_TIMEOUT = 8000;
const OFFLINE = location.protocol === 'https:' ? 'Sem conexão com o servidor. Tente de novo daqui a pouco.' : 'Sem conexão com o servidor. Ele está rodando com npm start?';

/** Identifica esta aba para o servidor devolver o mesmo corpo a quem recarrega a página ou cai. */
function tabKey() {
  try {
    let k = sessionStorage.getItem('gilla.chave');
    if (!k) {
      k = [...crypto.getRandomValues(new Uint8Array(12))].map((b) => b.toString(16).padStart(2, '0')).join('');
      sessionStorage.setItem('gilla.chave', k);
    }
    return k;
  } catch { return ''; }
}

/** Multijogador: fala com server.js. */
export function connectRoom(code, name) {
  return new Promise((resolve, reject) => {
    const proto = location.protocol === 'https:' ? 'wss' : 'ws';
    const q = new URLSearchParams({ sala: code, nome: name, chave: tabKey() });
    const ws = new WebSocket(`${proto}://${location.host}/ws?${q}`);
    const early = [];
    const t = {
      onmessage: null, onclose: null,
      send: (s) => { if (ws.readyState === WebSocket.OPEN) ws.send(s); },
      close: () => ws.close(),
      flush() { for (const m of early.splice(0)) t.onmessage?.(m); },
    };
    const fail = () => { clearTimeout(timer); reject(new Error(OFFLINE)); };
    const timer = setTimeout(() => { fail(); ws.close(); }, OPEN_TIMEOUT);
    ws.onopen = () => { clearTimeout(timer); resolve(t); };
    ws.onerror = fail;
    ws.onmessage = (e) => { if (t.onmessage) t.onmessage(e.data); else early.push(e.data); };
    ws.onclose = () => t.onclose?.();
  });
}

/** Solo: a mesma sala do servidor, dentro da própria página. Funciona em qualquer servidor estático. */
export function openSolo(name, mode) {
  const room = new Room('SOLO');
  const t = { onmessage: null, onclose: null, close() {}, flush() { for (const m of early.splice(0)) t.onmessage?.(m); } };
  const early = [];
  const c = room.join({ send: (s) => { if (t.onmessage) t.onmessage(s); else early.push(s); } }, name);
  t.send = (s) => room.receive(c, s);
  t.update = (dt) => room.update(dt);
  room.match.start(mode);
  return t;
}
