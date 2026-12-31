// O que cada mapa tem além da malha: altura útil, limites invisíveis, água, reciclagem, itens e nascimentos.
// Coordenadas do jogo (x, y para cima, z), as mesmas que extract.py grava. bake.mjs encaixa cada ponto na rota mais próxima.
export const PLACES = {
  floresta: {
    top: 18.6, bottom: -20,                 // acima disto é só a borda dos penhascos
    limits: ([w, , d]) => [[-2, 18.8, -2, w + 2, 20, d + 2]],
    water: [],
    recycler: [38, 0, 106],
    prey: [34, 0, 114], monster: [47.6, 0, 89],        // as presas na clareira; o monstro sai do toco oco
    gold: { count: 14, where: (y) => y > -1.5 && y < 3 },
    diamond: { count: 7, where: (y) => y > 5 || y < -4 },      // galhos altos, caverna e fundo do cânion
    sun: [0.45, 0.8, 0.38],
  },
  backrooms: {
    top: 2.9, bottom: -8,
    limits: () => [],
    water: [[1.6, -6.85, 7.2, 24.7, -4.4, 24.5]],      // o salão fundo
    makoHome: [12, -6.2, 12],
    recycler: [21, 0, 48.5],                            // sala do ouro
    prey: [36, 0, 33], monster: [66, 0, 60],
    gold: { count: 14, where: (y) => y > -0.5 && y < 0.3 },
    diamond: { count: 6, where: (y) => y > 0.8 || y < -6 },    // em cima dos móveis e no fundo da água
    sun: null,
  },
};
