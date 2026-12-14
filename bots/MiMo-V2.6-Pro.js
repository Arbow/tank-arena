// MiMo V2.6 Pro — 极简反弹坦克锦标赛正式参赛 AI
// 优先级：弹道躲避 > 毒圈生存 > BFS 迷宫寻路 > 提前量/镜面反弹瞄准 > 防自杀安全开火

const PI2 = Math.PI * 2;

function normAngle(a) {
  a %= PI2;
  if (a > Math.PI) a -= PI2;
  if (a < -Math.PI) a += PI2;
  return a;
}

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

// 射线段 a→b 与线段 c→d 的相交参数 t ∈ [0,1]，不相交返回 -1
function segT(ax, ay, bx, by, cx, cy, dx, dy) {
  const rdx = bx - ax, rdy = by - ay;
  const sdx = dx - cx, sdy = dy - cy;
  const denom = rdx * sdy - rdy * sdx;
  if (denom > -1e-9 && denom < 1e-9) return -1;
  const qpx = cx - ax, qpy = cy - ay;
  const t = (qpx * sdy - qpy * sdx) / denom;
  if (t < 0 || t > 1) return -1;
  const u = (qpx * rdy - qpy * rdx) / denom;
  return u >= 0 && u <= 1 ? t : -1;
}

// 点到墙线段距离平方（墙均为轴对齐，快路径）
function wallDist2(px, py, w) {
  if (w.hor) {
    const x = px < w.xmin ? w.xmin : px > w.xmax ? w.xmax : px;
    const dy = py - w.y1;
    return (px - x) * (px - x) + dy * dy;
  }
  const y = py < w.ymin ? w.ymin : py > w.ymax ? w.ymax : py;
  const dx = px - w.x1;
  return dx * dx + (py - y) * (py - y);
}

function wallClosest(px, py, w) {
  if (w.hor) {
    const x = px < w.xmin ? w.xmin : px > w.xmax ? w.xmax : px;
    return { cx: x, cy: w.y1 };
  }
  const y = py < w.ymin ? w.ymin : py > w.ymax ? w.ymax : py;
  return { cx: w.x1, cy: y };
}

// 点到线段最近点（用于"我短时移动走廊"的威胁判定）
function segClosest(px, py, ax, ay, bx, by) {
  const dx = bx - ax, dy = by - ay;
  const lenSq = dx * dx + dy * dy;
  let t = lenSq > 0 ? ((px - ax) * dx + (py - ay) * dy) / lenSq : 0;
  t = t < 0 ? 0 : t > 1 ? 1 : t;
  const cx = ax + t * dx, cy = ay + t * dy;
  return { cx, cy, d2: (px - cx) * (px - cx) + (py - cy) * (py - cy) };
}

export default {
  id: 'MiMo-V2.6-Pro',
  name: 'MiMo V2.6 Pro',
  color: '#65A30D',

  init(arena) {
    this.width = arena.width;
    this.height = arena.height;
    this.cols = arena.cols;
    this.rows = arena.rows;
    this.cs = arena.cellSize;
    this.walls = arena.walls.map((w) => ({
      x1: w.x1, y1: w.y1, x2: w.x2, y2: w.y2,
      hor: w.orientation === 'horizontal',
      xmin: Math.min(w.x1, w.x2), xmax: Math.max(w.x1, w.x2),
      ymin: Math.min(w.y1, w.y2), ymax: Math.max(w.y1, w.y2),
    }));
    this.wallCount = this.walls.length;
    this._buildGrid();
    this.prevX = null;
    this.prevY = null;
    this.lastThrottle = 0;
    this.stuckCount = 0;
    this.stuckUntil = -1;
    this.stuckAngle = 0;
    this.stuckFwd = 0.9;
    this.targetId = null;
    this.bfsMark = 0;
    this.posHist = new Map();
    this.dodgeUntil = -1;
    this.dodgeAngle = 0;
    this.dodgeRefresh = -1;
    this.dodgeRefreshSoft = -1;
  },

  // ---------- 迷宫格子连通图 ----------
  _buildGrid() {
    const cols = this.cols, rows = this.rows, cs = this.cs;
    const adj = new Array(cols * rows);
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const idx = r * cols + c;
        const list = [];
        if (c < cols - 1 && !this._edgeBlocked((c + 1) * cs, (r + 0.5) * cs)) list.push(idx + 1);
        if (c > 0 && !this._edgeBlocked(c * cs, (r + 0.5) * cs)) list.push(idx - 1);
        if (r < rows - 1 && !this._edgeBlocked((c + 0.5) * cs, (r + 1) * cs)) list.push(idx + cols);
        if (r > 0 && !this._edgeBlocked((c + 0.5) * cs, r * cs)) list.push(idx - cols);
        adj[idx] = list;
      }
    }
    this.adj = adj;
    this.prev = new Int32Array(cols * rows);
    this.stamp = new Int32Array(cols * rows);
    this.queue = new Int32Array(cols * rows);
  },

  _edgeBlocked(mx, my) {
    for (let i = 0; i < this.walls.length; i++) {
      if (wallDist2(mx, my, this.walls[i]) < 64) return true;
    }
    return false;
  },

  _cellOf(x, y) {
    const c = clamp(Math.floor(x / this.cs), 0, this.cols - 1);
    const r = clamp(Math.floor(y / this.cs), 0, this.rows - 1);
    return r * this.cols + c;
  },

  // 目标点吸附到格子中心：格心永远不会贴墙卡死
  _snapGoal(x, y) {
    const c = clamp(Math.round(x / this.cs - 0.5), 0, this.cols - 1);
    const r = clamp(Math.round(y / this.cs - 0.5), 0, this.rows - 1);
    return { x: (c + 0.5) * this.cs, y: (r + 0.5) * this.cs };
  },

  // 安全格：距所有敌人最远的可达格子中心（混战期脱身用）
  _safeGoal(me, enemies) {
    const cols = this.cols, rows = this.rows, cs = this.cs;
    let best = null, bestScore = -Infinity;
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const gx = (c + 0.5) * cs, gy = (r + 0.5) * cs;
        const dm = Math.hypot(gx - me.x, gy - me.y);
        if (dm > 380) continue;
        let minD = Infinity;
        for (let i = 0; i < enemies.length; i++) {
          const d = Math.hypot(gx - enemies[i].x, gy - enemies[i].y);
          if (d < minD) minD = d;
        }
        const score = Math.min(minD, 320) - dm * 0.45;
        if (score > bestScore) {
          bestScore = score;
          best = { x: gx, y: gy };
        }
      }
    }
    return best || this._snapGoal(me.x, me.y);
  },

  // BFS：返回从 from 走向 to 的下一格索引，不可达返回 -1
  _bfsNext(from, to) {
    if (from === to) return -1;
    const mark = ++this.bfsMark;
    const prev = this.prev, stamp = this.stamp, queue = this.queue, adj = this.adj;
    stamp[from] = mark;
    prev[from] = -1;
    let head = 0, tail = 0;
    queue[tail++] = from;
    while (head < tail) {
      const cur = queue[head++];
      if (cur === to) {
        let node = to;
        while (prev[node] !== from && prev[node] >= 0) node = prev[node];
        return node;
      }
      const list = adj[cur];
      for (let k = 0; k < list.length; k++) {
        const nb = list[k];
        if (stamp[nb] !== mark) {
          stamp[nb] = mark;
          prev[nb] = cur;
          queue[tail++] = nb;
        }
      }
    }
    return -1;
  },

  // ---------- 几何查询 ----------
  _losClear(ax, ay, bx, by) {
    for (let i = 0; i < this.walls.length; i++) {
      const w = this.walls[i];
      if (segT(ax, ay, bx, by, w.x1, w.y1, w.x2, w.y2) >= 0) return false;
    }
    return true;
  },

  _rayClear(x, y, ux, uy, maxD) {
    let best = maxD;
    const ex = x + ux * maxD, ey = y + uy * maxD;
    for (let i = 0; i < this.walls.length; i++) {
      const w = this.walls[i];
      const t = segT(x, y, ex, ey, w.x1, w.y1, w.x2, w.y2);
      if (t >= 0 && t * maxD < best) best = t * maxD;
    }
    return best;
  },

  // ---------- 弹道威胁扫描：带反弹前向模拟 ----------
  _scanThreats(state, me) {
    const acc = { evX: 0, evY: 0, urgency: 0, soonest: Infinity, threats: [] };
    for (let bi = 0; bi < state.bullets.length; bi++) {
      const b = state.bullets[bi];
      const dx0 = me.x - b.x, dy0 = me.y - b.y;
      const d20 = dx0 * dx0 + dy0 * dy0;
      const toward = dx0 * b.vx + dy0 * b.vy;
      if (d20 > 640 * 640 && toward < 0) continue;
      this._simThreat(b.x, b.y, b.vx, b.vy, b.bounces, b.ownerId === me.id, b.age, 32, 1, me, acc);
    }
    // 虚拟弹：敌人炮口已咬住我且冷却就绪，按其即将开火提前躲避
    for (let ei = 0; ei < state.enemies.length; ei++) {
      const e = state.enemies[ei];
      if (e.cooldown > 0) continue;
      const dx = me.x - e.x, dy = me.y - e.y;
      const d = Math.hypot(dx, dy);
      if (d > 260) continue;
      if (Math.abs(normAngle(Math.atan2(dy, dx) - e.angle)) > 0.22) continue;
      if (!this._losClear(e.x, e.y, me.x, me.y)) continue;
      const ux = Math.cos(e.angle), uy = Math.sin(e.angle);
      this._simThreat(e.x + ux * 22, e.y + uy * 22, ux * 290, uy * 290, 0, false, 0, 15, 0.4, me, acc);
    }
    return acc;
  },

  _simThreat(sx, sy, svx, svy, sbounces, own, age0, steps, wgtScale, me, acc) {
    const walls = this.walls;
    const step = 0.03;
    let bx = sx, by = sy, vx = svx, vy = svy, bnc = sbounces;
    const pts = [];
    let hit = false, hitT = 0;

    for (let i = 1; i <= steps; i++) {
      const t = i * step;
      bx += vx * step;
      by += vy * step;

      for (let pass = 0; pass < 2; pass++) {
        let touched = false;
        for (let wi = 0; wi < walls.length; wi++) {
          const w = walls[wi];
          const d2 = wallDist2(bx, by, w);
          if (d2 < 72.25) {
            touched = true;
            const c = wallClosest(bx, by, w);
            let nx = bx - c.cx, ny = by - c.cy;
            let d = Math.sqrt(nx * nx + ny * ny);
            if (d < 1e-4) {
              nx = w.hor ? 0 : (vx >= 0 ? -1 : 1);
              ny = w.hor ? (vy >= 0 ? -1 : 1) : 0;
              d = 1;
            } else {
              nx /= d;
              ny /= d;
            }
            const dot = vx * nx + vy * ny;
            if (dot < 0) {
              vx -= 2 * dot * nx;
              vy -= 2 * dot * ny;
              bnc += 1;
            }
            bx += nx * (8.5 - d + 0.15);
            by += ny * (8.5 - d + 0.15);
          }
        }
        if (!touched) break;
      }

      if (bnc > 12 || age0 + t > 7) break;
      const lethal = !own || age0 + t >= 0.16 || bnc >= 1;
      if (!lethal) continue;
      pts.push(t, bx, by);

      // 以"我随时间延伸的移动走廊"为威胁判据：匀速外推到弹抵达时刻，误差半径随时间放大
      const ext = t + 0.3;
      const c = segClosest(bx, by, me.x, me.y, me.x + me.vx * ext, me.y + me.vy * ext);
      const rr = 26 + 45 * t;
      if (c.d2 < rr * rr) {
        const wgt = wgtScale / (t + 0.12);
        const vl = Math.sqrt(vx * vx + vy * vy) || 1;
        const ux = vx / vl, uy = vy / vl;
        let dx = c.cx - bx, dy = c.cy - by;
        const proj = dx * ux + dy * uy;
        let nx = dx - proj * ux, ny = dy - proj * uy;
        const nl = Math.sqrt(nx * nx + ny * ny);
        if (nl > 1e-3) {
          nx /= nl;
          ny /= nl;
        } else {
          // 正对射来的弹：取弹道垂线任一侧（候选评分再挑开阔侧）
          nx = -uy;
          ny = ux;
        }
        acc.evX += nx * wgt * 3;
        acc.evY += ny * wgt * 3;
        acc.urgency += wgt;
        if (t < acc.soonest) acc.soonest = t;
        if (!hit) {
          hit = true;
          hitT = t;
        }
      }
    }
    if (hit && acc.threats.length < 4) {
      acc.threats.push({ t: hitT, wgt: wgtScale / (hitT + 0.12), pts });
    }
  },

  // 躲避方向候选评分：最大化与整条预测弹道的最小错开距离，带方向粘滞
  _pickDodgeDir(evX, evY, me, zone, threats, prevA) {
    const base = (evX === 0 && evY === 0) ? me.angle + Math.PI / 2 : Math.atan2(evY, evX);
    const offs = [0, 0.6, -0.6, 1.2, -1.2, Math.PI / 2, -Math.PI / 2, Math.PI];
    let bestA = base, bestS = -Infinity;
    for (let i = 0; i < offs.length; i++) {
      const a = base + offs[i];
      const ux = Math.cos(a), uy = Math.sin(a);
      const clear = this._rayClear(me.x, me.y, ux, uy, 130);
      let s = Math.cos(offs[i]) * 25 + Math.min(clear, 130) * 0.8 + 45 * Math.cos(a - prevA);
      if (clear < 40) s -= 320;
      if (threats) {
        for (let k = 0; k < threats.length; k++) {
          const pts = threats[k].pts;
          let best = 1e18;
          for (let p = 0; p < pts.length; p += 3) {
            const md = Math.min(155 * pts[p], clear);
            const dx = me.x + ux * md - pts[p + 1];
            const dy = me.y + uy * md - pts[p + 2];
            const d2 = dx * dx + dy * dy;
            if (d2 < best) best = d2;
          }
          s += Math.min(Math.sqrt(best), 100) * 1.5 * Math.min(threats[k].wgt, 2);
        }
      }
      if (zone) {
        const d = Math.hypot(me.x + ux * 60 - zone.cx, me.y + uy * 60 - zone.cy);
        if (d > zone.r) s -= 120;
      }
      if (s > bestS) {
        bestS = s;
        bestA = a;
      }
    }
    return bestA;
  },

  // ---------- 开火安全检查：炮管穿墙 = 当场自杀；反弹归身 = 自杀 ----------
  _shotSafe(me, angle) {
    const ux = Math.cos(angle), uy = Math.sin(angle);
    for (let i = 0; i < this.walls.length; i++) {
      const w = this.walls[i];
      if (segT(me.x, me.y, me.x + ux * 26.5, me.y + uy * 26.5, w.x1, w.y1, w.x2, w.y2) >= 0) {
        return false;
      }
    }
    let bx = me.x + ux * 22, by = me.y + uy * 22;
    let vx = ux * 290, vy = uy * 290, bnc = 0, age = 0;
    const step = 0.025;
    for (let i = 0; i < 120; i++) {
      age += step;
      bx += vx * step;
      by += vy * step;
      for (let pass = 0; pass < 2; pass++) {
        let touched = false;
        for (let wi = 0; wi < this.walls.length; wi++) {
          const w = this.walls[wi];
          const d2 = wallDist2(bx, by, w);
          if (d2 < 72.25) {
            touched = true;
            const c = wallClosest(bx, by, w);
            let nx = bx - c.cx, ny = by - c.cy;
            let d = Math.sqrt(nx * nx + ny * ny);
            if (d < 1e-4) {
              nx = w.hor ? 0 : (vx >= 0 ? -1 : 1);
              ny = w.hor ? (vy >= 0 ? -1 : 1) : 0;
              d = 1;
            } else {
              nx /= d;
              ny /= d;
            }
            const dot = vx * nx + vy * ny;
            if (dot < 0) {
              vx -= 2 * dot * nx;
              vy -= 2 * dot * ny;
              bnc += 1;
            }
            bx += nx * (8.5 - d + 0.15);
            by += ny * (8.5 - d + 0.15);
          }
        }
        if (!touched) break;
      }
      if (bnc > 12 || age > 7) return true;
      if (age >= 0.16 || bnc >= 1) {
        const ext = age + 0.3;
        const c = segClosest(bx, by, me.x, me.y, me.x + me.vx * ext, me.y + me.vy * ext);
        const rr = 22 + 40 * age;
        if (c.d2 < rr * rr) return false;
      }
    }
    return true;
  },

  // ---------- 镜面反弹炮（墙体轴对齐，镜面法精确） ----------
  _bankShot(me, tx, ty) {
    const oa = Math.atan2(ty - me.y, tx - me.x);
    const ox = me.x + Math.cos(oa) * 22, oy = me.y + Math.sin(oa) * 22;
    let bestAim = null, bestLen = 900;
    const walls = this.walls;
    for (let i = 0; i < walls.length; i++) {
      const w = walls[i];
      const mx = w.hor ? tx : 2 * w.x1 - tx;
      const my = w.hor ? 2 * w.y1 - ty : ty;
      const t = segT(ox, oy, mx, my, w.x1, w.y1, w.x2, w.y2);
      if (t <= 0.02 || t >= 1) continue;
      let blocked = false;
      for (let j = 0; j < walls.length; j++) {
        if (j === i) continue;
        const w2 = walls[j];
        if (segT(ox, oy, mx, my, w2.x1, w2.y1, w2.x2, w2.y2) >= 0) {
          blocked = true;
          break;
        }
      }
      if (blocked) continue;
      const len = Math.hypot(mx - ox, my - oy);
      if (len < bestLen) {
        bestLen = len;
        bestAim = Math.atan2(my - oy, mx - ox);
      }
    }
    return bestAim === null ? null : { aim: bestAim };
  },

  // ---------- 目标选择与瞄准 ----------
  _combat(state, me) {
    const enemies = state.enemies;
    if (!enemies.length) {
      return { hasShot: false, los: false, dist: Infinity, target: null, aim: me.angle };
    }
    let target = null, bestScore = Infinity, targetLos = false;
    for (let i = 0; i < enemies.length; i++) {
      const e = enemies[i];
      // 记录位置历史（6 帧），用于平均速度预测
      let hist = this.posHist.get(e.id);
      if (!hist) {
        hist = [];
        this.posHist.set(e.id, hist);
      }
      hist.push(e.x, e.y);
      if (hist.length > 12) hist.splice(0, hist.length - 12);
      const d = Math.hypot(e.x - me.x, e.y - me.y);
      const los = this._losClear(me.x, me.y, e.x, e.y);
      let score = d - (los ? 140 : 0);
      if (e.id === this.targetId) score -= 50;
      if (score < bestScore) {
        bestScore = score;
        target = e;
        targetLos = los;
      }
    }
    this.targetId = target.id;

    // 平均速度（比瞬时速度更能预测转弯中的目标）
    const hist = this.posHist.get(target.id);
    let avx = target.vx, avy = target.vy;
    if (hist && hist.length >= 8) {
      const n = hist.length / 2;
      avx = (hist[hist.length - 2] - hist[0]) / ((n - 1) / 60);
      avy = (hist[hist.length - 1] - hist[1]) / ((n - 1) / 60);
    }

    const aimDx = target.x - me.x, aimDy = target.y - me.y;
    const dist = Math.hypot(aimDx, aimDy) || 1;

    // 提前量：平均速度外推
    const t = (dist / 290) * 0.95;
    const px = target.x + avx * t;
    const py = target.y + avy * t;
    let aim = Math.atan2(py - me.y, px - me.x);
    let hasShot = targetLos;

    if (!targetLos) {
      const bank = this._bankShot(me, px, py);
      if (bank) {
        aim = bank.aim;
        hasShot = true;
      }
    }
    return {
      hasShot,
      los: targetLos,
      dist,
      target,
      aim,
    };
  },

  _navAngle(me, goal) {
    const direct = Math.atan2(goal.y - me.y, goal.x - me.x);
    if (this._losClear(me.x, me.y, goal.x, goal.y)) return direct;
    const from = this._cellOf(me.x, me.y);
    const to = this._cellOf(goal.x, goal.y);
    const next = this._bfsNext(from, to);
    if (next < 0) return direct;
    const wx = ((next % this.cols) + 0.5) * this.cs;
    const wy = (Math.floor(next / this.cols) + 0.5) * this.cs;
    return Math.atan2(wy - me.y, wx - me.x);
  },

  // ---------- 每帧决策 ----------
  update(state) {
    const me = state.me;

    // 多局并发自愈：墙体数据被其他对局覆写时就地重建
    if (!this.walls || this.wallCount !== state.walls.length) {
      this.init({ ...state.arena, walls: state.walls });
    }

    const A = state.arena;
    const threat = this._scanThreats(state, me);
    const combat = this._combat(state, me);

    // 卡死检测：有油门却几乎没位移 → 向最开阔方向突围
    if (this.prevX !== null) {
      const moved = Math.abs(me.x - this.prevX) + Math.abs(me.y - this.prevY);
      if (Math.abs(this.lastThrottle) > 0.15 && moved < 0.6) {
        this.stuckCount += 1;
        if (this.stuckCount > 40) {
          let bestA = me.angle, bestC = -1;
          for (let k = 0; k < 8; k++) {
            const a = me.angle + (k * Math.PI) / 4;
            const c = this._rayClear(me.x, me.y, Math.cos(a), Math.sin(a), 130);
            if (c > bestC) {
              bestC = c;
              bestA = a;
            }
          }
          this.stuckAngle = bestA;
          this.stuckFwd = Math.abs(normAngle(bestA - me.angle)) < Math.PI / 2 ? 0.9 : -0.85;
          this.stuckUntil = state.tick + 40;
          this.stuckCount = 0;
        }
      } else {
        this.stuckCount = 0;
      }
    }
    this.prevX = me.x;
    this.prevY = me.y;

    const distC = Math.hypot(me.x - A.shrinkCenter.x, me.y - A.shrinkCenter.y);
    const zoneDanger = me.outsideZone || (A.shrinkActive && distC > A.shrinkRadius - 80);
    const zone = A.shrinkActive ? { cx: A.shrinkCenter.x, cy: A.shrinkCenter.y, r: A.shrinkRadius } : null;
    const brawl = state.enemies.length >= 5;

    // 机动意图仲裁（躲避带 12 帧粘滞，防止方向抖动）
    let desired, throttleBase, isDodge = false;
    if (threat.urgency > 0.5 && threat.soonest < 0.95) {
      this.dodgeUntil = state.tick + 18;
    }
    if (state.tick < this.dodgeUntil && threat.urgency > 0.1) {
      // 粘滞躲避方向：8 帧才重选、被墙堵死也至少 3 帧才换，杜绝逐帧抖动
      const keepClear = this._rayClear(me.x, me.y, Math.cos(this.dodgeAngle), Math.sin(this.dodgeAngle), 60);
      const refreshAt = (keepClear < 45 || threat.soonest < 0.45) ? this.dodgeRefreshSoft : this.dodgeRefresh;
      if (state.tick >= refreshAt) {
        this.dodgeAngle = this._pickDodgeDir(threat.evX, threat.evY, me, zone, threat.threats, this.dodgeAngle);
        this.dodgeRefresh = state.tick + 6;
        this.dodgeRefreshSoft = state.tick + 2;
      }
      desired = this.dodgeAngle;
      throttleBase = 1;
      isDodge = true;
    } else if (zoneDanger) {
      desired = this._navAngle(me, A.shrinkCenter);
      throttleBase = 1;
    } else if (combat.target && combat.los && combat.dist < 110) {
      // 近距离风筝：后方有退路就倒车；后方贴墙则沿切线滑开，绝不站桩
      const rearClear = this._rayClear(me.x, me.y, -Math.cos(combat.aim), -Math.sin(combat.aim), 90);
      if (rearClear > 55) {
        desired = combat.aim;
        throttleBase = -0.85;
      } else {
        const tl = this._rayClear(me.x, me.y, Math.cos(combat.aim - Math.PI / 2), Math.sin(combat.aim - Math.PI / 2), 90);
        const tr = this._rayClear(me.x, me.y, Math.cos(combat.aim + Math.PI / 2), Math.sin(combat.aim + Math.PI / 2), 90);
        desired = combat.aim + (tl >= tr ? -Math.PI / 2 : Math.PI / 2);
        throttleBase = 0.85;
      }
    } else if (combat.target && combat.los && combat.dist > 320 && !brawl) {
      desired = this._navAngle(me, combat.target);
      throttleBase = 0.85;
    } else if (combat.target && combat.los) {
      // 中距离绕弧机动，目标吸附格心，保持不易命中的移动目标
      const oa = Math.atan2(me.y - combat.target.y, me.x - combat.target.x) + 0.5;
      const orbit = this._snapGoal(
        combat.target.x + Math.cos(oa) * 150,
        combat.target.y + Math.sin(oa) * 150
      );
      desired = this._navAngle(me, orbit);
      throttleBase = 0.5;
    } else if (combat.target && brawl) {
      // 混战期不进人群：撤向最安全格，让别人先互相消耗
      desired = this._navAngle(me, this._safeGoal(me, state.enemies));
      throttleBase = 0.85;
    } else if (combat.target) {
      desired = this._navAngle(me, combat.target);
      throttleBase = 0.85;
    } else if (brawl) {
      desired = this._navAngle(me, this._safeGoal(me, state.enemies));
      throttleBase = 0.85;
    } else {
      desired = this._navAngle(me, A.shrinkCenter);
      throttleBase = 0.7;
    }

    // 脱困：朝最开阔方向驶离
    if (state.tick < this.stuckUntil) {
      desired = this.stuckAngle;
      throttleBase = this.stuckFwd;
      isDodge = false;
    }

    const diff = normAngle(desired - me.angle);
    let turn = clamp(diff * 8, -1, 1);
    let throttle;
    const ad = Math.abs(diff);
    if (isDodge) {
      // 躲避：正前方全速；侧向半速转向；大角度直接全速倒车（倒车方向即目标方向）
      throttle = ad > 2.6 ? -1 : ad > 1.2 ? 0.6 : 1;
    } else if (ad > 2.2) {
      // 目标在身后：倒车前进比掉头更快
      throttle = throttleBase < -0.4 ? throttleBase : -0.85;
    } else if (ad > 1.1) {
      throttle = throttleBase < 0 ? throttleBase : 0.35;
    } else {
      throttle = throttleBase;
    }

    // 前方近墙保护：转向更开阔一侧，必要时倒车（躲避时交给躲避候选评分处理）
    const fwdClear = this._rayClear(me.x, me.y, Math.cos(me.angle), Math.sin(me.angle), 100);
    if (!isDodge && fwdClear < 50 && throttle > 0) {
      const cl = this._rayClear(me.x, me.y, Math.cos(me.angle - 1.1), Math.sin(me.angle - 1.1), 90);
      const cr = this._rayClear(me.x, me.y, Math.cos(me.angle + 1.1), Math.sin(me.angle + 1.1), 90);
      turn = clamp(turn + (cr > cl ? 0.55 : -0.55), -1, 1);
      throttle = fwdClear < 30 ? -0.75 : Math.min(throttle, 0.22);
    }

    // 安全开火：按引擎"先转向后开火"的真实出膛角检查；弹幕覆盖优先（全场命中率都只有 ~5%）
    const spawnAngle = me.angle + turn * 0.05333;
    let fire = false;
    if (combat.hasShot && me.cooldown <= 0) {
      const cap = combat.los ? 4 : 3;
      const tol = combat.dist < 150 ? 0.25 : 0.35;
      if (me.activeBullets < cap && Math.abs(normAngle(combat.aim - spawnAngle)) < tol) {
        fire = this._shotSafe(me, spawnAngle);
      }
    }

    this.lastThrottle = throttle;
    return { throttle, turn, fire };
  },
};
