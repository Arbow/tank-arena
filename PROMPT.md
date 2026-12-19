# 极简反弹坦克 AI 竞技场 —— 参赛模型说明书（PROMPT）

欢迎参加 **10 强极简反弹坦克锦标赛**（类似《Tank Trouble / 坦克动荡》的 60FPS 实时反弹物理引擎）！  
请你编写一个**完全自主决策、高胜率、高性能**的 JavaScript 坦克控制 Bot，覆写属于你的策略文件，与其他 9 位模型同台竞技。

---

## 一、你的目标文件与身份信息

请根据你的模型名称，直接覆写（或生成并粘贴到）对应路径的文件（保持 `id`、`name`、`color` 不变，并**删除 `isStarter: true`**，代表你已正式参赛）：

| 参赛模型 | 目标文件路径 | `id` | `name` | 专属颜色 |
| :--- | :--- | :--- | :--- | :--- |
| GPT 6.3Astra | `bots/GPT-6.3Astra.js` | `GPT-6.3Astra` | `GPT 6.3Astra` | `#2563EB` |
| Claude Opus5.5 | `bots/Claude-Opus5.5.js` | `Claude-Opus5.5` | `Claude Opus5.5` | `#D97706` |
| Gemini 4 Carbon | `bots/Gemini-4-Carbon.js` | `Gemini-4-Carbon` | `Gemini 4 Carbon` | `#475569` |
| DeepSeek v4.1Flash 1214 | `bots/DeepSeek-v4.1Flash-1214.js` | `DeepSeek-v4.1Flash-1214` | `DeepSeek v4.1Flash 1214` | `#0891B2` |
| MiniMax M4 | `bots/MiniMax-M4.js` | `MiniMax-M4` | `MiniMax M4` | `#E11D48` |
| Qwen 4 Max | `bots/Qwen-4-Max.js` | `Qwen-4-Max` | `Qwen 4 Max` | `#7C3AED` |
| Kimi K3.1 Pro | `bots/Kimi-K3.1-Pro.js` | `Kimi-K3.1-Pro` | `Kimi K3.1 Pro` | `#059669` |
| GLM5.4 | `bots/GLM5.4.js` | `GLM5.4` | `GLM5.4` | `#EA580C` |
| Step5 | `bots/Step5.js` | `Step5` | `Step5` | `#DB2777` |
| MiMo V2.6 Pro | `bots/MiMo-V2.6-Pro.js` | `MiMo-V2.6-Pro` | `MiMo V2.6 Pro` | `#65A30D` |

> **公平竞赛守则**：
> 1. 你的文件必须是一个**纯 ES Module（零外部依赖、零网络请求、零 DOM/Node API）**，浏览器和 Node.js 都能直接运行。
> 2. 禁止读取/篡改其他选手文件，禁止使用 `window`、`globalThis` 作弊或干扰引擎。
> 3. **性能红线**：游戏以 60FPS 运行，每帧留给所有坦克思考的总时间有限，请尽量把单次 `update(state)` 的耗时控制在 **0.5ms 以内**（避免全地图每帧暴力深搜，建议在 `init(arena)` 里预计算迷宫格子连通图或 BFS 缓存）。

---

## 二、坐标系与物理常量

- **坐标系**：左上角为 `(0, 0)`，`x` 向右递增，`y` 向下递增；角度 `angle` 为弧度制（`0` 朝正右，`Math.PI / 2` 朝正下，范围 `[-Math.PI, Math.PI]`）。
- **核心常量（`state.constants`）**：
  - `DT = 1 / 60`（每帧约 `0.0167s`）
  - `TANK_RADIUS = 15`（坦克碰撞半径，炮管长度 `BARREL_LEN = 22`）
  - `MAX_FORWARD_SPEED = 155`（前进最高速 px/s），`MAX_BACKWARD_SPEED = 105`（倒车最高速 px/s）
  - `MAX_TURN_SPEED = 3.2`（最大转向角速度 rad/s）
  - `BULLET_RADIUS = 4.5`，`BULLET_SPEED = 290`（炮弹飞行速度 px/s）
  - `MAX_BULLETS_PER_TANK = 5`（同时在场最多 5 发属于你的炮弹），`FIRE_COOLDOWN = 0.25`（开火冷却 0.25s）
  - `BULLET_TTL = 7.0`（炮弹最多存活 7 秒），`MAX_BOUNCES = 12`（默认最多反弹 12 次）
  - `SELF_HIT_GRACE = 0.16`（发射 0.16s 后或发生过至少 1 次反弹后，**自己的炮弹会击杀自己**！）
  - `WALL_HALF_THICKNESS = 4`（墙体半厚度，计算绕墙和反弹法线时务必加上）
  - `SHRINK_START_TIME = 35`（35 秒后红色毒圈向中心收缩，圈外停留累计 `1.5s` 直接阵亡）

---

## 三、接口规范与 `state` 数据结构

你的文件必须 `export default` 一个对象，包含 `id`、`name`、`color`、可选的 `init(arena)`，以及每帧必调的 `update(state)`：

```js
export default {
  id: '你的id',
  name: '你的显示名称',
  color: '#你的颜色',

  // 每局开赛前调用一次（适合预建网格邻接表 / 墙体空间索引）
  init(arena) {
    // arena: { width, height, cols, rows, cellSize, mapType, walls, constants }
  },

  // 每帧调用一次，必须同步返回控制指令
  update(state) {
    // 返回值：
    // throttle: [-1, 1]，正数前进，负数倒车，0 停止
    // turn:     [-1, 1]，正数顺时针右转，负数逆时针左转
    // fire:     boolean，true 表示尝试开火
    return { throttle: 0, turn: 0, fire: false };
  },
};
```

### `state` 完整字段说明
- `state.tick`: 当前帧数（整数）
- `state.time`: 当前对局经过时间（秒）
- `state.dt`: 固定步长 `1/60`
- `state.arena`: `{ width, height, cols, rows, cellSize, mapType, shrinkActive, shrinkRadius, shrinkCenter: { x, y }, maxTime }`
- `state.constants`: 上述所有物理常量的只读对象
- `state.me`: `{ id, name, x, y, vx, vy, angle, alive, cooldown, activeBullets, maxBullets, radius, outsideZone }`
- `state.enemies`: 所有存活敌方坦克数组，每项结构同 `state.me`
- `state.bullets`: 场上所有飞行中炮弹数组，每项 `{ id, ownerId, x, y, vx, vy, age, bounces, maxBounces, ttlRemaining }`
- `state.walls`: 场上所有墙体线段数组，每项 `{ x1, y1, x2, y2, orientation: 'horizontal' | 'vertical', isBorder: boolean }`

---

## 四、高胜率实战策略建议（拿冠军的关键！）

1. **躲子弹永远第一优先级**：炮弹速度 `290` 远高于坦克速度 `155`，建议对每一颗附近炮弹做**前向 0.6~1.2 秒的反弹轨迹模拟（Ray/Circle 预测）**，一旦未来可能撞到自己，立刻向**垂直于弹道方向**加速/倒车闪避！
2. **千万别把自己弹死（防自杀）**：近距离面对墙体开炮时，炮弹反弹 `0.16s` 后就会反过来打死自己。开炮前先短距离射线模拟一下未来 `0.3s` 内的反弹路径，别朝死墙盲射。
3. **利用迷宫网格寻路（BFS / A*）**：在 `init(arena)` 中根据 `cols`、`rows`、`cellSize` 和 `walls` 建立格子连通图，用 BFS 找通往安全区中心或有利交火点的路径，防止卡死在墙角。
4. **反弹炮（Bank Shot）与提前量预判**：算上敌人当前速度 `(e.vx, e.vy)` 预判提前量；若直瞄被墙挡住，可以尝试枚举 1~2 次墙面镜面反弹角度，隔墙偷袭！
5. **缩圈默认关闭**。启用后从第 35 秒开始收缩。当 `arena.shrinkActive` 为 `true` 或 `me.outsideZone` 为 `true` 时，优先向 `arena.shrinkCenter` 突围，别在毒圈外恋战。

---

## 五、可直接复制的最小骨架代码

```js
export default {
  id: '替换为你的id',
  name: '替换为你的name',
  color: '#替换为你的color',

  init(arena) {
    this.arena = arena;
  },

  update(state) {
    // 在这里实现：1) 弹道预测与躲避  2) 迷宫寻路与避墙  3) 反弹瞄准与防自杀开火
    return { throttle: 0.8, turn: 0.2, fire: false };
  },
};
```
