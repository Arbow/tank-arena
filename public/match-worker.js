import { TankArenaEngine } from '/engine.mjs';
import { createSafeBotRunner } from '/bot-runner.mjs';

// Persistent simulation worker. Caches imported bot modules across rounds
// (keyed by cache-busted URL) and streams ticks in small batches tagged by matchId.
// Also runs single fast-simulation matches (`simRunOne`) inside a worker pool.
const moduleCache = new Map();
let engine = null;
let currentMatchId = 0;

async function loadBotModule(bot) {
  if (bot.loadError) return {};
  if (!moduleCache.has(bot.url)) {
    const mod = await import(bot.url);
    moduleCache.set(bot.url, mod.default || mod);
  }
  return moduleCache.get(bot.url);
}

function produce(matchId, count, batchSize = 4, firstFlush = 0) {
  if (!engine || engine.finished || matchId !== currentMatchId) return;
  let batch = [];
  let produced = 0;
  for (let i = 0; i < count && !engine.finished; i++) {
    const events = engine.step();
    const { time, tick, tanks, bullets, shrinkRadius, finished } = engine;
    batch.push({
      time,
      tick,
      // Physics mutates bullets and their trail arrays until the batch is sent.
      // Trail points are immutable, so adjacent frames can share them.
      bullets: bullets.map(b => ({ ...b, trail: b.trail.slice() })),
      shrinkRadius,
      finished,
      events,
      tanks: tanks.map(({ runner, ...tank }) => tank),
      summary: finished ? engine.getSummary() : null,
    });
    produced++;
    const limit = firstFlush && produced === firstFlush ? firstFlush : batchSize;
    if (batch.length >= limit || finished) {
      self.postMessage({ matchId, frames: batch });
      batch = [];
    }
  }
  if (batch.length) {
    self.postMessage({ matchId, frames: batch });
  }
}

self.onmessage = async ({ data }) => {
  try {
    if (data.clearCache) moduleCache.clear();
    if (data.type === 'warmup') {
      await Promise.all(data.bots.map(loadBotModule));
      return;
    }
    if (data.type === 'start') {
      currentMatchId = data.matchId;
      const entrants = await Promise.all(
        data.bots.map(async (bot) => {
          const exp = await loadBotModule(bot);
          return { ...bot, runner: createSafeBotRunner(exp, bot) };
        })
      );
      if (data.matchId !== currentMatchId) return;
      engine = new TankArenaEngine(entrants, data.options);
      // Flush first 2 ticks immediately so the viewer never stalls on round start.
      produce(data.matchId, data.count, data.batchSize || 4, 2);
      return;
    }
    if (data.type === 'step') {
      produce(data.matchId, data.count, data.batchSize || 4, 0);
      return;
    }
    if (data.type === 'simRunOne') {
      const { simId, roundNumber, bots, options, maxSteps } = data;
      const exportsList = await Promise.all(bots.map(loadBotModule));
      const entrants = bots.map((bot, i) => ({
        id: bot.id,
        name: bot.name,
        color: bot.color,
        runner: createSafeBotRunner(exportsList[i], bot),
      }));
      const simEngine = new TankArenaEngine(entrants, options);
      for (let s = 0; s < maxSteps && !simEngine.finished; s++) {
        simEngine.step();
      }
      self.postMessage({
        type: 'simRound',
        simId,
        roundNumber,
        summary: simEngine.getSummary(),
      });
    }
  } catch (error) {
    self.postMessage({
      matchId: data.matchId || currentMatchId,
      simId: data.simId || 0,
      error: String(error),
    });
  }
};
