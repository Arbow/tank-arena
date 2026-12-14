// 参赛选手：DeepSeek v4.1Flash 1214
// 策略：反弹弹道预测躲避（考虑 0.16s 自杀豁免 / TTL / 反弹上限 + 缩圈）
//      + 网格 BFS 迷宫寻路 + 提前量直射 / 一次镜面反弹瞄准
//      + 开火前自伤与命中完整模拟（不朝死墙盲射）

const PI = Math.PI;
const TWO_PI = Math.PI * 2;
const TURNS = [-1, -0.5, 0, 0.5, 1];
const THROTTLES = [-1, 0, 0.6, 1];

function normAngle(a) {
  a %= TWO_PI;
  if (a > PI) a -= TWO_PI;
  else if (a < -PI) a += TWO_PI;
  return a;
}
function clamp(v, lo, hi) { return v < lo ? lo : (v > hi ? hi : v); }

export default {
  id: 'DeepSeek-v4.1Flash-1214',
  name: 'DeepSeek v4.1Flash 1214',
  color: '#0891B2',

  init(arena) {
    this.W = arena.width;
    this.Ht = arena.height;
    this.cs = arena.cellSize;
    this.cols = arena.cols;
    this.rows = arena.rows;
    this.mapType = arena.mapType;

    const walls = arena.walls.map((w) => {
      const dx = w.x2 - w.x1;
      const dy = w.y2 - w.y1;
      return {
        x1: w.x1, y1: w.y1, x2: w.x2, y2: w.y2,
        dx, dy, lenSq: dx * dx + dy * dy || 1,
        horiz: w.orientation === 'horizontal',
      };
    });
    this.walls = walls;

    // 空间哈希（格 = 场地格大小），墙按包围盒外扩 21px 注册，覆盖坦克半径 19
    const hc = Math.max(1, Math.ceil(this.W / this.cs));
    const hr = Math.max(1, Math.ceil(this.Ht / this.cs));
    this.hc = hc;
    this.hr = hr;
    const hash = new Array(hc * hr);
    for (let i = 0; i < hash.length; i++) hash[i] = [];
    for (const w of walls) {
      const xmin = Math.min(w.x1, w.x2) - 21;
      const xmax = Math.max(w.x1, w.x2) + 21;
      const ymin = Math.min(w.y1, w.y2) - 21;
      const ymax = Math.max(w.y1, w.y2) + 21;
      const c0 = clamp(Math.floor(xmin / this.cs), 0, hc - 1);
      const c1 = clamp(Math.floor(xmax / this.cs), 0, hc - 1);
      const r0 = clamp(Math.floor(ymin / this.cs), 0, hr - 1);
      const r1 = clamp(Math.floor(ymax / this.cs), 0, hr - 1);
      for (let r = r0; r <= r1; r++) {
        for (let c = c0; c <= c1; c++) hash[r * hc + c].push(w);
      }
    }
    this.hash = hash;

    // 网格中心 + 邻接表（中线可通行才连边）
    const n = this.cols * this.rows;
    this.cellN = n;
    this.cx = new Float64Array(n);
    this.cy = new Float64Array(n);
    for (let r = 0; r < this.rows; r++) {
      for (let c = 0; c < this.cols; c++) {
        const i = r * this.cols + c;
        this.cx[i] = (c + 0.5) * this.cs;
        this.cy[i] = (r + 0.5) * this.cs;
      }
    }
    const adj = new Array(n);
    for (let i = 0; i < n; i++) adj[i] = [];
    const passable = (i, j) =>
      this.lineClear(this.cx[i], this.cy[i], this.cx[j], this.cy[j], 19.8);
    for (let r = 0; r < this.rows; r++) {
      for (let c = 0; c < this.cols; c++) {
        const i = r * this.cols + c;
        if (c + 1 < this.cols) {
          const j = i + 1;
          if (passable(i, j)) { adj[i].push(j); adj[j].push(i); }
        }
        if (r + 1 < this.rows) {
          const j = i + this.cols;
          if (passable(i, j)) { adj[i].push(j); adj[j].push(i); }
        }
      }
    }
    this.adj = adj;
    this.bfsDist = new Int32Array(n);
    this.bfsPrev = new Int32Array(n);
    this.queue = new Int32Array(n);

    // 墙线表（用于一次镜面反弹瞄准）
    const hMap = new Map();
    const vMap = new Map();
    for (const w of walls) {
      if (w.horiz) {
        let arr = hMap.get(w.y1);
        if (!arr) { arr = []; hMap.set(w.y1, arr); }
        arr.push([Math.min(w.x1, w.x2), Math.max(w.x1, w.x2)]);
      } else {
        let arr = vMap.get(w.x1);
        if (!arr) { arr = []; vMap.set(w.x1, arr); }
        arr.push([Math.min(w.y1, w.y2), Math.max(w.y1, w.y2)]);
      }
    }
    this.hLines = [];
    hMap.forEach((segs, coord) => this.hLines.push({ coord, segs }));
    this.vLines = [];
    vMap.forEach((segs, coord) => this.vLines.push({ coord, segs }));

    // 固定参数
    this.HORIZON = 60;
    this.EVAL_H = 24; // 候选动作仿真窗（0.4s）：更短更灵活，靠逐帧重规划滚动
    this.BULLET_CAP = 4;
    this.firePathX = new Float64Array(31);
    this.firePathY = new Float64Array(31);
    this.firePathN = 31;
    this.simX = new Float64Array(this.HORIZON + 1);
    this.simY = new Float64Array(this.HORIZON + 1);

    this.lastTurn = 0;
    this.lastThrottle = 0;
    this.aim = null;
    this.aimTick = -1000;
    this.tracks = new Map();
    this._ex = 0;
    this._ey = 0;

    this.shrinkCenterX = this.W / 2;
    this.shrinkCenterY = this.Ht / 2;
    this.R0 = Math.hypot(this.W / 2, this.Ht / 2) + 24;
  },

  cellIndex(x, y) {
    let c = Math.floor(x / this.cs);
    if (c < 0) c = 0; else if (c >= this.hc) c = this.hc - 1;
    let r = Math.floor(y / this.cs);
    if (r < 0) r = 0; else if (r >= this.hr) r = this.hr - 1;
    return r * this.hc + c;
  },

  // 用「角速度圆弧」预测敌人的未来位置（写 this._ex/_ey），比匀速直线更贴合会转向的对手
  enemyPosAt(e, tau) {
    const tr = this.tracks ? this.tracks.get(e.id) : null;
    const sp = tr ? tr.speed : Math.hypot(e.vx, e.vy);
    const w = tr ? tr.omega : 0;
    const a0 = e.angle;
    if (Math.abs(w) < 0.08 || sp < 1) {
      this._ex = e.x + Math.cos(a0) * sp * tau;
      this._ey = e.y + Math.sin(a0) * sp * tau;
    } else {
      const a1 = a0 + w * tau;
      this._ex = e.x + (sp / w) * (Math.sin(a1) - Math.sin(a0));
      this._ey = e.y - (sp / w) * (Math.cos(a1) - Math.cos(a0));
    }
  },

  lineClear(x1, y1, x2, y2, clearance) {
    const dx = x2 - x1;
    const dy = y2 - y1;
    const d2 = dx * dx + dy * dy;
    if (d2 < 1e-9) return true;
    const d = Math.sqrt(d2);
    const c2 = clearance * clearance;
    const steps = Math.max(1, Math.ceil(d / 3));
    for (let s = 0; s <= steps; s++) {
      const t = s / steps;
      const x = x1 + dx * t;
      const y = y1 + dy * t;
      const cw = this.hash[this.cellIndex(x, y)];
      for (let wi = 0; wi < cw.length; wi++) {
        const w = cw[wi];
        let tt = ((x - w.x1) * w.dx + (y - w.y1) * w.dy) / w.lenSq;
        if (tt < 0) tt = 0; else if (tt > 1) tt = 1;
        const qx = w.x1 + tt * w.dx;
        const qy = w.y1 + tt * w.dy;
        const ex = x - qx;
        const ey = y - qy;
        if (ex * ex + ey * ey < c2) return false;
      }
    }
    return true;
  },

  bfsFrom(start) {
    const N = this.cellN;
    const adj = this.adj;
    const dist = this.bfsDist;
    const prev = this.bfsPrev;
    const q = this.queue;
    for (let i = 0; i < N; i++) { dist[i] = -1; prev[i] = -1; }
    let head = 0;
    let tail = 0;
    q[tail++] = start;
    dist[start] = 0;
    while (head < tail) {
      const u = q[head++];
      const nb = adj[u];
      for (let i = 0; i < nb.length; i++) {
        const v = nb[i];
        if (dist[v] === -1) {
          dist[v] = dist[u] + 1;
          prev[v] = u;
          q[tail++] = v;
        }
      }
    }
  },

  // 返回从 BFS 起点出发、朝 goal 的下一格（goal==start 时返回 start；不可达 -1）
  nextCellToward(goal) {
    if (this.bfsDist[goal] < 0) return -1;
    if (this.bfsDist[goal] === 0) return goal;
    let cur = goal;
    let guard = 0;
    while (this.bfsDist[cur] > 1 && guard < 512) {
      cur = this.bfsPrev[cur];
      guard++;
    }
    return cur;
  },

  // 对场上所有可能威胁到自己的炮弹做前向轨迹预测（含反弹）
  predictBullets(state, H) {
    const me = state.me;
    const C = state.constants;
    const dt = state.dt;
    const bullets = state.bullets;
    const sub = 4; // 与引擎 4 子步一致，避免反弹预测漂移
    const sdt = dt / sub;
    const bwr = C.BULLET_RADIUS + C.WALL_HALF_THICKNESS;
    const bwr2 = bwr * bwr;
    const grace = C.SELF_HIT_GRACE;
    const ttl = C.BULLET_TTL;
    const hitR = C.TANK_RADIUS + C.BULLET_RADIUS + 7;
    const hitR2 = hitR * hitR;
    const reach = (C.BULLET_SPEED + C.MAX_FORWARD_SPEED) * (H * dt) + hitR + 4;
    const out = [];
    for (let bi = 0; bi < bullets.length; bi++) {
      const kb = bullets[bi];
      const ddx0 = kb.x - me.x;
      const ddy0 = kb.y - me.y;
      if (ddx0 * ddx0 + ddy0 * ddy0 > reach * reach) continue;
      const isOwn = kb.ownerId === me.id;
      let x = kb.x, y = kb.y, vx = kb.vx, vy = kb.vy;
      let age = kb.age, bounces = kb.bounces;
      const maxB = kb.maxBounces;
      const px = new Float64Array(H + 1);
      const py = new Float64Array(H + 1);
      const lethal = new Uint8Array(H + 1);
      px[0] = x; py[0] = y;
      let n = 0;
      let alive = true;
      for (let k = 1; k <= H; k++) {
        if (!alive) break;
        for (let s = 0; s < sub; s++) {
          age += sdt;
          x += vx * sdt;
          y += vy * sdt;
          const cw = this.hash[this.cellIndex(x, y)];
          for (let wi = 0; wi < cw.length; wi++) {
            const w = cw[wi];
            let tt = ((x - w.x1) * w.dx + (y - w.y1) * w.dy) / w.lenSq;
            if (tt < 0) tt = 0; else if (tt > 1) tt = 1;
            const qx = w.x1 + tt * w.dx;
            const qy = w.y1 + tt * w.dy;
            const ex = x - qx;
            const ey = y - qy;
            const dsq = ex * ex + ey * ey;
            if (dsq < bwr2) {
              const dist = Math.sqrt(dsq);
              let nx, ny;
              if (dist > 1e-6) { nx = ex / dist; ny = ey / dist; }
              else if (w.horiz) { nx = 0; ny = vy >= 0 ? -1 : 1; }
              else { nx = vx >= 0 ? -1 : 1; ny = 0; }
              const dot = vx * nx + vy * ny;
              if (dot < 0) { vx -= 2 * dot * nx; vy -= 2 * dot * ny; bounces += 1; }
              const push = bwr - dist + 0.15;
              x += nx * push;
              y += ny * push;
            }
          }
          if (age >= ttl || bounces > maxB) { alive = false; break; }
        }
        if (!alive) break;
        n = k;
        px[k] = x; py[k] = y;
        lethal[k] = isOwn ? ((age >= grace || bounces > 0) ? 1 : 0) : 1;
      }
      if (n === 0) continue;
      // 可达性过滤：任意时刻是否可能贴到自己
      let relevant = false;
      for (let k = 1; k <= n; k++) {
        if (!lethal[k]) continue;
        const ax = px[k] - me.x;
        const ay = py[k] - me.y;
        const rk = C.MAX_FORWARD_SPEED * (k * dt) + hitR;
        if (ax * ax + ay * ay <= rk * rk) { relevant = true; break; }
      }
      if (!relevant) continue;
      out.push({ id: kb.id, own: isOwn, px, py, lethal, n });
    }
    return out;
  },

  // 开火前完整模拟：从预测的坦克位姿发射一颗新弹，判断是否命中敌人 / 自伤
  simulateNewShot(state, px, py, angle, pathX, pathY, pathN) {
    const C = state.constants;
    const dirX = Math.cos(angle);
    const dirY = Math.sin(angle);
    const BL = C.BARREL_LEN;
    const BR = C.BULLET_RADIUS;
    const WH = C.WALL_HALF_THICKNESS;
    const spd = C.BULLET_SPEED;
    const ax = px, ay = py;
    const bx = px + dirX * BL, by = py + dirY * BL;
    // 炮管穿墙：与引擎 _spawnBullet 相同的线段相交 + 最早反弹
    let earliestT = 2;
    let earliestW = null;
    const rdx = bx - ax, rdy = by - ay;
    for (let i = 0; i < this.walls.length; i++) {
      const w = this.walls[i];
      const sdx = w.x2 - w.x1, sdy = w.y2 - w.y1;
      const denom = rdx * sdy - rdy * sdx;
      if (Math.abs(denom) < 1e-9) continue;
      const qpx = w.x1 - ax, qpy = w.y1 - ay;
      const t = (qpx * sdy - qpy * sdx) / denom;
      const u = (qpx * rdy - qpy * rdx) / denom;
      if (t >= 0 && t <= 1 && u >= 0 && u <= 1 && t < earliestT) {
        earliestT = t;
        earliestW = w;
      }
    }
    let x, y, vx, vy, bounces;
    if (earliestW) {
      const safeDist = Math.max(2, earliestT * BL - (BR + WH + 1));
      x = ax + dirX * safeDist;
      y = ay + dirY * safeDist;
      vx = dirX * spd; vy = dirY * spd;
      if (earliestW.horiz) vy = -vy; else vx = -vx;
      bounces = 1;
    } else {
      x = bx; y = by;
      vx = dirX * spd; vy = dirY * spd;
      bounces = 0;
    }

    const sub = 4; // 与引擎一致；2 子步会在墙边隧穿/法线反号，漏判自杀
    const sdt = state.dt / sub;
    const bwr = BR + WH;
    const bwr2 = bwr * bwr;
    const hitR = C.TANK_RADIUS + BR;
    const hitR2 = hitR * hitR;
    const selfR = hitR + 2;
    const selfR2 = selfR * selfR;
    const maxB = C.MAX_BOUNCES;
    const ttl = C.BULLET_TTL;
    const grace = C.SELF_HIT_GRACE;
    const enemies = state.enemies;
    let age = 0;
    let hit = false;
    let hitTime = 0;
    let hitEnemyId = null;
    let selfRisk = false;
    let selfTime = 0;
    let minApp2 = Infinity;
    const HIT_SCAN_TIME = 1.0;
    const SELF_SCAN_TIME = 2.0; // 更远期的回弹由每帧危险预测+躲避接管
    const nEn = enemies.length;
    const FR_MAX = Math.ceil(HIT_SCAN_TIME / state.dt) + 2;
    const epx = new Float64Array(FR_MAX * nEn);
    const epy = new Float64Array(FR_MAX * nEn);
    for (let ei = 0; ei < nEn; ei++) {
      const e = enemies[ei];
      const tr = this.tracks ? this.tracks.get(e.id) : null;
      const sp = tr ? tr.speed : Math.hypot(e.vx, e.vy);
      const w = tr ? tr.omega : 0;
      const a0 = e.angle;
      if (Math.abs(w) < 0.08 || sp < 1) {
        const vx0 = Math.cos(a0) * sp;
        const vy0 = Math.sin(a0) * sp;
        for (let k = 0; k < FR_MAX; k++) {
          const tau = (k + 1) * state.dt;
          epx[k * nEn + ei] = e.x + vx0 * tau;
          epy[k * nEn + ei] = e.y + vy0 * tau;
        }
      } else {
        for (let k = 0; k < FR_MAX; k++) {
          const tau = (k + 1) * state.dt;
          const a1 = a0 + w * tau;
          epx[k * nEn + ei] = e.x + (sp / w) * (Math.sin(a1) - Math.sin(a0));
          epy[k * nEn + ei] = e.y - (sp / w) * (Math.cos(a1) - Math.cos(a0));
        }
      }
    }
    const totalSteps = Math.ceil(ttl / sdt);
    for (let step = 0; step < totalSteps; step++) {
      age += sdt;
      x += vx * sdt;
      y += vy * sdt;
      const cw = this.hash[this.cellIndex(x, y)];
      for (let wi = 0; wi < cw.length; wi++) {
        const w = cw[wi];
        let tt = ((x - w.x1) * w.dx + (y - w.y1) * w.dy) / w.lenSq;
        if (tt < 0) tt = 0; else if (tt > 1) tt = 1;
        const qx = w.x1 + tt * w.dx;
        const qy = w.y1 + tt * w.dy;
        const ex = x - qx;
        const ey = y - qy;
        const dsq = ex * ex + ey * ey;
        if (dsq < bwr2) {
          const dist = Math.sqrt(dsq);
          let nx, ny;
          if (dist > 1e-6) { nx = ex / dist; ny = ey / dist; }
          else if (w.horiz) { nx = 0; ny = vy >= 0 ? -1 : 1; }
          else { nx = vx >= 0 ? -1 : 1; ny = 0; }
          const dot = vx * nx + vy * ny;
          if (dot < 0) { vx -= 2 * dot * nx; vy -= 2 * dot * ny; bounces += 1; }
          const push = bwr - dist + 0.15;
          x += nx * push;
          y += ny * push;
        }
      }
      if (age >= ttl || bounces > maxB) break;
      if (age <= HIT_SCAN_TIME) {
        let kf = Math.ceil(age / state.dt) - 1;
        if (kf < 0) kf = 0; else if (kf >= FR_MAX) kf = FR_MAX - 1;
        const base = kf * nEn;
        for (let ei = 0; ei < nEn; ei++) {
          const ex = epx[base + ei];
          const ey = epy[base + ei];
          const ddx = ex - x;
          const ddy = ey - y;
          const d2 = ddx * ddx + ddy * ddy;
          if (age <= 1.6 && d2 < minApp2) minApp2 = d2;
          if (!hit && d2 <= hitR2) {
            hit = true;
            hitTime = age;
            hitEnemyId = enemies[ei].id;
          }
        }
      }
      // 注意：即使预测命中敌人，也继续模拟整条弹道检查自伤，
      // 因为敌人可能躲开，子弹会继续反弹
      if (age <= SELF_SCAN_TIME && !(age < grace && bounces === 0)) {
        let qi = Math.floor(age / state.dt - 1e-9);
        if (qi >= pathN) qi = pathN - 1;
        if (qi < 0) qi = 0;
        const tx2 = pathN > 0 ? pathX[qi] : px;
        const ty2 = pathN > 0 ? pathY[qi] : py;
        const ddx = tx2 - x;
        const ddy = ty2 - y;
        const sdx2 = px - x;
        const sdy2 = py - y;
        if (ddx * ddx + ddy * ddy <= selfR2 || sdx2 * sdx2 + sdy2 * sdy2 <= selfR2) {
          selfRisk = true;
          selfTime = age;
          break;
        }
      }
    }
    return {
      hit: hit && !selfRisk,
      self: selfRisk,
      hitTime,
      selfTime,
      enemyId: hitEnemyId,
      minApproach: minApp2 < Infinity ? Math.sqrt(minApp2) : Infinity,
    };
  },

  // 计算瞄准方向：提前量直射 + 一次镜面反弹（供转向偏好用）
  updateAim(state) {
    const me = state.me;
    const C = state.constants;
    const enemies = state.enemies;
    const s = C.BULLET_SPEED;
    let best = null;

    // 直射（含提前量，角速度圆弧预测）
    for (let ei = 0; ei < enemies.length; ei++) {
      const e = enemies[ei];
      let t = Math.hypot(e.x - me.x, e.y - me.y) / s;
      let ok = false;
      let tx = 0, ty = 0;
      for (let it = 0; it < 4; it++) {
        this.enemyPosAt(e, t + state.dt);
        tx = this._ex;
        ty = this._ey;
        const nt = Math.hypot(tx - me.x, ty - me.y) / s;
        if (nt > 2.0) { ok = false; break; }
        t = nt;
        ok = true;
      }
      if (ok) {
        this.enemyPosAt(e, t + state.dt);
        tx = this._ex;
        ty = this._ey;
        t = Math.hypot(tx - me.x, ty - me.y) / s;
        if (this.lineClear(me.x, me.y, tx, ty, 9.0)) {
          const angle = Math.atan2(ty - me.y, tx - me.x);
          if (!best || t < best.time) {
            best = { angle, time: t, enemyId: e.id, direct: true };
          }
        }
      }
    }

    // 一次反弹（水平墙线）
    for (let ei = 0; ei < enemies.length; ei++) {
      const e = enemies[ei];
      for (let li = 0; li < this.hLines.length; li++) {
        const ln = this.hLines[li];
        const wy = ln.coord;
        const side = me.y < wy ? -1 : 1;
        if ((e.y - wy) * side <= 0) continue; // 必须和我在墙的同一侧
        const lineY = wy + side * 8.5;
        let t = Math.hypot(e.x - me.x, e.y - me.y) / s;
        let ok = false;
        let ex = 0, ey = 0, bx = 0, b = 0;
        for (let it = 0; it < 3; it++) {
          this.enemyPosAt(e, t + state.dt);
          ex = this._ex;
          ey = this._ey;
          const eyM = 2 * lineY - ey;
          const den = eyM - me.y;
          if (Math.abs(den) < 1e-6) { ok = false; break; }
          const ss = (lineY - me.y) / den;
          if (!(ss > 0.001 && ss < 0.999)) { ok = false; break; }
          bx = me.x + (ex - me.x) * ss;
          ok = false;
          for (let si = 0; si < ln.segs.length; si++) {
            if (bx >= ln.segs[si][0] - 1 && bx <= ln.segs[si][1] + 1) { ok = true; break; }
          }
          if (!ok) break;
          b = bx;
          t = (Math.hypot(bx - me.x, lineY - me.y) + Math.hypot(ex - bx, ey - lineY)) / s;
        }
        if (!ok || t > 2.0) continue;
        this.enemyPosAt(e, t + state.dt);
        ex = this._ex;
        ey = this._ey;
        const eyM = 2 * lineY - ey;
        const den = eyM - me.y;
        if (Math.abs(den) < 1e-6) continue;
        const ss = (lineY - me.y) / den;
        if (!(ss > 0.001 && ss < 0.999)) continue;
        bx = me.x + (ex - me.x) * ss;
        let cover = false;
        for (let si = 0; si < ln.segs.length; si++) {
          if (bx >= ln.segs[si][0] - 1 && bx <= ln.segs[si][1] + 1) { cover = true; break; }
        }
        if (!cover) continue;
        if (!this.lineClear(me.x, me.y, bx, lineY, 8.4)) continue;
        if (!this.lineClear(bx, lineY, ex, ey, 8.4)) continue;
        const angle = Math.atan2(eyM - me.y, ex - me.x);
        if (!best || t < best.time) {
          best = { angle, time: t, enemyId: e.id, direct: false };
        }
      }
    }

    // 一次反弹（垂直墙线）
    for (let ei = 0; ei < enemies.length; ei++) {
      const e = enemies[ei];
      for (let li = 0; li < this.vLines.length; li++) {
        const ln = this.vLines[li];
        const wx = ln.coord;
        const side = me.x < wx ? -1 : 1;
        if ((e.x - wx) * side <= 0) continue;
        const lineX = wx + side * 8.5;
        let t = Math.hypot(e.x - me.x, e.y - me.y) / s;
        let ok = false;
        let ex = 0, ey = 0, by = 0;
        for (let it = 0; it < 3; it++) {
          this.enemyPosAt(e, t + state.dt);
          ex = this._ex;
          ey = this._ey;
          const exM = 2 * lineX - ex;
          const den = exM - me.x;
          if (Math.abs(den) < 1e-6) { ok = false; break; }
          const ss = (lineX - me.x) / den;
          if (!(ss > 0.001 && ss < 0.999)) { ok = false; break; }
          by = me.y + (ey - me.y) * ss;
          ok = false;
          for (let si = 0; si < ln.segs.length; si++) {
            if (by >= ln.segs[si][0] - 1 && by <= ln.segs[si][1] + 1) { ok = true; break; }
          }
          if (!ok) break;
          t = (Math.hypot(lineX - me.x, by - me.y) + Math.hypot(ex - lineX, ey - by)) / s;
        }
        if (!ok || t > 2.0) continue;
        this.enemyPosAt(e, t + state.dt);
        ex = this._ex;
        ey = this._ey;
        const exM = 2 * lineX - ex;
        const den = exM - me.x;
        if (Math.abs(den) < 1e-6) continue;
        const ss = (lineX - me.x) / den;
        if (!(ss > 0.001 && ss < 0.999)) continue;
        by = me.y + (ey - me.y) * ss;
        let cover = false;
        for (let si = 0; si < ln.segs.length; si++) {
          if (by >= ln.segs[si][0] - 1 && by <= ln.segs[si][1] + 1) { cover = true; break; }
        }
        if (!cover) continue;
        if (!this.lineClear(me.x, me.y, lineX, by, 8.4)) continue;
        if (!this.lineClear(lineX, by, ex, ey, 8.4)) continue;
        const angle = Math.atan2(ey - me.y, exM - me.x);
        if (!best || t < best.time) {
          best = { angle, time: t, enemyId: e.id, direct: false };
        }
      }
    }

    this.aim = best;
  },

  computeGoal(state, myCell, shrinkEnabled) {
    const me = state.me;
    const C = state.constants;
    const arena = state.arena;
    const enemies = state.enemies;
    const cs = this.cs;
    const sx = this.shrinkCenterX;
    const sy = this.shrinkCenterY;
    const centerCell = this.cellIndex(sx, sy);
    const R0 = this.R0;
    const Rmin = C.MIN_SHRINK_RADIUS;
    const shrinkDur = Math.max(10, (arena.maxTime - C.SHRINK_START_TIME) * 0.85);
    let mode = 'hunt';

    if (shrinkEnabled && enemies.length > 0) {
      const dC = Math.hypot(me.x - sx, me.y - sy);
      const need = dC + 18;
      let tDrop;
      if (need <= Rmin) tDrop = Infinity;
      else {
        let p = (R0 - need) / (R0 - Rmin);
        if (p < 0) p = 0; else if (p > 1) p = 1;
        tDrop = C.SHRINK_START_TIME + p * shrinkDur;
      }
      const pc = this.bfsDist[centerCell];
      const pathCells = pc >= 0 ? pc : (this.cols + this.rows);
      const travel = (pathCells * cs) / 110 + 0.7;
      if (state.time + travel + 1.5 >= tDrop) mode = 'zone';
    }
    if (me.outsideZone) mode = 'zone';
    if (!enemies.length) mode = 'zone';

    if (mode === 'zone') {
      if (myCell === centerCell) return { x: sx, y: sy, mode, targetId: -1 };
      const nxt = this.nextCellToward(centerCell);
      if (nxt >= 0) return { x: this.cx[nxt], y: this.cy[nxt], mode, targetId: -1 };
      return { x: sx, y: sy, mode, targetId: -1 };
    }

    // 选目标：BFS 格距离为主、直线距离为辅
    let target = enemies[0];
    let bestSc = Infinity;
    for (let ei = 0; ei < enemies.length; ei++) {
      const e = enemies[ei];
      const ec = this.cellIndex(e.x, e.y);
      const cd = this.bfsDist[ec];
      const dd = Math.hypot(e.x - me.x, e.y - me.y);
      const sc = (cd >= 0 ? cd * cs : 2000) + dd * 0.15;
      if (sc < bestSc) { bestSc = sc; target = e; }
    }

    const ex = target.x;
    const ey = target.y;
    const dx = ex - me.x;
    const dy = ey - me.y;
    const dd = Math.hypot(dx, dy);
    const los = this.lineClear(me.x, me.y, ex, ey, 20);
    this.lastLos = los;

    if (los) {
      if (dd >= 230) return { x: ex, y: ey, mode: 'hunt', targetId: target.id };
      // 近距离且已经对准敌人：面向敌人倒退风筝，保持火力
      const aimNow = this.aim;
      const aligned = aimNow && aimNow.direct &&
        Math.abs(normAngle(aimNow.angle - me.angle)) < 0.35;
      if (aligned && dd > 120) {
        const rx = clamp(me.x + (me.x - ex) / dd * 150, 25, this.W - 25);
        const ry = clamp(me.y + (me.y - ey) / dd * 150, 25, this.Ht - 25);
        return { x: rx, y: ry, mode: 'hunt', targetId: target.id };
      }
      // 否则：在可达邻近格中挑一个更远离敌人的撤退点（同时避开缩圈）
      let bestC = -1;
      let bestV = -Infinity;
      for (let c = 0; c < this.cellN; c++) {
        const bd = this.bfsDist[c];
        if (bd < 1 || bd > 4) continue;
        let md2 = 1e18;
        for (let ei = 0; ei < enemies.length; ei++) {
          const e = enemies[ei];
          const dxe = this.cx[c] - e.x;
          const dye = this.cy[c] - e.y;
          const de = dxe * dxe + dye * dye;
          if (de < md2) md2 = de;
        }
        let v = Math.sqrt(md2) - bd * 26;
        if (shrinkEnabled) {
          const ft = state.time + (bd * cs) / 130 + 0.8;
          let rr = R0;
          if (ft >= C.SHRINK_START_TIME) {
            let p = (ft - C.SHRINK_START_TIME) / shrinkDur;
            if (p > 1) p = 1;
            rr = R0 + (Rmin - R0) * p;
          }
          const dcx = this.cx[c] - sx;
          const dcy = this.cy[c] - sy;
          if (dcx * dcx + dcy * dcy > (rr - 20) * (rr - 20)) continue;
        }
        if (v > bestV) { bestV = v; bestC = c; }
      }
      if (bestC >= 0) {
        const nxt2 = this.nextCellToward(bestC);
        if (nxt2 >= 0 && nxt2 !== myCell) {
          return { x: this.cx[nxt2], y: this.cy[nxt2], mode: 'hunt', targetId: target.id };
        }
      }
      // 兜底：沿远离敌人方向撤退
      if (dd > 1) {
        const rx = clamp(me.x + (me.x - ex) / dd * 150, 25, this.W - 25);
        const ry = clamp(me.y + (me.y - ey) / dd * 150, 25, this.Ht - 25);
        return { x: rx, y: ry, mode: 'hunt', targetId: target.id };
      }
    }

    const ec = this.cellIndex(ex, ey);
    const ecDist = this.bfsDist[ec];
    // 已经到相邻格但仍无视线：停在当前格中心，用反弹/观察等待，不要主动贴脸
    if (ecDist === 1) {
      return { x: this.cx[myCell], y: this.cy[myCell], mode: 'hunt-hold', targetId: target.id };
    }
    const nxt = ecDist >= 0 ? this.nextCellToward(ec) : -1;
    if (nxt >= 0 && nxt !== myCell) {
      return { x: this.cx[nxt], y: this.cy[nxt], mode: 'hunt', targetId: target.id };
    }
    return { x: ex, y: ey, mode: 'hunt', targetId: target.id };
  },

  chooseAction(state, danger, goal) {
    const me = state.me;
    const C = state.constants;
    const dt = state.dt;
    const arena = state.arena;
    const H = this.EVAL_H;
    const hitR = C.TANK_RADIUS + C.BULLET_RADIUS + 7;
    const hitR2 = hitR * hitR;
    const turnSpeed = C.MAX_TURN_SPEED;
    const fSpd = C.MAX_FORWARD_SPEED;
    const bSpd = C.MAX_BACKWARD_SPEED;
    const minD2 = 19 * 19;
    const W = this.W;
    const Ht = this.Ht;
    const shrinkEnabled = state.time < C.SHRINK_START_TIME || arena.shrinkActive;
    const shrinkDur = Math.max(10, (arena.maxTime - C.SHRINK_START_TIME) * 0.85);
    const R0 = this.R0;
    const Rmin = C.MIN_SHRINK_RADIUS;
    const sx = this.shrinkCenterX;
    const sy = this.shrinkCenterY;
    const startT = state.time;
    const gx = goal.x;
    const gy = goal.y;
    const startGoalDist = Math.hypot(gx - me.x, gy - me.y);
    const aim = this.aim;
    let aimWeight = 0;
    let aimAngle = 0;
    if (aim) {
      aimAngle = aim.angle;
      let nd = 1e9;
      for (let ei = 0; ei < state.enemies.length; ei++) {
        const e = state.enemies[ei];
        const d = Math.hypot(e.x - me.x, e.y - me.y);
        if (d < nd) nd = d;
      }
      if (aim.direct) aimWeight = nd < 220 ? 8 : 24;
      else aimWeight = nd < 220 ? 6 : 12;
    }
    // 若原地不动，未来 1s 内与危险弹道的最近间距：太小则进入纯躲避模式
    let staticMin = 1e9;
    const staticH = this.HORIZON;
    for (let bi = 0; bi < danger.length; bi++) {
      const tr = danger[bi];
      const lim = tr.n < staticH ? tr.n : staticH;
      for (let k = 1; k <= lim; k++) {
        if (!tr.lethal[k]) continue;
        const ddx = me.x - tr.px[k];
        const ddy = me.y - tr.py[k];
        const d = Math.sqrt(ddx * ddx + ddy * ddy) - hitR;
        if (d < staticMin) staticMin = d;
      }
    }
    const evade = staticMin < 30;
    const EVADE_W = 2.2;
    let bestScore = -1e18;
    let bestTurn = 0;
    let bestThr = 0;
    let bestDeathFrame = 0;
    for (let ti = 0; ti < TURNS.length; ti++) {
      const turn = TURNS[ti];
      for (let si = 0; si < THROTTLES.length; si++) {
        const throttle = THROTTLES[si];
        let x = me.x;
        let y = me.y;
        let a = me.angle;
        let hitFrame = 0;
        let zoneDeathFrame = 0;
        let mD2 = 1e12;
        let outFrames = 0;
        let zTimer = me.outsideZone ? 1.2 : 0;
        const sp = throttle >= 0 ? throttle * fSpd : throttle * bSpd;
        for (let k = 1; k <= H; k++) {
          a = normAngle(a + turn * turnSpeed * dt);
          x += Math.cos(a) * sp * dt;
          y += Math.sin(a) * sp * dt;
          for (let it = 0; it < 2; it++) {
            const cw = this.hash[this.cellIndex(x, y)];
            let moved = false;
            for (let wi = 0; wi < cw.length; wi++) {
              const w = cw[wi];
              let tt = ((x - w.x1) * w.dx + (y - w.y1) * w.dy) / w.lenSq;
              if (tt < 0) tt = 0; else if (tt > 1) tt = 1;
              const qx = w.x1 + tt * w.dx;
              const qy = w.y1 + tt * w.dy;
              const ex = x - qx;
              const ey = y - qy;
              const dsq = ex * ex + ey * ey;
              if (dsq < minD2) {
                const dist = Math.sqrt(dsq);
                if (dist > 1e-6) {
                  const push = 19 - dist;
                  x += (ex / dist) * push;
                  y += (ey / dist) * push;
                  moved = true;
                }
              }
            }
            if (!moved) break;
          }
          if (x < 19) x = 19; else if (x > W - 19) x = W - 19;
          if (y < 19) y = 19; else if (y > Ht - 19) y = Ht - 19;

          if (shrinkEnabled) {
            const tt = startT + k * dt;
            if (tt >= C.SHRINK_START_TIME) {
              let p = (tt - C.SHRINK_START_TIME) / shrinkDur;
              if (p > 1) p = 1;
              const rr = R0 + (Rmin - R0) * p - 3;
              const ddx = x - sx;
              const ddy = y - sy;
              if (ddx * ddx + ddy * ddy > rr * rr) {
                zTimer += dt;
                outFrames++;
                if (zTimer >= C.OUTSIDE_GRACE_TIME) zoneDeathFrame = k;
              } else {
                zTimer -= dt * 2;
                if (zTimer < 0) zTimer = 0;
              }
            }
          }

          for (let bi = 0; bi < danger.length; bi++) {
            const tr = danger[bi];
            if (k > tr.n) continue;
            if (!tr.lethal[k]) continue;
            const ddx = x - tr.px[k];
            const ddy = y - tr.py[k];
            const d2 = ddx * ddx + ddy * ddy;
            if (d2 < mD2) mD2 = d2;
            if (d2 < hitR2) { hitFrame = k; break; }
          }
          if (hitFrame || zoneDeathFrame) break;
        }

        // 终点离墙距离（越大越开阔，避免被逼进死角）
        let wallD = 200;
        {
          const ew = this.hash[this.cellIndex(x, y)];
          for (let wi = 0; wi < ew.length; wi++) {
            const w = ew[wi];
            let tt = ((x - w.x1) * w.dx + (y - w.y1) * w.dy) / w.lenSq;
            if (tt < 0) tt = 0; else if (tt > 1) tt = 1;
            const qx = w.x1 + tt * w.dx;
            const qy = w.y1 + tt * w.dy;
            const ex = x - qx;
            const ey = y - qy;
            const d = Math.sqrt(ex * ex + ey * ey);
            if (d < wallD) wallD = d;
          }
        }
        const mobility = wallD > 60 ? 60 : wallD;
        let score;
        const deathFrame = hitFrame || zoneDeathFrame;
        if (deathFrame) {
          score = -1e12 + deathFrame * 1e6;
        } else {
          const dxg = gx - x;
          const dyg = gy - y;
          const dg = Math.hypot(dxg, dyg);
          const progress = startGoalDist - dg;
          const toGoal = Math.atan2(dyg, dxg);
          const align = Math.cos(normAngle(a - toGoal));
          const margin = mD2 < 1e12 ? Math.sqrt(mD2) - hitR : 200;
          let enemyPen = 0;
          for (let ei = 0; ei < state.enemies.length; ei++) {
            const e = state.enemies[ei];
            const de = Math.hypot(e.x - x, e.y - y);
            if (de < 150) enemyPen += (150 - de) * 0.6;
          }
          if (evade) {
            // 纯躲避：最大化到所有危险弹道的最小间距，不求推进
            let sc = Math.min(120, margin) * EVADE_W + (mobility - 19) * 0.8;
            if (outFrames > 0) sc -= outFrames * 20;
            if (turn === this.lastTurn && throttle === this.lastThrottle) sc += 8;
            score = sc;
          } else {
            let sc = progress * 0.6 + align * 3 +
              Math.min(80, margin) * 0.35 + (mobility - 19) * 0.25 - enemyPen;
            if (outFrames > 0) sc -= outFrames * 12;
            if (aimWeight > 0) {
              const a1 = normAngle(me.angle + turn * turnSpeed * dt);
              sc -= Math.abs(normAngle(a1 - aimAngle)) * aimWeight;
            }
            if (turn === this.lastTurn && throttle === this.lastThrottle) sc += 3;
            score = sc;
          }
        }
        if (score > bestScore) {
          bestScore = score;
          bestTurn = turn;
          bestThr = throttle;
          bestDeathFrame = deathFrame;
        }
      }
    }
    this.lastTurn = bestTurn;
    this.lastThrottle = bestThr;
    this.lastChosenDeathFrame = bestDeathFrame;
    return { turn: bestTurn, throttle: bestThr };
  },

  decideFire(state, turn, throttle) {
    const me = state.me;
    const C = state.constants;
    if (me.cooldown > 0) { this.decideState = 'cooldown'; return false; }
    if (me.activeBullets >= Math.min(me.maxBullets, this.BULLET_CAP)) { this.decideState = 'cap'; return false; }
    const dt = state.dt;
    let a = normAngle(me.angle + turn * C.MAX_TURN_SPEED * dt);
    const sp = throttle >= 0 ? throttle * C.MAX_FORWARD_SPEED : throttle * C.MAX_BACKWARD_SPEED;
    let x = me.x + Math.cos(a) * sp * dt;
    let y = me.y + Math.sin(a) * sp * dt;
    // 与引擎一致的墙推离（2 次迭代近似 3 次）
    const minD2 = 19 * 19;
    for (let it = 0; it < 3; it++) {
      const cw = this.hash[this.cellIndex(x, y)];
      let moved = false;
      for (let wi = 0; wi < cw.length; wi++) {
        const w = cw[wi];
        let tt = ((x - w.x1) * w.dx + (y - w.y1) * w.dy) / w.lenSq;
        if (tt < 0) tt = 0; else if (tt > 1) tt = 1;
        const qx = w.x1 + tt * w.dx;
        const qy = w.y1 + tt * w.dy;
        const ex = x - qx;
        const ey = y - qy;
        const dsq = ex * ex + ey * ey;
        if (dsq < minD2) {
          const dist = Math.sqrt(dsq);
          if (dist > 1e-6) {
            const push = 19 - dist;
            x += (ex / dist) * push;
            y += (ey / dist) * push;
            moved = true;
          }
        }
      }
      if (!moved) break;
    }
    if (x < 19) x = 19; else if (x > this.W - 19) x = this.W - 19;
    if (y < 19) y = 19; else if (y > this.Ht - 19) y = this.Ht - 19;
    // 预测未来 0.5s 自己的运动轨迹（恒定转向/油门假设），用于新弹自伤检查
    const fpX = this.firePathX;
    const fpY = this.firePathY;
    const fn = this.firePathN;
    fpX[0] = x;
    fpY[0] = y;
    let px2 = x;
    let py2 = y;
    let a2 = a;
    for (let k = 1; k < fn; k++) {
      a2 = normAngle(a2 + turn * C.MAX_TURN_SPEED * dt);
      px2 += Math.cos(a2) * sp * dt;
      py2 += Math.sin(a2) * sp * dt;
      for (let it = 0; it < 2; it++) {
        const cw = this.hash[this.cellIndex(px2, py2)];
        let moved = false;
        for (let wi = 0; wi < cw.length; wi++) {
          const w = cw[wi];
          let tt = ((px2 - w.x1) * w.dx + (py2 - w.y1) * w.dy) / w.lenSq;
          if (tt < 0) tt = 0; else if (tt > 1) tt = 1;
          const qx = w.x1 + tt * w.dx;
          const qy = w.y1 + tt * w.dy;
          const ex = px2 - qx;
          const ey = py2 - qy;
          const dsq = ex * ex + ey * ey;
          if (dsq < minD2) {
            const dist = Math.sqrt(dsq);
            if (dist > 1e-6) {
              const push = 19 - dist;
              px2 += (ex / dist) * push;
              py2 += (ey / dist) * push;
              moved = true;
            }
          }
        }
        if (!moved) break;
      }
      if (px2 < 19) px2 = 19; else if (px2 > this.W - 19) px2 = this.W - 19;
      if (py2 < 19) py2 = 19; else if (py2 > this.Ht - 19) py2 = this.Ht - 19;
      fpX[k] = px2;
      fpY[k] = py2;
    }
    const out = this.simulateNewShot(state, x, y, a, fpX, fpY, fn);
    this.lastShotOut = out;
    if (out.self) { this.fireReason = 'self'; this.decideState = 'self'; return false; }
    // 只打「短时间可命中」的高置信度炮：长弹道会被敌人变向/躲避化解，还会占住 5 发上限
    if (out.hit && out.hitTime <= 0.5) {
      this.fireReason = 'hit';
      this.decideState = 'fire';
      return true;
    }
    this.fireReason = 'no';
    this.decideState = 'nofire';
    return false;
  },

  update(state) {
    const me = state.me;
    const C = state.constants;
    const enemies = state.enemies;
    if (!enemies.length) return { throttle: 0, turn: 0, fire: false };

    // 更新敌人转向角速度估计（用于圆弧提前量预测）
    const dtNow = state.dt;
    for (let ei = 0; ei < enemies.length; ei++) {
      const e = enemies[ei];
      const prev = this.tracks.get(e.id);
      let omega = 0;
      if (prev) {
        const raw = normAngle(e.angle - prev.angle) / dtNow;
        omega = clamp(prev.omega * 0.55 + raw * 0.45, -C.MAX_TURN_SPEED, C.MAX_TURN_SPEED);
      }
      this.tracks.set(e.id, {
        angle: e.angle,
        omega,
        speed: Math.hypot(e.vx, e.vy),
      });
    }

    const shrinkEnabled = state.time < C.SHRINK_START_TIME || state.arena.shrinkActive;

    // 1) 威胁炮弹轨迹预测
    const danger = this.predictBullets(state, this.HORIZON);

    // 2) 瞄准解（直射提前量 / 一次反弹）定期刷新
    if (state.tick - this.aimTick >= 3 || !this.aim) {
      this.updateAim(state);
      this.aimTick = state.tick;
    }

    // 3) BFS + 目标
    const myCell = this.cellIndex(me.x, me.y);
    this.bfsFrom(myCell);
    const goal = this.computeGoal(state, myCell, shrinkEnabled);
    this.lastGoal = { x: goal.x, y: goal.y, mode: goal.mode };

    // 4) 候选动作选择
    const cmd = this.chooseAction(state, danger, goal);

    // 5) 开火决策（命中模拟 + 防自杀）
    const fire = this.decideFire(state, cmd.turn, cmd.throttle);

    return { throttle: cmd.throttle, turn: cmd.turn, fire };
  },
};
