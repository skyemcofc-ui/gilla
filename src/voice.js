// Voz entre os jogadores (WebRTC): o som vai direto de um navegador para o outro; o servidor só entrega os
// bilhetes de apresentação. Entrar na voz é sempre escolha da pessoa: antes disso não há microfone nem conexão.
// Aqui ficam o microfone e as conexões; distância, direção e paredes são de audio.js.
import { GAME } from '../config/game.js';

const CFG = GAME.voice;
const LATE = 15;                  // s tentando conectar antes de recomeçar
const TRIES = 3;
const KEEP = 6;                   // s que um bilhete adiantado espera pelo seu dono

/** Volume (RMS) de um analisador agora. */
export function levelOf(meter, buffer) {
  meter.getFloatTimeDomainData(buffer);
  let sum = 0;
  for (const x of buffer) sum += x * x;
  return Math.sqrt(sum / buffer.length);
}

export class VoiceChat {
  /** state: 'off', 'asking' (esperando a permissão), 'mic', 'muted' ou 'listen' (sem microfone, só ouve). */
  constructor(sound) {
    this.sound = sound;
    this.state = 'off'; this.talking = false;
    this.onproblem = () => {};     // (texto): microfone negado, voz de alguém que não conectou…
    this.peers = new Map();        // id do jogador -> conexão
    this.mic = null; this.client = null; this.solo = false;
    this.now = 0; this.floor = 0; this.quiet = 0; this.sent = 0;
  }

  get joined() { return this.state === 'mic' || this.state === 'muted' || this.state === 'listen'; }

  /** A tecla V: entra na voz e, depois, liga e desliga o microfone. */
  toggle() {
    if (this.state === 'off' || this.state === 'listen') this.#join();
    else if (this.state === 'mic' || this.state === 'muted') {
      this.state = this.state === 'mic' ? 'muted' : 'mic';
      this.mic.track.enabled = this.state === 'mic';
    }
  }

  async #join() {
    const { client } = this, before = this.state;
    if (!client) return;
    this.state = 'asking';
    let mic = null, why = '';
    if (!navigator.mediaDevices?.getUserMedia) why = 'O navegador só libera o microfone em endereço https.';
    else {
      try { mic = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } }); } catch (e) {
        why = e.name === 'NotAllowedError' ? 'O navegador não liberou o microfone. Libere no cadeado do endereço.' : 'Nenhum microfone encontrado.';
      }
    }
    if (this.client !== client || this.state !== 'asking') { mic?.getTracks().forEach((t) => t.stop()); return; }      // saiu da sala enquanto o navegador perguntava
    if (mic) this.#open(mic);
    this.state = mic ? 'mic' : this.solo ? 'off' : 'listen';      // sozinho não há quem ouvir
    if (why) this.onproblem(before === 'off' && !this.solo ? `${why} Você só vai ouvir.` : why);
  }

  #open(stream) {
    const ctx = new AudioContext(), meter = ctx.createAnalyser(), track = stream.getAudioTracks()[0];
    meter.fftSize = 1024;
    ctx.createMediaStreamSource(stream).connect(meter);
    this.mic = { stream, track, ctx, meter, buffer: new Float32Array(meter.fftSize) };
    this.floor = 0;
    track.onended = () => { if (this.mic?.track !== track) return; this.#closeMic(); if (this.joined) this.state = this.solo ? 'off' : 'listen'; this.onproblem('O microfone foi desligado.'); };
    for (const p of this.peers.values()) p.sender?.replaceTrack(track).catch(() => {});
  }

  #closeMic() {
    if (!this.mic) return;
    this.mic.stream.getTracks().forEach((t) => t.stop());
    this.mic.ctx.close().catch(() => {});
    this.mic = null; this.talking = false;
    for (const p of this.peers.values()) p.sender?.replaceTrack(null).catch(() => {});
  }

  /** Nova sala: começa fora da voz. */
  attach(client, solo = false) { this.leave(); this.client = client; this.solo = solo; }

  /** Saiu da sala: fecha tudo e devolve o microfone. */
  leave() {
    for (const id of [...this.peers.keys()]) this.#close(id);
    this.state = 'off'; this.#closeMic(); this.client = null; this.sent = 0;
  }

  // ---------------------------------------------------------------- quadro a quadro

  update(dt) {
    this.now += dt;
    const { client } = this;
    if (!client?.info) return;
    const state = this.state === 'mic' ? 2 : this.joined ? 1 : 0;
    if (state !== this.sent) { this.sent = state; client.setVoice(state); }
    this.#listenToMe(dt);
    this.#sync(client);
    for (const s of client.signals.splice(0)) {
      let p = this.peers.get(s.from);
      if (p && p.link === s.link && s.d.k === 'offer' && !p.first) {
        // Segundo convite: o outro recomeçou, e daqui também. Trocado já, para os endereços que vêm atrás caírem na conexão nova.
        if (p.offered) { this.#connect(p.id, p.link, false, p.tries); p = this.peers.get(s.from); }
        p.offered = true;
      }
      if (p && p.link === s.link) p.chain = p.chain.then(() => this.#receive(p, s.d)).catch((e) => console.warn('voz:', e.message));
      else if (this.joined && this.now - (s.at ??= this.now) < KEEP) client.signals.push(s);      // chegou antes da lista da sala
    }
  }

  /** Está falando? O ruído de fundo do lugar sobe o limite; uma pausa curta entre palavras ainda conta como fala. */
  #listenToMe(dt) {
    if (!this.mic || this.state !== 'mic') { this.talking = false; return; }
    const v = levelOf(this.mic.meter, this.mic.buffer);
    this.floor += (v - this.floor) * Math.min(1, dt * (v < this.floor ? 4 : 0.06));
    this.quiet = v > Math.max(CFG.threshold, this.floor * 2.5) ? 0 : this.quiet + dt;
    this.talking = this.quiet < 0.35;
  }

  /** Conecta com quem está na voz e fecha com quem saiu. Dos dois, quem chegou primeiro na sala faz o convite. */
  #sync(client) {
    const list = this.joined ? client.info.voice ?? [] : [], me = list.find(([id]) => id === client.id), want = new Map();
    if (me) for (const [id, link] of list) if (id !== client.id) want.set(id, link);
    for (const [id, p] of this.peers) if (want.get(id) !== p.link) this.#close(id);
    for (const [id, link] of want) if (!this.peers.has(id)) this.#connect(id, link, me[1] < link);
    for (const p of this.peers.values()) {
      if (p.up || p.failed || this.now < p.since + LATE) continue;
      if (p.tries < TRIES) this.#connect(p.id, p.link, p.first, p.tries + 1);
      else { p.failed = true; this.onproblem(`A voz de ${client.info.roster.find((x) => x.id === p.id)?.name ?? 'alguém'} não conectou nesta rede.`); }
    }
  }

  #connect(id, link, first, tries = 1) {
    this.#close(id);
    const { client } = this, pc = new RTCPeerConnection({ iceServers: CFG.iceServers });
    const p = { id, link, pc, first, tries, since: this.now, up: false, failed: false, offered: false, sender: null, ice: [], chain: Promise.resolve() };
    this.peers.set(id, p);
    const mine = () => this.peers.get(id) === p;
    p.send = (d) => { if (mine()) client.signal(id, link, d); };
    pc.onicecandidate = (e) => { if (e.candidate?.candidate) p.send({ k: 'ice', candidate: e.candidate.candidate, mid: e.candidate.sdpMid, line: e.candidate.sdpMLineIndex }); };
    pc.ontrack = (e) => { if (mine()) this.sound.addVoice(id, e.streams[0] ?? new MediaStream([e.track])); };
    pc.onconnectionstatechange = () => {
      if (!mine()) return;
      if (pc.connectionState === 'connected') { p.up = true; p.failed = false; p.tries = 1; } else if (pc.connectionState === 'failed') { p.up = false; p.since = this.now - LATE + 1; }
    };
    if (first) p.chain = p.chain.then(async () => {
      p.sender = pc.addTransceiver('audio', { direction: 'sendrecv' }).sender;      // pronta nos dois sentidos: ligar o microfone depois não pede outro convite
      await p.sender.replaceTrack(this.mic?.track ?? null);
      await pc.setLocalDescription(await pc.createOffer());
      p.send({ k: 'offer', sdp: pc.localDescription.sdp });
    }).catch((e) => console.warn('voz:', e.message));
  }

  async #receive(p, d) {
    if (this.peers.get(p.id) !== p) return;
    const { pc } = p;
    if (d.k === 'ice') {
      const c = { candidate: d.candidate, sdpMid: d.mid, sdpMLineIndex: d.line };
      if (pc.remoteDescription) await pc.addIceCandidate(c).catch(() => {}); else p.ice.push(c);
      return;
    }
    if (d.k === 'offer' && !p.first) {
      await pc.setRemoteDescription({ type: 'offer', sdp: d.sdp });
      const t = pc.getTransceivers()[0];
      t.direction = 'sendrecv'; p.sender = t.sender;
      await p.sender.replaceTrack(this.mic?.track ?? null);
      await pc.setLocalDescription(await pc.createAnswer());
      p.send({ k: 'answer', sdp: pc.localDescription.sdp });
    } else if (d.k === 'answer' && p.first && pc.signalingState === 'have-local-offer') await pc.setRemoteDescription({ type: 'answer', sdp: d.sdp });
    else return;
    for (const c of p.ice.splice(0)) await pc.addIceCandidate(c).catch(() => {});
  }

  #close(id) {
    const p = this.peers.get(id);
    if (!p) return;
    this.peers.delete(id);
    p.pc.close();
    this.sound.dropVoice(id);
  }
}
