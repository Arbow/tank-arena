const TWO_PI = Math.PI * 2;
const EPS = 1e-8;
const DODGE_TIMES = [0.05, 0.12, 0.2, 0.29, 0.4, 0.53, 0.68, 0.85, 1.05];
const DODGE_CANDIDATES = [
  [1, 0], [-1, 0],
  [1, 0.65], [1, -0.65], [-1, 0.65], [-1, -0.65],
  [1, 1], [1, -1], [-1, 1], [-1, -1],
  [0.55, 1], [0.55, -1], [-0.55, 1], [-0.55, -1],
  [0, 0],
];

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

function normAngle(angle) {
  let a = angle;
  while (a > Math.PI) a -= TWO_PI;
  while (a < -Math.PI) a += TWO_PI;
  return a;
}

function pointSegmentDistanceSq(px, py, wall) {
  const dx = wall.x2 - wall.x1;
  const dy = wall.y2 - wall.y1;
  const lengthSq = dx * dx + dy * dy || 1;
  const t = clamp(((px - wall.x1) * dx + (py - wall.y1) * dy) / lengthSq, 0, 1);
  const x = wall.x1 + dx * t - px;
  const y = wall.y1 + dy * t - py;
  return x * x + y * y;
}

function rayWallDistance(px, py, dx, dy, wall, radius, maxDist, out) {
  let best = Infinity;
  let bestNx = 0;
  let bestNy = 0;
  const minA = Math.min(wall.x1, wall.x2);
  const maxA = Math.max(wall.x1, wall.x2);
  const minB = Math.min(wall.y1, wall.y2);
  const maxB = Math.max(wall.y1, wall.y2);

  if (wall.orientation === 'horizontal' && Math.abs(dy) > EPS) {
    for (let side = -1; side <= 1; side += 2) {
      const t = (wall.y1 + side * radius - py) / dy;
      if (t <= 0.001 || t >= best || t > maxDist || dy * side >= 0) continue;
      const x = px + dx * t;
      if (x >= minA && x <= maxA) {
        best = t;
        bestNx = 0;
        bestNy = side;
      }
    }
  } else if (wall.orientation === 'vertical' && Math.abs(dx) > EPS) {
    for (let side = -1; side <= 1; side += 2) {
      const t = (wall.x1 + side * radius - px) / dx;
      if (t <= 0.001 || t >= best || t > maxDist || dx * side >= 0) continue;
      const y = py + dy * t;
      if (y >= minB && y <= maxB) {
        best = t;
        bestNx = side;
        bestNy = 0;
      }
    }
  }

  const speedSq = dx * dx + dy * dy;
  if (speedSq > EPS && radius > 0) {
    for (let end = 0; end < 2; end++) {
      const ex = end === 0 ? wall.x1 : wall.x2;
      const ey = end === 0 ? wall.y1 : wall.y2;
      const ox = px - ex;
      const oy = py - ey;
      const b = 2 * (ox * dx + oy * dy);
      const c = ox * ox + oy * oy - radius * radius;
      const discriminant = b * b - 4 * speedSq * c;
      if (discriminant < 0) continue;
      const t = (-b - Math.sqrt(discriminant)) / (2 * speedSq);
      if (t <= 0.001 || t >= best || t > maxDist) continue;
      const nx = (px + dx * t - ex) / radius;
      const ny = (py + dy * t - ey) / radius;
      if (dx * nx + dy * ny >= 0) continue;
      best = t;
      bestNx = nx;
      bestNy = ny;
    }
  }

  if (best < Infinity) {
    out.nx = bestNx;
    out.ny = bestNy;
  }
  return best;
}

function firstWallHit(walls, x, y, dx, dy, maxDist, radius) {
  let best = maxDist;
  let nx = 0;
  let ny = 0;
  let hitWall = null;
  const candidate = { nx: 0, ny: 0 };
  for (let i = 0; i < walls.length; i++) {
    const wall = walls[i];
    const distance = rayWallDistance(x, y, dx, dy, wall, radius, best, candidate);
    if (distance < best) {
      best = distance;
      nx = candidate.nx;
      ny = candidate.ny;
      hitWall = wall;
    }
  }
  return hitWall ? { dist: best, nx, ny, wall: hitWall } : null;
}

function barrelWallDistance(walls, x, y, dx, dy, length) {
  let best = Infinity;
  for (let i = 0; i < walls.length; i++) {
    const wall = walls[i];
    if (wall.orientation === 'horizontal') {
      if (Math.abs(dy) < EPS) continue;
      const t = (wall.y1 - y) / dy;
      if (t < 0 || t > length || t >= best) continue;
      const hitX = x + dx * t;
      if (hitX >= Math.min(wall.x1, wall.x2) && hitX <= Math.max(wall.x1, wall.x2)) best = t;
    } else {
      if (Math.abs(dx) < EPS) continue;
      const t = (wall.x1 - x) / dx;
      if (t < 0 || t > length || t >= best) continue;
      const hitY = y + dy * t;
      if (hitY >= Math.min(wall.y1, wall.y2) && hitY <= Math.max(wall.y1, wall.y2)) best = t;
    }
  }
  return best;
}

function traceTrajectory(walls, x, y, angle, speed, horizon, ownerId, age = 0, bounces = 0, maxBounces = 5) {
  const segments = [];
  let px = x;
  let py = y;
  let dx = Math.cos(angle);
  let dy = Math.sin(angle);
  let elapsed = 0;
  let bounceCount = bounces;

  for (let part = 0; part <= maxBounces && elapsed < horizon; part++) {
    const remaining = (horizon - elapsed) * speed;
    const hit = firstWallHit(walls, px, py, dx, dy, remaining, 8.5);
    const distance = hit ? hit.dist : remaining;
    const duration = distance / speed;
    segments.push({
      x: px,
      y: py,
      vx: dx * speed,
      vy: dy * speed,
      t0: elapsed,
      t1: elapsed + duration,
      bounces: bounceCount,
    });
    elapsed += duration;
    if (!hit || distance >= remaining - EPS) break;

    px += dx * hit.dist + hit.nx * 0.22;
    py += dy * hit.dist + hit.ny * 0.22;
    const dot = dx * hit.nx + dy * hit.ny;
    dx -= 2 * dot * hit.nx;
    dy -= 2 * dot * hit.ny;
    const length = Math.hypot(dx, dy) || 1;
    dx /= length;
    dy /= length;
    bounceCount++;
  }

  return { segments, ownerId, age };
}

function trajectoryHit(trajectory, target, targetVx, targetVy, radius, selfId, maxTime, out, turnRate = 0) {
  let best = Infinity;
  let bestVx = 0;
  let bestVy = 0;
  const radiusSq = radius * radius;

  for (let i = 0; i < trajectory.segments.length; i++) {
    const segment = trajectory.segments[i];
    if (segment.t0 >= best || segment.t0 >= maxTime) break;
    const end = Math.min(segment.t1, maxTime);
    if (end <= segment.t0) continue;

    let start = segment.t0;
    if (trajectory.ownerId === selfId && segment.bounces === 0) {
      start = Math.max(start, 0.16 - trajectory.age);
      if (start >= end) continue;
    }

    const localStart = start - segment.t0;
    let baseX = target.x;
    let baseY = target.y;
    let motionVx = targetVx;
    let motionVy = targetVy;
    if (Math.abs(turnRate) >= 0.08) {
      const duration = end - segment.t0;
      const p0 = predictMotion(target, turnRate, segment.t0);
      const p1 = predictMotion(target, turnRate, end);
      motionVx = (p1.x - p0.x) / duration;
      motionVy = (p1.y - p0.y) / duration;
      baseX = p0.x - motionVx * segment.t0;
      baseY = p0.y - motionVy * segment.t0;
    }
    const rx = segment.x + segment.vx * localStart - baseX - motionVx * start;
    const ry = segment.y + segment.vy * localStart - baseY - motionVy * start;
    const rvx = segment.vx - motionVx;
    const rvy = segment.vy - motionVy;
    const a = rvx * rvx + rvy * rvy;
    const b = 2 * (rx * rvx + ry * rvy);
    const c = rx * rx + ry * ry - radiusSq;
    let localHit = Infinity;

    if (c <= 0) {
      localHit = 0;
    } else if (a > EPS) {
      const discriminant = b * b - 4 * a * c;
      if (discriminant >= 0) {
        const root = (-b - Math.sqrt(discriminant)) / (2 * a);
        if (root >= 0) localHit = root;
      }
    } else if (b < -EPS) {
      const root = -c / b;
      if (root >= 0) localHit = root;
    }

    const hitTime = start + localHit;
    if (hitTime >= start && hitTime <= end && hitTime < best) {
      best = hitTime;
      bestVx = segment.vx;
      bestVy = segment.vy;
    }
  }

  if (out && best < Infinity) {
    out.time = best;
    out.vx = bestVx;
    out.vy = bestVy;
  }
  return best;
}

function trajectoryDistanceSqAt(trajectory, time, x, y, selfId) {
  for (let i = 0; i < trajectory.segments.length; i++) {
    const segment = trajectory.segments[i];
    if (time < segment.t0) return Infinity;
    if (time > segment.t1) continue;
    if (trajectory.ownerId === selfId && segment.bounces === 0 && trajectory.age + time < 0.16) {
      return Infinity;
    }
    const local = time - segment.t0;
    const dx = segment.x + segment.vx * local - x;
    const dy = segment.y + segment.vy * local - y;
    return dx * dx + dy * dy;
  }
  return Infinity;
}

function interceptTime(x, y, enemy, speed) {
  const rx = enemy.x - x;
  const ry = enemy.y - y;
  const a = enemy.vx * enemy.vx + enemy.vy * enemy.vy - speed * speed;
  const b = 2 * (rx * enemy.vx + ry * enemy.vy);
  const c = rx * rx + ry * ry;
  if (a * a < EPS) {
    if (Math.abs(b) < EPS) return Infinity;
    const t = -c / b;
    return t > 0.015 ? t : Infinity;
  }
  const discriminant = b * b - 4 * a * c;
  if (discriminant < 0) return Infinity;
  const root = Math.sqrt(discriminant);
  const t1 = (-b - root) / (2 * a);
  const t2 = (-b + root) / (2 * a);
  let best = Infinity;
  if (t1 > 0.015) best = t1;
  if (t2 > 0.015 && t2 < best) best = t2;
  return best;
}

function predictMotion(entity, turnRate, time) {
  if (Math.abs(turnRate) < 0.08) {
    return { x: entity.x + entity.vx * time, y: entity.y + entity.vy * time };
  }
  const speed = Math.hypot(entity.vx, entity.vy);
  if (speed < 1) return { x: entity.x, y: entity.y };
  const futureAngle = entity.angle + turnRate * time;
  return {
    x: entity.x + speed / turnRate * (Math.sin(futureAngle) - Math.sin(entity.angle)),
    y: entity.y + speed / turnRate * (Math.cos(entity.angle) - Math.cos(futureAngle)),
  };
}

export default {
  id: 'Kimi-K3.1-Pro',
  name: 'Kimi K3.1 Pro',
  color: '#059669',

  init(arena) {
    this.arenaInfo = arena;
    this.walls = arena.walls;
    this.cols = arena.cols;
    this.rows = arena.rows;
    this.cellSize = arena.cellSize;
    this.cellCount = arena.cols * arena.rows;
    this.centers = new Array(this.cellCount);
    this.graph = new Array(this.cellCount);
    this.wallBuckets = new Array(this.cellCount);
    this.wallMeta = new Array(arena.walls.length);
    this.enemyTracks = new Map();
    this.path = [];
    this.pathStart = -1;
    this.pathGoal = -1;
    this.bankSolution = null;
    this.bankTick = -100;
    this.safeGoal = -1;
    this.safeGoalTick = -100;
    this.lastX = 0;
    this.lastY = 0;
    this.lastThrottle = 0;
    this.stuckFrames = 0;
    this.unstickUntil = -1;
    this.unstickTurn = 1;

    for (let r = 0; r < this.rows; r++) {
      for (let c = 0; c < this.cols; c++) {
        const index = r * this.cols + c;
        this.centers[index] = { x: (c + 0.5) * this.cellSize, y: (r + 0.5) * this.cellSize };
        this.wallBuckets[index] = [];
      }
    }

    for (let i = 0; i < arena.walls.length; i++) {
      const wall = arena.walls[i];
      this.wallMeta[i] = {
        wall,
        x: (wall.x1 + wall.x2) * 0.5,
        y: (wall.y1 + wall.y2) * 0.5,
      };
      const padding = 52;
      const minC = clamp(Math.floor((Math.min(wall.x1, wall.x2) - padding) / this.cellSize), 0, this.cols - 1);
      const maxC = clamp(Math.floor((Math.max(wall.x1, wall.x2) + padding) / this.cellSize), 0, this.cols - 1);
      const minR = clamp(Math.floor((Math.min(wall.y1, wall.y2) - padding) / this.cellSize), 0, this.rows - 1);
      const maxR = clamp(Math.floor((Math.max(wall.y1, wall.y2) + padding) / this.cellSize), 0, this.rows - 1);
      for (let r = minR; r <= maxR; r++) {
        for (let c = minC; c <= maxC; c++) this.wallBuckets[r * this.cols + c].push(wall);
      }
    }

    for (let r = 0; r < this.rows; r++) {
      for (let c = 0; c < this.cols; c++) {
        const index = r * this.cols + c;
        const neighbors = [];
        if (this.wallClearance(this.centers[index].x, this.centers[index].y) > 20) {
          if (c + 1 < this.cols) this.addGraphEdge(index, index + 1, neighbors);
          if (r + 1 < this.rows) this.addGraphEdge(index, index + this.cols, neighbors);
          if (c > 0 && this.graph[index - 1].includes(index)) neighbors.push(index - 1);
          if (r > 0 && this.graph[index - this.cols].includes(index)) neighbors.push(index - this.cols);
        }
        this.graph[index] = neighbors;
      }
    }
  },

  addGraphEdge(from, to, neighbors) {
    const a = this.centers[from];
    const b = this.centers[to];
    if (this.wallClearance(b.x, b.y) <= 20) return;
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const distance = Math.hypot(dx, dy);
    const hit = firstWallHit(this.walls, a.x, a.y, dx / distance, dy / distance, distance, 19);
    if (!hit || hit.dist >= distance - 1) {
      neighbors.push(to);
      if (!this.graph[to]) this.graph[to] = [];
      this.graph[to].push(from);
    }
  },

  cellAt(x, y) {
    const c = clamp(Math.floor(x / this.cellSize), 0, this.cols - 1);
    const r = clamp(Math.floor(y / this.cellSize), 0, this.rows - 1);
    return r * this.cols + c;
  },

  wallClearance(x, y) {
    const bucket = this.wallBuckets[this.cellAt(x, y)];
    let best = Infinity;
    for (let i = 0; i < bucket.length; i++) {
      const distanceSq = pointSegmentDistanceSq(x, y, bucket[i]);
      if (distanceSq < best) best = distanceSq;
    }
    return Math.sqrt(best);
  },

  tankLineClear(x1, y1, x2, y2) {
    const dx = x2 - x1;
    const dy = y2 - y1;
    const distance = Math.hypot(dx, dy);
    if (distance < 1) return true;
    const hit = firstWallHit(this.walls, x1, y1, dx / distance, dy / distance, distance, 19);
    return !hit || hit.dist >= distance - 1;
  },

  buildPath(start, goal) {
    const previous = new Int16Array(this.cellCount);
    previous.fill(-2);
    const queue = new Int16Array(this.cellCount);
    let head = 0;
    let tail = 0;
    queue[tail++] = start;
    previous[start] = -1;

    while (head < tail && previous[goal] === -2) {
      const current = queue[head++];
      const neighbors = this.graph[current];
      for (let i = 0; i < neighbors.length; i++) {
        const next = neighbors[i];
        if (previous[next] !== -2) continue;
        previous[next] = current;
        queue[tail++] = next;
      }
    }

    const result = [];
    if (previous[goal] === -2) return result;
    let current = goal;
    while (current !== start && current >= 0) {
      result.push(this.centers[current]);
      current = previous[current];
    }
    result.reverse();
    return result;
  },

  navigationPoint(me, goalX, goalY) {
    const start = this.cellAt(me.x, me.y);
    const goal = this.cellAt(goalX, goalY);
    if (start === goal && this.tankLineClear(me.x, me.y, goalX, goalY)) return { x: goalX, y: goalY };
    if (start !== this.pathStart || goal !== this.pathGoal || this.path.length === 0) {
      this.path = this.buildPath(start, goal);
      this.pathStart = start;
      this.pathGoal = goal;
    }
    while (this.path.length > 1) {
      const next = this.path[0];
      const after = this.path[1];
      const near = Math.hypot(next.x - me.x, next.y - me.y) < 18;
      if (near || this.tankLineClear(me.x, me.y, after.x, after.y)) this.path.shift();
      else break;
    }
    if (this.path.length) return this.path[0];
    return { x: goalX, y: goalY };
  },

  driveToward(state, point, speedScale = 1) {
    const me = state.me;
    const desired = Math.atan2(point.y - me.y, point.x - me.x);
    let diff = normAngle(desired - me.angle);
    let direction = 1;
    if (Math.abs(diff) > Math.PI * 0.5) {
      direction = -1;
      diff = normAngle(desired + Math.PI - me.angle);
    }
    const maxStep = state.constants.MAX_TURN_SPEED * state.dt;
    const turn = clamp(diff / maxStep, -1, 1);
    const alignment = Math.abs(diff);
    let magnitude = alignment > 1.15 ? 0.12 : alignment > 0.55 ? 0.48 : 1;
    const distance = Math.hypot(point.x - me.x, point.y - me.y);
    if (distance < 32) magnitude *= 0.45;
    let throttle = direction * magnitude * speedScale;
    const travelAngle = direction > 0 ? me.angle : me.angle + Math.PI;
    const probe = 28 + Math.abs(throttle) * 20;
    if (this.wallClearance(me.x + Math.cos(travelAngle) * probe, me.y + Math.sin(travelAngle) * probe) < 20) {
      throttle *= alignment > 0.5 ? 0.15 : -0.35;
    }
    return { throttle: clamp(throttle, -1, 1), turn, fire: false };
  },

  buildTrajectories(state) {
    const me = state.me;
    const horizon = 1.25;
    const candidates = [];
    for (let i = 0; i < state.bullets.length; i++) {
      const bullet = state.bullets[i];
      const speed = Math.hypot(bullet.vx, bullet.vy);
      if (speed < 1) continue;
      const dx = bullet.x - me.x;
      const dy = bullet.y - me.y;
      const reach = speed * horizon + 48;
      const distanceSq = dx * dx + dy * dy;
      if (distanceSq <= reach * reach) candidates.push({ bullet, distanceSq, speed });
    }
    candidates.sort((a, b) => a.distanceSq - b.distanceSq);
    const trajectories = [];
    const count = Math.min(24, candidates.length);
    for (let i = 0; i < count; i++) {
      const item = candidates[i];
      const bullet = item.bullet;
      trajectories.push(traceTrajectory(
        this.walls,
        bullet.x,
        bullet.y,
        Math.atan2(bullet.vy, bullet.vx),
        item.speed,
        Math.min(horizon, bullet.ttlRemaining),
        bullet.ownerId,
        bullet.age,
        bullet.bounces,
        Math.min(5, Math.max(0, bullet.maxBounces - bullet.bounces))
      ));
    }
    return trajectories;
  },

  evade(state, trajectories, danger) {
    const me = state.me;
    const constants = state.constants;
    let bestScore = -Infinity;
    let best = DODGE_CANDIDATES[DODGE_CANDIDATES.length - 1];
    const dangerSpeed = Math.hypot(danger.vx, danger.vy) || 1;
    const perpX = -danger.vy / dangerSpeed;
    const perpY = danger.vx / dangerSpeed;
    const center = state.arena.shrinkCenter;

    for (let i = 0; i < DODGE_CANDIDATES.length; i++) {
      const candidate = DODGE_CANDIDATES[i];
      const throttle = candidate[0];
      const turn = candidate[1];
      const omega = turn * constants.MAX_TURN_SPEED;
      const speed = throttle >= 0
        ? throttle * constants.MAX_FORWARD_SPEED
        : throttle * constants.MAX_BACKWARD_SPEED;
      let score = i === DODGE_CANDIDATES.length - 1 ? -250 : 0;
      let minimumBulletDistance = Infinity;
      let dodgeProjection = 0;
      const probeTime = 0.3;
      const probeAngle = me.angle + omega * probeTime;
      let probeX;
      let probeY;
      if (Math.abs(omega) > EPS) {
        probeX = me.x + speed / omega * (Math.sin(probeAngle) - Math.sin(me.angle));
        probeY = me.y + speed / omega * (Math.cos(me.angle) - Math.cos(probeAngle));
      } else {
        probeX = me.x + Math.cos(me.angle) * speed * probeTime;
        probeY = me.y + Math.sin(me.angle) * speed * probeTime;
      }
      const averageVx = (probeX - me.x) / probeTime;
      const averageVy = (probeY - me.y) / probeTime;
      for (let k = 0; k < trajectories.length; k++) {
        const hit = trajectoryHit(trajectories[k], me, averageVx, averageVy, 23.5, me.id, 1.08);
        if (hit < Infinity) score -= 32000 / (hit + 0.1);
      }

      for (let j = 0; j < DODGE_TIMES.length; j++) {
        const time = DODGE_TIMES[j];
        const angle = me.angle + omega * time;
        let x;
        let y;
        if (Math.abs(omega) > EPS) {
          x = me.x + speed / omega * (Math.sin(angle) - Math.sin(me.angle));
          y = me.y + speed / omega * (Math.cos(me.angle) - Math.cos(angle));
        } else {
          x = me.x + Math.cos(me.angle) * speed * time;
          y = me.y + Math.sin(me.angle) * speed * time;
        }

        const clearance = this.wallClearance(x, y);
        if (clearance < 19.5) score -= 6000 * (20.5 - clearance) / (time + 0.12);
        else if (clearance < 29) score -= (29 - clearance) * 32 / (time + 0.15);

        for (let k = 0; k < trajectories.length; k++) {
          const distanceSq = trajectoryDistanceSqAt(trajectories[k], time, x, y, me.id);
          if (distanceSq === Infinity) continue;
          const distance = Math.sqrt(distanceSq);
          if (distance < minimumBulletDistance) minimumBulletDistance = distance;
          if (distance < 23) score -= 24000 / (time + 0.08);
          else if (distance < 46) score -= (46 - distance) * 46 / (time + 0.12);
        }

        if (state.arena.shrinkActive) {
          const zoneDistance = Math.hypot(x - center.x, y - center.y);
          if (zoneDistance > state.arena.shrinkRadius - 8) score -= 1600 * (zoneDistance - state.arena.shrinkRadius + 9);
        }

        if (j === 4) {
          dodgeProjection = Math.abs((x - me.x) * perpX + (y - me.y) * perpY);
          for (let e = 0; e < state.enemies.length; e++) {
            const enemyDistance = Math.hypot(x - state.enemies[e].x, y - state.enemies[e].y);
            if (enemyDistance < 34) score -= (34 - enemyDistance) * 45;
          }
        }
      }

      score += dodgeProjection * 1.7;
      score += Math.min(minimumBulletDistance, 60) * 1.2;
      if (me.outsideZone) {
        const speedTowardCenter = Math.cos(me.angle) * (center.x - me.x) + Math.sin(me.angle) * (center.y - me.y);
        score += Math.sign(speedTowardCenter) * throttle * 35;
      }
      if (score > bestScore) {
        bestScore = score;
        best = candidate;
      }
    }

    return { throttle: best[0], turn: best[1], fire: false };
  },

  chooseSafeGoal(state) {
    const me = state.me;
    const current = this.cellAt(me.x, me.y);
    if (this.safeGoal >= 0 && state.tick - this.safeGoalTick < 45) {
      return this.centers[this.safeGoal];
    }

    const center = state.arena.shrinkCenter;
    const centerWeight = state.time > 20 ? 1.05 : 0.22;
    let bestIndex = current;
    let bestScore = -Infinity;
    for (let index = 0; index < this.cellCount; index++) {
      const point = this.centers[index];
      if (this.wallClearance(point.x, point.y) < 21) continue;
      if (index !== current && this.graph[index].length === 0) continue;
      let minimumEnemyDistance = Infinity;
      let visibleEnemies = 0;
      for (let i = 0; i < state.enemies.length; i++) {
        const enemy = state.enemies[i];
        const dx = enemy.x - point.x;
        const dy = enemy.y - point.y;
        const distance = Math.hypot(dx, dy);
        if (distance < minimumEnemyDistance) minimumEnemyDistance = distance;
        if (distance > 1 && distance < 620) {
          const hit = firstWallHit(this.walls, point.x, point.y, dx / distance, dy / distance, distance, 8.5);
          if (!hit || hit.dist >= distance - 16) visibleEnemies++;
        }
      }

      let score = Math.min(minimumEnemyDistance, 520) * 1.3 - visibleEnemies * 150;
      score -= Math.hypot(point.x - center.x, point.y - center.y) * centerWeight;
      score -= Math.hypot(point.x - me.x, point.y - me.y) * 0.12;
      if (index === current) score += 25;
      for (let i = 0; i < state.bullets.length; i++) {
        const bullet = state.bullets[i];
        const distance = Math.hypot(bullet.x - point.x, bullet.y - point.y);
        if (distance < 85) score -= (85 - distance) * 4;
      }
      if (score > bestScore) {
        bestScore = score;
        bestIndex = index;
      }
    }

    this.safeGoal = bestIndex;
    this.safeGoalTick = state.tick;
    return this.centers[bestIndex];
  },

  updateEnemyTracks(state) {
    for (let i = 0; i < state.enemies.length; i++) {
      const enemy = state.enemies[i];
      const previous = this.enemyTracks.get(enemy.id);
      if (!previous) {
        this.enemyTracks.set(enemy.id, { angle: enemy.angle, turnRate: 0 });
        continue;
      }
      const measured = clamp(normAngle(enemy.angle - previous.angle) / state.dt, -3.2, 3.2);
      const turnRate = Math.hypot(enemy.vx, enemy.vy) < 8 ? 0 : previous.turnRate * 0.55 + measured * 0.45;
      previous.angle = enemy.angle;
      previous.turnRate = turnRate;
    }
  },

  directSolution(state, enemy) {
    const me = state.me;
    const speed = state.constants.BULLET_SPEED;
    const turnRate = this.enemyTracks.get(enemy.id)?.turnRate || 0;
    let angle = Math.atan2(enemy.y - me.y, enemy.x - me.x);
    let time = Infinity;
    let muzzleX = me.x;
    let muzzleY = me.y;
    let targetX = enemy.x;
    let targetY = enemy.y;

    for (let i = 0; i < 3; i++) {
      muzzleX = me.x + Math.cos(angle) * state.constants.BARREL_LEN;
      muzzleY = me.y + Math.sin(angle) * state.constants.BARREL_LEN;
      time = interceptTime(muzzleX, muzzleY, enemy, speed);
      if (time === Infinity || time > 2.25) return null;
      const predicted = predictMotion(enemy, turnRate, time);
      targetX = predicted.x;
      targetY = predicted.y;
      angle = Math.atan2(targetY - muzzleY, targetX - muzzleX);
    }

    muzzleX = me.x + Math.cos(angle) * state.constants.BARREL_LEN;
    muzzleY = me.y + Math.sin(angle) * state.constants.BARREL_LEN;
    const dx = targetX - muzzleX;
    const dy = targetY - muzzleY;
    const distance = Math.hypot(dx, dy);
    const hit = firstWallHit(this.walls, muzzleX, muzzleY, dx / distance, dy / distance, distance, 8.5);
    if (hit && hit.dist < distance - 13) return null;
    return {
      angle,
      time,
      distance,
      range: Math.hypot(enemy.x - me.x, enemy.y - me.y),
      targetId: enemy.id,
      bank: false,
    };
  },

  bankOnWall(state, enemy, wall) {
    const me = state.me;
    const horizontal = wall.orientation === 'horizontal';
    const wallOffset = horizontal ? wall.y1 : wall.x1;
    const shooterX = horizontal ? me.x : me.y;
    const shooterY = (horizontal ? me.y : me.x) - wallOffset;
    const minX = horizontal ? Math.min(wall.x1, wall.x2) : Math.min(wall.y1, wall.y2);
    const maxX = horizontal ? Math.max(wall.x1, wall.x2) : Math.max(wall.y1, wall.y2);
    const side = shooterY < 0 ? -1 : 1;
    const plane = side * 8.5;
    const speed = state.constants.BULLET_SPEED;
    const turnRate = this.enemyTracks.get(enemy.id)?.turnRate || 0;
    let time = Math.hypot(enemy.x - me.x, enemy.y - me.y) * 1.45 / speed;
    let angle = 0;
    let muzzleX = 0;
    let muzzleY = 0;
    let hitX = 0;
    let distance1 = 0;
    let distance2 = 0;

    for (let iteration = 0; iteration < 3; iteration++) {
      const predicted = predictMotion(enemy, turnRate, time);
      const targetX = horizontal ? predicted.x : predicted.y;
      const targetY = (horizontal ? predicted.y : predicted.x) - wallOffset;
      if ((shooterY - plane) * (targetY - plane) <= 0) return null;
      const mirrorY = 2 * plane - targetY;
      angle = Math.atan2(mirrorY - shooterY, targetX - shooterX);
      for (let pass = 0; pass < 2; pass++) {
        muzzleX = shooterX + Math.cos(angle) * state.constants.BARREL_LEN;
        muzzleY = shooterY + Math.sin(angle) * state.constants.BARREL_LEN;
        angle = Math.atan2(mirrorY - muzzleY, targetX - muzzleX);
      }
      muzzleX = shooterX + Math.cos(angle) * state.constants.BARREL_LEN;
      muzzleY = shooterY + Math.sin(angle) * state.constants.BARREL_LEN;
      const denominator = mirrorY - muzzleY;
      if (Math.abs(denominator) < EPS) return null;
      const ratio = (plane - muzzleY) / denominator;
      if (ratio <= 0) return null;
      hitX = muzzleX + (targetX - muzzleX) * ratio;
      if (hitX < minX + 5 || hitX > maxX - 5) return null;
      distance1 = Math.hypot(hitX - muzzleX, plane - muzzleY);
      distance2 = Math.hypot(targetX - hitX, targetY - plane);
      if (distance1 < 2 || distance2 < 2) return null;
      time = (distance1 + distance2) / speed;
    }

    if (time > 2.2) return null;
    const worldMuzzleX = horizontal ? muzzleX : muzzleY + wallOffset;
    const worldMuzzleY = horizontal ? muzzleY + wallOffset : muzzleX;
    const worldHitX = horizontal ? hitX : plane + wallOffset;
    const worldHitY = horizontal ? plane + wallOffset : hitX;
    const worldAngle = horizontal ? angle : Math.atan2(Math.cos(angle), Math.sin(angle));
    const incomingX = Math.cos(worldAngle);
    const incomingY = Math.sin(worldAngle);
    const firstHit = firstWallHit(
      this.walls, worldMuzzleX, worldMuzzleY, incomingX, incomingY, distance1, 8.5
    );
    if (firstHit && firstHit.dist < distance1 - 2) return null;

    const outgoingX = horizontal ? Math.cos(angle) : -Math.sin(angle);
    const outgoingY = horizontal ? -Math.sin(angle) : Math.cos(angle);
    const secondHit = firstWallHit(
      this.walls,
      worldHitX + outgoingX * 0.3,
      worldHitY + outgoingY * 0.3,
      outgoingX,
      outgoingY,
      distance2,
      8.5
    );
    if (secondHit && secondHit.dist < distance2 - 13) return null;

    return {
      angle: worldAngle,
      time,
      distance: distance1 + distance2,
      range: Math.hypot(enemy.x - me.x, enemy.y - me.y),
      targetId: enemy.id,
      bank: true,
    };
  },

  findBankSolution(state) {
    const me = state.me;
    let target = state.enemies[0];
    let targetDistance = Infinity;
    for (let i = 0; i < state.enemies.length; i++) {
      const enemy = state.enemies[i];
      const distance = Math.hypot(enemy.x - me.x, enemy.y - me.y);
      if (distance < targetDistance) {
        targetDistance = distance;
        target = enemy;
      }
    }
    if (!target) return null;

    const candidates = [];
    for (let i = 0; i < this.wallMeta.length; i++) {
      const meta = this.wallMeta[i];
      const shooterDistance = pointSegmentDistanceSq(me.x, me.y, meta.wall);
      if (shooterDistance > 460 * 460) continue;
      const enemyDistance = pointSegmentDistanceSq(target.x, target.y, meta.wall);
      candidates.push({ wall: meta.wall, score: shooterDistance + enemyDistance * 0.22 });
    }
    candidates.sort((a, b) => a.score - b.score);
    const count = Math.min(12, candidates.length);
    let best = null;
    for (let i = 0; i < count; i++) {
      const solution = this.bankOnWall(state, target, candidates[i].wall);
      if (solution && (!best || solution.time < best.time)) best = solution;
    }
    return best;
  },

  validateShot(state, angle, command, requireHit = true) {
    const me = state.me;
    const constants = state.constants;
    const dx = Math.cos(angle);
    const dy = Math.sin(angle);
    if (barrelWallDistance(this.walls, me.x, me.y, dx, dy, constants.BARREL_LEN + 3) < Infinity) {
      return false;
    }

    const muzzleX = me.x + dx * constants.BARREL_LEN;
    const muzzleY = me.y + dy * constants.BARREL_LEN;
    if (this.wallClearance(muzzleX, muzzleY) < 10.5) return false;

    const trajectory = traceTrajectory(
      this.walls,
      muzzleX,
      muzzleY,
      angle,
      constants.BULLET_SPEED,
      2.15,
      me.id,
      0,
      0,
      6
    );
    const speed = command.throttle >= 0
      ? command.throttle * constants.MAX_FORWARD_SPEED
      : command.throttle * constants.MAX_BACKWARD_SPEED;
    const selfHit = trajectoryHit(
      trajectory,
      me,
      dx * speed,
      dy * speed,
      30,
      me.id,
      2.08
    );
    let enemyHit = Infinity;
    let enemyHitSpeed = Infinity;
    for (let i = 0; i < state.enemies.length; i++) {
      const enemy = state.enemies[i];
      const turnRate = this.enemyTracks.get(enemy.id)?.turnRate || 0;
      const hit = trajectoryHit(trajectory, enemy, enemy.vx, enemy.vy, 21, me.id, 2.1, undefined, turnRate);
      if (hit < enemyHit) {
        enemyHit = hit;
        enemyHitSpeed = Math.hypot(enemy.vx, enemy.vy);
      }
    }
    if (
      selfHit < Infinity
      && !(enemyHit < selfHit && enemyHitSpeed < 8)
    ) return false;
    return !requireHit || enemyHit < 2.08;
  },

  update(state) {
    const me = state.me;
    if (!me.alive) return { throttle: 0, turn: 0, fire: false };
    if (!this.walls) this.init({ ...state.arena, walls: state.walls, constants: state.constants });
    this.updateEnemyTracks(state);

    const trajectories = this.buildTrajectories(state);
    let danger = null;
    let earliestDanger = Infinity;
    const dangerOut = { time: 0, vx: 0, vy: 0 };
    const movingDangerOut = { time: 0, vx: 0, vy: 0 };
    for (let i = 0; i < trajectories.length; i++) {
      const hit = trajectoryHit(trajectories[i], me, 0, 0, 42, me.id, 1.2, dangerOut);
      if (hit < earliestDanger) {
        earliestDanger = hit;
        danger = { time: hit, vx: dangerOut.vx, vy: dangerOut.vy };
      }
      const movingHit = trajectoryHit(
        trajectories[i], me, me.vx, me.vy, 34, me.id, 1.16, movingDangerOut
      );
      if (movingHit < earliestDanger) {
        earliestDanger = movingHit;
        danger = { time: movingHit, vx: movingDangerOut.vx, vy: movingDangerOut.vy };
      }
    }
    if (danger) {
      const command = this.evade(state, trajectories, danger);
      if (me.cooldown <= state.dt + EPS && me.activeBullets < Math.min(3, me.maxBullets)) {
        const nextAngle = me.angle + command.turn * state.constants.MAX_TURN_SPEED * state.dt;
        command.fire = this.validateShot(state, nextAngle, command);
      }
      this.lastThrottle = command.throttle;
      return command;
    }

    const center = state.arena.shrinkCenter;
    const centerDistance = Math.hypot(me.x - center.x, me.y - center.y);
    const zoneUrgent = me.outsideZone
      || (state.arena.shrinkActive && centerDistance > state.arena.shrinkRadius - 60)
      || (!state.arena.shrinkActive && state.time > 31 && centerDistance > Math.min(state.arena.width, state.arena.height) * 0.34);

    const moved = Math.hypot(me.x - this.lastX, me.y - this.lastY);
    if (Math.abs(this.lastThrottle) > 0.25 && moved < 0.18 && state.tick > 8) this.stuckFrames++;
    else this.stuckFrames = Math.max(0, this.stuckFrames - 2);
    this.lastX = me.x;
    this.lastY = me.y;
    if (this.stuckFrames > 18) {
      this.unstickUntil = state.tick + 24;
      this.unstickTurn = (Math.floor(state.tick / 30) & 1) ? 1 : -1;
      this.stuckFrames = 0;
      this.pathStart = -1;
    }

    let command;
    if (state.tick < this.unstickUntil) {
      command = { throttle: -0.85, turn: this.unstickTurn, fire: false };
    } else if (zoneUrgent || !state.enemies.length) {
      const point = this.navigationPoint(me, center.x, center.y);
      command = this.driveToward(state, point, state.enemies.length ? 1 : 0.45);
    } else {
      let solution = null;
      for (let i = 0; i < state.enemies.length; i++) {
        const candidate = this.directSolution(state, state.enemies[i]);
        if (candidate && (!solution || candidate.time < solution.time)) solution = candidate;
      }

      if (!solution) {
        if (state.tick - this.bankTick >= 5 || !this.bankSolution) {
          this.bankSolution = this.findBankSolution(state);
          this.bankTick = state.tick;
        }
        if (this.bankSolution && state.tick - this.bankTick <= 12) solution = this.bankSolution;
      }

      if (solution && !solution.bank && solution.range > 150) {
        const approachDistance = Math.min(54, solution.range * 0.3);
        const approachClear = this.tankLineClear(
          me.x,
          me.y,
          me.x + Math.cos(solution.angle) * approachDistance,
          me.y + Math.sin(solution.angle) * approachDistance
        );
        if (solution.time > 1.8 || (!approachClear && solution.time > 0.85)) solution = null;
      }
      if (solution && state.enemies.length > 2 && me.cooldown > 0.08 && solution.range > 180) {
        solution = null;
      }

      if (solution) {
        const maxStep = state.constants.MAX_TURN_SPEED * state.dt;
        const diff = normAngle(solution.angle - me.angle);
        const turn = clamp(diff / maxStep, -1, 1);
        let throttle = 0;
        if (!solution.bank) {
          if (state.enemies.length <= 2) {
            if (solution.range < 76) throttle = -0.65;
            else if (solution.range > 150) throttle = 0.86;
            else throttle = 0.35;
          } else {
            if (solution.range < 88) throttle = -0.58;
            else if (solution.range > 240) throttle = 0.52;
          }
        }
        const direction = throttle >= 0 ? me.angle : me.angle + Math.PI;
        if (throttle && this.wallClearance(
          me.x + Math.cos(direction) * 34,
          me.y + Math.sin(direction) * 34
        ) < 21) throttle = 0;
        command = { throttle, turn, fire: false };
        const nextAngle = me.angle + turn * maxStep;
        const tolerance = clamp(Math.atan2(17, Math.max(30, solution.distance)), 0.024, 0.085);
        if (
          me.cooldown <= state.dt + EPS
          && me.activeBullets < Math.min(4, me.maxBullets)
          && solution.time <= (solution.bank ? 1.65 : 1.8)
          && Math.abs(normAngle(solution.angle - nextAngle)) <= tolerance
        ) {
          command.fire = this.validateShot(state, nextAngle, command, solution.bank);
        }
      } else {
        let point;
        let speedScale;
        if (state.enemies.length > 2 && this.arenaInfo.mapType === 'maze') {
          const safeGoal = this.chooseSafeGoal(state);
          point = this.navigationPoint(me, safeGoal.x, safeGoal.y);
          speedScale = 0.78;
        } else {
          let target = state.enemies[0];
          let bestDistance = Infinity;
          for (let i = 0; i < state.enemies.length; i++) {
            const enemy = state.enemies[i];
            const distance = Math.hypot(enemy.x - me.x, enemy.y - me.y);
            if (distance < bestDistance) {
              bestDistance = distance;
              target = enemy;
            }
          }
          point = this.navigationPoint(me, target.x, target.y);
          speedScale = bestDistance < 105 ? 0.35 : 0.9;
        }
        command = this.driveToward(state, point, speedScale);
      }
    }

    this.lastThrottle = command.throttle;
    return command;
  },
};
