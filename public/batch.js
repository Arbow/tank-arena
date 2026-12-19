// Orthographic sprite batch. A single mipmapped texture atlas holds immutable
// stack slices, particle sprites, labels and a padded white block for solid quads.
const ATLAS = 2048, CAPACITY = 8192, RING = 3;

const terrainVS = `#version 300 es
in vec2 position, uv;
out vec2 tex;
uniform vec2 viewport;
void main(){
  gl_Position = vec4(position / viewport * vec2(2., -2.) + vec2(-1., 1.), 0., 1.);
  tex = uv;
}`;

const terrainFS = `#version 300 es
precision highp float;
in vec2 tex;
uniform sampler2D grass;
uniform vec2 arena;
uniform vec4 settings;
out vec4 pixel;
void main(){
  vec3 ground = texture(grass, tex / 370.).rgb;
  if(any(lessThan(tex, vec2(0.))) || any(greaterThan(tex, arena)))
    ground = mix(ground, vec3(.035, .11, .16), .63);
  if(settings.w > 0.) ground = mix(ground, vec3(.07, .145, .30), .65);
  if(settings.z > 0.){
    vec2 d = tex - settings.xy;
    float edge = length(d) - settings.z;
    if(edge > 0.) ground = mix(ground, vec3(.94, .27, .27), .11);
    if(abs(edge) < 1.25 && fract(atan(d.y, d.x) * settings.z / 14.) < .57)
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
      viewport: gl.getUniformLocation(this.terrainProg, 'viewport'),
      grass: gl.getUniformLocation(this.terrainProg, 'grass'),
      arena: gl.getUniformLocation(this.terrainProg, 'arena'),
      settings: gl.getUniformLocation(this.terrainProg, 'settings'),
    };
    this.sLoc = {
      viewport: gl.getUniformLocation(this.spriteProg, 'viewport'),
      atlas: gl.getUniformLocation(this.spriteProg, 'atlas'),
    };

    // Dedicated VAO + VBO for the fullscreen terrain quad (never stalls sprite VBOs).
    this.terrainData = new Float32Array(16);
    this.terrainVAO = gl.createVertexArray();
    this.terrainVBO = gl.createBuffer();
    gl.bindVertexArray(this.terrainVAO);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.terrainVBO);
    gl.bufferData(gl.ARRAY_BUFFER, this.terrainData.byteLength, gl.STREAM_DRAW);
    const tPos = gl.getAttribLocation(this.terrainProg, 'position');
    const tUv = gl.getAttribLocation(this.terrainProg, 'uv');
    gl.enableVertexAttribArray(tPos);
    gl.vertexAttribPointer(tPos, 2, gl.FLOAT, false, 16, 0);
    gl.enableVertexAttribArray(tUv);
    gl.vertexAttribPointer(tUv, 2, gl.FLOAT, false, 16, 8);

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

    gl.useProgram(this.terrainProg);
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
    gl.uniform2f(this.tLoc.viewport, vw, vh);
    gl.uniform2f(this.tLoc.arena, arena.width, arena.height);
    gl.uniform4f(
      this.tLoc.settings,
      engine.shrinkCenter.x,
      engine.shrinkCenter.y,
      shrinkActive ? engine.shrinkRadius : 0,
      state.theme === 'neon' ? 1 : 0
    );

    const d = this.terrainData;
    const X = this.e + left * this.a + top * this.c;
    const Y = this.f + left * this.b + top * this.d;
    const wa = width * this.a, wb = width * this.b;
    const hc = height * this.c, hd = height * this.d;
    // Triangle strip order: TL, TR, BL, BR
    d[0] = X;            d[1] = Y;            d[2] = left;         d[3] = top;
    d[4] = X + wa;       d[5] = Y + wb;       d[6] = left + width; d[7] = top;
    d[8] = X + hc;       d[9] = Y + hd;       d[10] = left;        d[11] = top + height;
    d[12] = X + wa + hc; d[13] = Y + wb + hd; d[14] = left + width; d[15] = top + height;

    gl.bindVertexArray(this.terrainVAO);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.terrainVBO);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, d);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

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

  rotatedRect(cx, cy, lx, ly, w, h, cs, sn, colorHex, alphaScale) {
    if (this.count === CAPACITY) this.flush();
    const col = rgba(colorHex);
    const alpha = col[3] * this.globalAlpha * alphaScale;
    const opacity = this.globalCompositeOperation === 'lighter' ? 0 : alpha;
    const r = col[0] * alpha, g = col[1] * alpha, b = col[2] * alpha;
    // Transform local basis (cs, sn) and (-sn, cs) through current matrix.
    const a = this.a, tb = this.b, c = this.c, d = this.d;
    const ex = this.e + cx * a + cy * c;
    const ey = this.f + cx * tb + cy * d;
    const ux = a * cs + c * sn, uy = tb * cs + d * sn;
    const vx = -a * sn + c * cs, vy = -tb * sn + d * cs;
    const x0 = ex + lx * ux + ly * vx;
    const y0 = ey + lx * uy + ly * vy;
    const wx = w * ux, wy = w * uy, hx = h * vx, hy = h * vy;
    const data = this.data;
    const j = this.count++ * 32;
    data[j]      = x0;           data[j + 1]  = y0;           data[j + 2]  = 8; data[j + 3]  = 8;
    data[j + 4]  = r;            data[j + 5]  = g;            data[j + 6]  = b; data[j + 7]  = opacity;
    data[j + 8]  = x0 + wx;      data[j + 9]  = y0 + wy;      data[j + 10] = 8; data[j + 11] = 8;
    data[j + 12] = r;            data[j + 13] = g;            data[j + 14] = b; data[j + 15] = opacity;
    data[j + 16] = x0 + wx + hx; data[j + 17] = y0 + wy + hy; data[j + 18] = 8; data[j + 19] = 8;
    data[j + 20] = r;            data[j + 21] = g;            data[j + 22] = b; data[j + 23] = opacity;
    data[j + 24] = x0 + hx;      data[j + 25] = y0 + hy;      data[j + 26] = 8; data[j + 27] = 8;
    data[j + 28] = r;            data[j + 29] = g;            data[j + 30] = b; data[j + 31] = opacity;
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
