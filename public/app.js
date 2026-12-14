import { TankArenaEngine, GAME_CONSTANTS } from '/engine.mjs';
import { createSafeBotRunner } from '/bot-runner.mjs';

const SHORT_NAMES = {
  'GPT 6.3Astra': 'GPT6.3',
  'Claude Opus5.5': 'Opus5.5',
  'Gemini 4 Carbon': 'Carbon',
  'DeepSeek v4.1Flash 1214': 'DS4.1',
  'MiniMax M4': 'MiniMax',
  'Qwen 4 Max': 'Qwen4',
  'Kimi K3.1 Pro': 'Kimi3.1',
  'GLM5.4': 'GLM5.4',
  'Step5': 'Step5',
  'MiMo V2.6 Pro': 'MiMo2.6',
};

function getDisplayLabel(name, mode, isFocused) {
  if (isFocused) return name;
  if (mode === 'hidden') return '';
  if (mode === 'full') return name;
  return SHORT_NAMES[name] || (name.length > 8 ? name.slice(0, 8) : name);
}

class SoundFX {
  constructor() {
    this.enabled = true;
    this.ctx = null;
  }

  _ensureCtx() {
    if (!this.enabled) return null;
    if (!this.ctx) {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (AudioCtx) this.ctx = new AudioCtx();
    }
    if (this.ctx && this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }
    return this.ctx;
  }

  playTone(freq, duration, type = 'square', gainVal = 0.04, freqEnd = null) {
    const ctx = this._ensureCtx();
    if (!ctx) return;
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, now);
    if (freqEnd) osc.frequency.exponentialRampToValueAtTime(freqEnd, now + duration);
    gain.gain.setValueAtTime(gainVal, now);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + duration);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + duration);
  }

  fire() {
    this.playTone(420, 0.08, 'triangle', 0.04, 150);
  }

  bounce() {
    this.playTone(760, 0.045, 'sine', 0.025, 480);
  }

  kill() {
    this.playTone(180, 0.24, 'sawtooth', 0.06, 42);
  }
}

const sfx = new SoundFX();

const state = {
  bots: [],
  selectedIds: new Set(),
  standings: new Map(),
  roundNumber: 0,
  engine: null,
  running: false,
  speed: 1,
  labelMode: 'short', // 'short' | 'full' | 'hidden'
  zenMode: false,
  focusedBotId: null,
  introRemaining: 0,
  introTotal: 1.5,
  particles: [],
  shockwaves: [],
  muzzleFlashes: [],
  wrecks: [],
  autoNextTimer: null,
  autoNextCountdownInterval: null,
  lastFrameTs: 0,
  accumulator: 0,
  theme: 'classic',
};

const el = {
  canvas: document.getElementById('arena-canvas'),
  canvasWrapper: document.getElementById('canvas-wrapper'),
  btnPlayPause: document.getElementById('btn-play-pause'),
  btnNextRound: document.getElementById('btn-next-round'),
  btnSim20: document.getElementById('btn-sim-20'),
  btnSim50: document.getElementById('btn-sim-50'),
  btnReloadBots: document.getElementById('btn-reload-bots'),
  btnLabelMode: document.getElementById('btn-label-mode'),
  btnZenMode: document.getElementById('btn-zen-mode'),
  btnOpenPrompt: document.getElementById('btn-open-prompt'),
  btnTheme: document.getElementById('btn-theme'),
  btnSound: document.getElementById('btn-sound'),
  hudRound: document.getElementById('hud-round'),
  hudTime: document.getElementById('hud-time'),
  hudAlive: document.getElementById('hud-alive'),
  hudShrink: document.getElementById('hud-shrink-status'),
  hudFocusPill: document.getElementById('hud-focus-pill'),
  hudFocusName: document.getElementById('hud-focus-name'),
  btnClearFocus: document.getElementById('btn-clear-focus'),
  killFeed: document.getElementById('kill-feed'),
  introOverlay: document.getElementById('intro-overlay'),
  introBadge: document.getElementById('intro-badge'),
  winnerBanner: document.getElementById('winner-banner'),
  winnerBadge: document.getElementById('winner-badge'),
  winnerName: document.getElementById('winner-name'),
  winnerMeta: document.getElementById('winner-meta'),
  winnerCountdown: document.getElementById('winner-countdown'),
  btnBannerNext: document.getElementById('btn-banner-next'),
  btnBannerStay: document.getElementById('btn-banner-stay'),
  rosterList: document.getElementById('roster-list'),
  selectedCount: document.getElementById('selected-count'),
  totalCount: document.getElementById('total-count'),
  standingsBody: document.getElementById('standings-body'),
  reportPreview: document.getElementById('report-preview'),
  optMapType: document.getElementById('opt-map-type'),
  optSizeMode: document.getElementById('opt-size-mode'),
  optMaxBounces: document.getElementById('opt-max-bounces'),
  optEnableShrink: document.getElementById('opt-enable-shrink'),
  optAutoNext: document.getElementById('opt-auto-next'),
  optSpawnPreview: document.getElementById('opt-spawn-preview'),
  promptModal: document.getElementById('prompt-modal'),
  promptContent: document.getElementById('prompt-content'),
  toast: document.getElementById('toast'),
};

const ctx = el.canvas.getContext('2d');

let toastTimer = null;
function showToast(msg) {
  el.toast.textContent = msg;
  el.toast.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.toast.classList.add('hidden'), 2400);
}

function getEngineOptions(seedOffset = 0) {
  return {
    mapType: el.optMapType.value,
    sizeMode: el.optSizeMode.value,
    maxBounces: Number(el.optMaxBounces.value) || 12,
    enableShrink: el.optEnableShrink.checked,
    seed: Date.now() + seedOffset * 7919,
  };
}

function ensureStandingRecord(bot) {
  if (!state.standings.has(bot.id)) {
    state.standings.set(bot.id, {
      id: bot.id,
      name: bot.name,
      color: bot.color,
      isStarter: bot.isStarter,
      matches: 0,
      wins: 0,
      points: 0,
      kills: 0,
      selfKills: 0,
      shrinkDeaths: 0,
      shotsFired: 0,
      hits: 0,
      totalSurvival: 0,
      errors: 0,
      lastError: null,
      totalExecMs: 0,
      totalCalls: 0,
      killedByMap: new Map(),
    });
  } else {
    const rec = state.standings.get(bot.id);
    rec.name = bot.name;
    rec.color = bot.color;
    rec.isStarter = bot.isStarter;
  }
}

async function loadBots(preserveSelection = true) {
  const res = await fetch('/api/bots', { cache: 'no-store' });
  const data = await res.json();
  if (!data.ok) throw new Error(data.error || '加载 Bot 列表失败');

  const prevSelected = new Set(state.selectedIds);
  const loaded = [];
  const bust = Date.now();

  for (const item of data.bots) {
    try {
      const mod = await import(`${item.url}?t=${bust}`);
      const botExport = mod.default || mod;
      const baseId = item.file.replace(/\.js$/i, '');
      const botDef = {
        file: item.file,
        id: botExport.id || baseId,
        name: botExport.name || baseId,
        color: botExport.color || '#3B82F6',
        isStarter: Boolean(botExport.isStarter),
        botExport,
      };
      loaded.push(botDef);
      ensureStandingRecord(botDef);
    } catch (err) {
      const baseId = item.file.replace(/\.js$/i, '');
      const errBot = {
        file: item.file,
        id: baseId,
        name: baseId,
        color: '#94A3B8',
        isStarter: false,
        loadError: err?.message || String(err),
        botExport: { id: baseId, name: baseId, update: () => ({ throttle: 0, turn: 0, fire: false }) },
      };
      loaded.push(errBot);
      ensureStandingRecord(errBot);
      state.standings.get(baseId).lastError = errBot.loadError;
      state.standings.get(baseId).errors += 1;
    }
  }

  state.bots = loaded;
  if (!preserveSelection || prevSelected.size === 0) {
    state.selectedIds = new Set(loaded.map((b) => b.id));
  } else {
    state.selectedIds = new Set(loaded.filter((b) => prevSelected.has(b.id)).map((b) => b.id));
    if (state.selectedIds.size === 0) {
      state.selectedIds = new Set(loaded.map((b) => b.id));
    }
  }

  if (state.focusedBotId && !loaded.some((b) => b.id === state.focusedBotId)) {
    setFocus(null);
  }

  renderRoster();
  renderStandings();
}

function getSelectedBots() {
  return state.bots.filter((b) => state.selectedIds.has(b.id));
}

function setFocus(botId) {
  state.focusedBotId = botId || null;
  if (state.focusedBotId) {
    const bot = state.bots.find((b) => b.id === state.focusedBotId);
    el.hudFocusName.textContent = `聚焦：${bot ? bot.name : state.focusedBotId}`;
    el.hudFocusPill.classList.remove('hidden');
  } else {
    el.hudFocusPill.classList.add('hidden');
  }
  renderRoster();
}

function renderRoster() {
  el.totalCount.textContent = String(state.bots.length);
  el.selectedCount.textContent = String(state.selectedIds.size);
  el.rosterList.innerHTML = '';

  const tankStateMap = new Map();
  if (state.engine) {
    for (const t of state.engine.tanks) {
      tankStateMap.set(t.id, t.alive);
    }
  }

  for (const bot of state.bots) {
    const rec = state.standings.get(bot.id);
    const inMatch = tankStateMap.has(bot.id);
    const isAlive = inMatch ? tankStateMap.get(bot.id) : true;
    const isFocused = state.focusedBotId === bot.id;

    const label = document.createElement('label');
    label.className = 'roster-item';
    if (isFocused) label.classList.add('is-focused');
    if (inMatch && !isAlive) label.classList.add('is-eliminated');
    label.title = `${bot.name} (${bot.file})`;

    const checkbox = document.createElement('input');
    checkbox.type = 'checkbox';
    checkbox.checked = state.selectedIds.has(bot.id);
    checkbox.addEventListener('change', () => {
      if (checkbox.checked) state.selectedIds.add(bot.id);
      else state.selectedIds.delete(bot.id);
      el.selectedCount.textContent = String(state.selectedIds.size);
    });

    const liveDot = document.createElement('span');
    liveDot.className = `live-state ${isAlive ? 'alive' : 'dead'}`;
    liveDot.textContent = inMatch ? (isAlive ? '●' : '×') : '·';
    liveDot.title = inMatch ? (isAlive ? '存活中' : '已淘汰') : '待开赛';

    const chip = document.createElement('span');
    chip.className = 'color-chip';
    chip.style.background = bot.color;

    const nameSpan = document.createElement('span');
    nameSpan.className = 'roster-name';
    nameSpan.textContent = bot.name;

    const focusBtn = document.createElement('button');
    focusBtn.type = 'button';
    focusBtn.className = `focus-btn${isFocused ? ' active' : ''}`;
    focusBtn.textContent = '🎯';
    focusBtn.title = isFocused ? '取消聚焦' : `聚焦追踪 ${bot.name}`;
    focusBtn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      setFocus(isFocused ? null : bot.id);
    });

    const badge = document.createElement('span');
    if (bot.loadError || (rec && rec.errors > 0)) {
      badge.className = 'badge badge-err';
      badge.textContent = '报错';
      badge.title = bot.loadError || rec.lastError || '运行异常';
    } else if (bot.isStarter) {
      badge.className = 'badge badge-starter';
      badge.textContent = '示例';
    } else {
      badge.className = 'badge badge-ready';
      badge.textContent = '就绪';
    }

    label.append(checkbox, liveDot, chip, nameSpan, focusBtn, badge);
    el.rosterList.appendChild(label);
  }
}

function renderStandings() {
  const rows = [...state.standings.values()].sort(
    (a, b) => b.points - a.points || b.wins - a.wins || b.kills - a.kills
  );

  el.standingsBody.innerHTML = '';
  rows.forEach((r, idx) => {
    const tr = document.createElement('tr');
    const avgMs = r.totalCalls > 0 ? (r.totalExecMs / r.totalCalls).toFixed(2) : '0.00';
    tr.innerHTML = `
      <td>${idx + 1}</td>
      <td>
        <div class="bot-cell" title="${r.name}">
          <span class="color-chip" style="background:${r.color}"></span>
          <span>${r.name}</span>
        </div>
      </td>
      <td>${r.wins}/${r.matches}</td>
      <td>${r.kills}/${r.selfKills}</td>
      <td><strong>${r.points}</strong></td>
      <td>${avgMs}ms</td>
    `;
    el.standingsBody.appendChild(tr);
  });

  if (rows.some((r) => r.matches > 0)) {
    el.reportPreview.textContent = buildMarkdownReport(rows);
  }
}

function buildMarkdownReport(standings) {
  const totalMatches = Math.max(0, ...standings.map((s) => s.matches));
  const now = new Date().toLocaleString('zh-CN', { hour12: false });
  const lines = [
    `# 极简反弹坦克竞技场 —— 赛后复盘战报`,
    ``,
    `- **统计时间**：${now}`,
    `- **累计局数**：${totalMatches} 局`,
    `- **地图规则**：地图 \`${el.optMapType.value}\` / 尺寸 \`${el.optSizeMode.value}\` / 缩圈 \`${el.optEnableShrink.checked ? '开' : '关'}\` / 最大反弹 \`${el.optMaxBounces.value}\` 次`,
    ``,
    `## 综合积分榜`,
    ``,
    `| 排名 | 选手 | 类型 | 积分 | 胜场(胜率) | 击杀 | 自杀 | 命中率 | 均耗时 |`,
    `| :---: | :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: |`,
  ];

  standings.forEach((s, i) => {
    const winRate = s.matches > 0 ? ((s.wins / s.matches) * 100).toFixed(1) : '0.0';
    const acc = s.shotsFired > 0 ? ((s.hits / s.shotsFired) * 100).toFixed(1) : '0.0';
    const avgMs = s.totalCalls > 0 ? (s.totalExecMs / s.totalCalls).toFixed(3) : '0.000';
    lines.push(
      `| ${i + 1} | **${s.name}** | ${s.isStarter ? '默认示例' : '已参赛'} | **${s.points}** | ${s.wins}/${s.matches} (${winRate}%) | ${s.kills} | ${s.selfKills} | ${acc}% | ${avgMs}ms |`
    );
  });

  lines.push('', '## 死因与复盘建议', '');
  for (const s of standings) {
    if (s.matches === 0) continue;
    const topKillers = [...s.killedByMap.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 3)
      .map(([n, c]) => `${n}(${c}次)`)
      .join('、');
    lines.push(
      `- **${s.name}**：均存活 ${(s.totalSurvival / s.matches).toFixed(1)}s，击杀 ${s.kills}，自杀 ${s.selfKills}，毒圈淘汰 ${s.shrinkDeaths}，主要克星：${topKillers || '无'}${s.lastError ? `，报错：${s.lastError}` : ''}`
    );
  }
  return lines.join('\n');
}

function recordMatchResult(summary) {
  const nameById = new Map(state.bots.map((b) => [b.id, b.name]));
  for (const r of summary.results) {
    const rec = state.standings.get(r.id);
    if (!rec) continue;
    rec.matches += 1;
    if (summary.winnerId === r.id) rec.wins += 1;
    rec.points += r.points;
    rec.kills += r.kills;
    rec.selfKills += r.selfKills;
    if (r.deathCause === 'shrink') rec.shrinkDeaths += 1;
    if (r.deathCause === 'bullet') {
      const killerName = nameById.get(r.killedBy) || r.killedBy || '未知';
      rec.killedByMap.set(killerName, (rec.killedByMap.get(killerName) || 0) + 1);
    }
    rec.shotsFired += r.shotsFired;
    rec.hits += r.hits;
    rec.totalSurvival += r.survivalTime;
    if (r.stats) {
      rec.errors += r.stats.errorCount;
      if (r.stats.lastError) rec.lastError = r.stats.lastError;
      rec.totalExecMs += r.stats.totalTimeMs;
      rec.totalCalls += r.stats.calls;
    }
  }
  renderRoster();
  renderStandings();
}

function pushKillFeed(ev) {
  const placeholder = el.killFeed.querySelector('.kill-placeholder');
  if (placeholder) placeholder.remove();

  let html = '';
  let cls = 'kill-item';
  if (ev.cause === 'shrink') {
    html = `<span style="color:${ev.victimColor}">${ev.victimName}</span> 被缩圈淘汰`;
  } else if (ev.isSelfKill) {
    cls += ' self-kill';
    html = `💥 <span style="color:${ev.victimColor}">${ev.victimName}</span> 弹死自己`;
  } else {
    html = `<span style="color:${ev.killerColor}">${ev.killerName}</span> ➔ <span style="color:${ev.victimColor}">${ev.victimName}</span>`;
  }

  const div = document.createElement('div');
  div.className = cls;
  div.innerHTML = html;
  el.killFeed.prepend(div);
  while (el.killFeed.children.length > 2) {
    el.killFeed.lastChild.remove();
  }
}

function spawnParticles(x, y, color, count = 10, speed = 130) {
  for (let i = 0; i < count; i++) {
    const a = Math.random() * Math.PI * 2;
    const sp = speed * (0.35 + Math.random() * 0.75);
    state.particles.push({
      x,
      y,
      vx: Math.cos(a) * sp,
      vy: Math.sin(a) * sp,
      life: 0.35 + Math.random() * 0.25,
      maxLife: 0.6,
      size: 2 + Math.random() * 2.5,
      color,
    });
  }
}

function cancelAutoNext() {
  clearTimeout(state.autoNextTimer);
  clearInterval(state.autoNextCountdownInterval);
  el.winnerCountdown.classList.add('hidden');
}

function startNewMatch(autoStart = true) {
  cancelAutoNext();
  const selected = getSelectedBots();
  if (selected.length < 2) {
    showToast('请至少勾选 2 位参赛选手');
    state.running = false;
    updatePlayButton();
    return false;
  }

  state.roundNumber += 1;
  state.particles = [];
  state.shockwaves = [];
  state.muzzleFlashes = [];
  state.wrecks = [];
  el.killFeed.innerHTML = '<span class="kill-placeholder">点击画布坦克或右侧 🎯 可聚焦追踪</span>';
  el.winnerBanner.classList.add('hidden');

  const entrants = selected.map((b) => ({
    id: b.id,
    name: b.name,
    color: b.color,
    runner: createSafeBotRunner(b.botExport, b),
  }));

  state.engine = new TankArenaEngine(entrants, getEngineOptions(state.roundNumber));
  state.accumulator = 0;
  state.running = autoStart;
  state.introRemaining = autoStart && el.optSpawnPreview.checked ? state.introTotal : 0;
  if (state.introRemaining > 0) {
    el.introOverlay.classList.remove('hidden');
    el.introBadge.textContent = 'READY';
  } else {
    el.introOverlay.classList.add('hidden');
  }

  updatePlayButton();
  renderRoster();
  resizeCanvas();
  renderFrame();
  return true;
}

function updatePlayButton() {
  if (!state.engine || state.engine.finished) {
    el.btnPlayPause.textContent = state.running ? '暂停' : '开始观战';
    return;
  }
  el.btnPlayPause.textContent = state.running ? '暂停' : '继续观战';
}

function handleEvents(events) {
  let someoneDied = false;
  for (const ev of events) {
    if (ev.type === 'fire') {
      sfx.fire();
      spawnParticles(ev.x, ev.y, '#f59e0b', 4, 70);
      state.muzzleFlashes.push({ x: ev.x, y: ev.y, life: 0.12, maxLife: 0.12 });
    } else if (ev.type === 'bounce') {
      sfx.bounce();
      spawnParticles(ev.x, ev.y, '#fbbf24', 6, 110);
    } else if (ev.type === 'kill' || ev.type === 'shrink_kill') {
      sfx.kill();
      someoneDied = true;
      state.wrecks.push({ x: ev.x, y: ev.y, color: ev.victimColor || '#ef4444' });
      spawnParticles(ev.x, ev.y, ev.victimColor || '#ef4444', 24, 180);
      state.shockwaves.push({
        x: ev.x,
        y: ev.y,
        r: 8,
        maxR: 48,
        life: 0.4,
        maxLife: 0.4,
        color: ev.victimColor || '#ef4444',
      });
      pushKillFeed(ev);
    } else if (ev.type === 'match_end') {
      const summary = state.engine.getSummary();
      recordMatchResult(summary);
      showWinnerBanner(summary);
      state.running = false;
      updatePlayButton();
      if (el.optAutoNext.checked) {
        let secLeft = 2;
        el.winnerCountdown.textContent = `${secLeft}s 后自动开下一局`;
        el.winnerCountdown.classList.remove('hidden');
        state.autoNextCountdownInterval = setInterval(() => {
          secLeft -= 1;
          if (secLeft > 0) {
            el.winnerCountdown.textContent = `${secLeft}s 后自动开下一局`;
          }
        }, 1000);
        state.autoNextTimer = setTimeout(() => {
          startNewMatch(true);
        }, 2000);
      }
    }
  }
  if (someoneDied && !state.engine.finished) {
    renderRoster();
  }
}

function showWinnerBanner(summary) {
  const winner = summary.results.find((r) => r.id === summary.winnerId);
  if (winner) {
    el.winnerBadge.textContent = '本局吃鸡冠军';
    el.winnerName.textContent = winner.name;
    el.winnerName.style.color = winner.color;
    el.winnerMeta.textContent = `击杀 ${winner.kills} · 用时 ${summary.time.toFixed(1)}s`;
  } else {
    el.winnerBadge.textContent = '本局结束';
    el.winnerName.textContent = '平局 / 全员阵亡';
    el.winnerName.style.color = 'var(--text)';
    el.winnerMeta.textContent = `用时 ${summary.time.toFixed(1)}s`;
  }
  el.winnerBanner.classList.remove('hidden');
}

function resizeCanvas() {
  if (!state.engine) return;
  const arena = state.engine.arena;
  const rect = el.canvasWrapper.getBoundingClientRect();
  const pad = 16;
  const availW = Math.max(200, rect.width - pad);
  const availH = Math.max(200, rect.height - pad);
  const scale = Math.min(availW / arena.width, availH / arena.height);
  const cssW = Math.floor(arena.width * scale);
  const cssH = Math.floor(arena.height * scale);
  const dpr = window.devicePixelRatio || 1;

  el.canvas.style.width = `${cssW}px`;
  el.canvas.style.height = `${cssH}px`;
  el.canvas.width = Math.floor(cssW * dpr);
  el.canvas.height = Math.floor(cssH * dpr);
}

function updateEffects(dt) {
  state.particles = state.particles.filter((p) => {
    p.life -= dt;
    p.x += p.vx * dt;
    p.y += p.vy * dt;
    p.vx *= 0.94;
    p.vy *= 0.94;
    return p.life > 0;
  });

  state.shockwaves = state.shockwaves.filter((s) => {
    s.life -= dt;
    s.r = s.maxR * (1 - s.life / s.maxLife);
    return s.life > 0;
  });

  state.muzzleFlashes = state.muzzleFlashes.filter((f) => {
    f.life -= dt;
    return f.life > 0;
  });
}

function renderFrame() {
  const engine = state.engine;
  if (!engine) return;

  const arena = engine.arena;
  const styles = getComputedStyle(document.documentElement);
  const bgColor = styles.getPropertyValue('--arena-bg').trim();
  const gridColor = styles.getPropertyValue('--arena-grid').trim();
  const wallColor = styles.getPropertyValue('--wall-color').trim();
  const textColor = styles.getPropertyValue('--text').trim();
  const isNeon = state.theme === 'neon';
  const hasFocus = Boolean(state.focusedBotId);

  const scaleX = el.canvas.width / arena.width;
  const scaleY = el.canvas.height / arena.height;

  ctx.save();
  ctx.scale(scaleX, scaleY);

  // 背景与参考网格
  ctx.fillStyle = bgColor;
  ctx.fillRect(0, 0, arena.width, arena.height);

  ctx.strokeStyle = gridColor;
  ctx.lineWidth = 1;
  ctx.beginPath();
  for (let x = arena.cellSize; x < arena.width; x += arena.cellSize) {
    ctx.moveTo(x, 0);
    ctx.lineTo(x, arena.height);
  }
  for (let y = arena.cellSize; y < arena.height; y += arena.cellSize) {
    ctx.moveTo(0, y);
    ctx.lineTo(arena.width, y);
  }
  ctx.stroke();

  // 阵亡残骸焦痕（地面底图，不遮挡活体）
  for (const w of state.wrecks) {
    ctx.save();
    ctx.translate(w.x, w.y);
    ctx.fillStyle = isNeon ? 'rgba(255,255,255,0.06)' : 'rgba(15,23,42,0.08)';
    ctx.beginPath();
    ctx.arc(0, 0, 12, 0, Math.PI * 2);
    ctx.fill();

    ctx.strokeStyle = w.color;
    ctx.globalAlpha = 0.38;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(-6, -6);
    ctx.lineTo(6, 6);
    ctx.moveTo(6, -6);
    ctx.lineTo(-6, 6);
    ctx.stroke();
    ctx.restore();
  }

  // 缩圈毒圈危险区渲染
  const shrinkActive = engine.options.enableShrink && engine.time >= GAME_CONSTANTS.SHRINK_START_TIME;
  if (shrinkActive) {
    ctx.save();
    ctx.fillStyle = 'rgba(239, 68, 68, 0.11)';
    ctx.beginPath();
    ctx.rect(0, 0, arena.width, arena.height);
    ctx.arc(engine.shrinkCenter.x, engine.shrinkCenter.y, engine.shrinkRadius, 0, Math.PI * 2, true);
    ctx.fill();

    ctx.strokeStyle = '#ef4444';
    ctx.lineWidth = 2.5;
    ctx.setLineDash([8, 6]);
    ctx.beginPath();
    ctx.arc(engine.shrinkCenter.x, engine.shrinkCenter.y, engine.shrinkRadius, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
  }

  // 迷宫墙体
  ctx.save();
  ctx.strokeStyle = wallColor;
  ctx.lineWidth = GAME_CONSTANTS.WALL_HALF_THICKNESS * 2;
  ctx.lineCap = 'round';
  if (isNeon) {
    ctx.shadowColor = wallColor;
    ctx.shadowBlur = 8;
  }
  ctx.beginPath();
  for (const w of arena.walls) {
    ctx.moveTo(w.x1, w.y1);
    ctx.lineTo(w.x2, w.y2);
  }
  ctx.stroke();
  ctx.restore();

  // 炮弹拖尾与弹体
  for (const b of engine.bullets) {
    const isFocusedBullet = hasFocus && b.ownerId === state.focusedBotId;
    const isBounced = b.bounces >= 1;
    const bulletAlpha = hasFocus && !isFocusedBullet ? 0.55 : 1;

    if (b.trail && b.trail.length > 1) {
      for (let i = 1; i < b.trail.length; i++) {
        const segRatio = i / (b.trail.length - 1);
        ctx.save();
        ctx.strokeStyle = b.color || '#f59e0b';
        ctx.lineWidth = (isBounced ? 3.0 : 2.2) * (0.4 + 0.6 * segRatio);
        ctx.globalAlpha = segRatio * (isBounced ? 0.55 : 0.36) * bulletAlpha;
        ctx.beginPath();
        ctx.moveTo(b.trail[i - 1].x, b.trail[i - 1].y);
        ctx.lineTo(b.trail[i].x, b.trail[i].y);
        ctx.stroke();
        ctx.restore();
      }
    }

    ctx.save();
    ctx.globalAlpha = bulletAlpha;
    if (isBounced) {
      ctx.strokeStyle = isNeon ? '#fde047' : '#f59e0b';
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.arc(b.x, b.y, GAME_CONSTANTS.BULLET_RADIUS + 2.8, 0, Math.PI * 2);
      ctx.stroke();
    }

    ctx.fillStyle = isNeon ? '#ffffff' : '#111827';
    if (isNeon || isFocusedBullet) {
      ctx.shadowColor = b.color || '#38bdf8';
      ctx.shadowBlur = isFocusedBullet ? 14 : 9;
    }
    ctx.beginPath();
    ctx.arc(b.x, b.y, GAME_CONSTANTS.BULLET_RADIUS, 0, Math.PI * 2);
    ctx.fill();

    ctx.strokeStyle = b.color || '#f59e0b';
    ctx.lineWidth = isFocusedBullet ? 2.6 : 2;
    ctx.stroke();
    ctx.restore();
  }

  // 开火炮口闪光
  for (const f of state.muzzleFlashes) {
    ctx.save();
    ctx.globalAlpha = f.life / f.maxLife;
    ctx.strokeStyle = '#fbbf24';
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    ctx.arc(f.x, f.y, 7 + (1 - f.life / f.maxLife) * 6, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
  }

  // 坦克渲染
  const pulse = 0.5 + 0.5 * Math.sin(performance.now() * 0.009);
  const introProgress = state.introRemaining > 0 ? 1 - state.introRemaining / state.introTotal : 0;

  for (const tank of engine.tanks) {
    if (!tank.alive) continue;
    const isFocused = hasFocus && state.focusedBotId === tank.id;

    ctx.save();
    ctx.translate(tank.x, tank.y);
    if (hasFocus && !isFocused) {
      ctx.globalAlpha = 0.62;
    }

    // 开局出生提示波纹圈
    if (state.introRemaining > 0) {
      const ringR = GAME_CONSTANTS.TANK_RADIUS + 8 + ((introProgress * 2.2) % 1) * 18;
      ctx.save();
      ctx.strokeStyle = tank.color;
      ctx.lineWidth = 2;
      ctx.globalAlpha = 0.85 * (1 - ((introProgress * 2.2) % 1));
      ctx.beginPath();
      ctx.arc(0, 0, ringR, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }

    // 聚焦呼吸瞄准外圈
    if (isFocused) {
      ctx.save();
      ctx.strokeStyle = tank.color;
      ctx.lineWidth = 2.5;
      ctx.setLineDash([5, 4]);
      ctx.beginPath();
      ctx.arc(0, 0, GAME_CONSTANTS.TANK_RADIUS + 8 + pulse * 3, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }

    // 圈外警告脉冲环
    if (tank.outsideTimer > 0) {
      ctx.save();
      ctx.strokeStyle = '#ef4444';
      ctx.lineWidth = 2.5;
      ctx.globalAlpha = 0.7;
      ctx.beginPath();
      ctx.arc(0, 0, GAME_CONSTANTS.TANK_RADIUS + 5, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }

    ctx.save();
    ctx.rotate(tank.angle);
    if (isNeon || isFocused) {
      ctx.shadowColor = tank.color;
      ctx.shadowBlur = isFocused ? 16 : 12;
    }

    // 履带边条
    ctx.fillStyle = isNeon ? '#0f172a' : '#1f2937';
    ctx.fillRect(-13, -13, 26, 4);
    ctx.fillRect(-13, 9, 26, 4);

    // 车身矩形
    ctx.fillStyle = tank.color;
    ctx.strokeStyle = isNeon ? '#e2e8f0' : '#111827';
    ctx.lineWidth = isFocused ? 2.2 : 1.6;
    ctx.beginPath();
    ctx.roundRect(-12, -10, 24, 20, 4);
    ctx.fill();
    ctx.stroke();

    // 炮管
    ctx.fillStyle = isNeon ? '#e2e8f0' : '#1e293b';
    ctx.fillRect(0, -3, GAME_CONSTANTS.BARREL_LEN, 6);

    // 炮塔圆盖
    ctx.fillStyle = tank.color;
    ctx.beginPath();
    ctx.arc(0, 0, 7, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();

    ctx.restore();

    // 智能铭牌（精简/全名/隐藏，防顶边裁切）
    const labelText = getDisplayLabel(tank.name, state.labelMode, isFocused);
    if (labelText) {
      ctx.font = '600 10.5px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
      const textW = ctx.measureText(labelText).width;
      const pillW = textW + 10;
      const pillH = 16;
      const placeBelow = tank.y < 40;
      const pillY = placeBelow ? GAME_CONSTANTS.TANK_RADIUS + 6 : -GAME_CONSTANTS.TANK_RADIUS - 22;

      ctx.fillStyle = isNeon ? 'rgba(15, 23, 42, 0.88)' : 'rgba(255, 255, 255, 0.92)';
      ctx.strokeStyle = tank.color;
      ctx.lineWidth = isFocused ? 1.8 : 1.2;
      ctx.beginPath();
      ctx.roundRect(-pillW / 2, pillY, pillW, pillH, 6);
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = textColor;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(labelText, 0, pillY + pillH / 2 + 0.5);
    }

    ctx.restore();
  }

  // 粒子与爆炸冲击波
  for (const p of state.particles) {
    ctx.save();
    ctx.globalAlpha = Math.max(0, p.life / p.maxLife);
    ctx.fillStyle = p.color;
    ctx.beginPath();
    ctx.arc(p.x, p.y, p.size, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  for (const s of state.shockwaves) {
    ctx.save();
    ctx.globalAlpha = Math.max(0, s.life / s.maxLife);
    ctx.strokeStyle = s.color;
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    ctx.arc(s.x, s.y, s.r, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
  }

  ctx.restore();

  // 更新顶部战况条 HUD
  const aliveCount = engine.tanks.filter((t) => t.alive).length;
  el.hudRound.textContent = `第 ${state.roundNumber} 局`;
  el.hudTime.textContent = `${engine.time.toFixed(1)}s`;
  el.hudAlive.textContent = `存活 ${aliveCount}/${engine.tanks.length}`;
  if (!engine.options.enableShrink) {
    el.hudShrink.textContent = '缩圈关闭';
  } else if (shrinkActive) {
    el.hudShrink.textContent = '⚠️ 毒圈收缩中';
  } else {
    const remain = Math.max(0, GAME_CONSTANTS.SHRINK_START_TIME - engine.time);
    el.hudShrink.textContent = `${remain.toFixed(0)}s 后缩圈`;
  }
}

function gameLoop(ts) {
  if (!state.lastFrameTs) state.lastFrameTs = ts;
  const frameDt = Math.min(0.05, (ts - state.lastFrameTs) / 1000);
  state.lastFrameTs = ts;

  if (state.engine && state.running && !state.engine.finished) {
    if (state.introRemaining > 0) {
      state.introRemaining = Math.max(0, state.introRemaining - frameDt);
      if (state.introRemaining <= 0.35 && state.introRemaining > 0) {
        el.introBadge.textContent = 'GO!';
      }
      if (state.introRemaining === 0) {
        el.introOverlay.classList.add('hidden');
      }
    } else {
      state.accumulator += frameDt * state.speed;
      const fixedDt = GAME_CONSTANTS.DT;
      let steps = 0;
      while (state.accumulator >= fixedDt && steps < 12 && !state.engine.finished) {
        const events = state.engine.step();
        handleEvents(events);
        updateEffects(fixedDt);
        state.accumulator -= fixedDt;
        steps += 1;
      }
    }
  } else if (state.particles.length > 0 || state.shockwaves.length > 0 || state.muzzleFlashes.length > 0) {
    updateEffects(frameDt);
  }

  renderFrame();
  requestAnimationFrame(gameLoop);
}

async function runFastSimulation(rounds) {
  const selected = getSelectedBots();
  if (selected.length < 2) {
    showToast('请至少勾选 2 位参赛选手');
    return;
  }

  cancelAutoNext();
  state.running = false;
  state.introRemaining = 0;
  el.introOverlay.classList.add('hidden');
  updatePlayButton();

  el.btnSim20.disabled = true;
  el.btnSim50.disabled = true;
  const maxSteps = Math.ceil((GAME_CONSTANTS.MAX_MATCH_TIME + 2) / GAME_CONSTANTS.DT);
  const start = performance.now();

  for (let i = 0; i < rounds; i++) {
    state.roundNumber += 1;
    const entrants = selected.map((b) => ({
      id: b.id,
      name: b.name,
      color: b.color,
      runner: createSafeBotRunner(b.botExport, b),
    }));
    const simEngine = new TankArenaEngine(entrants, getEngineOptions(state.roundNumber));
    for (let s = 0; s < maxSteps && !simEngine.finished; s++) {
      simEngine.step();
    }
    recordMatchResult(simEngine.getSummary());
    if (i % 5 === 4) {
      await new Promise((r) => setTimeout(r, 0));
    }
  }

  const sec = ((performance.now() - start) / 1000).toFixed(2);
  el.btnSim20.disabled = false;
  el.btnSim50.disabled = false;
  showToast(`极速模拟 ${rounds} 局完成（耗时 ${sec}s）`);
}

function setSpeed(speedVal) {
  state.speed = speedVal;
  document.querySelectorAll('.seg-btn').forEach((b) => {
    b.classList.toggle('active', Number(b.dataset.speed) === speedVal);
  });
}

function toggleZenMode(forceVal = null) {
  state.zenMode = forceVal !== null ? forceVal : !state.zenMode;
  document.body.classList.toggle('zen-mode', state.zenMode);
  el.btnZenMode.classList.toggle('is-active', state.zenMode);
  el.btnZenMode.textContent = state.zenMode ? '退出大屏' : '纯净大屏';
  requestAnimationFrame(() => resizeCanvas());
}

function togglePlayPause() {
  if (!state.engine || state.engine.finished) {
    startNewMatch(true);
    return;
  }
  state.running = !state.running;
  updatePlayButton();
}

function bindEvents() {
  window.addEventListener('resize', resizeCanvas);

  el.btnPlayPause.addEventListener('click', togglePlayPause);
  el.btnNextRound.addEventListener('click', () => startNewMatch(true));

  el.btnBannerNext.addEventListener('click', () => startNewMatch(true));
  el.btnBannerStay.addEventListener('click', () => {
    cancelAutoNext();
    showToast('已暂停自动连赛，当前画面保留在本局');
  });

  document.querySelectorAll('.seg-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      setSpeed(Number(btn.dataset.speed) || 1);
    });
  });

  el.btnSim20.addEventListener('click', () => runFastSimulation(20));
  el.btnSim50.addEventListener('click', () => runFastSimulation(50));

  el.btnReloadBots.addEventListener('click', async () => {
    try {
      await loadBots(true);
      showToast('已热重载 bots/ 目录全部选手策略');
      startNewMatch(false);
    } catch (err) {
      showToast(`重载失败: ${err.message}`);
    }
  });

  el.btnLabelMode.addEventListener('click', () => {
    const order = ['short', 'full', 'hidden'];
    const labels = { short: '标签：精简', full: '标签：全名', hidden: '标签：隐藏' };
    const next = order[(order.indexOf(state.labelMode) + 1) % order.length];
    state.labelMode = next;
    el.btnLabelMode.textContent = labels[next];
    renderFrame();
  });

  el.btnZenMode.addEventListener('click', () => toggleZenMode());

  el.btnTheme.addEventListener('click', () => {
    state.theme = state.theme === 'classic' ? 'neon' : 'classic';
    document.documentElement.setAttribute('data-theme', state.theme);
    el.btnTheme.textContent = state.theme === 'classic' ? '暗黑霓虹' : '白底极简';
    renderFrame();
  });

  el.btnSound.addEventListener('click', () => {
    sfx.enabled = !sfx.enabled;
    el.btnSound.textContent = `音效：${sfx.enabled ? '开' : '关'}`;
  });

  el.btnClearFocus.addEventListener('click', () => setFocus(null));

  el.canvas.addEventListener('click', (e) => {
    if (!state.engine) return;
    const rect = el.canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const ax = ((e.clientX - rect.left) / rect.width) * state.engine.arena.width;
    const ay = ((e.clientY - rect.top) / rect.height) * state.engine.arena.height;

    let closest = null;
    let bestDist = GAME_CONSTANTS.TANK_RADIUS + 14;
    for (const tank of state.engine.tanks) {
      if (!tank.alive) continue;
      const d = Math.hypot(tank.x - ax, tank.y - ay);
      if (d <= bestDist) {
        bestDist = d;
        closest = tank;
      }
    }

    if (closest) {
      setFocus(state.focusedBotId === closest.id ? null : closest.id);
    } else if (state.focusedBotId) {
      setFocus(null);
    }
  });

  document.querySelectorAll('.tab-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.tab-btn').forEach((b) => b.classList.remove('active'));
      document.querySelectorAll('.tab-panel').forEach((p) => p.classList.remove('active'));
      btn.classList.add('active');
      document.getElementById(`tab-${btn.dataset.tab}`).classList.add('active');
    });
  });

  document.getElementById('btn-select-all').addEventListener('click', () => {
    state.selectedIds = new Set(state.bots.map((b) => b.id));
    renderRoster();
  });

  document.getElementById('btn-select-none').addEventListener('click', () => {
    state.selectedIds.clear();
    renderRoster();
  });

  document.getElementById('btn-select-random4').addEventListener('click', () => {
    const pool = [...state.bots].sort(() => Math.random() - 0.5).slice(0, 4);
    state.selectedIds = new Set(pool.map((b) => b.id));
    renderRoster();
  });

  document.getElementById('btn-reset-stats').addEventListener('click', () => {
    state.standings.clear();
    for (const bot of state.bots) ensureStandingRecord(bot);
    state.roundNumber = 0;
    el.reportPreview.textContent = '战绩已清零，完成至少 1 局比赛后生成战报。';
    renderStandings();
    renderRoster();
    showToast('积分榜战绩已重置');
  });

  [el.optMapType, el.optSizeMode, el.optMaxBounces, el.optEnableShrink].forEach((ctrl) => {
    ctrl.addEventListener('change', () => {
      showToast('赛场参数已保存，下一局生效');
    });
  });

  el.btnOpenPrompt.addEventListener('click', async () => {
    el.promptModal.classList.remove('hidden');
    try {
      const res = await fetch('/api/prompt', { cache: 'no-store' });
      const data = await res.json();
      el.promptContent.textContent = data.content || '未找到 PROMPT.md';
    } catch {
      el.promptContent.textContent = '加载 PROMPT.md 失败';
    }
  });

  const closePrompt = () => el.promptModal.classList.add('hidden');
  document.getElementById('btn-close-prompt').addEventListener('click', closePrompt);
  document.getElementById('prompt-backdrop').addEventListener('click', closePrompt);

  document.getElementById('btn-copy-prompt').addEventListener('click', async () => {
    await navigator.clipboard.writeText(el.promptContent.textContent);
    showToast('参赛 Prompt 已复制到剪贴板');
  });

  document.getElementById('btn-save-report').addEventListener('click', async () => {
    const standings = [...state.standings.values()].sort((a, b) => b.points - a.points);
    const markdown = buildMarkdownReport(standings);
    try {
      const res = await fetch('/api/save-report', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ markdown }),
      });
      const data = await res.json();
      if (!data.ok) throw new Error(data.error);
      showToast(`已保存战报：reports/${data.filename}`);
    } catch (err) {
      showToast(`保存失败：${err.message}`);
    }
  });

  document.getElementById('btn-copy-report').addEventListener('click', async () => {
    const standings = [...state.standings.values()].sort((a, b) => b.points - a.points);
    const markdown = buildMarkdownReport(standings);
    await navigator.clipboard.writeText(markdown);
    showToast('战报已复制，可直接发给模型复盘进化');
  });

  window.addEventListener('keydown', (e) => {
    const tag = document.activeElement?.tagName;
    if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') return;

    if (e.code === 'Space') {
      e.preventDefault();
      togglePlayPause();
    } else if (e.code === 'KeyN') {
      startNewMatch(true);
    } else if (e.code === 'Digit1') {
      setSpeed(1);
    } else if (e.code === 'Digit2') {
      setSpeed(2);
    } else if (e.code === 'Digit3') {
      setSpeed(4);
    } else if (e.code === 'KeyR') {
      el.btnReloadBots.click();
    } else if (e.code === 'KeyF') {
      toggleZenMode();
    } else if (e.code === 'Escape') {
      if (!el.promptModal.classList.contains('hidden')) {
        el.promptModal.classList.add('hidden');
      } else if (state.focusedBotId) {
        setFocus(null);
      } else if (state.zenMode) {
        toggleZenMode(false);
      }
    }
  });
}

async function init() {
  bindEvents();
  await loadBots(false);
  startNewMatch(false);
  requestAnimationFrame(gameLoop);
}

init().catch((err) => {
  console.error(err);
  showToast(`初始化失败: ${err.message}`);
});
