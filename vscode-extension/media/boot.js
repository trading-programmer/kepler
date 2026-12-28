// media/boot.js — how Kepler comes up: the first orbit opened after a start begins in the dark, a light goes on, everything
// Kepler knows flies in and becomes Kepler itself — one light a memory, as many as there are —, its systems come on around
// it by their names, then the camera draws back, the figure takes its place in the orbit and a wave of light uncovers the
// page that has been loading underneath all the while. Nothing in it is made up: numbers, names and the greeting are this
// Kepler's own. Any key or click ends it.
//   The lights are drawn from the figure's own picture (media/mascot.webp), seen where the page's figure is, so they land
// on it. Before the setup it is the Earth at night instead, without a light yet (hello): sky/lights.bin, land as an even net,
// cities by their brightness (made by scripts/build-boot.py), seen from where media/globe.js sees it. One WebGL canvas over
// the page holds all of it: what is dark there is its own alpha, so the page shows through without being touched.
//
// KeplerBoot.play({ host, lights, view, sun, place, facts, story, fonts, clock }) → { done: Promise, skip(), frame(T) }
//   host: the element to cover; lights: ArrayBuffer; view: { E, N, F }; sun: the angle on screen the light comes from;
//   place(): where it ends on the page, { x, y, r } in CSS px of the host; facts: how many memories; story: { name,
//   version, systems: [name], calls: [{ n | text, unit, label, side, late? }], greeting, line }; ready(): whether the page may be
//   uncovered; at: other times; wake: the words that ask for a click before it begins; say: [{ from, to, text }] in the
//   middle of it; first: when the only light goes on, for one who has no memories yet; shape: { net, dots }
//   instead of the Earth (free: not a ball; bare: no air around it), cold and warm its colours. start(…): on the orbit's own page.
(() => {
  const RADII = 4.17, TAN = Math.tan(Math.asin(1 / RADII)); // as in media/globe.js
  const clamp = (x, a = 0, b = 1) => Math.max(a, Math.min(b, x)), mix = (a, b, k) => a + (b - a) * k;
  const step = (a, b, x) => { const k = clamp((x - a) / (b - a)); return k * k * (3 - 2 * k); };
  const inOut = (k) => (k < 0.5 ? 4 * k * k * k : 1 - (-2 * k + 2) ** 3 / 2), out = (k) => 1 - (1 - k) ** 3;

  // When what happens, in seconds. HOLD: here it waits until the page can be uncovered.
  const USUAL = { rush: 0.75, rushed: 3.3, systems: 3.15, dawn: 3.5, hold: 5.0, back: 5.05, placed: 6.2, wave: 6.12, waved: 7.15, greet: 6.35, end: 9.2 };
  // The very first time, before the setup: slower, with words, and an Earth without a light.
  const HOLD_MS = 3500; // so long it waits for the page's sessions
  const FIRST = { ...USUAL, hold: 11.4, back: 11.5, placed: 12.65, wave: 12.57, waved: 13.6, greet: 99, end: 13.9 }, FIRST_LIGHT = 8.3;

  const POINTS = `#version 300 es
  precision highp float;
  layout(location=0) in vec3 at0; layout(location=1) in vec4 seed;
  uniform float T, spin, R, dpr, light, size, gone, ball; uniform vec2 centre, res; uniform vec3 E, N, F, cold, warm, dim;
  out vec3 col;
  const float PI = 3.14159265, D = ${RADII.toFixed(3)}, TANE = ${TAN.toFixed(6)};
  void main() {
    float c0 = cos(spin), s0 = sin(spin);
    vec3 P = vec3(at0.x * c0 - at0.y * s0, at0.x * s0 + at0.y * c0, at0.z), p = vec3(dot(P, E), dot(P, N), dot(P, F));
    // Where it comes from: a galaxy with two arms and a bright middle, turning faster inside; the inner ones leave first.
    float far = pow(seed.w, .72), rr = mix(.10, 6.6, far), wide = (seed.x + seed.y - 1.);
    float a = step(.5, seed.z) * PI + fract(seed.z * 2.) * .75 + wide * (1.1 - far * .55) + 2.35 * log(rr + .55);
    float start = ${USUAL.rush.toFixed(2)} + .45 + far * .75 + seed.x * .30, k = clamp((T - start) / (.95 + seed.y * .5), 0., 1.), e = k * k * (3. - 2. * k);
    a -= (T - .3) * 1.15 / (.55 + rr * .42) * (1. + e * 1.5);
    float thick = (fract(seed.x * 7.3) - .5) * (.10 + .75 * exp(-rr * 1.7) + rr * .035), y0 = sin(a) * rr;
    const float TILT = 1.17;
    vec3 s = vec3(cos(a) * rr, y0 * cos(TILT) + thick * sin(TILT), y0 * sin(TILT) - thick * cos(TILT) - 2.6);
    float roll = -.30 * (1. - e); s.xy = mat2(cos(roll), sin(roll), -sin(roll), cos(roll)) * s.xy;
    vec3 q = mix(s, p, e); q += normalize(vec3(-q.y, q.x, .001)) * sin(e * PI) * (.35 + .5 * seed.y);   // in a curve, not on a line
    float w = D - q.z;
    vec2 at = centre + vec2(q.x, -q.y) / (w * TANE) * R;
    gl_Position = vec4(at / res * 2. - 1., 0., 1.); gl_Position.y *= -1.;
    float back = ball * e * smoothstep(.02, -.10, p.z - 1. / D);          // on the far side of the globe
    float glow = mix(1., mix(.16, 0., smoothstep(3.2, 4.2, T)), back);
    float on = smoothstep(.40 + far * .45, .95 + far * .55, T), tw = .72 + .28 * sin(T * (3. + 9. * seed.y) + seed.x * 40.);
    float hit = exp(-pow((k - 1.) * 9., 2.)) * step(.001, k) * (1. - smoothstep(3.4, 3.9, T));   // it flares as it lands
    vec3 sky = mix(mix(vec3(1., .86, .70), cold, smoothstep(.02, .34, far)), vec3(.62, .52, 1.), .35 * step(.8, seed.y) * far) * (1.5 - .5 * far);
    vec3 c = light > .5 ? mix(sky, warm, smoothstep(.72, 1., e)) * (1. + hit * .9) : mix(sky * .62, dim, e);
    col = c * glow * on * tw * (light > .5 ? 1. : .66) * (1. - gone) * step(.12, w);
    float px = (light > .5 ? mix(1.75, 1.05, e) : mix(1.25, 1., e)) * mix(1., size, e) * clamp(D / w, .5, 7.) * dpr * mix(1., R / (260. * dpr), e * .7);
    gl_PointSize = clamp(px * 3.2, 2., 42. * dpr);
  }`;
  const DOT = `#version 300 es
  precision mediump float; in vec3 col; out vec4 o;
  void main() { vec2 d = gl_PointCoord * 2. - 1.; float r = dot(d, d); if (r > 1.) discard; o = vec4(col * (exp(-r * 9.) * 1.15 + exp(-r * 2.8) * .16), 1.); }`;
  const FULL = `#version 300 es
  out vec2 uv; void main() { vec2 p = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2); uv = p; gl_Position = vec4(p * 2. - 1., 0., 1.); }`;
  const FADE = `#version 300 es
  precision mediump float; in vec2 uv; out vec4 o; uniform sampler2D tex; uniform float keep; void main() { o = vec4(texture(tex, uv).rgb * keep, 1.); }`;
  const BLUR = `#version 300 es
  precision mediump float; in vec2 uv; out vec4 o; uniform sampler2D tex; uniform vec2 dir;
  uniform float most; vec3 at(vec2 p) { vec3 c = texture(tex, p).rgb; return c * min(1., most / max(max(c.r, max(c.g, c.b)), .001)); }
  void main() { vec3 c = at(uv) * .227; for (int i = 1; i < 5; i++) { float w = i == 1 ? .195 : i == 2 ? .122 : i == 3 ? .054 : .016, k = float(i) * 1.6;
    c += (at(uv + dir * k) + at(uv - dir * k)) * w; } o = vec4(c, 1.); }`;
  // All of it together, over the page: light is added (alpha 0), the dark is the canvas' own.
  const SCENE = `#version 300 es
  precision highp float; in vec2 uv; out vec4 o;
  uniform sampler2D tex, bloom; uniform vec2 res, centre; uniform float T, R, dpr, sun, dawn, solid, open, wave, waveOn, star; uniform vec3 cold, warm, haze;
  float hash(vec2 p) { p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
  void main() {
    vec2 px = vec2(uv.x, 1. - uv.y) * res, v = px - centre; float d = length(v), n = d / R, ang = atan(v.y, v.x);
    vec3 c = texture(tex, uv).rgb * 1.5 + texture(bloom, uv).rgb * 1.5;
    // the globe: a dark ball the lights lie on, air at its limb, the dawn that runs along it
    float in_ = smoothstep(1., 1. - 2.5 / R, n), rim = pow(clamp(n, 0., 1.), 14.) * in_ + exp(-max(d - R, 0.) / (R * .055)) * (1. - in_);
    float to = cos(ang - sun), day = pow(clamp(to * .5 + .5, 0., 1.), mix(60., 5., dawn));
    vec3 air = haze * rim * (.24 + 1.5 * day * dawn) * solid;
    vec3 gold = warm * pow(clamp(to * .5 + .5, 0., 1.), 160.) * (exp(-abs(d - R) / (R * .10)) * 1.1 + exp(-abs(d - R) / (R * .018)) * 2.) * dawn * solid;
    vec3 lit = haze * .23 * in_ * solid * (.35 + .65 * smoothstep(-.4, 1., to) * dawn);
    c = c + air + gold + lit;
    // the first light, and the wave that uncovers the page
    vec3 first = vec3(.62, .82, 1.) * (exp(-d * d / (90. * dpr * dpr)) * 2.4 + exp(-abs(v.y) / (1.1 * dpr)) * exp(-abs(v.x) / (res.x * .13 * star + 1.)) * .9 + exp(-d / (46. * dpr)) * .35);
    c += first * star;
    vec2 cell = floor(px / (18. * dpr)); float h = hash(cell), front = d + (h - .5) * 130. * dpr - wave;
    float ring = exp(-pow((d - wave) / (9. * dpr), 2.)) * 1.1 + exp(-abs(d - wave) / (70. * dpr)) * .28;
    vec2 in2 = abs(fract(px / (18. * dpr)) - .5); float edge = smoothstep(.40, .5, max(in2.x, in2.y));
    float near = exp(-pow(front / (60. * dpr), 2.));
    c += (cold * 1.05 * ring + cold * vec3(.6, .74, 1.) * near * (edge * .55 + step(.86, h) * .28)) * waveOn;
    float veil = waveOn > 0. ? smoothstep(-6. * dpr, 6. * dpr, front) : 1.;
    veil *= 1. - open * smoothstep(1.02, 1. - 3. / R, n);                 // the page's own globe shows through its place first
    c = 1. - exp(-c * 1.25);
    c += (hash(px + T) - .5) / 255.;
    o = vec4(max(c, 0.), veil);
  }`;

  function program(gl, vs, fs) {
    const p = gl.createProgram();
    for (const [type, src] of [[gl.VERTEX_SHADER, vs], [gl.FRAGMENT_SHADER, fs]]) {
      const s = gl.createShader(type);
      gl.shaderSource(s, src);
      gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s));
      gl.attachShader(p, s);
    }
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p));
    const at = {};
    for (let i = 0, n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS); i < n; i++) { const { name } = gl.getActiveUniform(p, i); at[name] = gl.getUniformLocation(p, name); }
    return { p, at };
  }

  // The Earth's points in space, from the file of longitudes and latitudes: { net: land, dots: its cities }.
  function earth(file) {
    const [n, m] = new Uint16Array(file, 0, 2), places = (from, count) => {
      const ll = new Int16Array(file, from, count * 2), out3 = new Float32Array(count * 3);
      for (let i = 0; i < count; i++) {
        const lon = (ll[i * 2] / 32767) * Math.PI, lat = ((ll[i * 2 + 1] / 32767) * Math.PI) / 2;
        out3.set([Math.cos(lat) * Math.cos(lon), Math.cos(lat) * Math.sin(lon), Math.sin(lat)], i * 3);
      }
      return out3;
    };
    return { net: places(4, n), dots: places(4 + n * 4, m) };
  }

  function play({ host, lights, at: AT = USUAL, wake = null, say = [], first = null, shape = null, cold = [0.42, 0.70, 1], warm = [1, 0.74, 0.42], view, sun = -2.4, place, facts, story, fonts = {}, ready = () => true, still = false, sound: heard = null, began = () => {} }) {
    const box = document.createElement("div");
    box.className = "boot";
    box.setAttribute("role", "status");
    box.innerHTML = '<canvas class="boot-sky"></canvas><canvas class="boot-hud"></canvas><div class="boot-hello"><b></b><span></span></div><div class="boot-say"></div>';
    const [sky, hudC] = box.querySelectorAll("canvas"), hello = box.querySelector(".boot-hello"), words = box.querySelector(".boot-say");
    hello.querySelector("b").textContent = story.greeting ?? "";
    host.append(box);
    const gl = sky.getContext("webgl2", { alpha: true, premultipliedAlpha: true, antialias: false, powerPreference: "high-performance" });
    if (!gl?.getExtension("EXT_color_buffer_float")) { box.remove(); return null; } // no such graphics here: the page just shows
    const g = hudC.getContext("2d");
    const W = box.clientWidth, H = box.clientHeight, dpr = Math.min(window.devicePixelRatio || 1, Math.sqrt(3.4e6 / (W * H))), hd = Math.min(2, window.devicePixelRatio || 1);
    sky.width = Math.round(W * dpr); sky.height = Math.round(H * dpr);
    hudC.width = Math.round(W * hd); hudC.height = Math.round(H * hd);

    // The Earth's air and its land are bluer than the light; a theme's are its own colour, softer.
    const tint = (k) => cold.map((c, i) => c * (shape ? 0.8 * Math.max(...k) : k[i])), haze = tint([0.48, 0.67, 1]), dim = shape?.free ? cold : tint([0.38, 0.43, 0.62]);
    const pts = program(gl, POINTS, DOT), fade = program(gl, FULL, FADE), blur = program(gl, FULL, BLUR), scene = program(gl, FULL, SCENE);
    const { net, dots } = shape ?? earth(lights), nLand = net.length / 3, some = Math.min(dots.length / 3, Math.max(0, facts));
    // The only light: a city left of the middle of the side one sees.
    if (first !== null) {
      const look = [0, 1, 2].map((k) => view.F[k] * 0.93 - view.E[k] * 0.22 + view.N[k] * 0.28);
      let best = 0, most = -2;
      for (let i = 0; i < dots.length; i += 3) { const d = dots[i] * look[0] + dots[i + 1] * look[1] + dots[i + 2] * look[2]; if (d > most) { most = d; best = i; } }
      dots.copyWithin(0, best, best + 3);
    }
    const vao = (places, salt) => {
      const n = places.length / 3;
      const a = gl.createVertexArray();
      gl.bindVertexArray(a);
      gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
      gl.bufferData(gl.ARRAY_BUFFER, places, gl.STATIC_DRAW);
      gl.enableVertexAttribArray(0);
      gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 0, 0);
      const seed = new Float32Array(n * 4);
      let x = 1234567 + salt;
      for (let i = 0; i < seed.length; i++) { x = (Math.imul(x, 1103515245) + 12345) & 0x7fffffff; seed[i] = (x >> 8) / 0x7fffff; }
      gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
      gl.bufferData(gl.ARRAY_BUFFER, seed, gl.STATIC_DRAW);
      gl.enableVertexAttribArray(1);
      gl.vertexAttribPointer(1, 4, gl.FLOAT, false, 0, 0);
      return a;
    };
    const land = vao(net, 1), cities = vao(dots, 77777), none = gl.createVertexArray();
    const surface = (w, h) => {
      const tex = gl.createTexture(), fb = gl.createFramebuffer();
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA16F, w, h);
      for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, k, v);
      gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
      return { tex, fb, w, h };
    };
    let now = surface(sky.width, sky.height), was = surface(sky.width, sky.height);
    const sw = Math.ceil(sky.width / 4), sh = Math.ceil(sky.height / 4), b1 = surface(sw, sh), b2 = surface(sw, sh);
    const full = (prog, to, set) => {
      gl.bindFramebuffer(gl.FRAMEBUFFER, to?.fb ?? null);
      gl.viewport(0, 0, to?.w ?? sky.width, to?.h ?? sky.height);
      gl.useProgram(prog.p);
      gl.bindVertexArray(none);
      set(prog.at);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    };
    const use = (unit, tex, loc) => { gl.activeTexture(gl.TEXTURE0 + unit); gl.bindTexture(gl.TEXTURE_2D, tex); gl.uniform1i(loc, unit); };

    // Where the globe stands at T: large in the middle, then drawn back to its place in the page.
    const big = Math.min(H * 0.30, W * 0.21);
    let home = place();
    function globe(T) {
      const k = inOut(clamp((T - AT.back) / (AT.placed - AT.back)));
      if (k > 0) home = place() ?? home;
      const breath = 1 + 0.035 * step(AT.rushed - 0.6, AT.back, T);
      return { k, x: mix(W / 2, home.x, k), y: mix(H * 0.47, home.y, k), r: Math.exp(mix(Math.log(big * breath), Math.log(home.r), k)) };
    }

    function light(T, dt) {
      const o = globe(T), cx = o.x * dpr, cy = o.y * dpr, R = o.r * dpr;
      const spin = 2.6 * (1 - out(clamp(T / AT.back))) ** 1.6, gone = step(AT.placed - 0.12, AT.placed + 0.16, T);
      full(fade, now, (at) => { use(0, was.tex, at.tex); gl.uniform1f(at.keep, Math.exp(-dt / mix(0.10, 0.035, step(2.6, 3.4, T)))); });
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.ONE, gl.ONE);
      gl.useProgram(pts.p);
      const u = pts.at, gain = clamp(dt * 60, 0.3, 2); // as bright at 30 frames a second as at 144
      gl.uniform1f(u.T, T); gl.uniform1f(u.ball, shape?.free ? 0 : 1); gl.uniform1f(u.spin, spin); gl.uniform1f(u.R, R); gl.uniform1f(u.dpr, dpr); gl.uniform1f(u.gone, 1 - (1 - gone) * gain * 0.62);
      gl.uniform2f(u.centre, cx, cy); gl.uniform2f(u.res, sky.width, sky.height);
      for (const k of ["E", "N", "F"]) gl.uniform3fv(u[k], view[k]);
      gl.uniform3fv(u.cold, cold); gl.uniform3fv(u.warm, warm); gl.uniform3fv(u.dim, dim);
      gl.uniform1f(u.light, 0); gl.uniform1f(u.size, 1); gl.bindVertexArray(land); gl.drawArrays(gl.POINTS, 0, nLand);
      const n = first === null ? some : T >= first ? 1 : 0;
      gl.uniform1f(u.light, 1); gl.uniform1f(u.size, first === null ? clamp(Math.sqrt(7000 / Math.max(1, some)), 1, 2.6) : 4 + 9 * Math.exp(-(T - first) * 2.4)); gl.bindVertexArray(cities); gl.drawArrays(gl.POINTS, 0, n);
      gl.disable(gl.BLEND);
      full(blur, b1, (at) => { use(0, now.tex, at.tex); gl.uniform2f(at.dir, 1.4 / sw, 0); gl.uniform1f(at.most, 0.75); });
      full(blur, b2, (at) => { use(0, b1.tex, at.tex); gl.uniform2f(at.dir, 0, 1.4 / sh); gl.uniform1f(at.most, 9); });
      full(blur, b1, (at) => { use(0, b2.tex, at.tex); gl.uniform2f(at.dir, 3.2 / sw, 0); gl.uniform1f(at.most, 9); });
      full(blur, b2, (at) => { use(0, b1.tex, at.tex); gl.uniform2f(at.dir, 0, 3.2 / sh); gl.uniform1f(at.most, 9); });
      const w = clamp((T - AT.wave) / (AT.waved - AT.wave)), reach = Math.hypot(Math.max(cx, sky.width - cx), Math.max(cy, sky.height - cy)) + 160 * dpr;
      full(scene, null, (at) => {
        use(0, now.tex, at.tex); use(1, b2.tex, at.bloom);
        gl.uniform2f(at.res, sky.width, sky.height); gl.uniform2f(at.centre, cx, cy);
        gl.uniform1f(at.T, T % 10); gl.uniform1f(at.R, R); gl.uniform1f(at.dpr, dpr); gl.uniform1f(at.sun, sun); gl.uniform3fv(at.cold, cold); gl.uniform3fv(at.warm, warm); gl.uniform3fv(at.haze, haze);
        gl.uniform1f(at.dawn, step(AT.dawn, AT.dawn + 1.6, T)); gl.uniform1f(at.solid, (shape?.bare ? 0 : shape?.free ? 0.35 : 1) * step(1.7, 3.3, T) * (1 - step(AT.placed, AT.placed + 0.35, T)));
        gl.uniform1f(at.open, step(AT.placed - 0.1, AT.placed + 0.25, T)); gl.uniform1f(at.waveOn, w > 0 ? (w < 1 ? 1 : 0.0001) : 0);
        gl.uniform1f(at.wave, w > 0 ? mix(R * 0.9, reach, w ** 1.35) + (w >= 1 ? 1e5 : 0) : 0);
        gl.uniform1f(at.star, step(0.12, 0.62, T) * (1 - step(0.85, 1.9, T)) * (asleep ? 0.62 + 0.38 * Math.sin(performance.now() / 620) : 0.8 + 0.2 * Math.sin(T * 30)));
      });
      [now, was] = [was, now];
      return o;
    }

    // ── what is written around it ──
    const mono = fonts.mono ?? "monospace", display = fonts.display ?? "sans-serif", INK = "223,235,252", rgb = (c) => c.map((v) => Math.round(255 * Math.min(1, v * 1.08))).join(","), ICE = rgb(cold), WARM = rgb(warm);
    const number = (n) => Math.round(n).toLocaleString("en-US").replace(/,/g, " ");
    function spaced(text, x, y, gap) { // letterspacing where the canvas has none of its own
      if ("letterSpacing" in g) { g.letterSpacing = `${gap}px`; g.fillText(text, x, y); g.letterSpacing = "0px"; } else g.fillText(text, x, y);
    }
    function hud(T, o) {
      g.setTransform(hd, 0, 0, hd, 0, 0);
      g.clearRect(0, 0, W, H);
      const leave = 1 - step(AT.back + 0.05, AT.back + 0.6, T), { x, y, r } = o;
      if (T > AT.end - 1 || !story.calls) return;
      // the name, first of all
      const name = step(0.5, 0.9, T) * (1 - step(2.3, 2.9, T));
      if (name > 0) {
        g.textAlign = "center"; g.fillStyle = `rgba(${INK},${name * 0.9})`; g.font = `500 12px ${mono}`;
        const full_ = `${story.name.toUpperCase()}  ${story.version}`;
        spaced(full_.slice(0, Math.ceil(full_.length * clamp((T - 0.5) / 0.55))), x, H * 0.47 + big + 74, 6);
      }
      if (leave <= 0) return;
      // the net of ticks: as many lit as memories have arrived
      const come = clamp((T - AT.rush - 0.35) / (AT.rushed - AT.rush - 0.35)), seen = step(1.2, 1.9, T) * leave;
      if (seen > 0) {
        for (let i = 0; i < 180; i++) {
          const a = -Math.PI / 2 + (i / 180) * 2 * Math.PI, on = i / 180 < come, long = i % 15 === 0;
          g.strokeStyle = on ? `rgba(${WARM},${seen * (long ? 0.95 : 0.55)})` : `rgba(${ICE},${seen * 0.14})`;
          g.lineWidth = long ? 1.4 : 1;
          g.beginPath();
          g.moveTo(x + Math.cos(a) * r * 1.085, y + Math.sin(a) * r * 1.085);
          g.lineTo(x + Math.cos(a) * r * (long ? 1.125 : 1.105), y + Math.sin(a) * r * (long ? 1.125 : 1.105));
          g.stroke();
        }
      }
      // the systems, one after the other, each an arc with its name
      const n = story.systems.length, every = Math.min(0.06, 1.35 / Math.max(1, n));
      const ringed = step(AT.systems - 0.35, AT.systems + 0.2, T) * leave;
      if (ringed > 0 && n) {
        const part = (2 * Math.PI) / n, gap = Math.min(0.03, part * 0.2);
        g.font = `500 ${clamp(r * part * 1.3 * 0.5, 8.5, 11.5)}px ${mono}`;
        for (let i = 0; i < n; i++) {
          const a0 = -Math.PI / 2 + i * part, t = T - AT.systems - i * every, on = clamp(t / 0.16), flash = on * Math.exp(-Math.max(0, t) / 0.28);
          g.beginPath();
          g.arc(x, y, r * 1.19, a0 + gap, a0 + part - gap);
          g.lineWidth = 2.5 + flash * 3;
          g.strokeStyle = on ? `rgba(${flash > 0.3 ? INK : ICE},${ringed * (0.62 + flash * 0.38)})` : `rgba(${ICE},${ringed * 0.10})`;
          g.stroke();
          if (!on) continue;
          const am = a0 + part / 2, left = Math.cos(am) < 0;
          g.save();
          g.translate(x + Math.cos(am) * r * 1.245, y + Math.sin(am) * r * 1.245);
          g.rotate(left ? am + Math.PI : am);
          g.textAlign = left ? "right" : "left"; g.textBaseline = "middle";
          g.fillStyle = `rgba(${INK},${ringed * (0.55 + flash * 0.45) * on})`;
          g.fillText(story.systems[i].toUpperCase(), left ? -(1 - on) * 14 : (1 - on) * 14, 0);
          g.restore();
        }
        g.textBaseline = "alphabetic";
      }
      // what there is, in numbers
      for (const [i, c] of story.calls.entries()) {
        if (c.late && c.n === undefined && !(Object.assign(c, c.late()).n >= 0)) { c.at = T + 0.1; continue; }
        const rows = story.calls.filter((k) => k.side === c.side), row = rows.indexOf(c), t0 = c.at ?? AT.systems + 0.25 + i * 0.2, on = step(t0, t0 + 0.35, T) * leave;
        if (on <= 0) continue;
        const s = c.side === "left" ? -1 : 1, ex = x + s * Math.min(big * 2.6, W / 2 - 48), ey = H * 0.47 + (row - (rows.length - 1) / 2) * big * 0.72;
        const reach = clamp((T - t0) / 0.4), sx = x + s * Math.sqrt(Math.max(0, (r * 1.72) ** 2 - (ey - y) ** 2));
        g.strokeStyle = `rgba(${ICE},${on * 0.4})`; g.lineWidth = 1;
        g.beginPath(); g.moveTo(ex, ey + 8); g.lineTo(mix(ex, sx, reach), ey + 8); g.stroke();
        g.fillStyle = `rgba(${ICE},${on})`; g.fillRect(mix(ex, sx, reach) - 2, ey + 6, 4, 4);
        g.textAlign = s < 0 ? "left" : "right";
        const count = c.n === undefined ? c.text : number(c.n * (c.label === "memory" ? come : out(clamp((T - t0) / 0.7))));
        g.fillStyle = `rgba(${INK},${on})`; g.font = `500 ${clamp(big * 0.125, 20, 40)}px ${display}`;
        g.fillText(count, ex, ey - 4);
        g.fillStyle = `rgba(${c.label === "memory" ? WARM : ICE},${on * 0.9})`; g.font = `500 11.5px ${mono}`;
        spaced(c.label.toUpperCase(), ex + (s > 0 ? 2.4 : 0), ey + 26, 2.4);
        if (c.unit) { g.fillStyle = `rgba(${INK},${on * 0.5})`; g.font = `400 12px ${mono}`; g.fillText(c.unit, ex, ey + 42); }
      }
    }
    function greet(T) {
      const on = step(AT.greet, AT.greet + 0.5, T) * (1 - step(AT.end - 0.7, AT.end, T));
      if (on > 0 && !hello.dataset.said) { hello.dataset.said = "1"; hello.style.top = story.above?.() ?? ""; hello.querySelector("span").textContent = typeof story.line === "function" ? story.line() : story.line ?? ""; }
      hello.style.opacity = on;
      hello.style.setProperty("--in", out(clamp((T - AT.greet) / 0.9)));
    }

    // The words in between, one line at a time.
    function speak(T) {
      const s = say.find((x) => T >= x.from && T < x.to), text = asleep ? wake : s?.text ?? "";
      if (words.textContent !== text) words.textContent = text;
      words.classList.toggle("wake", asleep);
      words.style.opacity = asleep ? 0.55 + 0.35 * Math.sin(performance.now() / 620) : s ? step(s.from, s.from + 0.45, T) * (1 - step(s.to - 0.4, s.to, T)) : 0;
    }

    let asleep = wake !== null, over = null, raf = 0, T = 0, last = null, ended = false, sounds = false, held = false, holds = null;
    const done = new Promise((resolve) => { over = resolve; });
    function end() {
      if (ended) return;
      ended = true;
      began();
      heard?.end(T < AT.end - 0.1);
      cancelAnimationFrame(raf);
      removeEventListener("keydown", skip, true);
      removeEventListener("pointerdown", skip, true);
      box.animate([{ opacity: 1 }, { opacity: 0 }], { duration: T < AT.end - 0.1 ? 260 : 1 }).finished.finally(() => { box.remove(); gl.getExtension("WEBGL_lose_context")?.loseContext(); over(); });
    }
    let woken = -Infinity;
    function skip(ev) {
      // The browser's own keys and shortcuts stay its own.
      if (ev?.type === "keydown" && (ev.ctrlKey || ev.metaKey || ev.altKey || /^(F\d+|Control|Shift|Alt|Meta|AltGraph|CapsLock)$/.test(ev.key))) return;
      ev?.preventDefault?.();
      ev?.stopPropagation?.();
      if (ev?.repeat) return;
      if (asleep && ev?.key !== "Escape") { asleep = false; woken = performance.now(); begin(); return; } // the click that wakes it, and lets it be heard
      if (performance.now() - woken < 1000) return; // a double click wakes it, too
      end();
    }
    function frame(t, dt) { T = t; const o = light(t, dt); hud(t, o); greet(t); speak(t); }
    // The sound first: whether it may play decides whose clock counts.
    function begin() {
      setTimeout(end, (AT.end + 8) * 1000); // whatever holds it up
      Promise.race([heard ? heard.play() : false, new Promise((r) => setTimeout(r, 3600, false))]).then((plays) => { sounds = plays; if (!raf) raf = requestAnimationFrame(tick); });
    }
    if (!still) {
      // Its programs compiled and drawn once while nothing is seen yet: that took a third of a second out of the first one.
      box.style.opacity = 0;
      light(1.5, 1 / 60);
      light(0, 10);
      gl.finish();
      box.style.opacity = 1;
      addEventListener("keydown", skip, true);
      addEventListener("pointerdown", skip, true);
      if (asleep) raf = requestAnimationFrame(tick); else begin();
    }
    function tick(ms) {
        if (ended) return;
        // By the sound's clock when there is one; without, a hitch slows it down instead of jumping.
        const dt = last === null ? 1 / 60 : Math.min(0.05, (ms - last) / 1000), next = asleep ? Math.min(0.44, T + dt) : sounds && !held ? Math.max(T, heard.now()) : T + dt;
        if (last === null) began();
        last = ms;
        const wait = next > AT.hold && T <= AT.hold && !ready() && (holds ??= ms) > ms - HOLD_MS;
        if (wait !== held && sounds) { if (wait) heard.hold(); else heard.on(); }
        held = wait;
        try { frame(wait ? T : next, dt); } catch (e) { console.error(`[boot] ${e.stack ?? e.message}`); end(); return; } // never a dark page that stays
        if (T >= AT.end) end(); else raf = requestAnimationFrame(tick);
    }
    return { done, skip, frame, length: AT.end };
  }

  // ── on the orbit's page: the first one after a start (assistant/boot.js put its story into the page) ──
  const triple = (v, or) => { const n = String(v).split(",").map((x) => Number(x) / 255); return n.length === 3 && n.every(Number.isFinite) ? n : or; }; // "110,190,255", as the light's variables are written
  const hex = (c, or) => { if (c && !/^#[0-9a-f]{6}$/i.test(c)) console.warn(`[boot] a theme's colour is "${c}": #rrggbb, please`); return [1, 3, 5].map((i) => parseInt((/^#[0-9a-f]{6}$/i.test(c ?? "") ? c : or).slice(i, i + 2), 16) / 255); };
  // Kepler's figure as points: strewn over its picture by how bright it is there, its eyes where the picture leaves them out
  // (media/avatar.js EYES), a thin net over all of it for the lights to lie on. In its unit the figure with its ring just
  // fits the circle: UNIT of the picture's 1024 px.
  const UNIT = 392, MIDDLE = [512, 500], FRONT = { E: [0, 1, 0], N: [0, 0, 1], F: [1, 0, 0] }; // FRONT: the view that sees it so
  async function kepler() {
    const img = new Image();
    img.src = new URL("mascot.webp", document.querySelector('script[src*="boot.js"]').src).href;
    await img.decode();
    const N = 256, c = Object.assign(document.createElement("canvas"), { width: N, height: N }), g = c.getContext("2d", { willReadFrequently: true });
    g.drawImage(img, 0, 0, N, N);
    const px = g.getImageData(0, 0, N, N).data, net = new Float32Array(9000 * 3), dots = new Float32Array(24000 * 3);
    const at = (u, v) => [0, ((u * 1024) / N - MIDDLE[0]) / UNIT * 1.03, -((v * 1024) / N - MIDDLE[1]) / UNIT * 1.03]; // depth, right, up
    const lum = (i) => (px[i + 3] / 255) * Math.min(1, (0.3 * px[i] + 0.55 * px[i + 1] + 0.35 * px[i + 2]) / 255);
    // Its face is dark, its eyes are the brightest of it: so many of each ninth, the rest where its picture is light.
    const strew = (to, n, by) => {
      for (let i = 0; i < n;) {
        const a = Math.random() * 2 * Math.PI, r = Math.sqrt(Math.random());
        if (i % 9 === 0) { to.set(at(((i % 2 ? 410 : 592) + Math.cos(a) * r * 27) * N / 1024, (488 + Math.sin(a) * r * 42) * N / 1024), i++ * 3); continue; }
        const u = Math.random() * N, v = Math.random() * N;
        if (Math.random() < lum(((v | 0) * N + (u | 0)) * 4) ** by) to.set(at(u, v), i++ * 3);
      }
    };
    strew(net, 9000, 1.3);
    strew(dots, 24000, 1.7);
    return { net, dots, free: true, bare: true };
  }
  function own(points) {
    const flat = Float32Array.from(points.flat()), n = flat.length / 3, dots = new Float32Array(24000 * 3);
    for (let i = 0; i < 24000; i++) dots.set(flat.subarray((i % n) * 3, (i % n) * 3 + 3), i * 3);
    return { net: flat.slice(0, Math.min(n, 20000) * 3), dots, free: true }; // no ball: nothing of it lies on a far side
  }

  // Its sound: the bed (sky/boot.m4a, made to AT) and a tick for each system. Where the browser does not let the page play
  // by itself, Kepler plays the bed on this computer's speakers (assistant/bootSound.js), and the clock counts from there.
  const speakers = (play) => fetch("/api/orbit/boot/sound", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ play }) }).then(async (r) => r.ok && (await r.json()).plays, () => false);
  function sound(systems, file = "boot.m4a", AT = USUAL) {
    const bed = new Audio(`/media/sky/${file}`);
    let ctx = null, from0 = null, heldAt = 0; // from0: when the speakers began
    const every = Math.min(0.06, 1.35 / Math.max(1, systems));
    return {
      play: () => bed.play().then(() => {
        if (AT === USUAL) speakers(false);
        ctx = new AudioContext();
        const from = ctx.currentTime - bed.currentTime;
        for (let i = 0; i < systems; i++) {
          const at = from + AT.systems + i * every, o = ctx.createOscillator(), v = ctx.createGain(), p = ctx.createStereoPanner();
          o.frequency.value = 1180 * (1 + (i % 5) * 0.02);
          p.pan.value = Math.sin((i / systems) * 2 * Math.PI) * 0.8;
          v.gain.setValueAtTime(0, at); v.gain.linearRampToValueAtTime(0.05, at + 0.002); v.gain.exponentialRampToValueAtTime(0.0001, at + 0.13);
          o.connect(v).connect(p).connect(ctx.destination);
          o.start(at); o.stop(at + 0.15);
        }
        return true;
      }, async () => {
        const plays = AT === USUAL && await speakers(true);
        if (plays) from0 = performance.now();
        return plays;
      }),
      now: () => (from0 === null ? bed.currentTime : (performance.now() - from0) / 1000),
      hold: () => { if (from0 === null) bed.pause(); else heldAt = performance.now(); },
      on: () => { if (from0 === null) bed.play().catch(() => {}); else from0 += performance.now() - heldAt; },
      end(fast) { if (!fast) return; if (from0 !== null) { speakers(false); return; } const t = setInterval(() => { bed.volume = Math.max(0, bed.volume - 0.08); if (!bed.volume) { bed.pause(); ctx?.close(); clearInterval(t); } }, 25); },
    };
  }

  const root = document.documentElement;
  let finished = null;
  const over = new Promise((resolve) => { finished = resolve; }); // it has played, or it does not: the page is seen
  // figure(): the page's Kepler, its box of 320 px (orbit.html .o-core); look(key): the theme that stands, { light, pale } as
  // the page writes them, and what a plugin's theme shows instead ({ colors, points }).
  function start({ figure, look: lookOf, sessions, today }) {
    const told = document.getElementById("bootStory"), light = () => root.removeAttribute("data-boot");
    let been = null;
    // A tab that was open before (the server started again, the page loads anew) just goes on.
    try { been = sessionStorage.getItem("orbit-seen"); sessionStorage.setItem("orbit-seen", "1"); } catch { /* storage off */ }
    if (!told || been || matchMedia("(prefers-reduced-motion: reduce)").matches) { light(); finished(); return; }
    const story = JSON.parse(told.textContent);
    const go = async () => {
      const css = getComputedStyle(document.body), look = lookOf(story.theme), own_ = look.points ? own(look.points()) : null;
      const [shape] = await Promise.all([own_ ?? kepler(), ...["500 12px", "400 12px"].map((f) => document.fonts.load(`${f} ${css.getPropertyValue("--mono")}`)), document.fonts.load(`500 40px ${css.getPropertyValue("--display")}`)]);
      const place = () => {
        const b = figure().getBoundingClientRect(); // the page's transform has sized it
        return b.width > 20 ? { x: b.x + b.width / 2, y: b.y + b.height * (0.45 - 0.0119), r: (b.width * 0.19 * 5.5 * UNIT) / 1024 } : { x: innerWidth / 2, y: innerHeight * 0.36, r: Math.min(innerHeight, innerWidth) * 0.12 };
      };
      const count = (n, one, many) => (n === 1 ? one : many);
      const calls = [
        { label: "memory", unit: story.facts ? count(story.facts, "fact", "facts") : "nothing yet", side: "left", at: 1.25, n: story.facts },
        story.atlas && { label: "atlas", unit: count(story.atlas, "repository mapped", "repositories mapped"), side: "left", n: story.atlas },
        story.voice && { label: "voice", side: "left", ...story.voice },
        { label: "sessions", side: "right", late: () => { const s = sessions(); return s && { n: s.all, unit: s.need ? `${s.need} ${count(s.need, "needs", "need")} you` : "" }; } },
        { label: "mind", side: "right", ...story.mind },
        { label: "today", side: "right", late: () => { const n = today(); return n === null ? null : { n, unit: count(n, "meeting", "meetings") }; } },
      ].filter(Boolean);
      fetch("/api/orbit/boot", { method: "POST" }).catch(() => {});
      const heard = story.sound ? sound(story.systems.length) : null;
      const film = play({
        host: document.body, shape, facts: story.facts, place, sound: heard, view: FRONT, ready: () => sessions() !== null,
        cold: look.colors ? hex(look.colors[0], "#7cc8ff") : triple(look.light, [0.43, 0.75, 1]), warm: look.colors ? hex(look.colors[1], "#dfebfc") : triple(look.pale, [0.81, 0.91, 1]),
        // Under the page's card, when one asks there already
        story: { ...story, calls, above: () => { const c = document.querySelector(".stage.asks .o-need")?.getBoundingClientRect(); return c && `${Math.min(innerHeight - 90, Math.max(c.bottom + 70, innerHeight * 0.76))}px`; }, line: () => { const n = sessions()?.need ?? 0; return story.lines[n === 0 ? "none" : n === 1 ? "one" : "more"].replace("{n}", n); } },
        fonts: { mono: css.getPropertyValue("--mono"), display: css.getPropertyValue("--display") }, began: light,
      });
      if (!film) light();
      await film?.done;
    };
    const begin = () => go().catch((e) => { console.error(`[boot] ${e.stack ?? e.message}`); light(); document.querySelector(".boot")?.remove(); }).finally(finished);
    // The plugins' themes come in after the orbit's script; a window opened in the background waits until it is seen.
    const seen = () => (document.visibilityState === "visible" ? begin() : document.addEventListener("visibilitychange", seen, { once: true }));
    if (document.readyState === "loading") addEventListener("DOMContentLoaded", seen, { once: true }); else seen();
  }

  // Before the setup (setup/app.js): place, the page's own light the globe becomes; words: { wake, say: [4 lines] }.
  // Resolves once it is over; at once where it cannot play.
  async function hello({ place, words, fonts }) {
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const res = await fetch("/media/sky/lights.bin");
    if (!res.ok) throw new Error(`lights.bin: HTTP ${res.status}`);
    const lights = await res.arrayBuffer(), t = Date.now(), up = window.KeplerGlobe.sunScreen(t), times = [[0.9, 2.4], [2.7, 4.7], [5.3, 8.0], [FIRST_LIGHT + 0.5, 11.5]];
    await document.fonts.load(`500 40px ${fonts.display}`);
    await play({
      host: document.body, lights, at: FIRST, first: FIRST_LIGHT, facts: 0, place, view: window.KeplerGlobe.view(t), sun: Number.isFinite(up.r) ? Math.atan2(up.y, up.x) : -2.4,
      wake: words.wake, say: words.say.map((text, i) => ({ text, from: times[i][0], to: times[i][1] })), story: {}, fonts, sound: sound(0, "boot-first.m4a", FIRST),
    })?.done;
  }

  window.KeplerBoot = { play, start, hello, over, kepler, FRONT };
})();
