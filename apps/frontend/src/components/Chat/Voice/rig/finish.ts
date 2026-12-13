// The studio is fixed in world space. Both materials produce scene-linear
// RGB with the master scene's exposure already applied, before display mapping.
export const finish = /* glsl */ `
const float gaiaExposure = 0.5433674313; // 2^(-0.88)

// Rectangular reflection cards from surfaces.py, expressed in Blender axes.
// The axes, direction and tilt are constants for each of the four calls.
vec3 gaiaCard(vec3 reflected, vec3 direction, vec2 span, float tilt,
              vec3 tint, float falloff, float exponent) {
    vec3 forward = normalize(direction);
    vec3 across = normalize(cross(vec3(0.0, 0.0, 1.0), forward));
    vec3 along = cross(forward, across);
    float c = cos(tilt), s = sin(tilt);
    vec2 xy = vec2(dot(reflected, c*across + s*along),
                   dot(reflected, c*along - s*across)) / span;
    vec2 feather = 1.0 - pow(min(abs(xy), vec2(1.0)), vec2(exponent));
    float grad = clamp(0.355 + falloff * xy.y, 0.0, 1.0);
    float hot = exp2(-4.2*xy.x*xy.x-3.4*(xy.y-.38)*(xy.y-.38));
    float bloom = exp2(-1.35*xy.x*xy.x-1.9*(xy.y-.29)*(xy.y-.29));
    float card = feather.x * feather.y * grad;
    return tint * ((card * (.21 + 1.23*hot) + .008*bloom) * step(0.0, dot(reflected, forward)));
}

// A softbox with a bright centre, darker diffusion sleeve and feathered cutoff.
vec3 gaiaVisor(vec3 N, vec3 V, float perimeter) {
    vec3 r = reflect(-V, N);
    r = vec3(r.x, -r.z, r.y);
    float edge = pow(clamp(perimeter, 0.0, 1.0), 53.0) * pow(abs(dot(N,V)), 1.77);
    vec3 glass = vec3(.00025, .0046, .0096) + vec3(.002, .102, .464) * edge;
    glass += gaiaCard(r, vec3(1.81,-2.43,2.82), vec2(.232,.431),  .15,  vec3(.235,.335,.683),  .72, 19.0);
    glass += gaiaCard(r, vec3(.175,-3.72,1.56), vec2(.092,.417), -.151, vec3(.287,.364,.686),  .73, 9.0);
    glass += gaiaCard(r, vec3(3.65,-.619, 1.41),  vec2(.084,.543),  .148, vec3(.426,.516,.859),  .86,  8.0);
    glass += gaiaCard(r, vec3(2.52,-1.84,-2.51),vec2(.398,.054),   .17,  vec3(.001,.077,.319), -.67,  3.0);
    float bevel = pow(clamp(perimeter,0.,1.), 32.);
    glass += vec3(.001,.104,.556) * bevel * (.24+.52*max(-N.x,0.)+1.08*max(-N.y,0.));
    glass += vec3(.0018,.006,.016)*pow(max(dot(r,normalize(vec3(.05,-.91,.44))),0.),28.);
    return glass * gaiaExposure;
}

// Local variations of the spun threads. Sample in the original stitch space
// so the pattern bends with each fold and stays attached during animation.
float gaiaFibreNoise(vec2 point) {
    vec2 f = fract(point);
    f = f * f * (3.0 - 2.0 * f);
    vec2 cell = floor(point);
    vec4 x = fract((cell.x + vec4(0.,1.,0.,1.)) * .1031);
    vec4 y = fract((cell.y + vec4(0.,0.,1.,1.)) * .11369);
    vec4 a = (x + y) * (x * y + 31.32);
    vec4 h = fract(a * (a + x));
    vec2 p = mix(h.xz, h.yw, f.x);
    return mix(p.x, p.y, f.y);
}

// Unpolarized reflectance at the air / fibre interface, IOR = 1.063.
float gaiaNap(float cosine) {
    const float n2 = 1.063 * 1.063;
    float g = sqrt(n2 - 1.0 + cosine*cosine);
    vec2 p = cosine * vec2(1.0, n2);
    vec2 f = (p - g) / (p + g);
    return .5 * dot(f,f);
}

vec3 gaiaWool(vec3 N, vec3 V, vec2 stitches, float drape, float welt) {
    // A shallow bias follows the two interlocking legs of each knitted loop.
    vec2 yarn = mat2(1.36, .241, -.234, 1.351) * stitches;
    vec2 dx = dFdx(yarn), dy = dFdy(yarn);
    vec2 pitch = sqrt(dx*dx + dy*dy);
    // Suppress subpixel strands before the coarser loops. The dye ramp is
    // nonlinear, so blend towards its integrated colour as threads recede.
    float fibre = 1.0 - smoothstep(.048,.20,max(pitch.x, pitch.y));
    float warp = 1.0 - smoothstep(.18,.61,pitch.x);
    float weft = 1.0 - smoothstep(.17,.62,pitch.y);
    float crossing = 1.0 - smoothstep(.075,.33,pitch.x);
    float grain = .5 + .37*fibre*(gaiaFibreNoise(yarn*3.8)-.5);
    // The untwisted rows on the reference wander slightly in both directions.
    float nap = (gaiaFibreNoise(yarn*.96)-.5)*weft;
    float fuzz = (gaiaFibreNoise(yarn*1.39)-.5)*(1.-smoothstep(.24,.47,max(pitch.x,pitch.y)));
    float slack = (gaiaFibreNoise(yarn*.35)-.5)*warp;
    vec2 a = 6.28318530718 * (yarn+vec2(.17*slack,.3*slack+.35*nap+.31*fuzz));
    float loopYarn = cos(a.y + 1.29*warp*cos(a.x) + 4.96*grain);
    float thread = cos(2.0*a.x + .39*weft*loopYarn);
    float detail = sqrt(.53*weft*weft + .34*crossing*crossing + .13*fibre*fibre);
    float pattern = .151*weft*loopYarn - .104*crossing*thread + 1.18*(grain-.5) + .21*nap+.32*fuzz;
    float h = clamp(.511 + pattern / max(.001,detail), 0.0, 1.0);
    vec3 ink = mix(vec3(.00019,.00072,.008), vec3(.00023,.0087,.075), smoothstep(.21,.58,h));
    ink = mix(ink, vec3(.0051,.096,.518), smoothstep(.58,.91,h));
    // Integrate some of the fibre scatter even at high zoom. This keeps the
    // silhouettes of the folds legible in motion and reduces shimmer.
    ink = mix(vec3(.00024,.0141,.113), ink, .64*detail);
    float fold = max(0.0,drape);
    vec3 dye = mix(vec3(.00012,.00042,.003), ink, min(fold,1.0));

    // Broad front fill, cool wraparound backlight and the shadow under the
    // collar approximate the area lights in studio.py in glTF's Y-up space.
    vec3 n = faceforward(N, -V, N);
    vec3 light = vec3(.25,.28,.37)
               + vec3(1.26,1.25,1.29) * max(dot(n,vec3(.19,.28,.94)),0.0)
               + vec3(.36,.71,1.12) * max(dot(n,vec3(-.81,.53,.25)),0.0)
               + vec3(.09,.82,1.74) * max(dot(n,vec3(.20,.43,-.88)),0.0);
    float pile = mix(.511,h,detail);
    float glow = gaiaNap(abs(dot(N,V))) * (.18 + 1.83*pile)
               + .019 * pow(fold,3.9) * mix(.445,pow(h,1.25),detail)
               + max(welt,0.0) * (.56 + .75*pile);
    float wearlight = 1. + .13*nap + .06*slack;
    // Light caught by the nap skims the top of each rolled fold.
    glow += .083 * smoothstep(.21, .90, n.y) * pile * min(1., fold);
    return (dye*light*wearlight + vec3(.0022,.354,1.) * glow) * gaiaExposure;
}
`;
