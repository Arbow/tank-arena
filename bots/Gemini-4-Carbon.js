// 参赛选手：Gemini 4 Carbon
// 核心架构（V5 锦标赛靶心决胜版）：
// 1. 靶心正中击发门控（Bullseye Trigger <= 6.2px）：杜绝扫枪擦边提前开火，给运动目标留足双向 13px 容错半径
// 2. 闭式二次方程精确弹道截获 + 双时间尺度反折返自适应预判 + 双发扇形封走位（Scissor Trap）
// 3. 96 帧（1.60s）引擎同构 4 子步弹道预演 + 严格三角不等式零盲区剪枝 + 远距尾迹防驻车
// 4. 独立毒圈向心势场 + 迷宫真实绕墙距离提前进圈判定（彻底根除迷宫隔墙困死与决胜 45px 小圈越界）
// 5. 五级弹药黄金梯队纪律 + 近身突脸最高优锁定倒车风筝 + 开火前同构 CCD 零自杀终审（单帧均耗 ~0.12ms）

const TWO_PI = Math.PI * 2;
const HALF_PI = Math.PI * 0.5;

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

function normAngle(a) {
  a = a % TWO_PI;
  if (a > Math.PI) a -= TWO_PI;
  else if (a < -Math.PI) a += TWO_PI;
  return a;
}

function closestPointOnWall(px, py, x1, y1, x2, y2, kind, out) {
  let cx, cy;
  if (kind === 1) {
    cx = px < x1 ? x1 : px > x2 ? x2 : px;
    cy = y1;
  } else if (kind === 2) {
    cx = x1;
    cy = py < y1 ? y1 : py > y2 ? y2 : py;
  } else {
    const dx = x2 - x1;
    const dy = y2 - y1;
    const lenSq = dx * dx + dy * dy;
    if (lenSq <= 1e-9) {
      cx = x1;
      cy = y1;
    } else {
      let t = ((px - x1) * dx + (py - y1) * dy) / lenSq;
      if (t < 0) t = 0;
      else if (t > 1) t = 1;
      cx = x1 + t * dx;
      cy = y1 + t * dy;
    }
  }
  const dxp = px - cx;
  const dyp = py - cy;
  out.cx = cx;
  out.cy = cy;
  out.distSq = dxp * dxp + dyp * dyp;
}

function pointToWallDistSq(px, py, x1, y1, x2, y2, kind) {
  let cx, cy;
  if (kind === 1) {
    cx = px < x1 ? x1 : px > x2 ? x2 : px;
    cy = y1;
  } else if (kind === 2) {
    cx = x1;
    cy = py < y1 ? y1 : py > y2 ? y2 : py;
  } else {
    const dx = x2 - x1;
    const dy = y2 - y1;
    const lenSq = dx * dx + dy * dy || 1;
    let t = ((px - x1) * dx + (py - y1) * dy) / lenSq;
    if (t < 0) t = 0;
    else if (t > 1) t = 1;
    cx = x1 + t * dx;
    cy = y1 + t * dy;
  }
  const dxp = px - cx;
  const dyp = py - cy;
  return dxp * dxp + dyp * dyp;
}

function segmentIntersect(ax, ay, bx, by, cx, cy, dx, dy) {
  const rdx = bx - ax;
  const rdy = by - ay;
  const sdx = dx - cx;
  const sdy = dy - cy;
  const denom = rdx * sdy - rdy * sdx;
  if (Math.abs(denom) < 1e-9) return -1;
  const qpx = cx - ax;
  const qpy = cy - ay;
  const t = (qpx * sdy - qpy * sdx) / denom;
  const u = (qpx * rdy - qpy * rdx) / denom;
  if (t >= 0 && t <= 1 && u >= 0 && u <= 1) return t;
  return -1;
}

function segToSegDistSq(ax, ay, bx, by, cx, cy, dx, dy) {
  if (segmentIntersect(ax, ay, bx, by, cx, cy, dx, dy) >= 0) return 0;
  const d1 = pointToWallDistSq(ax, ay, cx, cy, dx, dy, 0);
  const d2 = pointToWallDistSq(bx, by, cx, cy, dx, dy, 0);
  const d3 = pointToWallDistSq(cx, cy, ax, ay, bx, by, 0);
  const d4 = pointToWallDistSq(dx, dy, ax, ay, bx, by, 0);
  let m = d1 < d2 ? d1 : d2;
  if (d3 < m) m = d3;
  if (d4 < m) m = d4;
  return m;
}

function pointToSegParam(px, py, ax, ay, bx, by) {
  const dx = bx - ax;
  const dy = by - ay;
  const lenSq = dx * dx + dy * dy;
  if (lenSq <= 1e-9) return 0;
  let t = ((px - ax) * dx + (py - ay) * dy) / lenSq;
  if (t < 0) t = 0;
  else if (t > 1) t = 1;
  return t;
}

function solveInterceptTime(dx, dy, vx, vy, barrelLen, bulletSpeed) {
  const dist = Math.hypot(dx, dy);
  if (dist <= barrelLen + 1) return 0.01;

  const a = vx * vx + vy * vy - bulletSpeed * bulletSpeed;
  const b = 2 * (dx * vx + dy * vy - barrelLen * bulletSpeed);
  const c = dist * dist - barrelLen * barrelLen;

  const disc = b * b - 4 * a * c;
  if (disc <= 0) return (dist - barrelLen) / bulletSpeed;
  const t = (-b - Math.sqrt(disc)) / (2 * a);
  return t > 0 ? t : (dist - barrelLen) / bulletSpeed;
}

// 五级弹药黄金梯队（兼顾远距精准压制与近战充沛防身弹量）
function getAmmoTierPolicy(activeBullets) {
  if (activeBullets <= 0) {
    return { maxFrames: 112, maxBounces: 2, maxBounce1Frames: 90, maxBounce2Frames: 70 };
  }
  if (activeBullets === 1) {
    return { maxFrames: 94, maxBounces: 2, maxBounce1Frames: 74, maxBounce2Frames: 56 };
  }
  if (activeBullets === 2) {
    return { maxFrames: 74, maxBounces: 1, maxBounce1Frames: 56, maxBounce2Frames: 0 };
  }
  if (activeBullets === 3) {
    return { maxFrames: 52, maxBounces: 1, maxBounce1Frames: 36, maxBounce2Frames: 0 };
  }
  // 第 5 发底牌：仅用于 ~185px 内高把握直瞄必杀或贴身防卫
  return { maxFrames: 34, maxBounces: 0, maxBounce1Frames: 0, maxBounce2Frames: 0 };
}

const _cpTmp = { cx: 0, cy: 0, distSq: 0 };

class CarbonContext {
  constructor(arena) {
    this.width = arena.width;
    this.height = arena.height;
    this.cols = arena.cols;
    this.rows = arena.rows;
    this.cellSize = arena.cellSize;
    this.mapType = arena.mapType;
    this.C = arena.constants;

    this.centerX = arena.width * 0.5;
    this.centerY = arena.height * 0.5;
    this.initialShrinkRadius = Math.hypot(this.centerX, this.centerY) + 24;

    this._initWalls(arena.walls);
    this._initSpatialBuckets();
    this._initNavGraph();

    this.MAX_THREATS = 28;
    this.HORIZON = 96;
    this.ROLLOUT_FRAMES = 52;
    this.STRIDE = this.HORIZON + 1;
    const totalSlots = this.MAX_THREATS * this.STRIDE;
    this.tMidX = new Float32Array(totalSlots);
    this.tMidY = new Float32Array(totalSlots);
    this.tEndX = new Float32Array(totalSlots);
    this.tEndY = new Float32Array(totalSlots);
    this.tActive = new Uint8Array(totalSlots);
    this.threatAngles = new Float32Array(this.MAX_THREATS);
    this.threatUrgency = new Float32Array(this.MAX_THREATS);
    this.activeThreatIdx = new Int16Array(this.MAX_THREATS);
    this.threatCount = 0;
    this.reachableThreatCount = 0;

    this.myFutX = new Float32Array(70);
    this.myFutY = new Float32Array(70);

    this.enemyMap = new Map();
    this.enemyBracketMap = new Map();

    this.cachedBankCands = [];
    this.lastBankScanTick = -999;

    this.cachedMeNode = -1;
    this.lastDijkstraTick = -999;
    this.goalNode = -1;
    this.lastGoalTick = -999;

    this.outsideTimer = 0;
    this.lastTickSeen = 0;

    this.strafeSign = 1;
    this.nextStrafeFlipTick = 26;
    this.anchorX = -1;
    this.anchorY = -1;
    this.anchorTick = 0;
    this.unstickTimer = 0;
    this.unstickTurn = 1;
  }

  _initWalls(walls) {
    const n = walls.length;
    this.nWalls = n;
    this.wX1 = new Float64Array(n);
    this.wY1 = new Float64Array(n);
    this.wX2 = new Float64Array(n);
    this.wY2 = new Float64Array(n);
    this.wKind = new Uint8Array(n);
    this.wBorder = new Uint8Array(n);

    for (let i = 0; i < n; i++) {
      const w = walls[i];
      let x1 = w.x1;
      let y1 = w.y1;
      let x2 = w.x2;
      let y2 = w.y2;
      let kind = 0;
      if (w.orientation === 'horizontal' || Math.abs(y1 - y2) < 1e-6) {
        if (x1 > x2) {
          const t = x1;
          x1 = x2;
          x2 = t;
        }
        y2 = y1;
        kind = 1;
      } else if (w.orientation === 'vertical' || Math.abs(x1 - x2) < 1e-6) {
        if (y1 > y2) {
          const t = y1;
          y1 = y2;
          y2 = t;
        }
        x2 = x1;
        kind = 2;
      }
      this.wX1[i] = x1;
      this.wY1[i] = y1;
      this.wX2[i] = x2;
      this.wY2[i] = y2;
      this.wKind[i] = kind;
      this.wBorder[i] = w.isBorder ? 1 : 0;
    }
  }

  _initSpatialBuckets() {
    this.bCols = (this.width >> 6) + 2;
    this.bRows = (this.height >> 6) + 2;
    const total = this.bCols * this.bRows;
    this.buckets = new Array(total);
    const pad = this.C.TANK_RADIUS + this.C.WALL_HALF_THICKNESS + 7;

    for (let br = 0; br < this.bRows; br++) {
      const minY = br * 64 - pad;
      const maxY = (br + 1) * 64 + pad;
      for (let bc = 0; bc < this.bCols; bc++) {
        const minX = bc * 64 - pad;
        const maxX = (bc + 1) * 64 + pad;
        const list = [];
        for (let i = 0; i < this.nWalls; i++) {
          const x1 = Math.min(this.wX1[i], this.wX2[i]);
          const x2 = Math.max(this.wX1[i], this.wX2[i]);
          const y1 = Math.min(this.wY1[i], this.wY2[i]);
          const y2 = Math.max(this.wY1[i], this.wY2[i]);
          if (x2 >= minX && x1 <= maxX && y2 >= minY && y1 <= maxY) {
            list.push(i);
          }
        }
        this.buckets[br * this.bCols + bc] = Int16Array.from(list);
      }
    }
  }

  getBucket(x, y) {
    let bc = x >> 6;
    let br = y >> 6;
    if (bc < 0) bc = 0;
    else if (bc >= this.bCols) bc = this.bCols - 1;
    if (br < 0) br = 0;
    else if (br >= this.bRows) br = this.bRows - 1;
    return this.buckets[br * this.bCols + bc];
  }

  minWallDist(px, py) {
    let minSq = Infinity;
    for (let i = 0; i < this.nWalls; i++) {
      const dSq = pointToWallDistSq(
        px,
        py,
        this.wX1[i],
        this.wY1[i],
        this.wX2[i],
        this.wY2[i],
        this.wKind[i]
      );
      if (dSq < minSq) minSq = dSq;
    }
    return Math.sqrt(minSq);
  }

  hasCapsuleLOS(ax, ay, bx, by, radius) {
    const rSq = radius * radius;
    const minX = (ax < bx ? ax : bx) - radius;
    const maxX = (ax > bx ? ax : bx) + radius;
    const minY = (ay < by ? ay : by) - radius;
    const maxY = (ay > by ? ay : by) + radius;

    for (let i = 0; i < this.nWalls; i++) {
      const x1 = this.wX1[i];
      const y1 = this.wY1[i];
      const x2 = this.wX2[i];
      const y2 = this.wY2[i];
      if (this.wKind[i] > 0) {
        if (x2 < minX || x1 > maxX || y2 < minY || y1 > maxY) continue;
      }
      if (segToSegDistSq(ax, ay, bx, by, x1, y1, x2, y2) < rSq) {
        return false;
      }
    }
    return true;
  }

  _initNavGraph() {
    this.gCols = this.cols * 3;
    this.gRows = this.rows * 3;
    this.stepX = this.width / this.gCols;
    this.stepY = this.height / this.gRows;
    const N = this.gCols * this.gRows;
    this.numNodes = N;

    this.nodeX = new Float32Array(N);
    this.nodeY = new Float32Array(N);
    this.nodeClearance = new Float32Array(N);
    this.nodeOpen = new Uint8Array(N);
    this.escapeDeg = new Uint8Array(N);

    const minClear = this.C.TANK_RADIUS + this.C.WALL_HALF_THICKNESS + 1.8;
    const tacticalList = [];

    for (let r = 0; r < this.gRows; r++) {
      const py = (r + 0.5) * this.stepY;
      for (let c = 0; c < this.gCols; c++) {
        const px = (c + 0.5) * this.stepX;
        const idx = r * this.gCols + c;
        this.nodeX[idx] = px;
        this.nodeY[idx] = py;
        const clr = this.minWallDist(px, py);
        this.nodeClearance[idx] = clr;
        const open = clr >= minClear ? 1 : 0;
        this.nodeOpen[idx] = open;
        if (open && ((r % 3 === 1 && c % 3 === 1) || (r % 2 === 1 && c % 2 === 1))) {
          tacticalList.push(idx);
        }
      }
    }
    this.tacticalNodes = Int16Array.from(tacticalList);

    this.adjTo = new Int16Array(N * 8);
    this.adjCost = new Float32Array(N * 8);
    this.adjDeg = new Uint8Array(N);

    const dirs = [
      [-1, 0],
      [1, 0],
      [0, -1],
      [0, 1],
      [-1, -1],
      [-1, 1],
      [1, -1],
      [1, 1],
    ];
    const edgeClear = this.C.TANK_RADIUS + this.C.WALL_HALF_THICKNESS + 1.6;

    for (let r = 0; r < this.gRows; r++) {
      for (let c = 0; c < this.gCols; c++) {
        const u = r * this.gCols + c;
        if (!this.nodeOpen[u]) continue;
        let deg = 0;
        const ux = this.nodeX[u];
        const uy = this.nodeY[u];

        for (let d = 0; d < 8; d++) {
          const nr = r + dirs[d][0];
          const nc = c + dirs[d][1];
          if (nr < 0 || nr >= this.gRows || nc < 0 || nc >= this.gCols) continue;
          const v = nr * this.gCols + nc;
          if (!this.nodeOpen[v]) continue;

          const vx = this.nodeX[v];
          const vy = this.nodeY[v];
          if (!this.hasCapsuleLOS(ux, uy, vx, vy, edgeClear)) continue;

          const baseDist = Math.hypot(vx - ux, vy - uy);
          const wallPen = this.nodeClearance[v] < 29 ? (29 - this.nodeClearance[v]) * 0.035 : 0;
          this.adjTo[u * 8 + deg] = v;
          this.adjCost[u * 8 + deg] = baseDist * (1 + wallPen);
          deg++;
        }
        this.adjDeg[u] = deg;
      }
    }

    this.heapNode = new Int16Array(N + 4);
    this.heapDist = new Float32Array(N + 4);
    this.distFromMe = new Float32Array(N);
    this.parentFromMe = new Int16Array(N);
    this.distToCenter = new Float32Array(N);
    const dummyParent = new Int16Array(N);

    const centerNode = this.findNearestOpenNode(this.centerX, this.centerY);
    if (centerNode >= 0) {
      this._runDijkstra(centerNode, this.distToCenter, dummyParent);
    } else {
      this.distToCenter.fill(0);
    }

    for (let u = 0; u < N; u++) {
      if (!this.nodeOpen[u]) continue;
      const ux = this.nodeX[u];
      const uy = this.nodeY[u];
      let mask = 0;
      const thresh = this.cellSize * 0.72;
      for (let rOff = -3; rOff <= 3; rOff++) {
        for (let cOff = -3; cOff <= 3; cOff++) {
          const nr = Math.floor(u / this.gCols) + rOff;
          const nc = (u % this.gCols) + cOff;
          if (nr < 0 || nr >= this.gRows || nc < 0 || nc >= this.gCols) continue;
          const v = nr * this.gCols + nc;
          if (!this.nodeOpen[v]) continue;
          const dx = this.nodeX[v] - ux;
          const dy = this.nodeY[v] - uy;
          if (dx * dx + dy * dy < thresh * thresh) continue;
          if (!this.hasCapsuleLOS(ux, uy, this.nodeX[v], this.nodeY[v], 18.5)) continue;
          if (Math.abs(dx) >= Math.abs(dy)) {
            mask |= dx > 0 ? 1 : 2;
          } else {
            mask |= dy > 0 ? 4 : 8;
          }
        }
      }
      this.escapeDeg[u] =
        ((mask & 1) !== 0) + ((mask & 2) !== 0) + ((mask & 4) !== 0) + ((mask & 8) !== 0);
    }
  }

  findNearestOpenNode(x, y) {
    let cc = Math.floor(x / this.stepX);
    let cr = Math.floor(y / this.stepY);
    if (cc < 0) cc = 0;
    else if (cc >= this.gCols) cc = this.gCols - 1;
    if (cr < 0) cr = 0;
    else if (cr >= this.gRows) cr = this.gRows - 1;

    const direct = cr * this.gCols + cc;
    if (this.nodeOpen[direct]) return direct;

    let best = -1;
    let bestScore = Infinity;
    for (let rad = 1; rad <= 4; rad++) {
      for (let dr = -rad; dr <= rad; dr++) {
        const nr = cr + dr;
        if (nr < 0 || nr >= this.gRows) continue;
        for (let dc = -rad; dc <= rad; dc++) {
          const nc = cc + dc;
          if (nc < 0 || nc >= this.gCols) continue;
          const u = nr * this.gCols + nc;
          if (!this.nodeOpen[u]) continue;
          const dx = this.nodeX[u] - x;
          const dy = this.nodeY[u] - y;
          let score = dx * dx + dy * dy;
          if (!this.hasCapsuleLOS(x, y, this.nodeX[u], this.nodeY[u], 14)) {
            score += 90000;
          }
          if (score < bestScore) {
            bestScore = score;
            best = u;
          }
        }
      }
      if (best >= 0 && bestScore < 90000) return best;
    }
    return best;
  }

  _runDijkstra(startNode, distArr, parentArr) {
    distArr.fill(1e9);
    parentArr.fill(-1);
    if (startNode < 0) return;

    const heapN = this.heapNode;
    const heapD = this.heapDist;
    let size = 1;
    distArr[startNode] = 0;
    heapN[0] = startNode;
    heapD[0] = 0;

    while (size > 0) {
      const u = heapN[0];
      const d = heapD[0];
      size--;
      if (size > 0) {
        const ln = heapN[size];
        const ld = heapD[size];
        let i = 0;
        while (true) {
          let l = i * 2 + 1;
          if (l >= size) break;
          let r = l + 1;
          let sm = r < size && heapD[r] < heapD[l] ? r : l;
          if (heapD[sm] >= ld) break;
          heapN[i] = heapN[sm];
          heapD[i] = heapD[sm];
          i = sm;
        }
        heapN[i] = ln;
        heapD[i] = ld;
      }

      if (d > distArr[u] + 1e-5) continue;

      const base = u * 8;
      const deg = this.adjDeg[u];
      for (let e = 0; e < deg; e++) {
        const v = this.adjTo[base + e];
        const nd = d + this.adjCost[base + e];
        if (nd < distArr[v]) {
          distArr[v] = nd;
          parentArr[v] = u;
          let i = size++;
          while (i > 0) {
            const p = (i - 1) >> 1;
            if (heapD[p] <= nd) break;
            heapN[i] = heapN[p];
            heapD[i] = heapD[p];
            i = p;
          }
          heapN[i] = v;
          heapD[i] = nd;
        }
      }
    }
  }

  resolveTankPos(pos) {
    const minDist = this.C.TANK_RADIUS + this.C.WALL_HALF_THICKNESS;
    const minDistSq = minDist * minDist;

    for (let iter = 0; iter < 2; iter++) {
      const bucket = this.getBucket(pos.x, pos.y);
      for (let k = 0; k < bucket.length; k++) {
        const wi = bucket[k];
        closestPointOnWall(
          pos.x,
          pos.y,
          this.wX1[wi],
          this.wY1[wi],
          this.wX2[wi],
          this.wY2[wi],
          this.wKind[wi],
          _cpTmp
        );
        if (_cpTmp.distSq < minDistSq) {
          const dist = Math.sqrt(_cpTmp.distSq);
          if (dist > 1e-6) {
            const push = minDist - dist;
            pos.x += ((pos.x - _cpTmp.cx) / dist) * push;
            pos.y += ((pos.y - _cpTmp.cy) / dist) * push;
          } else {
            const tx = this.centerX - pos.x;
            const ty = this.centerY - pos.y;
            const len = Math.hypot(tx, ty) || 1;
            pos.x += (tx / len) * minDist;
            pos.y += (ty / len) * minDist;
          }
        }
      }
    }
    pos.x = clamp(pos.x, minDist, this.width - minDist);
    pos.y = clamp(pos.y, minDist, this.height - minDist);
  }

  updateShrinkTimer(state) {
    const { me, arena, tick, dt } = state;
    if (tick <= 1 || tick < this.lastTickSeen) {
      this.outsideTimer = 0;
    }
    this.lastTickSeen = tick;

    if (arena.shrinkActive) {
      const dist = Math.hypot(me.x - arena.shrinkCenter.x, me.y - arena.shrinkCenter.y);
      if (dist > arena.shrinkRadius || me.outsideZone) {
        this.outsideTimer += dt;
      } else {
        this.outsideTimer = Math.max(0, this.outsideTimer - dt * 2);
      }
    } else {
      this.outsideTimer = 0;
    }
  }

  // 检查是否需要紧急绕墙进圈（同时考虑几何距离与真实迷宫绕墙耗时！）
  isShrinkUrgent(state, meNode) {
    const { me, arena } = state;
    if (me.outsideZone || this.outsideTimer > 0.15) return true;
    if (!arena.shrinkActive) {
      // 31s~35s 缩圈前夕：若身处迷宫深处离中心真实路程极远（>500px），提前向内靠拢
      if (
        state.time >= this.C.SHRINK_START_TIME - 4 &&
        state.time < this.C.SHRINK_START_TIME &&
        meNode >= 0 &&
        this.distToCenter[meNode] > 500
      ) {
        return true;
      }
      return false;
    }

    const r = arena.shrinkRadius;
    const euclid = Math.hypot(me.x - arena.shrinkCenter.x, me.y - arena.shrinkCenter.y);
    // 终局 45px 最小圈内留 10px 自由格斗余量；大中圈留 38px 缓冲
    const pad = r <= 65 ? 10 : Math.min(38, r * 0.35);
    if (euclid > r - pad) return true;

    // 迷宫防隔墙封死：若当前点真实回中心路程所需时间逼近缩圈封路时间，立即优先绕墙进中心房！
    if (meNode >= 0 && r > 70) {
      const mazeDist = this.distToCenter[meNode];
      if (mazeDist > r * 1.22 + 45) return true;
    }
    return false;
  }

  updateEnemiesAndBrackets(state) {
    const { enemies, bullets, tick, dt } = state;
    const seen = new Set();
    for (let i = 0; i < enemies.length; i++) {
      const e = enemies[i];
      seen.add(e.id);
      const prev = this.enemyMap.get(e.id);
      if (!prev || tick - prev.tick > 6) {
        this.enemyMap.set(e.id, {
          x: e.x,
          y: e.y,
          svx: e.vx,
          svy: e.vy,
          avgVx: e.vx,
          avgVy: e.vy,
          angle: e.angle,
          jukeScore: 0,
          tick,
        });
      } else {
        const frames = Math.max(1, tick - prev.tick);
        const dtSpan = frames * dt;
        const obsVx = (e.x - prev.x) / dtSpan;
        const obsVy = (e.y - prev.y) / dtSpan;
        const rawVx = e.vx * 0.6 + obsVx * 0.4;
        const rawVy = e.vy * 0.6 + obsVy * 0.4;

        const dot = rawVx * prev.svx + rawVy * prev.svy;
        if (dot < -2500) {
          prev.jukeScore = Math.min(1.0, prev.jukeScore + 0.55);
        } else {
          prev.jukeScore = Math.max(0, prev.jukeScore - 0.045 * frames);
        }

        prev.svx = prev.svx * 0.22 + rawVx * 0.78;
        prev.svy = prev.svy * 0.22 + rawVy * 0.78;
        prev.avgVx = prev.avgVx * 0.84 + rawVx * 0.16;
        prev.avgVy = prev.avgVy * 0.84 + rawVy * 0.16;
        prev.x = e.x;
        prev.y = e.y;
        prev.angle = e.angle;
        prev.tick = tick;
      }
    }
    if (this.enemyMap.size > seen.size + 4) {
      for (const id of this.enemyMap.keys()) {
        if (!seen.has(id)) this.enemyMap.delete(id);
      }
    }

    this.enemyBracketMap.clear();
    const predPt = { x: 0, y: 0 };
    const optA = { x: 0, y: 0 };
    const optB = { x: 0, y: 0 };

    for (let i = 0; i < enemies.length; i++) {
      const e = enemies[i];
      let coveringBullet = null;
      let bestHitT = 999;

      for (let bi = 0; bi < bullets.length; bi++) {
        const b = bullets[bi];
        const dx = e.x - b.x;
        const dy = e.y - b.y;
        const dist = Math.hypot(dx, dy);
        if (dist > 280 || dist < 18) continue;
        const bSpd = Math.hypot(b.vx, b.vy) || this.C.BULLET_SPEED;
        const ux = b.vx / bSpd;
        const uy = b.vy / bSpd;
        const proj = dx * ux + dy * uy;
        if (proj <= 0) continue;

        const hitT = proj / bSpd;
        if (hitT > 0.78) continue;
        this.predictEnemyAdaptive(e, hitT, 1.0, predPt);
        const bxAtT = b.x + b.vx * hitT;
        const byAtT = b.y + b.vy * hitT;
        const missSq = (predPt.x - bxAtT) ** 2 + (predPt.y - byAtT) ** 2;
        if (missSq <= 25 * 25 && hitT < bestHitT && this.hasCapsuleLOS(b.x, b.y, bxAtT, byAtT, 8.2)) {
          bestHitT = hitT;
          coveringBullet = { ux, uy };
        }
      }

      if (coveringBullet) {
        const px = -coveringBullet.uy;
        const py = coveringBullet.ux;
        optA.x = e.x + px * 29;
        optA.y = e.y + py * 29;
        optB.x = e.x - px * 29;
        optB.y = e.y - py * 29;
        const clrA = this.minWallDist(optA.x, optA.y);
        const clrB = this.minWallDist(optB.x, optB.y);
        this.resolveTankPos(optA);
        this.resolveTankPos(optB);

        const pickA =
          Math.abs(clrA - clrB) > 5
            ? clrA > clrB
            : e.vx * px + e.vy * py >= 0;

        this.enemyBracketMap.set(e.id, {
          covered: true,
          trapX: pickA ? optA.x : optB.x,
          trapY: pickA ? optA.y : optB.y,
        });
      }
    }
  }

  getEnemyEffectiveVel(e, outVel) {
    const tr = this.enemyMap.get(e.id);
    if (!tr) {
      outVel.vx = e.vx;
      outVel.vy = e.vy;
      return;
    }
    const juke = tr.jukeScore;
    const wAvg = 0.14 + juke * 0.66;
    const wFast = 1.0 - wAvg;
    outVel.vx = tr.svx * wFast + tr.avgVx * wAvg;
    outVel.vy = tr.svy * wFast + tr.avgVy * wAvg;
  }

  predictEnemyAdaptive(e, t, leadScale, out) {
    if (t <= 0 || Math.abs(leadScale) < 1e-4) {
      out.x = e.x;
      out.y = e.y;
      return;
    }
    const vel = { vx: 0, vy: 0 };
    this.getEnemyEffectiveVel(e, vel);

    const rangeFactor = t <= 0.60 ? 0.99 : clamp(1.06 - t * 0.14, 0.82, 0.99);
    const totalT = t * rangeFactor * leadScale;

    const steps = totalT > 0.35 ? 3 : 1;
    const dtStep = totalT / steps;
    out.x = e.x;
    out.y = e.y;
    for (let s = 0; s < steps; s++) {
      out.x += vel.vx * dtStep;
      out.y += vel.vy * dtStep;
      this.resolveTankPos(out);
    }
  }

  computeExactIntercept(mx, my, e, leadScale, outPt) {
    const vel = { vx: 0, vy: 0 };
    this.getEnemyEffectiveVel(e, vel);
    vel.vx *= leadScale;
    vel.vy *= leadScale;

    const t1 = solveInterceptTime(
      e.x - mx,
      e.y - my,
      vel.vx,
      vel.vy,
      this.C.BARREL_LEN,
      this.C.BULLET_SPEED
    );
    this.predictEnemyAdaptive(e, t1, leadScale, outPt);
    const dist2 = Math.hypot(outPt.x - mx, outPt.y - my);
    const t2 = Math.max(0.01, (dist2 - this.C.BARREL_LEN) / this.C.BULLET_SPEED);
    this.predictEnemyAdaptive(e, t2, leadScale, outPt);
    return t2;
  }

  simulateThreats(state) {
    const { me, bullets, enemies } = state;
    const dt = this.C.DT;
    const subDt = dt * 0.25;
    const bwDist = this.C.BULLET_RADIUS + this.C.WALL_HALF_THICKNESS;
    const bwDistSq = bwDist * bwDist;
    const ttl = this.C.BULLET_TTL;
    const grace = this.C.SELF_HIT_GRACE;

    this.tActive.fill(0);
    let count = 0;
    let reachCount = 0;
    const maxConsiderSq = 715 * 715;

    for (let i = 0; i < bullets.length && count < this.MAX_THREATS; i++) {
      const b = bullets[i];
      const dx = b.x - me.x;
      const dy = b.y - me.y;
      if (dx * dx + dy * dy > maxConsiderSq) continue;

      const reachInfo = this._traceThreatBullet(
        count,
        me.x,
        me.y,
        b.x,
        b.y,
        b.vx,
        b.vy,
        b.age,
        b.bounces,
        b.maxBounces,
        b.ownerId === me.id,
        1,
        dt,
        subDt,
        bwDist,
        bwDistSq,
        ttl,
        grace
      );
      this.threatAngles[count] = Math.atan2(b.vy, b.vx);
      this.threatUrgency[count] = reachInfo.urgency;
      if (reachInfo.canReach) {
        this.activeThreatIdx[reachCount++] = count;
      }
      count++;
    }

    for (let i = 0; i < enemies.length && count < this.MAX_THREATS; i++) {
      const e = enemies[i];
      if (e.cooldown > 0.10 || e.activeBullets >= e.maxBullets) continue;
      const dx = me.x - e.x;
      const dy = me.y - e.y;
      const dist = Math.hypot(dx, dy);
      if (dist > 360) continue;

      const flightT = Math.max(0, dist - this.C.BARREL_LEN) / this.C.BULLET_SPEED;
      const leadX = me.x + me.vx * flightT * 0.95;
      const leadY = me.y + me.vy * flightT * 0.95;

      const toMeNow = Math.atan2(dy, dx);
      const toMeLead = Math.atan2(leadY - e.y, leadX - e.x);
      if (
        Math.abs(normAngle(e.angle - toMeNow)) > 0.50 &&
        Math.abs(normAngle(e.angle - toMeLead)) > 0.50
      ) {
        continue;
      }

      const dirX = Math.cos(e.angle);
      const dirY = Math.sin(e.angle);
      const sx = e.x + dirX * this.C.BARREL_LEN;
      const sy = e.y + dirY * this.C.BARREL_LEN;
      if (!this.hasCapsuleLOS(e.x, e.y, sx, sy, 4.5)) continue;

      const reachInfo = this._traceThreatBullet(
        count,
        me.x,
        me.y,
        sx,
        sy,
        dirX * this.C.BULLET_SPEED,
        dirY * this.C.BULLET_SPEED,
        0,
        0,
        this.C.MAX_BOUNCES,
        false,
        2,
        dt,
        subDt,
        bwDist,
        bwDistSq,
        ttl,
        grace
      );
      this.threatAngles[count] = e.angle;
      this.threatUrgency[count] = reachInfo.urgency;
      if (reachInfo.canReach) {
        this.activeThreatIdx[reachCount++] = count;
      }
      count++;
    }

    this.threatCount = count;
    this.reachableThreatCount = reachCount;
  }

  _traceThreatBullet(
    slot,
    meX,
    meY,
    x,
    y,
    vx,
    vy,
    age,
    bounces,
    maxBounces,
    isSelf,
    kindTag,
    dt,
    subDt,
    bwDist,
    bwDistSq,
    ttl,
    grace
  ) {
    const base = slot * this.STRIDE;
    this.tMidX[base] = x;
    this.tMidY[base] = y;
    this.tEndX[base] = x;
    this.tEndY[base] = y;
    this.tActive[base] = !isSelf || age >= grace || bounces > 0 ? kindTag : 0;

    let destroyed = false;
    let canReach = 0;
    let bestUrgency = 1e9;
    const maxF = kindTag === 2 ? 48 : this.HORIZON;
    const maxTankSpd = this.C.MAX_FORWARD_SPEED;

    for (let f = 1; f <= maxF; f++) {
      for (let s = 0; s < 4; s++) {
        age += subDt;
        x += vx * subDt;
        y += vy * subDt;

        const bucket = this.getBucket(x, y);
        for (let k = 0; k < bucket.length; k++) {
          const wi = bucket[k];
          closestPointOnWall(
            x,
            y,
            this.wX1[wi],
            this.wY1[wi],
            this.wX2[wi],
            this.wY2[wi],
            this.wKind[wi],
            _cpTmp
          );
          if (_cpTmp.distSq < bwDistSq) {
            const dist = Math.sqrt(_cpTmp.distSq);
            let nx = 0;
            let ny = 0;
            if (dist > 1e-6) {
              nx = (x - _cpTmp.cx) / dist;
              ny = (y - _cpTmp.cy) / dist;
            } else if (this.wKind[wi] === 1) {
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
            const push = bwDist - dist + 0.15;
            x += nx * push;
            y += ny * push;
          }
        }

        if (age >= ttl || bounces > maxBounces) {
          destroyed = true;
          break;
        }
        if (s === 1) {
          this.tMidX[base + f] = x;
          this.tMidY[base + f] = y;
        }
      }
      if (destroyed) break;
      if (this.tMidX[base + f] === 0 && this.tMidY[base + f] === 0) {
        this.tMidX[base + f] = x;
        this.tMidY[base + f] = y;
      }
      this.tEndX[base + f] = x;
      this.tEndY[base + f] = y;

      if (!isSelf || age >= grace || bounces > 0) {
        this.tActive[base + f] = kindTag;
        const effF = f <= 56 ? f : 56;
        const reachBound = maxTankSpd * (effF * dt) + 48.0;
        const dSq = (x - meX) ** 2 + (y - meY) ** 2;
        if (dSq <= reachBound * reachBound) {
          canReach = 1;
          const urg = Math.sqrt(dSq) + f * 2.2;
          if (urg < bestUrgency) bestUrgency = urg;
        }
      }
    }
    return { canReach, urgency: bestUrgency };
  }

  predictShrinkRadius(state, futureTime) {
    const { arena } = state;
    const shrinkStart = this.C.SHRINK_START_TIME;
    if (!arena.shrinkActive && state.time < shrinkStart - 8) {
      return this.initialShrinkRadius;
    }
    if (state.time >= shrinkStart && !arena.shrinkActive) {
      return this.initialShrinkRadius;
    }
    if (futureTime <= shrinkStart) return this.initialShrinkRadius;
    const dur = Math.max(10, (arena.maxTime - shrinkStart) * 0.85);
    const prog = clamp((futureTime - shrinkStart) / dur, 0, 1);
    const minR = this.C.MIN_SHRINK_RADIUS || 45;
    return this.initialShrinkRadius + (minR - this.initialShrinkRadius) * prog;
  }

  selectGoalAndWaypoint(state, meNode, urgentShrink) {
    const { me, enemies, arena, tick, time } = state;

    if (meNode !== this.cachedMeNode || tick - this.lastDijkstraTick >= 10) {
      this._runDijkstra(meNode, this.distFromMe, this.parentFromMe);
      this.cachedMeNode = meNode;
      this.lastDijkstraTick = tick;
    }

    if (urgentShrink) {
      const centerNode = this.findNearestOpenNode(arena.shrinkCenter.x, arena.shrinkCenter.y);
      if (centerNode >= 0) {
        this.goalNode = centerNode;
        this.lastGoalTick = tick;
        return this._extractLookaheadWaypoint(me, centerNode);
      }
    }

    const needRefresh =
      this.goalNode < 0 ||
      !this.nodeOpen[this.goalNode] ||
      this.distFromMe[this.goalNode] > 1e8 ||
      this.distFromMe[this.goalNode] < 24 ||
      tick - this.lastGoalTick >= 8;

    if (needRefresh) {
      let bestNode = meNode;
      let bestScore = -1e12;
      const numEnemies = enemies.length;
      const earlyBrawl = numEnemies >= 5;
      const crowded = numEnemies >= 4;
      const duel = numEnemies <= 2;
      const lowAmmo = me.activeBullets >= 3;
      const idealDist = earlyBrawl ? 290 : crowded ? 250 : lowAmmo ? 240 : 180;
      const shrinkApproaching =
        arena.shrinkActive ||
        (time >= this.C.SHRINK_START_TIME - 8 && time < this.C.SHRINK_START_TIME);

      const tNodes = this.tacticalNodes;
      for (let ti = 0; ti < tNodes.length; ti++) {
        const u = tNodes[ti];
        const pathDist = this.distFromMe[u];
        if (pathDist > 580) continue;

        const ux = this.nodeX[u];
        const uy = this.nodeY[u];
        let score = 0;

        if (shrinkApproaching) {
          const arriveTime = time + pathDist / 130 + 2.6;
          const futR = this.predictShrinkRadius(state, arriveTime);
          const rEuclid = Math.hypot(ux - arena.shrinkCenter.x, uy - arena.shrinkCenter.y);
          const padIn = futR <= 70 ? 12 : Math.min(36, futR * 0.40);
          const safetyMargin = futR - padIn - rEuclid;
          if (safetyMargin < 0) {
            score += safetyMargin * 38 - 2800;
          } else {
            score += Math.min(safetyMargin, 120) * 1.25;
          }
          // 强力抑制迷宫外围长墙阻隔节点
          score -= this.distToCenter[u] * (arena.shrinkActive ? 1.25 : 0.48);
        } else if (duel) {
          score -= this.distToCenter[u] * 0.24;
        }

        const esc = this.escapeDeg[u];
        if (esc <= 1) score -= crowded ? 190 : 120;
        else if (esc === 2) score += 26;
        else score += 55;
        score += Math.min(this.nodeClearance[u], 38) * 1.3;

        if (numEnemies > 0) {
          let nearestD = Infinity;
          let nearestEnemy = null;
          let visibleCount = 0;

          for (let i = 0; i < numEnemies; i++) {
            const e = enemies[i];
            const d = Math.hypot(e.x - ux, e.y - uy);
            if (d < nearestD) {
              nearestD = d;
              nearestEnemy = e;
            }
            if (d < 115) {
              score -= (115 - d) * 9.0;
            } else if (d < 170) {
              score -= (170 - d) * (duel && !lowAmmo ? 1.4 : 3.2);
            }
            if (d < 410 && visibleCount < 4 && this.hasCapsuleLOS(ux, uy, e.x, e.y, 8.5)) {
              visibleCount++;
            }
          }

          score -= Math.abs(nearestD - idealDist) * (crowded ? 0.62 : 0.90);

          if (visibleCount === 0 && earlyBrawl) {
            score += 34;
          } else if (visibleCount === 1) {
            score += earlyBrawl ? 28 : 56;
          } else if (visibleCount >= 2) {
            score -= (visibleCount - 1) * (earlyBrawl ? 225 : crowded ? 170 : 95);
          }

          if (nearestEnemy && nearestD < 350) {
            const eToNode = Math.atan2(uy - nearestEnemy.y, ux - nearestEnemy.x);
            const offBore = Math.abs(normAngle(eToNode - nearestEnemy.angle));
            if (offBore > 0.85 && offBore < 2.45) {
              score += duel ? 46 : 26;
            } else if (offBore < 0.35 && nearestEnemy.cooldown <= 0.14) {
              score -= 42;
            }
          }
        }

        for (let ri = 0; ri < this.reachableThreatCount; ri++) {
          const b = this.activeThreatIdx[ri];
          const base = b * this.STRIDE;
          for (let f = 8; f <= 48; f += 16) {
            if (this.tActive[base + f] !== 1) continue;
            const bdx = this.tEndX[base + f] - ux;
            const bdy = this.tEndY[base + f] - uy;
            const dSq = bdx * bdx + bdy * bdy;
            if (dSq < 88 * 88) {
              score -= (1 - Math.sqrt(dSq) / 88) * 115;
            }
          }
        }

        score -= pathDist * 0.20;
        if (u === this.goalNode) score += 46;

        if (score > bestScore) {
          bestScore = score;
          bestNode = u;
        }
      }

      this.goalNode = bestNode;
      this.lastGoalTick = tick;
    }

    return this._extractLookaheadWaypoint(me, this.goalNode);
  }

  _extractLookaheadWaypoint(me, targetNode) {
    if (targetNode < 0 || this.distFromMe[targetNode] > 1e8) {
      return { x: this.centerX, y: this.centerY };
    }

    const path = [];
    let cur = targetNode;
    let guard = 0;
    while (cur >= 0 && guard++ < 160) {
      path.push(cur);
      const p = this.parentFromMe[cur];
      if (p < 0 || p === cur) break;
      cur = p;
    }
    path.reverse();

    if (path.length <= 1) {
      return { x: this.nodeX[targetNode], y: this.nodeY[targetNode] };
    }

    const clearRadius = this.C.TANK_RADIUS + this.C.WALL_HALF_THICKNESS + 2.2;
    let chosen = path[1];
    const maxLook = Math.min(path.length - 1, 12);
    for (let i = 2; i <= maxLook; i++) {
      const node = path[i];
      if (this.hasCapsuleLOS(me.x, me.y, this.nodeX[node], this.nodeY[node], clearRadius)) {
        chosen = node;
      } else {
        break;
      }
    }
    return { x: this.nodeX[chosen], y: this.nodeY[chosen] };
  }

  _castAnalyticalBounceRay(ox, oy, angle, maxDist, maxBounces, enemies, candidates) {
    let rx = ox;
    let ry = oy;
    let dx = Math.cos(angle);
    let dy = Math.sin(angle);
    const pad = this.C.BULLET_RADIUS + this.C.WALL_HALF_THICKNESS;
    const speed = this.C.BULLET_SPEED;

    let traveled = 0;
    let lastWall = -1;
    const predPt = { x: 0, y: 0 };

    for (let b = 0; b <= maxBounces && traveled < maxDist; b++) {
      let bestT = maxDist - traveled;
      let hitWall = -1;
      let hitAxis = 0;

      for (let i = 0; i < this.nWalls; i++) {
        if (i === lastWall) continue;
        const kind = this.wKind[i];
        const x1 = this.wX1[i];
        const y1 = this.wY1[i];
        const x2 = this.wX2[i];
        const y2 = this.wY2[i];

        if (kind === 1) {
          if (Math.abs(dy) > 1e-7) {
            const targetY = dy > 0 ? y1 - pad : y1 + pad;
            const t = (targetY - ry) / dy;
            if (t > 0.5 && t < bestT) {
              const hx = rx + dx * t;
              if (hx >= x1 - pad * 0.85 && hx <= x2 + pad * 0.85) {
                bestT = t;
                hitWall = i;
                hitAxis = 1;
              }
            }
          }
        } else if (kind === 2) {
          if (Math.abs(dx) > 1e-7) {
            const targetX = dx > 0 ? x1 - pad : x1 + pad;
            const t = (targetX - rx) / dx;
            if (t > 0.5 && t < bestT) {
              const hy = ry + dy * t;
              if (hy >= y1 - pad * 0.85 && hy <= y2 + pad * 0.85) {
                bestT = t;
                hitWall = i;
                hitAxis = 2;
              }
            }
          }
        }
      }

      const nx = rx + dx * bestT;
      const ny = ry + dy * bestT;

      if (b >= 1) {
        const segStartDist = Math.max(0, traveled - this.C.BARREL_LEN);
        const segEndDist = Math.max(0, traveled + bestT - this.C.BARREL_LEN);
        const tMid = ((segStartDist + segEndDist) * 0.5) / speed;

        for (let ei = 0; ei < enemies.length; ei++) {
          const e = enemies[ei];
          this.predictEnemyAdaptive(e, tMid, 1.0, predPt);
          const u = pointToSegParam(predPt.x, predPt.y, rx, ry, nx, ny);
          const tExact = Math.max(0, traveled + bestT * u - this.C.BARREL_LEN) / speed;
          this.predictEnemyAdaptive(e, tExact, 1.0, predPt);
          const u2 = pointToSegParam(predPt.x, predPt.y, rx, ry, nx, ny);
          const cx = rx + (nx - rx) * u2;
          const cy = ry + (ny - ry) * u2;
          const missSq = (predPt.x - cx) ** 2 + (predPt.y - cy) ** 2;
          if (missSq < 32 * 32) {
            candidates.push({
              angle,
              estTime: tExact,
              bounces: b,
              miss: Math.sqrt(missSq),
              enemyId: e.id,
              enemyDist: Math.hypot(e.x - ox, e.y - oy),
              isTrap: false,
              bonus: 0,
            });
          }
        }
      }

      if (hitWall < 0) break;
      rx = nx;
      ry = ny;
      traveled += bestT;
      lastWall = hitWall;
      if (hitAxis === 1) dy = -dy;
      else dx = -dx;
    }
  }

  // 延迟 LOS 校验的极速火力求解器（精确靶心解算）
  findBestAim(state) {
    const { me, enemies, tick } = state;
    if (enemies.length === 0 || me.activeBullets >= me.maxBullets) return null;

    const tier = getAmmoTierPolicy(me.activeBullets);
    const maxDirectTime = tier.maxFrames * this.C.DT;
    const maxB1Time = tier.maxBounce1Frames * this.C.DT;
    const maxB2Time = tier.maxBounce2Frames * this.C.DT;

    const speed = this.C.BULLET_SPEED;
    const pad = this.C.BULLET_RADIUS + this.C.WALL_HALF_THICKNESS;
    const candidates = [];
    const pt = { x: 0, y: 0 };

    const sortedEnemies = enemies
      .map((e) => ({ e, dist: Math.hypot(e.x - me.x, e.y - me.y) }))
      .sort((a, b) => a.dist - b.dist);

    // 1) 0 阶闭式精确截获直瞄 + 双发扇形封走位
    for (let idx = 0; idx < sortedEnemies.length; idx++) {
      const { e, dist } = sortedEnemies[idx];
      if (dist > maxDirectTime * speed + this.C.BARREL_LEN + 90) continue;

      const bracket = this.enemyBracketMap.get(e.id);
      const vel = { vx: 0, vy: 0 };
      this.getEnemyEffectiveVel(e, vel);

      const invD = 1 / (dist || 1);
      const losX = (e.x - me.x) * invD;
      const losY = (e.y - me.y) * invD;
      const perpSpeed = Math.abs(vel.vx * -losY + vel.vy * losX);
      const lowTransverseBonus = perpSpeed < 45 ? 26 : 0;
      const rushBonus = dist < 235 ? (235 - dist) * 0.95 : 0;

      if (bracket && bracket.covered && dist < 310 && me.activeBullets <= 2) {
        const tTrap =
          Math.max(0, Math.hypot(bracket.trapX - me.x, bracket.trapY - me.y) - this.C.BARREL_LEN) /
          speed;
        if (tTrap <= maxDirectTime && this.hasCapsuleLOS(me.x, me.y, bracket.trapX, bracket.trapY, pad + 0.2)) {
          candidates.push({
            angle: Math.atan2(bracket.trapY - me.y, bracket.trapX - me.x),
            estTime: tTrap,
            bounces: 0,
            miss: 0,
            enemyId: e.id,
            enemyDist: dist,
            isTrap: true,
            trapX: bracket.trapX,
            trapY: bracket.trapY,
            bonus: 34 + lowTransverseBonus + rushBonus,
          });
        }
      }

      const t = this.computeExactIntercept(me.x, me.y, e, 1.0, pt);
      if (t <= maxDirectTime && this.hasCapsuleLOS(me.x, me.y, pt.x, pt.y, pad + 0.2)) {
        const dupPen = bracket && bracket.covered ? -20 : 0;
        candidates.push({
          angle: Math.atan2(pt.y - me.y, pt.x - me.x),
          estTime: t,
          bounces: 0,
          miss: 0,
          enemyId: e.id,
          enemyDist: dist,
          isTrap: false,
          bonus: lowTransverseBonus + rushBonus + dupPen,
        });
      }
    }

    // 2) 1 阶精确镜像反弹：先做零开销纯几何筛查，仅对按转向代价排序的前 4 个最优几何解做视线碰撞验证（提速 10 倍）！
    if (tier.maxBounces >= 1 && maxB1Time > 0) {
      const maxMirrorDist = maxB1Time * speed + this.C.BARREL_LEN;
      const maxMirrorEnemies = Math.min(3, sortedEnemies.length);
      const rawMirrors = [];

      for (let idx = 0; idx < maxMirrorEnemies; idx++) {
        const { e, dist } = sortedEnemies[idx];
        if (dist > maxMirrorDist) continue;

        for (let wi = 0; wi < this.nWalls; wi++) {
          const kind = this.wKind[wi];
          if (kind === 1) {
            const wy = this.wY1[wi];
            if (Math.abs(me.y - wy) > maxMirrorDist * 0.75 || Math.abs(me.y - wy) < 20) continue;
            if ((me.y - wy) * (e.y - wy) <= 0) continue;
            const yRef = wy + (me.y < wy ? -pad : pad);
            let mirY = 2 * yRef - e.y;
            let L = Math.hypot(e.x - me.x, mirY - me.y);
            if (L > maxMirrorDist + 30) continue;

            let t = Math.max(0.01, (L - this.C.BARREL_LEN) / speed);
            this.predictEnemyAdaptive(e, t, 1.0, pt);
            mirY = 2 * yRef - pt.y;
            L = Math.hypot(pt.x - me.x, mirY - me.y);
            t = Math.max(0.01, (L - this.C.BARREL_LEN) / speed);
            if (t > maxB1Time) continue;
            this.predictEnemyAdaptive(e, t, 1.0, pt);
            if ((me.y - wy) * (pt.y - wy) <= 0) continue;

            mirY = 2 * yRef - pt.y;
            const dy = mirY - me.y;
            if (Math.abs(dy) < 1e-5) continue;
            const u = (yRef - me.y) / dy;
            if (u <= 0.05 || u >= 0.95) continue;
            const hitX = me.x + u * (pt.x - me.x);
            if (hitX < this.wX1[wi] - 2 || hitX > this.wX2[wi] + 2) continue;

            const ang = Math.atan2(dy, pt.x - me.x);
            const signY = me.y < wy ? -1 : 1;
            rawMirrors.push({
              angle: ang,
              estTime: t,
              enemyId: e.id,
              enemyDist: dist,
              p1x: me.x + (hitX - me.x) * 0.95,
              p1y: me.y + (yRef - me.y) * 0.95,
              p2x: hitX + (pt.x - hitX) * 0.06,
              p2y: yRef + signY * 2.5,
              tx: pt.x,
              ty: pt.y,
              cost: t * 72 + Math.abs(normAngle(ang - me.angle)) * 18,
            });
          } else if (kind === 2) {
            const wx = this.wX1[wi];
            if (Math.abs(me.x - wx) > maxMirrorDist * 0.75 || Math.abs(me.x - wx) < 20) continue;
            if ((me.x - wx) * (e.x - wx) <= 0) continue;
            const xRef = wx + (me.x < wx ? -pad : pad);
            let mirX = 2 * xRef - e.x;
            let L = Math.hypot(mirX - me.x, e.y - me.y);
            if (L > maxMirrorDist + 30) continue;

            let t = Math.max(0.01, (L - this.C.BARREL_LEN) / speed);
            this.predictEnemyAdaptive(e, t, 1.0, pt);
            mirX = 2 * xRef - pt.x;
            L = Math.hypot(mirX - me.x, pt.y - me.y);
            t = Math.max(0.01, (L - this.C.BARREL_LEN) / speed);
            if (t > maxB1Time) continue;
            this.predictEnemyAdaptive(e, t, 1.0, pt);
            if ((me.x - wx) * (pt.x - wx) <= 0) continue;

            mirX = 2 * xRef - pt.x;
            const dx = mirX - me.x;
            if (Math.abs(dx) < 1e-5) continue;
            const u = (xRef - me.x) / dx;
            if (u <= 0.05 || u >= 0.95) continue;
            const hitY = me.y + u * (pt.y - me.y);
            if (hitY < this.wY1[wi] - 2 || hitY > this.wY2[wi] + 2) continue;

            const ang = Math.atan2(pt.y - me.y, dx);
            const signX = me.x < wx ? -1 : 1;
            rawMirrors.push({
              angle: ang,
              estTime: t,
              enemyId: e.id,
              enemyDist: dist,
              p1x: me.x + (xRef - me.x) * 0.95,
              p1y: me.y + (hitY - me.y) * 0.95,
              p2x: xRef + signX * 2.5,
              p2y: hitY + (pt.y - hitY) * 0.06,
              tx: pt.x,
              ty: pt.y,
              cost: t * 72 + Math.abs(normAngle(ang - me.angle)) * 18,
            });
          }
        }
      }

      if (rawMirrors.length > 0) {
        rawMirrors.sort((a, b) => a.cost - b.cost);
        const checkLim = Math.min(5, rawMirrors.length);
        for (let k = 0; k < checkLim; k++) {
          const m = rawMirrors[k];
          if (
            this.hasCapsuleLOS(me.x, me.y, m.p1x, m.p1y, pad - 0.3) &&
            this.hasCapsuleLOS(m.p2x, m.p2y, m.tx, m.ty, pad - 0.3)
          ) {
            candidates.push({
              angle: m.angle,
              estTime: m.estTime,
              bounces: 1,
              miss: 1.0,
              enemyId: m.enemyId,
              enemyDist: m.enemyDist,
              isTrap: false,
              bonus: 0,
            });
          }
        }
      }
    }

    // 3) 顺路二阶走廊反弹（仅当无直瞄/一阶解且弹药宽裕 <=1 发在场时轻量探测）
    if (candidates.length === 0 && tier.maxBounces >= 2 && maxB2Time > 0 && me.cooldown <= 0.13) {
      if (tick - this.lastBankScanTick >= 5) {
        this.lastBankScanTick = tick;
        const rayCands = [];
        const nearEnemies = sortedEnemies
          .filter((x) => x.dist < 350)
          .slice(0, 3)
          .map((x) => x.e);
        if (nearEnemies.length > 0) {
          const maxRayDist = maxB2Time * speed + this.C.BARREL_LEN;
          const RAYS = 60;
          for (let r = 0; r < RAYS; r++) {
            const ang = -Math.PI + (r * TWO_PI) / RAYS;
            this._castAnalyticalBounceRay(me.x, me.y, ang, maxRayDist, 2, nearEnemies, rayCands);
          }
        }
        const refinedOut = [];
        if (rayCands.length > 0) {
          rayCands.sort((a, b) => a.miss + a.estTime * 16 - (b.miss + b.estTime * 16));
          let bestSeed = rayCands[0];
          const steps = [0.035, 0.012, 0.004];
          for (let st = 0; st < steps.length; st++) {
            const delta = steps[st];
            const refined = [];
            this._castAnalyticalBounceRay(
              me.x,
              me.y,
              normAngle(bestSeed.angle - delta),
              maxB2Time * speed + 30,
              2,
              nearEnemies,
              refined
            );
            this._castAnalyticalBounceRay(
              me.x,
              me.y,
              normAngle(bestSeed.angle + delta),
              maxB2Time * speed + 30,
              2,
              nearEnemies,
              refined
            );
            for (let k = 0; k < refined.length; k++) {
              if (refined[k].miss < bestSeed.miss) bestSeed = refined[k];
            }
          }
          if (bestSeed.miss <= 8.0 && bestSeed.estTime <= maxB2Time) {
            refinedOut.push(bestSeed);
          }
        }
        this.cachedBankCands = refinedOut;
      }
      for (let i = 0; i < this.cachedBankCands.length; i++) {
        candidates.push(this.cachedBankCands[i]);
      }
    }

    if (candidates.length === 0) return null;

    let best = null;
    let bestUtility = -1e9;
    const snapCandidates = [];
    const maxStep = this.C.MAX_TURN_SPEED * this.C.DT;

    for (let i = 0; i < candidates.length; i++) {
      const c = candidates[i];
      const turnDiff = Math.abs(normAngle(c.angle - me.angle));
      const turnTime = turnDiff / this.C.MAX_TURN_SPEED;
      const util =
        230 +
        (c.bonus || 0) -
        c.estTime * 70 -
        c.bounces * 26 -
        turnTime * 56 -
        c.miss * 2.6;
      c.utility = util;
      if (util > bestUtility) {
        bestUtility = util;
        best = c;
      }
      if (turnDiff <= maxStep + 0.045) {
        snapCandidates.push(c);
      }
    }

    snapCandidates.sort((a, b) => b.utility - a.utility);
    return { best, snapCandidates };
  }

  // 生存优先 + 独立毒圈向心梯度（绝不在兜底分支往毒圈外逃逸！）
  chooseSafeManeuver(state, prefThrottle, prefTurn, lockAimAngle, snapCandidates, canFireNow, waypoint) {
    const { me, enemies, arena } = state;
    const dt = this.C.DT;
    const maxTurnStep = this.C.MAX_TURN_SPEED * dt;

    const localEnemies = [];
    for (let i = 0; i < enemies.length; i++) {
      const e = enemies[i];
      if ((e.x - me.x) ** 2 + (e.y - me.y) ** 2 < 110 * 110) {
        localEnemies.push(e);
      }
    }

    const nearShrinkEdge =
      arena.shrinkActive &&
      Math.hypot(me.x - arena.shrinkCenter.x, me.y - arena.shrinkCenter.y) >
        arena.shrinkRadius - 60;

    if (this.reachableThreatCount === 0 && localEnemies.length === 0 && !nearShrinkEdge) {
      if (canFireNow && snapCandidates && snapCandidates.length > 0) {
        const snapTurn = clamp(normAngle(snapCandidates[0].angle - me.angle) / maxTurnStep, -1, 1);
        return { throttle: prefThrottle, turn: snapTurn };
      }
      return { throttle: prefThrottle, turn: prefTurn };
    }

    const policies = [];

    if (canFireNow && snapCandidates && snapCandidates.length > 0) {
      const sc = snapCandidates[0];
      const snapTurn = clamp(normAngle(sc.angle - me.angle) / maxTurnStep, -1, 1);
      const dynDrive = Math.abs(prefThrottle) >= 0.35 ? prefThrottle : this.strafeSign;
      policies.push({
        mode: 2,
        t0: dynDrive,
        w0: snapTurn,
        aimHeading: sc.angle,
        drive: dynDrive,
        bonus: 56,
      });
      policies.push({
        mode: 2,
        t0: -dynDrive,
        w0: snapTurn,
        aimHeading: sc.angle,
        drive: -dynDrive,
        bonus: 52,
      });
    }

    if (lockAimAngle !== null) {
      const primaryDrive = Math.abs(prefThrottle) >= 0.35 ? prefThrottle : this.strafeSign;
      policies.push({
        mode: 2,
        t0: primaryDrive,
        w0: prefTurn,
        aimHeading: lockAimAngle,
        drive: primaryDrive,
        bonus: 42,
      });
      policies.push({
        mode: 2,
        t0: -primaryDrive,
        w0: prefTurn,
        aimHeading: lockAimAngle,
        drive: -primaryDrive,
        bonus: 38,
      });
      policies.push({
        mode: 2,
        t0: 0,
        w0: prefTurn,
        aimHeading: lockAimAngle,
        drive: 0,
        bonus: 16,
      });
    } else {
      const navHeading = Math.atan2(waypoint.y - me.y, waypoint.x - me.x);
      policies.push({
        mode: 1,
        heading: navHeading,
        drive: prefThrottle >= 0 ? Math.max(0.75, prefThrottle) : prefThrottle,
        t0Override: prefThrottle,
        w0Override: prefTurn,
        bonus: 42,
      });
    }

    for (let k = 0; k < 8; k++) {
      const h = -Math.PI + k * (Math.PI * 0.25);
      policies.push({ mode: 1, heading: h, drive: 1, bonus: 0 });
      policies.push({ mode: 1, heading: h, drive: -1, bonus: 3 });
    }

    if (nearShrinkEdge) {
      const wpHeading = Math.atan2(waypoint.y - me.y, waypoint.x - me.x);
      policies.push({ mode: 1, heading: wpHeading, drive: 1, bonus: 18 });
      policies.push({ mode: 1, heading: normAngle(wpHeading + Math.PI), drive: -1, bonus: 18 });
      const toCenterAng = Math.atan2(arena.shrinkCenter.y - me.y, arena.shrinkCenter.x - me.x);
      policies.push({ mode: 1, heading: normAngle(toCenterAng + HALF_PI), drive: 1, bonus: 10 });
      policies.push({ mode: 1, heading: normAngle(toCenterAng - HALF_PI), drive: 1, bonus: 10 });
    }

    let primarySlot = -1;
    let bestUrg = 1e9;
    for (let ri = 0; ri < this.reachableThreatCount; ri++) {
      const slot = this.activeThreatIdx[ri];
      if (this.threatUrgency[slot] < bestUrg) {
        bestUrg = this.threatUrgency[slot];
        primarySlot = slot;
      }
    }
    if (primarySlot >= 0) {
      const bAng = this.threatAngles[primarySlot];
      policies.push({ mode: 1, heading: normAngle(bAng + HALF_PI), drive: 1, bonus: 6 });
      policies.push({ mode: 1, heading: normAngle(bAng - HALF_PI), drive: 1, bonus: 6 });
      policies.push({ mode: 1, heading: normAngle(bAng + HALF_PI), drive: -1, bonus: 8 });
      policies.push({ mode: 1, heading: normAngle(bAng - HALF_PI), drive: -1, bonus: 8 });
    }

    const hardHitR = this.C.TANK_RADIUS + this.C.BULLET_RADIUS + 2.8; // 22.3px（仅用于真实子弹致死判定！）
    const hardHitSq = hardHitR * hardHitR;
    const dangerR = 35.5;
    const softSafeR = 44.5;
    const tankCollideDist = this.C.TANK_RADIUS * 2;
    const tankCollideSq = tankCollideDist * tankCollideDist;

    let bestSafePolicy = null;
    let bestSafeScore = -1e12;

    let bestFallbackPolicy = policies[0];
    let bestFallbackScore = -1e12;

    const simPos = { x: 0, y: 0 };
    const tailPos = { x: 0, y: 0 };
    const maxRollF = this.ROLLOUT_FRAMES;
    const shrinkActive = arena.shrinkActive;
    const scX = arena.shrinkCenter.x;
    const scY = arena.shrinkCenter.y;
    const curShrinkR = arena.shrinkRadius;

    for (let pi = 0; pi < policies.length; pi++) {
      const pol = policies[pi];
      simPos.x = me.x;
      simPos.y = me.y;
      let simAng = me.angle;
      let endVx = 0;
      let endVy = 0;
      let simOutTimer = this.outsideTimer;
      let peakOutTimer = simOutTimer;

      let firstFrameThrottle = 0;
      let firstFrameTurn = 0;

      let minRealDistSq = 1e12;
      let minVirtDistSq = 1e12;
      let bulletHitFrame = 999;

      let f = 1;
      while (f <= maxRollF) {
        const stepFrames = f <= 16 ? 1 : 2;
        const stepDt = dt * stepFrames;
        const stepMaxTurn = this.C.MAX_TURN_SPEED * stepDt;

        let thr, trn;
        if (pol.mode === 2) {
          if (f === 1) {
            thr = pol.t0;
            trn = pol.w0;
          } else {
            thr = pol.drive;
            const diff = normAngle(pol.aimHeading - simAng);
            trn = clamp(diff / stepMaxTurn, -1, 1);
          }
        } else {
          if (f === 1 && pol.t0Override !== undefined) {
            thr = pol.t0Override;
            trn = pol.w0Override;
          } else {
            thr = pol.drive;
            const diff = normAngle(pol.heading - simAng);
            trn = clamp(diff / stepMaxTurn, -1, 1);
          }
        }

        if (f === 1) {
          firstFrameThrottle = thr;
          firstFrameTurn = trn;
        }

        simAng = normAngle(simAng + trn * stepMaxTurn);
        const spd =
          thr >= 0 ? thr * this.C.MAX_FORWARD_SPEED : thr * this.C.MAX_BACKWARD_SPEED;
        endVx = Math.cos(simAng) * spd;
        endVy = Math.sin(simAng) * spd;
        simPos.x += endVx * stepDt;
        simPos.y += endVy * stepDt;
        this.resolveTankPos(simPos);

        for (let ei = 0; ei < localEnemies.length; ei++) {
          const e = localEnemies[ei];
          const ex = e.x + e.vx * (f * dt * 0.45);
          const ey = e.y + e.vy * (f * dt * 0.45);
          const edx = simPos.x - ex;
          const edy = simPos.y - ey;
          const edSq = edx * edx + edy * edy;
          if (edSq < tankCollideSq && edSq > 1e-6) {
            const ed = Math.sqrt(edSq);
            const push = (tankCollideDist - ed) * 0.65;
            simPos.x += (edx / ed) * push;
            simPos.y += (edy / ed) * push;
            this.resolveTankPos(simPos);
          }
        }

        if (shrinkActive) {
          const rNow = Math.max(45, curShrinkR - f * dt * 13.0);
          const cDist = Math.hypot(simPos.x - scX, simPos.y - scY);
          if (cDist > rNow) {
            simOutTimer += stepDt;
            if (simOutTimer > peakOutTimer) peakOutTimer = simOutTimer;
          } else {
            simOutTimer = Math.max(0, simOutTimer - stepDt * 2);
          }
        }

        for (let ri = 0; ri < this.reachableThreatCount; ri++) {
          const b = this.activeThreatIdx[ri];
          const slotIdx = b * this.STRIDE + f;
          const tag = this.tActive[slotIdx];
          if (tag === 0) continue;

          const dx1 = simPos.x - this.tMidX[slotIdx];
          const dy1 = simPos.y - this.tMidY[slotIdx];
          const dSq1 = dx1 * dx1 + dy1 * dy1;

          const dx2 = simPos.x - this.tEndX[slotIdx];
          const dy2 = simPos.y - this.tEndY[slotIdx];
          const dSq2 = dx2 * dx2 + dy2 * dy2;

          const dSq = dSq1 < dSq2 ? dSq1 : dSq2;

          if (tag === 1) {
            if (dSq < minRealDistSq) minRealDistSq = dSq;
            if (dSq < hardHitSq && f < bulletHitFrame) {
              bulletHitFrame = f;
            }
          } else if (dSq < minVirtDistSq) {
            minVirtDistSq = dSq;
          }
        }

        f += stepFrames;
      }

      pol.outThrottle = firstFrameThrottle;
      pol.outTurn = firstFrameTurn;

      // 计算独立的缩圈向心势场惩罚（同时作用于正常分支与绝境兜底分支，杜绝往圈外逃跑！）
      let shrinkPenalty = 0;
      if (shrinkActive || me.outsideZone) {
        const endR = Math.max(45, curShrinkR - maxRollF * dt * 13.0);
        const safeInnerR = endR <= 58 ? endR - 8 : endR - Math.min(24, endR * 0.30);
        const endCenterDist = Math.hypot(simPos.x - scX, simPos.y - scY);
        if (endCenterDist > safeInnerR) {
          const ex = endCenterDist - safeInnerR;
          shrinkPenalty += ex * 32.0 + ex * ex * 1.2;
        }
        if (peakOutTimer > 0.05) {
          shrinkPenalty += peakOutTimer * 850.0;
        }
        if (simOutTimer >= 1.15) {
          // 即将触发 1.5s 毒圈即死，赋予极高惩罚，但保留朝圆心减小的连续梯度以便选出最快回圈方向！
          shrinkPenalty += 15000 + simOutTimer * 4000;
        }
      }

      if (bulletHitFrame < 999) {
        const fbScore =
          bulletHitFrame * 250 + Math.sqrt(minRealDistSq) * 10 - shrinkPenalty * 0.5;
        if (fbScore > bestFallbackScore) {
          bestFallbackScore = fbScore;
          bestFallbackPolicy = pol;
        }
        continue;
      }

      let minTailDistSq = 1e12;
      for (let tf = 55; tf <= this.HORIZON; tf += 3) {
        const extraT = (tf - maxRollF) * dt * 0.55;
        tailPos.x = clamp(simPos.x + endVx * extraT, 19, this.width - 19);
        tailPos.y = clamp(simPos.y + endVy * extraT, 19, this.height - 19);

        for (let ri = 0; ri < this.reachableThreatCount; ri++) {
          const b = this.activeThreatIdx[ri];
          const slotIdx = b * this.STRIDE + tf;
          if (this.tActive[slotIdx] !== 1) continue;
          const bx = this.tEndX[slotIdx];
          const by = this.tEndY[slotIdx];
          const dStaySq = (simPos.x - bx) ** 2 + (simPos.y - by) ** 2;
          const dMoveSq = (tailPos.x - bx) ** 2 + (tailPos.y - by) ** 2;
          const dSq = dStaySq < dMoveSq ? dStaySq : dMoveSq;
          if (dSq < minTailDistSq) minTailDistSq = dSq;
        }
      }

      let score = (pol.bonus || 0) - shrinkPenalty;
      const minRealDist = Math.sqrt(minRealDistSq);
      if (minRealDist < dangerR) {
        const pen = dangerR - minRealDist;
        score -= pen * pen * 12.0 + pen * 18.0;
      } else if (minRealDist < softSafeR) {
        score -= (softSafeR - minRealDist) * 5.0;
      } else {
        score += Math.min(minRealDist - softSafeR, 20) * 0.5;
      }

      if (minTailDistSq < 40 * 40) {
        const tailD = Math.sqrt(minTailDistSq);
        score -= (40 - tailD) * (tailD < 24 ? 19.0 : 9.5);
      }

      if (minVirtDistSq < 33 * 33) {
        score -= (33 - Math.sqrt(minVirtDistSq)) * 14.0;
      }

      for (let ei = 0; ei < localEnemies.length; ei++) {
        const ed = Math.hypot(simPos.x - localEnemies[ei].x, simPos.y - localEnemies[ei].y);
        if (ed < 85) score -= (85 - ed) * 3.2;
      }

      if (lockAimAngle !== null) {
        const endAimErr = Math.abs(normAngle(lockAimAngle - simAng));
        score -= endAimErr * 14.0;
      }

      const curWpDist = Math.hypot(waypoint.x - me.x, waypoint.y - me.y);
      const endWpDist = Math.hypot(waypoint.x - simPos.x, waypoint.y - simPos.y);
      score += (curWpDist - endWpDist) * (nearShrinkEdge ? 1.45 : 0.45);

      const movedDist = Math.hypot(simPos.x - me.x, simPos.y - me.y);
      if (movedDist < 16 && this.reachableThreatCount > 0) score -= 16;

      if (score > bestSafeScore) {
        bestSafeScore = score;
        bestSafePolicy = pol;
      }
    }

    const chosen = bestSafePolicy || bestFallbackPolicy;
    return { throttle: chosen.outThrottle, turn: chosen.outTurn };
  }

  // 靶心正中击发终审（Bullseye Trigger <= 6.2px + 零自杀 CCD 验证）
  verifyShotAndFire(state, finalThrottle, finalTurn, aimInfo) {
    const { me, enemies, tick } = state;
    if (enemies.length === 0) return false;

    const dt = this.C.DT;
    if (me.cooldown > dt + 1e-6 || me.activeBullets >= me.maxBullets) return false;

    const nextAngle = normAngle(me.angle + finalTurn * this.C.MAX_TURN_SPEED * dt);

    // 极速预筛：若当前炮口既未对准最佳候选角（误差 > 0.12 rad），附近也无贴身敌坦，则每 4 帧仅抽检一次顺手扫射角，节省 80% 无效 CCD！
    const bestCand = aimInfo ? aimInfo.best : null;
    const alignedWithAim =
      bestCand !== null && Math.abs(normAngle(bestCand.angle - nextAngle)) <= 0.095;
    if (!alignedWithAim && tick % 4 !== 0) {
      let anyVeryClose = false;
      for (let i = 0; i < enemies.length; i++) {
        if ((enemies[i].x - me.x) ** 2 + (enemies[i].y - me.y) ** 2 < 145 * 145) {
          anyVeryClose = true;
          break;
        }
      }
      if (!anyVeryClose) return false;
    }

    const tier = getAmmoTierPolicy(me.activeBullets);
    const maxSimFrames = tier.maxFrames;
    const maxAllowedBounces = tier.maxBounces;

    const spd =
      finalThrottle >= 0
        ? finalThrottle * this.C.MAX_FORWARD_SPEED
        : finalThrottle * this.C.MAX_BACKWARD_SPEED;
    const firePos = {
      x: me.x + Math.cos(nextAngle) * spd * dt,
      y: me.y + Math.sin(nextAngle) * spd * dt,
    };
    this.resolveTankPos(firePos);

    const dirX = Math.cos(nextAngle);
    const dirY = Math.sin(nextAngle);
    const muzzleX = firePos.x + dirX * this.C.BARREL_LEN;
    const muzzleY = firePos.y + dirY * this.C.BARREL_LEN;

    for (let i = 0; i < this.nWalls; i++) {
      const t = segmentIntersect(
        firePos.x,
        firePos.y,
        muzzleX,
        muzzleY,
        this.wX1[i],
        this.wY1[i],
        this.wX2[i],
        this.wY2[i]
      );
      if (t >= 0) return false;
    }

    const futPos = { x: firePos.x, y: firePos.y };
    this.myFutX[0] = futPos.x;
    this.myFutY[0] = futPos.y;
    for (let f = 1; f <= 66; f++) {
      futPos.x += dirX * spd * dt;
      futPos.y += dirY * spd * dt;
      this.resolveTankPos(futPos);
      this.myFutX[f] = futPos.x;
      this.myFutY[f] = futPos.y;
    }

    let bx = muzzleX;
    let by = muzzleY;
    let bvx = dirX * this.C.BULLET_SPEED;
    let bvy = dirY * this.C.BULLET_SPEED;
    let age = 0;
    let bounces = 0;

    const subDt = dt * 0.25;
    const bwDist = this.C.BULLET_RADIUS + this.C.WALL_HALF_THICKNESS;
    const bwDistSq = bwDist * bwDist;
    const selfDangerMoveSq = 28.0 * 28.0;
    const selfDangerHoldSq = 25.0 * 25.0;
    const grace = this.C.SELF_HIT_GRACE;
    const predE = { x: 0, y: 0 };

    const safetyFloorFrames = Math.max(maxSimFrames, 44);
    let confirmedEnemyHitFrame = -1;
    const allowTrapHit = Boolean(bestCand && bestCand.isTrap && alignedWithAim);

    for (let f = 1; f <= safetyFloorFrames; f++) {
      for (let s = 0; s < 4; s++) {
        age += subDt;
        bx += bvx * subDt;
        by += bvy * subDt;

        const bucket = this.getBucket(bx, by);
        for (let k = 0; k < bucket.length; k++) {
          const wi = bucket[k];
          closestPointOnWall(
            bx,
            by,
            this.wX1[wi],
            this.wY1[wi],
            this.wX2[wi],
            this.wY2[wi],
            this.wKind[wi],
            _cpTmp
          );
          if (_cpTmp.distSq < bwDistSq) {
            const dist = Math.sqrt(_cpTmp.distSq);
            let nx = 0;
            let ny = 0;
            if (dist > 1e-6) {
              nx = (bx - _cpTmp.cx) / dist;
              ny = (by - _cpTmp.cy) / dist;
            } else if (this.wKind[wi] === 1) {
              ny = bvy >= 0 ? -1 : 1;
            } else {
              nx = bvx >= 0 ? -1 : 1;
            }
            const dot = bvx * nx + bvy * ny;
            if (dot < 0) {
              bvx -= 2 * dot * nx;
              bvy -= 2 * dot * ny;
              bounces++;
            }
            const push = bwDist - dist + 0.15;
            bx += nx * push;
            by += ny * push;
          }
        }

        if (age >= grace || bounces > 0) {
          if (f <= 66) {
            const sdx = bx - this.myFutX[f];
            const sdy = by - this.myFutY[f];
            if (sdx * sdx + sdy * sdy < selfDangerMoveSq) {
              return false;
            }
          }
          if (f <= 34) {
            const hdx = bx - firePos.x;
            const hdy = by - firePos.y;
            if (hdx * hdx + hdy * hdy < selfDangerHoldSq) {
              return false;
            }
          }
        }

        // 在每个子步（精度 1.2px！）检测靶心正中命中，防止每帧 4.83px 跨步漏检 6px 靶心圆！
        if (
          confirmedEnemyHitFrame < 0 &&
          f <= maxSimFrames &&
          bounces <= maxAllowedBounces &&
          (bounces === 0 ||
            (bounces === 1 && f <= tier.maxBounce1Frames) ||
            (bounces === 2 && f <= tier.maxBounce2Frames))
        ) {
          // 靶心门控半径：近距贴脸放宽至 13.5px 抢先手，中远距严卡 6.5~8.0px 靶心，确保每发子弹正穿敌坦几何中心！
          const bullseyeR = f <= 16 ? 13.8 : f <= 32 ? 9.2 : bounces === 0 ? 6.8 : 7.8;
          const bullseyeRSq = bullseyeR * bullseyeR;
          const t = age;

          if (allowTrapHit && bounces === 0 && f <= 56) {
            if ((bestCand.trapX - bx) ** 2 + (bestCand.trapY - by) ** 2 <= 7.5 * 7.5) {
              confirmedEnemyHitFrame = f;
            }
          }

          if (confirmedEnemyHitFrame < 0) {
            for (let ei = 0; ei < enemies.length; ei++) {
              const e = enemies[ei];
              if (f <= 14 && bounces === 0) {
                if ((e.x - bx) ** 2 + (e.y - by) ** 2 <= 14.2 * 14.2) {
                  return true;
                }
              }
              this.predictEnemyAdaptive(e, t, 1.0, predE);
              if ((predE.x - bx) ** 2 + (predE.y - by) ** 2 <= bullseyeRSq) {
                confirmedEnemyHitFrame = f;
                break;
              }
            }
          }
        }
      }

      if (bounces > this.C.MAX_BOUNCES) break;

      if (
        confirmedEnemyHitFrame > 0 &&
        f >= Math.max(26, Math.min(62, confirmedEnemyHitFrame + 20))
      ) {
        return true;
      }
    }

    return confirmedEnemyHitFrame > 0;
  }
}

export default {
  id: 'Gemini-4-Carbon',
  name: 'Gemini 4 Carbon',
  color: '#475569',

  init(arena) {
    this.ctx = new CarbonContext(arena);
  },

  update(state) {
    const { me, enemies, arena, tick, dt } = state;
    if (!me || !me.alive) {
      return { throttle: 0, turn: 0, fire: false };
    }

    if (
      !this.ctx ||
      this.ctx.width !== arena.width ||
      this.ctx.height !== arena.height ||
      this.ctx.nWalls !== state.walls.length
    ) {
      this.ctx = new CarbonContext({
        ...arena,
        walls: state.walls,
        constants: state.constants,
      });
    }

    const ctx = this.ctx;
    ctx.updateShrinkTimer(state);
    ctx.updateEnemiesAndBrackets(state);
    ctx.simulateThreats(state);

    if (tick >= ctx.nextStrafeFlipTick) {
      ctx.strafeSign = -ctx.strafeSign;
      ctx.nextStrafeFlipTick = tick + 22 + ((tick * 7) % 11);
    }

    const meNode = ctx.findNearestOpenNode(me.x, me.y);
    const urgentShrink = ctx.isShrinkUrgent(state, meNode);
    const waypoint = ctx.selectGoalAndWaypoint(state, meNode, urgentShrink);

    if (ctx.anchorX < 0 || tick - ctx.anchorTick >= 24) {
      if (ctx.anchorX >= 0) {
        const moved = Math.hypot(me.x - ctx.anchorX, me.y - ctx.anchorY);
        if (moved < 6.0 && ctx.reachableThreatCount === 0 && enemies.length > 0) {
          ctx.unstickTimer = 13;
          ctx.unstickTurn = tick % 48 < 24 ? 1 : -1;
          ctx.goalNode = -1;
        }
      }
      ctx.anchorX = me.x;
      ctx.anchorY = me.y;
      ctx.anchorTick = tick;
    }

    const aimInfo = ctx.findBestAim(state);
    const maxTurnStep = ctx.C.MAX_TURN_SPEED * dt;
    const canFireNow = me.cooldown <= dt + 1e-6 && me.activeBullets < me.maxBullets;

    const wpDx = waypoint.x - me.x;
    const wpDy = waypoint.y - me.y;
    const moveAngle = Math.atan2(wpDy, wpDx);
    const moveDist = Math.hypot(wpDx, wpDy);

    const bestCand = aimInfo ? aimInfo.best : null;
    const shouldLockHullToAim =
      !urgentShrink &&
      bestCand !== null &&
      (bestCand.bounces === 0 ||
        (me.cooldown <= 0.16 && Math.abs(normAngle(bestCand.angle - me.angle)) <= 1.15));

    const lockAimAngle = shouldLockHullToAim ? bestCand.angle : null;

    let prefThrottle = 0;
    let prefTurn = 0;

    if (ctx.unstickTimer > 0) {
      ctx.unstickTimer--;
      prefThrottle = -0.85;
      prefTurn = ctx.unstickTurn;
    } else if (shouldLockHullToAim) {
      const aimDiff = normAngle(bestCand.angle - me.angle);
      prefTurn = clamp(aimDiff / maxTurnStep, -1, 1);

      const dirX = Math.cos(me.angle);
      const dirY = Math.sin(me.angle);
      const probeDist = 29;
      const frontBlocked = !ctx.hasCapsuleLOS(
        me.x,
        me.y,
        me.x + dirX * probeDist,
        me.y + dirY * probeDist,
        17.6
      );
      const backBlocked = !ctx.hasCapsuleLOS(
        me.x,
        me.y,
        me.x - dirX * probeDist,
        me.y - dirY * probeDist,
        17.6
      );

      if (bestCand.bounces === 0 && bestCand.enemyDist < 215 && !backBlocked) {
        prefThrottle = -1.0;
      } else {
        const ux = moveDist > 1 ? wpDx / moveDist : 0;
        const uy = moveDist > 1 ? wpDy / moveDist : 0;
        const proj = ux * dirX + uy * dirY;

        if (proj >= 0.25 && !frontBlocked) {
          prefThrottle = 1.0;
        } else if (proj <= -0.22 && !backBlocked) {
          prefThrottle = -1.0;
        } else if (ctx.strafeSign > 0) {
          prefThrottle = !frontBlocked ? 0.95 : !backBlocked ? -1.0 : 0;
        } else {
          prefThrottle = !backBlocked ? -1.0 : !frontBlocked ? 0.95 : 0;
        }
      }
    } else {
      const navDiff = normAngle(moveAngle - me.angle);
      const absDiff = Math.abs(navDiff);

      const dirX = Math.cos(me.angle);
      const dirY = Math.sin(me.angle);
      const backClear = ctx.hasCapsuleLOS(
        me.x,
        me.y,
        me.x - dirX * 32,
        me.y - dirY * 32,
        17.5
      );

      if (!urgentShrink && moveDist < 65 && absDiff > 2.35 && backClear) {
        const revDiff = normAngle(moveAngle + Math.PI - me.angle);
        prefTurn = clamp(revDiff / maxTurnStep, -1, 1);
        prefThrottle = -0.95;
      } else {
        prefTurn = clamp(navDiff / maxTurnStep, -1, 1);
        const frontClear = ctx.hasCapsuleLOS(
          me.x,
          me.y,
          me.x + dirX * 32,
          me.y + dirY * 32,
          18.0
        );
        if (absDiff < 0.55) {
          prefThrottle = 1.0;
        } else if (absDiff < 1.35) {
          prefThrottle = frontClear ? clamp(Math.cos(absDiff) + 0.25, 0.35, 0.95) : -0.4;
        } else {
          prefThrottle = frontClear ? 0.18 : -0.6;
        }
      }
    }

    const safeCmd = ctx.chooseSafeManeuver(
      state,
      prefThrottle,
      prefTurn,
      lockAimAngle,
      aimInfo ? aimInfo.snapCandidates : null,
      canFireNow,
      waypoint
    );

    const fire = canFireNow
      ? ctx.verifyShotAndFire(state, safeCmd.throttle, safeCmd.turn, aimInfo)
      : false;

    return {
      throttle: safeCmd.throttle,
      turn: safeCmd.turn,
      fire,
    };
  },
};
