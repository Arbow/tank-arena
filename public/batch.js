import {TrackMap} from './tracks.js';

// Orthographic sprite batch. A single mipmapped texture atlas holds immutable
// stack slices, particle sprites, labels and a padded white block for solid quads.
const ATLAS = 2048, CAPACITY = 8192, RING = 3;

// A repeatable sheet of pixel blades. Each 16px row has a clear gutter so
// independently bending the tips never pulls the next row across its roots.
// R stores shade, G stores sunlit edges. Both are zero between the blades.
function bladeTexture() {
  const pixels = new Uint8Array(256 * 256 * 2);
  let seed = 7253;
  const random = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  for (let row = 0; row < 256; row += 16) {
    for (let x = 0; x < 256; x += 2) {
      const root = 10 + Math.floor(random() * 5);
      const height = Math.min(root, 6 + Math.floor(random() * 7));
      const lean = random() * 3 - 1.5;
      const base = x + Math.floor(random() * 3);
      const light = random();
      for (let j = 0; j < height; j++) {
        const h = j / height;
        const xx = base + Math.round(lean * h * h);
        const width = h < .68 ? 2 : 1;
        for (let k = 0; k < width; k++) {
          const i = ((row + root - j) * 256 + ((xx + k) & 255)) * 2;
          const value = light + h * .28 - .68 - k * .11;
          pixels[i] = Math.max(0, -value * 250);
          pixels[i + 1] = Math.max(0, value * 345);
        }
      }
    }
  }
  return pixels;
}

// One instanced triangle strip per grid row. Evaluate the gusts at grid
// vertices in world space so neither the pattern nor the wind follows the camera.
const terrainVS = `#version 300 es
uniform vec4 projection;
uniform vec4 grid;
uniform float gust;
uniform sampler2D contact;
uniform vec4 contactRect;
out highp vec2 contactUV;
out mediump vec2 push;
out highp vec2 tex;
out mediump vec2 wind;
out highp float grassY;
void main(){
  vec2 cell = vec2(gl_VertexID / 2, gl_InstanceID + gl_VertexID % 2);
  tex = grid.xy + cell * grid.z;
  gl_Position = vec4(tex * projection.xy + projection.zw, 0., 1.);
  // Grass on the shoulders bends away from the compressed strip.
  vec2 uv = (tex - contactRect.xy) / contactRect.zw;
  contactUV = uv;
  vec2 dx = vec2(4. / contactRect.z, 0.), dy = vec2(0., 4. / contactRect.w);
  push = vec2(texture(contact, uv-dx).g - texture(contact, uv+dx).g,
              texture(contact, uv-dy).g - texture(contact, uv+dy).g);
  float drift = dot(tex, vec2(.029, .046));
  float bend = .29 + .19 * sin(drift) + .12 * sin(dot(tex, vec2(.072, -.045)));
  if(gust > 0.){
    float t = grid.w;
    float curl = sin(drift - t * .87);
    float front = sin(dot(tex, vec2(.054, -.026)) - t * 2.35 + curl * 1.45);
    float ripple = sin(dot(tex, vec2(.105, .052)) - t * 3.7 + curl);
    bend = mix(bend, .38 + .53 * front + .21 * ripple + .16 * curl, gust);
  }
  // Break up the straight rows without sliding the roots over the soil.
  float uneven = 1.3 * sin(dot(tex, vec2(.14, .056))) + .9 * sin(dot(tex, vec2(-.22, .075)));
  wind = vec2(6.3 * bend, smoothstep(.25, 1.1, bend));
  grassY = tex.y * .76 + uneven;
}`;

const terrainFS = `#version 300 es
precision mediump float;
in highp vec2 tex;
in mediump vec2 wind;
in highp float grassY;
in mediump vec2 push;
in highp vec2 contactUV;
uniform sampler2D grass, blades, contact;
uniform highp vec2 arena;
uniform highp vec4 settings;
uniform mediump vec2 detail;
out vec4 pixel;

// Two overlapping rows of grass in the same opaque pass as the ground.
// Explicit LOD keeps the wrap at each root from bleeding across mip levels.
vec2 foliage(highp vec2 p, float bend){
  float h = max(0., .73 - fract(p.y * .125)) * 1.42;
  p.x -= bend * h * (.44 + .56 * h);
  return textureLod(blades, p * (1. / 128.), detail.x).rg;
}

void main(){
  vec3 ground = texture(grass, tex * (1. / 370.)).rgb;
  bool outside = any(lessThan(tex, vec2(0.))) || any(greaterThan(tex, arena));
  vec2 track = outside ? vec2(0.) : texture(contact, contactUV).rg;
  float pressed = max(track.g, .54 * track.r);
  highp vec2 p = vec2(tex.x, grassY - 2.3 * push.y);
  float bend = wind.x * (1. - pressed) + 5. * push.x;
  vec2 leaf = foliage(p, bend);
  // At map scale only the silhouettes of the taller grass resolve.
  if(detail.x == 0.) leaf += foliage(p + vec2(65., 4.), bend * .82);
  // Preserve flowers and stones on the underlying tile.
  float meadow = smoothstep(.0, .105, ground.g - max(ground.r, ground.b));
  float shine = wind.y;
  vec3 lit = vec3(.36, .30, .07) * (leaf.g * (.49 + shine) + .18 * shine);
  vec3 shade = vec3(.205, .255, .09) * leaf.r * (1. - .44 * shine);
  // Expose warm stubble first. The two darker ruts outlast the flattened blades.
  ground += (lit - shade) * meadow * detail.y * (1. - pressed);
  ground = mix(ground, vec3(.82, .67, .29), .43 * track.g * meadow);
  ground = mix(ground, vec3(.155, .12, .055), (.37 - .095 * leaf.g) * track.r);
  if(outside)
    ground = mix(ground, vec3(.035, .11, .16), .63);
  if(settings.w > 0.) ground = mix(ground, vec3(.07, .145, .30), .65);
  if(settings.z > 0.){
    highp vec2 d = tex - settings.xy;
    highp float edge = length(d) - settings.z;
    if(edge > 0.) ground = mix(ground, vec3(.94, .27, .27), .11);
    if(abs(edge) < 1.25 && fract(atan(d.y, d.x) * settings.z * (1. / 14.)) < .57)
      ground = vec3(.94, .27, .27);
  }
  pixel = vec4(ground, 1.);
}`;

const spriteVS = `#version 300 es
in vec2 position, uv;
in vec4 tint;
out vec2 tex;
out vec4 color;
uniform vec2 viewport;
void main(){
  gl_Position = vec4(position / viewport * vec2(2., -2.) + vec2(-1., 1.), 0., 1.);
  tex = uv * (1. / 2048.);
  color = tint;
}`;

const spriteFS = `#version 300 es
precision mediump float;
in vec2 tex;
in vec4 color;
uniform sampler2D atlas;
out vec4 pixel;
void main(){
  vec4 v = texture(atlas, tex);
  pixel = vec4(v.rgb * color.rgb, v.a * max(0., color.a));
}`;

function compileProgram(gl, vsCode, fsCode) {
  const compile = (type, code) => {
    const sh = gl.createShader(type);
    gl.shaderSource(sh, code);
    gl.compileShader(sh);
    if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) throw Error(gl.getShaderInfoLog(sh));
    return sh;
  };
  const program = gl.createProgram();
  gl.attachShader(program, compile(gl.VERTEX_SHADER, vsCode));
  gl.attachShader(program, compile(gl.FRAGMENT_SHADER, fsCode));
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw Error(gl.getProgramInfoLog(program));
  return program;
}

const colors = new Map();
function rgba(hex) {
  if (colors.has(hex)) return colors.get(hex);
  const rgb = parseInt(hex.slice(1, 7), 16);
  const result = [
    (rgb >> 16) / 255,
    ((rgb >> 8) & 255) / 255,
    (rgb & 255) / 255,
    hex.length === 9 ? parseInt(hex.slice(7), 16) / 255 : 1,
  ];
  colors.set(hex, result);
  return result;
}
const white = [1, 1, 1, 1];
const whiteBlock = new Uint8Array(16 * 16 * 4).fill(255);

export class SpriteBatch {
  constructor(gl) {
    this.gl = gl;
    this.canvas = gl.canvas;
    this.setup();
    this.canvas.addEventListener('webglcontextlost', e => e.preventDefault());
    this.canvas.addEventListener('webglcontextrestored', () => this.setup());
  }

  setup() {
    const gl = this.gl;
    this.terrainProg = compileProgram(gl, terrainVS, terrainFS);
    this.spriteProg = compileProgram(gl, spriteVS, spriteFS);
    this.tLoc = {
      projection: gl.getUniformLocation(this.terrainProg, 'projection'),
      grid: gl.getUniformLocation(this.terrainProg, 'grid'),
      gust: gl.getUniformLocation(this.terrainProg, 'gust'),
      detail: gl.getUniformLocation(this.terrainProg, 'detail'),
      contactRect: gl.getUniformLocation(this.terrainProg, 'contactRect'),
      contact: gl.getUniformLocation(this.terrainProg, 'contact'),
      blades: gl.getUniformLocation(this.terrainProg, 'blades'),
      grass: gl.getUniformLocation(this.terrainProg, 'grass'),
      arena: gl.getUniformLocation(this.terrainProg, 'arena'),
      settings: gl.getUniformLocation(this.terrainProg, 'settings'),
    };
    this.sLoc = {
      viewport: gl.getUniformLocation(this.spriteProg, 'viewport'),
      atlas: gl.getUniformLocation(this.spriteProg, 'atlas'),
    };

    this.terrainVAO = gl.createVertexArray();

    // Shared index buffer + 3-buffer ring of VAOs/VBOs for dynamic sprites.
    const indices = new Uint16Array(CAPACITY * 6);
    for (let i = 0; i < CAPACITY; i++) {
      const v = i * 4;
      indices.set([v, v + 1, v + 2, v, v + 2, v + 3], i * 6);
    }
    this.ebo = gl.createBuffer();
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.ebo);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, indices, gl.STATIC_DRAW);

    this.data = new Float32Array(CAPACITY * 32);
    this.spriteRing = [];
    this.ringIndex = 0;
    const sPos = gl.getAttribLocation(this.spriteProg, 'position');
    const sUv = gl.getAttribLocation(this.spriteProg, 'uv');
    const sTint = gl.getAttribLocation(this.spriteProg, 'tint');
    for (let i = 0; i < RING; i++) {
      const vao = gl.createVertexArray();
      const vbo = gl.createBuffer();
      gl.bindVertexArray(vao);
      gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
      gl.bufferData(gl.ARRAY_BUFFER, this.data.byteLength, gl.STREAM_DRAW);
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.ebo);
      gl.enableVertexAttribArray(sPos);
      gl.vertexAttribPointer(sPos, 2, gl.FLOAT, false, 32, 0);
      gl.enableVertexAttribArray(sUv);
      gl.vertexAttribPointer(sUv, 2, gl.FLOAT, false, 32, 8);
      gl.enableVertexAttribArray(sTint);
      gl.vertexAttribPointer(sTint, 4, gl.FLOAT, false, 32, 16);
      this.spriteRing.push({ vao, vbo });
    }
    gl.bindVertexArray(null);

    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
    gl.clearColor(0.08, 0.13, 0.12, 1);

    // Slot 0: 2048x2048 mipmapped sprite atlas (max mip level 2 prevents cross-gutter bleed).
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAX_LEVEL, 2);

    // Slot 1: 1024x1024 POT mipmapped grass tile.
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.REPEAT);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);

    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RG8, 256, 256, 0, gl.RG, gl.UNSIGNED_BYTE, bladeTexture());
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);

    this.trackMap = new TrackMap(gl, compileProgram);
    gl.useProgram(this.terrainProg);
    gl.uniform1i(this.tLoc.contact, 3);
    gl.uniform1i(this.tLoc.blades, 2);
    gl.uniform1i(this.tLoc.grass, 1);
    gl.useProgram(this.spriteProg);
    gl.uniform1i(this.sLoc.atlas, 0);

    this.grass = null;
    this.count = 0;
    this.atlasDirty = false;
    this.resetAtlas();
    this.matStack = new Float64Array(64 * 7);
    this.opStack = new Uint8Array(64);
    this.sp = 0;
    this.globalAlpha = 1;
    this.globalCompositeOperation = 'source-over';
    this.a = this.d = 1;
    this.b = this.c = this.e = this.f = 0;
    this.labels = new Map();
  }

  resetAtlas() {
    const gl = this.gl;
    gl.activeTexture(gl.TEXTURE0);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, ATLAS, ATLAS, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    // 16x16 opaque white block at (0,0) stays pure white across all mip levels.
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, 16, 16, gl.RGBA, gl.UNSIGNED_BYTE, whiteBlock);
    this.atlasDirty = true;
    this.regions = new WeakMap();
    this.left = 20;
    this.top = 4;
    this.row = 16;
  }

  ground(field, state, left, top, width, height, shrinkActive) {
    const gl = this.gl, engine = state.engine;
    const { arena } = engine;
    const vw = this.canvas.width, vh = this.canvas.height;
    this.trackMap.draw(gl, field.tracks);
    gl.viewport(0, 0, vw, vh);
    if (this.grass !== field.tile) {
      this.grass = field.tile;
      gl.activeTexture(gl.TEXTURE1);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, field.tile);
      gl.generateMipmap(gl.TEXTURE_2D);
      gl.activeTexture(gl.TEXTURE0);
    }

    // Clear and disable blending for opaque fullscreen terrain so TBDR skips tile readback.
    gl.disable(gl.BLEND);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.useProgram(this.terrainProg);
    const step = this.d < 2 ? 12 : 6;
    const x = Math.floor(left / step) * step, y = Math.floor(top / step) * step;
    const cols = Math.ceil((left + width - x) / step);
    const rows = Math.ceil((top + height - y) / step);
    gl.uniform4f(this.tLoc.projection, 2 * this.a / vw, -2 * this.d / vh, 2 * this.e / vw - 1, 1 - 2 * this.f / vh);
    gl.uniform4f(this.tLoc.grid, x, y, step, field.windTime);
    gl.uniform1f(this.tLoc.gust, field.gust);
    const tracks = field.tracks;
    gl.uniform4f(this.tLoc.contactRect, tracks.x, tracks.y, tracks.width, tracks.height);
    gl.uniform2f(this.tLoc.detail, Math.max(0, Math.log2(2 / this.d)), Math.min(1, this.d * .7));
    gl.uniform2f(this.tLoc.arena, arena.width, arena.height);
    gl.uniform4f(
      this.tLoc.settings,
      engine.shrinkCenter.x,
      engine.shrinkCenter.y,
      shrinkActive ? engine.shrinkRadius : 0,
      state.theme === 'neon' ? 1 : 0
    );

    gl.bindVertexArray(this.terrainVAO);
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 2 * (cols + 1), rows);

    // Prepare sprite pass.
    gl.enable(gl.BLEND);
    gl.useProgram(this.spriteProg);
    gl.uniform2f(this.sLoc.viewport, vw, vh);
  }

  flush() {
    if (!this.count) return;
    const gl = this.gl;
    if (this.atlasDirty) {
      gl.activeTexture(gl.TEXTURE0);
      gl.generateMipmap(gl.TEXTURE_2D);
      this.atlasDirty = false;
    }
    const slot = this.spriteRing[this.ringIndex];
    this.ringIndex = (this.ringIndex + 1) % RING;
    gl.bindVertexArray(slot.vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, slot.vbo);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.data, 0, this.count * 32);
    gl.drawElements(gl.TRIANGLES, this.count * 6, gl.UNSIGNED_SHORT, 0);
    this.count = 0;
  }

  save() {
    const p = this.sp * 7;
    const s = this.matStack;
    s[p] = this.a; s[p + 1] = this.b; s[p + 2] = this.c; s[p + 3] = this.d;
    s[p + 4] = this.e; s[p + 5] = this.f; s[p + 6] = this.globalAlpha;
    this.opStack[this.sp++] = this.globalCompositeOperation === 'lighter' ? 1 : 0;
  }
  restore() {
    const idx = --this.sp;
    const p = idx * 7;
    const s = this.matStack;
    this.a = s[p]; this.b = s[p + 1]; this.c = s[p + 2]; this.d = s[p + 3];
    this.e = s[p + 4]; this.f = s[p + 5]; this.globalAlpha = s[p + 6];
    this.globalCompositeOperation = this.opStack[idx] ? 'lighter' : 'source-over';
  }
  translate(x, y) { this.e += this.a * x + this.c * y; this.f += this.b * x + this.d * y; }
  scale(x, y) { this.a *= x; this.b *= x; this.c *= y; this.d *= y; }
  rotate(r) {
    const x = Math.cos(r), y = Math.sin(r);
    this.transform(x, y, -y, x, 0, 0);
  }
  transform(a, b, c, d, e, f) {
    this.translate(e, f);
    const x = this.a, y = this.b;
    this.a = x * a + this.c * b; this.b = y * a + this.d * b;
    this.c = x * c + this.c * d; this.d = y * c + this.d * d;
  }

  quad(x, y, w, h, u, v, sw, sh, rgba) {
    if (this.count === CAPACITY) this.flush();
    const data = this.data;
    const j = this.count++ * 32;
    const alpha = rgba[3] * this.globalAlpha;
    const opacity = this.globalCompositeOperation === 'lighter' ? 0 : alpha;
    const r = rgba[0] * alpha, g = rgba[1] * alpha, b = rgba[2] * alpha;
    const a = this.a, tb = this.b, c = this.c, d = this.d;
    const x0 = this.e + x * a + y * c;
    const y0 = this.f + x * tb + y * d;
    const wa = w * a, wb = w * tb, hc = h * c, hd = h * d;
    const u1 = u + sw, v1 = v + sh;
    data[j]      = x0;           data[j + 1]  = y0;           data[j + 2]  = u;  data[j + 3]  = v;
    data[j + 4]  = r;            data[j + 5]  = g;            data[j + 6]  = b;  data[j + 7]  = opacity;
    data[j + 8]  = x0 + wa;      data[j + 9]  = y0 + wb;      data[j + 10] = u1; data[j + 11] = v;
    data[j + 12] = r;            data[j + 13] = g;            data[j + 14] = b;  data[j + 15] = opacity;
    data[j + 16] = x0 + wa + hc; data[j + 17] = y0 + wb + hd; data[j + 18] = u1; data[j + 19] = v1;
    data[j + 20] = r;            data[j + 21] = g;            data[j + 22] = b;  data[j + 23] = opacity;
    data[j + 24] = x0 + hc;      data[j + 25] = y0 + hd;      data[j + 26] = u;  data[j + 27] = v1;
    data[j + 28] = r;            data[j + 29] = g;            data[j + 30] = b;  data[j + 31] = opacity;
  }

  fillRect(x, y, w, h) { this.quad(x, y, w, h, 8, 8, 0, 0, rgba(this.fillStyle)); }

  region(img) {
    let region = this.regions.get(img);
    if (!region) {
      if (this.left + img.width + 4 >= ATLAS) { this.left = 4; this.top += this.row + 4; this.row = 0; }
      if (this.top + img.height + 4 >= ATLAS) { this.flush(); this.resetAtlas(); }
      const gl = this.gl;
      gl.activeTexture(gl.TEXTURE0);
      gl.texSubImage2D(gl.TEXTURE_2D, 0, this.left, this.top, gl.RGBA, gl.UNSIGNED_BYTE, img);
      this.atlasDirty = true;
      region = { u: this.left, v: this.top };
      this.regions.set(img, region);
      this.left += img.width + 4; this.row = Math.max(this.row, img.height);
    }
    return region;
  }

  drawImage(img, x, y, w, h, dx, dy, dw, dh) {
    const region = this.region(img);
    if (dx === undefined) this.quad(x, y, w, h, region.u + .5, region.v + .5, img.width - 1, img.height - 1, white);
    else this.quad(dx, dy, dw, dh, region.u + x, region.v + y, w, h, white);
  }

  // Emit a bottom-anchored grass clump skewed by `lean` without touching the transform stack.
  skewSprite(img, x, y, flip, lean, halfW, h, alpha) {
    const region = this.region(img);
    if (this.count === CAPACITY) this.flush();
    const data = this.data;
    const j = this.count++ * 32;
    const op = this.globalCompositeOperation === 'lighter' ? 0 : alpha;
    const a = this.a, tb = this.b, c = this.c, d = this.d;
    const bx = this.e + x * a + y * c;
    const by = this.f + x * tb + y * d;
    const fx = halfW * flip * a, fy = halfW * flip * tb;
    const tx = bx + lean * a - h * c, ty = by + lean * tb - h * d;
    const u0 = region.u + .5, v0 = region.v + .5;
    const u1 = u0 + img.width - 1, v1 = v0 + img.height - 1;
    // TL, TR, BR, BL in local coords: top y=-h shifted by +lean, bottom y=0.
    data[j]      = tx - fx; data[j + 1]  = ty - fy; data[j + 2]  = u0; data[j + 3]  = v0;
    data[j + 4]  = alpha;   data[j + 5]  = alpha;   data[j + 6]  = alpha; data[j + 7]  = op;
    data[j + 8]  = tx + fx; data[j + 9]  = ty + fy; data[j + 10] = u1; data[j + 11] = v0;
    data[j + 12] = alpha;   data[j + 13] = alpha;   data[j + 14] = alpha; data[j + 15] = op;
    data[j + 16] = bx + fx; data[j + 17] = by + fy; data[j + 18] = u1; data[j + 19] = v1;
    data[j + 20] = alpha;   data[j + 21] = alpha;   data[j + 22] = alpha; data[j + 23] = op;
    data[j + 24] = bx - fx; data[j + 25] = by - fy; data[j + 26] = u0; data[j + 27] = v1;
    data[j + 28] = alpha;   data[j + 29] = alpha;   data[j + 30] = alpha; data[j + 31] = op;
  }

  label(text, x, y, size, color, dpr = 1) {
    const key = text + size + color + dpr;
    let img = this.labels.get(key);
    if (!img) {
      img = document.createElement('canvas');
      const ctx = img.getContext('2d');
      const pad = Math.round(10 * dpr), bar = Math.round(5 * dpr);
      ctx.font = this.font;
      img.width = Math.ceil(ctx.measureText(text).width) + pad * 2;
      img.height = Math.ceil(size) + pad;
      ctx.fillStyle = '#101b21dd'; ctx.fillRect(0, 0, img.width, img.height);
      ctx.fillStyle = color; ctx.fillRect(0, 0, bar, img.height);
      ctx.font = this.font; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillStyle = '#fffce2'; ctx.fillText(text, img.width / 2 + Math.round(2 * dpr), img.height / 2 + Math.round(dpr));
      if (this.labels.size > 128) this.labels.clear();
      this.labels.set(key, img);
    }
    this.drawImage(img, x - Math.round(img.width / 2), y - Math.round(img.height / 2), img.width, img.height);
  }

  beginPath() { this.curve = null; }
  moveTo(x, y) { this.x = x; this.y = y; }
  lineTo(x, y) { this.endX = x; this.endY = y; }
  arc(x, y, r) { this.ellipse(x, y, r, r); }
  ellipse(x, y, w, h) { this.curve = { x, y, w, h }; }
  stroke() {
    if (!this.curve) return this.line(this.x, this.y, this.endX, this.endY);
    const { x, y, w, h } = this.curve;
    let px = x + w, py = y;
    for (let i = 1; i <= 64; i++) {
      const nx = x + w * Math.cos(i * Math.PI / 32), ny = y + h * Math.sin(i * Math.PI / 32);
      this.line(px, py, nx, ny); px = nx; py = ny;
    }
  }
  line(x, y, X, Y) {
    const dx = X - x, dy = Y - y, len = Math.hypot(dx, dy);
    if (!len) return;
    const nx = (-dy / len) * (this.lineWidth * 0.5);
    const ny = (dx / len) * (this.lineWidth * 0.5);
    if (this.count === CAPACITY) this.flush();
    const col = rgba(this.strokeStyle);
    const alpha = col[3] * this.globalAlpha;
    const opacity = this.globalCompositeOperation === 'lighter' ? 0 : alpha;
    const r = col[0] * alpha, g = col[1] * alpha, b = col[2] * alpha;
    const a = this.a, tb = this.b, c = this.c, d = this.d, e = this.e, f = this.f;
    const ax = e + x * a + y * c, ay = f + x * tb + y * d;
    const bx = e + X * a + Y * c, by = f + X * tb + Y * d;
    const ox = nx * a + ny * c, oy = nx * tb + ny * d;
    const data = this.data;
    const j = this.count++ * 32;
    data[j]      = ax - ox; data[j + 1]  = ay - oy; data[j + 2]  = 8; data[j + 3]  = 8;
    data[j + 4]  = r;       data[j + 5]  = g;       data[j + 6]  = b; data[j + 7]  = opacity;
    data[j + 8]  = bx - ox; data[j + 9]  = by - oy; data[j + 10] = 8; data[j + 11] = 8;
    data[j + 12] = r;       data[j + 13] = g;       data[j + 14] = b; data[j + 15] = opacity;
    data[j + 16] = bx + ox; data[j + 17] = by + oy; data[j + 18] = 8; data[j + 19] = 8;
    data[j + 20] = r;       data[j + 21] = g;       data[j + 22] = b; data[j + 23] = opacity;
    data[j + 24] = ax + ox; data[j + 25] = ay + oy; data[j + 26] = 8; data[j + 27] = 8;
    data[j + 28] = r;       data[j + 29] = g;       data[j + 30] = b; data[j + 31] = opacity;
  }
}
