const PI2 = Math.PI * 2;
const INF = 9999;

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

function norm(a) {
  a %= PI2;
  return a > Math.PI ? a - PI2 : a < -Math.PI ? a + PI2 : a;
}

function pointSegDistSq(px, py, x1, y1, x2, y2) {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const l2 = dx * dx + dy * dy;
  const t = l2 ? clamp(((px - x1) * dx + (py - y1) * dy) / l2, 0, 1) : 0;
  const ex = px - x1 - t * dx;
  const ey = py - y1 - t * dy;
  return ex * ex + ey * ey;
}

function rayCapsule(x, y, dx, dy, w) {
  const r = 8.5;
  let best = Infinity;
  if (w.vertical) {
    if (Math.abs(dx) > 1e-9) {
      for (let i = 0; i < 2; i++) {
        const t = (w.x1 + (i ? 1 : -1) * r - x) / dx;
        const hy = y + dy * t;
        if (t > 1e-5 && hy >= w.y1 && hy <= w.y2) best = Math.min(best, t);
      }
    }
  } else if (Math.abs(dy) > 1e-9) {
    for (let i = 0; i < 2; i++) {
      const t = (w.y1 + (i ? 1 : -1) * r - y) / dy;
      const hx = x + dx * t;
      if (t > 1e-5 && hx >= w.x1 && hx <= w.x2) best = Math.min(best, t);
    }
  }
  const a = dx * dx + dy * dy;
  for (let i = 0; i < 2; i++) {
    const ex = i ? w.x2 : w.x1;
    const ey = w.vertical ? (i ? w.y2 : w.y1) : w.y1;
    const ox = x - ex;
    const oy = y - ey;
    const b = ox * dx + oy * dy;
    const c = ox * ox + oy * oy - r * r;
    const disc = b * b - a * c;
    if (disc < 0) continue;
    const t = (-b - Math.sqrt(disc)) / a;
    if (t > 1e-5) best = Math.min(best, t);
  }
  return best;
}

export default {
  id: 'Step5',
  name: 'Step5',
  color: '#DB2777',

  init(arena) {
    this.arena = arena;
    this.walls = arena.walls;
    this.segments = this.walls.map((w) => ({
      x1: w.x1,
      y1: w.y1,
      x2: w.x2,
      y2: w.y2,
      vertical: w.orientation === 'vertical',
    }));
    this.centers = [];
    this.walkable = [];
    const n = arena.cols * arena.rows;
    for (let i = 0; i < n; i++) {
      const x = (i % arena.cols + 0.5) * arena.cellSize;
      const y = (Math.floor(i / arena.cols) + 0.5) * arena.cellSize;
      this.centers.push({ x, y });
      this.walkable.push(this.wallDistance(x, y) >= 21);
    }
    this.adj = Array.from({ length: n }, () => []);
    for (let r = 0; r < arena.rows; r++) {
      for (let c = 0; c < arena.cols; c++) {
        const i = r * arena.cols + c;
        if (!this.walkable[i]) continue;
        if (c + 1 < arena.cols && this.walkable[i + 1] && this.clear(i, i + 1, 20.5)) {
          this.adj[i].push(i + 1);
          this.adj[i + 1].push(i);
        }
        if (r + 1 < arena.rows && this.walkable[i + arena.cols] && this.clear(i, i + arena.cols, 20.5)) {
          this.adj[i].push(i + arena.cols);
          this.adj[i + arena.cols].push(i);
        }
      }
    }
    this.dist = new Int16Array(n * n);
    this.dist.fill(INF);
    for (let start = 0; start < n; start++) {
      if (!this.walkable[start]) continue;
      const base = start * n;
      const queue = new Int16Array(n);
      let head = 0;
      let tail = 0;
      queue[tail++] = start;
      this.dist[base + start] = 0;
      while (head < tail) {
        const u = queue[head++];
        const nextDist = this.dist[base + u] + 1;
        for (const v of this.adj[u]) {
          if (this.dist[base + v] !== INF) continue;
          this.dist[base + v] = nextDist;
          queue[tail++] = v;
        }
      }
    }
    this.traces = [];
    this.bankWalls = this.walls
      .map((w, index) => ({ w, index, d: 0 }))
      .filter(({ w }) => !w.isBorder);
  },

  wallDistance(x, y) {
    let best = Infinity;
    for (const w of this.walls) {
      const d = pointSegDistSq(x, y, w.x1, w.y1, w.x2, w.y2);
      if (d < best) best = d;
    }
    return Math.sqrt(best);
  },

  clear(i, j, margin) {
    const a = this.centers[i];
    const b = this.centers[j];
    for (const w of this.walls) {
      if (pointSegDistSq(w.x1, w.y1, a.x, a.y, b.x, b.y) < margin * margin ||
          pointSegDistSq(w.x2, w.y2, a.x, a.y, b.x, b.y) < margin * margin) return false;
    }
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const l2 = dx * dx + dy * dy || 1;
    for (const w of this.walls) {
      if (w.orientation === 'horizontal') {
        if (a.y < w.y1 && b.y < w.y1 || a.y > w.y1 && b.y > w.y1) continue;
        const t = clamp((w.y1 - a.y) / (dy || 1e-9), 0, 1);
        const x = a.x + t * dx;
        if (x >= Math.min(w.x1, w.x2) - margin && x <= Math.max(w.x1, w.x2) + margin) return false;
      } else {
        if (a.x < w.x1 && b.x < w.x1 || a.x > w.x1 && b.x > w.x1) continue;
        const t = clamp((w.x1 - a.x) / (dx || 1e-9), 0, 1);
        const y = a.y + t * dy;
        if (y >= Math.min(w.y1, w.y2) - margin && y <= Math.max(w.y1, w.y2) + margin) return false;
      }
    }
    return true;
  },

  visible(ax, ay, bx, by, margin = 9) {
    for (const w of this.walls) {
      if (pointSegDistSq(w.x1, w.y1, ax, ay, bx, by) < margin * margin ||
          pointSegDistSq(w.x2, w.y2, ax, ay, bx, by) < margin * margin) return false;
      if (w.orientation === 'horizontal') {
        if (ay < w.y1 && by < w.y1 || ay > w.y1 && by > w.y1) continue;
        const t = (w.y1 - ay) / (by - ay || 1e-9);
        if (t >= 0 && t <= 1) {
          const x = ax + (bx - ax) * t;
          if (x >= w.x1 && x <= w.x2) return false;
        }
      } else {
        if (ax < w.x1 && bx < w.x1 || ax > w.x1 && bx > w.x1) continue;
        const t = (w.x1 - ax) / (bx - ax || 1e-9);
        if (t >= 0 && t <= 1) {
          const y = ay + (by - ay) * t;
          if (y >= w.y1 && y <= w.y2) return false;
        }
      }
    }
    return true;
  },

  cellAt(x, y) {
    const c = clamp(Math.floor(x / this.arena.cellSize), 0, this.arena.cols - 1);
    const r = clamp(Math.floor(y / this.arena.cellSize), 0, this.arena.rows - 1);
    return r * this.arena.cols + c;
  },

  nearestCell(x, y, avoid = -1) {
    let best = 0;
    let bestD = Infinity;
    for (let i = 0; i < this.centers.length; i++) {
      if (!this.walkable[i] || i === avoid) continue;
      const p = this.centers[i];
      const d = (p.x - x) ** 2 + (p.y - y) ** 2;
      if (d < bestD) {
        bestD = d;
        best = i;
      }
    }
    return best;
  },

  nextWall(x, y, dx, dy, maxT) {
    let hitT = maxT;
    let hit = null;
    for (const w of this.segments) {
      const t = rayCapsule(x, y, dx, dy, w);
      if (t < hitT) {
        hitT = t;
        hit = w;
      }
    }
    return { t: hitT, wall: hit };
  },

  bounceAt(x, y, dx, dy, w) {
    const wx = w.x2 - w.x1;
    const wy = w.y2 - w.y1;
    const len2 = wx * wx + wy * wy || 1;
    const t = clamp(((x - w.x1) * wx + (y - w.y1) * wy) / len2, 0, 1);
    const cx = w.x1 + t * wx;
    const cy = w.y1 + t * wy;
    const dist = Math.hypot(x - cx, y - cy);
    let nx;
    let ny;
    if (dist > 1e-6) {
      nx = (x - cx) / dist;
      ny = (y - cy) / dist;
    } else if (w.vertical) {
      nx = dx >= 0 ? -1 : 1;
      ny = 0;
    } else {
      nx = 0;
      ny = dy >= 0 ? -1 : 1;
    }
    const dot = dx * nx + dy * ny;
    return {
      x: x + nx * 0.2,
      y: y + ny * 0.2,
      dx: dx - 2 * dot * nx,
      dy: dy - 2 * dot * ny,
    };
  },

  trace(bullet, index) {
    let trace = this.traces[index];
    if (!trace) {
      trace = this.traces[index] = {
        ts: new Float32Array(40),
        xs: new Float32Array(40),
        ys: new Float32Array(40),
        count: 0,
      };
    }
    let x = bullet.x;
    let y = bullet.y;
    let dx = bullet.vx;
    let dy = bullet.vy;
    let t = 0;
    let count = 0;
    const step = 1 / 30;
    const endTime = Math.min(1.25, bullet.ttlRemaining);
    let bounces = 0;
    while (t < endTime && bounces < 6) {
      const hit = this.nextWall(x, y, dx, dy, endTime - t);
      const segEnd = t + hit.t;
      let previousT = t;
      while (t < segEnd - 1e-6 && count < 40) {
        t = Math.min(endTime, t + step);
        x += dx * (t - previousT);
        y += dy * (t - previousT);
        previousT = t;
        trace.ts[count] = t;
        trace.xs[count] = x;
        trace.ys[count] = y;
        count++;
      }
      if (!hit.wall) break;
      x += dx * hit.t;
      y += dy * hit.t;
      const bounced = this.bounceAt(x, y, dx, dy, hit.wall);
      x = bounced.x;
      y = bounced.y;
      dx = bounced.dx;
      dy = bounced.dy;
      t = segEnd;
      bounces++;
    }
    trace.count = count;
    return trace;
  },

  candidate(offset, throttle) {
    return {
      angle: norm(this.meAngle + offset),
      throttle,
      turn: clamp(norm(this.meAngle + offset - this.meAngle) * 3.2, -1, 1),
    };
  },

  evade(state, traces) {
    const me = state.me;
    const dt = state.dt;
    const candidates = [];
    for (const offset of [-1.45, -0.95, -0.48, 0, 0.48, 0.95, 1.45]) candidates.push(this.candidate(offset, 1));
    for (const offset of [-0.65, 0, 0.65]) candidates.push(this.candidate(Math.PI + offset, -1));
    let best = candidates[3];
    let bestScore = -Infinity;
    const zone = state.arena;
    for (const cmd of candidates) {
      let angle = me.angle;
      let x = me.x;
      let y = me.y;
      let minBullet = 10000;
      let minWall = 100;
      let endX = x;
      let endY = y;
      const turnRate = cmd.turn * 3.2;
      const speed = cmd.throttle >= 0 ? cmd.throttle * 155 : cmd.throttle * 105;
      for (let s = 1; s <= 15; s++) {
        const h = 0.06;
        angle = norm(angle + turnRate * h);
        x += Math.cos(angle) * speed * h;
        y += Math.sin(angle) * speed * h;
        if (s === 15) {
          endX = x;
          endY = y;
        }
        if (s > 1 && s < 13) minWall = Math.min(minWall, this.wallDistance(x, y));
        const sampleT = s * h;
        for (const tr of traces) {
          const k = clamp(Math.round(sampleT * 30), 0, tr.count - 1);
          if (k < 0 || tr.ts[k] > 1.02) continue;
          const dx = x - tr.xs[k];
          const dy = y - tr.ys[k];
          const d2 = dx * dx + dy * dy;
          if (d2 < minBullet) minBullet = d2;
        }
      }
      let score = Math.sqrt(minBullet) * 3.2 - Math.max(0, 21 - minWall) * 18;
      const goal = this.navGoal;
      if (goal) score -= Math.hypot(endX - goal.x, endY - goal.y) * 0.035;
      if (zone.shrinkActive) {
        const outside = Math.hypot(endX - zone.shrinkCenter.x, endY - zone.shrinkCenter.y) - zone.shrinkRadius;
        score -= Math.max(0, outside + 12) * 5;
      }
      if (Number.isFinite(this.evadeAim)) score -= Math.abs(norm(cmd.angle - this.evadeAim)) * 12;
      score += cmd.throttle > 0 ? 1.5 : 0;
      if (score > bestScore) {
        bestScore = score;
        best = cmd;
      }
    }
    best.fire = false;
    return best;
  },

  evaluateShot(angle, enemy, allowMiss = false) {
    const me = this.currentMe;
    const c = Math.cos(angle);
    const s = Math.sin(angle);
    const mx = me.x + c * 22;
    const my = me.y + s * 22;
    for (const w of this.walls) {
      if (pointSegDistSq(w.x1, w.y1, me.x, me.y, mx, my) < 100 ||
          pointSegDistSq(w.x2, w.y2, me.x, me.y, mx, my) < 100) return null;
    }
    let x = mx;
    let y = my;
    let dx = c * 290;
    let dy = s * 290;
    let t = 0;
    let bounces = 0;
    let bestDist = Infinity;
    const duration = Math.min(2.1, 7 - this.currentTime);
    while (t < duration && bounces < 5) {
      const hit = this.nextWall(x, y, dx, dy, duration - t);
      const end = t + hit.t;
      while (t < end - 1e-6) {
        t = Math.min(end, t + 1 / 60);
        x += dx / 60;
        y += dy / 60;
        const ex = enemy.x + enemy.vx * t;
        const ey = enemy.y + enemy.vy * t;
        const ed2 = (x - ex) ** 2 + (y - ey) ** 2;
        if (ed2 < bestDist) bestDist = ed2;
        if (ed2 < 19 * 19) return { angle, time: t, dist: Math.sqrt(ed2), bounces };
        if ((t > 0.18 || bounces > 0) && (x - me.x) ** 2 + (y - me.y) ** 2 < 30 * 30) return null;
      }
      if (!hit.wall) break;
      x += dx * hit.t;
      y += dy * hit.t;
      const bounced = this.bounceAt(x, y, dx, dy, hit.wall);
      x = bounced.x;
      y = bounced.y;
      dx = bounced.dx;
      dy = bounced.dy;
      t = end;
      bounces++;
    }
    return allowMiss ? { angle, time: t, dist: Math.sqrt(bestDist), bounces } : null;
  },

  findShot(state, enemy) {
    const me = state.me;
    this.currentMe = me;
    this.currentTime = state.time;
    const distance = Math.hypot(enemy.x - me.x, enemy.y - me.y);
    if (distance < 150) return null;
    const targetVisible = this.visible(me.x, me.y, enemy.x, enemy.y);
    if (!targetVisible && distance > 340) return null;
    const directTime = distance / 290;
    const tx = enemy.x + enemy.vx * directTime;
    const ty = enemy.y + enemy.vy * directTime;
    const direct = Math.atan2(ty - me.y, tx - me.x);
    const angles = [direct, direct - 0.045, direct + 0.045, direct - 0.1, direct + 0.1];
    this.bankWalls.forEach(({ w }, i) => {
      this.bankWalls[i].d = pointSegDistSq(me.x, me.y, w.x1, w.y1, w.x2, w.y2);
    });
    const walls = [...this.bankWalls].sort((a, b) => a.d - b.d).slice(0, 18);
    for (const { w } of walls) {
      let mx = tx;
      let my = ty;
      if (w.orientation === 'horizontal') my = 2 * w.y1 - ty;
      else mx = 2 * w.x1 - tx;
      angles.push(Math.atan2(my - me.y, mx - me.x));
    }
    let best = null;
    let bestScore = Infinity;
    const seen = new Set();
    for (let angleIndex = 0; angleIndex < angles.length; angleIndex++) {
      const raw = angles[angleIndex];
      const angle = norm(raw);
      const key = Math.round(angle * 35);
      if (seen.has(key)) continue;
      seen.add(key);
      const shot = this.evaluateShot(angle, enemy, targetVisible && angleIndex < 5);
      if (!shot) continue;
      const score = shot.time * 12 + shot.dist * 0.15 + (targetVisible ? 0 : 4);
      if (score < bestScore) {
        bestScore = score;
        best = shot;
      }
    }
    return best;
  },

  update(state) {
    const { me, enemies, arena } = state;
    if (!me.alive) return { throttle: 0, turn: 0, fire: false };
    this.meAngle = me.angle;
    if (!enemies.length) return { throttle: 0.6, turn: 0.25, fire: false };

    const traces = [];
    let imminent = false;
    for (let i = 0; i < state.bullets.length; i++) {
      const b = state.bullets[i];
      if (b.ownerId === me.id && b.age < 0.18 && b.bounces === 0) continue;
      if ((b.x - me.x) ** 2 + (b.y - me.y) ** 2 > 430 * 430) continue;
      const tr = this.trace(b, traces.length);
      traces.push(tr);
      for (let k = 0; k < tr.count; k++) {
        if (tr.ts[k] < 0.075) continue;
        if (tr.ts[k] > 1.02) break;
        if ((tr.xs[k] - me.x) ** 2 + (tr.ys[k] - me.y) ** 2 < 40 * 40) {
          imminent = true;
          break;
        }
      }
    }

    const myCell = this.cellAt(me.x, me.y);
    const n = this.centers.length;
    let target = enemies[0];
    let targetScore = Infinity;
    for (const e of enemies) {
      const ec = this.cellAt(e.x, e.y);
      const path = this.dist[myCell * this.centers.length + ec];
      const d = Math.hypot(e.x - me.x, e.y - me.y);
      const vis = this.visible(me.x, me.y, e.x, e.y);
      const score = (path >= INF ? 80 : path) * 58 + d * 0.35 - (vis ? 150 : 0);
      if (score < targetScore) {
        targetScore = score;
        target = e;
      }
    }

    const targetDistance = Math.hypot(target.x - me.x, target.y - me.y);
    const targetVisible = this.visible(me.x, me.y, target.x, target.y);
    const centerDist = Math.hypot(me.x - arena.shrinkCenter.x, me.y - arena.shrinkCenter.y);
    const mustCenter = arena.shrinkActive && (me.outsideZone || centerDist > arena.shrinkRadius - 42);
    const earlyRetreat = state.time < 1.8;
    let goalCell;
    if (earlyRetreat) {
      goalCell = myCell;
      let bestSafety = -Infinity;
      for (const c of this.adj[myCell]) {
        const p = this.centers[c];
        if (!this.visible(me.x, me.y, p.x, p.y, 20.5)) continue;
        let nearest = Infinity;
        for (const enemy of enemies) nearest = Math.min(nearest, Math.hypot(p.x - enemy.x, p.y - enemy.y));
        const safety = nearest + this.wallDistance(p.x, p.y) * 0.15;
        if (safety > bestSafety) {
          bestSafety = safety;
          goalCell = c;
        }
      }
    } else if (mustCenter) {
      goalCell = this.nearestCell(arena.shrinkCenter.x, arena.shrinkCenter.y, myCell);
    } else {
      const targetCell = this.cellAt(target.x, target.y);
      const distance = Math.hypot(target.x - me.x, target.y - me.y);
      const canSee = this.visible(me.x, me.y, target.x, target.y);
      goalCell = targetCell;
      if (canSee && distance < 270) {
        let best = targetCell;
        let bestScore = Infinity;
        const options = [targetCell, ...this.adj[targetCell]];
        for (const c of options) {
          if (!this.walkable[c]) continue;
          const p = this.centers[c];
          const ed = Math.hypot(p.x - target.x, p.y - target.y);
          if (ed < 105 || ed > 235) continue;
          const pd = this.dist[myCell * this.centers.length + c];
          if (pd >= INF) continue;
          if (!this.visible(p.x, p.y, target.x, target.y)) continue;
          const score = pd * 55 + Math.abs(ed - 165) * 0.45;
          if (score < bestScore) {
            bestScore = score;
            best = c;
          }
        }
        goalCell = best;
      }
      if (canSee && distance < 125) {
        let retreat = -1;
        let retreatScore = Infinity;
        for (const c of this.adj[myCell]) {
          const p = this.centers[c];
          const ed = Math.hypot(p.x - target.x, p.y - target.y);
          const pd = this.dist[myCell * n + c];
          if (ed < 120 || pd >= INF || !this.visible(p.x, p.y, target.x, target.y)) continue;
          const score = Math.hypot(p.x - me.x, p.y - me.y) + Math.abs(ed - 165) * 0.2;
          if (score < retreatScore) {
            retreatScore = score;
            retreat = c;
          }
        }
        if (retreat >= 0) goalCell = retreat;
      }
    }

    let waypoint = this.centers[goalCell];
    if (goalCell !== myCell && this.dist[myCell * n + goalCell] < INF) {
      let best = myCell;
      let bestD = this.dist[myCell * n + goalCell];
      for (const c of this.adj[myCell]) {
        const d = this.dist[c * n + goalCell];
        if (d < bestD && this.visible(me.x, me.y, this.centers[c].x, this.centers[c].y, 20.5)) {
          bestD = d;
          best = c;
        }
      }
      waypoint = this.centers[best];
    } else if (goalCell === myCell) {
      const p = waypoint;
      if (Math.hypot(p.x - me.x, p.y - me.y) < 24) {
        const orbit = (Math.floor(state.tick / 45) & 1) ? 1 : -1;
        const side = { x: p.x - (target.y - p.y) * 0.35 * orbit, y: p.y + (target.x - p.x) * 0.35 * orbit };
        if (this.visible(p.x, p.y, side.x, side.y, 20.5)) waypoint = side;
      }
    }
    this.navGoal = waypoint;

    let shot = null;
    if (!earlyRetreat && me.cooldown <= 0.015 && me.activeBullets < me.maxBullets) shot = this.findShot(state, target);
    if (imminent) {
      this.evadeAim = shot ? shot.angle : null;
      const cmd = this.evade(state, traces);
      cmd.fire = Boolean(shot && shot.bounces <= 1 && Math.abs(norm(shot.angle - me.angle)) < 0.12);
      return cmd;
    }

    if (shot && Math.abs(norm(shot.angle - me.angle)) < 0.12) {
      return {
        throttle: mustCenter ? 0.85 : targetDistance < 230 ? -0.6 : 0.32,
        turn: clamp(norm(shot.angle - me.angle) * 4, -1, 1),
        fire: Math.abs(norm(shot.angle - me.angle)) < 0.075,
      };
    }

    if (!mustCenter && targetVisible && targetDistance < 210) {
      const aim = shot ? shot.angle : Math.atan2(target.y - me.y, target.x - me.x);
      const behindX = me.x - Math.cos(me.angle) * 30;
      const behindY = me.y - Math.sin(me.angle) * 30;
      if (this.wallDistance(behindX, behindY) < 22) {
        return {
          throttle: 0.9,
          turn: clamp(norm(Math.atan2(me.y - target.y, me.x - target.x) - me.angle) * 3.1, -1, 1),
          fire: false,
        };
      }
      return {
        throttle: -0.85,
        turn: clamp(norm(aim - me.angle) * 3.1, -1, 1),
        fire: Boolean(shot && Math.abs(norm(shot.angle - me.angle)) < 0.075),
      };
    }

    let desired = Math.atan2(waypoint.y - me.y, waypoint.x - me.x);
    if (shot) desired = shot.angle;
    else if (this.visible(me.x, me.y, target.x, target.y) && Math.hypot(target.x - me.x, target.y - me.y) < 230) {
      desired = Math.atan2(target.y - me.y, target.x - me.x);
    }
    const diff = norm(desired - me.angle);
    let turn = clamp(diff * 3.1, -1, 1);
    let throttle = mustCenter ? 1 : Math.abs(diff) > 1.25 ? 0.45 : 0.88;
    const look = 28 + Math.abs(throttle) * 22;
    const fx = Math.cos(me.angle + turn * 3.2 * state.dt);
    const fy = Math.sin(me.angle + turn * 3.2 * state.dt);
    if (this.wallDistance(me.x + fx * look, me.y + fy * look) < 21.5) {
      throttle = -0.7;
    }
    if (mustCenter && !me.outsideZone && centerDist < arena.shrinkRadius - 65) throttle = 0.35;
    return { throttle, turn, fire: false };
  },
};
