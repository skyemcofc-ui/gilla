// Regras da partida (o que não é movimento).
export const GAME = {
  fixedStep: 1 / 60,
  mouseSensitivity: 0.0022,

  matchSize: 4,             // bots completam até este total
  maxHumans: 8,

  rounds: 7,
  voteTime: 9,
  chosenTime: 5,            // espera entre rodadas quando o dono da sala já escolheu o mapa
  revealTime: 6,            // presas correm, monstro fica parado
  huntTime: 120,
  resultTime: 7,
  endTime: 14,

  sonarInterval: 45,
  sonarDuration: 4,

  tagReach: 1.7,            // modo Tag: alcance da mão do pegador
  tagBodyDistance: 0.85,    // colado na presa a mão pega sem precisar mirar
  tagCone: 0.45,            // cosseno mínimo entre a mira e a presa
  catchPause: 0.9,          // o monstro fica parado depois de tirar alguém da rodada
  hold: {                   // presa na mão do monstro
    reach: 2.1,             // m: o F aparece e agarra a esta distância
    cone: 0.2,              // cosseno mínimo entre a mira e a presa: basta estar mais ou menos à frente
    slack: 0.45,            // m a mais no servidor: na tela a presa aparece um pouco atrasada
    buffer: 0.25,           // s: F apertado um instante antes ainda vale
    graspTime: 1,           // s depois do F para segurar um botão do mouse, senão ela cai da mão
    tearArm: 1.15,          // s puxando para arrancar um braço
    tearHead: 2.3,          // e a cabeça, que elimina na hora
    clickGain: 0.111,       // presa: quanto cada clique enche o esforço (1 = escapou)
    clickDecay: 0.389,      // quanto ele perde por segundo: menos de 4 cliques por segundo não sai do lugar
    clickRate: 8,           // cliques por segundo que contam, no máximo: escapar leva pelo menos 2 s
    botClicks: [3, 8],      // cliques por segundo de uma presa bot (sorteado a cada vez)
    distance: 1.2,          // m à frente do monstro
    maxRise: 1.7,           // diferença de altura máxima para pegar e segurar
    breakDistance: 2.6,     // afastou mais que isto: escapou
    liftTime: 0.7,          // tempo para puxar a presa até a altura do monstro
    dropPause: 0.9,         // o monstro soltou: s parado
    escapePause: 1.4,       // a presa escapou: s de vantagem
  },

  tag: {                    // modo Tag: quem é pego vira pegador; vence quem sobrar por último
    rounds: 5,
    revealTime: 5,          // vantagem para fugir do primeiro pegador
    huntTime: 120,
    speedMult: 1,           // pegadores correm igual: são cada vez mais, e já basta
    stun: 1.2,              // s parado ao virar pegador
    cooldown: 0.5,          // s entre dois toques do mesmo pegador
    pointsTag: 1,
    pointsLast: 3,          // para quem escapa até o fim
  },

  botFearRadius: 13,        // presa foge a esta distância mesmo sem ver o monstro
  botReaction: [0.28, 0.52],  // s entre alcançar a presa e golpear (sorteado por bot)

  carryLimit: 3,
  itemValue: { gold: 1, diamond: 3 },
  interactReach: 2.3,

  platformSinkSpeed: 0.6,
  platformRiseSpeed: 0.45,
  platformSinkDepth: 1.7,

  mako: {
    baseSpeed: 2.6,         // rodada 1: mais lento que o nado (3 m/s)
    speedPerRound: 0.65,    // rodada 7: 6,5 m/s
    baseAccel: 4,
    accelPerRound: 1,
    maxRound: 7,
    catchDistance: 1.0,
    loseInterest: 4,        // desiste depois deste tempo com o alvo fora d'água
  },

  net: {
    snapshotEvery: 2,       // um retrato a cada 2 passos = 30 por segundo
    interpolationDelay: 0.1,// os outros jogadores são desenhados com este atraso
    maxInputBurst: 20,      // passos que um cliente atrasado pode recuperar de uma vez
    silenceSteps: 30,       // sem comandos por meio segundo: o servidor segue com o corpo parado
  },
};
