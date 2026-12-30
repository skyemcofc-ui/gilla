// Regras da partida (o que não é movimento).
export const GAME = {
  fixedStep: 1 / 60,
  mouseSensitivity: 0.0022,

  matchSize: 4,             // bots completam até este total
  maxHumans: 8,

  rounds: 7,
  voteTime: 9,
  revealTime: 6,            // presas correm, monstro fica parado
  huntTime: 120,
  resultTime: 7,
  endTime: 14,

  sonarInterval: 45,
  sonarDuration: 4,

  tagReach: 1.7,            // alcance do golpe do monstro
  tagBodyDistance: 0.85,    // colado na presa a mão pega sem precisar mirar
  tagCone: 0.45,            // cosseno mínimo entre a mira e a presa
  tagCooldown: 0.6,
  catchPause: 1.4,          // o monstro fica parado depois de tirar alguém da rodada
  hold: {                   // presa na mão do monstro
    maxTime: 5,             // s até ela escapar sozinha
    tearArm: 0.8,           // s puxando para arrancar um braço
    tearHead: 1.5,          // e a cabeça, que elimina na hora
    distance: 1.2,          // m à frente do monstro
    maxRise: 1.7,           // diferença de altura máxima para pegar e segurar
    breakDistance: 2.6,     // afastou mais que isto: escapou
    fallTime: 0.7,          // recém-pega no ar: os dois ainda caem, a altura não conta
    dropPause: 0.9,         // vantagem de quem escapa
    dropCooldown: 1.5,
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
