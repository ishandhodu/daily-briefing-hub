// Animated sky behind the clock: the Firmament gradient from GetLayers (getlayers.ai),
// ported from its single-file WebGL2 master. The shader and the motion values in CONFIG are
// the asset's own; the hub changes only its look: the palette (by time of day), the tilt
// and the vignette, each marked below.
// If WebGL2 is missing, the CSS gradient on .hero shows instead.
(function () {
  var host = document.getElementById('now');
  var canvas = document.getElementById('sky');
  if (!host || !canvas) return;

  var CONFIG = {
    bgColor:  '#0a0a0c',
    colorA:   '#3a3fa8',
    colorB:   '#8b3fd9',
    colorC:   '#e0409a',
    colorD:   '#ffd9ee',
  
    // ---- one axis, and where the light sits on it
    speed:           0.33,      // the house value — the SAME in every gradient. Do not re-tune it per file
    tilt:            4.71,      // hub: turned upright so the glow sits on the horizon under the clock (asset ships 3.10)
    lean:           0.045,      // and it leans, slowly, so it is never a ruled line
    horizon:         0.300,     // pushed, so the right half stays on the ground colour
    breathe:        0.055,
    spread:          1.050,      // and a quick falloff, so the bloom is a core and not a wash
    curve:           1.70,      // above 1 the floor is crushed and the top keeps a long rolloff
  
    // ---- the only thing in it
    warp:            0.13,      // one field, at one scale, doing almost nothing
    scale:           0.55,
    drift:          0.085,
    roughness:       0.42,
    lacunarity:      2.05,
  
    // ---- the grade
    contrast:        1.06,
    midpoint:        0.46,
    sink:            0.16,
    glow:            0.20,
  
    // ---- the surface
    grain:          0,        // off by default — house grain, turn it up to taste
    grainAnim:      0,        // 0 static · 1 re-seeds the grain like film
    dither:          1.35,      // a sky is the worst case there is for 8-bit banding
    vignette:        0.12,      // hub: softened so the panel edges don't go black on a light page (asset ships 0.50)
  
    // ---- what the hand does
    steer:           0.16,      // the hand leans the whole sky
    raise:           0.22,      // and raises or drops the horizon under it
    pourRadius:      0.55,      // how wide the well under the hand is
    pour:            0.42,      // how hard the field is drawn into it — colour pools, it does not slide
    smear:           0.60,      // how far a stroke drags that pool along the line of travel
    infuse:          0.16,      // how much of the top of the palette seeps in under the hand
    cursor:          1,         // 1 follows the hand · 0 ignores it (fully ambient)
    parallax:        0.0017,
  
    maxDpr:           1.0       // 1x by default. raise it only if the look demands it
  }

  // One palette per time of day, adapted from Firmament's saved rolls, kept deep enough
  // that white type stays readable on top.
  var SKIES = {
    dawn:  { bgColor: '#2a1a5e', colorA: '#5b3a9e', colorB: '#b84f7a', colorC: '#e57a55', colorD: '#f59a70' },
    day:   { bgColor: '#1554b5', colorA: '#1d66cc', colorB: '#1f6fe0', colorC: '#3b8ff0', colorD: '#6aaef5' },
    dusk:  { bgColor: '#0b1640', colorA: '#1e3a8a', colorB: '#b23c0c', colorC: '#e8650f', colorD: '#f08a3a' },
    night: { bgColor: '#010b24', colorA: '#0a2a7a', colorB: '#1a4ac0', colorC: '#2e5fe0', colorD: '#7f9fe8' }
  };

  function hexToVec3(hex) {
    var n = parseInt(hex.slice(1), 16);
    return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
  }

  var gl = canvas.getContext('webgl2', { alpha: false, antialias: false, depth: false, stencil: false, powerPreference: 'low-power' });
  if (!gl) return;

  var VERT = `#version 300 es
  void main() {
    vec2 p = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2);
    gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
  }`
  
  /* ====== THE SHADER — ⭐ the only part that changes between gradients ====== */
  var FRAG = `#version 300 es
  precision highp float;
  out vec4 fragColor;
  
  uniform vec2  iResolution;
  uniform float iTime;
  uniform vec2  iMouse;          // aspect-corrected units, same space as uv
  uniform vec2  iLead;           // the pointer's lead node — ahead of iMouse while the hand moves
  uniform float uPourRadius, uPour, uSmear, uInfuse;
  
  uniform vec3  uBg, uColorA, uColorB, uColorC, uColorD;
  uniform float uSpeed, uTilt, uLean, uHorizon, uBreathe, uSpread;
  uniform float uCurve, uWarp, uScale, uDrift, uRoughness, uLacunarity;
  uniform float uContrast, uMidpoint, uSink, uGlow, uGrain, uDither;
  uniform float uVignette, uSteer, uRaise, uParallax;
  
  #define OCTAVES 3
  
  vec2 hash2(vec2 p) {
    p = vec2(dot(p, vec2(127.1, 311.7)), dot(p, vec2(269.5, 183.3)));
    return -1.0 + 2.0 * fract(sin(p) * 43758.5453123);
  }
  
  float snoise(vec2 p) {
    const float K1 = 0.366025404, K2 = 0.211324865;
    vec2 i = floor(p + (p.x + p.y) * K1);
    vec2 a = p - i + (i.x + i.y) * K2;
    float m = step(a.y, a.x);
    vec2 o = vec2(m, 1.0 - m);
    vec2 b = a - o + K2;
    vec2 c = a - 1.0 + 2.0 * K2;
    vec3 h = max(0.5 - vec3(dot(a, a), dot(b, b), dot(c, c)), 0.0);
    vec3 n = h * h * h * h * vec3(dot(a, hash2(i)), dot(b, hash2(i + o)), dot(c, hash2(i + 1.0)));
    return dot(n, vec3(70.0));
  }
  
  float fbm(vec2 p) {
    float v = 0.0, amp = 0.5;
    for (int i = 0; i < OCTAVES; i++) {
      v += amp * snoise(p);
      p *= uLacunarity;
      amp *= uRoughness;
    }
    return v;
  }
  
  vec3 ramp4(float t) {
    vec3 c = mix(uColorA, uColorB, smoothstep(0.00, 0.36, t));
    c = mix(c, uColorC, smoothstep(0.32, 0.70, t));
    c = mix(c, uColorD, smoothstep(0.66, 1.00, t));
    return c;
  }
  
  // triangular-PDF dither — the only reliable cure for 8-bit gradient banding
  float triDither(vec2 fc) {
    float a = fract(sin(dot(fc, vec2(12.9898, 78.233))) * 43758.5453);
    float b = fract(sin(dot(fc + 17.0, vec2(12.9898, 78.233))) * 43758.5453);
    return (a + b - 1.0) / 255.0;
  }
  
  vec2 rot(vec2 p, float a) { float s = sin(a), c = cos(a); return mat2(c, -s, s, c) * p; }
  
  
  // THE SIMPLEST THING IN THE COLLECTION, ON PURPOSE. One axis, one ramp along it, and a single
  // field at a single scale allowed thirteen per cent of a say. Everything that makes a sky is in
  // the CURVE: above one it crushes the ground and leaves the top a long, slow rolloff, which is
  // the whole difference between this and the linear ramp a stylesheet would give you. The other
  // thing that separates them is the dither, because a screen-wide smooth ramp in a dark blue is
  // the exact worst case an eight-bit framebuffer has.
  
  // ---- house grain. ONE look across the collection: an integer hash (no sin() streaks),
  // triangular so it reads as film rather than static, weighted into the midtones so it
  // never crusts a black or a white. Static by default; uGrainAnim re-seeds it 24×/s.
  uniform float uGrainAnim;
  float houseGrain(vec2 fc) {
    uvec2 q = uvec2(fc) * uvec2(1597334677u, 3812015801u)
            + uint(floor(iTime * 24.0 * uGrainAnim)) * 2654435769u;
    uint n = q.x ^ q.y; n = n * 1664525u + 1013904223u; n ^= n >> 16u; n *= 2246822519u; n ^= n >> 13u;
    float a = float(n & 0xffffu) / 65535.0;
    n *= 3266489917u; n ^= n >> 16u;
    float b = float(n & 0xffffu) / 65535.0;
    return a + b - 1.0;
  }
  void main() {
    vec2 uv = (gl_FragCoord.xy - 0.5 * iResolution) / iResolution.y;
    float t = iTime * uSpeed;
  
  
    // ---- transfusion. The hand is not a lens and not a shift: it is a pour. Across a wide,
    // soft well the field's own coordinates are drawn INTO the cursor, so colour pools there
    // instead of sliding past; the stroke (lead minus body) drags that pool along the line
    // of travel, like pigment pulled by a wet brush; and the tone under the hand is infused
    // with the top of the palette. All of it rides on iMouse's lag, which is what makes it
    // arrive a beat late and settle — felt, not tracked.
    vec2 tfD = uv - iMouse;
    vec2 tfStroke = iLead - iMouse;
    float tfR2 = max(1e-4, uPourRadius * uPourRadius);
    float tfWell = exp(-dot(tfD, tfD) / tfR2);
    float tfWide = exp(-dot(tfD, tfD) / (tfR2 * 3.0));
    vec2 tfPour = -tfD * tfWell * uPour + tfStroke * tfWide * uSmear;
    float tfInfuse = tfWide * uInfuse * (0.55 + 0.45 * smoothstep(0.0, 0.12, length(tfStroke)));
    vec2 p = uv + tfPour - iMouse * uParallax;
  
    float a = uTilt + sin(t * 0.11) * uLean + iMouse.x * uSteer;
    float axis = dot(p, vec2(cos(a), sin(a)));
    float horizon = uHorizon + sin(t * 0.08 + 1.9) * uBreathe - iMouse.y * uRaise;
  
    float air = fbm(p * uScale + vec2(t * uDrift, -t * uDrift * 0.6));
    float h = clamp(0.5 + (axis - horizon) * uSpread + air * uWarp + tfInfuse, 0.0, 1.0);
  
    float f = pow(h, max(0.05, uCurve));
    f = clamp((f - uMidpoint) * uContrast + 0.5, 0.0, 1.0);
  
  
    vec3 col = ramp4(f);
    col += uColorD * uGlow * pow(f, 4.0);
    col = mix(uBg, col, smoothstep(0.0, max(0.01, uSink), f) * 0.90 + 0.10);
  
    col *= 1.0 - uVignette * dot(uv, uv);
    { float hgL = clamp(dot(col, vec3(0.299, 0.587, 0.114)), 0.0, 1.0);
      col += houseGrain(gl_FragCoord.xy) * uGrain * mix(1.0, 4.0 * hgL * (1.0 - hgL), 0.6); }
    col += triDither(gl_FragCoord.xy) * uDither;
  
    fragColor = vec4(clamp(col, 0.0, 1.0), 1.0);
  }
  `

  function compile(type, src) {
    var sh = gl.createShader(type);
    gl.shaderSource(sh, src);
    gl.compileShader(sh);
    if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(sh));
    return sh;
  }
  var program;
  try {
    program = gl.createProgram();
    gl.attachShader(program, compile(gl.VERTEX_SHADER, VERT));
    gl.attachShader(program, compile(gl.FRAGMENT_SHADER, FRAG));
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program));
  } catch (e) {
    return; // keep the CSS gradient
  }
  gl.useProgram(program);
  gl.bindVertexArray(gl.createVertexArray());

  var LOC = {};
  function loc(n) { return n in LOC ? LOC[n] : (LOC[n] = gl.getUniformLocation(program, n)); }
  function u1f(n, v) { gl.uniform1f(loc(n), v); }
  function u2f(n, x, y) { gl.uniform2f(loc(n), x, y); }
  function u3c(n, hex) { var c = hexToVec3(hex); gl.uniform3f(loc(n), c[0], c[1], c[2]); }

  var NUMS = ['speed', 'tilt', 'lean', 'horizon', 'breathe', 'spread', 'curve', 'warp', 'scale', 'drift',
    'roughness', 'lacunarity', 'contrast', 'midpoint', 'sink', 'glow', 'grain', 'grainAnim', 'dither',
    'vignette', 'steer', 'raise', 'parallax', 'pourRadius', 'pour', 'smear', 'infuse'];
  function applyConfig() {
    u3c('uBg', CONFIG.bgColor);
    u3c('uColorA', CONFIG.colorA);
    u3c('uColorB', CONFIG.colorB);
    u3c('uColorC', CONFIG.colorC);
    u3c('uColorD', CONFIG.colorD);
    NUMS.forEach(function (k) { u1f('u' + k.charAt(0).toUpperCase() + k.slice(1), CONFIG[k]); });
  }

  function resize() {
    var dpr = Math.min(window.devicePixelRatio || 1, CONFIG.maxDpr);
    var r = host.getBoundingClientRect();
    var w = Math.max(1, Math.round(r.width * dpr));
    var h = Math.max(1, Math.round(r.height * dpr));
    if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
    gl.viewport(0, 0, w, h);
    u2f('iResolution', w, h);
  }

  // The pointer only steers the sky while it is over the panel; elsewhere it eases back.
  var mouse = { x: 0, y: 0, ax: 0, ay: 0, tx: 0, ty: 0 };
  host.addEventListener('pointermove', function (e) {
    var r = host.getBoundingClientRect();
    mouse.tx = ((e.clientX - r.left) / r.width - 0.5) * (r.width / r.height);
    mouse.ty = 0.5 - (e.clientY - r.top) / r.height;
  }, { passive: true });
  host.addEventListener('pointerleave', function () { mouse.tx = 0; mouse.ty = 0; }, { passive: true });

  var still = window.matchMedia('(prefers-reduced-motion: reduce)');
  var visible = true;
  new IntersectionObserver(function (es) { visible = es[0].isIntersecting; }, { threshold: 0 }).observe(canvas);

  var prevT = performance.now(), clock = 0;
  function draw() {
    u1f('iTime', clock);
    u2f('iMouse', mouse.x, mouse.y);
    u2f('iLead', mouse.ax, mouse.ay);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }
  if (window.ResizeObserver) new ResizeObserver(function () { resize(); draw(); }).observe(host);

  function frame(now) {
    requestAnimationFrame(frame);
    var raw = now - prevT;
    prevT = now;
    if (!visible || document.hidden || still.matches) return;
    var ms = raw > 50 ? 50 : raw < 4.167 ? 4.167 : raw;
    var s = ms > 36.7 ? 2.2 : ms * 0.06;
    clock += ms * 0.001;
    var kLead = 0.105 * s, kBody = 0.043 * s;
    mouse.ax += (mouse.tx - mouse.ax) * kLead;
    mouse.ay += (mouse.ty - mouse.ay) * kLead;
    mouse.x += (mouse.ax - mouse.x) * kBody;
    mouse.y += (mouse.ay - mouse.y) * kBody;
    draw();
  }

  var current = '';
  // Called by app.js on each clock tick; repaints only when the hour moves to a new sky.
  window.setSky = function (name) {
    if (name === current || !SKIES[name]) return;
    current = name;
    var p = SKIES[name];
    for (var k in p) CONFIG[k] = p[k];
    applyConfig();
    draw();
  };

  resize();
  window.setSky(host.getAttribute('data-sky') || 'day');
  host.classList.add('has-sky');
  requestAnimationFrame(frame);
})();
