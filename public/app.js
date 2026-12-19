import {SpriteBatch} from './batch.js';
import {burst, updateEffects} from './effects.js';
import { field } from './field.js';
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
    this.lastFireTs = 0;
    this.lastBounceTs = 0;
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
    const now = performance.now();
    if (now - this.lastFireTs < 30) return;
    this.lastFireTs = now;
    this.playTone(420, 0.08, 'triangle', 0.04, 150);
  }

  bounce() {
    const now = performance.now();
    if (now - this.lastBounceTs < 45) return;
    this.lastBounceTs = now;
    this.playTone(760, 0.045, 'sine', 0.025, 480);
  }

  kill() {
    this.playTone(180, 0.24, 'sawtooth', 0.06, 42);
  }
}

const sfx = new SoundFX();
const music = document.querySelector('#music');
music.volume = .32;

function syncMusic(restart = false) {
  if (restart || state.engine?.finished) music.currentTime = 0;
  if (!state.running || !sfx.enabled || state.engine?.finished) {
    music.pause();
  } else if (music.paused) {
    music.play().catch(error => {
      if (error.name !== 'AbortError') showToast('音乐播放失败，请检查浏览器声音权限');
    });
  }
}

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
  nextRenderTs: 0,
  accumulator: 0,
  interp: {
    alpha: 1,
    ready: false,
    tanks: new Map(),
    bullets: new Map(),
  },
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
  simBoard: document.getElementById('sim-board'),
  simBadge: document.getElementById('sim-badge'),
  simTitle: document.getElementById('sim-title'),
  simElapsed: document.getElementById('sim-elapsed'),
  simProgressFill: document.getElementById('sim-progress-fill'),
  simTopSub: document.getElementById('sim-top-sub'),
  simPodium: document.getElementById('sim-podium'),
  simFeedSub: document.getElementById('sim-feed-sub'),
  simFeed: document.getElementById('sim-feed'),
  simHint: document.getElementById('sim-hint'),
  btnSimStop: document.getElementById('btn-sim-stop'),
  btnSimStandings: document.getElementById('btn-sim-standings'),
  btnSimNext: document.getElementById('btn-sim-next'),
  btnSimClose: document.getElementById('btn-sim-close'),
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

const gl = el.canvas.getContext('webgl2',{alpha:false,antialias:false,depth:false,stencil:false});
const ctx = gl ? new SpriteBatch(gl) : el.canvas.getContext('2d');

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
        url: item.url + "?t=" + bust,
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
        url: item.url + "?t=" + bust,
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
  warmupWorker(loaded);
}

function getSelectedBots() {
  return state.bots.filter((b) => state.selectedIds.has(b.id));
}

function setFocus(botId) {
  state.focusedBotId = botId || null;
  if (botId) field.overview = false;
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

function renderStandings(includeReport = true) {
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

  if (includeReport && rows.some((r) => r.matches > 0)) {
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

function recordMatchResult(summary, { deferUI = false } = {}) {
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
  if (!deferUI) {
    renderRoster();
    renderStandings(true);
  }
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

function cancelAutoNext() {
  clearTimeout(state.autoNextTimer);
  clearInterval(state.autoNextCountdownInterval);
  el.winnerCountdown.classList.add('hidden');
}

let simulation = null;
let workerActive = false;
let matchSeq = 0;
let queue = [];
let queueHead = 0;
let pending = 0;
let fallbackSelected = null;
let fallbackOptions = null;

const PREFILL_TICKS = 48;
const REFILL_THRESHOLD = 32;
const REFILL_COUNT = 16;
const WORKER_BATCH_SIZE = 4;

function queueLength() {
  return queue.length - queueHead;
}

function resetQueue() {
  queue = [];
  queueHead = 0;
  pending = 0;
}

function fallbackToMainThread() {
  simulation?.terminate();
  simulation = null;
  workerActive = false;
  resetQueue();
  if (!fallbackSelected || !fallbackOptions) return;
  state.engine = new TankArenaEngine(
    fallbackSelected.map((bot) => ({
      ...bot,
      runner: createSafeBotRunner(bot.botExport, bot),
    })),
    fallbackOptions
  );
}

function ensureWorker() {
  if (simulation) return simulation;
  const worker = new Worker('/match-worker.js', { type: 'module' });
  const fail = () => {
    if (simulation !== worker) return;
    if (workerActive && !state.engine?.tick) return fallbackToMainThread();
    worker.terminate();
    simulation = null;
    workerActive = false;
    resetQueue();
    if (state.engine && !state.engine.finished) {
      state.engine.finished = true;
      state.running = false;
      updatePlayButton();
      showToast('模拟线程中断，请开始下一局');
    }
  };
  worker.onerror = fail;
  worker.onmessage = ({ data }) => {
    if (simulation !== worker) return;
    if (data.error) return fail();
    if (data.matchId !== matchSeq || !workerActive) return;
    const frames = data.frames;
    if (!frames || !frames.length) return;
    pending = Math.max(0, pending - frames.length);
    for (let i = 0; i < frames.length; i++) queue.push(frames[i]);
  };
  simulation = worker;
  return worker;
}

function warmupWorker(botList) {
  const bots = botList.map(({ id, name, color, url, loadError }) => ({ id, name, color, url, loadError }));
  try {
    const worker = ensureWorker();
    worker.postMessage({ type: 'warmup', bots, clearCache: true });
  } catch {
    // Worker unsupported; fallback path will run on main thread.
  }
}

function preparePlayback(selected, options) {
  matchSeq += 1;
  resetQueue();
  fallbackSelected = selected;
  fallbackOptions = options;
  // Provide the initial layout immediately, using the same seed as the worker.
  const bots = selected.map(({ id, name, color, url, loadError }) => ({ id, name, color, url, loadError }));
  state.engine = new TankArenaEngine(bots, options);
  try {
    const worker = ensureWorker();
    workerActive = true;
    pending = PREFILL_TICKS;
    worker.postMessage({
      type: 'start',
      matchId: matchSeq,
      bots,
      options,
      count: PREFILL_TICKS,
      batchSize: WORKER_BATCH_SIZE,
    });
  } catch {
    fallbackToMainThread();
  }
}

function advanceMatch() {
  if (!workerActive) return state.engine.step();
  const frame = queue[queueHead++];
  if (queueHead >= 64 && queueHead * 2 >= queue.length) {
    queue = queue.slice(queueHead);
    queueHead = 0;
  }
  const { events, summary, ...rest } = frame;
  Object.assign(state.engine, rest);
  if (summary) {
    state.engine.summary = summary;
    workerActive = false;
  } else if (queueLength() + pending <= REFILL_THRESHOLD) {
    pending += REFILL_COUNT;
    simulation.postMessage({
      type: 'step',
      matchId: matchSeq,
      count: REFILL_COUNT,
      batchSize: WORKER_BATCH_SIZE,
    });
  }
  return events;
}

function startNewMatch(autoStart = true) {
  cancelAutoNext();
  if (fastSim.running) stopFastSimulation(true);
  closeSimBoard();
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

  preparePlayback(selected, getEngineOptions(state.roundNumber));
  state.running = autoStart;
  state.accumulator = 0;
  state.lastFrameTs = 0;
  state.nextRenderTs = 0;
  state.interp.alpha = 1;
  state.interp.ready = false;
  state.interp.tanks.clear();
  state.interp.bullets.clear();
  state.introRemaining = autoStart && el.optSpawnPreview.checked ? state.introTotal : 0;
  if (state.introRemaining > 0) {
    el.introOverlay.classList.remove('hidden');
    el.introBadge.textContent = 'READY';
  } else {
    el.introOverlay.classList.add('hidden');
  }

  updatePlayButton(true);
  renderRoster();
  resizeCanvas();
  renderFrame();
  return true;
}

function updatePlayButton(restart = false) {
  syncMusic(restart);
  if (!state.engine || state.engine.finished) {
    el.btnPlayPause.textContent = state.running ? '暂停' : '开始观战';
    return;
  }
  el.btnPlayPause.textContent = state.running ? 'Ⅱ　暂停' : state.engine.time ? '▶︎　继续观战' : '▶︎　开始观战';
}

function handleEvents(events) {
  let someoneDied = false;
  for (const ev of events) {
    if (ev.type === 'fire') {
      sfx.fire();
      burst(state, ev);
    } else if (ev.type === 'bounce') {
      sfx.bounce();
      burst(state, ev);
    } else if (ev.type === 'kill' || ev.type === 'shrink_kill') {
      sfx.kill();
      someoneDied = true;
      state.wrecks.push({ x: ev.x, y: ev.y, color: ev.victimColor || '#ef4444' });
      burst(state, ev);
      pushKillFeed(ev);
    } else if (ev.type === 'match_end') {
      const summary = state.engine.summary ?? state.engine.getSummary();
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
    if (state.focusedBotId && !state.engine.tanks.some(t=>t.id===state.focusedBotId && t.alive)) setFocus(null);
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

const MAX_RENDER_DPR = 1.5;

function resizeCanvas() {
  if (!state.engine) return;
  const dpr = Math.min(window.devicePixelRatio || 1, MAX_RENDER_DPR);
  const {width, height} = el.canvasWrapper.getBoundingClientRect();
  el.canvas.width = Math.max(1, Math.round(width * dpr));
  el.canvas.height = Math.max(1, Math.round(height * dpr));
  field.dpr = dpr;
}

function setText(node, text) {
  if (node.textContent !== text) node.textContent = text;
}

function renderFrame(frameDt = GAME_CONSTANTS.DT) {
  const engine = state.engine;
  if (!engine) return;

  const arena = engine.arena;
  // 缩圈毒圈危险区渲染
  const shrinkActive = engine.options.enableShrink && engine.time >= GAME_CONSTANTS.SHRINK_START_TIME;
  field.draw(ctx, state, shrinkActive, frameDt);
  if (shrinkActive && !gl) {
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

  field.units(ctx, state, getDisplayLabel);
  ctx.restore();
  if (gl) ctx.flush();

  // 更新顶部战况条 HUD
  const aliveCount = engine.tanks.filter((t) => t.alive).length;
  setText(el.hudRound, `第 ${state.roundNumber} 局`);
  setText(el.hudTime, `${engine.time.toFixed(1)}s`);
  setText(el.hudAlive, `存活 ${aliveCount}/${engine.tanks.length}`);
  if (!engine.options.enableShrink) {
    setText(el.hudShrink, '缩圈关闭');
  } else if (shrinkActive) {
    setText(el.hudShrink, '⚠️ 毒圈收缩中');
  } else {
    const remain = Math.max(0, GAME_CONSTANTS.SHRINK_START_TIME - engine.time);
    setText(el.hudShrink, `${remain.toFixed(0)}s 后缩圈`);
  }
}

function capturePrevPose() {
  const engine = state.engine;
  if (!engine) return;
  const { tanks, bullets } = state.interp;
  for (const t of engine.tanks) {
    let rec = tanks.get(t.id);
    if (!rec) {
      rec = {};
      tanks.set(t.id, rec);
    }
    rec.x = t.x;
    rec.y = t.y;
    rec.angle = t.angle;
    rec.heading = field.tracks.poses.get(t.id)?.a ?? t.angle;
    rec.alive = t.alive;
  }
  bullets.clear();
  for (const b of engine.bullets) {
    bullets.set(b.id, { x: b.x, y: b.y, bounces: b.bounces });
  }
  state.interp.ready = true;
}

// Follow display VSync up to 120 FPS (60/90/120 Hz render every VSync; >120 Hz
// monitors are capped at 120 FPS). Keep physics locked at 60 Hz and interpolate
// render poses by `accumulator / DT` for smooth motion on 90/120 Hz displays.
const MAX_FRAME_DT = 0.05;
const MAX_TICKS_PER_FRAME = 12;
const MIN_RENDER_MS = 1000 / 120;
function gameLoop(ts) {
  if (!state.nextRenderTs) state.nextRenderTs = ts;
  if (ts < state.nextRenderTs - 1.0) {
    requestAnimationFrame(gameLoop);
    return;
  }
  state.nextRenderTs += MIN_RENDER_MS;
  if (ts - state.nextRenderTs > MIN_RENDER_MS) state.nextRenderTs = ts;

  if (!state.lastFrameTs) state.lastFrameTs = ts;
  const frameDt = Math.max(0, Math.min(MAX_FRAME_DT, (ts - state.lastFrameTs) / 1000));
  state.lastFrameTs = ts;

  if (state.engine && state.running && !state.engine.finished) {
    if (state.introRemaining > 0) {
      state.introRemaining = Math.max(0, state.introRemaining - frameDt);
      if (state.introRemaining <= 0.35 && state.introRemaining > 0) {
        el.introBadge.textContent = 'GO!';
      }
      if (state.introRemaining === 0) {
        el.introOverlay.classList.add('hidden');
        state.accumulator = 0;
      }
      state.interp.alpha = 1;
    } else {
      const simDt = frameDt * state.speed;
      if (state.particles.length > 0 || state.shockwaves.length > 0 || state.muzzleFlashes.length > 0) {
        updateEffects(state, simDt);
      }
      state.accumulator = Math.min(
        state.accumulator + simDt,
        GAME_CONSTANTS.DT * MAX_TICKS_PER_FRAME
      );
      let ticks = 0;
      while (state.accumulator >= GAME_CONSTANTS.DT && ticks < MAX_TICKS_PER_FRAME && !state.engine.finished) {
        if (workerActive && !queueLength()) {
          state.accumulator = Math.min(state.accumulator, GAME_CONSTANTS.DT);
          break;
        }
        capturePrevPose();
        state.accumulator -= GAME_CONSTANTS.DT;
        ticks++;
        handleEvents(advanceMatch());
        field.tracks.sample(state.engine);
      }
      state.interp.alpha =
        state.engine.finished || !state.interp.ready
          ? 1
          : Math.max(0, Math.min(1, state.accumulator / GAME_CONSTANTS.DT));
    }
  } else {
    state.interp.alpha = 1;
    if (state.particles.length > 0 || state.shockwaves.length > 0 || state.muzzleFlashes.length > 0) {
      updateEffects(state, frameDt || GAME_CONSTANTS.DT);
    }
  }

  renderFrame(frameDt || GAME_CONSTANTS.DT);
  requestAnimationFrame(gameLoop);
}

const fastSim = {
  id: 0,
  running: false,
  total: 0,
  completed: 0,
  dispatched: 0,
  baseRound: 0,
  startTs: 0,
  timer: null,
  fallbackTimer: null,
  workers: [],
  bots: null,
  baseOptions: null,
  maxSteps: 0,
};

function renderSimPodium() {
  const rows = [...state.standings.values()]
    .sort((a, b) => b.points - a.points || b.wins - a.wins || b.kills - a.kills)
    .slice(0, 3);
  const medals = ['🥇 #1', '🥈 #2', '🥉 #3'];
  const totalMatches = Math.max(0, ...rows.map((r) => r.matches));
  el.simTopSub.textContent = totalMatches > 0 ? `累计 ${totalMatches} 局` : '等待首局结算';

  el.simPodium.innerHTML = '';
  for (let i = 0; i < 3; i++) {
    const r = rows[i];
    const card = document.createElement('div');
    card.className = `sim-podium-card rank-${i + 1}`;
    if (!r || r.matches === 0) {
      card.innerHTML = `
        <div class="sim-podium-top">
          <span class="sim-rank-tag">${medals[i]}</span>
          <span class="sim-points">—</span>
        </div>
        <div class="sim-bot-line"><span class="sim-bot-meta">等待对局结果…</span></div>
      `;
    } else {
      const rate = r.matches > 0 ? Math.round((r.wins / r.matches) * 100) : 0;
      card.innerHTML = `
        <div class="sim-podium-top">
          <span class="sim-rank-tag">${medals[i]}</span>
          <span class="sim-points">${r.points}<small>分</small></span>
        </div>
        <div class="sim-bot-line">
          <span class="color-chip" style="background:${r.color}"></span>
          <span class="sim-bot-name" style="color:${r.color}" title="${r.name}">${r.name}</span>
        </div>
        <div class="sim-bot-meta">胜${r.wins} · 杀${r.kills} · 胜率${rate}%</div>
      `;
    }
    el.simPodium.appendChild(card);
  }
}

function prependSimRound(roundNumber, summary) {
  const placeholder = el.simFeed.querySelector('.sim-feed-empty');
  if (placeholder) placeholder.remove();

  const winner = summary.winnerId
    ? summary.results.find((r) => r.id === summary.winnerId)
    : null;
  const runnerUp = summary.results.find((r) => r.placement === 2 && r.id !== summary.winnerId);
  const timeoutLeader = !winner ? summary.results.find((r) => r.placement === 1 && r.alive) : null;

  const row = document.createElement('div');
  row.className = 'sim-round-row';

  const noEl = document.createElement('span');
  noEl.className = 'sim-round-no';
  noEl.textContent = `第 ${roundNumber} 局`;

  const winEl = document.createElement('div');
  winEl.className = 'sim-round-winner';
  if (winner) {
    const chip = document.createElement('span');
    chip.className = 'color-chip';
    chip.style.background = winner.color;
    const nameEl = document.createElement('span');
    nameEl.className = 'sim-round-winner-name';
    nameEl.style.color = winner.color;
    nameEl.textContent = `🏆 ${winner.name}`;
    nameEl.title = winner.name;
    winEl.append(chip, nameEl);
  } else {
    if (timeoutLeader) {
      const chip = document.createElement('span');
      chip.className = 'color-chip';
      chip.style.background = timeoutLeader.color;
      winEl.append(chip);
    }
    const drawEl = document.createElement('span');
    drawEl.className = 'sim-round-draw';
    drawEl.textContent = timeoutLeader
      ? `超时平局 · 领先 ${getDisplayLabel(timeoutLeader.name, 'short', false)}`
      : '平局 · 同归于尽';
    winEl.append(drawEl);
  }

  const metaEl = document.createElement('span');
  metaEl.className = 'sim-round-meta';
  const parts = [];
  if (winner) parts.push(`${winner.kills}杀`);
  if (runnerUp) parts.push(`亚军 ${getDisplayLabel(runnerUp.name, 'short', false)}`);
  parts.push(`${(summary.time || 0).toFixed(1)}s`);
  metaEl.textContent = parts.join(' · ');

  row.append(noEl, winEl, metaEl);
  el.simFeed.prepend(row);
}

function setSimControlsBusy(busy) {
  el.btnSim20.disabled = busy;
  el.btnSim50.disabled = busy;
  el.btnReloadBots.disabled = busy;
  const btnReset = document.getElementById('btn-reset-stats');
  if (btnReset) btnReset.disabled = busy;
}

function terminateSimWorkers() {
  for (const w of fastSim.workers) {
    try { w.terminate(); } catch { /* ignore */ }
  }
  fastSim.workers.length = 0;
}

function closeSimBoard() {
  el.simBoard.classList.add('hidden');
}

function finishFastSimulation(status) {
  fastSim.running = false;
  clearInterval(fastSim.timer);
  clearTimeout(fastSim.fallbackTimer);
  fastSim.timer = null;
  fastSim.fallbackTimer = null;
  terminateSimWorkers();
  setSimControlsBusy(false);

  const sec = ((performance.now() - fastSim.startTs) / 1000).toFixed(1);
  el.simElapsed.textContent = `${sec}s`;
  el.simBoard.classList.remove('is-done', 'is-stopped');
  el.simBoard.classList.add(status === 'done' ? 'is-done' : 'is-stopped');
  el.simBadge.textContent = status === 'done' ? '极速联赛 · 已完成' : '极速联赛 · 已中止';
  el.simTitle.textContent = `${fastSim.completed} / ${fastSim.total} 局`;
  el.simProgressFill.style.width = `${fastSim.total ? Math.round((fastSim.completed / fastSim.total) * 100) : 0}%`;
  el.simHint.textContent =
    status === 'done'
      ? `已完成全部 ${fastSim.completed} 局演算（耗时 ${sec}s），战绩已计入总榜`
      : `已中止，前 ${fastSim.completed} 局战绩已计入总榜`;

  el.btnSimStop.classList.add('hidden');
  el.btnSimStandings.classList.remove('hidden');
  el.btnSimNext.classList.remove('hidden');
  el.btnSimClose.classList.remove('hidden');

  renderRoster();
  renderStandings(true);
  renderSimPodium();
}

function stopFastSimulation(silent = false) {
  if (!fastSim.running) return;
  fastSim.id += 1;
  finishFastSimulation('stopped');
  if (!silent) showToast(`已停止极速模拟（已完成 ${fastSim.completed} 局）`);
}

function dispatchNextSimRound(worker, simId) {
  if (!fastSim.running || fastSim.id !== simId) return false;
  if (fastSim.dispatched >= fastSim.total) return false;
  fastSim.dispatched += 1;
  const roundNumber = fastSim.baseRound + fastSim.dispatched;
  const { seedBase, ...opts } = fastSim.baseOptions;
  worker.postMessage({
    type: 'simRunOne',
    simId,
    roundNumber,
    bots: fastSim.bots,
    options: { ...opts, seed: seedBase + roundNumber },
    maxSteps: fastSim.maxSteps,
  });
  return true;
}

function handleSimRoundMessage(data, worker = null) {
  if (!fastSim.running || data.simId !== fastSim.id) return;
  fastSim.completed += 1;
  const roundNumber = fastSim.baseRound + fastSim.completed;
  state.roundNumber = roundNumber;
  setText(el.hudRound, `第 ${state.roundNumber} 局`);
  recordMatchResult(data.summary, { deferUI: true });

  el.simTitle.textContent = `${fastSim.completed} / ${fastSim.total} 局`;
  el.simProgressFill.style.width = `${Math.round((fastSim.completed / fastSim.total) * 100)}%`;
  el.simFeedSub.textContent = `已完成 ${fastSim.completed} 局 · 最新置顶`;
  renderSimPodium();
  prependSimRound(roundNumber, data.summary);

  if (fastSim.completed >= fastSim.total) {
    const sec = ((performance.now() - fastSim.startTs) / 1000).toFixed(2);
    finishFastSimulation('done');
    showToast(`极速模拟 ${fastSim.total} 局完成（耗时 ${sec}s）`);
  } else if (worker) {
    dispatchNextSimRound(worker, data.simId);
  }
}

function runFastSimulationFallback(simId, selected) {
  const stepOne = () => {
    if (!fastSim.running || fastSim.id !== simId) return;
    if (fastSim.dispatched >= fastSim.total) return;
    fastSim.dispatched += 1;
    const roundNumber = fastSim.baseRound + fastSim.dispatched;
    const entrants = selected.map((b) => ({
      id: b.id,
      name: b.name,
      color: b.color,
      runner: createSafeBotRunner(b.botExport, b),
    }));
    const { seedBase, ...opts } = fastSim.baseOptions;
    const simEngine = new TankArenaEngine(entrants, { ...opts, seed: seedBase + roundNumber });
    for (let s = 0; s < fastSim.maxSteps && !simEngine.finished; s++) {
      simEngine.step();
    }
    handleSimRoundMessage({ simId, roundNumber, summary: simEngine.getSummary() });
    if (fastSim.running && fastSim.id === simId && fastSim.completed < fastSim.total) {
      fastSim.fallbackTimer = setTimeout(stepOne, 16);
    }
  };
  fastSim.fallbackTimer = setTimeout(stepOne, 16);
}

function runFastSimulation(rounds) {
  if (fastSim.running) return;
  const selected = getSelectedBots();
  if (selected.length < 2) {
    showToast('请至少勾选 2 位参赛选手');
    return;
  }

  cancelAutoNext();
  state.running = false;
  state.introRemaining = 0;
  el.introOverlay.classList.add('hidden');
  el.winnerBanner.classList.add('hidden');
  document.body.classList.remove('panel-open');
  updatePlayButton();

  const completedBefore = Math.max(0, ...[...state.standings.values()].map((r) => r.matches));
  const baseRound = completedBefore === 0 && state.roundNumber <= 1 ? 0 : state.roundNumber;
  const hw = navigator.hardwareConcurrency || 4;
  const poolSize = Math.min(rounds, Math.max(2, Math.min(6, hw - 2)));

  fastSim.id += 1;
  const simId = fastSim.id;
  fastSim.running = true;
  fastSim.total = rounds;
  fastSim.completed = 0;
  fastSim.dispatched = 0;
  fastSim.baseRound = baseRound;
  fastSim.startTs = performance.now();
  fastSim.maxSteps = Math.ceil((GAME_CONSTANTS.MAX_MATCH_TIME + 2) / GAME_CONSTANTS.DT);
  fastSim.baseOptions = {
    mapType: el.optMapType.value,
    sizeMode: el.optSizeMode.value,
    maxBounces: Number(el.optMaxBounces.value) || 12,
    enableShrink: el.optEnableShrink.checked,
    seedBase: Date.now(),
  };
  fastSim.bots = selected.map(({ id, name, color, url, loadError }) => ({
    id,
    name,
    color,
    url,
    loadError,
  }));

  setSimControlsBusy(true);
  el.simBoard.classList.remove('hidden', 'is-done', 'is-stopped');
  el.simBadge.textContent = '极速联赛 · 进行中';
  el.simTitle.textContent = `0 / ${rounds} 局`;
  el.simElapsed.textContent = '0.0s';
  el.simProgressFill.style.width = '0%';
  el.simFeedSub.textContent = '最新局置顶';
  el.simHint.textContent = `后台 ${poolSize} 线程并行演算中，画面保持流畅`;
  el.simFeed.innerHTML = '<div class="sim-feed-empty">正在并行开赛，即将持续推送各局胜者…</div>';
  el.btnSimStop.classList.remove('hidden');
  el.btnSimStandings.classList.add('hidden');
  el.btnSimNext.classList.add('hidden');
  el.btnSimClose.classList.add('hidden');
  renderSimPodium();

  clearInterval(fastSim.timer);
  fastSim.timer = setInterval(() => {
    if (!fastSim.running) return;
    el.simElapsed.textContent = `${((performance.now() - fastSim.startTs) / 1000).toFixed(1)}s`;
  }, 100);

  terminateSimWorkers();
  try {
    for (let i = 0; i < poolSize; i++) {
      const worker = new Worker('/match-worker.js', { type: 'module' });
      worker.onerror = () => {
        if (!fastSim.running || fastSim.id !== simId) return;
        stopFastSimulation(true);
        showToast('极速模拟线程异常中断');
      };
      worker.onmessage = ({ data }) => {
        if (!fastSim.running || data.simId !== simId) return;
        if (data.error) {
          stopFastSimulation(true);
          showToast(`极速模拟出错：${data.error}`);
          return;
        }
        if (data.type === 'simRound') {
          handleSimRoundMessage(data, worker);
        }
      };
      fastSim.workers.push(worker);
      dispatchNextSimRound(worker, simId);
    }
  } catch {
    terminateSimWorkers();
    el.simHint.textContent = '单线程分片演算中，可随时中止';
    runFastSimulationFallback(simId, selected);
  }
}

function setSpeed(speedVal) {
  state.speed = speedVal;
  document.querySelectorAll('.seg-btn').forEach((b) => {
    b.classList.toggle('active', Number(b.dataset.speed) === speedVal);
  });
}

function toggleZenMode(forceVal = null) {
  state.zenMode = forceVal !== null ? forceVal : !state.zenMode;
  document.body.classList.remove('panel-open');
  document.body.classList.toggle('zen-mode', state.zenMode);
  el.btnZenMode.classList.toggle('is-active', state.zenMode);
  el.btnZenMode.textContent = state.zenMode ? '退出大屏' : '纯净大屏';
  requestAnimationFrame(() => resizeCanvas());
}

function togglePlayPause() {
  if (fastSim.running) return;
  closeSimBoard();
  if (!state.engine || state.engine.finished) {
    startNewMatch(true);
    return;
  }
  state.running = !state.running;
  state.accumulator = 0;
  state.interp.alpha = 1;
  updatePlayButton();
}

function bindEvents() {
  document.querySelector('#panel').onclick = () => document.body.classList.toggle('panel-open');
  document.querySelector('#view').onclick = () => { field.overview = !field.overview; };
  document.querySelector('#radar').onclick = e => {
    const {width,height} = state.engine.arena;
    const x = width * e.offsetX / e.target.clientWidth;
    const y = height * e.offsetY / e.target.clientHeight;
    const dist = t => Math.hypot(t.x-x,t.y-y);
    const nearest = state.engine.tanks.filter(t=>t.alive).sort((a,b)=>dist(a)-dist(b))[0];
    if (nearest) setFocus(nearest.id);
  };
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
  el.btnSimStop.addEventListener('click', () => stopFastSimulation(false));
  el.btnSimClose.addEventListener('click', closeSimBoard);
  el.btnSimNext.addEventListener('click', () => startNewMatch(true));
  el.btnSimStandings.addEventListener('click', () => {
    closeSimBoard();
    document.body.classList.add('panel-open');
    document.querySelectorAll('.tab-btn').forEach((b) => {
      b.classList.toggle('active', b.dataset.tab === 'roster');
    });
    document.querySelectorAll('.tab-panel').forEach((p) => {
      p.classList.toggle('active', p.id === 'tab-roster');
    });
  });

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
    el.btnTheme.textContent = state.theme === 'classic' ? '夜战模式' : '日间模式';
    renderFrame();
  });

  el.btnSound.addEventListener('click', () => {
    sfx.enabled = !sfx.enabled;
    syncMusic();
    el.btnSound.textContent = `声音：${sfx.enabled ? '开' : '关'}`;
  });

  el.btnClearFocus.addEventListener('click', () => setFocus(null));

  el.canvas.addEventListener('click', (e) => {
    if (!state.engine) return;
    const rect = el.canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const rx = el.canvas.width / rect.width;
    const ry = el.canvas.height / rect.height;
    const ax = field.x + (e.clientX - rect.left - rect.width/2) * rx / field.scale;
    const ay = field.y + (e.clientY - rect.top - rect.height/2) * ry / field.sy;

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
      } else if (!el.simBoard.classList.contains('hidden')) {
        if (fastSim.running) stopFastSimulation(false);
        else closeSimBoard();
      } else if (document.body.classList.contains('panel-open')) {
        document.body.classList.remove('panel-open');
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
  await Promise.all([loadBots(false), field.load()]);
  el.btnPlayPause.disabled = false;
  startNewMatch(false);
  requestAnimationFrame(gameLoop);
}

init().catch((err) => {
  console.error(err);
  showToast(`初始化失败: ${err.message}`);
});
