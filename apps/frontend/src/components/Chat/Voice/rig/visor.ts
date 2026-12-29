import { BufferAttribute, type Mesh } from 'three';
import type { Expression } from '../../../../utils/voice/companionDirection';

// Extra OLED shapes are built once in the GLB's bind space. They share the
// original eye's topology, skin weights, lighting and shader morph path.
export const outlines = [
  'Concerned', 'Sad', 'Determined', 'Amazed', 'Adoring', 'Puzzled',
  'Deadpan', 'Delighted', 'Bashful', 'Relieved', 'Playful', 'Startled',
  'Scanning', 'Attentive', 'Hopeful', 'Serious', 'Assured', 'Drowsy', 'Spark',
  'Proud', 'Fascinated', 'Amused', 'Sheepish', 'Reassured',
  'Sympathetic', 'PleasantSurprise', 'Anticipating', 'Engaged', 'Uncertain',
  'Realization', 'Apologetic', 'SuppressedAmusement', 'Disappointed', 'Intrigued',
  'Hesitant', 'KnowingSmile', 'Admiration', 'CompassionateConcern',
] as const satisfies readonly Expression[];
export const gazeTargets = ['ScanLeft', 'ScanRight'] as const;
type Outline = (typeof outlines)[number] | (typeof gazeTargets)[number] | 'Curious';

// The two eyes are seen at different angles in the original authored pose.
// Quadratic surface fits to the exported visor, in the mesh's local units.
// Keeping depth on that surface prevents tips disappearing into the glass.
const rightLens = {
  cx: -.1371, cy: 2.9653, rx: .1739, ry: .216,
  depth: (x: number, y: number) =>
    .99566 - .18741 * x + .00077 * y - .26456 * x * x + .07277 * x * y - .44403 * y * y,
};
const leftLens = {
  cx: .5908, cy: 3.0699, rx: .1498, ry: .2156,
  depth: (x: number, y: number) =>
    .69824 - .66266 * x - .06287 * y - .41662 * x * x + .04962 * x * y - .52416 * y * y,
};

// Work in a unit disk with +u toward the other eye and +v toward the brow.
// Keep the perimeter connected to avoid visible seams at call size.
function contour(shape: Outline, u: number, v: number, right: boolean): [number, number] {
  const arch = 1 - u * u;
  switch (shape) {
    case 'Curious':
      // Match the radii in visor space. Head roll and the far lens supply
      // perspective without the extra raised, enlarged eye in the GLB.
      return [.151 * u, .155 * v + .032];
    case 'Concerned':
      return [u * .178, .082 * u + .103 * v + .026 * arch];
    case 'Sad':
      return [u * .203, .108 * u + .044 * v + .071 * arch - .11];
    case 'Determined':
      return [.18 * Math.sin(u * 1.36), -.052 * u + .079 * v + .006];
    case 'Amazed': {
      const angle = Math.atan2(u, v);
      const ray = .144 + .083 * Math.pow(.5 + .5 * Math.cos(5 * angle), 2);
      return [u * ray, v * ray + .015];
    }
    case 'Adoring': {
      const a = Math.abs(u);
      return [u * .202, .18 * v + .185 * Math.sqrt(a) - .039 * a - .065];
    }
    case 'Puzzled':
      return [.145 * u, .118 * v + .039 * u - .051 * arch + .033];
    case 'Deadpan':
      return [.168 * Math.sin(u * 1.44), .029 * v - .008];
    case 'Delighted':
      return [.22 * u, .196 * arch + .089 * v - .082];
    case 'Bashful':
      return [.111 * u + .06, .099 * v + .019 * u - .091 - .035 * arch];
    case 'Relieved':
      return [.215 * u, .041 * v - .038 * arch - .034];
    case 'Playful':
      return [.179 * u, .105 * arch + .067 * v - .065 * u - .03];
    case 'Startled':
      return [.078 * u - .021, .103 * v + .048];
    case 'Scanning':
    case 'ScanLeft':
    case 'ScanRight': {
      const offset = shape === 'Scanning' ? 0 : shape === 'ScanLeft' ? -.066 : .066;
      return [.131 * u + (right ? offset : -offset), .164 * v - .42 * Math.abs(offset)];
    }
    case 'Attentive':
      return [.103 * Math.sin(1.29 * u), .192 * v + .004];
    case 'Hopeful':
      return [.166 * u, .093 * arch + .12 * v - .004];
    case 'Serious':
      return [.146 * Math.sin(1.47 * u), .09 * Math.sin(1.45 * v) - .05];
    case 'Assured':
      return [.183 * u, -.034 * u + .102 * v + .05 * arch + .002];
    case 'Drowsy':
      return [.17 * u, .047 * v - .106 * arch - .015];
    case 'Proud':
      // Squared upper arch with a level crest.
      return [.202 * u, .087 * (1 - u ** 4) + .064 * v - .011];
    case 'Fascinated':
      return [.141 * u + .018, .214 * v + .029];
    case 'Amused':
      return [.191 * Math.sin(1.41 * u), .081 * arch + .038 * v - .081];
    case 'Sheepish':
      return [.125 * u + .041, .079 * arch + .048 * v - .083 + .042 * u];
    case 'Reassured':
      return [.178 * u, .105 * v - .079 * arch + .036];
    case 'Sympathetic':
      return [.158 * u, .093 * u + .063 * v - .022 * arch];
    case 'PleasantSurprise':
      return [.19 * u, .159 * v + .119 * arch - .063];
    case 'Anticipating':
      return [.092 * u, .129 * v + .089];
    case 'Engaged':
      return [.152 * Math.sin(1.48 * u), .169 * Math.sin(1.4 * v)];
    case 'Uncertain':
      return [.118 * u, .076 * v - .087 * arch + .05 * u + .019];
    case 'Realization':
      // Wide open, lifted with a flatter bottom edge.
      return [.163 * u, .151 * v + .044 * arch + .034];
    case 'Apologetic':
      return [.172 * u + .017, .046 * v + .084 * u - .059 * arch - .048];
    case 'SuppressedAmusement':
      return [.148 * Math.sin(1.44 * u), .033 * v + .12 * arch - .018 * u - .036];
    case 'Disappointed':
      return [.185 * u, .054 * v + .025 * u - .063 * arch - .074];
    case 'Intrigued':
      return [.123 * Math.sin(1.48 * u) + .021, .165 * v - .032 * u + .047];
    case 'Hesitant':
      return [.099 * u + .031, .11 * v + .039 * u - .043 * arch - .043];
    case 'KnowingSmile':
      return [.214 * u, .058 * v + .101 * arch - .049 * u - .047];
    case 'Admiration':
      return [.174 * u + .012, .174 * v + .091 * arch - .018 * u - .03];
    case 'CompassionateConcern':
      return [.191 * u, .086 * v + .089 * u + .054 * arch - .077];
    case 'Spark': {
      const edge = 1 / Math.max(1, Math.abs(u) + Math.abs(v));
      return [.16 * u * edge, .215 * v * edge + .009];
    }
  }
}

export function addEyeShapes(eye: Mesh, right: boolean) {
  const { geometry, morphTargetDictionary: index, morphTargetInfluences: values } = eye;
  const position = geometry.attributes.position;
  const targets = geometry.morphAttributes.position;
  if (!index || !values || !geometry.morphTargetsRelative || !targets?.[index.Surprised])
    throw new Error('Missing GAIA eye surface');
  const disc = targets[index.Surprised];
  const lens = right ? rightLens : leftLens;
  const side = right ? 1 : -1;
  for (const shape of ['Curious', ...outlines, ...gazeTargets] as const) {
    const delta = new BufferAttribute(new Float32Array(position.count * 3), 3);
    delta.name = shape;
    for (let i = 0; i < position.count; i++) {
      const x0 = position.getX(i), y0 = position.getY(i);
      const u = (x0 + disc.getX(i) - lens.cx + .0035) / lens.rx;
      const v = (y0 + disc.getY(i) - lens.cy - .0162 + .015 * u) / lens.ry;
      const [inward, up] = contour(shape, side * u, v, right);
      const x = side * inward * lens.rx / rightLens.rx;
      const y = up + .14 * x;
      delta.setXYZ(i, lens.cx + x - x0, lens.cy + y - y0, lens.depth(x, y) - position.getZ(i));
    }
    if (shape === 'Curious') {
      targets[index.Curious] = delta;
    } else {
      index[shape] = targets.length;
      values.push(0);
      targets.push(delta);
    }
  }
}
