import * as T from 'three';
import { finish } from './finish';

// The Blender armour graphs use studio softboxes, hard highlights and an
// emissive grazing rim. Do the angular terms per pixel, in world space.
const vertexShader = `
#include <common>
#include <morphtarget_pars_vertex>
#include <skinning_pars_vertex>
attribute vec2 _field;
attribute vec2 _badge;
varying vec2 field,st,stamp;
varying float ao;
varying vec3 nw,pw,rest;
void main(){
  vec3 transformed=position;
  vec3 objectNormal=normal;
  #include <morphtarget_vertex>
  #include <morphnormal_vertex>
  #ifdef USE_SKINNING
    mat4 skin=getBoneMatrix(skinIndex.x)*skinWeight.x;
    if(skinWeight.y>0.) skin+=getBoneMatrix(skinIndex.y)*skinWeight.y;
    mat4 localPose=bindMatrixInverse*skin*bindMatrix;
    transformed=(localPose*vec4(transformed,1.)).xyz;
    objectNormal=mat3(localPose)*objectNormal;
  #endif
  nw=mat3(modelMatrix)*objectNormal;
  rest=position;ao=color.r; st=uv; field=_field; stamp=_badge;
  vec4 world=modelMatrix*vec4(transformed,1.);
  pw=world.xyz;
  gl_Position=projectionMatrix*viewMatrix*world;
}`;
const fragmentShader = `
varying vec2 field,st,stamp;
varying float ao;
varying vec3 nw,pw,rest;
uniform int kind;
uniform sampler2D embroidery;
uniform float voice;
#ifdef GAIA_DESK
uniform float reveal;
#endif
${finish}
float sat(float x){return clamp(x,0.,1.);}
float spot(vec3 v,vec3 pos,float width,float height) {
 vec3 d=normalize(pos-pw);
 vec3 u=normalize(cross(vec3(0.,1.,0.),d)), w=cross(d,u);
 vec2 p=vec2(dot(v,u)/width,dot(v,w)/height);
 return max(0.,dot(v,d))*exp2(-1.6*dot(p,p));
}
// Distant elliptical diffusion panels. The reflection follows the eye ray
// and surface as the user orbits. Project onto the panel's tangent basis.
float panel(vec3 r,vec3 axis,vec2 size,float tilt) {
 vec3 d=normalize(axis);
 vec3 u=normalize(cross(vec3(0.,1.,0.),d)), w=cross(d,u);
 vec2 p=vec2(dot(r,u),dot(r,w));
 float c=cos(tilt),s=sin(tilt);
 p=mat2(c,-s,s,c)*p/size;
 return max(dot(d,r),0.)*exp2(-dot(p,p));
}
vec3 coat(vec3 n,vec3 v){
 float nv=sat(dot(v,n));
 vec3 r=reflect(-v,n);
 bool silver=kind>=10&&kind<20;
 float roll=pow(1.-nv,4.1);
 float wrap=pow(sat(1.-nv),2.1);
 vec3 base=vec3(.008,.016,.043);
 float glossy=.054;
 float rim=1.;
 if(silver){
   base=vec3(.61,.60,.698); glossy=.63;rim=1.3;
   if(kind==11)base=mix(vec3(.561,.546,.641),vec3(.026,.028,.060),field.x);
   if(kind==12)base=mix(vec3(.58,.58,.67),vec3(.058,.067,.103),field.x);
   if(kind==13){base=vec3(.76,.8,.93);glossy=.88;}
   if(kind==14)base=vec3(.7,.71,.81);
 }else if(kind==1){base=vec3(.0016,.003,.007);glossy=.015;rim=.26;}
 else if(kind==2){base=vec3(.002,.005,.013);glossy=.029;rim=.56;}
 else if(kind==3){base=vec3(.005,.011,.046);glossy=.093;rim=.31;}
 else if(kind==4){base=vec3(.006,.02,.064);glossy=.115;rim=1.12;}
 else if(kind==5){base=vec3(.013,.02,.048);glossy=.162;rim=.58;}
 vec3 level=vec3(.132,.155,.223);
 level+=vec3(.57,.584,.674)*sat(dot(n,normalize(vec3(-3.6,7.7,4.2)-pw)));
 level+=vec3(.55,.506,.566)*sat(dot(n,normalize(vec3(3.8,8.2,2.5)-pw)));
 level+=vec3(.466,.434,.535)*sat(dot(n,normalize(vec3(.7,1.6,4.45)-pw)));
 level+=vec3(.195,.204,.29)*sat(dot(n,normalize(vec3(-4.,.66,2.)-pw)));
 level+=vec3(.015,.33,.60)*sat(dot(n,normalize(vec3(-3.,3.,-2.8)-pw)));
 level+=vec3(.006,.24,.51)*sat(dot(n,normalize(vec3(4.,4.1,-2.6)-pw)));
 level+=vec3(.001,.18,.31)*sat(dot(n,normalize(vec3(-1.,-.3,-.45)-pw)));
 float side=spot(r,vec3(-5.6,3.4,1.2),.162,.56);
 float left=spot(r,vec3(-3.6,7.7,4.2),.242,.344);
 float strip=spot(r,vec3(4.9,2.52,4.8),.117,.57);
 float top=spot(r,vec3(.3,7.8,-1.),.396,.22);
 float face=spot(r,vec3(-.82,4.56,6.1),.184,.282);
 float right=spot(r,vec3(3.,4.,-2.),.169,.63);
 float back=spot(r,vec3(-2.7,4.7,-2.25),.237,.69);
 vec3 spec=vec3(.865,.889,1.)*(1.94*left+1.22*side+1.37*strip+1.14*top+.80*face);
 spec+=vec3(.16,.67,1.)*(2.35*right+1.64*back);
 spec+=vec3(.015,.89,1.)*spot(r,vec3(-3.,.57,-1.),.19,.62)*1.76;
 float cavity=mix(.19,1.,pow(sat(ao),.78));
 if(silver)cavity=.35+.65*pow(sat(ao),.74);
 if(kind==5)cavity=.245+.755*pow(sat(ao),.81);
 float upper=smoothstep(2.05,2.73,rest.y);
 // One lighting rig for both greaves, including when the feet cross.
 float boot=1.-smoothstep(.78,1.03,rest.y);
 if(kind==10){
   level+=upper*vec3(.206,.119,.172);
   spec+=vec3(1.,.95,1.)*(spot(r,vec3(-2.6,5.6,4.),.11,.5)*.77+.19*upper);
 }
 if(kind==12)level+=vec3(.087,.119,.136);
 if(kind==14){
    float torso=1.-smoothstep(.34,.56,abs(rest.x));
    level+=vec3(.11,.202,.255)*torso;
    level*=vec3(1.017,.908,.851);
 }
 if(kind==5||kind==4||kind==0||kind==3){
   spec+=vec3(.85,.869,1.)*(.58*spot(r,vec3(-3.,6.,4.),.36,.41)+.38*spot(r,vec3(3.9,4.,2.),.26,.4));
   spec+=vec3(.26,.5,1.)*.65*spot(r,vec3(-3.6,1.9,3.6),.16,.69);
 }
 if(kind==3)spec*=vec3(1.,.69,.78);
 if(kind==11)level*=vec3(1.,.979,.99);
 if(kind==10){
    // Frosted silver shell, with a dark flag just inside the cool rim.
    float flag=panel(r,vec3(-.5,.66,-.6),vec2(.35,.48),-.4);
    level*=1.-.165*flag*upper;
    spec*=mix(.47,.38,upper);
    spec+=vec3(.82,.84,1.)*(.85*panel(r,vec3(-.23,.95,.12),vec2(.25,.43),.45)
           +.47*panel(r,vec3(.77,.42,.41),vec2(.18,.68),-.23));
 }
 if(kind==10){
   spec+=vec3(.98,.98,1.)*(upper*(.49*panel(r,vec3(-.11,.73,.67),vec2(.24,.51),.08)
     +.93*panel(r,vec3(-.108,.99,-.196),vec2(.395,.38),-.2)) +
     (1.-upper)*((.35+.10*boot)*panel(r,vec3(.126,.741,.67),vec2(.51,.48),.29)
       +(.16+.06*boot)*panel(r,vec3(-.37,.47,.76),vec2(.35,.49),.15)));
 }
 if(kind==12){
    level*=vec3(.905,.822,.879)+.44*max(0.,-r.y-.28);
    spec=.48*spec+vec3(1.,.982,1.)*(1.91*panel(r,vec3(.05,.96,.36),vec2(.58,.31),-.22)
      +.89*panel(r,vec3(.0,.62,.76),vec2(.61,.31),-.22)
      +.41*panel(r,vec3(.1,-.79,.6),vec2(.6,.105),0.));
    // The satin cup catches a taller white diffuser above the light guide.
    spec+=vec3(1.,.971,1.)*(1.56*panel(r,vec3(-.85,.46,.18),vec2(.54,.26),.19)
       +1.23*panel(r,vec3(.88,.36,.29),vec2(.37,.21),-.21));
 }
 if(kind==14){
    spec*=.338;
    level*=vec3(.974,.99,1.016);
    spec+=vec3(.91,.96,1.)*(2.23*panel(r,vec3(.41,.176,-.9),vec2(.32,.16),0.)+.72*panel(r,vec3(-.29,-.3,.93),vec2(.13,.82),0.));
    spec+=vec3(.91,.93,1.)*.89*panel(r,vec3(-.25,.92,.27),vec2(.13,.53),.31);
 }
 if(kind==5||kind==4){
   // One broad key and a smaller hotspot on polished soft black rubber.
   float toe=kind==4?1.:0.;
   vec3 key=mix(vec3(-.108,.79,.60),vec3(.292,.777,.56),toe);
   spec*=.021;
   float soft=panel(r,key,vec2(.64,.54),.1);
   float small=panel(r,key,mix(vec2(.241,.19),vec2(.23,.065),toe),.15);
   spec+=vec3(.67,.78,1.24)*(soft*(.703-.39*toe)+small*(1.38+4.15*toe));
   spec+=vec3(.34,.55,1.25)*panel(r,vec3(-.65,.41,.64),vec2(.115,.54),-.25)*.62;
   spec+=vec3(.02,.71,1.2)*panel(r,vec3(-.55,.23,-.84),vec2(.13,.46),.2)*1.56;
 }
 if(kind==0){
    spec*=.28;
    spec+=vec3(.77,.88,1.4)*((1.4+3.7*(1.-smoothstep(1.39,1.53,rest.y)))*panel(r,vec3(.395,.23,.895),vec2(.285,.64),-.035)
     +.58*panel(r,vec3(-.4,.48,.76),vec2(.23,.65),.2));
 }
 if(kind==5){
   // A thin blue-white strip just inside the glove's grazing reflection.
   float edge=smoothstep(.48,.89,1.-nv)*sat(.16+.95*n.y-.64*n.x);
   spec+=vec3(1.20,1.92,3.31)*edge*smoothstep(.22,.87,ao);
   spec+=vec3(.09,.139,.32)*panel(r,vec3(.45,.105,.91),vec2(.22,.66),-.35);
 }
 if(kind==3){
    spec+=vec3(.033,.10,.21)*panel(r,vec3(-.41,.54,-.77),vec2(.17,.51),-.22)*.21;
 }
 vec3 col=(base*level+spec*(glossy+roll*.17))*cavity;
 vec3 ice=vec3(0.,.58,1.);
 col+=ice*(roll*rim*(.53+sat(dot(n,vec3(-1.56,.355,-.08))))+.23*wrap*sat(-n.x))*(.25+.75*cavity);
 if(kind==10)col*=mix(vec3(1.),vec3(.846,.878,.925),boot);
 if(kind==11){
    // A pale milled lip rolls down to the cool underside of the jaw.
    float turn=smoothstep(.0,.63,field.x);
    col*=mix(vec3(.926,.915,.995),vec3(.516,.465,.51),turn);
    col+=vec3(.32,.346,.406)*cavity*(1.-smoothstep(.00,.039,field.x));
    col+=vec3(.39,.68,1.)*field.y;
 }
 if(kind==3)col=mix(col,vec3(.02,.03,.074),.21)*vec3(1.,.74,1.);
 if(kind==3)col*=vec3(.74,.87,.943);
 if(kind==13)col+=vec3(.32,.339,.41);
 if(kind==15){
   // A narrow machined return. Its glint moves with the glass edge on orbit.
   float glint=panel(r,vec3(.18,.68,.72),vec2(.93,.39),.21);
   col+=vec3(.79,.79,.98)*(.58+glint*1.36)*(.42+.58*cavity);
 }
 if(kind==4){
   float g=panel(r,vec3(.28,.779,.57), vec2(.081,.018),.115);
   col+=boot*vec3(.057,.104,.164)*panel(r,vec3(.47,.6,.64),vec2(.15,.087),.12);
   col+=vec3(.109,.16,.329)*panel(r,vec3(.89,.38,-.04),vec2(.132,.291),.38);
   col+=vec3(.47,.59,.91)*g + vec3(.128,.207,.395)*panel(r,vec3(.04,.76,.65),vec2(.283,.111),.04);
 }
 // A narrow cool backlight separates the upper titanium edge from the sky.
 float ridge=smoothstep(.68,.92,n.y)*pow(sat(1.-nv),8.)*(kind==3?.04:1.);
 if(kind==3||kind==10) col+=vec3(.06,.71,1.7)*smoothstep(.61,.93,n.y)*pow(sat(1.-nv),8.)*.23;
 col+=vec3(.05,.94,1.55)*ridge*(silver?2.45:1.6)*(.45+.55*cavity);
 col+=vec3(.05,.37,.68)*pow(sat(1.-nv),7.)*smoothstep(-.3,.48,n.y)*(.19+.81*max(0.,-n.x));
 col+=vec3(.019,.46,.8)*pow(sat(1.-nv),6.)*max(0.,-n.x)*.87;
 // Smoothly rake small bevels while retaining dark seams.
 float bevel=panel(r,vec3(-.63,.42,-.68),vec2(.12,.41),-.11);
 if(silver)col+=vec3(.31,.59,.91)*bevel*.041*cavity;
 if(kind==3)col+=vec3(.016,.044,.096)*pow(sat(1.-nv),2.)*max(0.,-n.x);
 float flake=fract(52.982*fract(dot(rest,vec3(721.047,629.317,511.281))))-.5;
 col*=1.+.018*flake;
 if(silver){
   // Keep the titanium cool under both the warm key and cyan fill.
   col*=vec3(.995,1.034,1.017);
   col+=vec3(.21,.245,.328)*cavity*panel(r,vec3(-.4,.57,.71),vec2(.19,.49),-.22);
 }
 if(kind==3){
    col*=vec3(.83,1.,.99);
    col+=vec3(.042,.062,.136)*panel(r,vec3(.23,.81,.47),vec2(.49,.55),-.21);
 }
 if(kind==10) {
    // A long satin stripe and a diffuse bounce from the overhead silk.
    col+=cavity*(upper*vec3(.121,.147,.18)*smoothstep(.17,.87,n.y)+
       vec3(.58,.59,.67)*panel(r,vec3(-.337,.46,.72),vec2(.137,.67),-.27)*(.20+.32*boot));
 }
 if(kind==0)col*=vec3(.75,.77,.865);
 if(kind==2)col*=vec3(.65,.43,.6);
 if(kind==5){
   // Soften the rim inside a folded hand. Directly lit pads keep the
   // sharper blue edge at grazing angles.
   col*=mix(vec3(.92,.64,.64),vec3(1.,.99,1.),smoothstep(.18,.91,ao));
   // Velvet-black elastomer rolls cleanly into a concentrated softbox.
   col*=mix(vec3(.65,.53,.56),vec3(1.02,1.,1.13),smoothstep(.006,.084,col.b));
   col+=vec3(.083,.135,.21)*cavity*panel(r,vec3(-.13,.8,.57),vec2(.236,.252),.1);
 }
 // Only the bezel and its surrounding shell carry this tag. Fade to a
 // broader reflection as the trim approaches a single screen pixel.
 if((kind==13 || kind==14) && field.y>.5){
    // Projected pixel area in the model's 300-unit design grid.
    float area=abs(dot(cross(dFdx(pw),dFdy(pw)),v))*(300.*300.);
    float fine=smoothstep(.88,1.95,area);
    if(kind==14){
       // Signed distance from the rolled lip, in the chassis bind frame.
       float d=field.x*32.;
       float shade=1.-smoothstep(2.2,8.5,d);
       col=mix(col,min(col,vec3(.355,.38,.48)),shade*(.62+.38*fine));
       float polish=1.-smoothstep(.75,2.26,d);
       col=mix(col,vec3(1.42,1.58,1.83),polish*fine);
    }else{
       float u=field.x;
       float gleam=1.-smoothstep(.10,.43,abs(u-.38));
       float shoulder=smoothstep(.71,.995,u);
       vec3 bead=vec3(.68,.76,.93)*(1.1+1.44*gleam+.68*fine);
       col=mix(col,bead,.84)*(1.-(.54-.50*fine)*shoulder);
    }
 }
 return col*gaiaExposure;
}
void main(){
 vec3 v=vec3(viewMatrix[0][2],viewMatrix[1][2],viewMatrix[2][2]);
 vec3 n=normalize(nw);
 n=dot(n,v)<0.?-n:n;
 vec3 c;
 if(kind==20)c=gaiaVisor(n,v,field.x)*vec3(.98,1.,1.02)-vec3(0.,0.,.001);
 else if(kind==21||kind==22){
    c=gaiaWool(n,v,st,field.x,field.y)*(.71+.29*ao)*vec3(1.,.90,1.067)*(1.+.265*smoothstep(1.67,1.87,rest.y));
    if(kind==22){
       float mask=texture2D(embroidery,stamp,-.7).r;
       c=mix(c,stamp.y<.5?vec3(.368,.061,1.):vec3(.001,.82,.995),mask*.985);
    }
 }else if(kind==23){
    float f=pow(sat(field.x),1.241),bead=field.y*pow(sat(dot(n,v)),1.25);
    c=mix(vec3(.00043,.017,.038),vec3(.00043,.937,.962),f);
    c.b+=.871*f*(1.-f);
    c+=bead*vec3(.72,.94,1.03);
    c*=1.06; c.g*=.974;
 }else if(kind==24){
    c=mix(vec3(.0,.129,.284),vec3(.0,.875,1.),pow(sat(dot(n,v)),2.7));
 }else if(kind==25)c=vec3(.354,.057,.947);
 else if(kind==26)c=vec3(.001,.758,.951);
 else if(kind==27)c=vec3(.64,1.,1.);
 else if(kind==28)c=vec3(0.,.938,.934);
 else if(kind==29)c=vec3(.0001,.87,1.)+voice*vec3(.44,.23,0.);
 else c=coat(n,v);
 // The badge sits on the chest in bind space. Limit the response to the
 // cyan and violet inlays here, leaving the scarf and ear badges unchanged.
 if((kind==25||kind==26) && rest.y>1.35 && rest.y<1.91 && rest.z>0. && abs(rest.x)<.57){
    c+=voice*(kind==26?vec3(.64,.44,.22):vec3(.44,.38,.54));
 }
 #ifdef GAIA_DESK
   // Project the desk into place like the other holograms. Keep its feet
   // planted and the keyboard at the same height throughout the animation.
   float edge = reveal - rest.y;
   if (edge < 0.) discard;
   c += vec3(.01,.68,.84) * (1. - smoothstep(.0,.055,edge));
 #endif
 gl_FragColor=vec4(linearToOutputTexel(vec4(max(c,vec3(0.)),1.)).rgb,1.);
}`.replace('linearToOutputTexel', 'sRGBTransferOETF');
function classify(m: string) {
  if (m === 'Diamond cut • chin') return 15;
  const table = {
    Lunar: 10,
    Frosted: 11,
    Audio: 12,
    Diamond: 13,
    Machined: 13,
    Porcelain: 14,
    Black: 20,
    Indigo: 21,
    Woven: 22,
    Sole: 23,
    'Turquoise •': 24,
    Iris: 25,
    Purple: 25,
    Sea: 26,
    Teal: 26,
    Hot: 27,
    OLED: 28,
    'Turquoise LED': 29,
    Carbon: 1,
    Deep: 2,
    'Midnight blue': 3,
    Satin: 4,
    Onyx: 5,
  };
  return Object.entries(table).find(([s]) => m.startsWith(s))?.[1] ?? 0;
}
// Cloth morphs in the film export store positions only. Rebuild their
// differential normals once at load. Using the *difference* from a freshly
// computed basis keeps the Blender custom split normals at zero weight.
function clothNormals(g: T.BufferGeometry) {
  if (!g.morphAttributes.position?.length || g.morphAttributes.normal) return;
  const tmp = new T.BufferGeometry();
  tmp.setIndex(g.index);
  const p = g.attributes.position,
    q = new T.BufferAttribute(new Float32Array(p.count * 3), 3);
  tmp.setAttribute('position', q);
  function field(delta: T.BufferAttribute | T.InterleavedBufferAttribute | null) {
    for (let i = 0; i < p.count; i++)
      q.setXYZ(
        i,
        p.getX(i) + (delta?.getX(i) ?? 0),
        p.getY(i) + (delta?.getY(i) ?? 0),
        p.getZ(i) + (delta?.getZ(i) ?? 0),
      );
    tmp.computeVertexNormals();
    return tmp.attributes.normal.array.slice();
  }
  const zero = field(null);
  g.morphAttributes.normal = g.morphAttributes.position.map((delta) => {
    const n = field(delta);
    for (let i = 0; i < n.length; i++) n[i] -= zero[i];
    return new T.BufferAttribute(n, 3);
  });
  tmp.dispose();
}
export function surfaces(root: T.Object3D, alpha: ArrayBuffer) {
  const embroidery = new T.DataTexture(new Uint8Array(alpha), 512, 512, T.RedFormat);
  embroidery.generateMipmaps = true;
  embroidery.magFilter = T.LinearFilter;
  embroidery.minFilter = T.LinearMipmapLinearFilter;
  embroidery.needsUpdate = true;
  const voice = { value: 0 };
  const reveal = { value: 0 };
  const mats = new Map();
  root.traverse((o) => {
    if (!(o instanceof T.Mesh) || Array.isArray(o.material)) return;
    o.frustumCulled = false;
    const name = o.material.name,
      k = classify(name);
    if (k === 21 || k === 22) clothNormals(o.geometry);
    const desk = !!o.userData.prop;
    const key = desk ? 'desk-' + k : k;
    if (!mats.has(key)) {
      const mat = new T.ShaderMaterial({
        name,
        defines: desk ? { GAIA_DESK: 1 } : {},
        vertexColors: true,
        side: T.DoubleSide,
        vertexShader,
        fragmentShader,
        uniforms: { embroidery: { value: embroidery }, voice, reveal, kind: { value: k } },
      });
      Object.assign(mat.defaultAttributeValues, { _field: [0, 0], _badge: [0, 0] });
      mats.set(key, mat);
    }
    o.material.dispose();
    o.material = mats.get(key);
  });
  return { voice, embroidery, reveal };
}

// Full-resolution MSAA pass with a small, colour-selective diffusion halo.
// All channels are premultiplied in the final transparent canvas.
export function optics(renderer: T.WebGLRenderer) {
  const rt = new T.WebGLRenderTarget(2, 2, {
    samples: 4,
    minFilter: T.LinearMipmapLinearFilter,
    generateMipmaps: true,
  });
  const pass = new T.Scene(),
    cam = new T.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  const material = new T.ShaderMaterial({
    depthWrite: false,
    depthTest: false,
    uniforms: { image: { value: rt.texture }, scale: { value: 1 } },
    vertexShader: 'varying vec2 vUv; void main(){vUv=uv;gl_Position=vec4(position.xy,0.,1.);}',
    fragmentShader: `
  uniform sampler2D image; uniform float scale; varying vec2 vUv;
  vec3 glow(float w){
    vec3 c=textureLod(image,vUv,max(0.,log2(w*scale))).rgb;
    return vec3(.0,.93,1.)*max(0.,min(c.b,c.g)-c.r*1.3-.041)*smoothstep(.01,.35,c.g);
  }
  void main(){
    vec4 p=texture2D(image,vUv);
    // Narrow rim from the actual coverage at this angle. The key grazes
    // from upper left, with a weaker return off the right bounce card.
    vec2 texel=1./vec2(textureSize(image,0));
    vec2 radius=texel*max(1.,scale*1.58);
    vec4 left=textureLod(image,vUv+radius*vec2(-1.,.55),0.);
    vec4 top=textureLod(image,vUv+radius*vec2(.22,1.),0.);
    vec4 right=textureLod(image,vUv+radius*vec2(1.,.32),0.);
    float arc=p.a*clamp(max(1.-left.a,1.-top.a)*.98+(1.-right.a)*.59,0.,1.);
    float bleed=max(0.,p.a-textureLod(image,vUv+radius*vec2(-.69,1.),max(0.,log2(4.4*scale))).a);
    float edge=max(0.,p.g-max(.0,min(left.g,min(top.g,right.g))));
    float cut=max(0.,max(left.g,max(top.g,right.g))-p.g);
    float surface=smoothstep(.32,.67,p.r);
    p.rgb*=1.-.047*cut*(1.-surface);
    p.rgb+=vec3(.64,.76,1.)*edge*.38*surface*(p.a-p.rgb);
    p.rgb+=vec3(.54,.89,1.)*.86*arc*(p.a-p.rgb);
    p.rgb+=vec3(.027,.51,.98)*bleed*(p.a-p.rgb);
    vec3 halo=glow(4.)*.139+glow(13.)*.21+glow(31.)*.178+glow(64.)*.077;
    // Local cyan bounce from the thin lights onto dark surrounds.
    vec3 lamp=textureLod(image,vUv,max(0.,log2(7.*scale))).rgb;
    float source=max(0.,min(lamp.g,lamp.b)-.42*lamp.r-.185);
    halo+=vec3(.003,.66,.78)*source*p.a*smoothstep(.12,.39,lamp.g)*smoothstep(.083,.22,lamp.g-lamp.r)*(1.-smoothstep(.4,.79,p.g))*(1.-smoothstep(.74,.93,lamp.g));
    gl_FragColor=vec4(p.rgb+halo*(1.-p.rgb),max(p.a,halo.b));
  }`,
  });
  const plane = new T.PlaneGeometry(2, 2);
  pass.add(new T.Mesh(plane, material));
  return {
    resize(w: number, h: number, low: boolean) {
      rt.samples = low ? 0 : 4;
      rt.setSize(w, h);
      material.uniforms.scale.value = h / 870;
    },
    draw(scene: T.Scene, camera: T.Camera) {
      renderer.setRenderTarget(rt);
      renderer.render(scene, camera);
      renderer.setRenderTarget(null);
      renderer.render(pass, cam);
    },
    dispose() {
      rt.dispose();
      material.dispose();
      plane.dispose();
    },
  };
}
