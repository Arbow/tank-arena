// 参赛选手：Claude Opus5.5
// 策略：多候选动作弹道预演闪避（含敌方"即将开火"虚拟炮弹） + 胶囊体射线多次反弹瞄准
//       + 炮管贴墙/回弹自杀拦截 + BFS 迷宫寻路 + 缩圈预判 + 卡死脱困

const TAU = Math.PI * 2;

// ---------------- 物理常量（init 时用 arena.constants 覆盖） ----------------
let DT = 1 / 60;
let TANK_R = 15;
let BARREL = 22;
let VF = 155;
let VB = 105;
let WTURN = 3.2;
let B_R = 4.5;
let B_SPEED = 290;
let MAX_BUL = 5;
let GRACE = 0.16;
let WALL_H = 4;
let SHRINK_T = 35;
let MIN_R = 45;
let HIT_R = 19.5; // 坦克半径 + 炮弹半径
let BWR = 8.5; // 炮弹中心与墙线的反弹距离
let TWR = 19; // 坦克中心与墙线的最小距离

function loadConstants(c) {
  if (!c) return;
  DT = c.DT ?? DT;
  TANK_R = c.TANK_RADIUS ?? TANK_R;
  BARREL = c.BARREL_LEN ?? BARREL;
  VF = c.MAX_FORWARD_SPEED ?? VF;
  VB = c.MAX_BACKWARD_SPEED ?? VB;
  WTURN = c.MAX_TURN_SPEED ?? WTURN;
  B_R = c.BULLET_RADIUS ?? B_R;
  B_SPEED = c.BULLET_SPEED ?? B_SPEED;
  MAX_BUL = c.MAX_BULLETS_PER_TANK ?? MAX_BUL;
  GRACE = c.SELF_HIT_GRACE ?? GRACE;
  WALL_H = c.WALL_HALF_THICKNESS ?? WALL_H;
  SHRINK_T = c.SHRINK_START_TIME ?? SHRINK_T;
  MIN_R = c.MIN_SHRINK_RADIUS ?? MIN_R;
  HIT_R = TANK_R + B_R;
  BWR = B_R + WALL_H;
  TWR = TANK_R + WALL_H;
}

function norm(a) {
  a = (a + Math.PI) % TAU;
  if (a < 0) a += TAU;
  return a - Math.PI;
}
function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

// ---------------- 地图数据 ----------------
let NW = 0;
let WX1 = new Float64Array(0);
let WY1 = new Float64Array(0);
let WX2 = new Float64Array(0);
let WY2 = new Float64Array(0);
let WHZ = new Uint8Array(0);
let COLS = 1;
let ROWS = 1;
let CS = 100;
let AW = 100;
let AH = 100;
let NC = 1;
let ADJ = [];
let BD = new Int16Array(1);
let BPAR = new Int16Array(1);
let BQ = new Int16Array(1);
let ZR0 = 100;
let G = null;

// ---------------- 胶囊体射线检测（墙 = 线段 + 半径 r） ----------------
let RS = 0;
let RNX = 0;
let RNY = 0;

function castRay(px, py, dx, dy, maxS, r) {
  RS = maxS;
  RNX = 0;
  RNY = 0;
  let hit = false;
  const ex = px + dx * maxS;
  const ey = py + dy * maxS;
  const mnx = (px < ex ? px : ex) - r;
  const mxx = (px < ex ? ex : px) + r;
  const mny = (py < ey ? py : ey) - r;
  const mxy = (py < ey ? ey : py) + r;
  const r2 = r * r;
  for (let i = 0; i < NW; i++) {
    const x1 = WX1[i];
    const y1 = WY1[i];
    const x2 = WX2[i];
    const y2 = WY2[i];
    if (x2 < mnx || x1 > mxx || y2 < mny || y1 > mxy) continue;
    if (WHZ[i]) {
      if (dy !== 0) {
        const pl = dy > 0 ? y1 - r : y1 + r;
        const s = (pl - py) / dy;
        if (s > 1e-7 && s < RS) {
          const x = px + dx * s;
          if (x >= x1 && x <= x2) {
            RS = s;
            RNX = 0;
            RNY = dy > 0 ? -1 : 1;
            hit = true;
          }
        }
      }
    } else if (dx !== 0) {
      const pl = dx > 0 ? x1 - r : x1 + r;
      const s = (pl - px) / dx;
      if (s > 1e-7 && s < RS) {
        const y = py + dy * s;
        if (y >= y1 && y <= y2) {
          RS = s;
          RNX = dx > 0 ? -1 : 1;
          RNY = 0;
          hit = true;
        }
      }
    }
    // 端点圆帽
    for (let e = 0; e < 2; e++) {
      const cx = e ? x2 : x1;
      const cy = e ? y2 : y1;
      const fx = px - cx;
      const fy = py - cy;
      const b = fx * dx + fy * dy;
      if (b >= 0) continue;
      const c = fx * fx + fy * fy - r2;
      if (c < 0) continue;
      const disc = b * b - c;
      if (disc < 0) continue;
      const s = -b - Math.sqrt(disc);
      if (s > 1e-7 && s < RS) {
        RS = s;
        RNX = (fx + dx * s) / r;
        RNY = (fy + dy * s) / r;
        hit = true;
      }
    }
  }
  return hit;
}

// ---------------- 炮弹轨迹追踪（分段折线） ----------------
const SEG_STRIDE = 7; // x0, y0, vx, vy, t0, t1, bounces
const SEG = new Float64Array(SEG_STRIDE * 24);
let TR_DEAD = false;

function trace(x, y, vx, vy, bounces, maxB, tMax, maxSegs) {
  const sp = Math.hypot(vx, vy) || 1;
  let dx = vx / sp;
  let dy = vy / sp;
  let t = 0;
  let n = 0;
  TR_DEAD = false;
  if (maxSegs > 24) maxSegs = 24;
  while (n < maxSegs) {
    const remain = (tMax - t) * sp;
    if (remain <= 0) break;
    const hit = castRay(x, y, dx, dy, remain, BWR);
    const t1 = t + RS / sp;
    const o = n * SEG_STRIDE;
    SEG[o] = x;
    SEG[o + 1] = y;
    SEG[o + 2] = dx * sp;
    SEG[o + 3] = dy * sp;
    SEG[o + 4] = t;
    SEG[o + 5] = t1;
    SEG[o + 6] = bounces;
    n++;
    if (!hit) break;
    x += dx * RS;
    y += dy * RS;
    const dot = dx * RNX + dy * RNY;
    dx -= 2 * dot * RNX;
    dy -= 2 * dot * RNY;
    bounces++;
    t = t1;
    if (bounces > maxB) {
      TR_DEAD = true;
      break;
    }
  }
  return n;
}

// ---------------- 地图预处理 ----------------
function setup(arena) {
  loadConstants(arena.constants);
  const walls = arena.walls || [];
  NW = walls.length;
  WX1 = new Float64Array(NW);
  WY1 = new Float64Array(NW);
  WX2 = new Float64Array(NW);
  WY2 = new Float64Array(NW);
  WHZ = new Uint8Array(NW);
  for (let i = 0; i < NW; i++) {
    const w = walls[i];
    WX1[i] = Math.min(w.x1, w.x2);
    WX2[i] = Math.max(w.x1, w.x2);
    WY1[i] = Math.min(w.y1, w.y2);
    WY2[i] = Math.max(w.y1, w.y2);
    WHZ[i] = w.orientation === 'horizontal' || w.y1 === w.y2 ? 1 : 0;
  }
  COLS = Math.max(1, arena.cols | 0);
  ROWS = Math.max(1, arena.rows | 0);
  CS = arena.cellSize || 100;
  AW = arena.width || COLS * CS;
  AH = arena.height || ROWS * CS;
  NC = COLS * ROWS;
  ADJ = Array.from({ length: NC }, () => []);
  for (let r = 0; r < ROWS; r++) {
    for (let c = 0; c < COLS; c++) {
      const i = r * COLS + c;
      const cx = (c + 0.5) * CS;
      const cy = (r + 0.5) * CS;
      if (c + 1 < COLS && !castRay(cx, cy, 1, 0, CS, TWR - 1)) {
        ADJ[i].push(i + 1);
        ADJ[i + 1].push(i);
      }
      if (r + 1 < ROWS && !castRay(cx, cy, 0, 1, CS, TWR - 1)) {
        ADJ[i].push(i + COLS);
        ADJ[i + COLS].push(i);
      }
    }
  }
  BD = new Int16Array(NC);
  BPAR = new Int16Array(NC);
  BQ = new Int16Array(NC);
  ZR0 = Math.hypot(AW / 2, AH / 2) + 24;
  G = {
    wallsRef: walls,
    aim: null,
    aimTime: -1,
    zoneMode: false,
    stuckRefX: 0,
    stuckRefY: 0,
    stuckRefT: 0,
    unstuckUntil: -1,
    unstuckTurn: 1,
    lastPick: 0,
  };
}

function cellOf(x, y) {
  const c = clamp(Math.floor(x / CS), 0, COLS - 1);
  const r = clamp(Math.floor(y / CS), 0, ROWS - 1);
  return r * COLS + c;
}

function bfs(src) {
  BD.fill(-1);
  BD[src] = 0;
  BPAR[src] = -1;
  let h = 0;
  let tl = 0;
  BQ[tl++] = src;
  while (h < tl) {
    const u = BQ[h++];
    const nb = ADJ[u];
    for (let k = 0; k < nb.length; k++) {
      const v = nb[k];
      if (BD[v] < 0) {
        BD[v] = BD[u] + 1;
        BPAR[v] = u;
        BQ[tl++] = v;
      }
    }
  }
}

// ---------------- 运动控制 ----------------
function turnFor(err, dt) {
  return clamp(err / (WTURN * dt), -1, 1);
}
function thrFor(err) {
  const a = Math.abs(err);
  if (a < 0.3) return 1;
  if (a < 0.8) return 0.7;
  if (a < 1.3) return 0.3;
  return 0;
}

const OUT = { t: 0, r: 0 };
function steerTo(me, tx, ty, dt, allowReverse) {
  const ang = Math.atan2(ty - me.y, tx - me.x);
  let err = norm(ang - me.angle);
  const dist = Math.hypot(tx - me.x, ty - me.y);
  if (allowReverse && Math.abs(err) > 2.3 && dist < 220) {
    err = norm(err + Math.PI);
    OUT.t = -thrFor(err);
    OUT.r = turnFor(err, dt);
    return OUT;
  }
  OUT.t = thrFor(err);
  if (dist < 12) OUT.t *= dist / 12;
  OUT.r = turnFor(err, dt);
  return OUT;
}

function clearForTank(x, y, tx, ty) {
  const dx = tx - x;
  const dy = ty - y;
  const d = Math.hypot(dx, dy);
  if (d < 1) return true;
  return !castRay(x, y, dx / d, dy / d, d, TWR - 2);
}

function navTo(me, tCell, fx, fy, dt) {
  const src = cellOf(me.x, me.y);
  if (tCell === src || BD[tCell] < 0) {
    return steerTo(me, fx, fy, dt, true);
  }
  const path = [];
  let c = tCell;
  let guard = 0;
  while (c !== src && c >= 0 && guard++ < NC) {
    path.push(c);
    c = BPAR[c];
  }
  path.reverse();
  let wx = ((path[0] % COLS) + 0.5) * CS;
  let wy = (Math.floor(path[0] / COLS) + 0.5) * CS;
  for (let j = Math.min(path.length - 1, 3); j >= 0; j--) {
    let px;
    let py;
    if (j === path.length - 1) {
      px = fx;
      py = fy;
    } else {
      px = ((path[j] % COLS) + 0.5) * CS;
      py = (Math.floor(path[j] / COLS) + 0.5) * CS;
    }
    if (clearForTank(me.x, me.y, px, py)) {
      wx = px;
      wy = py;
      break;
    }
  }
  return steerTo(me, wx, wy, dt, true);
}

// ---------------- 射击评估 ----------------
let SH_T = 0;
let SH_MISS = 0;
let SH_E = -1;
let SH_ESC = 0; // 敌人最优闪避时能脱离命中带的距离（<0 表示必中）
const REACT = 1 / 30; // 假设敌人的反应延迟

// 敌人在 tt 秒后用极限动作逃离弹道线段的最大余量
function escapeMargin(e, tt, x0, y0, vx, vy, t0, t1) {
  const d0 = tt < REACT ? tt : REACT;
  const bx = e.x + e.vx * d0;
  const by = e.y + e.vy * d0;
  const rem = tt - d0;
  // 弹道线段（时间 t0..t1）
  const sx = x0;
  const sy = y0;
  const L = Math.hypot(vx, vy) * (t1 - t0);
  const ux = vx / (Math.hypot(vx, vy) || 1);
  const uy = vy / (Math.hypot(vx, vy) || 1);
  let best = -1e9;
  const th = e.angle;
  for (let k = 0; k < 7; k++) {
    let px;
    let py;
    if (k === 6) {
      px = bx;
      py = by;
    } else {
      const sp = k < 3 ? VF : -VB;
      const om = ((k % 3) - 1) * WTURN;
      if (om === 0) {
        px = bx + Math.cos(th) * sp * rem;
        py = by + Math.sin(th) * sp * rem;
      } else {
        const sweep = om * rem;
        px = bx + (sp / om) * (Math.sin(th + sweep) - Math.sin(th));
        py = by - (sp / om) * (Math.cos(th + sweep) - Math.cos(th));
      }
    }
    // 夹在场地内（墙体约束粗略处理）
    if (px < TWR) px = TWR;
    else if (px > AW - TWR) px = AW - TWR;
    if (py < TWR) py = TWR;
    else if (py > AH - TWR) py = AH - TWR;
    let s = (px - sx) * ux + (py - sy) * uy;
    if (s < 0) s = 0;
    else if (s > L) s = L;
    const d = Math.hypot(px - (sx + ux * s), py - (sy + uy * s)) - HIT_R;
    if (d > best) best = d;
  }
  return best;
}

// 从 (x,y) 以角度 a 开火：是否命中敌人且不会回弹自杀
function evalShot(x, y, a, tMax, maxB, enemies, selfX, selfY, uScale) {
  const dx = Math.cos(a);
  const dy = Math.sin(a);
  SH_E = -1;
  // 炮管贴墙：炮弹会在出膛时直接反弹回来打死自己
  if (castRay(x, y, dx, dy, BARREL + 2, BWR)) return false;
  const mx = x + dx * BARREL;
  const my = y + dy * BARREL;
  const n = trace(mx, my, dx * B_SPEED, dy * B_SPEED, 0, maxB, tMax, 8);
  let bestT = Infinity;
  let bestMiss = 0;
  let bestE = -1;
  let bestSeg = -1;
  for (let s = 0; s < n; s++) {
    const o = s * SEG_STRIDE;
    const t0 = SEG[o + 4];
    if (t0 >= bestT) break;
    const x0 = SEG[o];
    const y0 = SEG[o + 1];
    const vx = SEG[o + 2];
    const vy = SEG[o + 3];
    const t1 = SEG[o + 5];
    for (let j = 0; j < enemies.length; j++) {
      const e = enemies[j];
      const ux = e.vx * uScale;
      const uy = e.vy * uScale;
      const ax = x0 - vx * t0 - e.x;
      const ay = y0 - vy * t0 - e.y;
      const bx = vx - ux;
      const by = vy - uy;
      const bb = bx * bx + by * by || 1;
      let ts = -(ax * bx + ay * by) / bb;
      if (ts < t0) ts = t0;
      else if (ts > t1) ts = t1;
      const cx = ax + bx * ts;
      const cy = ay + by * ts;
      const d = Math.sqrt(cx * cx + cy * cy);
      if (d < HIT_R && ts < bestT) {
        // 估算真正进入命中圈的时刻
        const enter = Math.max(t0, ts - Math.sqrt(Math.max(0, HIT_R * HIT_R - d * d)) / Math.sqrt(bb));
        bestT = enter;
        bestMiss = d;
        bestE = j;
        bestSeg = s;
      }
    }
  }
  // 自杀检测：反弹后或宽限期后的炮弹是否回到自己附近
  const tEnd = Math.min(bestT, tMax);
  for (let s = 0; s < n; s++) {
    const o = s * SEG_STRIDE;
    const t0 = SEG[o + 4];
    const t1 = SEG[o + 5];
    const bn = SEG[o + 6];
    const lo = bn > 0 ? t0 : Math.max(t0, GRACE);
    const hi = Math.min(t1, tEnd);
    if (lo >= hi) continue;
    const x0 = SEG[o];
    const y0 = SEG[o + 1];
    const vx = SEG[o + 2];
    const vy = SEG[o + 3];
    const ax = x0 - vx * t0 - selfX;
    const ay = y0 - vy * t0 - selfY;
    const bb = vx * vx + vy * vy || 1;
    let ts = -(ax * vx + ay * vy) / bb;
    if (ts < lo) ts = lo;
    else if (ts > hi) ts = hi;
    const cx = ax + vx * ts;
    const cy = ay + vy * ts;
    const d = Math.sqrt(cx * cx + cy * cy);
    const margin = ts < 1.0 ? 46 : 32;
    if (d < margin) return false;
  }
  SH_T = bestT;
  SH_MISS = bestMiss;
  SH_E = bestE;
  if (bestE >= 0) {
    const o = bestSeg * SEG_STRIDE;
    SH_ESC = escapeMargin(enemies[bestE], bestT, SEG[o], SEG[o + 1], SEG[o + 2], SEG[o + 3], SEG[o + 4], SEG[o + 5]);
  }
  return bestE >= 0;
}

function missTol(tf) {
  if (tf < 0.35) return 15;
  if (tf < 0.7) return 12;
  if (tf < 1.1) return 10;
  return 8;
}

function ammoLimit(active) {
  // 弹药分级：越接近上限越只打高把握短程炮，留子弹防近身
  if (active <= 0) return 1.3;
  if (active === 1) return 1.05;
  if (active === 2) return 0.75;
  if (active === 3) return 0.42;
  return 0.24;
}

const AIM_N = 120;
function computeAim(me, enemies) {
  let best = null;
  let bestScore = -Infinity;
  const lim = ammoLimit(me.activeBullets) + 0.2;
  const tryAngle = (a) => {
    if (!evalShot(me.x, me.y, a, lim, 3, enemies, me.x, me.y, 0.8)) return;
    if (SH_MISS > missTol(SH_T)) return;
    const turnT = Math.abs(norm(a - me.angle)) / WTURN;
    const score = -(turnT * 1.15 + SH_T) - SH_MISS * 0.006;
    if (score > bestScore) {
      bestScore = score;
      best = { angle: a, tf: SH_T, eid: SH_E, score };
    }
  };
  // 直瞄提前量
  for (let j = 0; j < enemies.length; j++) {
    const e = enemies[j];
    let tt = Math.hypot(e.x - me.x, e.y - me.y) / B_SPEED;
    let px = e.x;
    let py = e.y;
    for (let it = 0; it < 3; it++) {
      px = e.x + e.vx * 0.8 * tt;
      py = e.y + e.vy * 0.8 * tt;
      tt = Math.max(0, Math.hypot(px - me.x, py - me.y) - BARREL) / B_SPEED;
    }
    tryAngle(Math.atan2(py - me.y, px - me.x));
  }
  // 全向扫描（含 1~3 次反弹）
  const off = (G.lastPick = (G.lastPick + 1) % 2) * (TAU / AIM_N / 2);
  for (let i = 0; i < AIM_N; i++) tryAngle(-Math.PI + off + (i * TAU) / AIM_N);
  // 上一次最佳角度附近细扫，增强稳定性
  if (G.aim) {
    for (let k = -2; k <= 2; k++) if (k) tryAngle(G.aim.angle + k * 0.012);
  }
  return best;
}

// ---------------- 闪避：候选动作 + 炮弹轨迹预演 ----------------
const H_STEPS = 27;
const H_DT = 1 / 30;
const H_TIME = H_STEPS * H_DT;
const MAXB_TRACK = 64;
const BPOS = new Float64Array(MAXB_TRACK * H_STEPS * 2);
const BVF = new Int16Array(MAXB_TRACK);
const BVT = new Int16Array(MAXB_TRACK);
const BW = new Float64Array(MAXB_TRACK);
const PSEV = new Float64Array(MAXB_TRACK);
let NB = 0;

function addBullet(x, y, vx, vy, age, bounces, maxB, ttl, own, weight, delay) {
  if (NB >= MAXB_TRACK) return;
  const tMax = Math.min(H_TIME, Math.max(0, ttl));
  const n = trace(x, y, vx, vy, bounces, maxB, tMax + 1e-6, 16);
  if (n === 0) return;
  const bi = NB;
  let vf = H_STEPS + 1;
  let vt = 0;
  let si = 0;
  const base = bi * H_STEPS * 2;
  for (let k = 1; k <= H_STEPS; k++) {
    const tk = k * H_DT - delay;
    if (tk < 0) continue;
    while (si < n - 1 && tk > SEG[si * SEG_STRIDE + 5]) si++;
    const o = si * SEG_STRIDE;
    if (tk > SEG[o + 5] + 1e-6) break; // 炮弹已消亡
    const px = SEG[o] + SEG[o + 2] * (tk - SEG[o + 4]);
    const py = SEG[o + 1] + SEG[o + 3] * (tk - SEG[o + 4]);
    BPOS[base + (k - 1) * 2] = px;
    BPOS[base + (k - 1) * 2 + 1] = py;
    const harmful = !own || SEG[o + 6] > 0 || age + tk >= GRACE;
    if (harmful) {
      if (k < vf) vf = k;
      vt = k;
    }
  }
  if (vt === 0) return;
  BVF[bi] = vf;
  BVT[bi] = vt;
  BW[bi] = weight;
  NB++;
}

const NEAR_W = new Int32Array(256);
let NNW = 0;

function collectNearWalls(x, y, rad) {
  NNW = 0;
  for (let i = 0; i < NW && NNW < 256; i++) {
    if (WX2[i] < x - rad || WX1[i] > x + rad || WY2[i] < y - rad || WY1[i] > y + rad) continue;
    NEAR_W[NNW++] = i;
  }
}

let SX = 0;
let SY = 0;
function resolveTank(x, y) {
  for (let it = 0; it < 2; it++) {
    for (let q = 0; q < NNW; q++) {
      const i = NEAR_W[q];
      const cx = x < WX1[i] ? WX1[i] : x > WX2[i] ? WX2[i] : x;
      const cy = y < WY1[i] ? WY1[i] : y > WY2[i] ? WY2[i] : y;
      const dx = x - cx;
      const dy = y - cy;
      const d2 = dx * dx + dy * dy;
      if (d2 < TWR * TWR) {
        const d = Math.sqrt(d2);
        if (d > 1e-6) {
          x += (dx / d) * (TWR - d);
          y += (dy / d) * (TWR - d);
        }
      }
    }
  }
  if (x < TWR) x = TWR;
  else if (x > AW - TWR) x = AW - TWR;
  if (y < TWR) y = TWR;
  else if (y > AH - TWR) y = AH - TWR;
  SX = x;
  SY = y;
}

// 候选动作：[油门, 前段转向, 后段转向, 前段时长]
const CANDS = [];
for (const thr of [1, 0.5, 0, -0.5, -1]) {
  for (const tr of [-1, 0, 1]) CANDS.push([thr, tr, tr, 99]);
}
for (const thr of [1, -1]) {
  for (const tr of [-1, 1]) {
    CANDS.push([thr, tr, 0, 0.3]);
    CANDS.push([thr, tr, 0, 0.15]);
  }
}
for (const thr of [0.6, -0.6]) {
  for (const tr of [-1, 1]) CANDS.push([thr, tr, 0, 0.45]);
}

let ZONE_ON = false;
let ZCX = 0;
let ZCY = 0;
let ZR_END = 1e9;
let ZONE_OUT_T = 0; // 估算的圈外累计停留时间
let VW = 0.3; // 敌方炮口朝向虚拟弹权重
let AVW = 0.5; // 瞄准型虚拟弹权重
let HUNT_LOS = 200; // 追猎时进入视线即停止接近的距离
let HUNT_BACK = 140; // 小于该距离倒车拉开
let PASSIVE_N = 99; // 敌人数不少于该值时不主动追猎

// 返回该动作的危险代价
function simulate(me, thr, tr1, tr2, phaseT) {
  let x = me.x;
  let y = me.y;
  let a = me.angle;
  const sp = thr >= 0 ? thr * VF : thr * VB;
  for (let b = 0; b < NB; b++) PSEV[b] = 0;
  let cost0 = 0;
  for (let k = 1; k <= H_STEPS; k++) {
    const tu = k * H_DT <= phaseT + 1e-9 ? tr1 : tr2;
    // 两个引擎子步
    for (let s = 0; s < 2; s++) {
      a += tu * WTURN * DT;
      x += Math.cos(a) * sp * DT;
      y += Math.sin(a) * sp * DT;
    }
    if (NNW) {
      resolveTank(x, y);
      x = SX;
      y = SY;
    }
    const tf = k / H_STEPS;
    if (NEN && (k === 6 || k === 12 || k === 18 || k === 27)) cost0 += proxCost(x, y, k * H_DT);
    const base = (k - 1) * 2;
    for (let b = 0; b < NB; b++) {
      if (k < BVF[b] || k > BVT[b] || PSEV[b] >= 1000) continue;
      const o = b * H_STEPS * 2 + base;
      const dx = BPOS[o] - x;
      const dy = BPOS[o + 1] - y;
      const d2 = dx * dx + dy * dy;
      if (d2 > 2400) continue; // > ~49px
      const m = Math.sqrt(d2) - HIT_R;
      let sev;
      if (m < 3) sev = 1000 + 1500 * (1 - tf);
      else {
        const q = 30 - m;
        sev = q > 0 ? q * q * 0.5 * (1 - 0.5 * tf) : 0;
      }
      if (sev > PSEV[b]) PSEV[b] = sev;
    }
  }
  let cost = cost0;
  for (let b = 0; b < NB; b++) cost += PSEV[b] * BW[b];
  if (ZONE_ON) {
    const ex = Math.hypot(x - ZCX, y - ZCY) - (ZR_END - 12);
    if (ex > 0) cost += ex * (30 + 400 * ZONE_OUT_T);
  }
  return cost;
}

// 敌人贴身惩罚：防止被撑脸点射
const EN_X = new Float64Array(16);
const EN_Y = new Float64Array(16);
const EN_VX = new Float64Array(16);
const EN_VY = new Float64Array(16);
let NEN = 0;
function proxCost(x, y, tSec) {
  let c = 0;
  const tp = tSec < 0.4 ? tSec : 0.4;
  for (let j = 0; j < NEN; j++) {
    const ex = EN_X[j] + EN_VX[j] * tp - x;
    const ey = EN_Y[j] + EN_VY[j] * tp - y;
    const d = Math.sqrt(ex * ex + ey * ey);
    if (d < PROX_D) c += (PROX_D - d) * PROX_W;
  }
  return c;
}
let PROX_D = 90;
let PROX_W = 2.5;

// ---------------- 主决策 ----------------
function think(state) {
  const me = state.me;
  if (!G || G.wallsRef !== state.walls) {
    setup({ ...state.arena, walls: state.walls, constants: state.constants });
  }
  const dt = state.dt || DT;
  const t = state.time || 0;
  const enemies = state.enemies || [];
  const bullets = state.bullets || [];
  const ar = state.arena || {};

  // ---- 缩圈预测 ----
  ZCX = ar.shrinkCenter ? ar.shrinkCenter.x : AW / 2;
  ZCY = ar.shrinkCenter ? ar.shrinkCenter.y : AH / 2;
  const zoneEnabled = ar.shrinkActive || t < SHRINK_T + 0.5;
  const maxT = ar.maxTime || 90;
  const zr = (tt) => {
    if (!zoneEnabled || tt < SHRINK_T) return ZR0;
    const dur = Math.max(10, (maxT - SHRINK_T) * 0.85);
    const p = clamp((tt - SHRINK_T) / dur, 0, 1);
    return ZR0 + (MIN_R - ZR0) * p;
  };
  const rFut = zr(t + 5);
  ZONE_ON = zoneEnabled && t + H_TIME > SHRINK_T;
  ZR_END = zr(t + H_TIME);
  if (state.tick <= 1) G.outT = 0;
  G.outT = me.outsideZone ? (G.outT || 0) + dt : Math.max(0, (G.outT || 0) - 2 * dt);
  ZONE_OUT_T = G.outT;
  const dcen = Math.hypot(me.x - ZCX, me.y - ZCY);
  if (zoneEnabled && dcen > rFut - 60) G.zoneMode = true;
  else if (dcen < Math.max(14, rFut - 120)) G.zoneMode = false;

  const myCell = cellOf(me.x, me.y);
  bfs(myCell);

  // ---- 瞄准扫描（每 3 帧一次） ----
  if (enemies.length && me.activeBullets < MAX_BUL) {
    if (!G.aim || t - G.aimTime > 0.045) {
      G.aim = computeAim(me, enemies);
      G.aimTime = t;
    }
  } else {
    G.aim = null;
  }

  // ---- 期望动作 ----
  let desT = 0;
  let desR = 0;
  if (G.zoneMode || G.outT > 0.25) {
    const s = navTo(me, cellOf(ZCX, ZCY), ZCX, ZCY, dt);
    desT = s.t;
    desR = s.r;
  } else if (G.aim) {
    desR = turnFor(norm(G.aim.angle - me.angle), dt);
    desT = 0;
  } else if (enemies.length && me.activeBullets >= MAX_BUL) {
    // 弹药打空：撤退到远离敌人的格子
    let bestC = myCell;
    let bestS = -1e9;
    for (let c = 0; c < NC; c++) {
      if (BD[c] < 0 || BD[c] > 3) continue;
      const cx = ((c % COLS) + 0.5) * CS;
      const cy = (Math.floor(c / COLS) + 0.5) * CS;
      let md = 1e9;
      for (const e of enemies) md = Math.min(md, Math.hypot(e.x - cx, e.y - cy));
      let s = Math.min(md, 420) - BD[c] * 22;
      if (zoneEnabled && Math.hypot(cx - ZCX, cy - ZCY) > rFut - 40) s -= 600;
      if (s > bestS) {
        bestS = s;
        bestC = c;
      }
    }
    if (bestC !== myCell) {
      const s = navTo(me, bestC, ((bestC % COLS) + 0.5) * CS, (Math.floor(bestC / COLS) + 0.5) * CS, dt);
      desT = s.t;
      desR = s.r;
    }
  } else if (enemies.length) {
    // 追猎：BFS 距离最近的敌人
    let tgt = null;
    let bestS = Infinity;
    for (const e of enemies) {
      const ec = cellOf(e.x, e.y);
      const steps = BD[ec] >= 0 ? BD[ec] : 50;
      const s = steps * CS + Math.hypot(e.x - me.x, e.y - me.y) * 0.3;
      if (s < bestS) {
        bestS = s;
        tgt = e;
      }
    }
    const d = Math.hypot(tgt.x - me.x, tgt.y - me.y);
    let los = false;
    if (d < HUNT_LOS) {
      const dx = (tgt.x - me.x) / d;
      const dy = (tgt.y - me.y) / d;
      los = !castRay(me.x, me.y, dx, dy, Math.max(0, d - TANK_R), BWR);
    }
    if (los) {
      desR = turnFor(norm(Math.atan2(tgt.y - me.y, tgt.x - me.x) - me.angle), dt);
      desT = d < HUNT_BACK ? -1 : 0;
    } else if (enemies.length >= PASSIVE_N) {
      // 人多时不冲：原地朝向最近敌人的来路，等反弹瞄准机会
      const path = [];
      let c = cellOf(tgt.x, tgt.y);
      let guard = 0;
      while (c >= 0 && c !== myCell && guard++ < NC) {
        path.push(c);
        c = BPAR[c];
      }
      const nc = path.length ? path[path.length - 1] : cellOf(tgt.x, tgt.y);
      const fx = ((nc % COLS) + 0.5) * CS;
      const fy = (Math.floor(nc / COLS) + 0.5) * CS;
      desR = turnFor(norm(Math.atan2(fy - me.y, fx - me.x) - me.angle), dt);
      desT = 0;
    } else {
      const s = navTo(me, cellOf(tgt.x, tgt.y), tgt.x, tgt.y, dt);
      desT = s.t;
      desR = s.r;
    }
  }

  // ---- 卡死脱困 ----
  if (t - G.stuckRefT > 0.6) {
    const moved = Math.hypot(me.x - G.stuckRefX, me.y - G.stuckRefY);
    if (moved < 6 && Math.abs(desT) > 0.5 && t > G.unstuckUntil && !(G.zoneMode && dcen < 160)) {
      G.unstuckUntil = t + 0.45;
      G.unstuckTurn = -G.unstuckTurn;
      G.unstuckThr = desT > 0 ? -1 : 1;
    }
    G.stuckRefX = me.x;
    G.stuckRefY = me.y;
    G.stuckRefT = t;
  }
  if (t < G.unstuckUntil) {
    desT = G.unstuckThr;
    desR = G.unstuckTurn;
  }

  // ---- 闪避预演 ----
  NB = 0;
  const reach = HIT_R + (B_SPEED + VF) * H_TIME + 10;
  const reach2 = reach * reach;
  for (let i = 0; i < bullets.length; i++) {
    const b = bullets[i];
    const dx = b.x - me.x;
    const dy = b.y - me.y;
    if (dx * dx + dy * dy > reach2) continue;
    addBullet(b.x, b.y, b.vx, b.vy, b.age, b.bounces, b.maxBounces ?? 12, b.ttlRemaining ?? 7, b.ownerId === me.id, 1, 0);
  }
  // 敌人"即将开火"的虚拟炮弹：避免站在敌方炮口延长线上
  for (let j = 0; j < enemies.length; j++) {
    const e = enemies[j];
    if (e.cooldown > 0.2 || e.activeBullets >= (e.maxBullets || MAX_BUL)) continue;
    const dx = e.x - me.x;
    const dy = e.y - me.y;
    if (dx * dx + dy * dy > 520 * 520) continue;
    const ca = Math.cos(e.angle);
    const sa = Math.sin(e.angle);
    if (castRay(e.x, e.y, ca, sa, BARREL + 2, BWR)) continue;
    addBullet(e.x + ca * BARREL, e.y + sa * BARREL, ca * B_SPEED, sa * B_SPEED, 0, 0, 12, 7, false, VW, Math.max(0, e.cooldown - dt));
    // 瞄准型虚拟炮弹：假设敌人转向我后开火
    if (AVW > 0 && dx * dx + dy * dy < 300 * 300) {
      const d = Math.sqrt(dx * dx + dy * dy) || 1;
      const ux = -dx / d;
      const uy = -dy / d;
      const err = Math.abs(norm(Math.atan2(uy, ux) - e.angle));
      if (err > 0.08 && !castRay(e.x, e.y, ux, uy, Math.max(0, d - HIT_R), BWR)) {
        const delay = Math.max(e.cooldown, err / WTURN) - dt;
        if (delay < 0.6) {
          addBullet(e.x + ux * BARREL, e.y + uy * BARREL, ux * B_SPEED, uy * B_SPEED, 0, 0, 12, 7, false, AVW, Math.max(0, delay));
        }
      }
    }
  }

  let thr = desT;
  let turn = desR;
  NEN = 0;
  for (let j = 0; j < enemies.length && NEN < 16 && ZR_END > 170; j++) {
    const e = enemies[j];
    if (Math.abs(e.x - me.x) > 200 || Math.abs(e.y - me.y) > 200) continue;
    EN_X[NEN] = e.x;
    EN_Y[NEN] = e.y;
    EN_VX[NEN] = e.vx;
    EN_VY[NEN] = e.vy;
    NEN++;
  }
  if (NB > 0 || NEN > 0) {
    collectNearWalls(me.x, me.y, VF * H_TIME + 30);
    const base = simulate(me, desT, desR, desR, 99);
    if (base > 0.5) {
      let bestCost = base;
      for (let c = 0; c < CANDS.length; c++) {
        const cd = CANDS[c];
        const pref = 55 * Math.abs(cd[0] - desT) + 40 * Math.abs(cd[1] - desR) + (cd[3] < 50 ? 6 : 0);
        if (pref >= bestCost) continue;
        const cost = simulate(me, cd[0], cd[1], cd[2], cd[3]) + pref;
        if (cost < bestCost) {
          bestCost = cost;
          thr = cd[0];
          turn = cd[1];
        }
      }
    }
  }

  // ---- 开火判定（使用本帧移动后的位置与朝向） ----
  let fire = false;
  if (enemies.length && me.cooldown - dt <= 1e-9 && me.activeBullets < MAX_BUL) {
    const a1 = norm(me.angle + turn * WTURN * dt);
    const sp = thr >= 0 ? thr * VF : thr * VB;
    const x1 = me.x + Math.cos(a1) * sp * dt;
    const y1 = me.y + Math.sin(a1) * sp * dt;
    if (evalShot(x1, y1, a1, 1.6, 4, enemies, x1, y1, 0.8)) {
      const lim = ammoLimit(me.activeBullets);
      if (SH_T < lim && SH_MISS < missTol(SH_T)) fire = true;
    }
  }

  return { throttle: thr, turn, fire };
}

export default {
  id: 'Claude-Opus5.5',
  name: 'Claude Opus5.5',
  color: '#D97706',

  init(arena) {
    setup(arena);
  },

  update(state) {
    return think(state);
  },
};
