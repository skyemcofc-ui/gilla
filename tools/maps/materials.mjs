// Aparência de cada material dos arquivos originais. Texturas que não vieram no pacote ganham uma parecida.
const SWAP = {
  minewall: 'cavewall1', riverwall: 'caverock', riverbed: 'caverock', canyon5: 'canyon2', woodensupport: 'logsupport', table: 'picnictable',
  crate: 'darkerbrownpanel', cratetexture: 'darkerbrownpanel', metalbare: 'shelfmetal', carttexture: 'shelfmetal', rusty: 'metalpattern', computerknobs: 'metalpattern', hats: 'picnictable',
};
const TINT = { rusty: [0.75, 0.42, 0.28], plastic: [0.2, 0.22, 0.24], redpanel: [0.62, 0.12, 0.1], screen: [0.05, 0.2, 0.2], Mirror: [0.35, 0.4, 0.42], canyon5: [0.95, 0.8, 0.7] };

/** { image, color, glow, cut, double, loose, pixel } : glow = brilho próprio; loose = luz sem depender da face. */
export function material(map, name, info = {}) {
  const base = name.replace(/\.\d+$/, '').replace(/_\d+$/, ''), color = info.color ?? [1, 1, 1];
  if (map === 'backrooms') return { image: info.image ?? null, color, rough: /Metal|Rust/.test(name) ? 0.6 : 0.95 };
  if (/^crystal/.test(base)) return { image: null, color: color.map((x) => x ** 7), glow: 0.4, rough: 0.25 };
  if (base === 'Light') return { image: null, color: [1, 0.76, 0.42], glow: 2.2, rough: 1 };
  const file = info.image?.replace(/\.\w+$/, ''), image = SWAP[base] ?? SWAP[file] ?? (TINT[base] || TINT[file] ? null : file ?? null);
  return {
    image, color: TINT[base] ?? TINT[file] ?? color, rough: /metal|bronze|rusty/.test(base) ? 0.5 : 0.95, pixel: true,
    ...(/leaves|bush/.test(base) ? { cut: true, double: true, loose: true } : {}),
  };
}
