// 参赛选手：GLM5.4
// 策略优先级：弹道模拟闪避 > 缩圈回归 > 网格 BFS 寻路 > 直瞄 / 单次反弹瞄准（开火前做防自杀轨迹校验）
const DT = 1 / 60;
const HIT_D = 19.5; // 坦克半径 15 + 炮弹半径 4.5
const TANK_WALL = 19; // 坦克半径 15 + 墙半厚 4
const BULLET_WALL = 8.5; // 炮弹半径 4.5 + 墙半厚 4
const TURN_SPEED = 3.2;
const FWD = 155;
const BWD = 105;
const BARREL = 22;
const BULLET_SPEED = 290;

function norm(a) {
  while (a > Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return a;
}

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

// 点到墙段的最近点信息
function segClosest(px, py, w) {
  const dx = w.x2 - w.x1;
  const dy = w.y2 - w.y1;
  const lenSq = dx * dx + dy * dy;
  let t = 0;
  if (lenSq > 0) t = clamp(((px - w.x1) * dx + (py - w.y1) * dy) / lenSq, 0, 1);
  const cx = w.x1 + t * dx;
  const cy = w.y1 + t * dy;
  return { cx, cy, d2: (px - cx) ** 2 + (py - cy) ** 2 };
}

// 线段 ax,ay -> bx,by 与墙段的交点参数 t（无交点返回 null）
function segHitWall(ax, ay, bx, by, w) {
  const rdx = bx - ax;
  const rdy = by - ay;
  const sdx = w.x2 - w.x1;
  const sdy = w.y2 - w.y1;
  const denom = rdx * sdy - rdy * sdx;
  if (Math.abs(denom) < 1e-9) return null;
  const qx = w.x1 - ax;
  const qy = w.y1 - ay;
  const t = (qx * sdy - qy * sdx) / denom;
  const u = (qx * rdy - qy * rdx) / denom;
  if (t >= 0 && t <= 1 && u >= 0 && u <= 1) return t;
  return null;
}

const DODGE_STEPS = 54; // 0.9s 预测窗口
const DODGE_MARGIN = HIT_D + 2;
const FIRE_STEPS = 150; // 2.5s 防自杀校验窗口
const DODGE_CANDS = [
  [1, 0],
  [1, 1],
  [1, -1],
  [-1, 0],
  [-1, 1],
  [-1, -1],
  [0, 0],
];

export default {
  id: 'GLM5.4',
  name: 'GLM5.4',
  color: '#EA580C',

  init(arena) {
    this.W = arena.width;
    this.H = arena.height;
    this.cs = arena.cellSize || 100;
    this.cols = arena.cols || 1;
    this.rows = arena.rows || 1;
    this.walls = arena.walls || [];
    this.isMaze = arena.mapType !== 'open';

    // 墙体空间分桶：按格子索引附近墙体，避免每帧全量遍历
    const nb = this.cols * this.rows;
    const buckets = Array.from({ length: nb }, () => []);
    const inf = 30;
    this.walls.forEach((w) => {
      const c0 = clamp(Math.floor((Math.min(w.x1, w.x2) - inf) / this.cs), 0, this.cols - 1);
      const c1 = clamp(Math.floor((Math.max(w.x1, w.x2) + inf) / this.cs), 0, this.cols - 1);
      const r0 = clamp(Math.floor((Math.min(w.y1, w.y2) - inf) / this.cs), 0, this.rows - 1);
      const r1 = clamp(Math.floor((Math.max(w.y1, w.y2) + inf) / this.cs), 0, this.rows - 1);
      for (let r = r0; r <= r1; r++) {
        for (let c = c0; c <= c1; c++) buckets[r * this.cols + c].push(w);
      }
    });
    this.buckets = buckets;

    // 迷宫格子连通表：blocked[idx*4 + dir]，dir 0上 1右 2下 3左
    this.blocked = null;
    if (this.isMaze) {
      const bl = new Uint8Array(nb * 4);
      for (const w of this.walls) {
        if (w.isBorder) continue;
        if (w.orientation === 'horizontal') {
          const re = Math.round(w.y1 / this.cs);
          const c0 = Math.round(Math.min(w.x1, w.x2) / this.cs);
          const c1 = Math.round(Math.max(w.x1, w.x2) / this.cs);
          for (let c = c0; c < c1; c++) {
            if (re - 1 >= 0) bl[((re - 1) * this.cols + c) * 4 + 2] = 1;
            if (re < this.rows) bl[(re * this.cols + c) * 4 + 0] = 1;
          }
        } else {
          const ce = Math.round(w.x1 / this.cs);
          const r0 = Math.round(Math.min(w.y1, w.y2) / this.cs);
          const r1 = Math.round(Math.max(w.y1, w.y2) / this.cs);
          for (let r = r0; r < r1; r++) {
            if (ce - 1 >= 0) bl[(r * this.cols + ce - 1) * 4 + 1] = 1;
            if (ce < this.cols) bl[(r * this.cols + ce) * 4 + 3] = 1;
          }
        }
      }
      this.blocked = bl;
    }

    this.bfsGoal = -1;
    this.bfs = null;
    this.stuckX = null;
    this.stuckY = null;
    this.stuckCount = 0;
    this.escapeFrames = 0;
    this.escapeTurn = 1;
    this.jinkFrames = 0;
    this.jinkAngle = null;
    this.jinkBase = 0;
    this.jinkSide = 1;
    this.spawnJinked = false;
    this.lastFireTime = -10;
    this.coverFrames = 0;
    this.coverX = 0;
    this.coverY = 0;
    this.frame = 0;
  },

  _near(x, y) {
    const c = clamp(Math.floor(x / this.cs), 0, this.cols - 1);
    const r = clamp(Math.floor(y / this.cs), 0, this.rows - 1);
    return this.buckets[r * this.cols + c];
  },

  // 复刻引擎的坦克推离
  _pushOut(p, i) {
    const walls = this._near(p[i], p[i + 1]);
    for (let k = 0; k < walls.length; k++) {
      const c = segClosest(p[i], p[i + 1], walls[k]);
      if (c.d2 < TANK_WALL * TANK_WALL) {
        const d = Math.sqrt(c.d2);
        if (d > 1e-6) {
          const push = TANK_WALL - d;
          p[i] += ((p[i] - c.cx) / d) * push;
          p[i + 1] += ((p[i + 1] - c.cy) / d) * push;
        }
      }
    }
  },

  // 直线段是否与所有墙保持 clearance 间距
  _clear(x1, y1, x2, y2, clearance) {
    const dx = x2 - x1;
    const dy = y2 - y1;
    const len = Math.hypot(dx, dy);
    const n = Math.max(1, Math.ceil(len / 8));
    const cl2 = clearance * clearance;
    for (let i = 0; i <= n; i++) {
      const t = i / n;
      const x = x1 + dx * t;
      const y = y1 + dy * t;
      const walls = this._near(x, y);
      for (let k = 0; k < walls.length; k++) {
        if (segClosest(x, y, walls[k]).d2 < cl2) return false;
      }
    }
    return true;
  },

  // 预测坦克在固定指令下 n 帧的位置序列（x,y 交错）
  _simTank(me, thr, turn, n) {
    const out = new Float64Array((n + 1) * 2);
    let a = me.angle;
    out[0] = me.x;
    out[1] = me.y;
    const sp = (thr >= 0 ? FWD : BWD) * thr;
    const da = turn * TURN_SPEED * DT;
    for (let k = 1; k <= n; k++) {
      a += da;
      out[k * 2] = out[k * 2 - 2] + Math.cos(a) * sp * DT;
      out[k * 2 + 1] = out[k * 2 - 1] + Math.sin(a) * sp * DT;
      this._pushOut(out, k * 2);
    }
    return out;
  },

  // 预测炮弹 n 帧内的反弹轨迹（4 子步，与引擎一致）
  _simBullet(bx, by, vx, vy, n) {
    const out = new Float64Array((n + 1) * 2);
    let x = bx;
    let y = by;
    out[0] = x;
    out[1] = y;
    const sd = DT / 4;
    const bw2 = BULLET_WALL * BULLET_WALL;
    for (let k = 1; k <= n; k++) {
      for (let s = 0; s < 4; s++) {
        x += vx * sd;
        y += vy * sd;
        const walls = this._near(x, y);
        for (let w = 0; w < walls.length; w++) {
          const c = segClosest(x, y, walls[w]);
          if (c.d2 < bw2) {
            const d = Math.sqrt(c.d2);
            let nx;
            let ny;
            if (d > 1e-6) {
              nx = (x - c.cx) / d;
              ny = (y - c.cy) / d;
            } else if (walls[w].orientation === 'horizontal') {
              nx = 0;
              ny = vy >= 0 ? -1 : 1;
            } else {
              nx = vx >= 0 ? -1 : 1;
              ny = 0;
            }
            const dot = vx * nx + vy * ny;
            if (dot < 0) {
              vx -= 2 * dot * nx;
              vy -= 2 * dot * ny;
            }
            const push = BULLET_WALL - d + 0.15;
            x += nx * push;
            y += ny * push;
          }
        }
      }
      out[k * 2] = x;
      out[k * 2 + 1] = y;
    }
    return out;
  },

  // 附近炮弹的前向模拟轨迹（最多取最近的 12 颗）
  _threats(me, bullets) {
    const range2 = 310 * 310;
    const list = [];
    for (let i = 0; i < bullets.length; i++) {
      const b = bullets[i];
      const dx = b.x - me.x;
      const dy = b.y - me.y;
      const d2 = dx * dx + dy * dy;
      if (d2 < range2) list.push({ d2, b });
    }
    if (list.length === 0) return null;
    list.sort((p, q) => p.d2 - q.d2);
    const out = [];
    const n = Math.min(list.length, 12);
    for (let i = 0; i < n; i++) {
      const b = list[i].b;
      out.push(this._simBullet(b.x, b.y, b.vx, b.vy, DODGE_STEPS));
    }
    return out;
  },

  // 在固定闪避动作 + 动态动作（瞄准/导航）中，选出不会被打中且最贴合期望方向的指令
  // 返回 { thr, turn, danger, path }；danger 表示所有候选都会被击中
  _chooseAction(me, threats, dirX, dirY, dyn) {
    const hit2 = DODGE_MARGIN * DODGE_MARGIN;
    const soft2 = 30 * 30;
    let best = null;
    let bestScore = -Infinity;
    let bestPath = null;
    const evalAct = (thr, turn, bonus, noSoft) => {
      const path = this._simTank(me, thr, turn, DODGE_STEPS);
      let tHit = Infinity;
      let minD2 = Infinity;
      for (let k = 1; k <= DODGE_STEPS && tHit === Infinity; k++) {
        const px = path[k * 2];
        const py = path[k * 2 + 1];
        for (let ti = 0; ti < threats.length; ti++) {
          const t = threats[ti];
          const ddx = px - t[k * 2];
          const ddy = py - t[k * 2 + 1];
          const d2 = ddx * ddx + ddy * ddy;
          if (d2 < minD2) minD2 = d2;
          if (d2 < hit2) {
            tHit = k;
            break;
          }
        }
      }
      const ex = path[DODGE_STEPS * 2] - me.x;
      const ey = path[DODGE_STEPS * 2 + 1] - me.y;
      // 软惩罚：炮弹擦身而过（<30px）时提前让开，不等预测命中（贴脸还击时不惩罚）
      const soft = !noSoft && minD2 < soft2 ? (1 - Math.sqrt(minD2) / 30) * 2 : 0;
      // 死角惩罚：终点周围墙体越多，横向闪避空间越小
      let corner = 0;
      if (thr !== 0) {
        const endWalls = this._near(me.x + ex, me.y + ey);
        for (let wi = 0; wi < endWalls.length; wi++) {
          if (segClosest(me.x + ex, me.y + ey, endWalls[wi]).d2 < 45 * 45) corner += 0.25;
        }
      }
      const pref = bonus + (thr > 0 ? 0.5 : thr < 0 ? -0.1 : 0) + ((ex * dirX + ey * dirY) / 140) * 0.6 - soft - corner;
      const score = tHit === Infinity ? 1e6 + pref : tHit * 10 + pref;
      if (score > bestScore) {
        bestScore = score;
        best = { thr, turn };
        bestPath = path;
      }
    };
    for (let ci = 0; ci < DODGE_CANDS.length; ci++) {
      evalAct(DODGE_CANDS[ci][0], DODGE_CANDS[ci][1], 0);
    }
    if (dyn) {
      for (let i = 0; i < dyn.length; i++) evalAct(dyn[i].thr, dyn[i].turn, dyn[i].bonus, dyn[i].noSoft);
    }
    return { thr: best.thr, turn: best.turn, danger: bestScore < 1e6, path: bestPath };
  },

  _bfs(goal) {
    const n = this.cols * this.rows;
    const d = new Int16Array(n).fill(-1);
    const q = new Int16Array(n);
    let head = 0;
    let tail = 0;
    d[goal] = 0;
    q[tail++] = goal;
    const cols = this.cols;
    const rows = this.rows;
    while (head < tail) {
      const cur = q[head++];
      const r = (cur / cols) | 0;
      const c = cur - r * cols;
      const base = cur * 4;
      const nd = d[cur] + 1;
      // 上右下左
      if (r > 0 && !this.blocked[base] && d[cur - cols] < 0) { d[cur - cols] = nd; q[tail++] = cur - cols; }
      if (c < cols - 1 && !this.blocked[base + 1] && d[cur + 1] < 0) { d[cur + 1] = nd; q[tail++] = cur + 1; }
      if (r < rows - 1 && !this.blocked[base + 2] && d[cur + cols] < 0) { d[cur + cols] = nd; q[tail++] = cur + cols; }
      if (c > 0 && !this.blocked[base + 3] && d[cur - 1] < 0) { d[cur - 1] = nd; q[tail++] = cur - 1; }
    }
    return d;
  },

  // 沿 BFS 梯度取下一个途径点（能直线直达时跳一格）
  _waypoint(me, gx, gy) {
    const cols = this.cols;
    const cs = this.cs;
    const c = clamp(Math.floor(me.x / cs), 0, cols - 1);
    const r = clamp(Math.floor(me.y / cs), 0, this.rows - 1);
    const tc = clamp(Math.floor(gx / cs), 0, cols - 1);
    const tr = clamp(Math.floor(gy / cs), 0, this.rows - 1);
    const goal = tr * cols + tc;
    if (this.bfsGoal !== goal) {
      this.bfs = this._bfs(goal);
      this.bfsGoal = goal;
    }
    const d = this.bfs;
    const cur = r * cols + c;
    const centerX = (idx) => ((idx % cols) + 0.5) * cs;
    const centerY = (idx) => (((idx / cols) | 0) + 0.5) * cs;

    if (d[cur] <= 0) {
      if (d[cur] === 0 && this._clear(me.x, me.y, gx, gy, TANK_WALL + 4)) return [gx, gy];
      return [centerX(cur), centerY(cur)];
    }
    const nextOf = (idx) => {
      const rr = (idx / cols) | 0;
      const cc = idx - rr * cols;
      const want = d[idx] - 1;
      const b = idx * 4;
      if (rr > 0 && !this.blocked[b] && d[idx - cols] === want) return idx - cols;
      if (cc < cols - 1 && !this.blocked[b + 1] && d[idx + 1] === want) return idx + 1;
      if (rr < this.rows - 1 && !this.blocked[b + 2] && d[idx + cols] === want) return idx + cols;
      if (cc > 0 && !this.blocked[b + 3] && d[idx - 1] === want) return idx - 1;
      return -1;
    };
    const n1 = nextOf(cur);
    if (n1 < 0) return [centerX(cur), centerY(cur)];
    const n2 = d[n1] > 0 ? nextOf(n1) : -1;
    if (n2 >= 0 && this._clear(me.x, me.y, centerX(n2), centerY(n2), TANK_WALL + 4)) return [centerX(n2), centerY(n2)];
    return [centerX(n1), centerY(n1)];
  },

  // 期望方向被墙挡住时，寻找最近的可通行偏转角；完全封死返回 null
  _avoid(me, angle) {
    const blocked = (a) => {
      for (const dist of [30, 52]) {
        const x = me.x + Math.cos(a) * dist;
        const y = me.y + Math.sin(a) * dist;
        const walls = this._near(x, y);
        for (let k = 0; k < walls.length; k++) {
          if (segClosest(x, y, walls[k]).d2 < (TANK_WALL + 4) ** 2) return true;
        }
      }
      return false;
    };
    if (!blocked(angle)) return angle;
    for (const rot of [0.45, -0.45, 0.9, -0.9, 1.35, -1.35, 1.8, -1.8, 2.4, -2.4]) {
      if (!blocked(angle + rot)) return angle + rot;
    }
    return null;
  },

  // 选择垂直于 base 方向的机动方向，左右交替，被墙挡住则换边
  _pickJink(me, base) {
    this.jinkSide = -(this.jinkSide || 1);
    const a1 = this._avoid(me, base + (Math.PI / 2) * this.jinkSide);
    if (a1 !== null) return a1;
    const a2 = this._avoid(me, base - (Math.PI / 2) * this.jinkSide);
    return a2;
  },

  // 朝目标角转向，前方贴墙时减速/倒车
  _steerAngle(me, targetAngle) {
    const diff = norm(targetAngle - me.angle);
    const turn = clamp(diff * 5, -1, 1);
    const ad = Math.abs(diff);
    let thr = ad < 0.7 ? 1 : ad < 1.6 ? 0.5 : 0.05;
    return { thr: this._wallBrake(me, thr, ad), turn };
  },

  // 炮口前方贴墙时不要继续顶墙
  _wallBrake(me, thr, angleDiff) {
    const px = me.x + Math.cos(me.angle) * 28;
    const py = me.y + Math.sin(me.angle) * 28;
    const walls = this._near(px, py);
    for (let k = 0; k < walls.length; k++) {
      if (segClosest(px, py, walls[k]).d2 < (TANK_WALL + 0.5) ** 2) {
        return angleDiff > 1.2 ? -0.6 : 0;
      }
    }
    return thr;
  },

  // 枚举身边墙面的镜面反弹点，返回能打到 (tx,ty) 的瞄准角
  _bank(me, tx, ty) {
    let best = null;
    let bestDiff = Infinity;
    for (let i = 0; i < this.walls.length; i++) {
      const w = this.walls[i];
      const dx1 = w.x1 - me.x;
      const dy1 = w.y1 - me.y;
      const dx2 = w.x2 - me.x;
      const dy2 = w.y2 - me.y;
      if (Math.min(dx1 * dx1 + dy1 * dy1, dx2 * dx2 + dy2 * dy2) > 220 * 220) continue;
      let mx;
      let my;
      if (w.orientation === 'horizontal') {
        mx = tx;
        my = 2 * w.y1 - ty;
      } else {
        mx = 2 * w.x1 - tx;
        my = ty;
      }
      const dx = mx - me.x;
      const dy = my - me.y;
      let tHit;
      let hx;
      let hy;
      if (w.orientation === 'horizontal') {
        if (Math.abs(dy) < 1e-6) continue;
        tHit = (w.y1 - me.y) / dy;
        hx = me.x + dx * tHit;
        hy = w.y1;
        if (hx < Math.min(w.x1, w.x2) + 10 || hx > Math.max(w.x1, w.x2) - 10) continue;
      } else {
        if (Math.abs(dx) < 1e-6) continue;
        tHit = (w.x1 - me.x) / dx;
        hx = w.x1;
        hy = me.y + dy * tHit;
        if (hy < Math.min(w.y1, w.y2) + 10 || hy > Math.max(w.y1, w.y2) - 10) continue;
      }
      if (tHit <= 0) continue;
      const len = Math.hypot(dx, dy);
      const ux = dx / len;
      const uy = dy / len;
      // 第一段：到反弹点前必须没有更早的墙；第二段：反弹点到目标畅通
      if (!this._clear(me.x, me.y, hx - ux * 10, hy - uy * 10, BULLET_WALL + 1)) continue;
      if (!this._clear(hx, hy, tx, ty, BULLET_WALL + 1)) continue;
      const ang = Math.atan2(dy, dx);
      const diff = Math.abs(norm(ang - me.angle));
      if (diff < bestDiff) {
        bestDiff = diff;
        best = ang;
      }
    }
    return best;
  },

  // 开火防自杀：复刻引擎膛内反弹逻辑后模拟 1.2s，炮弹不得回到自身预测位置附近
  _fireSafe(me, angle, path, enemies) {
    const dirX = Math.cos(angle);
    const dirY = Math.sin(angle);
    let bx = me.x + dirX * BARREL;
    let by = me.y + dirY * BARREL;
    let vx = dirX * BULLET_SPEED;
    let vy = dirY * BULLET_SPEED;
    let earliest = null;
    let hitWall = null;
    for (let i = 0; i < this.walls.length; i++) {
      const t = segHitWall(me.x, me.y, bx, by, this.walls[i]);
      if (t !== null && (earliest === null || t < earliest)) {
        earliest = t;
        hitWall = this.walls[i];
      }
    }
    if (hitWall !== null) {
      // 炮管穿过墙线时，引擎会让炮弹在贴身位置带 1 次反弹生成，等同于瞬间自杀
      return false;
    }
    const bp = this._simBullet(bx, by, vx, vy, FIRE_STEPS);
    const safe2 = 23 * 23;
    const absorb2 = 24 * 24;
    for (let k = 4; k <= FIRE_STEPS; k++) {
      const bpx = bp[k * 2];
      const bpy = bp[k * 2 + 1];
      const t = k * DT;
      // 炮弹若会先命中按当前速度外推的敌人，则视为被吸收，不会再反弹回来
      let absorbed = false;
      for (let ei = 0; ei < enemies.length && !absorbed; ei++) {
        const e = enemies[ei];
        const adx = bpx - (e.x + e.vx * t);
        const ady = bpy - (e.y + e.vy * t);
        if (adx * adx + ady * ady < absorb2) absorbed = true;
      }
      if (absorbed) return true;
      const ddx = bpx - path[k * 2];
      const ddy = bpy - path[k * 2 + 1];
      if (ddx * ddx + ddy * ddy < safe2) return false;
    }
    return true;
  },

  update(state) {
    const me = state.me;
    const zero = { throttle: 0, turn: 0, fire: false };
    if (!me || !me.alive) return zero;
    const arena = state.arena;
    const enemies = state.enemies || [];
    const bullets = state.bullets || [];
    this.frame++;

    // ---- 目标选择：优先可见的最近敌人 ----
    let target = null;
    let tDist = Infinity;
    let tVis = false;
    let tx = 0;
    let ty = 0;
    for (let i = 0; i < enemies.length; i++) {
      const e = enemies[i];
      const d = Math.hypot(e.x - me.x, e.y - me.y);
      if (d > 480) continue;
      // 提前量预判（两轮迭代）
      let px = e.x;
      let py = e.y;
      for (let it = 0; it < 2; it++) {
        const t = Math.hypot(px - me.x, py - me.y) / BULLET_SPEED;
        px = e.x + e.vx * t;
        py = e.y + e.vy * t;
      }
      const vis = this._clear(me.x, me.y, px, py, BULLET_WALL + 1.5);
      if ((vis && !tVis) || (vis === tVis && d < tDist)) {
        target = e;
        tDist = d;
        tVis = vis;
        tx = px;
        ty = py;
      }
    }

    // ---- 导航目标：缩圈优先，其次接敌 / 拉开距离 ----
    const cx = arena.shrinkCenter.x;
    const cy = arena.shrinkCenter.y;
    const dc = Math.hypot(me.x - cx, me.y - cy);
    const R = arena.shrinkRadius || 1e9;
    const needZone = arena.shrinkActive && (me.outsideZone || dc > R - clamp(R * 0.45, 25, 100));
    let gx = cx;
    let gy = cy;
    if (!needZone && target) {
      if (tDist < 90) {
        gx = me.x * 2 - target.x;
        gy = me.y * 2 - target.y;
      } else {
        gx = target.x;
        gy = target.y;
      }
    }
    // 被压制（可见敌人近在眼前却迟迟无法还击）时，转移到能隔断视线的相邻格子
    if (this.isMaze && !needZone && target && tVis && this.coverFrames <= 0 && state.time - this.lastFireTime > 0.7) {
      const cols = this.cols;
      const cs = this.cs;
      const c = clamp(Math.floor(me.x / cs), 0, cols - 1);
      const r = clamp(Math.floor(me.y / cs), 0, this.rows - 1);
      const cur = r * cols + c;
      const base = cur * 4;
      const opts = [];
      const consider = (idx) => {
        const px2 = ((idx % cols) + 0.5) * cs;
        const py2 = (((idx / cols) | 0) + 0.5) * cs;
        if (!this._clear(target.x, target.y, px2, py2, BULLET_WALL + 1.5)) {
          opts.push({ d: Math.hypot(px2 - target.x, py2 - target.y), x: px2, y: py2 });
        }
      };
      if (r > 0 && !this.blocked[base]) consider(cur - cols);
      if (c < cols - 1 && !this.blocked[base + 1]) consider(cur + 1);
      if (r < this.rows - 1 && !this.blocked[base + 2]) consider(cur + cols);
      if (c > 0 && !this.blocked[base + 3]) consider(cur - 1);
      if (opts.length > 0) {
        opts.sort((p, q) => q.d - p.d);
        this.coverX = opts[0].x;
        this.coverY = opts[0].y;
        this.coverFrames = 45;
      }
    }
    if (this.coverFrames > 0) {
      this.coverFrames--;
      gx = this.coverX;
      gy = this.coverY;
    }
    let wx = gx;
    let wy = gy;
    if (this.isMaze) {
      const wp = this._waypoint(me, gx, gy);
      wx = wp[0];
      wy = wp[1];
    }
    let navAngle = Math.atan2(wy - me.y, wx - me.x);
    navAngle = this._avoid(me, navAngle);

    // ---- 瞄准：直瞄或单次反弹 ----
    let aim = null;
    let aimDiff = 0;
    if (target && tVis && tDist < 460) {
      aim = Math.atan2(ty - me.y, tx - me.x);
    } else if (target && !tVis && tDist < 320) {
      aim = this._bank(me, tx, ty);
    }
    if (aim !== null) aimDiff = norm(aim - me.angle);

    // 开局先做一次短侧向机动，避开邻格敌人的首轮直射
    if (state.time < 0.05 && target && !this.spawnJinked) {
      this.spawnJinked = true;
      this.jinkFrames = 12;
      this.jinkBase = Math.atan2(target.y - me.y, target.x - me.x);
      this.jinkAngle = null;
    }

    // ---- 候选动作：蛇形机动 / 导航 / 瞄准 ----
    // 开火后沿垂直于敌线的方向闪开，让对方的提前量预判失效；冷却快结束时再转回瞄准
    const dyn = [];
    if (this.jinkFrames > 0) {
      this.jinkFrames--;
      if (this.jinkAngle === null) this.jinkAngle = this._pickJink(me, this.jinkBase);
      if (this.jinkAngle !== null) {
        const jn = this._steerAngle(me, this.jinkAngle);
        dyn.push({ thr: jn.thr, turn: jn.turn, bonus: 1.4 });
      } else {
        dyn.push({ thr: -0.9, turn: clamp(norm(this.jinkBase - me.angle) * 4, -1, 1), bonus: 1.4 });
      }
    }
    if (navAngle !== null) {
      const nav = this._steerAngle(me, navAngle);
      dyn.push({ thr: nav.thr, turn: nav.turn, bonus: 1.2 });
    }
    if (aim !== null && this.jinkFrames === 0 && (me.cooldown < 0.45 || !tVis)) {
      const turn = clamp(aimDiff * 8, -1, 1);
      let thr;
      if (Math.abs(aimDiff) < 0.25) {
        thr = tDist > 150 ? 0.5 : tDist > 90 ? 0.2 : -0.7;
      } else {
        thr = 0.4;
      }
      thr = this._wallBrake(me, thr, Math.abs(aimDiff));
      dyn.push({ thr, turn, bonus: 1.5, noSoft: tVis && tDist < 340 });
    }

    // ---- 弹道模拟选动作 ----
    const threats = this._threats(me, bullets);
    let thr = 0;
    let turn = 0;
    if (threats) {
      const act = this._chooseAction(me, threats, navAngle === null ? 0 : Math.cos(navAngle), navAngle === null ? 0 : Math.sin(navAngle), dyn);
      thr = act.thr;
      turn = act.turn;
      this.lastAct = act;
    } else if (this.escapeFrames > 0) {
      this.escapeFrames--;
      thr = -1;
      turn = this.escapeTurn;
    } else if (dyn.length > 0) {
      thr = dyn[dyn.length - 1].thr;
      turn = dyn[dyn.length - 1].turn;
    } else {
      thr = -1;
      turn = 1;
    }

    // ---- 开火决策：引擎先转向再开火，按转向后的射向校验 ----
    let fire = false;
    const dbg = this.dbg || (this.dbg = { frames: 0, aim: 0, jink: 0, danger: 0, threats: 0, blocked: 0, fired: 0, misaligned: 0 });
    dbg.frames++;
    if (threats && this.lastAct && this.lastAct.danger) dbg.danger++;
    if (threats) dbg.threats++;
    if (aim !== null) dbg.aim++;
    if (this.jinkFrames > 0) dbg.jink++;
    if (aim !== null && me.cooldown <= 0 && me.activeBullets < 5) {
      const fireAngle = me.angle + turn * TURN_SPEED * DT;
      // 远距离允许的角误差更小，保证落点在敌车半径内
      const tol = tVis ? Math.min(0.09, 13 / Math.max(60, tDist)) : 0.06;
      if (Math.abs(norm(aim - fireAngle)) < tol) {
        const path = this._simTank(me, thr, turn, FIRE_STEPS);
        if (this._fireSafe(me, fireAngle, path, enemies)) {
          fire = true;
          this.lastFireTime = state.time;
          this.coverFrames = 0;
          dbg.fired++;
          this.jinkFrames = 16;
          this.jinkBase = aim;
          this.jinkAngle = null;
        } else dbg.blocked++;
      } else dbg.misaligned++;
    }

    // ---- 防卡死 ----
    if (this.stuckX === null) {
      this.stuckX = me.x;
      this.stuckY = me.y;
    } else if (this.frame % 20 === 0) {
      const moved = Math.hypot(me.x - this.stuckX, me.y - this.stuckY);
      if (moved < 5 && thr > 0.3 && !threats) {
        this.stuckCount++;
        if (this.stuckCount >= 2) {
          this.escapeFrames = 40;
          this.escapeTurn = turn >= 0 ? 1 : -1;
          this.stuckCount = 0;
        }
      } else {
        this.stuckCount = 0;
      }
      this.stuckX = me.x;
      this.stuckY = me.y;
    }

    return { throttle: thr, turn, fire };
  },
};
