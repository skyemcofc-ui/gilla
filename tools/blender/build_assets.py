# Modela os objetos do jogo e exporta assets/models/gilla.glb.
# Rode dentro do Blender 4.2+ (Scripting > Run) ou:
#   blender --background --python tools/blender/build_assets.py
# Trabalha em uma cena própria ("Gilla_Assets") e não toca nas outras cenas abertas.
#
# Convenções: 1 unidade = 1 m. No Blender a frente é -Y e o alto é +Z; o exportador glTF converte para
# Y para cima, com a frente em +Z. Cada objeto raiz tem a origem onde o jogo o posiciona.
import bpy
import bmesh
import math
import os
import random
from mathutils import Matrix, Vector, noise

try:
    ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
except NameError:
    ROOT = os.getcwd()
ROOT = globals().get("GILLA_ROOT", ROOT)

SCENE = "Gilla_Assets"
old = bpy.data.scenes.get(SCENE)
if old:
    for o in list(old.collection.all_objects):
        bpy.data.objects.remove(o, do_unlink=True)
    scene = old
else:
    scene = bpy.data.scenes.new(SCENE)
if bpy.context.window:
    bpy.context.window.scene = scene
random.seed(7)


# ------------------------------------------------------------------ materiais

def mat(name, color, rough=0.8, metal=0.0, emit=None, strength=0.0):
    m = bpy.data.materials.get("GL_" + name) or bpy.data.materials.new("GL_" + name)
    m.use_nodes = True
    b = next(n for n in m.node_tree.nodes if n.type == "BSDF_PRINCIPLED")
    b.inputs["Base Color"].default_value = (*color, 1)
    b.inputs["Roughness"].default_value = rough
    b.inputs["Metallic"].default_value = metal
    if emit:
        b.inputs["Emission Color"].default_value = (*emit, 1)
        b.inputs["Emission Strength"].default_value = strength
    m.diffuse_color = (*color, 1)
    return m


PELO = mat("Pelo", (0.55, 0.55, 0.55), 0.95)          # o jogo tinge com a cor de cada jogador
SOMBRA = mat("PeloSombra", (0.2, 0.2, 0.2), 1.0)       # por baixo das camadas de pelo: a mesma cor, escura
PELE = mat("Pele", (0.36, 0.36, 0.35), 0.9)
UNHA = mat("Unha", (0.11, 0.108, 0.105), 0.6)
OLHO = mat("Olho", (0.9, 0.88, 0.8), 0.25)
PUPILA = mat("Pupila", (0.01, 0.01, 0.01), 0.15)
MPELE = mat("MonstroPele", (0.075, 0.06, 0.065), 0.55)
MCARNE = mat("MonstroCarne", (0.32, 0.05, 0.04), 0.35)
MOSSO = mat("Osso", (0.72, 0.66, 0.52), 0.55)
MOLHO = mat("MonstroOlho", (1, 0.12, 0.04), 0.3, 0, (1, 0.1, 0.03), 9)
KDORSO = mat("MakoDorso", (0.045, 0.085, 0.11), 0.35)
KVENTRE = mat("MakoVentre", (0.42, 0.45, 0.42), 0.45)
KOLHO = mat("MakoOlho", (0.6, 1, 0.75), 0.2, 0, (0.35, 1, 0.6), 7)
OURO = mat("Ouro", (1.0, 0.62, 0.13), 0.28, 1.0, (0.9, 0.45, 0.05), 0.12)
DIAMANTE = mat("Diamante", (0.55, 0.9, 1.0), 0.05, 0.1, (0.2, 0.75, 1.0), 0.8)
ACO = mat("Aco", (0.23, 0.25, 0.26), 0.5, 0.85)
ACOESC = mat("AcoEscuro", (0.07, 0.075, 0.08), 0.6, 0.7)
TINTA = mat("TintaVerde", (0.12, 0.3, 0.2), 0.55, 0.2)
AVISO = mat("Aviso", (0.95, 0.55, 0.06), 0.55)
LUZV = mat("LuzVerde", (0.3, 1, 0.45), 0.4, 0, (0.2, 1, 0.4), 6)
LUZA = mat("LuzLampada", (1, 0.9, 0.7), 0.4, 0, (1, 0.85, 0.6), 8)
MADEIRA = mat("Madeira", (0.24, 0.155, 0.085), 0.9)
MADEIRA2 = mat("MadeiraEscura", (0.13, 0.085, 0.05), 0.9)
PLAST = mat("Cartao", (0.85, 0.12, 0.09), 0.35, 0, (0.8, 0.08, 0.04), 1.2)
BRANCO = mat("Branco", (0.85, 0.85, 0.8), 0.5)


# ------------------------------------------------------------------ utilitários

def finish(name, bm, mats, smooth=True, angle=40):
    me = bpy.data.meshes.new(name)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    bm.to_mesh(me)
    bm.free()
    for m in mats:
        me.materials.append(m)
    ob = bpy.data.objects.new(name, me)
    scene.collection.objects.link(ob)
    if smooth:
        me.shade_smooth()
        me.set_sharp_from_angle(angle=math.radians(angle))
    return ob


def blob(bm, center, radii, mi=0, rot=None, seg=16, rings=10, rough=0.0, freq=3.0, taper=0.0):
    """Elipsoide deformado: base das formas orgânicas."""
    before = set(bm.verts)
    bmesh.ops.create_uvsphere(bm, u_segments=seg, v_segments=rings, radius=1)
    vs = [v for v in bm.verts if v not in before]
    m = Matrix.Translation(center) @ (rot or Matrix.Identity(4))
    for v in vs:
        p = v.co.copy()
        if rough:
            p *= 1 + rough * noise.noise(p * freq + Vector(center) * 5)
        k = 1 + taper * p.z
        p = Vector((p.x * radii[0] * k, p.y * radii[1] * k, p.z * radii[2]))
        v.co = m @ p
    vset = set(vs)
    for f in bm.faces:
        if f.verts[0] in vset:
            f.material_index = mi
    return vs


def box(bm, center, size, mi=0, rot=None, bevel=0.0):
    before = set(bm.verts)
    bmesh.ops.create_cube(bm, size=1)
    vs = [v for v in bm.verts if v not in before]
    m = Matrix.Translation(center) @ (rot or Matrix.Identity(4)) @ Matrix.Diagonal((*size, 1))
    for v in vs:
        v.co = m @ v.co
    vset = set(vs)
    faces = [f for f in bm.faces if f.verts[0] in vset]
    for f in faces:
        f.material_index = mi
    if bevel:
        edges = list({e for f in faces for e in f.edges})
        r = bmesh.ops.bevel(bm, geom=edges, offset=bevel, segments=1, affect="EDGES")
        for f in r["faces"]:
            f.material_index = mi


def cone(bm, base, tip, r0, r1, mi=0, seg=8):
    base, tip = Vector(base), Vector(tip)
    d = tip - base
    before = set(bm.verts)
    bmesh.ops.create_cone(bm, cap_ends=True, segments=seg, radius1=r0, radius2=max(r1, 1e-4), depth=d.length)
    m = Matrix.Translation((base + tip) / 2) @ d.to_track_quat("Z", "Y").to_matrix().to_4x4()
    vset = {v for v in bm.verts if v not in before}
    for v in vset:
        v.co = m @ v.co
    for f in bm.faces:
        if f.verts[0] in vset:
            f.material_index = mi


def rx(deg):
    return Matrix.Rotation(math.radians(deg), 4, "X")


def ry(deg):
    return Matrix.Rotation(math.radians(deg), 4, "Y")


def rz(deg):
    return Matrix.Rotation(math.radians(deg), 4, "Z")


# ------------------------------------------------------------------ jogador: tronco sem pernas, origem nos pés
# Estilo: poucos polígonos, volumes meio quadrados, cor sólida, rosto e peito cinza, sem pernas.
# Os braços são montados no jogo.

def interp(table, z):
    """Linhas (z, largura, profundidade, deslocamento em y) interpoladas."""
    if z <= table[0][0]:
        return table[0][1:]
    for a, b in zip(table, table[1:]):
        if z <= b[0]:
            t = (z - a[0]) / (b[0] - a[0])
            return tuple(a[i] + (b[i] - a[i]) * t for i in (1, 2, 3))
    return table[-1][1:]


def loft(bm, table, n=12, mi=0, flat=0.45):
    """Seções empilhadas; flat baixo = seção quase quadrada, com cantos arredondados."""
    rings = []
    for z, w, d, oy in table:
        ring = []
        for i in range(n):
            t = 2 * math.pi * (i + 0.5) / n
            c, s = math.cos(t), math.sin(t)
            ring.append(bm.verts.new((w * math.copysign(abs(c) ** flat, c), oy + d * math.copysign(abs(s) ** flat, s), z)))
        rings.append(ring)
    fs = [bm.faces.new((a[i], a[(i + 1) % n], b[(i + 1) % n], b[i])) for a, b in zip(rings, rings[1:]) for i in range(n)]
    fs += [bm.faces.new(rings[0][::-1]), bm.faces.new(rings[-1])]
    for f in fs:
        f.material_index = mi


def plate(bm, table, rows, lift, mi, cols=6, bulge=None):
    """Placa colada na frente de um loft: rows = (z, meia largura)."""
    grid = []
    for z, hw in rows:
        w, d, oy = interp(table, z)
        line = []
        for i in range(cols + 1):
            x = hw * (2 * i / cols - 1)
            y = oy - d * max(0, 1 - min(1, abs(x) / w) ** (2 / 0.45)) ** (0.45 / 2) - lift
            if bulge:
                y -= bulge(x, z)
            line.append(bm.verts.new((x, y, z)))
        grid.append(line)
    edge = grid[0] + [r[-1] for r in grid[1:]] + grid[-1][-2::-1] + [r[0] for r in grid[-2:0:-1]]
    fs = [bm.faces.new((a[i], a[i + 1], b[i + 1], b[i])) for a, b in zip(grid, grid[1:]) for i in range(cols)]
    back = [bm.verts.new(v.co + Vector((0, lift * 2.5, 0))) for v in edge]      # beirada
    for i in range(len(edge)):
        j = (i + 1) % len(edge)
        fs.append(bm.faces.new((edge[i], back[i], back[j], edge[j])))
    for f in fs:
        f.material_index = mi


# Tronco: linhas (z, meia largura, frente, costas). Quadril estreito, peito largo e uma corcova atrás da nuca.
TRONCO = [(0.12, 0.12, 0.085, 0.1), (0.165, 0.172, 0.13, 0.14), (0.3, 0.188, 0.155, 0.15), (0.42, 0.176, 0.15, 0.138),
          (0.54, 0.212, 0.168, 0.158), (0.66, 0.27, 0.196, 0.198), (0.79, 0.292, 0.19, 0.226), (0.885, 0.258, 0.142, 0.222),
          (0.955, 0.17, 0.095, 0.186), (1.0, 0.1, 0.06, 0.13)]
QUINA = 0.42                                  # 1 = redondo, 0 = quadrado


def medida(z):
    return interp(TRONCO, z)


def seco(z, ang, folga=0.0):
    """Ponto da superfície do tronco na altura z: ang 0 = frente (-Y), 90 = lado esquerdo do modelo (+X), 180 = costas."""
    w, f, b = medida(z)
    a = math.radians(ang)
    c, s = math.sin(a), -math.cos(a)
    return Vector(((w + folga) * math.copysign(abs(c) ** QUINA, c), ((f if s < 0 else b) + folga) * math.copysign(abs(s) ** QUINA, s), z))


def tronco(bm, n=20):
    rings = [[bm.verts.new(seco(r[0], 360 * (k + 0.5) / n)) for k in range(n)] for r in TRONCO]
    for a, b in zip(rings, rings[1:]):
        for k in range(n):
            bm.faces.new((a[k], a[(k + 1) % n], b[(k + 1) % n], b[k]))
    bm.faces.new(rings[0][::-1])
    bm.faces.new(rings[-1])


def placa(bm, x0, x1, z0, z1, alto, canto=0.02, cols=6, rows=4, mi=1):
    """Almofada de pele na frente do tronco: retângulo de cantos cortados, mais alto no meio do que na beirada."""
    def frente(x, z):
        w, f, _ = medida(z)
        return -f * max(0.0, 1 - min(1, abs(x) / w) ** (2 / QUINA)) ** (QUINA / 2)
    grid = []
    for r in range(rows + 1):
        v = r / rows
        z, line = z0 + (z1 - z0) * v, []
        cut = canto if r in (0, rows) else 0
        for c in range(cols + 1):
            u = c / cols
            x = (x0 + cut) + (x1 - x0 - 2 * cut) * u
            borda = min(1, min(u, 1 - u) * 5, min(v, 1 - v) * 4)
            line.append(bm.verts.new((x, frente(x, z) - alto * (0.45 + 0.55 * borda), z)))
        grid.append(line)
    fs = [bm.faces.new((a[c], a[c + 1], b[c + 1], b[c])) for a, b in zip(grid, grid[1:]) for c in range(cols)]
    edge = grid[0] + [r[-1] for r in grid[1:]] + grid[-1][-2::-1] + [r[0] for r in grid[-2:0:-1]]
    back = [bm.verts.new(v.co + Vector((0, alto * 2, 0))) for v in edge]
    fs += [bm.faces.new((edge[k], back[k], back[(k + 1) % len(edge)], edge[(k + 1) % len(edge)])) for k in range(len(edge))]
    for f in fs:
        f.material_index = mi


def camada(bm, de, ate, topo, base, folga, dentes, fundo=0.075):
    """Camada de pelo sobre o tronco, com a barra recortada em dentes largos. Ângulos como em seco(); a barra desce até as costas."""
    n = dentes * 2
    cols, passos = [], 4
    for k in range(n + 1):
        ang = de + (ate - de) * k / n
        perto = 0.5 - 0.5 * math.cos(math.radians(ang))                          # 0 na frente, 1 nas costas
        fim = base[0] + (base[1] - base[0]) * perto + (fundo if k % 2 else 0)
        col = []
        for r in range(passos + 1):
            t = r / passos
            z = topo + (fim - topo) * t
            abre = folga * (0.25 + 0.75 * t) if 0 < k < n else -0.022            # solta embaixo; as pontas entram no corpo, sem fresta
            col.append(bm.verts.new(seco(z, ang, abre)))
        cols.append(col)
    for a, b in zip(cols, cols[1:]):
        for r in range(passos):
            bm.faces.new((a[r], b[r], b[r + 1], a[r + 1]))
    # Barra: desce para dentro até o corpo. Fica escura, e o recorte aparece mesmo com luz fraca.
    dentro = [bm.verts.new(seco(max(0.13, c[-1].co.z - 0.028), de + (ate - de) * k / n, -0.004)) for k, c in enumerate(cols)]
    for k in range(n):
        bm.faces.new((cols[k][-1], cols[k + 1][-1], dentro[k + 1], dentro[k])).material_index = 2


CABECA = [(-0.06, 0.09, 0.09, 0.02), (0.0, 0.135, 0.14, 0.01), (0.07, 0.158, 0.17, 0.01), (0.2, 0.168, 0.178, 0.015),
          (0.3, 0.158, 0.165, 0.025), (0.365, 0.118, 0.125, 0.032), (0.39, 0.06, 0.07, 0.04)]


def box_uv(ob, k=1.6):
    """Projeção em caixa: o jogo aplica texturas repetidas de pelo e de pedra."""
    me = ob.data
    uv = me.uv_layers.new(name="UV") if not me.uv_layers else me.uv_layers[0]
    for f in me.polygons:
        n = f.normal
        ax = max(range(3), key=lambda i: abs(n[i]))
        for li in f.loop_indices:
            p = me.vertices[me.loops[li].vertex_index].co
            uv.data[li].uv = ((p.y, p.z), (p.x, p.z), (p.x, p.y))[ax][0] * k, ((p.y, p.z), (p.x, p.z), (p.x, p.y))[ax][1] * k


def gorila():
    bm = bmesh.new()
    tronco(bm)
    camada(bm, 50, 310, 0.7, (0.46, 0.27), 0.034, 6)                               # manto: duas camadas nas costas e nos lados
    camada(bm, 38, 322, 0.985, (0.76, 0.56), 0.052, 7)
    for k in (-1, 1):                                                              # peito em dois blocos, barriga em seis
        x = sorted((0.004 * k, 0.205 * k))
        placa(bm, x[0], x[1], 0.59, 0.795, 0.026, 0.026, 6, 5)
        for z0, z1, w in ((0.468, 0.582, 0.148), (0.352, 0.462, 0.134), (0.236, 0.346, 0.116)):
            x = sorted((0.004 * k, w * k))
            placa(bm, x[0], x[1], z0, z1, 0.015, 0.014, 4, 3)
    body = finish("Gorila_Corpo", bm, [PELO, PELE, SOMBRA], angle=38)

    bm = bmesh.new()                                                               # cabeça: origem no pescoço
    loft(bm, CABECA, n=14)
    snout = lambda x, z: 0.062 * math.exp(-((x / 0.085) ** 2) - ((z - 0.045) / 0.05) ** 2)
    plate(bm, CABECA, [(-0.03, 0.06), (0.01, 0.092), (0.06, 0.1), (0.1, 0.096), (0.145, 0.126), (0.21, 0.13), (0.255, 0.112), (0.28, 0.06)], 0.013, 1, 8, snout)
    box(bm, (0, -0.178, 0.232), (0.235, 0.045, 0.028), 1, rx(-8), 0.01)             # testa pesada
    for s in (-1, 1):
        blob(bm, (0.062 * s, -0.176, 0.168), (0.043, 0.016, 0.042), 3, seg=12, rings=8)
        blob(bm, (0.062 * s, -0.18, 0.168), (0.036, 0.022, 0.035), 2, seg=12, rings=8)
        blob(bm, (0.058 * s, -0.198, 0.167), (0.013, 0.009, 0.014), 3, seg=8, rings=6)
        blob(bm, (0.027 * s, -0.246, 0.07), (0.015, 0.012, 0.011), 3, rot=ry(24 * s), seg=8, rings=5)
        blob(bm, (0.178 * s, 0.02, 0.16), (0.026, 0.05, 0.058), 1, seg=8, rings=6)
    box(bm, (0, -0.236, 0.013), (0.1, 0.02, 0.009), 3)                             # boca
    head = finish("Gorila_Cabeca", bm, [PELO, PELE, OLHO, PUPILA], angle=50)
    for o in (body, head):
        box_uv(o)
    return [body, head]


def chapeus():
    """Acessórios próprios; origem no pescoço, como a cabeça."""
    bm = bmesh.new()                                                               # cone de festa listrado
    n, top = 14, 0.8
    for i in range(5):
        a, b = i / 5, (i + 1) / 5
        cone(bm, (0, 0.04, 0.32 + (top - 0.32) * a), (0, 0.04, 0.32 + (top - 0.32) * b), 0.125 * (1 - a) + 0.004, 0.125 * (1 - b) + 0.004, i, n)
    blob(bm, (0, 0.04, top), (0.03, 0.03, 0.03), 2, seg=8, rings=6)
    party = finish("Chapeu_Festa", bm, [mat("FitaVermelha", (0.85, 0.08, 0.1)), mat("FitaLaranja", (1, 0.42, 0.04)), mat("FitaAmarela", (1, 0.85, 0.1)),
                                        mat("FitaVerde", (0.1, 0.65, 0.2)), mat("FitaAzul", (0.1, 0.25, 0.85))], smooth=False)
    bm = bmesh.new()                                                               # chapéu de pescador
    loft(bm, [(0.262, 0.29, 0.31, 0.02), (0.272, 0.292, 0.312, 0.02), (0.325, 0.2, 0.212, 0.025), (0.43, 0.165, 0.175, 0.03), (0.445, 0.145, 0.155, 0.03)], 16)
    bucket = finish("Chapeu_Balde", bm, [mat("Tecido", (0.86, 0.95, 0.16), 0.9)], angle=35)
    for o in (party, bucket):
        box_uv(o)
    return [party, bucket]


def bloco(bm, a, b, w, h, mi=0, bevel=0.008):
    """Bloco de cantos chanfrados indo de a até b: um segmento de dedo."""
    a, b = Vector(a), Vector(b)
    d = b - a
    rot = d.to_track_quat("-Y", "Z").to_matrix().to_4x4()
    box(bm, (a + b) / 2, (w, d.length + min(w, h) * 0.35, h), mi, rot, bevel)      # sobra um pouco nas juntas


def mao(name, scale, m_back, m_palm, claws):
    """Mão direita do monstro em blocos, palma para baixo, dedos para a frente (-Y), origem no pulso."""
    bm = bmesh.new()
    k = scale
    box(bm, (0, -0.062 * k, 0), (0.142 * k, 0.135 * k, 0.062 * k), 0, None, 0.013 * k)
    box(bm, (0, -0.064 * k, -0.026 * k), (0.116 * k, 0.112 * k, 0.026 * k), 1, None, 0.007 * k)     # palma
    n, passo = 4, 0.0365
    for i in range(n):
        x = (i - (n - 1) / 2) * passo
        l = (0.066, 0.078, 0.074, 0.058)[i] * k * 1.45
        a = Vector((x * k, -0.122 * k, 0.002 * k))
        b = a + Vector((x * 0.14 * k, -l * 0.52, -0.005 * k))
        c = b + Vector((x * 0.06 * k, -l * 0.48, -0.026 * k))
        bloco(bm, a, b, 0.032 * k, 0.036 * k, 0, 0.006 * k)
        bloco(bm, b, c, 0.0305 * k, 0.033 * k, 1, 0.006 * k)
        cone(bm, c, c + Vector((0, -0.055 * k, -0.035 * k)), 0.013 * k, 0, 2, 4)
    t = Vector((-0.062 * k, -0.045 * k, -0.006 * k))                                # polegar para dentro
    t1 = t + Vector((-0.036 * k, -0.026 * k, -0.008 * k))
    t2 = t1 + Vector((-0.012 * k, -0.036 * k, -0.012 * k))
    bloco(bm, t, t1, 0.036 * k, 0.036 * k, 0, 0.007 * k)
    bloco(bm, t1, t2, 0.032 * k, 0.033 * k, 1, 0.006 * k)
    cone(bm, t2, t2 + Vector((-0.012 * k, -0.045 * k, -0.025 * k)), 0.013 * k, 0, 2, 4)
    ob = finish(name, bm, [m_back, m_palm, claws], angle=30)
    box_uv(ob)
    return ob


def mao_gorila(name):
    """Mão direita do jogador: dorso de pelo em camadas, dedos e palma de pele. Palma para baixo, dedos em -Y, origem no pulso."""
    bm = bmesh.new()
    box(bm, (0, -0.094, 0.004), (0.24, 0.19, 0.09), 1, None, 0.02)                  # palma
    box(bm, (0, -0.094, -0.038), (0.19, 0.14, 0.03), 1, None, 0.011)                # almofada
    # Dorso: duas lajes de pelo, a de trás por cima da outra, com a frente em dentes largos.
    for y0, y1, w, z, h, dentes in ((0.03, -0.165, 0.254, 0.042, 0.036, 4), (0.05, -0.085, 0.228, 0.064, 0.038, 3)):
        frente = [(w * (k / (dentes * 2) - 0.5), y1 + (0.0 if k % 2 else 0.04)) for k in range(dentes * 2 + 1)]
        pts = [(-w / 2, y0)] + frente + [(w / 2, y0)]
        up = [bm.verts.new((x * (0.93 if y < y0 else 0.8), y, z + h / 2 - (0.012 if y < y0 else 0))) for x, y in pts]
        low = [bm.verts.new((x, y, z - h / 2)) for x, y in pts]
        bm.faces.new(up)
        bm.faces.new(low[::-1])
        for k in range(len(pts)):
            q = (k + 1) % len(pts)
            bm.faces.new((up[k], low[k], low[q], up[q]))
    # Quatro dedos grossos de dois blocos, um pouco dobrados, com unha chata.
    for k, l in enumerate((0.108, 0.126, 0.12, 0.096)):
        x = (k - 1.5) * 0.0605
        a = Vector((x, -0.178, 0.004))
        b = a + Vector((x * 0.09, -l * 0.52, -0.004))
        c = b + Vector((x * 0.04, -l * 0.48, -0.018))
        bloco(bm, a, b, 0.0585, 0.062, 1, 0.011)
        bloco(bm, b, c, 0.055, 0.054, 1, 0.011)
        box(bm, c + Vector((0, 0.004, 0.026)), (0.032, 0.028, 0.006), 2, rx(18), 0.002)
    # Polegar grosso, aberto para dentro.
    t = [Vector((-0.1, -0.056, -0.006)), Vector((-0.156, -0.1, -0.014)), Vector((-0.17, -0.158, -0.022))]
    bloco(bm, t[0], t[1], 0.064, 0.062, 1, 0.012)
    bloco(bm, t[1], t[2], 0.058, 0.054, 1, 0.011)
    box(bm, t[2] + Vector((-0.002, 0.004, 0.027)), (0.033, 0.028, 0.006), 2, rx(14) @ rz(-12), 0.002)
    ob = finish(name, bm, [PELO, PELE, UNHA], angle=30)
    box_uv(ob)
    return ob


# ------------------------------------------------------------------ monstro: magro, costelas à mostra, mandíbula aberta

def monstro():
    bm = bmesh.new()
    blob(bm, (0, 0.03, 0.72), (0.27, 0.2, 0.3), 0, rough=0.16, freq=4, seg=20, rings=14, taper=0.35)
    blob(bm, (0, 0.06, 0.36), (0.13, 0.12, 0.26), 0, rough=0.2, freq=5)
    blob(bm, (0, -0.07, 0.68), (0.19, 0.12, 0.2), 1, rough=0.1, freq=6)
    for i in range(5):                                                             # costelas
        z = 0.84 - i * 0.075
        w = 0.215 - i * 0.022
        for s in (-1, 1):
            pts = [Vector((s * w * math.sin(t), -0.05 - 0.145 * math.cos(t), z - 0.035 * t)) for t in (0.18, 0.55, 0.95, 1.35)]
            for a, b in zip(pts, pts[1:]):
                cone(bm, a, b, 0.017, 0.015, 2, 6)
    for i in range(7):                                                             # espinhos nas costas
        z = 0.99 - i * 0.1
        y = 0.2 - abs(i - 2) * 0.018
        cone(bm, (0, y - 0.03, z), (random.uniform(-0.02, 0.02), y + 0.13 - i * 0.01, z + 0.06), 0.028, 0, 2, 6)
    for s in (-1, 1):
        blob(bm, (0.25 * s, 0.03, 0.9), (0.12, 0.12, 0.11), 0, rough=0.2, freq=5)
        cone(bm, (0.27 * s, 0.05, 0.96), (0.35 * s, 0.13, 1.12), 0.035, 0, 2, 6)
    ob = finish("Monstro_Corpo", bm, [MPELE, MCARNE, MOSSO])

    bm = bmesh.new()                                                               # cabeça
    blob(bm, (0, 0.05, 0.17), (0.16, 0.2, 0.155), 0, rough=0.1, freq=4, seg=20, rings=14)
    blob(bm, (0, -0.15, 0.14), (0.115, 0.13, 0.075), 0, rough=0.08, freq=5)        # maxilar de cima
    blob(bm, (0, -0.12, -0.035), (0.1, 0.15, 0.035), 0, rot=rx(24), rough=0.08)    # mandíbula caída
    blob(bm, (0, -0.1, 0.045), (0.09, 0.12, 0.06), 1, seg=12, rings=8)             # garganta
    for s in (-1, 1):
        for i in range(6):
            y = -0.265 + i * 0.034
            x = s * (0.03 + 0.075 * math.sqrt(min(1, i / 4.5)))
            cone(bm, (x, y, 0.1), (x * 0.96, y - 0.006, 0.1 - (0.075 if i == 1 else 0.05)), 0.0125, 0, 2, 5)
            cone(bm, (x * 0.88, y + 0.02, -0.062 + i * 0.012), (x * 0.9, y + 0.012, -0.008 + i * 0.012), 0.011, 0, 2, 5)
        blob(bm, (0.075 * s, -0.17, 0.2), (0.032, 0.024, 0.02), 3, rot=ry(18 * s), seg=12, rings=8)
        box(bm, (0.08 * s, -0.175, 0.232), (0.1, 0.07, 0.03), 0, ry(24 * s) @ rx(-14), 0.01)
        cone(bm, (0.09 * s, 0.08, 0.28), (0.19 * s, 0.2, 0.43), 0.042, 0.022, 2, 8)  # chifres quebrados
        cone(bm, (0.19 * s, 0.2, 0.43), (0.17 * s, 0.16, 0.53 if s > 0 else 0.46), 0.022, 0.002 if s > 0 else 0.016, 2, 8)
    head = finish("Monstro_Cabeca", bm, [MPELE, MCARNE, MOSSO, MOLHO])
    for o in (ob, head):
        box_uv(o)
    return [ob, head]


# ------------------------------------------------------------------ Mako: 3 m, frente em -Y, origem no centro

def mako():
    bm = bmesh.new()
    #        y,    meia largura, alto, baixo
    prof = [(-1.52, 0.02, 0.02, 0.02), (-1.38, 0.12, 0.1, 0.05), (-1.15, 0.22, 0.2, 0.12), (-0.85, 0.3, 0.29, 0.22),
            (-0.4, 0.35, 0.35, 0.31), (0.1, 0.31, 0.32, 0.28), (0.6, 0.2, 0.22, 0.19), (1.0, 0.1, 0.12, 0.1), (1.28, 0.055, 0.07, 0.06)]
    n = 18
    rings = []
    for y, w, up, dn in prof:
        ring = []
        for i in range(n):
            t = 2 * math.pi * i / n
            c, s = math.cos(t), math.sin(t)
            ring.append(bm.verts.new((w * math.copysign(abs(c) ** 0.85, c), y, (up if s > 0 else dn) * s)))
        rings.append(ring)
    for a, b in zip(rings, rings[1:]):
        for i in range(n):
            f = bm.faces.new((a[i], a[(i + 1) % n], b[(i + 1) % n], b[i]))
            f.material_index = 1 if sum(v.co.z for v in f.verts) / 4 < -0.05 else 0
    bm.faces.new(rings[0])
    bm.faces.new(rings[-1])

    def fin(points, thick, mi=0):
        a = [bm.verts.new(Vector(p) + Vector(thick)) for p in points]
        b = [bm.verts.new(Vector(p) - Vector(thick)) for p in points]
        fs = [bm.faces.new(a), bm.faces.new(b[::-1])]
        for i in range(len(a)):
            j = (i + 1) % len(a)
            fs.append(bm.faces.new((a[i], b[i], b[j], a[j])))
        for f in fs:
            f.material_index = mi

    fin([(0, -0.35, 0.3), (0, 0.02, 0.8), (0, 0.14, 0.78), (0, 0.08, 0.5), (0, 0.22, 0.28)], (0.018, 0, 0))
    fin([(0, 0.82, 0.14), (0, 0.98, 0.29), (0, 1.02, 0.12)], (0.012, 0, 0))
    fin([(0, 1.18, 0.04), (0, 1.62, 0.66), (0, 1.72, 0.64), (0, 1.5, 0.08), (0, 1.64, -0.42), (0, 1.55, -0.43), (0, 1.18, -0.04)], (0.016, 0, 0))
    for s in (-1, 1):
        fin([(0.28 * s, -0.55, -0.1), (0.95 * s, 0.05, -0.34), (0.93 * s, 0.17, -0.34), (0.26 * s, -0.1, -0.12)], (0, 0, 0.016))
        fin([(0.12 * s, 0.62, -0.13), (0.34 * s, 0.86, -0.25), (0.1 * s, 0.84, -0.12)], (0, 0, 0.01))
        blob(bm, (0.19 * s, -1.14, 0.075), (0.026, 0.04, 0.036), 3, seg=12, rings=8)
        for i in range(5):                                                          # guelras
            box(bm, (0.315 * s + 0.012 * s * i * 0.5, -0.78 + i * 0.075, 0.0), (0.02, 0.012, 0.2 - i * 0.012), 2, ry(8 * s))
        for i in range(9):                                                          # dentes para fora
            t = i / 8
            y = -1.36 + t * 0.34
            x = s * (0.055 + 0.13 * t ** 0.7)
            cone(bm, (x, y, -0.045 - t * 0.035), (x * 1.05, y - 0.012, -0.12 - t * 0.035), 0.014, 0, 4, 5)
    blob(bm, (0, -1.14, -0.085), (0.14, 0.2, 0.035), 2, seg=12, rings=6)             # boca
    return [finish("Mako", bm, [KDORSO, KVENTRE, MCARNE, KOLHO, MOSSO], angle=50)]


# ------------------------------------------------------------------ itens e cenário

def itens():
    out = []
    bm = bmesh.new()                                                                # barra: trapézio
    vs = [bm.verts.new(p) for p in ((-.15, -.07, 0), (.15, -.07, 0), (.15, .07, 0), (-.15, .07, 0),
                                    (-.115, -.045, .08), (.115, -.045, .08), (.115, .045, .08), (-.115, .045, .08))]
    for f in ((3, 2, 1, 0), (4, 5, 6, 7), (0, 1, 5, 4), (1, 2, 6, 5), (2, 3, 7, 6), (3, 0, 4, 7)):
        bm.faces.new([vs[i] for i in f])
    bmesh.ops.bevel(bm, geom=bm.edges[:], offset=0.008, segments=2, affect="EDGES")
    box(bm, (0, 0, 0.081), (0.12, 0.035, 0.004), 0)
    out.append(finish("Ouro", bm, [OURO], angle=25))

    bm = bmesh.new()                                                                # brilhante com mesa e pavilhão
    n = 10
    tip = bm.verts.new((0, 0, 0))
    girdle = [bm.verts.new((0.13 * math.cos(2 * math.pi * i / n), 0.13 * math.sin(2 * math.pi * i / n), 0.14)) for i in range(n)]
    table = [bm.verts.new((0.075 * math.cos(2 * math.pi * (i + .5) / n), 0.075 * math.sin(2 * math.pi * (i + .5) / n), 0.195)) for i in range(n)]
    for i in range(n):
        j = (i + 1) % n
        bm.faces.new((tip, girdle[j], girdle[i]))
        bm.faces.new((girdle[i], girdle[j], table[i]))
        bm.faces.new((table[i], girdle[j], table[j]))
    bm.faces.new(table)
    out.append(finish("Diamante", bm, [DIAMANTE], smooth=False))

    bm = bmesh.new()
    box(bm, (0, 0, 0.012), (0.2, 0.125, 0.012), 0, None, 0.004)
    box(bm, (0, 0.035, 0.0195), (0.2, 0.022, 0.002), 1)
    box(bm, (-0.055, -0.02, 0.0195), (0.045, 0.045, 0.002), 2)
    out.append(finish("Cartao", bm, [PLAST, PUPILA, BRANCO], angle=25))

    bm = bmesh.new()                                                                # caixa 1,5 x 1,5 x 1,2
    box(bm, (0, 0, 0.6), (1.42, 1.42, 1.12), 0)
    for s in (-1, 1):
        for t in (-1, 1):
            box(bm, (0.69 * s, 0.69 * t, 0.6), (0.13, 0.13, 1.2), 1, None, 0.012)
            box(bm, (0, 0.72 * s, 0.6 + 0.54 * t), (1.3, 0.06, 0.12), 1, None, 0.01)
            box(bm, (0.72 * s, 0, 0.6 + 0.54 * t), (0.06, 1.3, 0.12), 1, None, 0.01)
        box(bm, (0, 0.722 * s, 0.6), (1.52, 0.045, 0.11), 1, ry(36 * s))
        box(bm, (0.722 * s, 0, 0.6), (0.045, 1.52, 0.11), 1, rx(36 * s))
    for i in range(6):
        box(bm, (-0.6 + i * 0.24, 0, 1.175), (0.225, 1.42, 0.05), 0, None, 0.008)
    out.append(finish("Caixa", bm, [MADEIRA, MADEIRA2], angle=25))

    bm = bmesh.new()                                                                # recicladora 1,8 x 1,6 x 2
    box(bm, (0, 0, 0.85), (1.7, 1.4, 1.7), 0, None, 0.05)
    box(bm, (0, 0, 0.09), (1.8, 1.6, 0.18), 1, None, 0.02)
    box(bm, (0, 0, 1.78), (1.36, 1.1, 0.2), 1, None, 0.05)
    for s in (-1, 1):                                                               # boca com rolos na frente e atrás
        box(bm, (0, 0.7 * s, 1.0), (1.2, 0.08, 0.72), 1, None, 0.02)
        box(bm, (0, 0.73 * s, 1.0), (1.02, 0.08, 0.54), 4)
        for z in (0.86, 1.13):
            cone(bm, (-0.5, 0.75 * s, z), (0.5, 0.75 * s, z), 0.1, 0.1, 2, 12)
            for i in range(9):
                a = i * 0.9
                cone(bm, (-0.44 + i * 0.11, 0.75 * s, z), (-0.44 + i * 0.11, 0.75 * s + 0.15 * math.cos(a) * s, z + 0.15 * math.sin(a)), 0.028, 0.008, 2, 5)
        box(bm, (0, 0.745 * s, 1.44), (1.2, 0.05, 0.1), 3)
        box(bm, (0, 0.745 * s, 0.56), (1.2, 0.05, 0.1), 3)
        box(bm, (0.72 * s, 0.735 * s, 1.0), (0.08, 0.04, 0.3), 5)
        cone(bm, (0.5 * s, 0.25, 1.8), (0.5 * s, 0.25, 2.0), 0.13, 0.13, 2, 14)
        for i in range(5):
            box(bm, (0.855 * s, -0.4 + i * 0.2, 0.95), (0.03, 0.1, 0.8), 1)
    out.append(finish("Recicladora", bm, [TINTA, ACOESC, ACO, AVISO, PUPILA, LUZV], angle=30))

    bm = bmesh.new()                                                                # luminária de teto, origem no teto
    box(bm, (0, 0, -0.03), (0.34, 0.9, 0.06), 0, None, 0.012)
    cone(bm, (0, -0.38, -0.1), (0, 0.38, -0.1), 0.04, 0.04, 1, 12)
    for y in (-0.4, 0.4):
        box(bm, (0, y, -0.09), (0.12, 0.05, 0.1), 0)
    for y in (-0.25, 0, 0.25):
        for s in (-1, 1):
            cone(bm, (0.1 * s, y, -0.05), (0, y, -0.17), 0.008, 0.008, 0, 5)
    out.append(finish("Luminaria", bm, [ACOESC, LUZA], angle=30))

    bm = bmesh.new()                                                                # plataforma 1,6 x 1,6, topo em z=0
    for i in range(6):
        box(bm, (-0.665 + i * 0.266, 0, -0.045), (0.245, 1.58, 0.09), 0, None, 0.012)
    for y in (-0.6, 0.6):
        box(bm, (0, y, -0.12), (1.56, 0.12, 0.08), 1)
    for x in (-0.55, 0.55):
        cone(bm, (x, -0.72, -0.2), (x, 0.72, -0.2), 0.13, 0.13, 2, 12)
    out.append(finish("Plataforma", bm, [MADEIRA, ACOESC, AVISO], angle=30))
    return out


objs = gorila() + chapeus() + [mao_gorila("Gorila_Mao")] + monstro() \
    + [mao("Monstro_Mao", 1.55, MPELE, MCARNE, MOSSO)] + mako() + itens()

# ------------------------------------------------------------------ exportar (com a origem de cada um no zero)

os.makedirs(os.path.join(ROOT, "assets", "models"), exist_ok=True)
os.makedirs(os.path.join(ROOT, "assets", "blender"), exist_ok=True)
bpy.context.view_layer.update()          # objetos apagados acima ainda constam na lista antiga
for o in scene.objects:
    o.select_set(False)
for o in objs:
    o.select_set(True)
bpy.context.view_layer.objects.active = objs[0]
glb = os.path.join(ROOT, "assets", "models", "gilla.glb")
bpy.ops.export_scene.gltf(filepath=glb, export_format="GLB", use_selection=True, export_apply=True,
                          export_yup=True, export_animations=False, use_active_scene=True)

# Depois de exportar, espalha os objetos só para conferência visual.
x = 0
for o in objs:
    w = o.dimensions.x
    o.location = (x + w / 2, 0, 0)
    x += w + 0.35
print("exportado", glb, os.path.getsize(glb), "bytes;", sum(len(o.data.polygons) for o in objs), "faces")
