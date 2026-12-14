// 极简反弹坦克竞技场 —— 确定性物理引擎（前后端同构，零外部依赖）

export const GAME_CONSTANTS = Object.freeze({
  DT: 1 / 60,
  TANK_RADIUS: 15,
  BARREL_LEN: 22,
  MAX_FORWARD_SPEED: 155,
  MAX_BACKWARD_SPEED: 105,
  MAX_TURN_SPEED: 3.2,
  BULLET_RADIUS: 4.5,
  BULLET_SPEED: 290,
  MAX_BULLETS_PER_TANK: 5,
  FIRE_COOLDOWN: 0.25,
  BULLET_TTL: 7.0,
  MAX_BOUNCES: 12,
  SELF_HIT_GRACE: 0.16,
  WALL_HALF_THICKNESS: 4,
  SHRINK_START_TIME: 35,
  MAX_MATCH_TIME: 90,
  OUTSIDE_GRACE_TIME: 1.5,
  MIN_SHRINK_RADIUS: 45,
});

// 确定性伪随机数生成器（Mulberry32）
export function createRng(seed = Date.now()) {
  let state = (Number(seed) >>> 0) || 1;
  return function nextRandom() {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function clamp(value, min, max) {
  if (!Number.isFinite(value)) return 0;
  return Math.max(min, Math.min(max, value));
}

export function normalizeAngle(angle) {
  let a = angle;
  while (a > Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return a;
}

function getGridDimensions(entrantCount, sizeMode = 'auto') {
  if (sizeMode === 'small') return { cols: 7, rows: 5, cellSize: 110 };
  if (sizeMode === 'medium') return { cols: 9, rows: 6, cellSize: 100 };
  if (sizeMode === 'large') return { cols: 11, rows: 7, cellSize: 95 };

  // auto 根据参战人数自适应地图尺寸
  if (entrantCount <= 4) return { cols: 7, rows: 5, cellSize: 110 };
  if (entrantCount <= 8) return { cols: 9, rows: 6, cellSize: 100 };
  return { cols: 11, rows: 7, cellSize: 95 };
}

// 点到线段最近点及法向量
function closestPointOnSegment(px, py, x1, y1, x2, y2) {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const lenSq = dx * dx + dy * dy;
  if (lenSq === 0) {
    return { cx: x1, cy: y1, distSq: (px - x1) ** 2 + (py - y1) ** 2 };
  }
  const t = Math.max(0, Math.min(1, ((px - x1) * dx + (py - y1) * dy) / lenSq));
  const cx = x1 + t * dx;
  const cy = y1 + t * dy;
  const distSq = (px - cx) ** 2 + (py - cy) ** 2;
  return { cx, cy, distSq };
}

// 2D 线段相交检测，返回交点及射线参数 t ∈ [0, 1]
function segmentIntersect(ax, ay, bx, by, cx, cy, dx, dy) {
  const rdx = bx - ax;
  const rdy = by - ay;
  const sdx = dx - cx;
  const sdy = dy - cy;
  const denom = rdx * sdy - rdy * sdx;
  if (Math.abs(denom) < 1e-9) return null;

  const qpx = cx - ax;
  const qpy = cy - ay;
  const t = (qpx * sdy - qpy * sdx) / denom;
  const u = (qpx * rdy - qpy * rdx) / denom;

  if (t >= 0 && t <= 1 && u >= 0 && u <= 1) {
    return { t, u, x: ax + t * rdx, y: ay + t * rdy };
  }
  return null;
}

// 生成随机迷宫或开阔掩体竞技场
export function generateArena({
  entrantCount = 10,
  mapType = 'maze',
  sizeMode = 'auto',
  seed = Date.now(),
} = {}) {
  const rng = createRng(seed);
  const { cols, rows, cellSize } = getGridDimensions(entrantCount, sizeMode);
  const width = cols * cellSize;
  const height = rows * cellSize;
  const walls = [];

  // 外边框墙（4 条完整边界）
  walls.push(
    { x1: 0, y1: 0, x2: width, y2: 0, orientation: 'horizontal', isBorder: true },
    { x1: 0, y1: height, x2: width, y2: height, orientation: 'horizontal', isBorder: true },
    { x1: 0, y1: 0, x2: 0, y2: height, orientation: 'vertical', isBorder: true },
    { x1: width, y1: 0, x2: width, y2: height, orientation: 'vertical', isBorder: true }
  );

  if (mapType === 'open') {
    // 开阔地图：对称放置少量战术掩体，便于远距离高弹道反弹对抗
    const marginX = Math.round(width * 0.22);
    const marginY = Math.round(height * 0.24);
    const blockW = Math.round(cellSize * 0.95);
    const blockH = Math.round(cellSize * 0.85);
    const cx = width / 2;
    const cy = height / 2;

    const obstacles = [
      { x1: marginX, y1: marginY, x2: marginX + blockW, y2: marginY, orientation: 'horizontal' },
      { x1: marginX, y1: marginY, x2: marginX, y2: marginY + blockH, orientation: 'vertical' },

      { x1: width - marginX - blockW, y1: marginY, x2: width - marginX, y2: marginY, orientation: 'horizontal' },
      { x1: width - marginX, y1: marginY, x2: width - marginX, y2: marginY + blockH, orientation: 'vertical' },

      { x1: marginX, y1: height - marginY, x2: marginX + blockW, y2: height - marginY, orientation: 'horizontal' },
      { x1: marginX, y1: height - marginY - blockH, x2: marginX, y2: height - marginY, orientation: 'vertical' },

      { x1: width - marginX - blockW, y1: height - marginY, x2: width - marginX, y2: height - marginY, orientation: 'horizontal' },
      { x1: width - marginX, y1: height - marginY - blockH, x2: width - marginX, y2: height - marginY, orientation: 'vertical' },

      // 中央十字短墙（带缺口）
      { x1: cx - cellSize * 0.55, y1: cy - cellSize * 0.45, x2: cx + cellSize * 0.55, y2: cy - cellSize * 0.45, orientation: 'horizontal' },
      { x1: cx - cellSize * 0.55, y1: cy + cellSize * 0.45, x2: cx + cellSize * 0.55, y2: cy + cellSize * 0.45, orientation: 'horizontal' },
    ];
    for (const seg of obstacles) {
      walls.push({ ...seg, isBorder: false });
    }
  } else {
    // 经典 Tank Trouble 风格迷宫：递归回溯生成完整迷宫，再拆掉约 32% 内部墙形成多条迂回/反弹走廊
    // hEdges[r][c]: 第 r 行下方水平墙 (r: 0..rows-2, c: 0..cols-1)
    // vEdges[r][c]: 第 c 列右侧垂直墙 (r: 0..rows-1, c: 0..cols-2)
    const hEdges = Array.from({ length: Math.max(0, rows - 1) }, () => Array(cols).fill(true));
    const vEdges = Array.from({ length: rows }, () => Array(Math.max(0, cols - 1)).fill(true));
    const visited = Array.from({ length: rows }, () => Array(cols).fill(false));

    const stack = [[Math.floor(rng() * rows), Math.floor(rng() * cols)]];
    visited[stack[0][0]][stack[0][1]] = true;

    while (stack.length > 0) {
      const [r, c] = stack[stack.length - 1];
      const neighbors = [];
      if (r > 0 && !visited[r - 1][c]) neighbors.push([r - 1, c, 'up']);
      if (r < rows - 1 && !visited[r + 1][c]) neighbors.push([r + 1, c, 'down']);
      if (c > 0 && !visited[r][c - 1]) neighbors.push([r, c - 1, 'left']);
      if (c < cols - 1 && !visited[r][c + 1]) neighbors.push([r, c + 1, 'right']);

      if (neighbors.length === 0) {
        stack.pop();
        continue;
      }

      const [nr, nc, dir] = neighbors[Math.floor(rng() * neighbors.length)];
      if (dir === 'up') hEdges[nr][nc] = false;
      else if (dir === 'down') hEdges[r][c] = false;
      else if (dir === 'left') vEdges[nr][nc] = false;
      else if (dir === 'right') vEdges[r][c] = false;

      visited[nr][nc] = true;
      stack.push([nr, nc]);
    }

    // 随机拆除 ~32% 的内部墙，避免死胡同过多且方便 8~10 辆坦克流畅混战
    for (let r = 0; r < rows - 1; r++) {
      for (let c = 0; c < cols; c++) {
        if (hEdges[r][c] && rng() < 0.32) hEdges[r][c] = false;
      }
    }
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols - 1; c++) {
        if (vEdges[r][c] && rng() < 0.32) vEdges[r][c] = false;
      }
    }

    // 合并共线连续的水平墙与垂直墙，避免墙体接缝处卡弹
    for (let r = 0; r < rows - 1; r++) {
      const y = (r + 1) * cellSize;
      let startCol = null;
      for (let c = 0; c <= cols; c++) {
        const hasWall = c < cols && hEdges[r][c];
        if (hasWall && startCol === null) {
          startCol = c;
        } else if (!hasWall && startCol !== null) {
          walls.push({
            x1: startCol * cellSize,
            y1: y,
            x2: c * cellSize,
            y2: y,
            orientation: 'horizontal',
            isBorder: false,
          });
          startCol = null;
        }
      }
    }

    for (let c = 0; c < cols - 1; c++) {
      const x = (c + 1) * cellSize;
      let startRow = null;
      for (let r = 0; r <= rows; r++) {
        const hasWall = r < rows && vEdges[r][c];
        if (hasWall && startRow === null) {
          startRow = r;
        } else if (!hasWall && startRow !== null) {
          walls.push({
            x1: x,
            y1: startRow * cellSize,
            x2: x,
            y2: r * cellSize,
            orientation: 'vertical',
            isBorder: false,
          });
          startRow = null;
        }
      }
    }
  }

  // 生成所有格子中心作为候选出生点，并用最远点采样确保出生尽量分散
  const candidates = [];
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      candidates.push({
        x: (c + 0.5) * cellSize,
        y: (r + 0.5) * cellSize,
      });
    }
  }

  // 洗牌候选格子
  for (let i = candidates.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [candidates[i], candidates[j]] = [candidates[j], candidates[i]];
  }

  const spawns = [];
  if (candidates.length > 0 && entrantCount > 0) {
    spawns.push({ ...candidates[0], angle: rng() * Math.PI * 2 });
    const used = new Set([0]);
    while (spawns.length < entrantCount && used.size < candidates.length) {
      let bestIdx = -1;
      let bestMinDist = -1;
      for (let i = 0; i < candidates.length; i++) {
        if (used.has(i)) continue;
        let minDist = Infinity;
        for (const s of spawns) {
          const d = (candidates[i].x - s.x) ** 2 + (candidates[i].y - s.y) ** 2;
          if (d < minDist) minDist = d;
        }
        if (minDist > bestMinDist) {
          bestMinDist = minDist;
          bestIdx = i;
        }
      }
      if (bestIdx === -1) break;
      used.add(bestIdx);
      spawns.push({ ...candidates[bestIdx], angle: rng() * Math.PI * 2 });
    }
  }

  return {
    width,
    height,
    cols,
    rows,
    cellSize,
    mapType,
    walls,
    spawns,
  };
}

// 计算单局积分（存活名次分 + 击杀分 - 自杀罚分）
export function getPlacementPoints(placement, totalEntrants) {
  if (totalEntrants <= 1) return 0;
  if (placement === 1) return 10;
  if (placement === 2) return 6;
  if (placement === 3) return 4;
  if (placement === 4) return 2;
  if (placement <= Math.ceil(totalEntrants / 2)) return 1;
  return 0;
}

export class TankArenaEngine {
  constructor(entrants, options = {}) {
    const seed = options.seed ?? Date.now();
    this.options = {
      mapType: options.mapType === 'open' ? 'open' : 'maze',
      sizeMode: options.sizeMode || 'auto',
      enableShrink: options.enableShrink !== false,
      maxBounces: Number.isFinite(options.maxBounces) ? options.maxBounces : GAME_CONSTANTS.MAX_BOUNCES,
      maxTime: Number.isFinite(options.maxTime) ? options.maxTime : GAME_CONSTANTS.MAX_MATCH_TIME,
      seed,
    };

    this.arena = generateArena({
      entrantCount: entrants.length,
      mapType: this.options.mapType,
      sizeMode: this.options.sizeMode,
      seed: this.options.seed,
    });

    const halfW = this.arena.width / 2;
    const halfH = this.arena.height / 2;
    this.shrinkCenter = { x: halfW, y: halfH };
    this.initialShrinkRadius = Math.hypot(halfW, halfH) + 24;
    this.shrinkRadius = this.initialShrinkRadius;

    this.tick = 0;
    this.time = 0;
    this.finished = false;
    this.winnerId = null;
    this.aftermathTimer = null;
    this.nextBulletId = 1;
    this.eliminationOrder = [];
    this.events = [];

    this.tanks = entrants.map((entrant, idx) => {
      const spawn = this.arena.spawns[idx] || {
        x: this.arena.width / 2,
        y: this.arena.height / 2,
        angle: 0,
      };
      return {
        id: entrant.id,
        name: entrant.name,
        color: entrant.color,
        runner: entrant.runner,
        x: spawn.x,
        y: spawn.y,
        vx: 0,
        vy: 0,
        angle: spawn.angle,
        alive: true,
        cooldown: 0.4,
        outsideTimer: 0,
        shotsFired: 0,
        hits: 0,
        kills: 0,
        selfKills: 0,
        deathCause: null,
        killedBy: null,
        survivalTime: 0,
        placement: 0,
      };
    });

    this.bullets = [];

    // 预生成不可变墙体列表供每帧传入 bot
    this._readonlyWalls = this.arena.walls.map((w) => ({
      x1: w.x1,
      y1: w.y1,
      x2: w.x2,
      y2: w.y2,
      orientation: w.orientation,
      isBorder: w.isBorder,
    }));

    const arenaInfo = {
      width: this.arena.width,
      height: this.arena.height,
      cols: this.arena.cols,
      rows: this.arena.rows,
      cellSize: this.arena.cellSize,
      mapType: this.arena.mapType,
      walls: this._readonlyWalls,
      constants: GAME_CONSTANTS,
    };

    for (const tank of this.tanks) {
      if (tank.runner && typeof tank.runner.init === 'function') {
        tank.runner.init(arenaInfo);
      }
    }
  }

  _buildTankSnapshot(tank, activeBulletCountMap) {
    return {
      id: tank.id,
      name: tank.name,
      x: tank.x,
      y: tank.y,
      vx: tank.vx,
      vy: tank.vy,
      angle: tank.angle,
      alive: tank.alive,
      cooldown: tank.cooldown,
      activeBullets: activeBulletCountMap.get(tank.id) || 0,
      maxBullets: GAME_CONSTANTS.MAX_BULLETS_PER_TANK,
      radius: GAME_CONSTANTS.TANK_RADIUS,
      outsideZone: this.options.enableShrink && this.time >= GAME_CONSTANTS.SHRINK_START_TIME
        ? Math.hypot(tank.x - this.shrinkCenter.x, tank.y - this.shrinkCenter.y) > this.shrinkRadius
        : false,
    };
  }

  _resolveTankWalls(tank) {
    const minDist = GAME_CONSTANTS.TANK_RADIUS + GAME_CONSTANTS.WALL_HALF_THICKNESS;
    const minDistSq = minDist * minDist;

    for (let iter = 0; iter < 3; iter++) {
      for (const wall of this.arena.walls) {
        const { cx, cy, distSq } = closestPointOnSegment(
          tank.x,
          tank.y,
          wall.x1,
          wall.y1,
          wall.x2,
          wall.y2
        );
        if (distSq < minDistSq) {
          const dist = Math.sqrt(distSq);
          if (dist > 1e-6) {
            const push = minDist - dist;
            tank.x += ((tank.x - cx) / dist) * push;
            tank.y += ((tank.y - cy) / dist) * push;
          } else {
            // 极端重合情况下推向场地中心
            const toCenterX = this.shrinkCenter.x - tank.x;
            const toCenterY = this.shrinkCenter.y - tank.y;
            const len = Math.hypot(toCenterX, toCenterY) || 1;
            tank.x += (toCenterX / len) * minDist;
            tank.y += (toCenterY / len) * minDist;
          }
        }
      }
    }

    // 边界硬兜底
    const margin = GAME_CONSTANTS.TANK_RADIUS + GAME_CONSTANTS.WALL_HALF_THICKNESS;
    tank.x = clamp(tank.x, margin, this.arena.width - margin);
    tank.y = clamp(tank.y, margin, this.arena.height - margin);
  }

  _resolveTankCollisions() {
    const minDist = GAME_CONSTANTS.TANK_RADIUS * 2;
    const minDistSq = minDist * minDist;
    for (let i = 0; i < this.tanks.length; i++) {
      const a = this.tanks[i];
      if (!a.alive) continue;
      for (let j = i + 1; j < this.tanks.length; j++) {
        const b = this.tanks[j];
        if (!b.alive) continue;
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const distSq = dx * dx + dy * dy;
        if (distSq < minDistSq) {
          const dist = Math.sqrt(distSq) || 0.001;
          const overlap = (minDist - dist) * 0.5;
          const nx = dx / dist;
          const ny = dy / dist;
          a.x -= nx * overlap;
          a.y -= ny * overlap;
          b.x += nx * overlap;
          b.y += ny * overlap;
        }
      }
    }
  }

  _spawnBullet(tank, frameEvents) {
    const dirX = Math.cos(tank.angle);
    const dirY = Math.sin(tank.angle);
    const muzzleX = tank.x + dirX * GAME_CONSTANTS.BARREL_LEN;
    const muzzleY = tank.y + dirY * GAME_CONSTANTS.BARREL_LEN;

    let spawnX = muzzleX;
    let spawnY = muzzleY;
    let vx = dirX * GAME_CONSTANTS.BULLET_SPEED;
    let vy = dirY * GAME_CONSTANTS.BULLET_SPEED;
    let bounces = 0;

    // 防贴墙穿墙检测：检查炮管线段是否穿过墙体
    let earliest = null;
    for (const wall of this.arena.walls) {
      const hit = segmentIntersect(
        tank.x,
        tank.y,
        muzzleX,
        muzzleY,
        wall.x1,
        wall.y1,
        wall.x2,
        wall.y2
      );
      if (hit && (!earliest || hit.t < earliest.t)) {
        earliest = { ...hit, wall };
      }
    }

    if (earliest) {
      // 退回碰墙前安全距离，并按墙体法线直接发生第一次反弹
      const safeDist = Math.max(2, earliest.t * GAME_CONSTANTS.BARREL_LEN - (GAME_CONSTANTS.BULLET_RADIUS + GAME_CONSTANTS.WALL_HALF_THICKNESS + 1));
      spawnX = tank.x + dirX * safeDist;
      spawnY = tank.y + dirY * safeDist;
      if (earliest.wall.orientation === 'horizontal') {
        vy = -vy;
      } else {
        vx = -vx;
      }
      bounces = 1;
      frameEvents.push({
        type: 'bounce',
        x: earliest.x,
        y: earliest.y,
        ownerId: tank.id,
      });
    }

    const bullet = {
      id: this.nextBulletId++,
      ownerId: tank.id,
      color: tank.color,
      x: spawnX,
      y: spawnY,
      vx,
      vy,
      age: 0,
      bounces,
      maxBounces: this.options.maxBounces,
      trail: [{ x: spawnX, y: spawnY }],
    };

    this.bullets.push(bullet);
    tank.shotsFired += 1;
    tank.cooldown = GAME_CONSTANTS.FIRE_COOLDOWN;

    frameEvents.push({
      type: 'fire',
      tankId: tank.id,
      x: spawnX,
      y: spawnY,
      angle: tank.angle,
    });
  }

  _killTank(tank, cause, killerTank, frameEvents) {
    if (!tank.alive) return;
    tank.alive = false;
    tank.survivalTime = this.time;
    tank.deathCause = cause;
    tank.killedBy = killerTank ? killerTank.id : null;
    this.eliminationOrder.push(tank.id);

    if (cause === 'self') {
      tank.selfKills += 1;
    } else if (cause === 'bullet' && killerTank && killerTank.id !== tank.id) {
      killerTank.kills += 1;
      killerTank.hits += 1;
    }

    frameEvents.push({
      type: cause === 'shrink' ? 'shrink_kill' : 'kill',
      victimId: tank.id,
      victimName: tank.name,
      victimColor: tank.color,
      killerId: killerTank ? killerTank.id : null,
      killerName: killerTank ? killerTank.name : null,
      killerColor: killerTank ? killerTank.color : null,
      isSelfKill: cause === 'self',
      cause,
      x: tank.x,
      y: tank.y,
      time: this.time,
    });
  }

  step() {
    if (this.finished) return [];

    const dt = GAME_CONSTANTS.DT;
    this.tick += 1;
    this.time += dt;
    const frameEvents = [];

    // 统计每辆坦克当前活跃炮弹数
    const activeBulletCountMap = new Map();
    for (const b of this.bullets) {
      activeBulletCountMap.set(b.ownerId, (activeBulletCountMap.get(b.ownerId) || 0) + 1);
    }

    const shrinkActive = this.options.enableShrink && this.time >= GAME_CONSTANTS.SHRINK_START_TIME;
    if (shrinkActive) {
      const shrinkDuration = Math.max(10, (this.options.maxTime - GAME_CONSTANTS.SHRINK_START_TIME) * 0.85);
      const progress = clamp((this.time - GAME_CONSTANTS.SHRINK_START_TIME) / shrinkDuration, 0, 1);
      this.shrinkRadius =
        this.initialShrinkRadius + (GAME_CONSTANTS.MIN_SHRINK_RADIUS - this.initialShrinkRadius) * progress;
    }

    const arenaSnapshot = {
      width: this.arena.width,
      height: this.arena.height,
      cols: this.arena.cols,
      rows: this.arena.rows,
      cellSize: this.arena.cellSize,
      mapType: this.arena.mapType,
      shrinkActive,
      shrinkRadius: this.shrinkRadius,
      shrinkCenter: { ...this.shrinkCenter },
      maxTime: this.options.maxTime,
    };

    const bulletSnapshots = this.bullets.map((b) => ({
      id: b.id,
      ownerId: b.ownerId,
      x: b.x,
      y: b.y,
      vx: b.vx,
      vy: b.vy,
      age: b.age,
      bounces: b.bounces,
      maxBounces: b.maxBounces,
      ttlRemaining: Math.max(0, GAME_CONSTANTS.BULLET_TTL - b.age),
    }));

    const tankSnapshots = this.tanks.map((t) => this._buildTankSnapshot(t, activeBulletCountMap));

    // 1. 收集所有存活坦克本帧决策（完全同一时间切片，公平竞争）
    const commands = new Map();
    for (let i = 0; i < this.tanks.length; i++) {
      const tank = this.tanks[i];
      if (!tank.alive) continue;
      const state = {
        tick: this.tick,
        time: this.time,
        dt,
        arena: arenaSnapshot,
        constants: GAME_CONSTANTS,
        me: tankSnapshots[i],
        enemies: tankSnapshots.filter((t, idx) => idx !== i && t.alive),
        bullets: bulletSnapshots,
        walls: this._readonlyWalls,
      };
      const cmd = tank.runner ? tank.runner.update(state) : { throttle: 0, turn: 0, fire: false };
      commands.set(tank.id, cmd);
    }

    // 2. 更新坦克位置与朝向 + 碰撞推离
    for (const tank of this.tanks) {
      if (!tank.alive) continue;
      tank.cooldown = Math.max(0, tank.cooldown - dt);

      const cmd = commands.get(tank.id) || { throttle: 0, turn: 0, fire: false };
      const throttle = clamp(cmd.throttle, -1, 1);
      const turn = clamp(cmd.turn, -1, 1);

      tank.angle = normalizeAngle(tank.angle + turn * GAME_CONSTANTS.MAX_TURN_SPEED * dt);
      const speed =
        throttle >= 0
          ? throttle * GAME_CONSTANTS.MAX_FORWARD_SPEED
          : throttle * GAME_CONSTANTS.MAX_BACKWARD_SPEED;
      tank.vx = Math.cos(tank.angle) * speed;
      tank.vy = Math.sin(tank.angle) * speed;
      tank.x += tank.vx * dt;
      tank.y += tank.vy * dt;

      this._resolveTankWalls(tank);
    }

    this._resolveTankCollisions();
    for (const tank of this.tanks) {
      if (tank.alive) this._resolveTankWalls(tank);
    }

    // 3. 处理开火（保证同帧冷却与弹量上限）
    for (const tank of this.tanks) {
      if (!tank.alive) continue;
      const cmd = commands.get(tank.id);
      const currentBullets = this.bullets.reduce((acc, b) => acc + (b.ownerId === tank.id ? 1 : 0), 0);
      if (cmd?.fire && tank.cooldown <= 0 && currentBullets < GAME_CONSTANTS.MAX_BULLETS_PER_TANK) {
        this._spawnBullet(tank, frameEvents);
      }
    }

    // 4. 更新炮弹物理（4 子步 CCD 精确反弹）与命中判定
    const SUBSTEPS = 4;
    const subDt = dt / SUBSTEPS;
    const bulletWallDist = GAME_CONSTANTS.BULLET_RADIUS + GAME_CONSTANTS.WALL_HALF_THICKNESS;
    const bulletWallDistSq = bulletWallDist * bulletWallDist;
    const hitDistSq = (GAME_CONSTANTS.TANK_RADIUS + GAME_CONSTANTS.BULLET_RADIUS) ** 2;
    const tankMap = new Map(this.tanks.map((t) => [t.id, t]));

    const survivingBullets = [];
    for (const bullet of this.bullets) {
      let destroyed = false;

      for (let s = 0; s < SUBSTEPS; s++) {
        bullet.age += subDt;
        bullet.x += bullet.vx * subDt;
        bullet.y += bullet.vy * subDt;

        // 墙体反弹检测
        for (const wall of this.arena.walls) {
          const { cx, cy, distSq } = closestPointOnSegment(
            bullet.x,
            bullet.y,
            wall.x1,
            wall.y1,
            wall.x2,
            wall.y2
          );
          if (distSq < bulletWallDistSq) {
            const dist = Math.sqrt(distSq);
            let nx = 0;
            let ny = 0;
            if (dist > 1e-6) {
              nx = (bullet.x - cx) / dist;
              ny = (bullet.y - cy) / dist;
            } else if (wall.orientation === 'horizontal') {
              ny = bullet.vy >= 0 ? -1 : 1;
            } else {
              nx = bullet.vx >= 0 ? -1 : 1;
            }

            const dot = bullet.vx * nx + bullet.vy * ny;
            if (dot < 0) {
              bullet.vx -= 2 * dot * nx;
              bullet.vy -= 2 * dot * ny;
              bullet.bounces += 1;
              frameEvents.push({
                type: 'bounce',
                x: cx,
                y: cy,
                ownerId: bullet.ownerId,
              });
            }

            // 推出墙体防止粘连连续多次反弹
            const push = bulletWallDist - dist + 0.15;
            bullet.x += nx * push;
            bullet.y += ny * push;
          }
        }

        if (bullet.age >= GAME_CONSTANTS.BULLET_TTL || bullet.bounces > bullet.maxBounces) {
          destroyed = true;
          break;
        }

        // 命中坦克判定
        for (const tank of this.tanks) {
          if (!tank.alive) continue;
          const dx = tank.x - bullet.x;
          const dy = tank.y - bullet.y;
          if (dx * dx + dy * dy <= hitDistSq) {
            const isSelf = tank.id === bullet.ownerId;
            if (isSelf && bullet.age < GAME_CONSTANTS.SELF_HIT_GRACE && bullet.bounces === 0) {
              continue;
            }
            const killer = tankMap.get(bullet.ownerId) || null;
            this._killTank(tank, isSelf ? 'self' : 'bullet', killer, frameEvents);
            destroyed = true;
            break;
          }
        }

        if (destroyed) break;
      }

      if (!destroyed) {
        bullet.trail.push({ x: bullet.x, y: bullet.y });
        if (bullet.trail.length > 9) bullet.trail.shift();
        survivingBullets.push(bullet);
      }
    }
    this.bullets = survivingBullets;

    // 5. 缩圈毒圈判定
    if (shrinkActive) {
      for (const tank of this.tanks) {
        if (!tank.alive) continue;
        const dist = Math.hypot(tank.x - this.shrinkCenter.x, tank.y - this.shrinkCenter.y);
        if (dist > this.shrinkRadius) {
          tank.outsideTimer += dt;
          if (tank.outsideTimer >= GAME_CONSTANTS.OUTSIDE_GRACE_TIME) {
            this._killTank(tank, 'shrink', null, frameEvents);
          }
        } else {
          tank.outsideTimer = Math.max(0, tank.outsideTimer - dt * 2);
        }
      }
    }

    // 6. 胜负与结束判定
    const aliveTanks = this.tanks.filter((t) => t.alive);
    if (aliveTanks.length <= 1) {
      if (this.aftermathTimer === null) {
        this.aftermathTimer = 0;
      }
      this.aftermathTimer += dt;
      // 如果全场已无坦克、或已无飞行炮弹、或余波时间超过 0.9 秒，则结算
      if (aliveTanks.length === 0 || this.bullets.length === 0 || this.aftermathTimer >= 0.9) {
        this._finalizeMatch(aliveTanks, frameEvents);
      }
    } else if (this.time >= this.options.maxTime) {
      this._finalizeMatch(aliveTanks, frameEvents);
    }

    this.events.push(...frameEvents);
    return frameEvents;
  }

  _finalizeMatch(aliveTanks, frameEvents) {
    if (this.finished) return;
    this.finished = true;

    const total = this.tanks.length;
    // 先倒下的名次靠后，最后倒下的名次靠前
    for (let i = 0; i < this.eliminationOrder.length; i++) {
      const tank = this.tanks.find((t) => t.id === this.eliminationOrder[i]);
      if (tank) {
        tank.placement = total - i;
      }
    }

    if (aliveTanks.length === 1) {
      const winner = aliveTanks[0];
      winner.survivalTime = this.time;
      winner.placement = 1;
      this.winnerId = winner.id;
    } else if (aliveTanks.length > 1) {
      // 超时未分出唯一幸存者，按击杀数和命中数排定剩余名次（但记为超时无唯一胜者）
      const sorted = [...aliveTanks].sort(
        (a, b) => b.kills - a.kills || b.hits - a.hits || a.selfKills - b.selfKills
      );
      sorted.forEach((tank, idx) => {
        tank.survivalTime = this.time;
        tank.placement = idx + 1;
      });
      this.winnerId = null;
    } else {
      // 全部同归于尽，最后一名被淘汰的记第 1 名，但无唯一生还者
      this.winnerId = null;
    }

    frameEvents.push({
      type: 'match_end',
      winnerId: this.winnerId,
      time: this.time,
    });
  }

  getSummary() {
    const total = this.tanks.length;
    return {
      finished: this.finished,
      time: this.time,
      tick: this.tick,
      winnerId: this.winnerId,
      mapType: this.arena.mapType,
      results: this.tanks.map((t) => {
        const placementPoints = getPlacementPoints(t.placement || total, total);
        const points = placementPoints + t.kills * 2 - t.selfKills * 1;
        return {
          id: t.id,
          name: t.name,
          color: t.color,
          alive: t.alive,
          placement: t.placement || total,
          points,
          kills: t.kills,
          selfKills: t.selfKills,
          shotsFired: t.shotsFired,
          hits: t.hits,
          deathCause: t.deathCause,
          killedBy: t.killedBy,
          survivalTime: t.alive ? this.time : t.survivalTime,
          stats: t.runner ? t.runner.getStats() : null,
        };
      }),
    };
  }
}
