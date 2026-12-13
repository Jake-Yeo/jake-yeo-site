import { useEffect, useReducer, useRef } from 'react';
import { flowShader } from './flowShader';

/**
 * Full-viewport WebGL2 fluid simulation (stable fluids) behind the page.
 *
 * - The pointer and taps impart momentum to the velocity grid. The solver
 *   transports blue-violet dye through that flow. The display pass reads
 *   only the resulting dye and the masks that protect text contrast.
 * - Everything on the page is solid: glass panels, images, buttons and pills
 *   as rounded shapes, text glyph by glyph, icons by their SVG paths. Smoke
 *   flows around the contours of the type and controls.
 * - Scrolling moves the solids through the smoke, pushing it along.
 *
 * Performance notes:
 * - Interpolate cached ribbon sources. During scroll, solve pressure less
 *   often than dye transport. Once input stops, let the wake decay under
 *   drag at full animation speed before going idle.
 * - Keep a document-space mask for text and a viewport mask for sticky UI.
 *   Scrolling changes their alignment without re-rasterising the document.
 * - Budget for both the simulation and the browser's full-size composite.
 *   At rest, only animate the intro in the focused window.
 *
 * Skips itself without WebGL2 float targets, under prefers-reduced-motion,
 * and in test environments.
 */

// Per-pass budgets also bound the work on ultrawide and high-DPI displays.
const QUALITY = [
  { sim: 136, dye: 340000, screen: 740000, pressurePasses: 5 },
  { sim: 108, dye: 200000, screen: 460000, pressurePasses: 3 },
  { sim: 84, dye: 105000, screen: 260000, pressurePasses: 2 },
];
const SOURCE_INTERVAL_MS = 140;
// Vertical extent of the emitter, including room behind the navigation.
const SOURCE_BOTTOM = -0.92;
const SOURCE_TOP = 1.24;
const SOURCE_SPAN = SOURCE_TOP - SOURCE_BOTTOM;
const GLYPH_MIN_FONT_PX = 20; // smaller text collides as smooth word-shaped capsules
const PRESSURE_DECAY = 0.8;
const CURL = 8.5;
const VELOCITY_DISSIPATION = 1.05;
const ACTIVE_FRAME_MS = 1000 / 60;
const IDLE_FRAME_MS = 1000 / 30;
const SCROLL_SOLVE_MS = 1000 / 30;
const SCROLL_GRACE_MS = 80;
const FRAME_TOLERANCE_MS = 3;
const SETTLE_AFTER_MS = 950;
const IDLE_AFTER_MS = 2900;

const FIXED_SELECTOR = '.nav, .nav__mobile, .story-subnav, .gallery__panel';
const GLASS_SELECTOR = '.card';
const SOLID_SELECTOR = '.btn, .chip, .hero__period, .project__cover, img';
const BLOCK_SELECTOR = `${FIXED_SELECTOR}, ${GLASS_SELECTOR}, ${SOLID_SELECTOR}`;

const vertexShader = `#version 300 es
precision highp float;
in vec2 aPosition;
uniform vec2 texelSize;
out vec2 vUv; out vec2 vL; out vec2 vR; out vec2 vT; out vec2 vB;
void main() {
  vUv = aPosition * 0.5 + 0.5;
  vL = vUv - vec2(texelSize.x, 0.0);
  vR = vUv + vec2(texelSize.x, 0.0);
  vT = vUv + vec2(0.0, texelSize.y);
  vB = vUv - vec2(0.0, texelSize.y);
  gl_Position = vec4(aPosition, 0.0, 1.0);
}`;

const header = `#version 300 es
precision highp float;
precision highp sampler2D;
in vec2 vUv; in vec2 vL; in vec2 vR; in vec2 vT; in vec2 vB;
layout(location=0) out vec4 fragColor;
`;

// uObstacle: page (scrolls with the document, mapped via maskTransform).
// uFixed: viewport-space fixed/sticky panels (do not move with scroll).
const obstacleFns = `
uniform sampler2D uObstacle; uniform sampler2D uFixed; uniform vec2 maskTransform; uniform vec2 scrollVelocity;
// 1 on desktop; 0 on touch devices, where the smoke has no obstacles.
uniform float obstacleStrength;
// Masks are uploaded unflipped (row 0 = top of the page), and flipped here:
// Safari can ignore UNPACK_FLIP_Y_WEBGL for canvas uploads, which mirrored
// every hitbox on iOS.
vec2 fixedUv(vec2 uv) { return vec2(uv.x, 1.0 - uv.y); }
float fixedAt(vec2 uv) { return textureLod(uFixed, fixedUv(uv), 0.0).r; }
vec2 pageUv(vec2 uv) { return vec2(uv.x, uv.y * maskTransform.x + maskTransform.y); }
float obstacle(vec2 uv) { return max(textureLod(uObstacle, pageUv(uv), 0.0).r, fixedAt(uv)) * obstacleStrength; }
// Blurred obstacle field from the masks' mipmaps: smooth, alias-free halos.
float obstacleSoft(vec2 uv, float lod) {
  return max(textureLod(uObstacle, pageUv(uv), lod).r, textureLod(uFixed, fixedUv(uv), max(lod - 1.0, 0.0)).r) * obstacleStrength;
}
float solid(vec2 uv) { return step(0.5, obstacle(uv)); }
vec2 solidVelocity(vec2 uv) { return fixedAt(uv) > 0.5 ? vec2(0.0) : scrollVelocity; }
`;

const emission = `
uniform sampler2D sourceA; uniform sampler2D sourceB;
uniform vec2 sceneY; uniform float phase;
vec2 sourceUv() { return vec2(vUv.x, (vUv.y-1.0)*sceneY.x + sceneY.y); }
vec3 emission(vec2 uv) {
  return mix(texture(sourceA,uv).rgb, texture(sourceB,uv).rgb, phase);
}`;

const finish = `
uniform float cover;
void display(vec3 light, float activity, float ink) {
  float grain = fract(sin(dot(gl_FragCoord.xy, vec2(127.1, 311.7))) * 43758.5453)-0.5;
  light = light*(0.97+grain*0.13) + grain*0.015;
  float exposure = mix(0.04 + 0.44*activity, 1.0, cover*cover);
  vec3 c = light * exposure * (1.0-0.72*ink*activity);
  // Composite the premultiplied light over --bg here, at canvas resolution.
  // The browser can then present an opaque layer at full display density.
  float alpha = clamp(max(c.r,max(c.g,c.b)), 0.0, 1.0);
  fragColor = vec4(max(c,vec3(0.0)) + (1.0-alpha)*vec3(9.0,10.0,16.0)/255.0, 1.0);
}`;

const shaders = {
  // Sweep the force over the whole path between frames, including quick swipes.
  stir: `${header}
uniform sampler2D uVelocity;
uniform vec2 point; uniform vec2 path; uniform float radius;
uniform vec2 impulse; uniform float drag; uniform float spin;
void main() {
  vec2 grid = vec2(textureSize(uVelocity, 0));
  vec2 p = (vUv - point) * grid;
  vec2 d = path * grid;
  p += d * clamp(-dot(p,d)/max(dot(d,d),0.001),0.0,1.0);
  p /= radius;
  float weight = exp(-dot(p,p));
  vec2 v = texture(uVelocity, vUv).xy;
  // A tap spins the core and sheds two counter-rotating eddies.
  vec2 tangent = vec2(-p.y,p.x);
  vec2 twist = tangent + vec2(p.x,-p.y)*0.8 - 2.0*p.x*p.y*tangent;
  v = mix(v,impulse,drag*weight) + spin*twist*weight;
  fragColor = vec4(v,0.0,1.0);
}`,
  // Midpoint integration for both momentum and the dye prediction.
  advection: `${header}
uniform sampler2D uVelocity; uniform sampler2D uSource;
uniform vec2 texelSize; uniform float dt; uniform float dissipation;
void main() {
  vec2 mid = vUv - 0.5 * dt * texelSize * texture(uVelocity, vUv).xy;
  vec2 origin = vUv - dt * texelSize * texture(uVelocity, mid).xy;
  fragColor = textureLod(uSource, origin, 0.0) / (1.0 + dissipation * dt);
}`,
  divergence: `${header}${obstacleFns}
uniform sampler2D uVelocity; uniform sampler2D uSolid;
uniform sampler2D uPressure; uniform float decay;
float solidCell(vec2 uv) { return texture(uSolid, uv).x; }
void main() {
  float L = texture(uVelocity, vL).x;
  float R = texture(uVelocity, vR).x;
  float T = texture(uVelocity, vT).y;
  float B = texture(uVelocity, vB).y;
  vec2 C = texture(uVelocity, vUv).xy;
  if (vL.x < 0.0) L = -C.x;
  if (vR.x > 1.0) R = -C.x;
  if (vT.y > 1.0) T = -C.y;
  if (vB.y < 0.0) B = -C.y;
  if (solidCell(vL) > 0.5) L = solidVelocity(vL).x;
  if (solidCell(vR) > 0.5) R = solidVelocity(vR).x;
  if (solidCell(vT) > 0.5) T = solidVelocity(vT).y;
  if (solidCell(vB) > 0.5) B = solidVelocity(vB).y;
  // Pack pressure, divergence and solid fraction into a single stencil.
  float pressure = decay * texture(uPressure, vUv).x;
  fragColor = vec4(pressure, 0.5 * (R - L + T - B), solidCell(vUv), 1.0);
}`,
  curl: `${header}
uniform sampler2D uVelocity;
void main() {
  float L = texture(uVelocity, vL).y;
  float R = texture(uVelocity, vR).y;
  float T = texture(uVelocity, vT).x;
  float B = texture(uVelocity, vB).x;
  fragColor = vec4(0.5 * (R - L - T + B), 0.0, 0.0, 1.0);
}`,
  vorticity: `${header}
uniform sampler2D uVelocity; uniform sampler2D uCurl; uniform float curl; uniform float dt;
void main() {
  float L = texture(uCurl, vL).x;
  float R = texture(uCurl, vR).x;
  float T = texture(uCurl, vT).x;
  float B = texture(uCurl, vB).x;
  float C = texture(uCurl, vUv).x;
  vec2 force = 0.5 * vec2(abs(T) - abs(B), abs(R) - abs(L));
  force /= length(force) + 0.0001;
  force *= curl * C;
  force.y *= -1.0;
  vec2 velocity = texture(uVelocity, vUv).xy + force * dt;
  fragColor = vec4(clamp(velocity, -1000.0, 1000.0), 0.0, 1.0);
}`,
  // Rebuild the solid cells only when the document or viewport moves.
  solidMask: `${header}${obstacleFns}
uniform vec2 texelSize;
void main() {
  // 3x3 average at sim scale, then a soft threshold: smooth boundaries
  // instead of hard stair-stepped cells.
  float sum = 0.0;
  for (int x = -1; x <= 1; x++) {
    for (int y = -1; y <= 1; y++) sum += obstacle(vUv + vec2(float(x), float(y)) * texelSize * 0.75);
  }
  // Cache the soft text halo alongside the collisions. Both move together.
  float ink = smoothstep(0.015,0.52,obstacleSoft(vUv,2.1));
  fragColor = vec4(smoothstep(0.3, 0.7, sum / 9.0), ink, 0.0, 1.0);
}`,
  // Two Jacobi iterations in one draw. The first iteration only needs to
  // compute the center and its four neighbors. They share the corner taps.
  pressure: `${header}
uniform sampler2D uPressure; uniform vec2 texelSize;
vec3 cell(vec2 uv) { return textureLod(uPressure,uv,0.0).rgb; }
float neighbor(vec3 n, float p) { return n.b > 0.5 ? p : n.r; }
float jacobi(vec3 c, vec3 l, vec3 r, vec3 t, vec3 b) {
  return 0.25 * (neighbor(l,c.r) + neighbor(r,c.r) + neighbor(t,c.r) + neighbor(b,c.r) - c.g);
}
void main() {
  vec3 c = cell(vUv), l = cell(vL), r = cell(vR), t = cell(vT), b = cell(vB);
  vec3 lt = cell(vec2(vL.x,vT.y)), rt = cell(vec2(vR.x,vT.y));
  vec3 lb = cell(vec2(vL.x,vB.y)), rb = cell(vec2(vR.x,vB.y));
  float p = jacobi(c,l,r,t,b);
  // Match CLAMP_TO_EDGE and the no-flow boundary at solid neighbors.
  float L = vL.x < 0.0 || l.b > 0.5 ? p : jacobi(l,cell(vL-vec2(texelSize.x,0.0)),c,lt,lb);
  float R = vR.x > 1.0 || r.b > 0.5 ? p : jacobi(r,c,cell(vR+vec2(texelSize.x,0.0)),rt,rb);
  float T = vT.y > 1.0 || t.b > 0.5 ? p : jacobi(t,lt,rt,cell(vT+vec2(0.0,texelSize.y)),c);
  float B = vB.y < 0.0 || b.b > 0.5 ? p : jacobi(b,lb,rb,c,cell(vB-vec2(0.0,texelSize.y)));
  fragColor = vec4(0.25 * (L + R + T + B - c.g), c.gb, 1.0);
}`,
  gradient: `${header}${obstacleFns}
uniform sampler2D uPressure; uniform sampler2D uVelocity;
float neighbor(vec2 uv, float p) {
  vec3 n = texture(uPressure,uv).rgb;
  return n.b > 0.5 ? p : n.r;
}
void main() {
  vec3 c = texture(uPressure, vUv).rgb;
  float L = neighbor(vL,c.r), R = neighbor(vR,c.r);
  float T = neighbor(vT,c.r), B = neighbor(vB,c.r);
  vec2 velocity = texture(uVelocity, vUv).xy - 0.5 * vec2(R - L, T - B);
  fragColor = vec4(mix(velocity, solidVelocity(vUv), c.b), 0.0, 1.0);
}`,
  copy: `${header}
uniform sampler2D uTexture; uniform float value;
void main() { fragColor = value * textureLod(uTexture, vUv, 0.0); }`,

  // Two attachments let us cache both outputs of the expensive noise function.
  source: `${header}${flowShader}
layout(location=1) out vec4 pigmentColor;
void main() {
  vec3 pigment;
  fragColor = vec4(ribbonSource(vUv, pigment), 1.0);
  pigmentColor = vec4(pigment * 0.2, 1.0);
}`,

  // RGB is pigment density, alpha remembers how recently the parcel was stirred.
  dye: `${header}${emission}
uniform sampler2D pigmentA; uniform sampler2D pigmentB;
uniform sampler2D uDye; uniform sampler2D uPredicted;
uniform sampler2D uVelocity; uniform sampler2D uCurl; uniform sampler2D uSolid;
uniform vec2 texelSize; uniform float dt;
uniform bool correct; uniform float relax;

// MacCormack correction recovers thin threads lost to repeated interpolation.
// Bound the correction by the four donor cells to prevent ringing.
vec4 transport(vec2 velocity) {
  // A stationary parcel already contains the donor value.
  if (dot(velocity,velocity) < 1e-8) return textureLod(uDye,vUv,0.0);
  vec2 back = textureLod(uVelocity,vUv - 0.5*dt*velocity,0.0).xy * texelSize;
  // Midpoint transport alone is sufficient while the page is scrolling.
  if (!correct) return textureLod(uDye,vUv-dt*back,0.0);
  vec2 forward = textureLod(uVelocity,vUv + 0.5*dt*velocity,0.0).xy * texelSize;
  vec4 predicted = textureLod(uPredicted,vUv,0.0);
  vec4 reversed = textureLod(uPredicted,vUv + dt*forward,0.0);
  vec4 corrected = predicted + 0.5*(textureLod(uDye,vUv,0.0)-reversed);
  vec2 cell = 1.0 / vec2(textureSize(uDye,0));
  vec2 donor = (floor((vUv-dt*back)/cell - 0.5) + 0.5) * cell;
  vec4 a = textureLod(uDye,donor,0.0);
  vec4 b = textureLod(uDye,donor + vec2(cell.x,0.0),0.0);
  vec4 c = textureLod(uDye,donor + vec2(0.0,cell.y),0.0);
  vec4 d = textureLod(uDye,donor + cell,0.0);
  return clamp(corrected, min(min(a,b),min(c,d)), max(max(a,b),max(c,d)));
}
void main() {
  vec2 uv = sourceUv();
  vec3 source = emission(uv);
  if (dt == 0.0) {
    fragColor = vec4(source,0.0);
    return;
  }

  vec2 v = texture(uVelocity,vUv).xy;
  if (relax > 0.0) {
    // Keep transporting the actual pigment, but stop lifting new color.
    // Write the fading wake back so a new stroke can pick it up at any time.
    vec4 parcel = textureLod(uDye, vUv - dt * v * texelSize, 0.0);
    float activity = parcel.a * exp(-1.08*dt) * (1.0-relax);
    float retention = exp(-dt*mix(11.0,0.67,smoothstep(0.0,0.41,activity)));
    fragColor = vec4(mix(source,parcel.rgb,retention*(1.0-relax)),activity);
    return;
  }
  vec4 carried = transport(v * texelSize);
  float speed = length(v) * max(texelSize.x,texelSize.y);
  float spin = abs(texture(uCurl,vUv).x);
  float fluid = 1.0 - texture(uSolid,vUv).x;
  float motion = smoothstep(0.025,0.26,speed)*fluid;
  float activity = max(carried.a*exp(-1.08*dt),motion);

  // Moving fluid carries its color away. Quiet regions replenish the folds.
  float retention = exp(-dt*mix(11.0,0.67,smoothstep(0.0,0.41,activity)));
  vec3 density = mix(source,carried.rgb,retention);
  // Turbulence lifts more of the same pigment, even in the dark center.
  vec3 pigment = 5.0 * mix(texture(pigmentA,uv).rgb, texture(pigmentB,uv).rgb, phase);
  float lift = 0.63*smoothstep(0.035,0.53,speed) + 4.4*smoothstep(3.5,19.0,spin);
  density += dt * pigment * lift * motion * exp(-2.55*density.b);
  fragColor = vec4(density,activity);
}`,

  rest: `${header}${emission}${finish}
void main() { display(1.0-exp(-emission(sourceUv())), 0.0, 0.0); }`,

  // Only two blur scales are needed for the glow. Four bilinear samples
  // average each block without generating a mip chain on every frame.
  blur: `${header}
uniform sampler2D uTexture;
void main() {
  fragColor = 0.25 * (texture(uTexture,vec2(vL.x,vB.y)) + texture(uTexture,vec2(vR.x,vB.y))
                    + texture(uTexture,vec2(vL.x,vT.y)) + texture(uTexture,vec2(vR.x,vT.y)));
}`,

  display: `${header}${finish}
uniform sampler2D uDye; uniform sampler2D uNear; uniform sampler2D uHaze;
uniform sampler2D uSolid; uniform float obstacleStrength;
vec3 illuminate(vec4 dye) {
  // Light scatters through the moving dye. Compare density at two scales
  // to catch light along the fine ridges where a current folds over.
  vec4 haze = textureLod(uHaze,vUv,0.0);
  if (dye.a + haze.a == 0.0) return dye.rgb;
  vec4 nearField = textureLod(uNear,vUv,0.0);
  float ridge = max(0.0, dye.b - 0.45*nearField.b - 0.55*haze.b);
  vec3 sheen = vec3(0.80,0.86,1.0) * ridge * 1.8;
  vec3 glow = 0.37*haze.rgb + 0.1*nearField.rgb;
  return mix(dye.rgb,nearField.rgb,0.23*dye.a) + sheen*dye.a + glow*haze.a;
}
void main() {
  vec4 dye = textureLod(uDye,vUv,0.0);
  vec3 light = 1.0-exp(-illuminate(dye));
  // Touch devices skip the glyph mask. Limit moving highlights across the page.
  float ink = dye.a > 0.0 && obstacleStrength > 0.0 ? textureLod(uSolid,vUv,0.0).g : 0.44;
  display(light,dye.a,ink);
}`,
};

type ProgramName = keyof typeof shaders;
type Uniforms = Record<string, WebGLUniformLocation | null>;
type Program = { program: WebGLProgram; uniforms: Uniforms };
type FBO = { texture: WebGLTexture; fbo: WebGLFramebuffer; width: number; height: number; texelX: number; texelY: number };
type Source = FBO & { pigment: WebGLTexture };
type DoubleFBO = { read: FBO; write: FBO; swap: () => void; width: number; height: number; texelX: number; texelY: number };
type Box = { element: Element; radius: number };
type IconPath = { path: Path2D; fill: boolean; stroke: boolean; lineWidth: number };
type Icon = { element: SVGSVGElement; viewBox: [number, number, number, number]; paths: IconPath[] };
type Word = { range: Range; text: string };
type TextRun = { node: Text; parent: Element; data: string; words: Word[]; whole: Range; font: string; upper: boolean; ascent: number; size: number };

const roundedRect = (context: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) => {
  context.beginPath();
  if (r > 0 && typeof context.roundRect === 'function') context.roundRect(x, y, w, h, Math.min(r, w / 2, h / 2));
  else context.rect(x, y, w, h);
  context.fill();
};

type FluidSmokeProps = { visible?: boolean };

const FluidSmoke = ({ visible = true }: FluidSmokeProps) => {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [generation, restart] = useReducer((n: number) => n + 1, 0);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || typeof window.matchMedia !== 'function') return;
    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
    if (reducedMotion.matches) {
      reducedMotion.addEventListener?.('change', restart);
      return () => reducedMotion.removeEventListener?.('change', restart);
    }

    let maybeGl: WebGL2RenderingContext | null = null;
    try {
      maybeGl = canvas.getContext('webgl2', {
        alpha: false, antialias: false, depth: false, stencil: false,
        preserveDrawingBuffer: false, powerPreference: 'high-performance',
      });
    } catch {
      maybeGl = null;
    }
    // Half-float render targets: some iOS devices expose only the half-float extension.
    if (!maybeGl || !(maybeGl.getExtension('EXT_color_buffer_float') || maybeGl.getExtension('EXT_color_buffer_half_float'))) return;
    const gl = maybeGl;

    // One coordinate system for everything: the canvas's own CSS box. On iOS
    // the visible height (innerHeight) changes with the toolbars while the
    // fixed canvas (100vh) does not, so innerHeight would misalign hitboxes.
    const viewW = () => canvas.clientWidth || window.innerWidth;
    const viewH = () => canvas.clientHeight || window.innerHeight;

    // ---- Programs and geometry ----------------------------------------------
    const compile = (type: number, source: string) => {
      const shader = gl.createShader(type)!;
      gl.shaderSource(shader, source);
      gl.compileShader(shader);
      return shader;
    };

    let programs: Record<ProgramName, Program>;
    try {
      // Queue all compilation and linking before the first synchronous status
      // query. Chrome can then compile independent programs concurrently.
      const vertex = compile(gl.VERTEX_SHADER, vertexShader);
      const linked = (Object.keys(shaders) as ProgramName[]).map((name) => {
        const program = gl.createProgram()!;
        gl.attachShader(program, vertex);
        const fragment = compile(gl.FRAGMENT_SHADER, shaders[name]);
        gl.attachShader(program, fragment);
        gl.deleteShader(fragment);
        gl.bindAttribLocation(program, 0, 'aPosition');
        gl.linkProgram(program);
        return { name, program };
      });
      gl.deleteShader(vertex);
      if (linked.some(({ program }) => !gl.getProgramParameter(program, gl.LINK_STATUS))) {
        linked.forEach(({ program }) => gl.deleteProgram(program));
        return;
      }
      programs = Object.fromEntries(
        linked.map(({ name, program }) => {
          const uniforms: Uniforms = {};
          const count = gl.getProgramParameter(program, gl.ACTIVE_UNIFORMS) as number;
          for (let i = 0; i < count; i += 1) {
            const info = gl.getActiveUniform(program, i);
            if (info) uniforms[info.name] = gl.getUniformLocation(program, info.name);
          }
          return [name, { program, uniforms }];
        }),
      ) as Record<ProgramName, Program>;
    } catch {
      return;
    }

    const vertices = gl.createBuffer();
    const indices = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, vertices);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, -1, 1, 1, 1, 1, -1]), gl.STATIC_DRAW);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, indices);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint16Array([0, 1, 2, 0, 2, 3]), gl.STATIC_DRAW);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.enableVertexAttribArray(0);
    gl.disable(gl.BLEND);

    // ---- Render targets ------------------------------------------------------
    const createFBO = (width: number, height: number, internalFormat: number, format: number, filter: number): FBO => {
      const texture = gl.createTexture()!;
      gl.bindTexture(gl.TEXTURE_2D, texture);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texImage2D(gl.TEXTURE_2D, 0, internalFormat, width, height, 0, format, gl.HALF_FLOAT, null);
      const fbo = gl.createFramebuffer()!;
      gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
      gl.viewport(0, 0, width, height);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      return { texture, fbo, width, height, texelX: 1 / width, texelY: 1 / height };
    };
    const createDoubleFBO = (width: number, height: number, internalFormat: number, format: number, filter: number): DoubleFBO => {
      const pair: DoubleFBO = {
        read: createFBO(width, height, internalFormat, format, filter),
        write: createFBO(width, height, internalFormat, format, filter),
        swap: () => { const temp = pair.read; pair.read = pair.write; pair.write = temp; },
        width, height, texelX: 1 / width, texelY: 1 / height,
      };
      return pair;
    };
    const deleteFBO = (target: FBO) => { gl.deleteTexture(target.texture); gl.deleteFramebuffer(target.fbo); };

    const createSource = (w: number, h: number): Source => {
      const target = createFBO(w, h, gl.RGBA16F, gl.RGBA, gl.LINEAR);
      const pigment = gl.createTexture()!;
      gl.bindTexture(gl.TEXTURE_2D, pigment);
      gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, w, h);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT1, gl.TEXTURE_2D, pigment, 0);
      gl.drawBuffers([gl.COLOR_ATTACHMENT0, gl.COLOR_ATTACHMENT1]);
      return { ...target, pigment };
    };

    const createMaskTexture = () => {
      const texture = gl.createTexture()!;
      gl.bindTexture(gl.TEXTURE_2D, texture);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, 1, 1, 0, gl.RED, gl.UNSIGNED_BYTE, new Uint8Array([0]));
      gl.generateMipmap(gl.TEXTURE_2D);
      return texture;
    };
    const pageTexture = createMaskTexture();
    const fixedTexture = createMaskTexture();
    const uploadMask = (texture: WebGLTexture, source: HTMLCanvasElement) => {
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, texture);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
      gl.generateMipmap(gl.TEXTURE_2D);
    };

    // Chrome still composites the entire physical viewport even though the
    // canvas backing store is capped. Reserve headroom on large Retina screens.
    const touchDevice = window.matchMedia('(hover: none), (pointer: coarse)').matches;
    const startingQuality = () => {
      const displayPixels = viewW() * viewH() * window.devicePixelRatio ** 2;
      return touchDevice || displayPixels >= 4_000_000 ? 1 : 0;
    };
    let quality = startingQuality();
    let sourceA: Source;
    let sourceB: Source;
    let sourceTime = -Infinity;
    let sourceEnd = -Infinity;
    let dye: DoubleFBO;
    let nearField: FBO;
    let haze: FBO;
    let predicted: FBO;
    let seeded = false;
    let solidsDirty = true;
    let velocity: DoubleFBO;
    let curl: FBO;
    let solidCells: FBO;
    let pressure: DoubleFBO;
    let lastSolve: number | null = null;

    const resolution = (base: number) => {
      const aspect = gl.drawingBufferWidth / gl.drawingBufferHeight;
      const ratio = aspect < 1 ? 1 / aspect : aspect;
      const min = Math.round(base);
      const max = Math.round(base * ratio);
      return gl.drawingBufferWidth > gl.drawingBufferHeight ? { w: max, h: min } : { w: min, h: max };
    };

    const disposeTargets = (keepState = false) => {
      if (!dye) return;
      for (const source of [sourceA, sourceB]) {
        gl.deleteTexture(source.pigment);
        deleteFBO(source);
      }
      if (!keepState) [dye.read, velocity.read].forEach(deleteFBO);
      [dye.write, predicted, nearField, haze, velocity.write, pressure.read, pressure.write, curl, solidCells].forEach(deleteFBO);
    };

    // ---- Obstacle maps -------------------------------------------------------
    const pageCanvas = document.createElement('canvas');
    const pageContext = pageCanvas.getContext('2d', { willReadFrequently: true });
    const fixedCanvas = document.createElement('canvas');
    const fixedContext = fixedCanvas.getContext('2d');
    if (!pageContext || !fixedContext) return;

    let fixedBoxes: Box[] = [];
    let boxes: Box[] = [];
    let icons: Icon[] = [];
    let runs: TextRun[] = [];
    const iconCache = new WeakMap<SVGSVGElement, Icon>();
    const runCache = new WeakMap<Text, TextRun>();
    let collected = false;
    let pageDirty = true;
    let pageHeight = 1;
    let fixedSignature = '';

    const radiusOf = (element: Element) => parseFloat(getComputedStyle(element).borderTopLeftRadius) || 0;

    const collectElements = () => {
      fixedBoxes = Array.from(document.querySelectorAll(FIXED_SELECTOR))
        .filter((element) => !element.parentElement?.closest(FIXED_SELECTOR))
        .map((element) => ({ element, radius: radiusOf(element) }));

      boxes = Array.from(document.querySelectorAll(`${GLASS_SELECTOR}, ${SOLID_SELECTOR}`))
        .filter((element) => !element.parentElement?.closest(BLOCK_SELECTOR) && !element.closest(FIXED_SELECTOR))
        .map((element) => ({ element, radius: radiusOf(element) }));

      icons = Array.from(document.querySelectorAll<SVGSVGElement>('svg'))
        .filter((svg) => !svg.closest(BLOCK_SELECTOR) && !svg.parentElement?.closest('svg'))
        .map((svg) => {
          const cached = iconCache.get(svg);
          if (cached) return cached;
          const box = (svg.getAttribute('viewBox') || '0 0 24 24').split(/[\s,]+/).map(Number);
          const paths = Array.from(svg.querySelectorAll('path')).flatMap((node) => {
            const d = node.getAttribute('d');
            if (!d) return [];
            const style = getComputedStyle(node);
            return [{ path: new Path2D(d), fill: style.fill !== 'none', stroke: style.stroke !== 'none', lineWidth: parseFloat(style.strokeWidth) || 2 }];
          });
          const icon: Icon = { element: svg, viewBox: [box[0] || 0, box[1] || 0, box[2] || 24, box[3] || 24], paths };
          iconCache.set(svg, icon);
          return icon;
        })
        .filter((icon) => icon.paths.length > 0);

      const next: TextRun[] = [];
      const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT, {
        acceptNode: (node) => {
          const parent = node.parentElement;
          if (!parent || !node.nodeValue || !node.nodeValue.trim()) return NodeFilter.FILTER_REJECT;
          if (parent.closest(`script, style, noscript, canvas, svg, ${BLOCK_SELECTOR}`)) return NodeFilter.FILTER_REJECT;
          return NodeFilter.FILTER_ACCEPT;
        },
      });
      for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null) {
        const parent = node.parentElement!;
        const style = getComputedStyle(parent);
        const font = `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
        let run = runCache.get(node);
        const size = parseFloat(style.fontSize) || 16;
        if (!run || run.data !== node.data || run.size !== size) {
          const words: Word[] = [];
          const pattern = /\S+/g;
          while (size >= GLYPH_MIN_FONT_PX) {
            const match = pattern.exec(node.data);
            if (!match) break;
            const range = document.createRange();
            range.setStart(node, match.index);
            range.setEnd(node, match.index + match[0].length);
            words.push({ range, text: match[0] });
          }
          const whole = document.createRange();
          whole.selectNodeContents(node);
          run = { node, parent, data: node.data, words, whole, font: '', upper: false, ascent: 0, size: 0 };
          runCache.set(node, run);
        }
        if (run.font !== font) {
          pageContext.font = font;
          run.ascent = pageContext.measureText('Hg').fontBoundingBoxAscent || parseFloat(style.fontSize) * 0.8;
          run.font = font;
        }
        run.upper = style.textTransform === 'uppercase';
        run.size = size;
        next.push(run);
      }
      runs = next;
      collected = true;
    };

    // Store one bounded document mask. Rebuilding a viewport band mid-scroll
    // required layout reads and a synchronous canvas upload on the hot path.
    const renderPageMask = () => {
      if (!collected) collectElements();
      const viewWidth = viewW();
      pageHeight = Math.max(viewH(), document.documentElement.scrollHeight);
      const scale = Math.min(0.32, 4096 / pageHeight, 640 / viewWidth);
      const width = Math.max(1, Math.round(viewWidth * scale));
      const height = Math.max(1, Math.round(pageHeight * scale));
      if (pageCanvas.width !== width || pageCanvas.height !== height) {
        pageCanvas.width = width;
        pageCanvas.height = height;
      }
      const ctx = pageContext;
      const offsetY = window.scrollY;
      const visible = (rect: DOMRect) => rect.width >= 1 && rect.height >= 1 && rect.right > 0 && rect.left < viewWidth;

      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, width, height);
      ctx.fillStyle = '#fff';
      ctx.strokeStyle = '#fff';
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';

      boxes.forEach(({ element, radius }) => {
        const rect = element.getBoundingClientRect();
        if (visible(rect)) roundedRect(ctx, rect.left * scale, (rect.top + offsetY) * scale, rect.width * scale, rect.height * scale, radius * scale);
      });

      icons.forEach(({ element, viewBox, paths }) => {
        const rect = element.getBoundingClientRect();
        if (!visible(rect)) return;
        const [vx, vy, vw, vh] = viewBox;
        const kx = (rect.width / vw) * scale;
        const ky = (rect.height / vh) * scale;
        ctx.setTransform(kx, 0, 0, ky, rect.left * scale - vx * kx, (rect.top + offsetY) * scale - vy * ky);
        paths.forEach(({ path, fill, stroke, lineWidth }) => {
          if (fill) ctx.fill(path);
          if (stroke) { ctx.lineWidth = lineWidth; ctx.stroke(path); }
        });
      });
      ctx.setTransform(1, 0, 0, 1, 0, 0);

      ctx.textBaseline = 'alphabetic';
      runs.forEach((run) => {
        if (run.size < GLYPH_MIN_FONT_PX) {
          // Small text: one smooth capsule per line avoids the grainy look
          // tiny glyph shapes give the smoke.
          ctx.setTransform(1, 0, 0, 1, 0, 0);
          Array.from(run.whole.getClientRects()).forEach((rect) => {
            if (!visible(rect)) return;
            const top = rect.top + rect.height * 0.2;
            const h = rect.height * 0.62;
            roundedRect(ctx, (rect.left - 2) * scale, (top + offsetY) * scale, (rect.width + 4) * scale, h * scale, (h / 2) * scale);
          });
          return;
        }
        ctx.font = run.font;
        run.words.forEach(({ range, text }) => {
          const rect = range.getBoundingClientRect();
          if (!visible(rect)) return;
          const label = run.upper ? text.toUpperCase() : text;
          const measured = ctx.measureText(label).width || 1;
          // Stretch to the laid-out width so letter-spacing and kerning line up.
          ctx.setTransform((rect.width / measured) * scale, 0, 0, scale, rect.left * scale, (rect.top + offsetY + run.ascent) * scale);
          ctx.fillText(label, 0, 0);
        });
      });
      ctx.setTransform(1, 0, 0, 1, 0, 0);

      uploadMask(pageTexture, pageCanvas);
      solidsDirty = true;
      pageDirty = false;
    };

    /** Fixed/sticky panels: cheap to measure; re-upload only when they move. */
    const updateFixed = () => {
      const rects = fixedBoxes.map(({ element }) => element.getBoundingClientRect());
      const signature = rects.map((r) => `${r.left | 0},${r.top | 0},${r.width | 0},${r.height | 0}`).join(';') + `|${viewW()}x${viewH()}`;
      if (signature === fixedSignature) return;
      fixedSignature = signature;
      const scale = 0.25;
      const width = Math.max(1, Math.round(viewW() * scale));
      const height = Math.max(1, Math.round(viewH() * scale));
      if (fixedCanvas.width !== width || fixedCanvas.height !== height) {
        fixedCanvas.width = width;
        fixedCanvas.height = height;
      }
      fixedContext.clearRect(0, 0, width, height);
      fixedContext.fillStyle = '#fff';
      rects.forEach((rect, index) => {
        if (rect.width < 1 || rect.height < 1) return;
        roundedRect(fixedContext, rect.left * scale, rect.top * scale, rect.width * scale, rect.height * scale, fixedBoxes[index].radius * scale);
      });
      uploadMask(fixedTexture, fixedCanvas);
      solidsDirty = true;
    };

    // ---- Sizing --------------------------------------------------------------
    const resizeCanvas = () => {
      const scale = Math.min(touchDevice ? 0.78 : 1, Math.sqrt(QUALITY[quality].screen / (viewW() * viewH())));
      canvas.width = Math.max(1, Math.round(viewW() * scale));
      canvas.height = Math.max(1, Math.round(viewH() * scale));
    };

    const initTargets = (keepState = false) => {
      const previous = keepState && seeded ? { dye: dye.read, velocity: velocity.read } : null;
      disposeTargets(!!previous);
      const sim = resolution(QUALITY[quality].sim);
      const dyeScale = Math.min(1, Math.sqrt(QUALITY[quality].dye / (canvas.width * canvas.height)));
      const dyeRes = resolution(Math.min(canvas.width, canvas.height) * dyeScale);
      sourceA = createSource(dyeRes.w, dyeRes.h);
      sourceB = createSource(dyeRes.w, dyeRes.h);
      sourceTime = -Infinity;
      sourceEnd = -Infinity;
      lastSolve = null;
      dye = createDoubleFBO(dyeRes.w, dyeRes.h, gl.RGBA16F, gl.RGBA, gl.LINEAR);
      const blurTarget = (divisor: number) => createFBO(
        Math.ceil(dyeRes.w / divisor), Math.ceil(dyeRes.h / divisor), gl.RGBA16F, gl.RGBA, gl.LINEAR,
      );
      nearField = blurTarget(4);
      haze = blurTarget(16);
      predicted = createFBO(dyeRes.w, dyeRes.h, gl.RGBA16F, gl.RGBA, gl.LINEAR);
      velocity = createDoubleFBO(sim.w, sim.h, gl.RG16F, gl.RG, gl.LINEAR);
      // If adaptive quality changes mid-stroke, preserve the wake and convert
      // velocity from old cells/second to new cells/second.
      if (previous) {
        copy(previous.dye, dye.read, 1);
        copy(previous.velocity, velocity.read, velocity.width / previous.velocity.width);
        deleteFBO(previous.dye);
        deleteFBO(previous.velocity);
      }
      seeded = !!previous;
      curl = createFBO(sim.w, sim.h, gl.R16F, gl.RED, gl.LINEAR);
      solidCells = createFBO(sim.w, sim.h, gl.RG16F, gl.RG, gl.LINEAR);
      pressure = createDoubleFBO(sim.w, sim.h, gl.RGBA16F, gl.RGBA, gl.NEAREST);
      solidsDirty = true;
    };

    // ---- GL helpers ----------------------------------------------------------
    const use = (name: ProgramName) => {
      const program = programs[name];
      gl.useProgram(program.program);
      return program.uniforms;
    };
    const blit = (target: FBO | null) => {
      if (target) {
        gl.viewport(0, 0, target.width, target.height);
        gl.bindFramebuffer(gl.FRAMEBUFFER, target.fbo);
      } else {
        gl.viewport(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight);
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      }
      gl.drawElements(gl.TRIANGLES, 6, gl.UNSIGNED_SHORT, 0);
    };
    const bind = (unit: number, texture: WebGLTexture) => {
      gl.activeTexture(gl.TEXTURE0 + unit);
      gl.bindTexture(gl.TEXTURE_2D, texture);
      return unit;
    };

    const scrollVelocity = { x: 0, y: 0 };
    // Touch browsers scroll on a separate thread, so an obstacle map always
    // trails the content while scrolling. On touch devices the smoke simply
    // has no obstacles: it follows the finger anywhere, glass included, and
    // the obstacle maps are never built.
    const obstacleStrength = touchDevice ? 0 : 1;
    const maskTransform = { a: 1, b: 0 };
    const bindObstacles = (u: Uniforms) => {
      gl.uniform1i(u.uObstacle, bind(6, pageTexture));
      gl.uniform1i(u.uFixed, bind(7, fixedTexture));
      gl.uniform2f(u.maskTransform, maskTransform.a, maskTransform.b);
      gl.uniform2f(u.scrollVelocity, scrollVelocity.x, scrollVelocity.y);
      gl.uniform1f(u.obstacleStrength, obstacleStrength);
    };

    // ---- Simulation ----------------------------------------------------------
    const copy = (source: FBO, target: FBO, factor: number) => {
      const u = use('copy');
      gl.uniform1i(u.uTexture, bind(0, source.texture));
      gl.uniform1f(u.value, factor);
      blit(target);
    };

    const blur = (source: FBO, target: FBO) => {
      const u = use('blur');
      gl.uniform1i(u.uTexture, bind(0, source.texture));
      gl.uniform2f(u.texelSize, source.texelX, source.texelY);
      blit(target);
    };

    const stir = (x: number, y: number, dx: number, dy: number, dt: number, tap = false) => {
      const size = Math.min(velocity.width, velocity.height);
      // Express input in cells/sec, independent of the simulation resolution.
      const speed = Math.hypot(dx * velocity.width, dy * velocity.height) / dt;
      // Retain a response to slow strokes, but cap fast flicks.
      const gain = 1.55 + 1.6 * Math.exp(-4 * speed / size);
      const force = Math.min(gain, (size * 2.2) / Math.max(speed, 1)) / dt;
      const u = use('stir');
      gl.uniform1i(u.uVelocity, bind(0, velocity.read.texture));
      gl.uniform2f(u.point, x, y);
      gl.uniform2f(u.path, dx, dy);
      gl.uniform2f(u.impulse, dx * velocity.width * force, dy * velocity.height * force);
      gl.uniform1f(u.drag, tap ? 0 : 1 - Math.exp(-dt * 38));
      gl.uniform1f(u.spin, tap ? size * 1.6 : 0);
      gl.uniform1f(u.radius, size * (tap ? 0.093 : 0.063));
      blit(velocity.write);
      velocity.swap();
    };

    const advect = (source: FBO, target: FBO, dt: number, dissipation: number) => {
      const u = use('advection');
      gl.uniform2f(u.texelSize, velocity.texelX, velocity.texelY);
      gl.uniform1i(u.uVelocity, bind(0, velocity.read.texture));
      gl.uniform1i(u.uSource, bind(1, source.texture));
      gl.uniform1f(u.dt, dt);
      gl.uniform1f(u.dissipation, dissipation);
      blit(target);
    };

    const updateSolids = () => {
      if (!solidsDirty || touchDevice) return;
      const mask = use('solidMask');
      gl.uniform2f(mask.texelSize, velocity.texelX, velocity.texelY);
      bindObstacles(mask);
      blit(solidCells);
      solidsDirty = false;
    };

    const step = (now: number, frameDt: number, scrolling: boolean, settling: boolean) => {
      updateSolids();
      if (settling) {
        // With no new forces, carry the remaining currents forward with drag.
        // A new stroke will project the current velocity with fresh pressure.
        advect(velocity.read, velocity.write, frameDt, 2.8);
        velocity.swap();
        lastSolve = null;
        return;
      }

      // Scroll events and dye still update every frame. Only the velocity
      // solve runs less often, with the time since its previous update.
      if (scrolling && lastSolve !== null && now - lastSolve + FRAME_TOLERANCE_MS < SCROLL_SOLVE_MS) return;
      const pressureDecay = lastSolve === null ? 0 : PRESSURE_DECAY;
      const dt = lastSolve === null ? frameDt : Math.min((now - lastSolve) / 1000, 1 / 30);
      lastSolve = now;
      const tx = velocity.texelX;
      const ty = velocity.texelY;
      advect(velocity.read, velocity.write, dt, VELOCITY_DISSIPATION);
      velocity.swap();

      let u = use('curl');
      gl.uniform2f(u.texelSize, tx, ty);
      gl.uniform1i(u.uVelocity, bind(0, velocity.read.texture));
      blit(curl);

      u = use('vorticity');
      gl.uniform2f(u.texelSize, tx, ty);
      gl.uniform1i(u.uVelocity, bind(0, velocity.read.texture));
      gl.uniform1i(u.uCurl, bind(1, curl.texture));
      gl.uniform1f(u.curl, CURL);
      gl.uniform1f(u.dt, dt);
      blit(velocity.write);
      velocity.swap();

      u = use('divergence');
      gl.uniform2f(u.texelSize, tx, ty);
      gl.uniform1i(u.uVelocity, bind(0, velocity.read.texture));
      gl.uniform1i(u.uPressure, bind(1, pressure.read.texture));
      gl.uniform1f(u.decay, pressureDecay);
      gl.uniform1i(u.uSolid, bind(2, solidCells.texture));
      bindObstacles(u);
      blit(pressure.write);
      pressure.swap();

      u = use('pressure');
      gl.uniform2f(u.texelSize, tx, ty);
      gl.uniform1i(u.uPressure, 1);
      for (let i = 0; i < QUALITY[quality].pressurePasses; i += 1) {
        bind(1, pressure.read.texture);
        blit(pressure.write);
        pressure.swap();
      }

      u = use('gradient');
      gl.uniform2f(u.texelSize, tx, ty);
      gl.uniform1i(u.uPressure, bind(0, pressure.read.texture));
      gl.uniform1i(u.uVelocity, bind(1, velocity.read.texture));
      bindObstacles(u);
      blit(velocity.write);
      velocity.swap();
    };

    // The emitter drifts slowly. Interpolate two samples of its motion.
    const drawSource = (target: Source, time: number) => {
      const u = use('source');
      gl.uniform2f(u.sceneY, SOURCE_SPAN, SOURCE_TOP);
      gl.uniform1f(u.compact, Math.min(1, Math.max(0, (1050 - viewW()) / 360)));
      gl.uniform1f(u.time, (time - start) / 1000);
      blit(target);
    };
    const updateSource = (now: number) => {
      if (now >= sourceEnd + SOURCE_INTERVAL_MS) {
        // After sleep, the first frame needs only A. Compute B on the next
        // frame so waking on scroll never runs the expensive shader twice.
        sourceTime = now;
        sourceEnd = now;
        drawSource(sourceA, now);
        return 0;
      }
      if (now >= sourceEnd) {
        if (sourceEnd > sourceTime) [sourceA, sourceB] = [sourceB, sourceA];
        sourceTime = sourceEnd;
        sourceEnd += SOURCE_INTERVAL_MS;
        drawSource(sourceB, sourceEnd);
      }
      return (now - sourceTime) / SOURCE_INTERVAL_MS;
    };

    const measureIntro = () => {
      const box = document.querySelector('.hero__inner')?.getBoundingClientRect();
      return box && { top: box.top + window.scrollY, height: box.height };
    };
    let hero = measureIntro();
    const render = (dt: number, scrolling: boolean, relax: number) => {
      // Only detailed, active strokes need the extra dye prediction pass.
      const correct = seeded && dt > 0 && !scrolling && !relax;
      if (correct) advect(dye.read, predicted, dt, 0);
      // Gradually fit the same field to the viewport as the intro scrolls away.
      const height = viewH();
      const cover = hero?.height ? Math.max(0, Math.min(1, 1 - lastScrollY / hero.height)) : 0;
      const scale = 1.76 / (height + ((hero?.height ?? height) - height) * cover);
      const top = hero ? (hero.top - lastScrollY) * cover : 0;
      const phase = updateSource(performance.now());
      const paint = use(dt ? 'dye' : 'rest');
      gl.uniform2f(paint.sceneY, height * scale / SOURCE_SPAN, (0.88 - SOURCE_BOTTOM + top * scale) / SOURCE_SPAN);
      gl.uniform1f(paint.phase, phase);
      gl.uniform1i(paint.sourceA, bind(5, sourceA.texture));
      gl.uniform1i(paint.sourceB, bind(6, sourceB.texture));
      if (!dt) {
        if (seeded) {
          // Old eddies must not restart when the next gesture wakes the page.
          gl.bindFramebuffer(gl.FRAMEBUFFER, velocity.read.fbo);
          gl.clear(gl.COLOR_BUFFER_BIT);
          lastSolve = null;
        }
        seeded = false;
        gl.uniform1f(paint.cover, cover);
        blit(null);
        return;
      }
      gl.uniform1i(paint.pigmentA, bind(7, sourceA.pigment));
      gl.uniform1i(paint.pigmentB, bind(8, sourceB.pigment));
      gl.uniform1f(paint.dt, seeded ? dt : 0);
      gl.uniform1i(paint.correct, correct ? 1 : 0);
      gl.uniform1f(paint.relax, relax);
      gl.uniform2f(paint.texelSize, velocity.texelX, velocity.texelY);
      gl.uniform1i(paint.uDye, bind(0, dye.read.texture));
      gl.uniform1i(paint.uPredicted, bind(1, predicted.texture));
      gl.uniform1i(paint.uVelocity, bind(2, velocity.read.texture));
      gl.uniform1i(paint.uCurl, bind(3, curl.texture));
      gl.uniform1i(paint.uSolid, bind(4, solidCells.texture));
      blit(dye.write);
      dye.swap();
      seeded = true;

      blur(dye.read, nearField);
      blur(nearField, haze);
      const u = use('display');
      gl.uniform1i(u.uDye, bind(0, dye.read.texture));
      gl.uniform1i(u.uNear, bind(1, nearField.texture));
      gl.uniform1i(u.uHaze, bind(2, haze.texture));
      gl.uniform1f(u.cover, cover);
      gl.uniform1i(u.uSolid, bind(3, solidCells.texture));
      gl.uniform1f(u.obstacleStrength, obstacleStrength);
      blit(null);
    };

    // ---- Input --------------------------------------------------------------
    const start = performance.now();
    const pointer = { x: 0, y: 0, dx: 0, dy: 0, seen: false };
    let lastActivity = -Infinity;
    const taps: Array<readonly [number, number]> = [];
    const toUv = (clientX: number, clientY: number) => [clientX / viewW(), 1 - clientY / viewH()] as const;

    const moveTo = (clientX: number, clientY: number) => {
      const [x, y] = toUv(clientX, clientY);
      if (pointer.seen && pointer.x === x && pointer.y === y) return;
      wake();
      if (!pointer.seen) {
        pointer.dx = 0;
        pointer.dy = 0;
        pointer.x = x;
        pointer.y = y;
        pointer.seen = true;
        return;
      }
      pointer.dx += x - pointer.x;
      pointer.dy += y - pointer.y;
      pointer.x = x;
      pointer.y = y;
    };
    const onPointerMove = (event: PointerEvent) => {
      if (!running || event.pointerType === 'touch') return;
      moveTo(event.clientX, event.clientY);
    };
    const onPointerOut = (event: PointerEvent) => {
      // Re-entering the page starts a new stroke.
      if (!event.relatedTarget && event.pointerType !== 'touch') pointer.seen = false;
    };
    const burst = (clientX: number, clientY: number) => {
      wake();
      taps.push(toUv(clientX, clientY));
    };
    const onPointerDown = (event: PointerEvent) => {
      // Touches start scrolls, so they only burst on a tap (see onTouchEnd).
      if (!running || event.pointerType === 'touch') return;
      burst(event.clientX, event.clientY);
    };

    // Touch: touchmove keeps firing while the finger scrolls the page (pointer
    // events are cancelled once scrolling starts), so swiping stirs the smoke.
    let touchStart = { x: 0, y: 0, time: 0 };
    const onTouchStart = (event: TouchEvent) => {
      const touch = event.touches[0];
      if (!running || !touch) return;
      pointer.seen = false;
      touchStart = { x: touch.clientX, y: touch.clientY, time: performance.now() };
      moveTo(touch.clientX, touch.clientY);
    };
    const onTouchMove = (event: TouchEvent) => {
      const touch = event.touches[0];
      if (!running || !touch) return;
      moveTo(touch.clientX, touch.clientY);
    };
    const onTouchEnd = (event: TouchEvent) => {
      const touch = event.changedTouches[0];
      pointer.seen = false;
      if (!running || !touch || event.type === 'touchcancel') return;
      const moved = Math.hypot(touch.clientX - touchStart.x, touch.clientY - touchStart.y);
      if (moved < 10 && performance.now() - touchStart.time < 350) burst(touch.clientX, touch.clientY);
    };

    // ---- Loop ----------------------------------------------------------------
    let frame = 0;
    let running = false;
    let lastStep = performance.now();
    let lastTarget = 0;
    let lastScrollY = window.scrollY;
    let lastScrollAt = -Infinity;

    // Look for sustained missed frames. A single slow image load shouldn't
    // permanently lower detail. Keep the current fluid when resizing the grid.
    let slowFrames = 0;
    const adapt = (frameMs: number) => {
      if (quality >= QUALITY.length - 1) return;
      // At 72–75 Hz, two refreshes (up to 28 ms) are sometimes expected.
      slowFrames = Math.max(0, slowFrames + (frameMs > 28 ? 1 : -0.25));
      if (slowFrames >= 5) {
        slowFrames = 0;
        quality += 1;
        resizeCanvas();
        initTargets(true);
      }
    };

    const schedule = () => {
      if (running && !frame) frame = window.requestAnimationFrame(loop);
    };
    const wake = () => {
      if (!running) return;
      lastActivity = performance.now();
      schedule();
    };
    const loop = (now: number) => {
      frame = 0;
      const scrollY = window.scrollY;
      const scrolled = scrollY - lastScrollY;
      const age = now - lastActivity;
      const idle = age > IDLE_AFTER_MS;
      const elapsed = now - lastStep;
      const introVisible = hero && scrollY < hero.height;
      if (!idle || (introVisible && document.hasFocus())) schedule();
      // Keep presenting at the active cadence through the entire fade.
      const interval = idle && !seeded ? IDLE_FRAME_MS : ACTIVE_FRAME_MS;
      // Keep the cadence anchored to the target time. A slightly early vsync
      // should not turn a 16 ms frame into a 33 ms gap, including on wake-up.
      const target = lastTarget + interval;
      if (frame && now + FRAME_TOLERANCE_MS < target) return;
      lastTarget = now - target >= interval ? now : target;
      lastStep = now;
      if (!idle && seeded && elapsed < 250) adapt(elapsed);
      const dt = Math.min(Math.max(1, elapsed) / 1000, 1 / 30);

      lastScrollY = scrollY;
      const viewHeight = viewH();
      if (!touchDevice) {
        if (pageDirty) renderPageMask();
        if (scrolled || !fixedSignature) {
          updateFixed();
          solidsDirty = true;
        }
        maskTransform.a = -viewHeight / pageHeight;
        maskTransform.b = (scrollY + viewHeight) / pageHeight;
      }
      // Scrolling moves the solids through the smoke, so they push it along.
      const scrollSpeed = Math.max(-0.65, Math.min(0.65, scrolled / (viewHeight * dt)));
      scrollVelocity.y += (scrollSpeed * velocity.height - scrollVelocity.y) * 0.5;

      // Wheel events can be further apart than display frames. Stay on the
      // same transport method through the gaps, including direction changes.
      if (scrolled) lastScrollAt = now;
      const scrolling = now - lastScrollAt < SCROLL_GRACE_MS;
      // Release a fraction of the remaining dye each frame. Finishing on the
      // live source avoids snapping back even after two large waves meet.
      const settling = !idle && age > SETTLE_AFTER_MS && !scrolling;
      const relax = settling ? elapsed / (IDLE_AFTER_MS - age + elapsed) : 0;
      if (!idle) {
        if (!touchDevice && pointer.seen && Math.abs(scrolled) > 1) {
          stir(pointer.x, pointer.y, 0, scrollSpeed * dt * 0.5, dt);
        }
        for (const [x, y] of taps) stir(x, y, 0, 0, dt, true);
        taps.length = 0;
        if (pointer.dx || pointer.dy) {
          stir(pointer.x, pointer.y, pointer.dx, pointer.dy, dt);
          pointer.dx = 0;
          pointer.dy = 0;
        }
        step(now, dt, scrolling, settling);
      }
      render(idle ? 0 : dt, scrolling, relax);
    };

    const startLoop = () => {
      if (running || document.hidden || reducedMotion.matches || gl.isContextLost()) return;
      canvas.dataset.live = '';
      running = true;
      lastStep = performance.now();
      lastTarget = 0;
      lastScrollY = window.scrollY;
      schedule();
    };
    const stopLoop = () => {
      running = false;
      window.cancelAnimationFrame(frame);
      frame = 0;
    };

    // ---- Invalidation --------------------------------------------------------
    const invalidate = () => {
      hero = measureIntro();
      collected = false;
      pageDirty = true;
      fixedSignature = '';
      schedule();
    };
    let invalidateTimer = 0;
    const invalidateSoon = () => {
      window.clearTimeout(invalidateTimer);
      invalidateTimer = window.setTimeout(invalidate, 120);
    };
    // DOM changes (route changes, gallery, menus) and layout changes (images
    // loading, responsive text) are the only times the obstacle map needs redrawing.
    const mutations = new MutationObserver(invalidateSoon);
    mutations.observe(document.body, { childList: true, subtree: true });
    const layout = typeof ResizeObserver === 'function' ? new ResizeObserver(invalidateSoon) : null;
    layout?.observe(document.body);

    const onFontsLoaded = () => {
      runCacheReset();
      invalidate();
    };
    const runCacheReset = () => runs.forEach((run) => { run.font = ''; });
    document.fonts?.addEventListener?.('loadingdone', onFontsLoaded);
    document.fonts?.ready.then(onFontsLoaded).catch(() => undefined);

    let resizeTimer = 0;
    let lastWidth = viewW();
    let lastHeight = viewH();
    let lastRatio = window.devicePixelRatio;
    const onResize = () => {
      window.clearTimeout(resizeTimer);
      resizeTimer = window.setTimeout(() => {
        // The canvas box only changes on real resizes/rotations, not when
        // mobile toolbars slide in and out.
        if (viewW() === lastWidth && viewH() === lastHeight && window.devicePixelRatio === lastRatio) return;
        lastWidth = viewW();
        lastHeight = viewH();
        lastRatio = window.devicePixelRatio;
        quality = startingQuality();
        slowFrames = 0;
        resizeCanvas();
        initTargets();
        invalidate();
      }, 150);
    };
    // A browser can reclaim a backgrounded tab's WebGL context, especially on
    // phones. Show the still image until all GPU resources are rebuilt.
    const onContextLost = (event: Event) => {
      event.preventDefault();
      delete canvas.dataset.live;
      stopLoop();
    };
    const onVisibility = () => (document.hidden ? stopLoop() : startLoop());
    const onMotionChange = () => {
      if (reducedMotion.matches) {
        delete canvas.dataset.live;
        stopLoop();
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        gl.clearColor(0, 0, 0, 0);
        gl.clear(gl.COLOR_BUFFER_BIT);
      } else {
        startLoop();
      }
    };

    resizeCanvas();
    initTargets();
    startLoop();

    window.addEventListener('scroll', wake, { passive: true });
    window.addEventListener('pointermove', onPointerMove, { passive: true });
    window.addEventListener('pointerout', onPointerOut);
    window.addEventListener('pointerdown', onPointerDown, { passive: true });
    window.addEventListener('touchstart', onTouchStart, { passive: true });
    window.addEventListener('touchmove', onTouchMove, { passive: true });
    window.addEventListener('touchend', onTouchEnd, { passive: true });
    window.addEventListener('touchcancel', onTouchEnd, { passive: true });
    window.addEventListener('resize', onResize);
    window.addEventListener('focus', schedule);
    document.addEventListener('visibilitychange', onVisibility);
    reducedMotion.addEventListener?.('change', onMotionChange);
    canvas.addEventListener('webglcontextlost', onContextLost);
    canvas.addEventListener('webglcontextrestored', restart);

    return () => {
      stopLoop();
      window.clearTimeout(resizeTimer);
      window.clearTimeout(invalidateTimer);
      mutations.disconnect();
      layout?.disconnect();
      document.fonts?.removeEventListener?.('loadingdone', onFontsLoaded);
      window.removeEventListener('scroll', wake);
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerout', onPointerOut);
      window.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('touchstart', onTouchStart);
      window.removeEventListener('touchmove', onTouchMove);
      window.removeEventListener('touchend', onTouchEnd);
      window.removeEventListener('touchcancel', onTouchEnd);
      window.removeEventListener('resize', onResize);
      window.removeEventListener('focus', schedule);
      document.removeEventListener('visibilitychange', onVisibility);
      reducedMotion.removeEventListener?.('change', onMotionChange);
      canvas.removeEventListener('webglcontextlost', onContextLost);
      canvas.removeEventListener('webglcontextrestored', restart);
      disposeTargets();
      gl.deleteTexture(pageTexture);
      gl.deleteTexture(fixedTexture);
      gl.deleteBuffer(vertices);
      gl.deleteBuffer(indices);
      gl.useProgram(null);
      Object.values(programs).forEach(({ program }) => gl.deleteProgram(program));
    };
  }, [generation]);

  return <canvas ref={canvasRef} className={`fluid-smoke ${visible ? '' : 'is-hidden'}`} aria-hidden="true" />;
};

export default FluidSmoke;
