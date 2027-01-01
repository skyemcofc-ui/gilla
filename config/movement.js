// Todas as constantes de movimento. Unidades: metros, segundos, radianos.
// Humano, bots e monstro leem este mesmo objeto.
export const MOVEMENT = {
  // --- corpo ---
  halfWidth: 0.32,          // meia largura da caixa de colisão
  height: 1.3,
  eyeHeight: 1.1,
  stepHeight: 0.36,         // degrau que o corpo sobe sem pular

  // --- chão e ar ---
  gravity: 16,
  runSpeed: 5.6,
  groundAccel: 11,
  friction: 6.5,
  stopSpeed: 2,
  jumpSpeed: 5.7,           // ~1 m de altura
  jumpChargeTime: 0.99,     // s segurando o espaço até encher o círculo da mira. No meio de um passo de 1/60 s, para a rede não arredondar diferente
  jumpChargedSpeed: 10.6,   // ~3,4 m: 3,5 vezes o pulo normal, só com o círculo cheio
  jumpChargedWait: 0.5,     // soltou cheio no ar: o pulo sai se tocar em algo dentro deste tempo
  coyoteTime: 0.08,         // ainda pula logo depois de sair da borda
  jumpBuffer: 0.1,          // espaço apertado um pouco antes de tocar o chão vale

  // --- bhop (aceleração no ar estilo Source) ---
  airAccel: 2.6,
  airSpeedCap: 1.0,         // teto da velocidade desejada no ar (o "30 u/s" do Source)
  maxGainPerJump: 1.1,      // ganho máximo de velocidade horizontal por pulo (m/s)
  maxBhopSpeed: 13,         // teto absoluto que o strafe consegue atingir
  bhopGrace: 0.07,          // sem atrito neste intervalo após pousar: pular aqui preserva tudo

  // --- braços ---
  armReach: 2.2,            // distância máxima ombro -> mão
  shoulderWidth: 0.3,
  shoulderDrop: 0.18,       // ombro abaixo do olho
  handCooldown: 0.22,       // espera por mão depois de soltar
  armExtendSpeed: 11,       // m/s com que o braço estica enquanto o botão está segurado
  armRetractSpeed: 16,
  armDroop: 0.45,           // rad: sem nada na mira, o braço cai um pouco e encontra o chão à frente
  floorLook: 0.6,           // olhando mais para cima que isto (rad), a mão deixa de procurar o chão
  handRadius: 0.25,         // a mão agarra o que estiver a esta distância dela
  // Segurar basta: a mão que agarrou puxa o corpo. Alternar as mãos (ou segurar as duas) faz andar e escalar.
  armWalkSpeed: 6.6,        // velocidade que as passadas de braço no chão alcançam
  armPullAccel: 48,
  strokeBehind: 0.45,       // a passada termina com a mão esta distância atrás do ombro
  strokeLift: 1.5,          // pulinho de cada passada
  strokeGrip: 7,            // quanto a passada corrige a velocidade para onde se olha
  armPullSpeed: 5.2,        // subida puxando parede, beirada ou teto
  hangAbove: 0.22,          // na parede, o ombro para esta altura acima da mão
  climbLook: 0.35,          // olhando para cima mais que isto (rad), segurar as duas mãos escala sozinho
  regripWall: 1.3,          // a mão que está no chão passa para a parede da mira a esta distância
  reachFriction: 0.35,      // fração do atrito enquanto um braço estica para a próxima passada
  ledgeLook: 0.2,           // olhando para cima mais que isto (rad), a mão acha sozinha a borda ao alcance
  hangBelow: 0.5,           // no teto, para esta distância abaixo dela
  // Arrastar o mouse soma um empurrão ao puxão.
  mouseToMeters: 0.0045,    // 1 px de mouse = quanto a mão anda
  pushStrength: 9,          // m/s por metro arrastado
  maxImpulsePerGrip: 7.5,   // orçamento de impulso de cada agarrada
  maxArmSpeed: 11.5,        // o empurrão não acelera acima disto
  floorLift: 0.55,          // quanto do puxão no chão vira subida
  tautReleaseSpeed: 3.2,    // braço esticado e saindo mais rápido que isto: a mão solta
  gripGravityOneHand: 0.35, // peso que sobra pendurado por uma mão ou empurrando
  gripDamping: 4,           // freio enquanto segura parado
  launchDamping: 0.35,      // amortecimento do impulso acumulado depois de soltar
  handSwingSmoothing: 0.05, // janela para medir a velocidade da mão
  breakHandSpeed: 6,        // velocidade da mão que quebra janela
  lookWhileGripping: 0.6,   // com a mão presa, fração do mouse que ainda inclina a câmera (girar é livre)

  // --- escalada (duas mãos) ---
  climbSpeed: 3,
  climbAccel: 14,
  handOverHandTime: 0.2,    // intervalo entre trocas de mão
  mantleUp: 6.2,            // impulso para passar por cima da borda
  mantleForward: 3,
  mantleTime: 0.75,

  // --- água ---
  swimSpeed: 3,
  swimAccel: 9,
  waterDrag: 2.4,
  swimUpSpeed: 2.6,
  waterExitJump: 5.4,

  // --- poderes do monstro (tempos no meio de um passo de 1/60 s, para a rede não arredondar diferente) ---
  dashSpeed: 12,            // investida: reta, na direção em que se olhava ao apertar
  dashTime: 0.44,           // s: uns 5 m
  dashLift: 1.2,            // sai do chão um pouco, para não enroscar em degrau
  dashExit: 7,              // velocidade que sobra no fim
  dashCooldown: 13.99,
  roarCooldown: 24.99,
  scareSpeed: 0.7,          // quem ouviu o rugido de perto anda a esta fração da velocidade
  scareDrag: 7,             // e perde depressa o que tinha acima disso

  // --- modo monstro ---
  monsterSpeedMult: 1,      // só a velocidade de corrida: igual à das presas, e a diferença são os poderes. Bots x bots fica perto de 50%
};
