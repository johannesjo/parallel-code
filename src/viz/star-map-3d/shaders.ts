/** The map's surfaces, painted by the graphics card: no image files, so the page stays self-contained. */

// Smooth noise in space, and layers of it (`fbm`) for clouds, rock and haze.
const NOISE = `
float hash(vec3 p){ p=fract(p*0.3183099+.1); p*=17.0; return fract(p.x*p.y*p.z*(p.x+p.y+p.z)); }
float noise(vec3 x){ vec3 i=floor(x), f=fract(x); f=f*f*(3.0-2.0*f);
  return mix(mix(mix(hash(i),hash(i+vec3(1,0,0)),f.x), mix(hash(i+vec3(0,1,0)),hash(i+vec3(1,1,0)),f.x),f.y),
             mix(mix(hash(i+vec3(0,0,1)),hash(i+vec3(1,0,1)),f.x), mix(hash(i+vec3(0,1,1)),hash(i+vec3(1,1,1)),f.x),f.y),f.z); }
float fbm(vec3 p){ float a=.5, s=0.; for(int i=0;i<5;i++){ s+=a*noise(p); p*=2.02; a*=.5; } return s; }`;

const VARYINGS = 'varying vec3 vN; varying vec3 vW; varying vec3 vO;';

/** For every ball: its surface point as modelled (vO), in the world (vW), and which way it faces (vN). */
export const BALL_VERTEX = `${VARYINGS}
void main(){ vO=normalize(position); vN=normalize(mat3(modelMatrix)*normal);
  vec4 w=modelMatrix*vec4(position,1.0); vW=w.xyz; gl_Position=projectionMatrix*viewMatrix*w; }`;

/**
 * A planet: banded clouds in its colour, lit by its sun, with a thin bright rim of
 * atmosphere. `uGlow` lets it shine a little by itself; `uHeat` chars it and opens
 * glowing cracks, for a task that failed.
 */
export const PLANET_FRAGMENT = `uniform vec3 uColor; uniform vec3 uSun; uniform float uSeed; uniform float uGlow; uniform float uHeat;
${VARYINGS} ${NOISE}
void main(){ vec3 n=normalize(vN), l=normalize(uSun-vW), v=normalize(cameraPosition-vW);
  float lit=smoothstep(-0.25,0.75,dot(n,l)); vec3 p=vO*2.0+uSeed*37.0;
  float f=fbm(vec3(p.x*0.7,p.y*3.4,p.z*0.7)+fbm(p)*0.9);
  vec3 base=mix(uColor*0.38,uColor*1.05+0.10,smoothstep(0.25,0.75,f));
  // Asked for only by a failed task: the cracks cost as much as the clouds.
  float crack=uHeat>0.0?1.0-smoothstep(0.0,0.022,abs(fbm(p*2.8+4.0)-0.5)):0.0;
  base=mix(base,base*0.22,uHeat);
  float rim=pow(clamp(1.0-dot(n,v),0.0,1.0),2.6);
  vec3 c=base*(0.03+1.2*lit)+uColor*rim*(0.2+1.1*lit)*(1.0-uHeat)+base*uGlow;
  gl_FragColor=vec4(c+vec3(1.6,0.28,0.08)*crack*uHeat,1.0); }`;

/**
 * A moon: grey rock with dark plains and craters, no air, so its lit side ends at a
 * hard edge; its night side is faintly lit by its planet, so it still shows as rock.
 * A crater has a dark floor and a pale rim, and its far wall catches the sun while
 * its near wall lies in shadow. Moons do not turn, so the pattern and the light
 * share one frame.
 *
 * Craters are balls scattered one to a cell of a grid; they are kept smaller than
 * half a cell, so only the eight cells round a point can reach it. `craters` gives
 * the light a crater adds or takes (x) and how it tints the rock (y). `uHeat` chars
 * it and opens glowing cracks, as on a planet: asked for only by a failed subtask.
 */
export const MOON_FRAGMENT = `uniform vec3 uColor; uniform vec3 uSun; uniform float uSeed; uniform float uHeat;
${VARYINGS} ${NOISE}
vec2 craters(vec3 p, vec3 l, float scale){ vec3 q=p*scale, base=floor(q-0.5); vec2 sum=vec2(0.0);
  for(int i=0;i<=1;i++) for(int j=0;j<=1;j++) for(int k=0;k<=1;k++){
    vec3 c=base+vec3(float(i),float(j),float(k));
    if(hash(c+7.7)<0.2) continue;
    vec3 d=q-c-vec3(hash(c+1.7),hash(c+5.3),hash(c+9.1));
    float len=length(d), dist=len/(0.17+0.2*hash(c+3.3));
    if(dist>1.4) continue;
    float side=dot(d/max(len,1e-4),l);
    float wall=smoothstep(0.3,0.9,dist)*(1.0-smoothstep(0.9,1.02,dist));
    float lip=smoothstep(0.85,1.03,dist)*(1.0-smoothstep(1.03,1.4,dist));
    float bowl=1.0-smoothstep(0.55,0.95,dist);
    sum+=vec2(-side*wall*1.1+side*lip*0.5, lip*0.3-bowl*0.28); }
  return sum; }
void main(){ vec3 n=normalize(vN), l=normalize(uSun-vW); vec3 p=vO+uSeed*19.0;
  float plains=smoothstep(0.4,0.58,fbm(p*1.6));
  vec2 pits=craters(p,l,2.3)+0.6*craters(p+11.0,l,5.1);
  vec3 rock=uColor*mix(1.05,0.45,plains)*(0.85+0.3*noise(p*9.0))*clamp(1.0+pits.y,0.4,1.5);
  float facing=dot(n,l);
  float day=smoothstep(-0.02,0.18,facing)*clamp(0.25+0.95*max(facing,0.0)+pits.x,0.0,1.8);
  float crack=uHeat>0.0?1.0-smoothstep(0.0,0.03,abs(fbm(p*2.2+4.0)-0.5)):0.0;
  rock=mix(rock,rock*0.3,uHeat);
  gl_FragColor=vec4(rock*(0.13+day)+vec3(1.6,0.28,0.08)*crack*uHeat,1.0); }`;

/** A sun: a slowly seething surface, brightest in the middle. */
export const SUN_FRAGMENT = `uniform vec3 uColor; uniform float uTime; ${VARYINGS} ${NOISE}
void main(){ vec3 v=normalize(cameraPosition-vW); float f=fbm(vO*4.0+vec3(0.,uTime*0.08,0.));
  float rim=pow(clamp(dot(normalize(vN),v),0.0,1.0),0.6);
  gl_FragColor=vec4((mix(uColor,vec3(1.0),0.08)*(0.5+1.1*f))*rim+uColor*0.3,1.0); }`;

/** The sky: two faint clouds of colour, far behind the stars. */
export const SKY_FRAGMENT = `uniform vec3 uA; uniform vec3 uB; ${VARYINGS} ${NOISE}
void main(){ vec3 d=normalize(vO); float n=fbm(d*1.3+3.0+fbm(d*2.6)*0.7); float m=fbm(d*2.4-n*1.5);
  float band=smoothstep(0.38,0.8,n); vec3 c=mix(uA,uB,m)*band*0.1+vec3(0.004,0.006,0.014);
  gl_FragColor=vec4(c,1.0); }`;

/** For the flat shapes: where on the shape a point is. */
export const FLAT_VERTEX = `varying vec2 vUv; varying vec2 vP;
void main(){ vUv=uv; vP=position.xy; gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.0); }`;

/**
 * An orbit, drawn on a flat ring one unit wide in the middle: a thin line all the
 * way round, and for a working task a wake that fades out behind the planet at
 * `uAngle`. `uR` is the orbit's real radius, so the wake's width is in the map's
 * units; the line is a pixel wide however near the camera is.
 */
export const ORBIT_FRAGMENT = `uniform vec3 uColor; uniform float uR; uniform float uLine; uniform float uWake; uniform float uAngle; uniform float uWidth;
varying vec2 vP;
void main(){ float across=(length(vP)-1.0)*uR, d=abs(across);
  // Its rate of change is measured on the signed distance: that of d breaks down on the line itself.
  float line=(1.0-smoothstep(0.0,1.6,d/max(fwidth(across),1e-6)))*uLine;
  float k=mod(uAngle-atan(-vP.y,vP.x),6.2831853)/min(2.4,4.2/uR);
  float tail=pow(clamp(1.0-k,0.0,1.0),1.7);
  float w=uWidth*(1.0-0.8*k)*0.5;
  float wake=(1.0-smoothstep(w*0.5,w,d))*tail*uWake;
  gl_FragColor=vec4(uColor*(line+wake*1.5),1.0); }`;

/** The beam over a task that needs you: brightest along its middle and at its foot. */
export const BEAM_FRAGMENT = `uniform vec3 uColor; uniform float uPulse; varying vec2 vUv;
void main(){ float x=clamp(1.0-abs(vUv.x-0.5)*2.0,0.0,1.0);
  float a=pow(x,3.0)*pow(clamp(1.0-vUv.y,0.0,1.0),1.3)*(0.6+0.4*uPulse);
  gl_FragColor=vec4(uColor*a*3.2,a); }`;
