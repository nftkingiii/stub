/**
 * The front page picture: the word Stub, perforated like a share certificate,
 * with stamped foil seals floating over it. Lit seals can be read, dark ones are sealed.
 * Positions are in CSS pixels with y pointing down.
 */
const VERTEX = `#version 300 es
in vec2 at; void main(){ gl_Position = vec4(at, 0., 1.); }`;

const FRAGMENT = `#version 300 es
precision highp float;
out vec4 color;
uniform vec2 size; uniform float dpr, time, tear, cut, hole;
uniform vec2 pivot, light;
uniform int many, mood;   // mood: 0 front page, 1 behind a page, 2 a certificate, 3 behind a glass card
uniform vec4 pane;        // centre and half size of the glass
uniform float corner;
uniform vec4 seals[6];   // x, y, radius, lobes
uniform vec2 state[6];   // lit, turn
uniform sampler2D word;

float ink(vec2 p){ return texture(word, p / size).a; }

// The word in two pieces. The right piece hangs from the last uncut hole.
float wordAt(vec2 p){
  float row = abs(mod(p.y, hole * 3.) - hole * 1.5);
  float left = ink(p) * step(p.x, cut) * smoothstep(hole - .7, hole + .7, length(vec2(p.x - cut, row)));
  float c = cos(-tear), s = sin(-tear);
  vec2 q = p - pivot; q = vec2(c * q.x - s * q.y, s * q.x + c * q.y) + pivot;
  row = abs(mod(q.y, hole * 3.) - hole * 1.5);
  float right = ink(q) * step(cut, q.x) * smoothstep(hole - .7, hole + .7, length(vec2(q.x - cut, row)));
  return max(left, right);
}

vec3 ground(vec2 p){
  vec2 u = p / size; float a = size.x / size.y;
  bool phone = size.x < 860.;
  vec2 g = mood == 3 ? (u - vec2(.5 + light.x * .04, .56 + light.y * .04)) * vec2(a * (phone ? 1.1 : .52), .95) : mood == 1 ? (u - vec2(.80, -.12)) * vec2(a * .7, 1.05) : mood == 2 ? (u - vec2(.5 + light.x * .12, .5)) * vec2(a * .34, .9) : (u - vec2(.55 + light.x * .05, (phone ? .30 : .60) + light.y * .04)) * (phone ? vec2(a * 1.25, 1.7) : vec2(a * .62, 1.));
  float d = length(g);
  vec3 c = vec3(.006, .022, .034);
  c += vec3(.0, .20, .42) * exp(-d * d * 3.2);
  c += vec3(.0, .50, .27) * exp(-d * d * 10.);
  c += vec3(.62, .62, .12) * exp(-d * d * 30.) * .8;
  vec2 r = (u - vec2(.93, .98)) * vec2(a, 1.);
  c += vec3(.62, .05, .27) * exp(-dot(r, r) * 5.) * .55;
  // Engraved lines, as on banknote paper.
  float w = p.y + 26. * sin(p.x / 170. + time * .12) + 13. * sin(p.x / 61. - time * .09 + p.y / 210.);
  float l = abs(fract(w / 11.) - .5) * 11.;
  c *= 1. - .30 * smoothstep(1.5, .3, l);
  if (mood == 1) c = vec3(.004, .013, .018) + c * .34;
  if (mood == 2) c *= .86 - .46 * smoothstep(.55, 1., u.y);
  if (mood == 3) c = vec3(.004, .013, .018) + c * .72;
  if (mood == 0) c *= 1. - .78 * (phone ? smoothstep(size.y * .36, size.y * .56, p.y) : smoothstep(size.y - 210., size.y - 70., p.y));
  return c;
}

// Thick glass: near its rim it shows what lies further in, squeezed.
float slab(vec2 p){ vec2 q = abs(p - pane.xy) - pane.zw + corner; return length(max(q, 0.)) + min(max(q.x, q.y), 0.) - corner; }
vec2 through(vec2 p){
  if (pane.z <= 0.) return p;
  float d = slab(p);
  if (d > 0. || d < -30.) return p;
  vec2 e = vec2(1., 0.);
  vec2 n = vec2(slab(p + e) - slab(p - e), slab(p + e.yx) - slab(p - e.yx)) * .5;
  float t = 1. + d / 30.;
  return p - n * t * t * 54.;
}

float sealAt(int i, vec2 p){
  vec4 s = seals[i]; vec2 v = p - s.xy + 1e-3; float a = atan(v.y, v.x);
  float l = length(v), wave = smoothstep(.25, 1., l / s.z);
  return s.z * (1. + .05 * wave * cos(s.w * a + state[i].y)) - l;
}
// Distance inside the joined seals, then their blended radius and light.
vec3 field(vec2 p){
  float k = min(26., seals[0].z * .2), top = 0., r = 0., lit = 0.;
  for (int i = 0; i < many; i++){
    float w = exp(clamp(sealAt(i, p) / k, -30., 30.));
    top += w; r += w * seals[i].z; lit += w * state[i].x;
  }
  return vec3(k * log(top), r / top, lit / top);
}
float relief(vec2 p, out vec3 f){
  f = field(p);
  float bevel = f.y * .95, d = clamp(f.x / bevel, 0., 1.);
  float h = sqrt(1. - (1. - d) * (1. - d)) * bevel * .95;
  return h;
}
// Rosette lines printed on the face of each seal.
float rosette(vec2 p){
  float lines = 0.;
  for (int i = 0; i < many; i++){
    vec2 v = p - seals[i].xy; float l = length(v) / seals[i].z, a = atan(v.y, v.x);
    float ring = l * 9. + .32 * sin(seals[i].w * a + state[i].y + l * 4.);
    float px = 9. / seals[i].z;
    lines += smoothstep(px * 1.3, px * .3, abs(fract(ring) - .5)) * smoothstep(.93, .86, l) * smoothstep(.30, .42, l);
  }
  return min(lines, 1.);
}

vec3 room(vec3 r){
  float e = -r.y, x = r.x;
  vec3 c = mix(vec3(.0, .05, .07), vec3(.0, .36, .33), smoothstep(-.9, .1, e));
  c = mix(c, vec3(.02, .10, .36), smoothstep(.0, .45, e));
  c += vec3(.90, 1., .95) * smoothstep(.42, .56, e + .1 * x) * smoothstep(.98, .72, e);
  c += vec3(.80, .95, .35) * smoothstep(-.18, -.42, e) * smoothstep(-.86, -.5, e) * .85;
  c += vec3(.95, .12, .42) * smoothstep(.5, .95, abs(x + light.x * .3)) * .7;
  return c;
}

void main(){
  vec2 p = vec2(gl_FragCoord.x, size.y * dpr - gl_FragCoord.y) / dpr;
  p = through(p);
  float noise = (fract(sin(dot(gl_FragCoord.xy, vec2(12.9898, 78.233))) * 43758.5453) - .5) / 160.;
  if (many == 0){ color = vec4(pow(ground(p), vec3(.86)) + noise, 1.); return; }
  vec3 f; float h = relief(p, f);
  vec2 e = vec2(1.2, 0.); vec3 u;
  // Only pixels on or beside a seal need its shape.
  vec2 slope = vec2(0.);
  if (f.x > -2.) slope = vec2(relief(p + e, u) - relief(p - e, u), relief(p + e.yx, u) - relief(p - e.yx, u)) / 2.4;

  // Close to a seal the page bends, and the ink splits into its colours.
  float near = smoothstep(-46., 0., f.x) * (1. - step(0., f.x));
  vec2 bend = normalize(p - seals[0].xy + .01) * near * near * 9.;
  vec3 c = ground(p + bend);
  if (mood == 0){
  float split = (1.1 + near * 5.) * min(1., size.x / 860.);
  vec3 w = vec3(wordAt(p + bend - vec2(split, 0.)), wordAt(p + bend), wordAt(p + bend + vec2(split, 0.)));
  float grain = p.y + 9. * sin(p.x / 48. + time * .2);
  vec3 paper = vec3(.925, .985, .955) * (1. - .10 * smoothstep(1.3, .3, abs(fract(grain / 7.) - .5) * 7.));
  c = mix(c, paper, w);
  }
  c *= 1. - .45 * smoothstep(-34., 4., f.x);

  float body = smoothstep(-.7, .7, f.x);
  if (body > 0.){
    vec3 n = normalize(vec3(-slope, .62));
    vec3 r = reflect(vec3(0., 0., -1.), n);
    r = normalize(r + vec3(light * .22, 0.));
    float rim = pow(clamp(1. - n.z, 1e-4, 1.), 2.2);
    vec3 foil = room(r);
    vec3 film = .5 + .5 * cos(6.2832 * (n.z * 1.25 + n.x * .35 + n.y * .2 + vec3(.02, .36, .62)));
    film = mix(film, film * vec3(.75, 1.12, .62) + vec3(.03, .06, .0), .75);
    foil = foil * (.62 + .75 * film) + film * rim * .55 + vec3(.0, .10, .08);
    float glint = pow(max(dot(n, normalize(vec3(-.35 + light.x * .5, -.62 + light.y * .4, .7))), 1e-3), 46.);
    foil += glint * .9;
    vec3 lacquer = vec3(.008, .030, .042) + room(r) * .075 + film * rim * .34 + glint * .30;
    float cutLine = rosette(p);
    foil *= 1. - .42 * cutLine;
    lacquer += vec3(.10, .26, .22) * cutLine;
    c = mix(c, mix(lacquer, foil, f.z), body);
  }
  color = vec4(pow(max(c, 0.), vec3(.86)) + noise, 1.);
}`;

export type Place = { x: number; y: number; r: number };
export type Scene = {
  /** Which seals are lit: the connect seal first, then one per holder. */
  lit: (seals: number[]) => void;
  /** Pull every seal into the middle while the wallet is asked. */
  gather: (on: boolean) => void;
  stop: () => void;
};

type Options = {
  mood: 'front' | 'page' | 'sheet' | 'stage';
  /** One seal each, by how many petals it has. */
  lobes: number[];
  /** Where the seals sit. The front page works this out for itself. */
  place?: () => Place[];
  /** The glass card the seals float behind, in canvas pixels. */
  pane?: () => { x: number; y: number; w: number; h: number; corner: number };
  onMove?: (seals: Place[]) => void;
  onPick?: (seal: number) => void;
  /** The graphics card dropped this canvas, for example after sleep. Draw on a new one. */
  onLost?: () => void;
};

/** Petals for a wallet, so its seal keeps its shape everywhere. */
export function petals(seed: string) {
  let h = 2166136261;
  for (const c of seed.toLowerCase()) h = Math.imul(h ^ c.charCodeAt(0), 16777619) >>> 0;
  return 8 + (h % 11);
}

export function foilScene(canvas: HTMLCanvasElement, { mood, lobes, place, pane, onMove, onPick, onLost }: Options): Scene {
  const front = mood === 'front';
  const calm = mood === 'page' || matchMedia('(prefers-reduced-motion: reduce)').matches;
  const host = canvas.parentElement!;
  const gl = canvas.getContext('webgl2', { antialias: false, powerPreference: 'low-power' });
  const seals = lobes.map(() => ({ x: 0, y: 0, r: 0, lit: 0, goal: 0, swell: 0.6 }));
  const pointer = { x: -1e4, y: -1e4, over: -1 };
  const lean = { x: 0, y: 0 };
  let w = 0, h = 0, dpr = 1, places: Place[] = [], frame = 0, quiet = 0, last = 0, clock = 0;
  let gathering = false, tear = 0.012, torn = 0.012, cut = 0, hole = 4, pivot = [0, 0], gone = false;

  const at: Record<string, WebGLUniformLocation | null> = {};
  if (gl) {
    const program = gl.createProgram()!;
    for (const [kind, source] of [[gl.VERTEX_SHADER, VERTEX], [gl.FRAGMENT_SHADER, FRAGMENT]] as const) {
      const shader = gl.createShader(kind)!;
      gl.shaderSource(shader, source);
      gl.compileShader(shader);
      if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) console.error(gl.getShaderInfoLog(shader));
      gl.attachShader(program, shader);
    }
    gl.linkProgram(program);
    gl.useProgram(program);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    const slot = gl.getAttribLocation(program, 'at');
    gl.enableVertexAttribArray(slot);
    gl.vertexAttribPointer(slot, 2, gl.FLOAT, false, 0, 0);
    for (const name of ['size', 'dpr', 'time', 'tear', 'cut', 'hole', 'pivot', 'light', 'seals', 'state', 'many', 'mood', 'pane', 'corner']) at[name] = gl.getUniformLocation(program, name);
    gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
    for (const [key, value] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]] as const)
      gl.texParameteri(gl.TEXTURE_2D, key, value);
  }

  const layout = () => {
    w = canvas.clientWidth;
    h = canvas.clientHeight;
    if (!w || !h) return;
    dpr = Math.min(devicePixelRatio || 1, mood === 'page' ? 1 : 1.5, Math.sqrt(2_600_000 / (w * h)));
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
    gl?.viewport(0, 0, canvas.width, canvas.height);
    if (!front) return wake();
    const narrow = w < 860;
    const font = narrow ? w * 0.43 : Math.min(w * 0.36, h * 0.66);
    const base = narrow ? 84 + font * 0.74 : 66 + font * 0.74;
    const u = narrow ? Math.min(w * 0.14, h * 0.07) : Math.min(w * 0.09, h * 0.185);
    places = narrow
      ? [
          { x: w * 0.5, y: base + u * 1.5, r: u * 1.3 },
          { x: w * 0.15, y: base + u * 0.7, r: u * 0.86 },
          { x: w * 0.87, y: base + u * 0.5, r: u * 0.72 },
          { x: w * 0.84, y: base + u * 2.6, r: u * 0.56 },
        ]
      : [
          { x: w * 0.5, y: base + u * 0.3, r: u * 0.94 },
          { x: w * 0.778, y: Math.min(base - u * 0.5, h - 236 - u * 0.8), r: u * 0.76 },
          { x: w * 0.225, y: base - font * 0.36, r: u * 0.76 },
          { x: w * 0.885, y: base - font * 0.42, r: u * 0.62 },
        ];
    seals.forEach((s, i) => s.r || Object.assign(s, places[i]));

    const sheet = document.createElement('canvas');
    sheet.width = canvas.width;
    sheet.height = canvas.height;
    const pen = sheet.getContext('2d')!;
    pen.scale(dpr, dpr);
    (pen as unknown as { fontStretch: string }).fontStretch = 'expanded';
    pen.font = `700 ${font}px "Archivo Variable", sans-serif`;
    const wide = pen.measureText('Stub').width;
    const x = (w - wide) / 2;
    pen.fillText('Stub', x, base);
    // Cut through the stem of the b, where the whole perforation shows.
    cut = x + pen.measureText('Stu').width - pen.measureText('b').actualBoundingBoxLeft + font * 0.075;
    hole = Math.max(2, font * 0.0125);
    pivot = [cut, base];
    if (gl) {
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, sheet);
    }
    wake();
  };

  const draw = (now: number) => {
    frame = 0;
    if (gone || !w) return;
    const glass = pane?.();
    if (glass) {
      const narrow = w < 860;
      const r = narrow ? w * 0.15 : Math.min(glass.h * 0.52, w * 0.09);
      places = [
        { x: glass.x - glass.w * (narrow ? 0.72 : 1.02), y: glass.y - glass.h * (narrow ? 1.02 : 0.62), r: r * 1.05 },
        { x: glass.x + glass.w * (narrow ? 0.8 : 1.04), y: glass.y - glass.h * (narrow ? 0.86 : 0.28), r: r * 0.72 },
        { x: glass.x + glass.w * (narrow ? 0.5 : 0.8), y: glass.y + glass.h * 0.98, r: r * 0.88 },
      ];
    }
    if (place) places = place();
    if (places.length < seals.length) return;
    const dt = Math.min((now - last) / 1000, 0.05);
    last = now;
    if (!calm) clock += dt;
    const ease = calm ? 1 : 1 - Math.exp(-dt * 5);
    lean.x += ((pointer.x > -1e3 ? (pointer.x / w) * 2 - 1 : 0) - lean.x) * ease * 0.6;
    lean.y += ((pointer.y > -1e3 ? (pointer.y / h) * 2 - 1 : 0) - lean.y) * ease * 0.6;
    // Moving across the word works the tear open and shut.
    torn = gathering ? 0.16 : calm ? 0.02 : 0.03 + 0.045 * Math.max(0, lean.x) + 0.008 * Math.sin(clock * 0.7);
    tear += (torn - tear) * ease * 0.7;
    seals.forEach((s, i) => {
      const home = places[i]!;
      if (!s.r) Object.assign(s, home);
      let x = home.x + (calm ? 0 : Math.sin(clock * 0.5 + i * 1.9) * home.r * 0.1);
      let y = home.y + (calm ? 0 : Math.cos(clock * 0.62 + i * 2.3) * home.r * 0.12);
      if (gathering && glass) {
        // Circle the card while the chain works.
        const turn = clock * 1.1 + (i * Math.PI * 2) / 3;
        x = glass.x + Math.cos(turn) * glass.w * 1.04;
        y = glass.y + Math.sin(turn) * glass.h * 1.04;
      } else if (gathering && i) {
        const turn = clock * 1.5 + (i * Math.PI * 2) / 3;
        x = places[0]!.x + Math.cos(turn) * places[0]!.r * 1.12;
        y = places[0]!.y + Math.sin(turn) * places[0]!.r * 1.12;
      } else if (!calm) {
        const dx = pointer.x - x, dy = pointer.y - y;
        const pull = Math.exp(-(dx * dx + dy * dy) / (home.r * home.r * 5)) * (front ? (i ? 0.3 : 0.12) : 0.1);
        x += dx * pull;
        y += dy * pull;
      }
      s.swell += ((pointer.over === i ? 1.07 : 1) - s.swell) * ease;
      s.x += (x - s.x) * ease;
      s.y += (y - s.y) * ease;
      s.r = home.r * s.swell;
      s.lit += (s.goal - s.lit) * ease * 0.8;
    });
    onMove?.(seals);
    if (gl) {
      gl.uniform2f(at.size!, w, h);
      gl.uniform1f(at.dpr!, canvas.width / w);
      gl.uniform1f(at.time!, clock);
      gl.uniform1f(at.tear!, tear);
      gl.uniform1f(at.cut!, cut);
      gl.uniform1f(at.hole!, hole);
      gl.uniform2f(at.pivot!, pivot[0]!, pivot[1]!);
      gl.uniform2f(at.light!, lean.x, lean.y);
      gl.uniform1i(at.many!, seals.length);
      gl.uniform1i(at.mood!, ['front', 'page', 'sheet', 'stage'].indexOf(mood));
      gl.uniform4f(at.pane!, glass?.x ?? 0, glass?.y ?? 0, glass?.w ?? 0, glass?.h ?? 0);
      gl.uniform1f(at.corner!, glass?.corner ?? 0);
      if (seals.length) gl.uniform4fv(at.seals!, seals.flatMap((s, i) => [s.x, s.y, s.r, lobes[i]!]));
      if (seals.length) gl.uniform2fv(at.state!, seals.flatMap((s, i) => [s.lit, clock * (i % 2 ? 0.25 : -0.2)]));
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    }
    // With reduced motion, settle and then stop drawing.
    if (!document.hidden && (!calm || quiet++ < 4)) frame = requestAnimationFrame(draw);
  };
  function wake() {
    quiet = 0;
    if (!frame && !gone) frame = requestAnimationFrame(draw);
  }

  const hit = (x: number, y: number) => seals.findIndex((s) => Math.hypot(x - s.x, y - s.y) < s.r);
  const move = (e: PointerEvent) => {
    if (e.pointerType !== 'mouse') return;
    const box = canvas.getBoundingClientRect();
    pointer.x = e.clientX - box.left;
    pointer.y = e.clientY - box.top;
    pointer.over = hit(pointer.x, pointer.y);
    if (front) host.style.cursor = pointer.over > 0 ? 'pointer' : '';
  };
  const leave = () => Object.assign(pointer, { x: -1e4, y: -1e4, over: -1 });
  const click = (e: MouseEvent) => {
    if ((e.target as Element).closest('button, a')) return;
    const box = canvas.getBoundingClientRect();
    const seal = hit(e.clientX - box.left, e.clientY - box.top);
    if (seal >= 0) onPick?.(seal);
  };
  const seen = () => document.hidden || wake();
  canvas.addEventListener('webglcontextlost', () => {
    canvas.style.visibility = 'hidden';
    if (!gone) onLost?.();
  });
  addEventListener('pointermove', move);
  document.documentElement.addEventListener('pointerleave', leave);
  host.addEventListener('click', click);
  document.addEventListener('visibilitychange', seen);
  const watch = new ResizeObserver(layout);
  watch.observe(canvas);
  if (front) void document.fonts.load('700 100px "Archivo Variable"', 'Stub').then(() => gone || layout());

  return {
    lit: (next) => {
      next.forEach((v, i) => (seals[i]!.goal = v));
      wake();
    },
    gather: (on) => {
      gathering = on;
      wake();
    },
    stop: () => {
      gone = true;
      cancelAnimationFrame(frame);
      watch.disconnect();
      removeEventListener('pointermove', move);
      document.documentElement.removeEventListener('pointerleave', leave);
      host.removeEventListener('click', click);
      document.removeEventListener('visibilitychange', seen);
      gl?.getExtension('WEBGL_lose_context')?.loseContext();
    },
  };
}
