// 极简反弹坦克竞技场 —— 命令行极速批量跑分工具
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { TankArenaEngine, GAME_CONSTANTS } from './engine.mjs';
import { createSafeBotRunner } from './bot-runner.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const BOTS_DIR = path.join(__dirname, 'bots');
const REPORTS_DIR = path.join(__dirname, 'reports');

function parseArgs(argv) {
  const opts = {
    rounds: 30,
    map: 'maze',
    size: 'auto',
    shrink: false,
    bounces: GAME_CONSTANTS.MAX_BOUNCES,
    save: true,
    bots: null,
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--rounds' && argv[i + 1]) opts.rounds = Math.max(1, parseInt(argv[++i], 10) || 30);
    else if (arg === '--map' && argv[i + 1]) opts.map = argv[++i] === 'open' ? 'open' : 'maze';
    else if (arg === '--size' && argv[i + 1]) opts.size = argv[++i];
    else if (arg === '--shrink' && argv[i + 1]) opts.shrink = argv[++i] === 'true';
    else if (arg === '--bounces' && argv[i + 1]) opts.bounces = Math.max(1, parseInt(argv[++i], 10) || 12);
    else if (arg === '--no-save') opts.save = false;
    else if (arg === '--bots' && argv[i + 1]) {
      opts.bots = argv[++i].split(',').map((s) => s.trim()).filter(Boolean);
    }
  }
  return opts;
}

async function loadAllBots(filterIds) {
  const entries = await fs.readdir(BOTS_DIR, { withFileTypes: true });
  const files = entries
    .filter((e) => e.isFile() && e.name.endsWith('.js'))
    .map((e) => e.name)
    .sort((a, b) => a.localeCompare(b));

  const loaded = [];
  for (const file of files) {
    const fullPath = path.join(BOTS_DIR, file);
    const mod = await import(pathToFileURL(fullPath).href);
    const botExport = mod.default || mod;
    const baseId = file.replace(/\.js$/i, '');
    const id = botExport.id || baseId;
    if (filterIds && !filterIds.includes(id) && !filterIds.includes(baseId)) continue;
    loaded.push({
      file,
      id,
      name: botExport.name || baseId,
      color: botExport.color || '#3B82F6',
      botExport,
    });
  }
  return loaded;
}

function padDisplay(str, targetWidth) {
  let width = 0;
  for (const ch of String(str)) {
    width += ch.charCodeAt(0) > 255 ? 2 : 1;
  }
  const pad = Math.max(0, targetWidth - width);
  return String(str) + ' '.repeat(pad);
}

function generateMarkdownReport(standings, opts) {
  const now = new Date().toLocaleString('zh-CN', { hour12: false });
  const lines = [
    `# 极简反弹坦克竞技场 —— 批量跑分战报`,
    ``,
    `- **生成时间**：${now}`,
    `- **比赛局数**：${opts.rounds} 局`,
    `- **赛场设置**：地图 \`${opts.map}\` / 尺寸 \`${opts.size}\` / 残局缩圈 \`${opts.shrink ? '开启' : '关闭'}\` / 最大反弹 \`${opts.bounces}\` 次`,
    `- **计分规则**：第1名 +10 / 第2名 +6 / 第3名 +4 / 第4名 +2 / 前半区 +1；击杀敌人 +2；自爆或被自己反弹炮弹击杀 -1`,
    ``,
    `## 综合积分榜`,
    ``,
    `| 排名 | 选手名称 | 状态 | 总积分 | 胜场 (胜率) | 击杀 | 自杀 | 命中率 | 毒圈淘汰 | 均存活(s) | 报错 |`,
    `| :---: | :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |`,
  ];

  standings.forEach((s, idx) => {
    const winRate = ((s.wins / s.matches) * 100).toFixed(1);
    const acc = s.shotsFired > 0 ? ((s.hits / s.shotsFired) * 100).toFixed(1) : '0.0';
    const avgSurv = (s.totalSurvival / s.matches).toFixed(1);
    const status = s.isStarter ? '默认示例' : '正式参赛';
    lines.push(
      `| ${idx + 1} | **${s.name}** | ${status} | **${s.points}** | ${s.wins} (${winRate}%) | ${s.kills} | ${s.selfKills} | ${acc}% | ${s.shrinkDeaths} | ${avgSurv} | ${s.errors} |`
    );
  });

  lines.push('', '## 各选手死因与复盘线索（可直接发给对应模型优化代码）', '');
  for (const s of standings) {
    const topKillers = [...s.killedByMap.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 3)
      .map(([name, cnt]) => `${name} (${cnt}次)`)
      .join('、');
    lines.push(`### ${s.name}`);
    lines.push(`- **战绩概览**：积分 ${s.points}，吃鸡 ${s.wins}/${s.matches} 局，击杀 ${s.kills}，被自己炮弹反弹自杀 ${s.selfKills} 次，毒圈淘汰 ${s.shrinkDeaths} 次。`);
    lines.push(`- **命中效率**：开火 ${s.shotsFired} 发，命中敌人 ${s.hits} 发，单帧平均耗时 ${s.avgTimeMs.toFixed(3)} ms，运行时报错 ${s.errors} 次。`);
    lines.push(`- **主要天敌**：${topKillers || '暂无被敌方直接击杀记录'}。`);
    if (s.lastError) {
      lines.push(`- **最近报错**：\`${s.lastError}\``);
    }
    lines.push('');
  }

  return lines.join('\n');
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const botDefs = await loadAllBots(opts.bots);
  if (botDefs.length < 2) {
    console.error('至少需要 2 位参赛选手才能开赛！');
    process.exit(1);
  }

  console.log(`已加载 ${botDefs.length} 位选手，开始极速模拟 ${opts.rounds} 局（地图: ${opts.map}，缩圈: ${opts.shrink ? '开' : '关'}）...`);

  const board = new Map();
  for (const b of botDefs) {
    board.set(b.id, {
      id: b.id,
      name: b.name,
      isStarter: Boolean(b.botExport.isStarter),
      matches: 0,
      wins: 0,
      points: 0,
      kills: 0,
      selfKills: 0,
      shrinkDeaths: 0,
      bulletDeaths: 0,
      shotsFired: 0,
      hits: 0,
      totalSurvival: 0,
      errors: 0,
      lastError: null,
      totalExecMs: 0,
      totalCalls: 0,
      killedByMap: new Map(),
    });
  }

  const startMs = Date.now();
  const maxSteps = Math.ceil((GAME_CONSTANTS.MAX_MATCH_TIME + 2) / GAME_CONSTANTS.DT);

  for (let round = 1; round <= opts.rounds; round++) {
    const entrants = botDefs.map((b) => ({
      id: b.id,
      name: b.name,
      color: b.color,
      runner: createSafeBotRunner(b.botExport, b),
    }));

    const engine = new TankArenaEngine(entrants, {
      mapType: opts.map,
      sizeMode: opts.size,
      enableShrink: opts.shrink,
      maxBounces: opts.bounces,
      seed: Date.now() + round * 7919,
    });

    for (let step = 0; step < maxSteps && !engine.finished; step++) {
      engine.step();
    }

    const summary = engine.getSummary();
    const idToName = new Map(botDefs.map((b) => [b.id, b.name]));

    for (const r of summary.results) {
      const rec = board.get(r.id);
      if (!rec) continue;
      rec.matches += 1;
      if (summary.winnerId === r.id) rec.wins += 1;
      rec.points += r.points;
      rec.kills += r.kills;
      rec.selfKills += r.selfKills;
      if (r.deathCause === 'shrink') rec.shrinkDeaths += 1;
      if (r.deathCause === 'bullet') {
        rec.bulletDeaths += 1;
        const killerName = idToName.get(r.killedBy) || r.killedBy || '未知';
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
  }

  const elapsedSec = ((Date.now() - startMs) / 1000).toFixed(2);
  const standings = [...board.values()]
    .map((rec) => ({
      ...rec,
      avgTimeMs: rec.totalCalls > 0 ? rec.totalExecMs / rec.totalCalls : 0,
    }))
    .sort((a, b) => b.points - a.points || b.wins - a.wins || b.kills - a.kills);

  console.log(`\n模拟完成！共 ${opts.rounds} 局，耗时 ${elapsedSec}s\n`);
  console.log(
    `${padDisplay('排名', 6)}${padDisplay('选手名称', 26)}${padDisplay('积分', 8)}${padDisplay('胜场(胜率)', 14)}${padDisplay('击杀', 7)}${padDisplay('自杀', 7)}${padDisplay('均耗时ms', 11)}${padDisplay('报错', 6)}`
  );
  console.log('-'.repeat(85));
  standings.forEach((s, idx) => {
    const winStr = `${s.wins}(${((s.wins / s.matches) * 100).toFixed(1)}%)`;
    console.log(
      `${padDisplay(idx + 1, 6)}${padDisplay(s.name, 26)}${padDisplay(s.points, 8)}${padDisplay(winStr, 14)}${padDisplay(s.kills, 7)}${padDisplay(s.selfKills, 7)}${padDisplay(s.avgTimeMs.toFixed(3), 11)}${padDisplay(s.errors, 6)}`
    );
  });

  if (opts.save) {
    await fs.mkdir(REPORTS_DIR, { recursive: true });
    const now = new Date();
    const pad = (n) => String(n).padStart(2, '0');
    const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
    const reportPath = path.join(REPORTS_DIR, `benchmark-${stamp}.md`);
    await fs.writeFile(reportPath, generateMarkdownReport(standings, opts), 'utf8');
    console.log(`\n详细进化战报已保存至: ${reportPath}`);
  }
}

main().catch((err) => {
  console.error('跑分过程出错:', err);
  process.exit(1);
});
