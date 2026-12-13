import * as T from 'three';

// The short's overlays now occupy space in the scene. Draw the paths once,
// then reveal each component from the same clip time as the hand gestures.
export function holograms(scene: T.Scene, root: T.Object3D) {
  const cyan = 0x55f0ff,
    ice = 0xe1faff,
    purple = 0x9581ff,
    ink = 0x103a65;
  const items: T.Mesh[] = [],
    materials = new Set<T.Material>(),
    groups: Record<string, T.Group> = {};
  const vec = (...[x, y, z = 0.012]: number[]) => new T.Vector3(x, y, z);
  function group(name: string, x: number, y: number, z: number, ry: number) {
    const g = new T.Group();
    g.position.set(x, y, z);
    g.rotation.y = ry;
    g.userData.y = y;
    groups[name] = g;
    scene.add(g);
    return g;
  }
  function add(
    parent: T.Group,
    geometry: T.BufferGeometry,
    col: number,
    start: number,
    x = 0,
    y = 0,
    z = 0,
    alpha = 1,
  ) {
    const material = new T.MeshBasicMaterial({
      color: col,
      transparent: true,
      depthWrite: false,
      opacity: alpha,
      side: T.DoubleSide,
    });
    material.forceSinglePass = true;
    materials.add(material);
    const mesh = new T.Mesh(geometry, material);
    mesh.position.set(x, y, z);
    mesh.userData = { start, alpha };
    mesh.renderOrder = col === ink ? 1 : 2;
    parent.add(mesh);
    items.push(mesh);
    return mesh;
  }
  function path(parent: T.Group, p: number[][], col: number, t: number, r = 0.011) {
    const curve = new T.CurvePath<T.Vector3>();
    for (let i = 1; i < p.length; i++) curve.add(new T.LineCurve3(vec(...p[i - 1]), vec(...p[i])));
    return add(parent, new T.TubeGeometry(curve, Math.max(12, p.length * 3), r, 6, false), col, t);
  }
  function card(g: T.Group, x: number, y: number, w: number, h: number, t: number, c = cyan) {
    const s = new T.Shape(),
      r = 0.056,
      l = x - w / 2,
      a = y - h / 2,
      f = l + w,
      b = a + h;
    s.moveTo(l + r, a);
    s.lineTo(f - r, a);
    s.quadraticCurveTo(f, a, f, a + r);
    s.lineTo(f, b - r);
    s.quadraticCurveTo(f, b, f - r, b);
    s.lineTo(l + r, b);
    s.quadraticCurveTo(l, b, l, b - r);
    s.lineTo(l, a + r);
    s.quadraticCurveTo(l, a, l + r, a);
    add(g, new T.ShapeGeometry(s), ink, t, 0, 0, 0, 0.81);
    path(
      g,
      s.getPoints(6).map((p) => [p.x, p.y]),
      c,
      t,
    );
  }
  function dot(g: T.Group, x: number, y: number, r: number, c: number, t: number) {
    return add(g, new T.SphereGeometry(r, 22, 16), c, t, x, y, 0.019);
  }
  function logo(g: T.Group, x: number, y: number, size: number, t: number) {
    for (const k of [-1, 1])
      for (const sign of [-1, 1]) {
        const c = k === 1 ? cyan : purple;
        for (const p of [
          [
            [0, 0.5],
            [0, 0.29],
            [0.037, 0.15],
            [0.15, 0],
          ],
          [
            [0.19, 0.34],
            [0.2, 0.21],
            [0.27, 0.135],
            [0.45, 0.125],
          ],
        ]) {
          path(
            g,
            p.map(([a, b]) => [x + sign * a * size, y + k * b * size, 0.042]),
            c,
            t,
            0.008,
          );
        }
      }
  }
  const note = group('Memory', -1.79, 3.02, 1.07, 0.26);
  note.rotation.z = 0.094;
  card(note, 0, 0, 0.81, 0.91, 0.41);
  for (let i = 0; i < 3; i++) {
    const t = 0.83 + 0.335 * i,
      y = 0.21 - 0.21 * i;
    dot(note, -0.243, y, 0.031, i === 2 ? purple : cyan, t);
    path(
      note,
      [
        [-0.125, y],
        [0.255 - (i % 2) * 0.12, y],
      ],
      ice,
      t,
      0.015,
    );
  }
  const beam = add(note, new T.TorusGeometry(0.294, 0.009, 6, 64), cyan, 0.38, 0, -0.58, 0, 0.75);
  beam.rotation.x = 1.52;
  const flow = group('Workflow', 1.87, 2.54, 0.71, -0.28);
  path(
    flow,
    [
      [-0.59, -0.61],
      [-0.31, -0.61],
      [-0.31, -0.31],
      [0, -0.31],
      [0, -0.19],
    ],
    cyan,
    0.24,
  );
  add(flow, new T.CircleGeometry(0.25, 48), ink, 0.58, 0, 0, 0, 0.9);
  add(flow, new T.TorusGeometry(0.252, 0.011, 6, 64), cyan, 0.58, 0, 0, 0.012);
  for (let i = 0; i < 12; i++)
    dot(flow, 0.19 * Math.cos(i * 0.523599), 0.19 * Math.sin(i * 0.523599), 0.01, cyan, 0.7);
  const hour = path(
    flow,
    [
      [0, 0],
      [-0.106, -0.057],
    ],
    ice,
    0.8,
    0.012,
  );
  path(
    flow,
    [
      [0, 0],
      [0, 0.144],
    ],
    ice,
    0.8,
    0.012,
  );
  path(
    flow,
    [
      [0, 0.255],
      [0, 0.53],
      [0.23, 0.53],
    ],
    purple,
    1.38,
  );
  card(flow, 0.37, 0.53, 0.33, 0.224, 1.68);
  path(
    flow,
    [
      [0.268, 0.54],
      [0.322, 0.493],
      [0.443, 0.595],
    ],
    ice,
    1.93,
    0.013,
  );
  path(
    flow,
    [
      [0.258, 0],
      [0.43, 0],
    ],
    purple,
    2.09,
  );
  dot(flow, 0.47, 0, 0.063, purple, 2.32);
  const devices = group('Devices', -1.94, 2.99, 0.88, 0.32);
  card(devices, 0.07, 0.26, 0.746, 0.457, 0.24);
  path(
    devices,
    [
      [0.07, 0.031],
      [0.07, -0.047],
    ],
    cyan,
    0.29,
  );
  path(
    devices,
    [
      [-0.098, -0.047],
      [0.238, -0.047],
    ],
    cyan,
    0.31,
  );
  logo(devices, 0.07, 0.25, 0.315, 0.44);
  path(
    devices,
    [
      [0.07, -0.051],
      [0.07, -0.18],
      [-0.286, -0.18],
      [-0.286, -0.345],
    ],
    cyan,
    1.04,
  );
  card(devices, -0.286, -0.522, 0.309, 0.55, 1.38, purple);
  logo(devices, -0.286, -0.53, 0.209, 1.66);
  path(
    devices,
    [
      [-0.34, -0.731],
      [-0.232, -0.731],
    ],
    ice,
    1.51,
    0.008,
  );
  const finger = root.getObjectByName('Index_02_R')!,
    point = vec(0, 0);
  const ease = (x: number) => T.MathUtils.smootherstep(x, 0, 1);
  return {
    update(name: string, t: number) {
      for (const [action, g] of Object.entries(groups)) {
        g.visible = action === name;
        if (!g.visible) continue;
        g.position.y = g.userData.y + 0.031 * Math.sin(t * 2.1);
        if (name === 'Memory') {
          finger.getWorldPosition(point);
          g.position.x = point.x - 0.132;
          g.position.y += point.y - 2;
          g.position.z = point.z;
        }
        if (name === 'Workflow') hour.rotation.z = (1 - ease((t - 0.8) / 1.1)) * 6.283;
        for (const child of g.children) {
          const { start, alpha } = child.userData;
          const a = ease((t - start) / 0.27) * ease((4 - t) / 0.55);
          child.visible = a > 0.001;
          if (child instanceof T.Mesh) child.material.opacity = a * alpha;
          child.scale.setScalar(0.82 + 0.18 * a);
        }
      }
    },
    dispose() {
      items.forEach((m) => m.geometry.dispose());
      materials.forEach((m) => m.dispose());
    },
  };
}
