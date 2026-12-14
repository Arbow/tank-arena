// GPT 6.3Astra · Tank Arena
// 所有缓存都属于单局。决策只用公开快照，不依赖帧率、时钟或随机数。
const PI = Math.PI;
const clamp = (x, lo, hi) => Math.max(lo, Math.min(hi, x));
const sq = x => x * x;
const length = (x, y) => Math.sqrt(x * x + y * y);
function wrap(a) {
  while (a > PI) a -= 2 * PI;
  while (a < -PI) a += 2 * PI;
  return a;
}

// 每块只保留有可能接触到的墙，保留原顺序，尤其是相交的两段墙。
function geometry(arena) {
  const { width, height, constants: C } = arena;
  const body = C.TANK_RADIUS + C.WALL_HALF_THICKNESS;
  const shell = C.BULLET_RADIUS + C.WALL_HALF_THICKNESS;
  const block = 32, nx = Math.ceil(width / block), ny = Math.ceil(height / block);
  const bins = Array.from({length: nx * ny}, () => []);
  const walls = arena.walls.map(w => {
    const dx = w.x2 - w.x1, dy = w.y2 - w.y1;
    return {
      ...w, dx, dy, len2: dx * dx + dy * dy || 1,
      left: Math.min(w.x1, w.x2), right: Math.max(w.x1, w.x2),
      top: Math.min(w.y1, w.y2), bottom: Math.max(w.y1, w.y2)
    };
  });
  const ix = x => clamp(Math.floor(x / block), 0, nx - 1);
  const iy = y => clamp(Math.floor(y / block), 0, ny - 1);
  for (const w of walls) {
    for (let y = iy(w.top - body - 3); y <= iy(w.bottom + body + 3); y++)
      for (let x = ix(w.left - body - 3); x <= ix(w.right + body + 3); x++)
        bins[y * nx + x].push(w);
  }

  // 线段对膨胀后的轴对齐墙体。仅规划时保守地把圆角当方角。
  function clear(x, y, X, Y, r, skip = null) {
    const dx = X - x, dy = Y - y;
    const l = Math.min(x, X) - r, h = Math.max(x, X) + r;
    const t = Math.min(y, Y) - r, b = Math.max(y, Y) + r;
    for (const w of walls) {
      if (w === skip || w.left > h || w.right < l || w.top > b || w.bottom < t) continue;
      if (!dx || !dy) return false;
      const u = (w.left - r - x) / dx, v = (w.right + r - x) / dx;
      const a = (w.top - r - y) / dy, z = (w.bottom + r - y) / dy;
      if (Math.max(0, Math.min(u, v), Math.min(a, z)) <=
          Math.min(1, Math.max(u, v), Math.max(a, z))) return false;
    }
    return true;
  }

  // 车体先移动再被墙推开，沿墙滑动的速度会和输入速度不同。
  function slide(p) {
    let x = p.x, y = p.y;
    for (let pass = 0; pass < 3; pass++) {
      let moved = false;
      const near = bins[iy(y) * nx + ix(x)];
      for (let k = 0; k < near.length; k++) {
        const w = near[k];
        const dx = x - clamp(x, w.left, w.right), dy = y - clamp(y, w.top, w.bottom);
        const d2 = dx * dx + dy * dy;
        if (d2 >= body * body || d2 < 1e-12) continue;
        const f = body / Math.sqrt(d2) - 1;
        x += f * dx;
        y += f * dy;
        moved = true;
      }
      if (!moved) break;
    }
    p.x = clamp(x, body, width - body);
    p.y = clamp(y, body, height - body);
  }

  // 与本场引擎一致的四个子步。墙端点用最近点法线，不能只翻转一个速度分量。
  const h = C.DT / 4;
  function fly(p) {
    let x = p.x, y = p.y, vx = p.vx, vy = p.vy;
    let count = 0, mx = 0, my = 0;
    for (let i = 0; i < 4; i++) {
      p.age += h;
      x += vx * h;
      y += vy * h;
      const near = bins[iy(y) * nx + ix(x)];
      for (let k = 0; k < near.length; k++) {
        const w = near[k];
        const u = clamp(((x - w.x1) * w.dx + (y - w.y1) * w.dy) / w.len2, 0, 1);
        let a = x - (w.x1 + u * w.dx), b = y - (w.y1 + u * w.dy);
        const d2 = a * a + b * b;
        if (d2 >= shell * shell) continue;
        const d = Math.sqrt(d2);
        if (d > 1e-6) { a /= d; b /= d; }
        else if (w.dx) { a = 0; b = vy >= 0 ? -1 : 1; }
        else { a = vx >= 0 ? -1 : 1; b = 0; }
        const dot = vx * a + vy * b;
        if (dot < 0) {
          vx -= 2 * dot * a;
          vy -= 2 * dot * b;
          p.bounces++;
        }
        const push = shell - d + 0.15;
        x += a * push;
        y += b * push;
      }
      if (p.age >= C.BULLET_TTL || p.bounces > p.maxBounces) break;
      if (!p.mine || p.bounces || p.age >= C.SELF_HIT_GRACE) {
        mx += x;
        my += y;
        count++;
      }
    }
    p.x = x; p.y = y; p.vx = vx; p.vy = vy;
    p.mx = count ? mx / count : Infinity;
    p.my = count ? my / count : Infinity;
    return p.age < C.BULLET_TTL && p.bounces <= p.maxBounces;
  }
  return { walls, body, shell, clear, slide, fly };
}

// 半格节点在迷宫中离墙至少 23.75 像素。开阔地图也逐条验证边，不假设掩体在格线上。
function navigation(arena, g) {
  const step = arena.cellSize / 2, cols = arena.cols * 2, rows = arena.rows * 2;
  // 大开阔图中央通道的节点恰好与墙相切，物理判定允许相切。
  const nodes = [], pad = g.body - 0.001;
  for (let y = 0; y < rows; y++) {
    for (let x = 0; x < cols; x++) {
      const X = (x + 0.5) * step, Y = (y + 0.5) * step;
      nodes.push({ x: X, y: Y, id: nodes.length, edges: [], ok: g.clear(X, Y, X, Y, pad) });
    }
  }
  for (const u of nodes) {
    if (!u.ok) continue;
    for (const i of [u.id - 1, u.id - cols]) {
      const v = nodes[i];
      if (!v || !v.ok || Math.abs(u.x - v.x) > step || !g.clear(u.x, u.y, v.x, v.y, pad)) continue;
      u.edges.push(i);
      v.edges.push(u.id);
    }
  }

  // 反向 BFS。每对节点的距离、下一跳均在 init 中生成。
  const q = new Uint16Array(nodes.length);
  for (const end of nodes) {
    if (!end.ok) continue;
    const dist = end.dist = new Uint16Array(nodes.length).fill(65535);
    const next = end.next = new Uint16Array(nodes.length);
    q[0] = next[end.id] = end.id;
    dist[end.id] = 0;
    let n = 1;
    for (let i = 0; i < n; i++) {
      const j = q[i], edges = nodes[j].edges;
      for (let k = 0; k < edges.length; k++) {
        const v = edges[k];
        if (dist[v] !== 65535) continue;
        next[v] = j;
        dist[v] = dist[j] + 1;
        q[n++] = v;
      }
    }
  }
  // 从最终圈内的可达点反推每条路需要的最小圈半径。绕长墙时可能先向外走。
  const safe = { dist: new Uint16Array(nodes.length).fill(65535),
                 next: new Uint16Array(nodes.length), need: new Float64Array(nodes.length).fill(Infinity) };
  const used = new Uint8Array(nodes.length);
  for (const v of nodes) {
    v.r = length(v.x - arena.width / 2, v.y - arena.height / 2);
    if (v.ok && v.r < arena.constants.MIN_SHRINK_RADIUS) {
      safe.dist[v.id] = 0;
      safe.next[v.id] = v.id;
      safe.need[v.id] = v.r;
    }
  }
  for (;;) {
    let i = -1;
    for (const v of nodes) {
      const j = v.id;
      if (!used[j] && safe.need[j] < Infinity && (i < 0 || safe.need[j] < safe.need[i] ||
          (safe.need[j] === safe.need[i] && safe.dist[j] < safe.dist[i]))) i = j;
    }
    if (i < 0) break;
    used[i] = 1;
    for (const j of nodes[i].edges) {
      const need = Math.max(nodes[j].r, safe.need[i] + 6);
      if (need < safe.need[j] || (need === safe.need[j] && safe.dist[i] + 1 < safe.dist[j])) {
        safe.need[j] = need;
        safe.dist[j] = safe.dist[i] + 1;
        safe.next[j] = i;
      }
    }
  }
  function nearest(x, y) {
    const home = nodes[clamp(Math.floor(y / step), 0, rows - 1) * cols + clamp(Math.floor(x / step), 0, cols - 1)];
    if (home.ok && g.clear(x, y, home.x, home.y, g.body - 0.2)) return home;
    let best, cost = Infinity;
    for (const v of nodes) {
      if (!v.ok) continue;
      const d = sq(x - v.x) + sq(y - v.y);
      if (d < cost && g.clear(x, y, v.x, v.y, g.body * 0.69)) { best = v; cost = d; }
    }
    return best || nodes.find(v => v.ok);
  }
  function waypoint(m, start, end, dest) {
    if (g.clear(m.x, m.y, dest.x, dest.y, g.body - 0.1)) return dest;
    if (end.dist[start.id] === 65535) return start;
    let v = start, best = start;
    while (end.dist[v.id] > 0) {
      v = nodes[end.next[v.id]];
      if (!g.clear(m.x, m.y, v.x, v.y, g.body - 0.1)) break;
      best = v;
    }
    return best;
  }
  return { step, nearest, waypoint, safe };
}

// 轨迹按弹的编号复用。每帧核对实际坐标，弹消失后立即从危险列表剔除。
const H = 64, MASK = H - 1, LEAD = 110;
function dangerField(g, C) {
  const paths = new Map();
  const count = new Uint16Array(H + 1);
  const xs = Array.from(count, () => []);
  const ys = Array.from(count, () => []);
  const speed = C.MAX_FORWARD_SPEED * C.DT;
  let capacity = C.MAX_BOUNCES;

  function refresh(s) {
    count.fill(0);
    let threats = 0;
    for (const b of s.bullets) {
      capacity = b.maxBounces;
      if (sq(b.x - s.me.x) + sq(b.y - s.me.y) > sq((speed + C.BULLET_SPEED * C.DT) * H + 56)) continue;
      let path = paths.get(b.id);
      const at = s.tick & MASK;
      if (!path || path.last + 1 !== s.tick ||
          Math.abs(path.ex[at] - b.x) + Math.abs(path.ey[at] - b.y) > 0.015) {
        if (!path) {
          path = { x: new Float64Array(H), y: new Float64Array(H),
                   ex: new Float64Array(H), ey: new Float64Array(H) };
          paths.set(b.id, path);
        }
        path.end = s.tick;
        path.live = true;
        path.tail = { x: b.x, y: b.y, vx: b.vx, vy: b.vy, bounces: b.bounces,
                      maxBounces: b.maxBounces, age: b.age, mine: b.ownerId === s.me.id };
      }
      // 64 帧环形缓存。核对当前位置后才允许覆盖该槽，通常每发只需续算一帧。
      path.last = s.tick;
      while (path.live && path.end < s.tick + H) {
        const p = path.tail, i = ++path.end & MASK;
        path.live = g.fly(p);
        path.x[i] = p.mx;
        path.y[i] = p.my;
        path.ex[i] = p.x;
        path.ey[i] = p.y;
      }
      const end = path.end - s.tick;
      for (let t = 1; t <= end; t++) {
        const k = (s.tick + t) & MASK;
        const x = path.x[k], y = path.y[k];
        if (sq(x - s.me.x) + sq(y - s.me.y) > sq(speed * t + 45)) continue;
        const j = count[t]++;
        xs[t][j] = x;
        ys[t][j] = y;
        threats++;
      }
    }
    if (s.tick % 64 === 0) {
      for (const [id, p] of paths) if (p.last !== s.tick) paths.delete(id);
    }
    return threats;
  }
  return { count, xs, ys, refresh, get maxBounces() { return capacity; } };
}

function pilot(arena) {
  const C = arena.constants, g = geometry(arena), nav = navigation(arena, g);
  const field = dangerField(g, C), tracks = new Map();
  const turnStep = C.MAX_TURN_SPEED * C.DT;
  const forward = C.MAX_FORWARD_SPEED * C.DT, reverse = C.MAX_BACKWARD_SPEED * C.DT;
  const shotStep = C.BULLET_SPEED * C.DT, barrel = C.BARREL_LEN;
  const hit = C.TANK_RADIUS + C.BULLET_RADIUS;
  const margin = hit + 2.1;
  const foes = [], close = [];
  let lastAim = '', lastShot = -90, lastDrive = 0, oldTurn = 0, movingUntil = 0, waiting = 0;
  let me, tick, zone, center, radius, zoneNeed, remaining, shrinkStep;
  let outside = 0;
  const grace = C.OUTSIDE_GRACE_TIME / C.DT;

  // 速度使用实际位移校正，以免一直把贴墙的对手外推到墙后。
  function forecast(e, d) {
    let f = tracks.get(e.id);
    if (!f) {
      f = { x: new Float64Array(LEAD + 1), y: new Float64Array(LEAD + 1), rot: 0 };
      tracks.set(e.id, f);
    }
    const prev = f.e, continuous = prev && f.tick === tick - 1;
    const da = continuous ? wrap(e.angle - prev.angle) : 0;
    f.rot = da * 0.67 + f.rot * 0.33;
    f.tick = tick;
    f.e = e;
    f.d = d;
    f.x[0] = e.x;
    f.y[0] = e.y;
    let vx = e.vx * C.DT, vy = e.vy * C.DT;
    if (continuous) {
      vx = 0.18 * vx + 0.82 * (e.x - prev.x);
      vy = 0.18 * vy + 0.82 * (e.y - prev.y);
    }
    f.speed = length(vx, vy);
    f.armed = e.activeBullets < e.maxBullets;
    f.visible = g.clear(me.x, me.y, e.x, e.y, g.shell - 0.25);
    f.incoming = Math.abs(wrap(Math.atan2(me.y - e.y, me.x - e.x) - e.angle));
    const p = { x: e.x, y: e.y };
    const co = Math.cos(f.rot), si = Math.sin(f.rot);
    for (let i = 1; i <= LEAD; i++) {
      if (i <= 12) {
        const old = vx;
        vx = vx * co - vy * si;
        vy = vy * co + old * si;
      }
      p.x += vx;
      p.y += vy;
      g.slide(p);
      f.x[i] = p.x;
      f.y[i] = p.y;
    }
    return f;
  }

  // 以墙体有效碰撞面作镜像，用转身时间、冷却和飞行时间迭代提前量。
  function aimSolution() {
    let best = null, limit = 620;
    const delay = Math.max(0, me.cooldown / C.DT - 1);
    function consider(f, w, lead) {
      const e = f.e, horizontal = w && w.dy === 0;
      let plane = 0;
      if (w) {
        const offset = horizontal ? me.y - w.y1 : me.x - w.x1;
        if (Math.abs(offset) < g.shell + 1 || Math.abs(offset) * 2 > limit + f.d) return;
        plane = (horizontal ? w.y1 : w.x1) + Math.sign(offset) * (g.shell + 0.32);
      }
      let x = e.x, y = e.y, dx, dy, d, a, gap;
      for (let k = 0; k < (lead ? 4 : 1); k++) {
        dx = (w && !horizontal ? 2 * plane - x : x) - me.x;
        dy = (horizontal ? 2 * plane - y : y) - me.y;
        d = length(dx, dy);
        if (!k && d > limit + 55) return;
        a = Math.atan2(dy, dx);
        gap = Math.abs(wrap(a - me.angle));
        if (!lead || k === 3) break;
        const eta = Math.max(delay, gap / turnStep - 1) + Math.max(1, (d - barrel) / shotStep);
        const t = clamp(Math.round(eta), 1, LEAD);
        const leadWeight = !w && f.d < 145 && f.incoming < 0.65 ? 0.36 : 1;
        x = e.x + leadWeight * (f.x[t] - e.x);
        y = e.y + leadWeight * (f.y[t] - e.y);
      }
      const score = d + gap * 77 + (w ? 65 : 0) + (!lead ? 35 : 0)
        - (lastAim === e.id ? 28 : 0) + Math.min(30, f.speed * 14);
      if (score >= limit) return;
      if (w) {
        const u = horizontal ? (plane - me.y) / dy : (plane - me.x) / dx;
        if (!(u > 0 && u < 1) || d * u < barrel + 4) return;
        if (d * u < 91 && 2 * u * Math.abs(dx * dy) / d < 29) return;
        const bx = me.x + dx * u, by = me.y + dy * u;
        if (horizontal ? (bx < w.left + 2 || bx > w.right - 2) :
                         (by < w.top + 2 || by > w.bottom - 2)) return;
        if (!g.clear(me.x, me.y, bx, by, g.shell, w) || !g.clear(bx, by, x, y, g.shell, w)) return;
      } else if (!g.clear(me.x, me.y, x, y, g.shell - 0.1)) return;
      limit = score;
      best = { a, d, f, bank: !!w };
    }
    for (const f of foes) {
      if (f.d > limit + 90) continue;
      consider(f, null, true);
      if (f.visible && f.speed > 0.3) consider(f, null, false);
    }
    for (const f of foes) {
      if (f.d > limit || f.d > 430) continue;
      for (const w of g.walls) consider(f, w, true);
    }
    lastAim = best ? best.f.e.id : '';
    return best;
  }

  // 缩圈时估算绕墙剩余路程。进入安全半径之后才恢复正常追击。
  function objective(s, aim) {
    const start = nav.nearest(me.x, me.y);
    const mid = nav.safe.dist[start.id] < 65535 ? nav.safe : nav.nearest(center.x, center.y);
    const dc = length(me.x - center.x, me.y - center.y);
    const routeTime = mid.dist[start.id] * nav.step / 112;
    const speed = Math.max(0, (length(center.x, center.y) + 24 - C.MIN_SHRINK_RADIUS) /
                               Math.max(10, (s.arena.maxTime - C.SHRINK_START_TIME) * 0.85));
    const after = Math.max(0, C.SHRINK_START_TIME - s.time);
    shrinkStep = zone ? speed * C.DT : 0;
    const need = Math.max(dc, mid.need ? mid.need[start.id] : dc + routeTime * speed);
    const buffer = (zoneNeed ? 95 : 61) + Math.max(0, speed - 12) * routeTime;
    zoneNeed = (zone || (after > 0 && after < routeTime)) && dc > 38 &&
      (me.outsideZone || need + buffer > radius + speed * after);
    let end = mid, dest = center, min = Infinity;
    if (!zoneNeed) {
      for (const e of s.enemies) {
        const v = nav.nearest(e.x, e.y);
        const cost = v.dist[start.id] * nav.step + 0.25 * length(e.x - me.x, e.y - me.y)
          + (zone ? Math.max(0, length(e.x - center.x, e.y - center.y) - radius + 50) * 4 : 0);
        if (cost < min) { min = cost; dest = e; end = v; }
      }
    }
    if (!remaining && !zoneNeed) return { a: me.angle, drive: 0 };
    if (aim && !zoneNeed && (tick >= movingUntil || aim.f.d < 135) &&
        (aim.d < 415 || tick - lastShot < 55)) {
      const f = aim.f;
      const facing = f.incoming < 1.25 && f.visible;
      const empty = me.activeBullets >= me.maxBullets;
      const low = empty ? 211 : !f.armed && !aim.bank ? 71 : facing ? 172 : 93;
      let drive = f.d < low ? -1 : f.d > low + (f.armed ? 45 : 15) ? 1 : 0;
      if (aim.bank) drive = f.d < 120 && facing ? -1 : 0;
      if (Math.abs(wrap(aim.a - me.angle)) > 1.12) drive = 0;
      return { a: aim.a, drive };
    }
    const goal = nav.waypoint(me, start, end, dest);
    const d = length(goal.x - me.x, goal.y - me.y);
    let a = Math.atan2(goal.y - me.y, goal.x - me.x), drive = 1;
    if (Math.abs(wrap(a - me.angle)) > (zoneNeed ? 1.76 : 2.42)) {
      drive = -1;
      a = wrap(a + PI);
    }
    // 贴近拐角时先转到位，防止一边转一边退回上一个路径点。
    if (Math.abs(wrap(a - me.angle)) > (zoneNeed ? 0.12 : 0.51)) drive = 0;
    if (d < 3 && zoneNeed && (goal === center || !mid.dist[start.id])) drive = 0;
    return { a, drive, waypoint: goal };
  }

  // 同一批时间片上比较多条可操作的车体轨迹。实弹碰撞的代价高于所有走位偏好。
  const bestX = new Float64Array(H + 1), bestY = new Float64Array(H + 1);
  const px = new Float64Array(H + 1), py = new Float64Array(H + 1);
  const drives = [1, -1], rotations = [0, 9, -9, 20, -20, 34, -34, 57, -57];
  let saved = null;
  function maneuver(goal, hazards, ready, aim) {
    const requested = wrap(goal.a - me.angle) / turnStep;
    const nominal = clamp(requested, -1, 1);
    const canAim = aim && ready && Math.abs(wrap(aim.a - me.angle)) < turnStep + 0.06;
    const urgent = canAim && aim.d < 114 && !aim.bank && !me.outsideZone;
    const horizon = hazards ? H : 34;
    let best = Infinity, choice, safest = Infinity;
    const p = { x: 0, y: 0 };

    // 把近处即将开火的对手当成较低权重的风险，优先防范已经飞行的弹。
    for (const f of close) {
      const delay = Math.ceil(Math.max(f.e.cooldown / C.DT - 1, (f.incoming - 0.08) / turnStep, 0));
      f.delay = f.armed && f.visible ? delay : 100;
      if (f.delay > 13) continue;
      const dx = me.x - f.x[delay], dy = me.y - f.y[delay];
      const len = Math.max(1, length(dx, dy));
      f.ux = dx / len;
      f.uy = dy / len;
      f.eta = delay + (len - barrel) / shotStep;
    }

    function evaluate(rot, drive, change = H + 1, next = 0) {
      const first = clamp(rot, -1, 1);
      const steering = Math.abs(first - nominal);
      let cost = (drive === goal.drive ? 0 : goal.drive && drive ? 8 : 4)
        + steering * (urgent ? 95 : canAim ? 21 : 3) + Math.min(25, Math.abs(rot - requested)) * 0.31
        + (drive !== lastDrive ? 1.2 : 0) + Math.abs(first - oldTurn) * 0.4;
      if (zoneNeed) cost *= me.outsideZone ? 3 : 1.6;
      if (cost > best) return;
      let risk = 0, exposure = 0, duel = 0, edge = 0, pressure = 0;
      let timer = outside;
      p.x = me.x; p.y = me.y;
      const sign = Math.sign(rot), steps = Math.abs(rot);
      let vx = 0, vy = 0;
      let v = drive > 0 ? drive * forward : drive * reverse;
      for (let t = 1; t <= horizon; t++) {
        if (t === change) v = next > 0 ? next * forward : next * reverse;
        if (t <= steps + 1 || t === 1) {
          const a = me.angle + sign * Math.min(steps, t) * turnStep;
          vx = Math.cos(a);
          vy = Math.sin(a);
        }
        if (v) {
          p.x += vx * v;
          p.y += vy * v;
          g.slide(p);
        }
        px[t] = p.x;
        py[t] = p.y;
        for (let i = 0; i < field.count[t]; i++) {
          const d2 = sq(p.x - field.xs[t][i]) + sq(p.y - field.ys[t][i]);
          if (d2 > 40 * 40) continue;
          const d = Math.sqrt(d2), weight = 1 - t * 0.012;
          if (d < margin) {
            const danger = (d <= hit ? 60000 : 7000) * weight + (margin - d) * 8;
            risk = Math.max(risk, danger);
          } else {
            const near = sq(40 - d) * 0.42 * weight;
            risk = Math.max(risk, near);
            exposure += 0.036 * near;
          }
        }
        if (cost + risk + exposure + edge + duel + pressure > best) return;
        if (t <= 40 && !(t % 2)) {
          for (let i = 0; i < close.length; i++) {
            const f = close[i];
            if (t % 6 === 0 && t <= 30 && f.visible && (f.armed || me.activeBullets === me.maxBullets)) {
              const dist = length(p.x - f.x[t], p.y - f.y[t]);
              const danger = f.incoming < 1.25 ? 145 : 88;
              pressure = Math.max(pressure, (danger - dist) * (zoneNeed ? 0.25 : 0.85));
            }
            if (f.delay > 13) continue;
            if (Math.abs(f.eta - t) < 15 && t > f.delay) {
              const run = barrel + (t - f.delay - 0.4) * shotStep;
              const d = length(p.x - f.x[f.delay] - run * f.ux, p.y - f.y[f.delay] - run * f.uy);
              const factor = clamp((192 - f.d) / 75, 0, 1) * (1 - f.delay * 0.052);
              duel = Math.max(duel, Math.max(0, 32 - d) * factor * 4);
            }
          }
        }
        if (zone && t % 4 === 0) {
          const d = length(p.x - center.x, p.y - center.y);
          const gap = d - Math.max(C.MIN_SHRINK_RADIUS, radius - t * shrinkStep);
          timer = gap > 0 ? timer + 4 : Math.max(0, timer - 8);
          if (gap > 0) {
            const danger = timer >= grace ? 18000 + 80 * (timer - grace) :
              Math.max(0, timer - 26) * 0.9 + Math.max(0, timer - 61) * 7;
            edge = Math.max(edge, danger + gap * (zoneNeed ? 0.38 : 1.6));
          }
        }
      }
      if (zoneNeed && goal.waypoint) {
        // 越过拐点后会在下一帧重规划，不能因远期位置超过拐点而提前停车。
        let d2 = 150 * 150;
        for (let t = 1; t <= 24; t++)
          d2 = Math.min(d2, sq(px[t] - goal.waypoint.x) + sq(py[t] - goal.waypoint.y));
        cost += Math.sqrt(d2) * (outside > 12 ? 1.75 : 0.26);
      }
      if (drive && length(p.x - me.x, p.y - me.y) < 5) cost += 2.5;
      const score = cost + risk + exposure + duel + edge + pressure;
      if (score >= best) return;
      best = score;
      safest = risk + duel + edge + pressure;
      choice = { rot, turn: first, throttle: drive, change, next };
      bestX.set(px);
      bestY.set(py);
    }

    evaluate(requested, goal.drive);
    // 回圈的路可能先离开圆心，没弹、没近敌时不要为了局部半径放弃唯一通路。
    if (safest > 3 && (!zoneNeed || hazards || close.some(f => f.visible))) {
      if (saved && saved.change > 2) evaluate(saved.rot - saved.turn, saved.throttle, saved.change - 1, saved.next);
      evaluate(requested, 0);
      for (const drive of drives) {
        evaluate(requested, drive);
        for (const rot of rotations) evaluate(rot, drive);
      }
      if (safest > 22) {
        for (const drive of drives) {
          for (const rot of [requested, 0, 16, -16, 40, -40]) {
            evaluate(rot, drive, 10, 0);
            evaluate(rot, drive, 16, -drive);
            evaluate(rot, 0, 9, drive);
            if (safest > 1000) {
              evaluate(rot, drive, 7, -drive);
              evaluate(rot, drive, 26, -drive);
            }
          }
        }
      }
    }
    saved = choice;
    lastDrive = choice.throttle;
    oldTurn = choice.turn;
    return choice;
  }

  // 只在真实可达的本帧角度试射。考虑移动车体、弹首帧、贴墙生成和反弹回程。
  function checkShot(angle) {
    const x = bestX[1], y = bestY[1], co = Math.cos(angle), si = Math.sin(angle);
    const mx = x + barrel * co, my = y + barrel * si;
    if (!g.clear(x, y, mx, my, g.shell + 0.5)) return false;
    const p = { x: mx, y: my, vx: co * C.BULLET_SPEED, vy: si * C.BULLET_SPEED,
                bounces: 0, maxBounces: field.maxBounces, age: 0, mine: false };
    let score = Infinity, certain = false, impact = Infinity;
    for (let t = 1; t <= LEAD; t++) {
      const live = g.fly(p);
      if (p.bounces && t <= 34) {
        const d2 = sq(p.mx - bestX[t]) + sq(p.my - bestY[t]);
        const home = sq(p.mx - x) + sq(p.my - y);
        if (d2 < sq(27) || (t <= 22 && home < sq(25))) return certain;
      }
      if (t === 35 && score < 10) break;
      for (let j = 0; j < foes.length; j++) {
        const f = foes[j];
        if (f.d > shotStep * t + 58 + forward * t) continue;
        const dx = p.mx - f.x[t], dy = p.my - f.y[t];
        let d2 = dx * dx + dy * dy;
        if (t > 6) {
          const stop = sq(p.mx - f.e.x) + sq(p.my - f.e.y);
          const short = sq(p.mx - f.x[t >> 1]) + sq(p.my - f.y[t >> 1]);
          d2 = Math.min(d2, stop + 142, short + 125);
        }
        if (d2 > 26 * 26) continue;
        if (length(p.mx - f.e.x, p.my - f.e.y) + forward * t < hit - 1) certain = true;
        const value = Math.sqrt(d2) + 0.072 * t + 0.65 * p.bounces;
        if (value < score) { score = value; impact = t; }
      }
      if (!live) break;
    }
    const budget = me.maxBullets - me.activeBullets;
    if (budget === 1 && impact > 15) return false;
    return certain || score < (impact < 6 ? 19.6 : impact < 21 ? 12 : budget === 2 ? 14 : 18);
  }

  return function update(s) {
    me = s.me; tick = s.tick; zone = s.arena.shrinkActive;
    outside = me.outsideZone ? outside + 1 : Math.max(0, outside - 2);
    center = s.arena.shrinkCenter; radius = s.arena.shrinkRadius;
    remaining = s.enemies.length;
    const hazards = field.refresh(s);
    foes.length = close.length = 0;
    for (const e of s.enemies) {
      const d = length(me.x - e.x, me.y - e.y);
      if (d > 600) continue;
      const f = forecast(e, d);
      foes.push(f);
      if (d < 200) close.push(f);
    }
    foes.sort((a, b) => a.d - b.d);
    const aim = aimSolution();
    const goal = objective(s, aim);
    const ready = me.cooldown <= C.DT && me.activeBullets < me.maxBullets;
    const cmd = maneuver(goal, hazards, ready, aim);
    let fire = false;
    if (ready && foes.length) {
      const angle = me.angle + cmd.turn * turnStep;
      fire = checkShot(angle);
      if (fire) lastShot = tick;
    }
    // 镜像解被圆角或回程安全检查否决时，换个位置再试。
    if (ready && !fire && aim && Math.abs(cmd.turn) < 0.15 && !cmd.throttle && !zoneNeed) {
      if (++waiting >= 22) { movingUntil = tick + 40; waiting = 0; }
    } else waiting = 0;
    return { throttle: cmd.throttle, turn: cmd.turn, fire };
  };
}

export default {
  id: 'GPT-6.3Astra',
  name: 'GPT 6.3Astra',
  color: '#2563EB',

  init(arena) {
    // 观战局和批量模拟可能交替运行，按各局只读墙体数组隔离。
    if (!this.games) this.games = new WeakMap();
    this.games.set(arena.walls, pilot(arena));
  },

  update(state) {
    if (!this.games || !this.games.has(state.walls))
      this.init({ ...state.arena, constants: state.constants, walls: state.walls });
    return this.games.get(state.walls)(state);
  },
};
