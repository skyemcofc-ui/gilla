// Camadas contínuas, criaturas, música de tensão e respostas de reverberação.
//   files  sorteia um sem repetir o anterior      gain   volume final
//   pitch  variação aleatória (0.05 = ±5%)        range  metros até sumir
//   bus    ambience e creatures abafam dentro d'água; music e direct não
//   loop   [início, fim] em segundos: o arquivo tem uma sobra de cada lado, então a emenda é exata
//          mesmo que o decodificador acrescente ou corte amostras nas pontas.
// tools/audio/ambience.mjs lê esta tabela (duração dos loops e nomes) para gerar os arquivos.
const DIR = 'assets/audio/ambience/';
const PAD = 0.1;
const BLOCK = 1024 / 48000;        // durações em blocos inteiros do Vorbis: começo e fim saem codificados iguais
const files = (name, n = 0) => (n ? Array.from({ length: n }, (_, i) => `${DIR}${name}_${i + 1}.ogg`) : [`${DIR}${name}.ogg`]);
const loop = (name, seconds, rest) => ({ files: files(name), loop: [PAD, PAD + Math.round(seconds / BLOCK) * BLOCK], ...rest });

export const AMBIENCE = {
  // Fundo de cada mapa (um por vez), carregado só quando o mapa aparece.
  room_floresta: loop('room_floresta', 24, { bus: 'ambience', gain: 0.5, lazy: true }),
  room_backrooms: loop('room_backrooms', 24, { bus: 'ambience', gain: 0.5, lazy: true }),
  room_base: loop('room_base', 24, { bus: 'ambience', gain: 0.5, lazy: true }),
  room_estacao: loop('room_estacao', 24, { bus: 'ambience', gain: 0.5, lazy: true }),
  room_reciclagem: loop('room_reciclagem', 24, { bus: 'ambience', gain: 0.5, lazy: true }),

  drone: loop('drone', 32, { bus: 'ambience', gain: 0.42 }),
  flooded: loop('flooded', 24, { bus: 'ambience', gain: 0.55 }),
  underwater: loop('underwater', 16, { bus: 'direct', gain: 0.8 }),

  // Mesmo andamento e mesma duração: tocam juntas, e a segunda entra quando o monstro está perto.
  tension: loop('tension', 15, { bus: 'music', gain: 0.5 }),
  chase: loop('chase', 15, { bus: 'music', gain: 0.62 }),
  makoTheme: loop('mako_theme', 8, { bus: 'music', gain: 0.85 }),

  monsterBreath: loop('monster_breath', 10.5, { bus: 'creatures', gain: 0.9, range: 16 }),
  monsterStep: { files: files('monster_step', 4), bus: 'creatures', gain: 0.95, pitch: 0.05, range: 30 },
  growl: { files: files('growl', 3), bus: 'creatures', gain: 0.9, pitch: 0.05, range: 32 },
  roar: { files: files('roar', 2), bus: 'creatures', gain: 1, pitch: 0.03, range: 70 },

  makoWake: { files: files('mako_wake'), bus: 'music', gain: 0.9 },
  makoHit: { files: files('mako_hit'), bus: 'creatures', gain: 1, pitch: 0.03, range: 45 },

  tagged: { files: files('tagged', 2), bus: 'creatures', gain: 0.95, pitch: 0.04, range: 34 },

  sonar: { files: files('sonar'), bus: 'music', gain: 0.85 },
  heartbeat: { files: files('heartbeat'), bus: 'direct', gain: 1, pitch: 0.015 },
  omen: { files: files('omen'), bus: 'music', gain: 0.75 },

  // Espalhados: já vêm com a distância gravada (reverberação e perda de agudos).
  groan: { files: files('groan', 4), bus: 'ambience', gain: 0.5, pitch: 0.1, range: 60 },
  pipe: { files: files('pipe', 3), bus: 'ambience', gain: 0.45, pitch: 0.12, range: 60 },
  drip: { files: files('drip', 5), bus: 'ambience', gain: 0.5, pitch: 0.12, range: 40 },
  lamp: { files: files('lamp', 3), bus: 'ambience', gain: 0.3, pitch: 0.04, range: 22 },
};

export const IMPULSES = {
  corridor: `${DIR}ir_corridor.ogg`,
  hall: `${DIR}ir_hall.ogg`,
};
