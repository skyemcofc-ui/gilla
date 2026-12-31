# Gilla

Protótipo de terror em primeira pessoa no navegador. Você é um gorila, anda com os braços e com bhop, e um dos jogadores vira monstro. Three.js e módulos JavaScript puros: não há etapa de build.

## Rodar

Precisa do Node 20 ou mais novo.

```
npm install
npm start        # http://localhost:5178, só nesta máquina
npm run lan      # também na rede local; o terminal mostra o endereço para os amigos
npm test
```

Para usar outra porta: `PORT=8080 npm start`.

## Controles

| Tecla | O que faz |
| --- | --- |
| Mouse | olhar |
| W A S D | andar para todos os lados; escalando, subir, descer e ir para o lado |
| A / D no ar | curvam o pulo (bhop) |
| Espaço | pular; segurando até o círculo da mira encher (1 s) e soltando, pula 3,5 vezes mais alto; na água, subir |
| Botão esquerdo / direito | esticar o braço esquerdo / direito |
| F | monstro: agarrar quem estiver perto |
| Cliques rápidos | presa na mão do monstro: escapar |
| Tab | liga e desliga o auto-bhop (segurar espaço repete o pulo, em vez de carregar) |
| E | pegar item, abrir ou fechar porta, reciclar |
| 1 a 5 | na votação, escolher o mapa |
| 1 / 2 / 3 | monstro com a presa na mão: braço esquerdo, braço direito ou cabeça |
| M | som |
| Esc | solta o mouse; jogando sozinho, também pausa |

## Movimento

**Braços.** Segure um botão: o braço estica, a mão agarra o que tocar e puxa você.

- Chão: uma passada para onde você olha. Alterne os botões, ou segure os dois, para correr com os braços.
- Parede ou borda: puxa para cima e passa por cima dela.
- Teto: balança até a mão. Com W, anda pendurado.
- Arrastar o mouse com a mão presa dá um empurrão extra.
- Ao soltar, você mantém a velocidade, que vai caindo aos poucos. O braço tem alcance máximo, e a mão espera um instante antes de agarrar de novo.

**Escalar.** Com as duas mãos presas, W sobe, S desce e A/D vão para o lado. Segurar os dois botões olhando para cima já escala sozinho. No mezanino, olhe um pouco para cima ao chegar: a mão procura a borda.

**Bhop.** Pule de novo assim que tocar o chão para não perder velocidade. No ar, segure A ou D e gire a câmera para o mesmo lado para ganhar mais. Cada pulo tem um limite de ganho.

## Mapas

| | Mapa | Como é |
| --- | --- | --- |
| 1 | **Floresta** | árvores para escalar, plataformas, cânion e caverna; noite no modo monstro, dia no Tag |
| 2 | **Backrooms** | labirinto amarelo, escritório e um salão alagado onde mora o Mako (seco no Tag) |
| 3 a 5 | Base Abandonada, Estação Alagada, Ala de Reciclagem | os mapas antigos, com portas, janelas, chave-cartão e plataformas que afundam |

Floresta e Backrooms são os principais: aparecem maiores na votação, e os bots só votam neles. O voto de uma pessoa sempre vence o dos bots.

## Regras

O modo é escolhido no menu ou, na sala, por quem a criou. Cada rodada começa com a votação do mapa.

O dono da sala pode fixar o mapa e quem começa como monstro (no Tag, quem começa pegando). Ele escolhe na sala ou na tela entre as rodadas, e a escolha vale até ele voltar para **Votação** e **Sorteio**. Sozinho com bots, o dono é você.

São 7 rodadas no modo monstro e 5 no Tag.

### Modo monstro

- Um jogador é sorteado como monstro, ou escolhido pelo dono da sala. No sorteio, ninguém repete antes de todos terem sido.
- As presas têm alguns segundos para correr; depois a caçada dura 2 minutos.
- O monstro chega perto, vê o aviso na tela e aperta **F** para agarrar. Depois segura um botão do mouse (tem 1 segundo para isso); enquanto segurar, a presa não cai.
- Para arrancar, mire na parte e segure o outro botão. Segurar 1, 2 ou 3 também escolhe e puxa. Um braço leva pouco mais de 1 segundo, e a cabeça, pouco mais de 2.
  - Sem um braço, a presa ainda anda e sobe em caixas e mezaninos, mas não em paredes altas.
  - Sem os dois, continua viva, mas não se mexe e derruba o que carregava.
  - Sem a cabeça, morre, derruba tudo e passa a assistir pela câmera do monstro.
- A presa escapa clicando muito rápido, com qualquer botão, por 2 a 3 segundos. Não há relógio: sem clicar, ela continua presa. Quem escapa ganha uma pequena vantagem antes de o monstro poder agarrar de novo.
- Se o monstro soltar o botão, a presa também escapa.
- A cada 45 s o sonar mostra todo mundo através das paredes por alguns segundos.
- O monstro vence se nenhuma presa puder mais se mexer. Se o tempo acabar antes, as presas vencem.

Nos mapas:

- Ouro vale 1 ponto e diamante vale 3, mas só depois de reciclados na sala de reciclagem. Cabem 3 por vez.
- Tocar na água chama o Mako. Ele fica mais rápido a cada rodada, até a sétima. A Floresta não tem água.

Só nos três mapas antigos:

- Abrir ou fechar uma porta de perigo faz barulho, e o monstro bot escuta.
- Janela só quebra com a mão rápida, e também faz barulho.
- A chave-cartão abre a porta trancada da área inferior, onde fica o corredor alagado. As plataformas afundam com você em cima.
- O poço da área inferior volta para o andar de cima. A escotilha só abre para quem vem de baixo.

### Modo Tag

Os mesmos mapas, sem itens, sem sonar, sem Mako e com a área inferior dos mapas antigos fechada. Um jogador começa como pegador, e quem a mão dele tocar vira pegador também, depois de um instante parado. A rodada acaba quando sobra um só fugindo, que vence. Se os 2 minutos acabarem antes, vencem todos os que ainda fogem. Cada toque vale 1 ponto, e escapar até o fim vale 3.

## Multijogador

Um jogador clica em **Criar sala** e passa o link ou o código; os outros abrem o link ou digitam o código em **Entrar**. Quem criou a sala escolhe o modo, o mapa e o monstro, e começa a partida. Bots completam até 4 participantes, e cabem até 8 pessoas por sala. Quem sai é substituído por um bot no mesmo lugar. Se recarregar a página e clicar em **Entrar**, volta para o mesmo corpo.

Para jogar em mais de um computador, use `npm run lan` e abra a página pelo endereço da rede local, não por `localhost`.

### Na internet (Render)

O projeto roda como *Web Service* do Render, sem mudar nada: build `npm install`, start `npm start`. O servidor usa a porta que o Render informa. No plano gratuito ele dorme sem uso, e a primeira visita demora para abrir. Uma sala só existe enquanto o servidor está ligado.

O servidor calcula a partida. Cada cliente prevê o próprio corpo com o mesmo código de física e se corrige pelo servidor. Jogar sozinho usa a mesma sala, dentro da própria página.

## Onde mexer

| Quero mudar | Arquivo |
| --- | --- |
| Corrida, pulo, bhop, braços, escalada, nado | `config/movement.js` |
| Tempos, pontos, sonar, Mako, bots, Tag, rede | `config/game.js` |
| Tempo de arrancar, força dos cliques, alcance do F | `hold` em `config/game.js` |
| Luz, neblina e lanterna de Floresta e Backrooms | `src/mapdata.js` |
| Plantas dos mapas antigos (texto, um caractere por célula) | `src/mapdata.js` |
| Volume e variação dos efeitos | `SPEC` em `tools/audio/effects.mjs`, e rodar de novo |
| Volume do ambiente e da música | `src/sounds/ambience.js` |

Depois de mudar o movimento ou um mapa, rode `npm test`: `test/routes.test.js` e `test/meshmaps.test.js` conferem se os bots ainda completam as subidas, os saltos e as quedas.

## Pastas

```
server.js              páginas e salas (WebSocket)
index.html             menu e painéis
config/                constantes do movimento e da partida
src/main.js            liga entrada, rede, desenho e som
src/input.js           teclado e mouse -> intenção
src/movement.js        física dos braços, bhop, escalada e nado
src/collision.js       colisão e raios
src/mapdata.js map.js  plantas; portas, janelas, itens, água e plataformas
src/meshmap.js mesh*.js  Floresta e Backrooms: malha, colisão por triângulos e rotas
src/nav.js bots.js climb.js  caminhos, decisões e escalada dos bots
src/round.js           fases, regras e placar
src/monster.js         golpe, partes do corpo, sorteio, sonar e Mako
src/player.js vec.js   participante; vetores e sorteio com semente
src/net/               protocolo, sala, cliente e transporte
src/render/ hud.js     cena 3D; tudo que é HTML na tela
src/audio.js sounds/   som e tabelas de efeitos e ambiente
assets/                modelos, mapas, áudio e ícone
tools/                 scripts que geram os assets (tools/maps: os dois mapas em malha)
test/                  testes (rodam sem navegador)
vendor/three/          cópia local do Three.js
```

## Refazer os assets

```
blender --background --python tools/blender/build_assets.py   # assets/models/gilla.glb (Blender 4.2+)
node tools/audio/effects.mjs                                  # efeitos (precisa do ffmpeg)
node tools/audio/ambience.mjs                                 # ambiente e música (precisa do ffmpeg)
```

Floresta e Backrooms são convertidos dos arquivos originais, que não estão no repositório. O texto no topo de cada script diz o que ele espera:

```
blender --background --python tools/maps/extract.py -- ...      # malha, texturas e luzes
node tools/maps/routes.mjs <mapa> <pasta>                      # chão e rotas, testados com a física
node tools/maps/bake.mjs <mapa> <pasta> <texturas>             # luz por vértice e arquivos em assets/maps
node tools/maps/verify.mjs <mapa>                              # bots conferem cada subida e queda
```

Os sons são sintetizados pelos próprios scripts, sem gravações externas.

## Preparado para WebXR

O modo VR não está ligado, mas o caminho está aberto:

- Em `src/render/view.js` a câmera fica dentro de um `rig` que segue os pés do jogador, e o laço usa `setAnimationLoop`.
- A física aceita, por mão, `delta` (quanto a mão andou, em metros) e `ray` (origem e direção). O formato está no topo de `src/movement.js`.
- O protocolo de rede já leva esses dois campos, e o servidor recusa raios que nascem longe do corpo.

Falta ligar `renderer.xr.enabled` e escrever um leitor de controles com o mesmo `sample()` de `src/input.js`.

## O que ficou de fora

- WebXR de verdade: nada foi testado em um headset.
- Compensação de latência: o servidor julga o golpe pelas posições dele, e você vê os outros com 0,1 s de atraso ou mais. Com ping alto, um golpe que pareceu certo pode errar.
- Contas e lista de salas públicas: só se entra com o link ou o código.
- Portas, janelas, chave-cartão e plataformas em Floresta e Backrooms, e Mako na Floresta.
- O Mako ignora o monstro, que pode nadar à vontade.
- Os bots não pegam a chave-cartão. Eles só descem se um jogador abrir a porta trancada.

## Antes de publicar

Floresta e Backrooms vêm de arquivos de mapas feitos para outros jogos (Gorilla Tag e GILLA), e os pacotes não trazem licença. Para deixar o jogo público, peça permissão aos autores ou troque esses mapas. O modelo de macaco do GILLA não é usado: o gorila daqui foi feito do zero.
