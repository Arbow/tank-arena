// World-space contact history. Both renderers use the same pair of tread paths.
const OFFSET = 9, LIFETIME = 4.5;
const STRIDE = 8; // endpoints, rut strength, grass pressure, shock radius, tread phase

export function blastRadius(u) {
  return 10 + 56 * (1 - (1 - u) ** 2);
}

export class Tracks {
  constructor() {
    this.poses = new Map();
    this.path = [];
    this.head = 0;
    this.version = 0;
    this.data = new Float32Array(512 * STRIDE);
  }

  // Sample simulation steps, including the intermediate ones at 4x speed.
  sample({arena, tanks, time, tick}) {
    if (arena !== this.arena) {
      this.arena = arena;
      this.preparedTick = -1;
      this.poses.clear();
      this.path.length = this.head = 0;
    } else if (tick === this.tick) return;
    this.tick = tick;
    for (const t of tanks) {
      const p = this.poses.get(t.id);
      if (!p) {
        if (!t.alive) continue;
        const nx = -Math.sin(t.angle) * OFFSET, ny = Math.cos(t.angle) * OFFSET;
        this.poses.set(t.id, {x:t.x, y:t.y, a:t.angle, time, nx, ny,
          start:{x:t.x, y:t.y, nx, ny, distance:0, time}});
        continue;
      }
      const dx = t.x - p.x, dy = t.y - p.y;
      if (dx * dx + dy * dy > .01) {
        // Choose the closer chassis direction when reversing. Gun aim is independent.
        const diff = 2 * (Math.atan2(dy, dx) - p.a);
        p.a += Math.atan2(Math.sin(diff), Math.cos(diff)) * .5 * (1 - Math.exp(-7 * (time - p.time)));
        p.nx = -Math.sin(p.a) * OFFSET;
        p.ny = Math.cos(p.a) * OFFSET;
      }
      p.x = t.x;
      p.y = t.y;
      p.time = time;
      const s = p.start;
      // Keep short chords through bends, coalesce nearly stationary samples.
      if (!t.alive || (s.x-p.x)**2 + (s.y-p.y)**2 + (s.nx-p.nx)**2 + (s.ny-p.ny)**2 >= 9) {
        const distance = Math.hypot(p.x-s.x, p.y-s.y);
        const end = {x:p.x, y:p.y, nx:p.nx, ny:p.ny, distance:s.distance+distance, time};
        this.path.push({start:s, end, time});
        p.start = end;
      }
      if (!t.alive) this.poses.delete(t.id);
    }
    while (this.head < this.path.length && time - this.path[this.head].time >= LIFETIME) this.head++;
    if (this.head >= 256 && this.head * 2 >= this.path.length) {
      this.path = this.path.slice(this.head);
      this.head = 0;
    }
  }

  add(x, y, X, Y, rut, pressure, radius = 0, phase = 0) {
    const i = this.count++ * STRIDE;
    if (i === this.data.length) {
      const next = new Float32Array(i * 2);
      next.set(this.data);
      this.data = next;
    }
    const d = this.data;
    d[i] = x; d[i+1] = y; d[i+2] = X; d[i+3] = Y;
    d[i+4] = rut; d[i+5] = pressure; d[i+6] = radius; d[i+7] = phase;
  }

  pair(a, b, age) {
    const rut = 1 - age / LIFETIME;
    const pressure = Math.max(0, 1 - age / 1.65);
    const phase = a.distance % 4.4;
    this.add(a.x+a.nx, a.y+a.ny, b.x+b.nx, b.y+b.ny, rut, pressure, 0, phase);
    this.add(a.x-a.nx, a.y-a.ny, b.x-b.nx, b.y-b.ny, rut, pressure, 0, phase);
  }

  prepare(state, left, top, right, bottom, overview = false) {
    // Keep one texel per world unit in close-up and 0.5x in overview.
    // Snap bounds to 16-unit multiples so smooth panning never reallocates the FBO.
    const rawW = Math.ceil((right - left + 32) / 16) * 16;
    const rawH = Math.ceil((bottom - top + 32) / 16) * 16;
    const width = Math.min(this.arena.width, rawW);
    const height = Math.min(this.arena.height, rawH);
    const scale = overview ? .5 : 1;
    const texWidth = Math.max(1, Math.ceil(width * scale));
    const texHeight = Math.max(1, Math.ceil(height * scale));
    const x = Math.max(0, Math.min(this.arena.width - width, Math.floor(left) - 16));
    const y = Math.max(0, Math.min(this.arena.height - height, Math.floor(top) - 16));
    if (this.preparedTick === this.tick && x === this.x && y === this.y &&
        width === this.width && height === this.height &&
        texWidth === this.texWidth && texHeight === this.texHeight &&
        !this.hasWave && !state.shockwaves.length) return;
    this.x = x; this.y = y;
    this.width = width; this.height = height;
    this.texWidth = texWidth; this.texHeight = texHeight;
    this.preparedTick = this.tick;
    this.hasWave = state.shockwaves.length > 0;
    this.version++;
    this.count = 0;
    for (let i = this.head; i < this.path.length; i++) {
      const m = this.path[i], b = m.end;
      if (b.x < left-32 || b.x > right+32 || b.y < top-32 || b.y > bottom+32) continue;
      this.pair(m.start, b, state.engine.time - m.time);
    }
    for (const p of this.poses.values()) {
      if (p.x < left-32 || p.x > right+32 || p.y < top-32 || p.y > bottom+32) continue;
      this.pair(p.start, p, 0);
      // The hull keeps the grass down even when stopped.
      const dx = p.ny * 12 / OFFSET, dy = -p.nx * 12 / OFFSET;
      for (let side = -1; side <= 1; side += 2) {
        const x = p.x + side*p.nx, y = p.y + side*p.ny;
        this.add(x-dx, y-dy, x+dx, y+dy, 1, 1);
      }
    }
    for (const wave of state.shockwaves) {
      const u = (wave.maxLife - wave.life) / .63;
      if (u < 1) this.add(wave.x, wave.y, wave.x, wave.y, 0, 1-u, blastRadius(u));
    }
  }

  // Sample the same swept segments and shock rings as the GPU contact map,
  // visiting only the coarse cells within their pressure radius.
  pressGrass({cols,rows,roots},cell) {
    const d=this.data;
    for(let k=0;k<this.count*STRIDE;k+=STRIDE) {
      if(!d[k+5]) continue;
      const x=d[k],y=d[k+1],X=d[k+2],Y=d[k+3],radius=d[k+6],pad=radius+11;
      const x0=Math.max(0,Math.floor((Math.min(x,X)-pad)/cell));
      const x1=Math.min(cols,Math.ceil((Math.max(x,X)+pad)/cell));
      const y0=Math.max(0,Math.floor((Math.min(y,Y)-pad)/cell));
      const y1=Math.min(rows,Math.ceil((Math.max(y,Y)+pad)/cell));
      const dx=X-x,dy=Y-y,len2=dx*dx+dy*dy || 1;
      for(let j=y0;j<y1;j++) for(let i=x0;i<x1;i++) {
        const root=roots[j*cols+i];
        if(!root || root.pressure>=d[k+5]) continue;
        const u=root.x-x,v=root.y-y;
        const a=Math.max(0,Math.min(1,(u*dx+v*dy)/len2));
        const dist=Math.abs(Math.sqrt((u-a*dx)**2+(v-a*dy)**2)-radius);
        const f=Math.max(0,Math.min(1,(11-dist)/9));
        root.pressure=Math.max(root.pressure,d[k+5]*f*f*(3-2*f));
      }
    }
  }

  // Use the path itself as a short-lived dust emitter. Slow rolling and
  // steering at rest should not produce a continuous cloud.
  drawDust(c, stamp, time, left, top, right, bottom) {
    c.save();
    for (let i = this.path.length - 1; i >= this.head; i--) {
      const {start:a, end:b} = this.path[i];
      const age = (time - b.time) / .54;
      if (age >= 1) break;
      if (b.x < left-26 || b.x > right+26 || b.y < top-26 || b.y > bottom+26) continue;
      const step = Math.floor(b.distance / 7);
      if (step === Math.floor(a.distance / 7)) continue;
      const speed = (b.distance - a.distance) / (b.time - a.time);
      if (speed < 34) continue;
      c.globalAlpha = .23 * Math.min(1,(speed-34)/95) * (1-age) ** 2;
      const size = 8 + 10 * age;
      for (let side = -1; side <= 1; side += 2) {
        const x = b.x + b.nx * side + age * 7;
        const y = b.y + b.ny * side - age * 8;
        c.drawImage(stamp, x-size, y-size, 2*size, 2*size);
      }
    }
    c.restore();
  }

  drawCanvas(c) {
    c.save();
    c.lineWidth = 3.8;
    c.lineCap = 'round';
    c.strokeStyle = '#463618';
    const d = this.data;
    for (let i = 0; i < this.count * STRIDE; i += STRIDE) {
      if (!d[i+4]) continue;
      c.globalAlpha = d[i+4] * .15;
      c.beginPath();
      c.moveTo(d[i], d[i+1]);
      c.lineTo(d[i+2], d[i+3]);
      c.stroke();
    }
    c.restore();
  }
}

// Round caps close the outside of tight bends. MAX blending prevents joints,
// reversals and crossings from accumulating opacity.
const vs = `#version 300 es
layout(location=0) in vec4 ends;
layout(location=1) in vec4 strength;
uniform vec4 bounds;
out vec2 delta;
flat out vec2 segment;
flat out vec4 weight;
void main(){
  vec2 corner = vec2(gl_VertexID & 1, gl_VertexID >> 1);
  float pad = strength.z + (strength.y > 0. ? 11. : 3.);
  vec2 point = mix(min(ends.xy, ends.zw)-pad, max(ends.xy, ends.zw)+pad, corner);
  gl_Position = vec4((point - bounds.xy) / bounds.zw * 2. - 1., 0., 1.);
  delta = point - ends.xy;
  segment = ends.zw - ends.xy;
  weight = strength;
}`;

const fs = `#version 300 es
precision mediump float;
in vec2 delta;
flat in vec2 segment;
flat in vec4 weight;
out vec2 mask;
void main(){
  float segLen2 = max(.0001, dot(segment, segment));
  float t = clamp(dot(delta, segment) / segLen2, 0., 1.);
  float d = abs(length(delta - segment * t) - weight.z);
  mask = weight.xy * (1. - smoothstep(vec2(1.15, 2.), vec2(2.7, 11.), vec2(d)));
  // Subtle cross-bars follow distance travelled, never the display frame rate.
  float link = fract((weight.w + t * sqrt(segLen2)) * (1. / 4.4));
  mask.r *= .79 + .21 * smoothstep(.18, .41, abs(link - .5));
}`;

const TRACK_RING = 3;

export class TrackMap {
  constructor(gl, compile) {
    this.program = compile(gl, vs, fs);
    this.bounds = gl.getUniformLocation(this.program, 'bounds');
    this.ring = [];
    this.ringIndex = 0;
    for (let r = 0; r < TRACK_RING; r++) {
      const vao = gl.createVertexArray();
      const buffer = gl.createBuffer();
      gl.bindVertexArray(vao);
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
      const cap = 512 * STRIDE;
      gl.bufferData(gl.ARRAY_BUFFER, cap * 4, gl.STREAM_DRAW);
      for (let i = 0; i < 2; i++) {
        gl.enableVertexAttribArray(i);
        gl.vertexAttribPointer(i, 4, gl.FLOAT, false, STRIDE * 4, i * 16);
        gl.vertexAttribDivisor(i, 1);
      }
      this.ring.push({ vao, buffer, cap });
    }
    gl.bindVertexArray(null);
    this.framebuffer = gl.createFramebuffer();
    gl.activeTexture(gl.TEXTURE3);
    this.texture = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, this.texture);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    this.clear = new Float32Array(4);
  }

  draw(gl, tracks) {
    if (this.version === tracks.version) return;
    this.version = tracks.version;
    const { x, y, width, height, texWidth, texHeight } = tracks;
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.framebuffer);
    if (texWidth !== this.width || texHeight !== this.height) {
      this.width = texWidth;
      this.height = texHeight;
      gl.activeTexture(gl.TEXTURE3);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RG8, texWidth, texHeight, 0, gl.RG, gl.UNSIGNED_BYTE, null);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D,
        this.texture, 0);
      gl.activeTexture(gl.TEXTURE0);
    }
    gl.viewport(0, 0, texWidth, texHeight);
    gl.clearBufferfv(gl.COLOR, 0, this.clear);
    if (tracks.count) {
      const slot = this.ring[this.ringIndex];
      this.ringIndex = (this.ringIndex + 1) % TRACK_RING;
      const needed = tracks.count * STRIDE;
      gl.useProgram(this.program);
      gl.uniform4f(this.bounds, x, y, width, height);
      gl.bindVertexArray(slot.vao);
      gl.bindBuffer(gl.ARRAY_BUFFER, slot.buffer);
      if (needed > slot.cap) {
        slot.cap = Math.max(needed, slot.cap * 2);
        gl.bufferData(gl.ARRAY_BUFFER, slot.cap * 4, gl.STREAM_DRAW);
      }
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, tracks.data, 0, needed);
      gl.enable(gl.BLEND);
      gl.blendEquation(gl.MAX);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, tracks.count);
      gl.blendEquation(gl.FUNC_ADD);
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  }
}
