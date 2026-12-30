"""Lê os modelos dos mapas no Blender e grava malhas simples para o bake.mjs.

blender -b --factory-startup -P tools/maps/extract.py -- <floresta|backrooms> <modelo.fbx|.glb> <pasta de saída>
"""
import bpy, bmesh, json, os, re, sys
import numpy as np
from mathutils import Matrix, Vector

KIND, SRC, OUT = sys.argv[sys.argv.index('--') + 1:]
os.makedirs(OUT, exist_ok=True)
bpy.ops.wm.read_factory_settings(use_empty=True)
(bpy.ops.import_scene.fbx if SRC.endswith('.fbx') else bpy.ops.import_scene.gltf)(filepath=SRC)
bpy.context.view_layer.update()
objects = [o for o in bpy.context.scene.objects if o.type == 'MESH']

CONF = {
    'floresta': {
        'scale': 0.8, 'floor': 0.0, 'chunk': 26,
        # Loja de chapéus e teclado do computador: só enfeite, com texturas que não vieram.
        'drop': r'^([a-z]|RandomRoom|delete|enter|option_\d|up|down|rooms|turn|keyboard|.*(hat|Hat|fez|Fez|sunglasses|Sunglasses|coconut|Coconut|cloche|Cloche|bow|Badge|Button).*|earlyaccess|early_access_model|shelf.*)$',
        'soft': r'leaves|^Light|CaveLight|pillow|bush|monitor|sign|board|stand',     # não segura nem bloqueia
        'hull': r'^crystal|^cactus|climbingrock|claytable|table|stool',
        # Passagens abertas no toco gigante (coordenadas do jogo): canto, canto, eixo da passagem e o que não se corta.
        'cuts': [([41.0, -1.0, 91.9], [44.2, 1.95, 93.5], 0, r'_fixed$'), ([51.2, -1.0, 90.4], [54.4, 1.95, 92.0], 0, r'_fixed$'),
                 ([48.0, 7.72, 93.0], [49.5, 9.35, 95.2], 2, r'_fixed$'), ([48.9, 7.72, 88.9], [50.7, 9.35, 90.9], 2, r'_fixed$'),
                 ([48.4, 0.22, 91.2], [49.6, 1.9, 92.6], 0, r'^Forest_fixed$')],      # boca da caverna
        'frame': 'darkbrownpanel.001',
        'keep_max': 48,                       # corta o túnel que levava a outro mapa (x em unidades do arquivo)
    },
    'backrooms': {
        'scale': 1.0, 'floor': -18.0, 'chunk': 24,
        'drop': r'^$', 'soft': r'Panels|Flicker|Shoe|TableLamp|LooseTile',
        'hull': r'Mannequin|Chair|Armchair|Sofa|FilingCabinet|Television|FloorLamp|SideTable|Dresser|Bed|VendingMachine|WoodDoor|CoffeeTable|SlabChunk|Stand|WoodUnit|Wardrobe|Bookcase',
        'cuts': [], 'frame': None, 'keep_max': None,
    },
}[KIND]

objects = [o for o in objects if not re.search(CONF['drop'], re.sub(r'\.\d+$', '', o.name))]
lo = np.array([1e9] * 3); hi = -lo
for o in objects:
    for c in o.bound_box:
        p = o.matrix_world @ Vector(c)
        if CONF['keep_max'] and p.x > CONF['keep_max'] and o.name == 'Forest_fixed': continue
        lo = np.minimum(lo, p); hi = np.maximum(hi, p)
S = CONF['scale']; PAD = 2.0
# Blender (x, y, z para cima) -> jogo (x, y para cima, -y), com o canto do mapa em (PAD, PAD).
def to_game(p):
    return np.stack([(p[:, 0] - lo[0]) * S + PAD, (p[:, 2] - CONF['floor']) * S, (hi[1] - p[:, 1]) * S + PAD], 1)

def mesh_arrays(o):
    dg = bpy.context.evaluated_depsgraph_get()
    me = o.evaluated_get(dg).to_mesh()
    me.calc_loop_triangles()
    n = len(me.loop_triangles)
    tri = np.empty(n * 3, np.int32); me.loop_triangles.foreach_get('loops', tri)
    vi = np.empty(len(me.loops), np.int32); me.loops.foreach_get('vertex_index', vi)
    co = np.empty(len(me.vertices) * 3, np.float32); me.vertices.foreach_get('co', co); co = co.reshape(-1, 3)
    nr = np.empty(len(me.loops) * 3, np.float32); me.corner_normals.foreach_get('vector', nr); nr = nr.reshape(-1, 3)
    mat = np.empty(n, np.int32); me.loop_triangles.foreach_get('material_index', mat)
    uv = np.zeros((len(me.loops), 2), np.float32)
    if me.uv_layers:
        a = np.empty(len(me.loops) * 2, np.float32); me.uv_layers[0].uv.foreach_get('vector', a); uv = a.reshape(-1, 2)
    col = np.ones((len(me.loops), 4), np.float32)
    if me.color_attributes:
        c = me.color_attributes[0]; a = np.empty(len(c.data) * 4, np.float32); c.data.foreach_get('color', a); a = a.reshape(-1, 4)
        col = a if c.domain == 'CORNER' else a[vi]
    M = np.array(o.matrix_world); R = np.linalg.inv(M[:3, :3]).T
    wp = co @ M[:3, :3].T + M[:3, 3]; wn = nr @ R.T
    wn /= np.maximum(np.linalg.norm(wn, axis=1, keepdims=True), 1e-9)
    if np.linalg.det(M[:3, :3]) < 0: tri = tri.reshape(-1, 3)[:, ::-1].reshape(-1)
    names = [m.name if m else 'none' for m in me.materials] or ['none']
    out = (to_game(wp[vi]), np.stack([wn[:, 0], wn[:, 2], -wn[:, 1]], 1), uv, col, tri.reshape(-1, 3), mat, names)
    o.evaluated_get(dg).to_mesh_clear()
    return out

def hull_arrays(o):
    bm = bmesh.new(); bm.from_mesh(o.data); bm.transform(o.matrix_world)
    r = bmesh.ops.convex_hull(bm, input=bm.verts)
    keep = {g for g in r['geom'] if isinstance(g, bmesh.types.BMFace)}
    bmesh.ops.delete(bm, geom=[f for f in bm.faces if f not in keep], context='FACES')
    bmesh.ops.dissolve_limit(bm, angle_limit=0.12, verts=bm.verts, edges=bm.edges)
    bmesh.ops.triangulate(bm, faces=bm.faces)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    bm.verts.index_update()
    p = np.array([v.co for v in bm.verts], np.float32); t = np.array([[v.index for v in f.verts] for f in bm.faces], np.int32)
    bm.free()
    return to_game(p), t

def cut_box(P, attrs, T, lo_, hi_):
    """Tira de cada triângulo a parte que fica dentro da caixa. attrs: listas por vértice, interpoladas junto."""
    a, b = P[T].min(1), P[T].max(1)
    hit = ((a < hi_) & (b > lo_)).all(1)
    if not hit.any(): return P, attrs, T, 0
    V = np.concatenate([P] + attrs, 1); out, extra = [], []
    base = len(V)
    for t in T[hit]:
        poly = [V[i] for i in t]
        for ax in range(3):
            for lim, sgn in ((lo_[ax], 1), (hi_[ax], -1)):
                ins, outs = [], []
                for i, p in enumerate(poly):
                    q = poly[(i + 1) % len(poly)]; dp, dq = (p[ax] - lim) * sgn, (q[ax] - lim) * sgn
                    (ins if dp >= 0 else outs).append(p)
                    if (dp >= 0) != (dq >= 0):
                        m = p + (q - p) * (dp / (dp - dq)); ins.append(m); outs.append(m)
                for i in range(1, len(outs) - 1): out += [outs[0], outs[i], outs[i + 1]]
                poly = ins
                if len(poly) < 3: break
            if len(poly) < 3: break
    if out: extra = np.array(out, np.float32)
    n = P.shape[1]; V2 = np.concatenate([V, extra]) if len(out) else V
    T2 = np.concatenate([T[~hit], (np.arange(len(out)) + base).reshape(-1, 3)]) if len(out) else T[~hit]
    cols = np.cumsum([n] + [x.shape[1] for x in attrs]); parts = np.split(V2, cols[:-1], 1)
    return parts[0], parts[1:], T2.astype(np.int64), int(hit.sum())

def box_mesh(a, b):
    """Viga retangular com textura contínua."""
    P, N, U = [], [], []
    for ax in range(3):
        u, v = [(2, 1), (0, 2), (0, 1)][ax]
        for s in (0, 1):
            q = []
            for i, j in ((0, 0), (1, 0), (1, 1), (0, 1)):
                p = [0, 0, 0]; p[ax] = (a, b)[s][ax]; p[u] = (a, b)[i][u]; p[v] = (a, b)[j][v]; q.append(p)
            n = [0, 0, 0]; n[ax] = s * 2 - 1
            e = np.cross(np.subtract(q[1], q[0]), np.subtract(q[2], q[0]))
            if np.dot(e, n) < 0: q = q[::-1]
            for k in (0, 1, 2, 0, 2, 3): P.append(q[k]); N.append(n); U.append([q[k][u] * 0.6, q[k][v] * 0.6])
    return np.array(P, np.float32), np.array(N, np.float32), np.array(U, np.float32)

chunks, solids, lamps, marks = {}, [], [], {}
for lo_, hi_, ax, _ in CONF['cuts']:              # moldura: dois pilares e uma viga
    o_ = 2 - ax; w = 0.14
    mid = (lo_[ax] + hi_[ax]) / 2; half = min(0.75, (hi_[ax] - lo_[ax]) / 2)
    beams = [(lo_[o_] - w, lo_[o_], lo_[1], hi_[1], half), (hi_[o_], hi_[o_] + w, lo_[1], hi_[1], half), (lo_[o_] - w, hi_[o_] + w, hi_[1], hi_[1] + w, half)]
    if lo_[1] > 2: beams.append((lo_[o_] - w, hi_[o_] + w, lo_[1] - 0.12, lo_[1], (hi_[ax] - lo_[ax]) / 2 + 0.35))      # prancha no chão das passagens altas
    for u0, u1, y0, y1, h_ in beams:
        a, b = [0, y0, 0], [0, y1, 0]; a[ax], b[ax] = mid - h_, mid + h_; a[o_], b[o_] = u0, u1
        p, n, u = box_mesh(a, b)
        c = np.floor(p.mean(0)[[0, 2]] / CONF['chunk']).astype(int)
        chunks.setdefault((CONF['frame'], int(c[0]), int(c[1])), []).append((p, n, u, np.ones((len(p), 4), np.float32)))
        solids.append(p)
for o in objects:
    P, N, UV, C, T, MI, names = mesh_arrays(o)
    if CONF['keep_max'] and o.name == 'Forest_fixed':
        ok = (P[T][:, :, 0].min(1) - PAD) / S + lo[0] < CONF['keep_max']; T, MI = T[ok], MI[ok]
    c = P.mean(0) if len(P) else np.zeros(3)
    for lo_, hi_, _, uncut in CONF['cuts']:
        if not re.search(uncut, o.name):
            parts = []
            for m in np.unique(MI):               # corta material por material para não perder de quem é cada triângulo
                P2, (N, UV, C), t2, k = cut_box(P, [N, UV, C], T[MI == m], np.array(lo_), np.array(hi_))
                P = P2; parts.append((t2, np.full(len(t2), m, np.int32)))
                if k: print('CUT', o.name, k)
            T = np.concatenate([p[0] for p in parts]); MI = np.concatenate([p[1] for p in parts])
    marks[o.name] = [[round(float(x), 2) for x in P.min(0)], [round(float(x), 2) for x in P.max(0)]]
    if re.search(r'^Light|CaveLight', o.name): lamps.append({'pos': [round(float(x), 2) for x in c], 'name': o.name})
    for m in np.unique(MI):
        t = T[MI == m]; cen = P[t].mean(1)
        cell = np.floor(cen[:, [0, 2]] / CONF['chunk']).astype(int)
        for k in np.unique(cell, axis=0):
            tt = t[(cell == k).all(1)]
            chunks.setdefault((names[m] if m < len(names) else names[0], int(k[0]), int(k[1])), []).append((P[tt.ravel()], N[tt.ravel()], UV[tt.ravel()], C[tt.ravel()]))
    base = re.sub(r'\.\d+$', '', o.name)
    if re.search(CONF['soft'], base) or any(re.search(r'leaves', n) for n in names): continue
    if re.search(CONF['hull'], base): p, t = hull_arrays(o)
    else: p, t = P, T
    solids.append(p[t.ravel()])

blob = bytearray(); head = {'id': KIND, 'size': [round(float(x), 2) for x in (hi - lo)[[0, 2, 1]] * S + np.array([PAD * 2, 0, PAD * 2])], 'chunks': [], 'lamps': lamps, 'marks': marks, 'materials': {}}
def put(a):
    off = len(blob); b = a.tobytes(); blob.extend(b); blob.extend(b'\0' * (-len(blob) % 4)); return off
for (mat, cx, cz), parts in sorted(chunks.items()):
    P, N, U, C = (np.concatenate([p[i] for p in parts]) for i in range(4))
    rec = np.concatenate([np.round(P, 4), np.round(N, 2), np.round(U, 4), np.round(np.clip(C, 0, 1), 3)], 1).astype(np.float32)
    u, inv = np.unique(rec, axis=0, return_inverse=True); inv = inv.reshape(-1)
    t = inv.reshape(-1, 3); t = t[(t[:, 0] != t[:, 1]) & (t[:, 1] != t[:, 2]) & (t[:, 0] != t[:, 2])]
    head['chunks'].append({'material': mat, 'verts': len(u), 'tris': len(t), 'data': put(u), 'index': put(t.astype(np.uint32))})
P = np.round(np.concatenate(solids), 3).astype(np.float32)
u, inv = np.unique(P, axis=0, return_inverse=True); t = inv.reshape(-1, 3)
t = t[(t[:, 0] != t[:, 1]) & (t[:, 1] != t[:, 2]) & (t[:, 0] != t[:, 2])]
_, first = np.unique(np.sort(t, 1), axis=0, return_index=True)
two = len(t) - len(first); t = t[np.sort(first)]
head['solid'] = {'verts': len(u), 'tris': len(t), 'data': put(u), 'index': put(t.astype(np.uint32))}
for m in bpy.data.materials:
    if not m.node_tree: continue
    im = next((n.image for n in m.node_tree.nodes if n.type == 'TEX_IMAGE' and n.image), None)
    b = next((n for n in m.node_tree.nodes if n.type == 'BSDF_PRINCIPLED'), None)
    head['materials'][m.name] = {'image': os.path.basename(im.filepath) or im.name if im else None, 'color': [round(x, 3) for x in b.inputs['Base Color'].default_value[:3]] if b else [1, 1, 1]}
open(os.path.join(OUT, KIND + '.raw.bin'), 'wb').write(blob)
json.dump(head, open(os.path.join(OUT, KIND + '.raw.json'), 'w'))
print('EXT', KIND, 'tamanho', head['size'], 'pedaços', len(head['chunks']), 'verts', sum(c['verts'] for c in head['chunks']), 'tris', sum(c['tris'] for c in head['chunks']), 'colisão', head['solid']['tris'], 'duplicadas', two, 'MB', round(len(blob) / 1e6, 1), 'lâmpadas', len(lamps))
