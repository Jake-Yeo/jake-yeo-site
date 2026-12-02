import { useEffect, useRef } from 'react';

/**
 * Full-viewport WebGL2 fluid simulation (stable fluids) behind the page.
 *
 * - The pointer stirs coloured smoke whose hue slowly cycles; clicks burst.
 * - Everything on the page is solid: glass panels, images, buttons and pills
 *   as rounded shapes, text glyph by glyph, icons by their SVG paths. Smoke
 *   flows around them, and glows softly into them like frosted glass.
 * - Scrolling moves the solids through the smoke, pushing it along.
 *
 * Performance notes:
 * - Obstacles are rasterised once into a "page band" texture (three viewports
 *   tall, in document space); scrolling only shifts a uniform. The band is
 *   redrawn when you scroll out of it or the DOM/layout changes.
 * - Fixed/sticky panels (rail, menus, sticky sub-nav) live in a small separate
 *   viewport-space texture, re-uploaded only when their boxes change.
 * - The sim renders at a fraction of screen resolution, caps at ~60fps on
 *   high-refresh screens, drops to ~30fps when idle, pauses in hidden tabs,
 *   and steps quality down automatically if frames run slow.
 *
 * Skips itself without WebGL2 float targets, under prefers-reduced-motion,
 * and in test environments.
 */

const QUALITY = [
  { sim: 128, dye: 640, scale: 1, mask: 0.5 },
  { sim: 104, dye: 512, scale: 0.7, mask: 0.45 },
  { sim: 88, dye: 384, scale: 0.5, mask: 0.38 },
];
const GLYPH_MIN_FONT_PX = 20; // smaller text collides as smooth word-shaped capsules
const HIGHLIGHT_STRENGTH = 2.6;
const PRESSURE_ITERATIONS = 12;
const PRESSURE_DECAY = 0.8;
const CURL = 10; // low: high vorticity creates speckly micro-eddies
const VELOCITY_DISSIPATION = 0.4;
const DENSITY_DISSIPATION = 1.6;
const SPLAT_RADIUS = 0.22;
const SPLAT_FORCE = 5200;
const COLOR_INTENSITY = 0.14;
// Bioluminescent palette: hue drifts between teal (0.47), cyan and deep blue (0.62).
const HUE_CENTER = 0.545;
const HUE_SWING = 0.075;
const HUE_DRIFT_SPEED = 0.22; // radians per second of the slow drift
const BLOOM = 0.9; // soft halo around bright smoke
const AGITATION_GLOW = 1.4; // extra brightness where the smoke is moving fast
const SPARKLE = 1; // glinting specks where the water is disturbed
const ACTIVE_FRAME_MS = 15.5; // ~60fps cap on 120Hz screens
const IDLE_FRAME_MS = 32; // ~30fps once nothing has happened for a while
const IDLE_AFTER_MS = 10000;

const FIXED_SELECTOR = '.site-rail, .nav__mobilebar, .nav__mobile, .story-subnav, .gallery__panel, .bg-toggle';
const GLASS_SELECTOR = '.card, .hero__portrait-notes p';
const SOLID_SELECTOR = '.btn, .chip, .hero__status, .hero__scroll, .nav__toggle, .hero__portrait-frame, .project__cover, img';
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
out vec4 fragColor;
`;

// uObstacle: page band (scrolls with the document, mapped via maskTransform).
// uFixed: viewport-space fixed/sticky panels (do not move with scroll).
const obstacleFns = `
uniform sampler2D uObstacle; uniform sampler2D uFixed; uniform vec2 maskTransform; uniform vec2 scrollVelocity;
// 0..1: page obstacles fade out while a touch device is scrolling (see loop).
uniform float obstacleStrength;
// Masks are uploaded unflipped (row 0 = top of the page), and flipped here:
// Safari can ignore UNPACK_FLIP_Y_WEBGL for canvas uploads, which mirrored
// every hitbox on iOS.
vec2 fixedUv(vec2 uv) { return vec2(uv.x, 1.0 - uv.y); }
float fixedAt(vec2 uv) { return textureLod(uFixed, fixedUv(uv), 0.0).r; }
vec2 pageUv(vec2 uv) { return vec2(uv.x, uv.y * maskTransform.x + maskTransform.y); }
float obstacle(vec2 uv) { return max(textureLod(uObstacle, pageUv(uv), 0.0).r * obstacleStrength, fixedAt(uv)); }
// Blurred obstacle field from the masks' mipmaps: smooth, alias-free halos.
float obstacleSoft(vec2 uv, float lod) {
  return max(textureLod(uObstacle, pageUv(uv), lod).r * obstacleStrength, textureLod(uFixed, fixedUv(uv), max(lod - 1.0, 0.0)).r);
}
float solid(vec2 uv) { return step(0.5, obstacle(uv)); }
vec2 solidVelocity(vec2 uv) { return fixedAt(uv) > 0.5 ? vec2(0.0) : scrollVelocity; }
`;

const shaders = {
  splat: `${header}
uniform sampler2D uTarget; uniform float aspectRatio; uniform vec3 color; uniform vec2 point; uniform float radius;
void main() {
  vec2 p = vUv - point;
  p.x *= aspectRatio;
  fragColor = vec4(textureLod(uTarget, vUv, 0.0).xyz + exp(-dot(p, p) / radius) * color, 1.0);
}`,
  advection: `${header}
uniform sampler2D uVelocity; uniform sampler2D uSource; uniform vec2 texelSize; uniform float dt; uniform float dissipation;
void main() {
  vec2 coord = vUv - dt * texture(uVelocity, vUv).xy * texelSize;
  fragColor = textureLod(uSource, coord, 0.0) / (1.0 + dissipation * dt);
}`,
  divergence: `${header}${obstacleFns}
uniform sampler2D uVelocity; uniform sampler2D uSolid;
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
  fragColor = vec4(0.5 * (R - L + T - B), 0.0, 0.0, 1.0);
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
  // Solid cells are baked into a mask once per step, so the pressure loop
  // reads one texture instead of re-deriving obstacles every iteration.
  solidMask: `${header}${obstacleFns}
uniform vec2 texelSize;
void main() {
  // 3x3 average at sim scale, then a soft threshold: smooth boundaries
  // instead of hard stair-stepped cells.
  float sum = 0.0;
  for (int x = -1; x <= 1; x++) {
    for (int y = -1; y <= 1; y++) sum += obstacle(vUv + vec2(float(x), float(y)) * texelSize * 0.75);
  }
  fragColor = vec4(smoothstep(0.3, 0.7, sum / 9.0), 0.0, 0.0, 1.0);
}`,
  pressure: `${header}
uniform sampler2D uPressure; uniform sampler2D uDivergence; uniform sampler2D uSolid;
void main() {
  float C = texture(uPressure, vUv).x;
  float L = texture(uSolid, vL).x > 0.5 ? C : texture(uPressure, vL).x;
  float R = texture(uSolid, vR).x > 0.5 ? C : texture(uPressure, vR).x;
  float T = texture(uSolid, vT).x > 0.5 ? C : texture(uPressure, vT).x;
  float B = texture(uSolid, vB).x > 0.5 ? C : texture(uPressure, vB).x;
  fragColor = vec4((L + R + B + T - texture(uDivergence, vUv).x) * 0.25, 0.0, 0.0, 1.0);
}`,
  gradient: `${header}${obstacleFns}
uniform sampler2D uPressure; uniform sampler2D uVelocity; uniform sampler2D uSolid;
void main() {
  float C = texture(uPressure, vUv).x;
  float L = texture(uSolid, vL).x > 0.5 ? C : texture(uPressure, vL).x;
  float R = texture(uSolid, vR).x > 0.5 ? C : texture(uPressure, vR).x;
  float T = texture(uSolid, vT).x > 0.5 ? C : texture(uPressure, vT).x;
  float B = texture(uSolid, vB).x > 0.5 ? C : texture(uPressure, vB).x;
  vec2 velocity = texture(uVelocity, vUv).xy - vec2(R - L, T - B);
  fragColor = vec4(mix(velocity, solidVelocity(vUv), texture(uSolid, vUv).x), 0.0, 1.0);
}`,
  maskVelocity: `${header}${obstacleFns}
uniform sampler2D uVelocity; uniform sampler2D uSolid;
void main() {
  fragColor = vec4(mix(texture(uVelocity, vUv).xy, solidVelocity(vUv), texture(uSolid, vUv).x), 0.0, 1.0);
}`,
  maskDye: `${header}${obstacleFns}
uniform sampler2D uSource; uniform float fade;
void main() {
  // Smoke inside a solid thins out, so it reads as stopping at the edge.
  fragColor = textureLod(uSource, vUv, 0.0) * (1.0 - fade * smoothstep(0.35, 0.9, obstacle(vUv)));
}`,
  clear: `${header}
uniform sampler2D uTexture; uniform float value;
void main() { fragColor = value * texture(uTexture, vUv); }`,
  display: `${header}${obstacleFns}
uniform sampler2D uTexture; uniform sampler2D uVelocity; uniform vec2 dyeTexel; uniform vec2 haloStep;
uniform float highlight; uniform float bloom; uniform float agitationGlow; uniform float sparkle; uniform float time;
vec3 dyeAt(vec2 uv, float lod) { return textureLod(uTexture, uv, lod).rgb; }
float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
void main() {
  // Smoke, lightly filtered to smooth fine mottling.
  vec2 o = dyeTexel * 1.25;
  vec3 c = (dyeAt(vUv, 0.0) * 4.0
    + dyeAt(vUv + vec2(o.x, o.y), 0.0) + dyeAt(vUv + vec2(-o.x, o.y), 0.0)
    + dyeAt(vUv + vec2(o.x, -o.y), 0.0) + dyeAt(vUv + vec2(-o.x, -o.y), 0.0)) / 8.0;

  // Bioluminescence: like plankton, the water lights up where it is disturbed.
  float speed = length(textureLod(uVelocity, vUv, 0.0).xy);
  float agitation = smoothstep(4.0, 140.0, speed);
  c *= 1.0 + agitation * agitationGlow;
  c += (dyeAt(vUv, 2.5) * 0.55 + dyeAt(vUv, 4.5) * 0.45) * bloom;

  // Sparkles: sparse glinting specks, only in disturbed, lit water.
  vec2 cellSize = vec2(6.0);
  vec2 cell = floor(gl_FragCoord.xy / cellSize);
  float h = hash(cell);
  vec2 spot = vec2(hash(cell + 3.7), hash(cell + 9.1)) * 0.6 + 0.2;
  float dist = length(fract(gl_FragCoord.xy / cellSize) - spot);
  float twinkle = 0.5 + 0.5 * sin(time * 7.0 + h * 60.0);
  float lit = clamp(dot(dyeAt(vUv, 1.0), vec3(0.333)) * 10.0, 0.0, 1.0);
  float glint = step(0.82, h) * smoothstep(0.28, 0.0, dist) * twinkle * agitation * lit;
  c += glint * sparkle * vec3(0.55, 0.9, 1.0);

  float inside = smoothstep(0.2, 0.6, obstacle(vUv));

  // Highlight: a smooth halo just outside anything solid (from the blurred
  // obstacle field), lit by the local smoke colour (from the dye mipmaps).
  float halo = 0.25 * (obstacleSoft(vUv + haloStep * vec2(0.5, 0.5), 2.0) + obstacleSoft(vUv + haloStep * vec2(-0.5, 0.5), 2.0)
    + obstacleSoft(vUv + haloStep * vec2(0.5, -0.5), 2.0) + obstacleSoft(vUv + haloStep * vec2(-0.5, -0.5), 2.0));
  float rim = smoothstep(0.04, 0.5, halo) * (1.0 - inside);
  c += rim * dyeAt(vUv, 3.0) * highlight * (1.0 + agitation);

  // Inside glass, nearby smoke bleeds in as a soft frosted glow.
  c = mix(c, dyeAt(vUv, 4.5) * 2.4, inside);

  c = 1.0 - exp(-c * 1.5);   // soft tone map: bright cores glow without clipping
  c *= 0.78;                  // cap brightness so text stays readable
  float a = clamp(max(c.r, max(c.g, c.b)), 0.0, 1.0);
  fragColor = vec4(c, a);     // premultiplied alpha over the page
}`,
};

type ProgramName = keyof typeof shaders;
type Uniforms = Record<string, WebGLUniformLocation | null>;
type Program = { program: WebGLProgram; uniforms: Uniforms };
type FBO = { texture: WebGLTexture; fbo: WebGLFramebuffer; width: number; height: number; texelX: number; texelY: number };
type DoubleFBO = { read: FBO; write: FBO; swap: () => void; width: number; height: number; texelX: number; texelY: number };
type Box = { element: Element; radius: number };
type IconPath = { path: Path2D; fill: boolean; stroke: boolean; lineWidth: number };
type Icon = { element: SVGSVGElement; viewBox: [number, number, number, number]; paths: IconPath[] };
type Word = { range: Range; text: string };
type TextRun = { node: Text; parent: Element; data: string; words: Word[]; whole: Range; font: string; upper: boolean; ascent: number; size: number };

const hsvToRgb = (h: number, s: number, v: number): [number, number, number] => {
  const i = Math.floor(h * 6);
  const f = h * 6 - i;
  const p = v * (1 - s);
  const q = v * (1 - f * s);
  const t = v * (1 - (1 - f) * s);
  switch (i % 6) {
    case 0: return [v, t, p];
    case 1: return [q, v, p];
    case 2: return [p, v, t];
    case 3: return [p, q, v];
    case 4: return [t, p, v];
    default: return [v, p, q];
  }
};

const roundedRect = (context: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) => {
  context.beginPath();
  if (r > 0 && typeof context.roundRect === 'function') context.roundRect(x, y, w, h, Math.min(r, w / 2, h / 2));
  else context.rect(x, y, w, h);
  context.fill();
};

type FluidSmokeProps = { visible?: boolean; running?: boolean };

const FluidSmoke = ({ visible = true, running: runningProp = true }: FluidSmokeProps) => {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const runningRef = useRef(runningProp);
  const controlRef = useRef<{ setRunning: (value: boolean) => void } | null>(null);

  useEffect(() => {
    runningRef.current = runningProp;
    controlRef.current?.setRunning(runningProp);
  }, [runningProp]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || typeof window.matchMedia !== 'function') return;
    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
    if (reducedMotion.matches) return;

    let maybeGl: WebGL2RenderingContext | null = null;
    try {
      maybeGl = canvas.getContext('webgl2', {
        alpha: true, premultipliedAlpha: true, antialias: false, depth: false, stencil: false,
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
      if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(shader) || 'shader');
      return shader;
    };

    let programs: Record<ProgramName, Program>;
    try {
      const vertex = compile(gl.VERTEX_SHADER, vertexShader);
      programs = Object.fromEntries(
        (Object.keys(shaders) as ProgramName[]).map((name) => {
          const program = gl.createProgram()!;
          gl.attachShader(program, vertex);
          gl.attachShader(program, compile(gl.FRAGMENT_SHADER, shaders[name]));
          gl.bindAttribLocation(program, 0, 'aPosition');
          gl.linkProgram(program);
          if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program) || 'link');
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

    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, -1, 1, 1, 1, 1, -1]), gl.STATIC_DRAW);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint16Array([0, 1, 2, 0, 2, 3]), gl.STATIC_DRAW);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.enableVertexAttribArray(0);
    gl.disable(gl.BLEND);

    // ---- Render targets ------------------------------------------------------
    const createFBO = (width: number, height: number, internalFormat: number, format: number, filter: number, minFilter = filter): FBO => {
      const texture = gl.createTexture()!;
      gl.bindTexture(gl.TEXTURE_2D, texture);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, minFilter);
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
    const createDoubleFBO = (width: number, height: number, internalFormat: number, format: number, filter: number, minFilter = filter): DoubleFBO => {
      const pair: DoubleFBO = {
        read: createFBO(width, height, internalFormat, format, filter, minFilter),
        write: createFBO(width, height, internalFormat, format, filter, minFilter),
        swap: () => { const temp = pair.read; pair.read = pair.write; pair.write = temp; },
        width, height, texelX: 1 / width, texelY: 1 / height,
      };
      return pair;
    };
    const deleteFBO = (target: FBO) => { gl.deleteTexture(target.texture); gl.deleteFramebuffer(target.fbo); };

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

    // Phones and tablets start one tier lighter.
    const touchDevice = window.matchMedia('(hover: none), (pointer: coarse)').matches;
    let quality = touchDevice ? 1 : 0;
    let dye: DoubleFBO;
    let velocity: DoubleFBO;
    let divergence: FBO;
    let curl: FBO;
    let solidCells: FBO;
    let pressure: DoubleFBO;

    const resolution = (base: number) => {
      const aspect = gl.drawingBufferWidth / gl.drawingBufferHeight;
      const ratio = aspect < 1 ? 1 / aspect : aspect;
      const min = Math.round(base);
      const max = Math.round(base * ratio);
      return gl.drawingBufferWidth > gl.drawingBufferHeight ? { w: max, h: min } : { w: min, h: max };
    };

    const disposeTargets = () => {
      if (!dye) return;
      [dye.read, dye.write, velocity.read, velocity.write, pressure.read, pressure.write, divergence, curl, solidCells].forEach(deleteFBO);
    };

    // ---- Obstacle maps -------------------------------------------------------
    const pageCanvas = document.createElement('canvas');
    const pageContext = pageCanvas.getContext('2d');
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
    let bandTop = 0; // document y (CSS px) of the band's top edge
    let bandHeight = 1; // CSS px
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
        if (!run || run.data !== node.data) {
          const words: Word[] = [];
          const pattern = /\S+/g;
          for (let match = pattern.exec(node.data); match; match = pattern.exec(node.data)) {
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
        run.size = parseFloat(style.fontSize) || 16;
        next.push(run);
      }
      runs = next;
      collected = true;
    };

    /** Rasterise everything that scrolls with the page into a 3-viewport band. */
    const renderPageBand = () => {
      if (!collected) collectElements();
      const scale = QUALITY[quality].mask;
      const viewWidth = viewW();
      const viewHeight = viewH();
      bandHeight = viewHeight * 3;
      bandTop = window.scrollY - viewHeight;
      const width = Math.max(1, Math.round(viewWidth * scale));
      const height = Math.max(1, Math.round(bandHeight * scale));
      if (pageCanvas.width !== width || pageCanvas.height !== height) {
        pageCanvas.width = width;
        pageCanvas.height = height;
      }
      const ctx = pageContext;
      const offsetY = window.scrollY - bandTop; // viewport y -> band y
      const inBand = (rect: DOMRect) => rect.width >= 1 && rect.height >= 1 && rect.bottom + offsetY > 0 && rect.top + offsetY < bandHeight && rect.right > 0 && rect.left < viewWidth;

      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, width, height);
      ctx.fillStyle = '#fff';
      ctx.strokeStyle = '#fff';
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';

      boxes.forEach(({ element, radius }) => {
        const rect = element.getBoundingClientRect();
        if (inBand(rect)) roundedRect(ctx, rect.left * scale, (rect.top + offsetY) * scale, rect.width * scale, rect.height * scale, radius * scale);
      });

      icons.forEach(({ element, viewBox, paths }) => {
        const rect = element.getBoundingClientRect();
        if (!inBand(rect)) return;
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
        if (!inBand(run.parent.getBoundingClientRect())) return;
        if (run.size < GLYPH_MIN_FONT_PX) {
          // Small text: one smooth capsule per line avoids the grainy look
          // tiny glyph shapes give the smoke.
          ctx.setTransform(1, 0, 0, 1, 0, 0);
          Array.from(run.whole.getClientRects()).forEach((rect) => {
            if (!inBand(rect)) return;
            const top = rect.top + rect.height * 0.2;
            const h = rect.height * 0.62;
            roundedRect(ctx, (rect.left - 2) * scale, (top + offsetY) * scale, (rect.width + 4) * scale, h * scale, (h / 2) * scale);
          });
          return;
        }
        ctx.font = run.font;
        run.words.forEach(({ range, text }) => {
          const rect = range.getBoundingClientRect();
          if (!inBand(rect)) return;
          const label = run.upper ? text.toUpperCase() : text;
          const measured = ctx.measureText(label).width || 1;
          // Stretch to the laid-out width so letter-spacing and kerning line up.
          ctx.setTransform((rect.width / measured) * scale, 0, 0, scale, rect.left * scale, (rect.top + offsetY + run.ascent) * scale);
          ctx.fillText(label, 0, 0);
        });
      });
      ctx.setTransform(1, 0, 0, 1, 0, 0);

      uploadMask(pageTexture, pageCanvas);
      pageDirty = false;
    };

    /** Fixed/sticky panels: cheap to measure; re-upload only when they move. */
    const updateFixed = () => {
      // The mobile menu only counts while it is open.
      const rects = fixedBoxes.map(({ element }) => (
        element.classList.contains('nav__mobile') && !element.classList.contains('is-open')
          ? new DOMRect(0, 0, 0, 0)
          : element.getBoundingClientRect()
      ));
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
    };

    // ---- Sizing --------------------------------------------------------------
    const resizeCanvas = () => {
      const scale = QUALITY[quality].scale;
      canvas.width = Math.max(1, Math.round(viewW() * scale));
      canvas.height = Math.max(1, Math.round(viewH() * scale));
    };

    const initTargets = () => {
      disposeTargets();
      const sim = resolution(QUALITY[quality].sim);
      const dyeRes = resolution(viewW() < 760 ? Math.min(256, QUALITY[quality].dye) : QUALITY[quality].dye);
      // Dye keeps mipmaps so the display pass can read smooth local averages.
      dye = createDoubleFBO(dyeRes.w, dyeRes.h, gl.RGBA16F, gl.RGBA, gl.LINEAR, gl.LINEAR_MIPMAP_LINEAR);
      [dye.read, dye.write].forEach((target) => { gl.bindTexture(gl.TEXTURE_2D, target.texture); gl.generateMipmap(gl.TEXTURE_2D); });
      velocity = createDoubleFBO(sim.w, sim.h, gl.RG16F, gl.RG, gl.LINEAR);
      divergence = createFBO(sim.w, sim.h, gl.R16F, gl.RED, gl.NEAREST);
      curl = createFBO(sim.w, sim.h, gl.R16F, gl.RED, gl.NEAREST);
      solidCells = createFBO(sim.w, sim.h, gl.R16F, gl.RED, gl.LINEAR);
      pressure = createDoubleFBO(sim.w, sim.h, gl.R16F, gl.RED, gl.NEAREST);
      pageDirty = true;
      fixedSignature = '';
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
    // Touch browsers scroll on a separate thread, so the obstacle map always
    // trails the content a little while scrolling. On touch devices, page
    // obstacles fade out during a scroll and back in once it settles.
    let obstacleStrength = 1;
    let lastScrollMove = -Infinity;
    const maskTransform = { a: 1, b: 0 };
    const bindObstacles = (u: Uniforms) => {
      gl.uniform1i(u.uObstacle, bind(6, pageTexture));
      gl.uniform1i(u.uFixed, bind(7, fixedTexture));
      gl.uniform2f(u.maskTransform, maskTransform.a, maskTransform.b);
      gl.uniform2f(u.scrollVelocity, scrollVelocity.x, scrollVelocity.y);
      gl.uniform1f(u.obstacleStrength, obstacleStrength);
    };

    // ---- Simulation ----------------------------------------------------------
    const aspect = () => canvas.width / canvas.height;

    const splat = (x: number, y: number, dx: number, dy: number, color: [number, number, number], radiusScale = 1) => {
      const radius = (SPLAT_RADIUS / 100) * radiusScale * (aspect() > 1 ? aspect() : 1);
      let u = use('splat');
      gl.uniform1i(u.uTarget, bind(0, velocity.read.texture));
      gl.uniform1f(u.aspectRatio, aspect());
      gl.uniform2f(u.point, x, y);
      gl.uniform3f(u.color, dx, dy, 0);
      gl.uniform1f(u.radius, radius);
      blit(velocity.write);
      velocity.swap();

      u = use('splat');
      gl.uniform1i(u.uTarget, bind(0, dye.read.texture));
      gl.uniform1f(u.aspectRatio, aspect());
      gl.uniform2f(u.point, x, y);
      gl.uniform3f(u.color, color[0], color[1], color[2]);
      gl.uniform1f(u.radius, radius);
      blit(dye.write);
      dye.swap();
    };

    const step = (dt: number) => {
      const tx = velocity.texelX;
      const ty = velocity.texelY;

      let u = use('solidMask');
      gl.uniform2f(u.texelSize, tx, ty);
      bindObstacles(u);
      blit(solidCells);

      u = use('curl');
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
      gl.uniform1i(u.uSolid, bind(2, solidCells.texture));
      bindObstacles(u);
      blit(divergence);

      u = use('clear');
      gl.uniform1i(u.uTexture, bind(0, pressure.read.texture));
      gl.uniform1f(u.value, PRESSURE_DECAY);
      blit(pressure.write);
      pressure.swap();

      u = use('pressure');
      gl.uniform2f(u.texelSize, tx, ty);
      gl.uniform1i(u.uDivergence, bind(0, divergence.texture));
      gl.uniform1i(u.uSolid, bind(2, solidCells.texture));
      for (let i = 0; i < PRESSURE_ITERATIONS; i += 1) {
        gl.uniform1i(u.uPressure, bind(1, pressure.read.texture));
        blit(pressure.write);
        pressure.swap();
      }

      u = use('gradient');
      gl.uniform2f(u.texelSize, tx, ty);
      gl.uniform1i(u.uPressure, bind(0, pressure.read.texture));
      gl.uniform1i(u.uVelocity, bind(1, velocity.read.texture));
      gl.uniform1i(u.uSolid, bind(2, solidCells.texture));
      bindObstacles(u);
      blit(velocity.write);
      velocity.swap();

      u = use('advection');
      gl.uniform2f(u.texelSize, tx, ty);
      gl.uniform1i(u.uVelocity, bind(0, velocity.read.texture));
      gl.uniform1i(u.uSource, bind(0, velocity.read.texture));
      gl.uniform1f(u.dt, dt);
      gl.uniform1f(u.dissipation, VELOCITY_DISSIPATION);
      blit(velocity.write);
      velocity.swap();

      gl.uniform1i(u.uVelocity, bind(0, velocity.read.texture));
      gl.uniform1i(u.uSource, bind(1, dye.read.texture));
      gl.uniform1f(u.dissipation, DENSITY_DISSIPATION);
      blit(dye.write);
      dye.swap();

      u = use('maskVelocity');
      gl.uniform2f(u.texelSize, tx, ty);
      gl.uniform1i(u.uVelocity, bind(0, velocity.read.texture));
      gl.uniform1i(u.uSolid, bind(2, solidCells.texture));
      bindObstacles(u);
      blit(velocity.write);
      velocity.swap();

      u = use('maskDye');
      gl.uniform2f(u.texelSize, dye.texelX, dye.texelY);
      gl.uniform1i(u.uSource, bind(0, dye.read.texture));
      gl.uniform1f(u.fade, 0.12);
      bindObstacles(u);
      blit(dye.write);
      dye.swap();
    };

    const render = () => {
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      const u = use('display');
      gl.uniform1i(u.uTexture, bind(0, dye.read.texture));
      gl.generateMipmap(gl.TEXTURE_2D);
      gl.uniform2f(u.haloStep, 6 / viewW(), 6 / viewH());
      gl.uniform1f(u.highlight, HIGHLIGHT_STRENGTH);
      gl.uniform2f(u.dyeTexel, dye.texelX, dye.texelY);
      gl.uniform1i(u.uVelocity, bind(1, velocity.read.texture));
      gl.uniform1f(u.bloom, BLOOM);
      gl.uniform1f(u.agitationGlow, AGITATION_GLOW);
      gl.uniform1f(u.sparkle, SPARKLE);
      gl.uniform1f(u.time, (performance.now() - start) / 1000);
      bindObstacles(u);
      blit(null);
    };

    // ---- Colour and input ----------------------------------------------------
    const start = performance.now();
    const currentColor = (offset = 0, boost = 1): [number, number, number] => {
      const seconds = (performance.now() - start) / 1000;
      const hue = HUE_CENTER + Math.sin(seconds * HUE_DRIFT_SPEED + offset * 12) * HUE_SWING;
      const [r, g, b] = hsvToRgb(hue, 0.86, 1);
      const k = COLOR_INTENSITY * boost;
      return [r * k, g * k, b * k];
    };

    const pointer = { x: 0, y: 0, dx: 0, dy: 0, moved: false, seen: false };
    let lastActivity = performance.now();
    const queue: Array<() => void> = [];
    const toUv = (clientX: number, clientY: number) => [clientX / viewW(), 1 - clientY / viewH()] as const;

    const moveTo = (clientX: number, clientY: number) => {
      const [x, y] = toUv(clientX, clientY);
      lastActivity = performance.now();
      if (!pointer.seen) {
        pointer.x = x;
        pointer.y = y;
        pointer.seen = true;
        return;
      }
      let dx = x - pointer.x;
      let dy = y - pointer.y;
      const ratio = aspect();
      if (ratio < 1) dx *= ratio;
      if (ratio > 1) dy /= ratio;
      pointer.dx += dx;
      pointer.dy += dy;
      pointer.x = x;
      pointer.y = y;
      pointer.moved = true;
    };
    const onPointerMove = (event: PointerEvent) => {
      if (!enabled || event.pointerType === 'touch') return;
      moveTo(event.clientX, event.clientY);
    };
    const burst = (clientX: number, clientY: number) => {
      const [x, y] = toUv(clientX, clientY);
      lastActivity = performance.now();
      queue.push(() => {
        for (let i = 0; i < 6; i += 1) {
          const angle = (i / 6) * Math.PI * 2 + Math.random() * 0.4;
          splat(x, y, Math.cos(angle) * 900, Math.sin(angle) * 900, currentColor(i * 0.05, 1.6), 1.2);
        }
      });
    };
    const onPointerDown = (event: PointerEvent) => {
      // Touches start scrolls, so they only burst on a tap (see onTouchEnd).
      if (!enabled || event.pointerType === 'touch') return;
      burst(event.clientX, event.clientY);
    };

    // Touch: touchmove keeps firing while the finger scrolls the page (pointer
    // events are cancelled once scrolling starts), so swiping stirs the smoke.
    let touchStart = { x: 0, y: 0, time: 0 };
    const onTouchStart = (event: TouchEvent) => {
      const touch = event.touches[0];
      if (!enabled || !touch) return;
      pointer.seen = false;
      touchStart = { x: touch.clientX, y: touch.clientY, time: performance.now() };
      moveTo(touch.clientX, touch.clientY);
    };
    const onTouchMove = (event: TouchEvent) => {
      const touch = event.touches[0];
      if (!enabled || !touch) return;
      lastScrollMove = performance.now(); // a dragging finger is scrolling the page
      moveTo(touch.clientX, touch.clientY);
    };
    const onScroll = () => { lastScrollMove = performance.now(); };
    const onTouchEnd = (event: TouchEvent) => {
      const touch = event.changedTouches[0];
      pointer.seen = false;
      if (!enabled || !touch) return;
      const moved = Math.hypot(touch.clientX - touchStart.x, touch.clientY - touchStart.y);
      if (moved < 10 && performance.now() - touchStart.time < 350) burst(touch.clientX, touch.clientY);
    };

    let nextAmbient = performance.now() + 600;
    const ambient = (now: number) => {
      if (now < nextAmbient || now - lastActivity < 2500) return;
      nextAmbient = now + 2600 + Math.random() * 2200;
      const fromLeft = Math.random() < 0.5;
      const x = fromLeft ? 0.05 + Math.random() * 0.2 : 0.75 + Math.random() * 0.2;
      const y = 0.15 + Math.random() * 0.7;
      const angle = (fromLeft ? 0 : Math.PI) + (Math.random() - 0.5) * 1.2;
      splat(x, y, Math.cos(angle) * 380, Math.sin(angle) * 380, currentColor(Math.random() * 0.15, 0.55), 2);
    };

    // ---- Loop ----------------------------------------------------------------
    let frame = 0;
    let running = false;
    let lastStep = performance.now();
    let lastScrollY = window.scrollY;

    // Adaptive quality: if active frames average slower than ~45fps over
    // ~1.5s, drop a tier (at most twice). Ignores warm-up and idle frames.
    let sampleFrames = -30;
    let sampleTime = 0;
    const adapt = (frameMs: number) => {
      if (quality >= QUALITY.length - 1) return;
      sampleFrames += 1;
      if (sampleFrames <= 0) return;
      sampleTime += frameMs;
      if (sampleFrames < 90) return;
      const average = sampleTime / sampleFrames;
      sampleFrames = 0;
      sampleTime = 0;
      if (average > 22) {
        quality += 1;
        resizeCanvas();
        initTargets();
      }
    };

    const loop = (now: number) => {
      frame = window.requestAnimationFrame(loop);
      const scrollY = window.scrollY;
      const scrolled = scrollY - lastScrollY;
      if (scrolled !== 0) lastActivity = now;
      const idle = now - lastActivity > IDLE_AFTER_MS;
      const elapsed = now - lastStep;
      if (elapsed < (idle ? IDLE_FRAME_MS : ACTIVE_FRAME_MS)) return;
      lastStep = now;
      if (!idle && elapsed < 250) adapt(elapsed);
      const dt = Math.min(elapsed / 1000, 1 / 60);

      // Obstacles: shift the band with the scroll; redraw only when needed.
      lastScrollY = scrollY;
      const viewHeight = viewH();
      if (pageDirty || scrollY < bandTop + viewHeight * 0.25 || scrollY > bandTop + viewHeight * 1.75) renderPageBand();
      updateFixed();
      // Map screen uv.y (1 = top) to the unflipped band texture (0 = band top).
      maskTransform.a = -viewHeight / bandHeight;
      maskTransform.b = (scrollY - bandTop + viewHeight) / bandHeight;
      // Scrolling moves the solids through the smoke, so they push it along.
      const target = dt > 0 ? ((scrolled / viewHeight) * velocity.height) / dt : 0;
      scrollVelocity.y += (Math.max(-900, Math.min(900, target)) - scrollVelocity.y) * 0.5;

      if (scrolled !== 0) lastScrollMove = now;
      if (touchDevice) {
        const target = now - lastScrollMove < 200 ? 0 : 1;
        obstacleStrength += (target - obstacleStrength) * (target < obstacleStrength ? 0.4 : 0.1);
        if (Math.abs(target - obstacleStrength) < 0.01) obstacleStrength = target;
      }

      // Mouse-wheel/trackpad scrolling stirs the smoke under the cursor only.
      // (On touch devices the finger itself stirs it, via touchmove.)
      if (!touchDevice && pointer.seen && Math.abs(scrolled) > 1) {
        const push = (scrolled / viewHeight) * SPLAT_FORCE * 0.6;
        splat(pointer.x, pointer.y, 0, push, currentColor(0, Math.min(Math.abs(scrolled) / viewHeight * 20, 0.7)));
      }
      queue.splice(0).forEach((run) => run());
      if (pointer.moved) {
        // Dye scales with pointer speed: a slow drift leaves a wisp, a flick a plume.
        const amount = Math.min(Math.max(Math.hypot(pointer.dx, pointer.dy) * 110, 0.12), 1.1);
        splat(pointer.x, pointer.y, pointer.dx * SPLAT_FORCE, pointer.dy * SPLAT_FORCE, currentColor(0, amount));
        pointer.dx = 0;
        pointer.dy = 0;
        pointer.moved = false;
      }
      ambient(now);
      step(dt);
      render();
    };

    const startLoop = () => {
      if (running || !enabled || document.hidden || reducedMotion.matches) return;
      running = true;
      lastStep = performance.now();
      lastScrollY = window.scrollY;
      frame = window.requestAnimationFrame(loop);
    };
    const stopLoop = () => {
      running = false;
      window.cancelAnimationFrame(frame);
    };

    // Paused while another background is showing; resumes with a soft bloom
    // so the smoke fades in with something to see.
    let enabled = runningRef.current;
    controlRef.current = {
      setRunning: (value: boolean) => {
        if (value === enabled) return;
        enabled = value;
        if (!value) {
          stopLoop();
          return;
        }
        pointer.seen = false;
        pageDirty = true;
        for (let i = 0; i < 3; i += 1) {
          queue.push(() => {
            const fromLeft = i % 2 === 0;
            const angle = (fromLeft ? 0 : Math.PI) + (Math.random() - 0.5);
            splat(fromLeft ? 0.1 + Math.random() * 0.2 : 0.7 + Math.random() * 0.2, 0.2 + Math.random() * 0.6,
              Math.cos(angle) * 420, Math.sin(angle) * 420, currentColor(i * 0.08, 0.8), 2.4);
          });
        }
        startLoop();
      },
    };

    // ---- Invalidation --------------------------------------------------------
    const invalidate = () => {
      collected = false;
      pageDirty = true;
      fixedSignature = '';
    };
    let invalidateTimer = 0;
    const invalidateSoon = () => {
      window.clearTimeout(invalidateTimer);
      invalidateTimer = window.setTimeout(invalidate, 120);
    };
    // DOM changes (route changes, gallery, menus) and layout changes (images
    // loading, reveals) are the only times the obstacle map needs redrawing.
    const mutations = new MutationObserver(invalidateSoon);
    mutations.observe(document.body, { childList: true, subtree: true, characterData: true });
    const layout = typeof ResizeObserver === 'function' ? new ResizeObserver(invalidateSoon) : null;
    layout?.observe(document.body);
    // Reveal animations slide content a few pixels; redraw (without
    // re-collecting) once they settle.
    let settleTimer = 0;
    const onTransitionEnd = (event: TransitionEvent) => {
      if (!(event.target instanceof Element) || !event.target.classList.contains('reveal')) return;
      window.clearTimeout(settleTimer);
      settleTimer = window.setTimeout(() => { pageDirty = true; }, 60);
    };
    document.addEventListener('transitionend', onTransitionEnd);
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
    const onResize = () => {
      window.clearTimeout(resizeTimer);
      resizeTimer = window.setTimeout(() => {
        // The canvas box only changes on real resizes/rotations, not when
        // mobile toolbars slide in and out.
        if (viewW() === lastWidth && viewH() === lastHeight) return;
        lastWidth = viewW();
        lastHeight = viewH();
        resizeCanvas();
        initTargets();
        invalidate();
      }, 150);
    };
    const onVisibility = () => (document.hidden ? stopLoop() : startLoop());
    const onMotionChange = () => {
      if (reducedMotion.matches) {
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

    window.addEventListener('pointermove', onPointerMove, { passive: true });
    window.addEventListener('pointerdown', onPointerDown, { passive: true });
    window.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('touchstart', onTouchStart, { passive: true });
    window.addEventListener('touchmove', onTouchMove, { passive: true });
    window.addEventListener('touchend', onTouchEnd, { passive: true });
    window.addEventListener('touchcancel', onTouchEnd, { passive: true });
    window.addEventListener('resize', onResize);
    document.addEventListener('visibilitychange', onVisibility);
    reducedMotion.addEventListener?.('change', onMotionChange);

    return () => {
      stopLoop();
      controlRef.current = null;
      window.clearTimeout(resizeTimer);
      window.clearTimeout(invalidateTimer);
      window.clearTimeout(settleTimer);
      document.removeEventListener('transitionend', onTransitionEnd);
      mutations.disconnect();
      layout?.disconnect();
      document.fonts?.removeEventListener?.('loadingdone', onFontsLoaded);
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('scroll', onScroll);
      window.removeEventListener('touchstart', onTouchStart);
      window.removeEventListener('touchmove', onTouchMove);
      window.removeEventListener('touchend', onTouchEnd);
      window.removeEventListener('touchcancel', onTouchEnd);
      window.removeEventListener('resize', onResize);
      document.removeEventListener('visibilitychange', onVisibility);
      reducedMotion.removeEventListener?.('change', onMotionChange);
      disposeTargets();
      gl.deleteTexture(pageTexture);
      gl.deleteTexture(fixedTexture);
    };
  }, []);

  return <canvas ref={canvasRef} className={`fluid-smoke ${visible ? '' : 'is-hidden'}`} aria-hidden="true" />;
};

export default FluidSmoke;
