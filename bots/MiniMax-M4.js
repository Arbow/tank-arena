// 参赛选手：MiniMax M4 ——「镜面猎手」
// 每帧三层决策：
//   ① 预测：附近每颗炮弹做含墙面反弹的逐帧轨迹推演（墙体桶加速）
//   ② 期望：BFS 迷宫寻路 / 直瞄提前量 / 增量扫描反弹炮，给出「想做什么」
//   ③ 择优：25 组（油门×转向）候选动作各自前向走位模拟，挑「不被打死且最贴近期望」的一组
// 开火前再跑一次弹道模拟：既能打中目标、又不会弹回来打死自己（含自身未来轨迹）。

const PI = Math.PI;
const TAU = PI * 2;
const STEPS = 54; // 弹道/走位预测步数（约 0.9s）
const MAXB = 14; // 最多精细模拟的附近炮弹数
const MAXC = 96;
const G = 6; // 自由栅格分辨率（px）
const BKT = 24; // 墙体桶分辨率（px）
const SHOT_STEPS = 100; // 自伤校验步数
const SWEEP_N = 48; // 反弹炮扫描角度数
const TANK_CLR = 20.5; // 坦克中心可通行净空（半径 15 + 墙半厚 4 + 栅格误差余量）
const BULLET_CLR = 11; // 炮弹可通行净空（半径 4.5 + 墙半厚 4 + 余量）

function normAngle(a) {
  a %= TAU;
  if (a > PI) a -= TAU;
  else if (a < -PI) a += TAU;
  return a;
}

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

export default {
  id: 'MiniMax-M4',
  name: 'MiniMax M4',
  color: '#E11D48',

  init(arena) {
    this.C = arena.constants || this.C;
    this._build(arena);
    this._resetMatch();
  },

  _lazyInit(state) {
    this.C = state.constants;
    this._build({
      width: state.arena.width,
      height: state.arena.height,
      cols: state.arena.cols,
      rows: state.arena.rows,
      cellSize: state.arena.cellSize,
      walls: state.walls,
      constants: state.constants,
    });
    this._resetMatch();
  },

  // ---------------------------------------------------------------- 预计算
  _build(arena) {
    const C = this.C;
    const W = (this.W = arena.width);
    const H = (this.H = arena.height);
    this.cols = arena.cols;
    this.rows = arena.rows;
    this.cs = arena.cellSize;

    const walls = arena.walls;
    const n = walls.length;
    const wH = (this.wH = new Uint8Array(n)); // 1 = 水平墙
    const wA = (this.wA = new Float32Array(n)); // 水平墙的 y / 垂直墙的 x
    const wLo = (this.wLo = new Float32Array(n)); // 水平墙 x 范围 / 垂直墙 y 范围
    const wHi = (this.wHi = new Float32Array(n));
    const wallR = (this.wallR = C.BULLET_RADIUS + C.WALL_HALF_THICKNESS);

    for (let i = 0; i < n; i++) {
      const w = walls[i];
      if (w.orientation === 'horizontal') {
        wH[i] = 1;
        wA[i] = w.y1;
        wLo[i] = Math.min(w.x1, w.x2);
        wHi[i] = Math.max(w.x1, w.x2);
      } else {
        wH[i] = 0;
        wA[i] = w.x1;
        wLo[i] = Math.min(w.y1, w.y2);
        wHi[i] = Math.max(w.y1, w.y2);
      }
    }

    // 墙体桶（CSR）：任意点只需检查所在桶里的几面墙
    const bw = (this.bw = Math.max(1, Math.ceil(W / BKT)));
    const bh = (this.bh = Math.max(1, Math.ceil(H / BKT)));
    const infl = wallR + BKT + 2;
    const bStart = (this.bStart = new Int32Array(bw * bh + 1));
    const span = new Int32Array(n * 4);
    for (let i = 0; i < n; i++) {
      const x1 = wH[i] ? wLo[i] : wA[i];
      const x2 = wH[i] ? wHi[i] : wA[i];
      const y1 = wH[i] ? wA[i] : wLo[i];
      const y2 = wH[i] ? wA[i] : wHi[i];
      const c0 = clamp(Math.floor((x1 - infl) / BKT), 0, bw - 1);
      const c1 = clamp(Math.floor((x2 + infl) / BKT), 0, bw - 1);
      const r0 = clamp(Math.floor((y1 - infl) / BKT), 0, bh - 1);
      const r1 = clamp(Math.floor((y2 + infl) / BKT), 0, bh - 1);
      span[i * 4] = c0;
      span[i * 4 + 1] = c1;
      span[i * 4 + 2] = r0;
      span[i * 4 + 3] = r1;
      for (let r = r0; r <= r1; r++) {
        for (let c = c0; c <= c1; c++) bStart[r * bw + c + 1]++;
      }
    }
    for (let i = 1; i < bStart.length; i++) bStart[i] += bStart[i - 1];
    const bItems = (this.bItems = new Int32Array(bStart[bStart.length - 1]));
    const fill = new Int32Array(bw * bh);
    for (let i = 0; i < n; i++) {
      for (let r = span[i * 4 + 2]; r <= span[i * 4 + 3]; r++) {
        for (let c = span[i * 4]; c <= span[i * 4 + 1]; c++) {
          const cell = r * bw + c;
          bItems[bStart[cell] + fill[cell]++] = i;
        }
      }
    }

    // 净空栅格：每个格心到最近墙体中心线的距离（上限 60）
    const gw = (this.gw = Math.ceil(W / G));
    const gh = (this.gh = Math.ceil(H / G));
    const clr = (this.clr = new Float32Array(gw * gh).fill(60));
    const inflT = 24;
    for (let i = 0; i < n; i++) {
      const x1 = wH[i] ? wLo[i] : wA[i];
      const x2 = wH[i] ? wHi[i] : wA[i];
      const y1 = wH[i] ? wA[i] : wLo[i];
      const y2 = wH[i] ? wA[i] : wHi[i];
      const c0 = clamp(Math.floor((x1 - inflT) / G), 0, gw - 1);
      const c1 = clamp(Math.floor((x2 + inflT) / G), 0, gw - 1);
      const r0 = clamp(Math.floor((y1 - inflT) / G), 0, gh - 1);
      const r1 = clamp(Math.floor((y2 + inflT) / G), 0, gh - 1);
      for (let r = r0; r <= r1; r++) {
        const py = (r + 0.5) * G;
        for (let c = c0; c <= c1; c++) {
          const px = (c + 0.5) * G;
          const qx = px < x1 ? x1 : px > x2 ? x2 : px;
          const qy = py < y1 ? y1 : py > y2 ? y2 : py;
          const dx = px - qx;
          const dy = py - qy;
          const d = Math.sqrt(dx * dx + dy * dy);
          const k = r * gw + c;
          if (d < clr[k]) clr[k] = d;
        }
      }
    }

    // 格子连通图：相邻格心连线净空足够即视为可通行（同时兼容 open 地图的异形掩体）
    const cols = this.cols;
    const rows = this.rows;
    const cs = this.cs;
    const ncell = (this.ncell = cols * rows);
    const nbr = (this.nbr = new Int8Array(ncell * 4).fill(-1));
    const open = (this.open = new Uint8Array(ncell));
    const DR = [-1, 0, 1, 0];
    const DC = [0, 1, 0, -1];
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const i = r * cols + c;
        const x = (c + 0.5) * cs;
        const y = (r + 0.5) * cs;
        let cnt = 0;
        for (let d = 0; d < 4; d++) {
          const r2 = r + DR[d];
          const c2 = c + DC[d];
          if (r2 < 0 || r2 >= rows || c2 < 0 || c2 >= cols) continue;
          if (this._los(x, y, (c2 + 0.5) * cs, (r2 + 0.5) * cs, 21)) {
            nbr[i * 4 + d] = r2 * cols + c2;
            cnt++;
          }
        }
        open[i] = cnt;
      }
    }

    // 复用的临时缓冲
    this.bpx = new Float32Array(MAXB * STEPS);
    this.bpy = new Float32Array(MAXB * STEPS);
    this.blen = new Int16Array(MAXB);
    this.candD = new Float32Array(MAXC);
    this.candI = new Int32Array(MAXC);
    this.tX = new Float32Array(STEPS);
    this.tY = new Float32Array(STEPS);
    this.bestTX = new Float32Array(STEPS);
    this.bestTY = new Float32Array(STEPS);
    this.dist = new Int16Array(ncell);
    this.prev = new Int16Array(ncell);
    this.queue = new Int16Array(ncell);
    this.TH = new Float32Array([-1, -0.45, 0, 0.45, 1]);
    this.TU = new Float32Array([-1, -0.5, 0, 0.5, 1]);
  },

  _resetMatch() {
    this.lastTick = -1;
    this.path = [];
    this.goal = -1;
    this.planTick = -999;
    this.tgtId = null;
    this.aiming = false;
    this.aimFrames = 0;
    this.restFrames = 0;
    this.bankAng = 0;
    this.bankT = 1e9;
    this.bankTick = -999;
    this.bankTgt = null;
    this.sweep = 0;
    this.stuckX = -999;
    this.stuckY = -999;
    this.stuckN = 0;
    this.escape = 0;
    this.escDir = 1;
    this.seed = 20241214;
  },

  _rand() {
    // 确定性伪随机，仅用于打破平局
    this.seed = (Math.imul(this.seed, 1664525) + 1013904223) >>> 0;
    return this.seed / 4294967296;
  },

  // ---------------------------------------------------------------- 几何工具
  _clr(x, y) {
    const gx = (x / G) | 0;
    const gy = (y / G) | 0;
    if (gx < 0 || gy < 0 || gx >= this.gw || gy >= this.gh) return 0;
    return this.clr[gy * this.gw + gx];
  },

  _los(x1, y1, x2, y2, thr) {
    const dx = x2 - x1;
    const dy = y2 - y1;
    const len = Math.sqrt(dx * dx + dy * dy);
    const n = Math.ceil(len / 7);
    if (n <= 0) return this._clr(x1, y1) >= thr;
    for (let i = 0; i <= n; i++) {
      const t = i / n;
      if (this._clr(x1 + dx * t, y1 + dy * t) < thr) return false;
    }
    return true;
  },

  // 炮管线段是否穿墙：返回最早命中的 [t, 是否水平墙]，无命中返回 null
  _barrelHit(ax, ay, bx, by) {
    const wH = this.wH;
    const wA = this.wA;
    const wLo = this.wLo;
    const wHi = this.wHi;
    let bestT = 2;
    let bestH = false;
    for (let i = 0; i < wH.length; i++) {
      if (wH[i] === 1) {
        const wy = wA[i];
        const d1 = ay - wy;
        const d2 = by - wy;
        if (d1 * d2 >= 0) continue;
        const t = (wy - ay) / (by - ay);
        const x = ax + t * (bx - ax);
        if (x >= wLo[i] && x <= wHi[i] && t < bestT) {
          bestT = t;
          bestH = true;
        }
      } else {
        const wx = wA[i];
        const d1 = ax - wx;
        const d2 = bx - wx;
        if (d1 * d2 >= 0) continue;
        const t = (wx - ax) / (bx - ax);
        const y = ay + t * (by - ay);
        if (y >= wLo[i] && y <= wHi[i] && t < bestT) {
          bestT = t;
          bestH = false;
        }
      }
    }
    return bestT <= 1 ? { t: bestT, horizontal: bestH } : null;
  },

  // ---------------------------------------------------------------- 弹道推演
  _simBullets(bullets, me) {
    const candD = this.candD;
    const candI = this.candI;
    let nc = 0;
    const R2 = 430 * 430;
    for (let i = 0; i < bullets.length; i++) {
      const b = bullets[i];
      const dx = b.x - me.x;
      const dy = b.y - me.y;
      const d2 = dx * dx + dy * dy;
      if (d2 > R2) continue;
      if (nc < MAXC || d2 < candD[nc - 1]) {
        if (nc < MAXC) nc++;
        let k = nc - 1;
        while (k > 0 && candD[k - 1] > d2) {
          candD[k] = candD[k - 1];
          candI[k] = candI[k - 1];
          k--;
        }
        candD[k] = d2;
        candI[k] = i;
      }
    }
    const nb = Math.min(nc, MAXB);
    for (let k = 0; k < nb; k++) this._traceBullet(bullets[candI[k]], k);
    return nb;
  },

  _traceBullet(b, k) {
    const C = this.C;
    const dt = C.DT;
    const wallR = this.wallR;
    const wallR2 = wallR * wallR;
    const wH = this.wH;
    const wA = this.wA;
    const wLo = this.wLo;
    const wHi = this.wHi;
    const bStart = this.bStart;
    const bItems = this.bItems;
    const bw = this.bw;
    const bh = this.bh;
    const bpx = this.bpx;
    const bpy = this.bpy;
    const base = k * STEPS;
    let x = b.x;
    let y = b.y;
    let vx = b.vx;
    let vy = b.vy;
    let age = b.age;
    let bounces = b.bounces;
    const maxB = b.maxBounces;
    const ttl = C.BULLET_TTL;
    let n = 0;
    for (let i = 0; i < STEPS; i++) {
      x += vx * dt;
      y += vy * dt;
      age += dt;
      if (x > 0 && y > 0 && x < this.W && y < this.H) {
        const cell = ((y / BKT) | 0) * bw + ((x / BKT) | 0);
        for (let q = bStart[cell], qe = bStart[cell + 1]; q < qe; q++) {
          const w = bItems[q];
          let cx;
          let cy;
          const lo = wLo[w];
          const hi = wHi[w];
          if (wH[w] === 1) {
            cy = wA[w];
            cx = x < lo ? lo : x > hi ? hi : x;
          } else {
            cx = wA[w];
            cy = y < lo ? lo : y > hi ? hi : y;
          }
          const dx = x - cx;
          const dy = y - cy;
          const d2 = dx * dx + dy * dy;
          if (d2 < wallR2) {
            const d = Math.sqrt(d2);
            let nx = 0;
            let ny = 0;
            if (d > 1e-6) {
              nx = dx / d;
              ny = dy / d;
            } else if (wH[w] === 1) {
              ny = vy >= 0 ? -1 : 1;
            } else {
              nx = vx >= 0 ? -1 : 1;
            }
            const dot = vx * nx + vy * ny;
            if (dot < 0) {
              vx -= 2 * dot * nx;
              vy -= 2 * dot * ny;
              bounces++;
            }
            const push = wallR - d + 0.15;
            x += nx * push;
            y += ny * push;
          }
        }
      }
      if (bounces > maxB || age >= ttl) break;
      bpx[base + i] = x;
      bpy[base + i] = y;
      n++;
    }
    this.blen[k] = n;
  },

  // 试射：返回命中目标的步数（未命中或会误伤自己返回 -1）
  // tx/ty 非空时，用自身未来轨迹做自伤校验
  _evalShot(me, ang, tgt, slack, tx, ty) {
    const C = this.C;
    const dt = C.DT;
    const wallR = this.wallR;
    const wallR2 = wallR * wallR;
    const wH = this.wH;
    const wA = this.wA;
    const wLo = this.wLo;
    const wHi = this.wHi;
    const bStart = this.bStart;
    const bItems = this.bItems;
    const bw = this.bw;
    const bh = this.bh;

    const dirX = Math.cos(ang);
    const dirY = Math.sin(ang);
    let x = me.x + dirX * C.BARREL_LEN;
    let y = me.y + dirY * C.BARREL_LEN;
    let vx = dirX * C.BULLET_SPEED;
    let vy = dirY * C.BULLET_SPEED;
    let bounces = 0;
    let age = 0;

    const hit = this._barrelHit(me.x, me.y, x, y);
    if (hit) {
      const safe = Math.max(2, hit.t * C.BARREL_LEN - (C.BULLET_RADIUS + C.WALL_HALF_THICKNESS + 1));
      x = me.x + dirX * safe;
      y = me.y + dirY * safe;
      if (hit.horizontal) vy = -vy;
      else vx = -vx;
      bounces = 1;
    }

    const hitR = C.TANK_RADIUS + C.BULLET_RADIUS + slack;
    const hitR2 = hitR * hitR;
    const selfR = C.TANK_RADIUS + C.BULLET_RADIUS + 9;
    const selfR2 = selfR * selfR;
    const grace = C.SELF_HIT_GRACE;
    const ex0 = tgt.x;
    const ey0 = tgt.y;
    const evx = tgt.vx;
    const evy = tgt.vy;

    for (let i = 0; i < SHOT_STEPS; i++) {
      x += vx * dt;
      y += vy * dt;
      age += dt;
      if (x > 0 && y > 0 && x < this.W && y < this.H) {
        const cell = ((y / BKT) | 0) * bw + ((x / BKT) | 0);
        for (let q = bStart[cell], qe = bStart[cell + 1]; q < qe; q++) {
          const w = bItems[q];
          let cx;
          let cy;
          const lo = wLo[w];
          const hi = wHi[w];
          if (wH[w] === 1) {
            cy = wA[w];
            cx = x < lo ? lo : x > hi ? hi : x;
          } else {
            cx = wA[w];
            cy = y < lo ? lo : y > hi ? hi : y;
          }
          const dx = x - cx;
          const dy = y - cy;
          const d2 = dx * dx + dy * dy;
          if (d2 < wallR2) {
            const d = Math.sqrt(d2);
            let nx = 0;
            let ny = 0;
            if (d > 1e-6) {
              nx = dx / d;
              ny = dy / d;
            } else if (wH[w] === 1) {
              ny = vy >= 0 ? -1 : 1;
            } else {
              nx = vx >= 0 ? -1 : 1;
            }
            const dot = vx * nx + vy * ny;
            if (dot < 0) {
              vx -= 2 * dot * nx;
              vy -= 2 * dot * ny;
              bounces++;
            }
            const push = wallR - d + 0.15;
            x += nx * push;
            y += ny * push;
          }
        }
      }
      if (bounces > C.MAX_BOUNCES || age >= C.BULLET_TTL) break;

      if (bounces >= 1 || age >= grace) {
        const px = tx ? tx[i < STEPS ? i : STEPS - 1] : me.x;
        const py = ty ? ty[i < STEPS ? i : STEPS - 1] : me.y;
        const sx = x - px;
        const sy = y - py;
        if (sx * sx + sy * sy < selfR2) return -1;
      }
      const qx = x - (ex0 + evx * age);
      const qy = y - (ey0 + evy * age);
      if (qx * qx + qy * qy < hitR2) return i;
    }
    return -1;
  },

  // 提前量：解 |E + V·t − M| = 弹速·t，返回最小正根
  _lead(me, tgt) {
    const sp = this.C.BULLET_SPEED;
    const rx = tgt.x - me.x;
    const ry = tgt.y - me.y;
    const a = tgt.vx * tgt.vx + tgt.vy * tgt.vy - sp * sp;
    const b = 2 * (rx * tgt.vx + ry * tgt.vy);
    const c = rx * rx + ry * ry;
    if (Math.abs(a) < 1e-6) return b < 0 ? -c / b : -1;
    const disc = b * b - 4 * a * c;
    if (disc < 0) return -1;
    const s = Math.sqrt(disc);
    const t1 = (-b - s) / (2 * a);
    const t2 = (-b + s) / (2 * a);
    if (t1 > 0 && t2 > 0) return Math.min(t1, t2);
    return t1 > 0 ? t1 : t2 > 0 ? t2 : -1;
  },

  // ---------------------------------------------------------------- 寻路
  _plan(me, enemies, arena, zoneDanger, tick) {
    this.planTick = tick;
    const cols = this.cols;
    const rows = this.rows;
    const cs = this.cs;
    const ncell = this.ncell;
    const dist = this.dist;
    const prev = this.prev;
    const q = this.queue;
    const nbr = this.nbr;
    const open = this.open;

    const mc = clamp(Math.floor(me.x / cs), 0, cols - 1);
    const mr = clamp(Math.floor(me.y / cs), 0, rows - 1);
    const start = mr * cols + mc;

    dist.fill(-1);
    prev.fill(-1);
    let qh = 0;
    let qt = 0;
    q[qt++] = start;
    dist[start] = 0;
    while (qh < qt) {
      const u = q[qh++];
      for (let d = 0; d < 4; d++) {
        const v = nbr[u * 4 + d];
        if (v >= 0 && dist[v] < 0) {
          dist[v] = dist[u] + 1;
          prev[v] = u;
          q[qt++] = v;
        }
      }
    }

    const scx = arena.shrinkCenter.x;
    const scy = arena.shrinkCenter.y;
    const shrinkR = arena.shrinkRadius;
    const shrinkActive = arena.shrinkActive;

    let best = start;
    let bestS = -1e9;
    for (let i = 0; i < ncell; i++) {
      const dd = dist[i];
      if (dd < 0 || dd > 7) continue;
      const r = (i / cols) | 0;
      const c = i % cols;
      const x = (c + 0.5) * cs;
      const y = (r + 0.5) * cs;
      let s = open[i] * 4.5;

      const dC = Math.sqrt((x - scx) * (x - scx) + (y - scy) * (y - scy));
      if (shrinkActive) {
        const lim = shrinkR - 45;
        if (dC > lim) s -= 80 + (dC - lim) * 0.6;
        else s += (lim - dC) * 0.04;
      } else {
        s -= Math.abs(dC - 260) * 0.012;
      }

      let near = 1e9;
      let los = 0;
      for (let k = 0; k < enemies.length; k++) {
        const e = enemies[k];
        const de = Math.sqrt((x - e.x) * (x - e.x) + (y - e.y) * (y - e.y));
        if (de < near) near = de;
        if (de < 330 && de > 90 && this._los(x, y, e.x, e.y, BULLET_CLR)) los++;
      }
      if (near < 110) s -= 35;
      else if (near < 190) s -= 10;
      else s += Math.min(near, 420) * 0.02;
      s += Math.min(los, 2) * 7;

      s -= dd * 1.6;
      if (i === this.goal) s += 4;
      if (s > bestS) {
        bestS = s;
        best = i;
      }
    }

    if (zoneDanger) {
      // 毒圈逼近：直接去离圆心最近的格子
      let bd = 1e9;
      for (let i = 0; i < ncell; i++) {
        if (dist[i] < 0) continue;
        const r = (i / cols) | 0;
        const c = i % cols;
        const dx = (c + 0.5) * cs - scx;
        const dy = (r + 0.5) * cs - scy;
        const d = dx * dx + dy * dy;
        if (d < bd) {
          bd = d;
          best = i;
        }
      }
    }

    this.goal = best;
    const path = [];
    let cur = best;
    let guard = 0;
    while (cur >= 0 && guard++ < ncell) {
      path.push(cur);
      if (cur === start) break;
      cur = prev[cur];
    }
    path.reverse();
    this.path = path;
  },

  // ---------------------------------------------------------------- 每帧决策
  update(state) {
    if (!this.bpx) this._lazyInit(state);
    const C = this.C;
    const me = state.me;
    const arena = state.arena;
    const enemies = state.enemies;
    const dt = C.DT;
    const tick = state.tick;
    if (tick <= this.lastTick) this._resetMatch();
    this.lastTick = tick;

    // 1) 预测附近炮弹轨迹
    const nb = this._simBullets(state.bullets, me);

    const scx = arena.shrinkCenter.x;
    const scy = arena.shrinkCenter.y;
    const shrinkR = arena.shrinkRadius;
    const shrinkActive = arena.shrinkActive;
    const myDC = Math.sqrt((me.x - scx) * (me.x - scx) + (me.y - scy) * (me.y - scy));
    const zoneDanger = shrinkActive && (me.outsideZone || myDC > shrinkR - 40);

    // 2) 选目标：近 + 有视线 + 正对着我 的优先
    let tgt = null;
    let tgtS = -1e9;
    let tgtD = 1e9;
    for (let i = 0; i < enemies.length; i++) {
      const e = enemies[i];
      const d = Math.sqrt((e.x - me.x) * (e.x - me.x) + (e.y - me.y) * (e.y - me.y));
      let s = -d;
      if (d < 460 && this._los(me.x, me.y, e.x, e.y, BULLET_CLR)) s += 170;
      if (d < 80) s -= 50;
      if (Math.abs(normAngle(Math.atan2(me.y - e.y, me.x - e.x) - e.angle)) < 0.3) s += 35;
      if (e.id === this.tgtId) s += 30;
      if (s > tgtS) {
        tgtS = s;
        tgt = e;
        tgtD = d;
      }
    }
    this.tgtId = tgt ? tgt.id : null;

    // 3) 瞄准：先直瞄提前量，无视线则增量扫描反弹炮
    let aimAng = 0;
    let aimOk = false;
    let aimSlack = 24;
    if (tgt) {
      const lead = this._lead(me, tgt);
      if (lead > 0 && lead < 2.2) {
        const ax = tgt.x + tgt.vx * lead;
        const ay = tgt.y + tgt.vy * lead;
        if (this._los(me.x, me.y, ax, ay, BULLET_CLR)) {
          aimAng = Math.atan2(ay - me.y, ax - me.x);
          aimOk = true;
          aimSlack = 12;
        }
      }
      if (!aimOk) {
        if (this.bankTgt !== tgt.id) {
          this.bankTgt = tgt.id;
          this.bankT = 1e9;
          this.sweep = 0;
        }
        // 复核上一轮最优反弹角（位置变化后可能失效）
        if (tick - this.bankTick > 8 && this.bankT < 1e9) {
          if (this._evalShot(me, this.bankAng, tgt, 24, null) < 0) this.bankT = 1e9;
          this.bankTick = tick;
        }
        for (let k = 0; k < 4; k++) {
          const ang = -PI + this.sweep * (TAU / SWEEP_N);
          this.sweep = (this.sweep + 1) % SWEEP_N;
          const h = this._evalShot(me, ang, tgt, 24, null);
          if (h >= 0 && h < this.bankT) {
            this.bankT = h;
            this.bankAng = ang;
            this.bankTick = tick;
          }
        }
        if (this.bankT < 1e9) {
          aimAng = this.bankAng;
          aimOk = true;
        }
      } else {
        this.bankT = 1e9;
      }
    }

    // 4) 寻路与期望动作
    if (tick - this.planTick >= 10 || this.goal < 0 || !this.path.length) {
      this._plan(me, enemies, arena, zoneDanger, tick);
    }
    const cols = this.cols;
    const cs = this.cs;
    const path = this.path;
    let wp = path.length > 1 ? path[1] : path[0];
    for (let k = Math.min(path.length - 1, 3); k >= 1; k--) {
      const cell = path[k];
      const x = ((cell % cols) + 0.5) * cs;
      const y = (((cell / cols) | 0) + 0.5) * cs;
      if (this._los(me.x, me.y, x, y, TANK_CLR)) {
        wp = cell;
        break;
      }
    }
    let wantX = wp !== undefined ? ((wp % cols) + 0.5) * cs : scx;
    let wantY = wp !== undefined ? (((wp / cols) | 0) + 0.5) * cs : scy;

    // 卡死检测：长时间没挪窝就倒车脱困
    if (tick % 40 === 0) {
      const moved = Math.sqrt((me.x - this.stuckX) * (me.x - this.stuckX) + (me.y - this.stuckY) * (me.y - this.stuckY));
      if (moved < 12 && !this.aiming) {
        this.stuckN++;
        this.escape = 26;
        this.escDir = this.stuckN % 2 === 0 ? 1 : -1;
        this.planTick = -999;
      } else {
        this.stuckN = 0;
      }
      this.stuckX = me.x;
      this.stuckY = me.y;
    }

    // 瞄准 / 走位 模式仲裁（带冷却，避免原地转圈瞄准）
    const diffAim = aimOk ? normAngle(aimAng - me.angle) : 0;
    let aimMode = false;
    if (aimOk && !zoneDanger && this.escape <= 0) {
      if (this.aiming) aimMode = true;
      else if (this.restFrames <= 0 && Math.abs(diffAim) < 2.0) aimMode = true;
    }
    if (aimMode) {
      this.aimFrames++;
      if (this.aimFrames > 45) {
        aimMode = false;
        this.restFrames = 22;
      }
    } else {
      this.aimFrames = 0;
      if (this.restFrames > 0) this.restFrames--;
    }
    this.aiming = aimMode;

    let wantU;
    let wantTh;
    if (this.escape > 0) {
      this.escape--;
      wantU = this.escDir;
      wantTh = -0.9;
    } else if (aimMode) {
      wantU = clamp(diffAim * 4, -1, 1);
      const standoff = 200;
      wantTh = clamp((tgtD - standoff) / 140, -0.8, 0.8);
      const inv = 1 / (tgtD || 1);
      wantX = tgt.x + (me.x - tgt.x) * inv * standoff;
      wantY = tgt.y + (me.y - tgt.y) * inv * standoff;
    } else {
      const diffMove = normAngle(Math.atan2(wantY - me.y, wantX - me.x) - me.angle);
      const ad = Math.abs(diffMove);
      wantU = clamp(diffMove * 4, -1, 1);
      wantTh = ad < 0.5 ? 1 : ad < 1.2 ? 0.4 : 0.1;
      if (zoneDanger) wantTh = ad < 0.9 ? 1 : 0.3;
      // 正前方顶墙：改成倒车
      if (this._clr(me.x + Math.cos(me.angle) * 26, me.y + Math.sin(me.angle) * 26) < TANK_CLR) {
        wantTh = Math.min(wantTh, -0.45);
      }
    }

    // 5) 候选动作前向模拟择优
    const TH = this.TH;
    const TU = this.TU;
    const bpx = this.bpx;
    const bpy = this.bpy;
    const blen = this.blen;
    const tX = this.tX;
    const tY = this.tY;
    const turnRate = C.MAX_TURN_SPEED * dt;
    const fwd = C.MAX_FORWARD_SPEED * dt;
    const back = C.MAX_BACKWARD_SPEED * dt;
    const hitR = C.TANK_RADIUS + C.BULLET_RADIUS + 5;
    const hitR2 = hitR * hitR;
    const thr = this._clr(me.x, me.y) < TANK_CLR ? TANK_CLR - 5 : TANK_CLR;

    let bestS = -1e18;
    let bestTh = 0;
    let bestU = 0;
    let bestDeath = -1;
    let bestClr = 0;
    for (let ti = 0; ti < 5; ti++) {
      const th = TH[ti];
      for (let ui = 0; ui < 5; ui++) {
        const u = TU[ui];
        let a = me.angle;
        let x = me.x;
        let y = me.y;
        let death = -1;
        let minClr = 99;
        for (let i = 0; i < STEPS; i++) {
          a += u * turnRate;
          const sp = th >= 0 ? th * fwd : th * back;
          const nx = x + Math.cos(a) * sp;
          const ny = y + Math.sin(a) * sp;
          if (this._clr(nx, ny) >= thr) {
            x = nx;
            y = ny;
          } else if (this._clr(nx, y) >= thr) {
            x = nx;
          } else if (this._clr(x, ny) >= thr) {
            y = ny;
          }
          tX[i] = x;
          tY[i] = y;
          for (let b = 0; b < nb; b++) {
            if (i >= blen[b]) continue;
            const ddx = bpx[b * STEPS + i] - x;
            const ddy = bpy[b * STEPS + i] - y;
            const d2 = ddx * ddx + ddy * ddy;
            if (d2 < hitR2) {
              death = i;
              break;
            }
            if (d2 < minClr * minClr) minClr = Math.sqrt(d2);
          }
          if (death >= 0) break;
        }

        let s;
        if (death >= 0) {
          s = -1000 + death * 4;
        } else {
          s = Math.min(minClr, 34) - 34;
          s -= Math.abs(u - wantU) * 7 + Math.abs(th - wantTh) * 5;
          const ddx = x - wantX;
          const ddy = y - wantY;
          s -= Math.sqrt(ddx * ddx + ddy * ddy) * 0.05;
          const c = this._clr(x, y);
          if (c < 26) s -= (26 - c) * 0.6;
          if (shrinkActive) {
            const dz = Math.sqrt((x - scx) * (x - scx) + (y - scy) * (y - scy)) - shrinkR;
            if (dz > -25) s -= (dz + 25) * 1.2;
          }
        }
        if (s > bestS) {
          bestS = s;
          bestTh = th;
          bestU = u;
          bestDeath = death;
          bestClr = minClr;
          const bt = this.bestTX;
          const by = this.bestTY;
          const lim = death >= 0 ? death : STEPS;
          for (let i = 0; i < lim; i++) {
            bt[i] = tX[i];
            by[i] = tY[i];
          }
          for (let i = lim; i < STEPS; i++) {
            bt[i] = tX[lim - 1];
            by[i] = tY[lim - 1];
          }
        }
      }
    }

    // 无威胁时直接执行策略动作（比离散候选更精确，尤其利于瞄准）
    let outU = bestU;
    let outTh = bestTh;
    if (bestDeath < 0 && bestClr >= 38) {
      outU = wantU;
      outTh = wantTh;
    }

    // 6) 开火判定：角度对准 + 试射确认命中且不误伤自己
    let fire = false;
    if (tgt && aimOk && bestDeath < 0 && me.cooldown <= 0 && me.activeBullets < me.maxBullets) {
      const tol = clamp(Math.atan2(C.TANK_RADIUS + C.BULLET_RADIUS, tgtD) * 0.8, 0.03, 0.3);
      if (Math.abs(normAngle(aimAng - me.angle)) < tol) {
        const slack = me.activeBullets >= 4 ? 8 : aimSlack;
        if (this._evalShot(me, me.angle, tgt, slack, this.bestTX, this.bestTY) >= 0) fire = true;
      }
    }

    return { throttle: outTh, turn: outU, fire };
  },
};
