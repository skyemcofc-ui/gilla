// Lê a saída do extract.py: { head, chunk(i), solid }.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

export function readRaw(dir, id) {
  const head = JSON.parse(readFileSync(join(dir, `${id}.raw.json`), 'utf8'));
  const file = readFileSync(join(dir, `${id}.raw.bin`)), buf = file.buffer.slice(file.byteOffset, file.byteOffset + file.length);
  const part = (c, stride) => ({ ...c, data: new Float32Array(buf, c.data, c.verts * stride), index: new Uint32Array(buf, c.index, c.tris * 3) });
  return { head, chunks: head.chunks.map((c) => part(c, 12)), solid: part(head.solid, 3) };
}
