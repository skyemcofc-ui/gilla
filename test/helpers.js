// Apoio dos testes.
import { MAPS } from '../src/mapdata.js';

/** Faz a votação dar sempre neste mapa, seja qual for o voto. Devolve a própria partida. */
export const playOn = (match, id) => {
  const i = MAPS.findIndex((m) => m.id === id);
  match.tally = () => i;
  return match;
};

/** Mapas feitos em planta (com andares, portas e janelas) e mapas feitos em malha. */
export const PLAN_MAPS = MAPS.filter((m) => m.upper);
export const MESH_MAPS = MAPS.filter((m) => !m.upper);
