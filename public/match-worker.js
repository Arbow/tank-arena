import { TankArenaEngine } from '/engine.mjs';
import { createSafeBotRunner } from '/bot-runner.mjs';

// Produce exactly the ticks requested. The viewer controls playback and
// limits how much of the match can be queued while paused or backgrounded.
let engine;
self.onmessage = async ({data}) => {
  try {
    if (data.bots) {
      const entrants = await Promise.all(data.bots.map(async bot => {
        const mod = bot.loadError ? {} : await import(bot.url);
        return {...bot, runner:createSafeBotRunner(mod.default || mod,bot)};
      }));
      engine = new TankArenaEngine(entrants,data.options);
    }
    for (let i=0; i<data.count && !engine.finished; i++) {
      const events = engine.step();
      const {time,tick,tanks,bullets,shrinkRadius,finished} = engine;
      self.postMessage({
        time,tick,bullets,shrinkRadius,finished,events,
        tanks:tanks.map(({runner,...tank})=>tank),
        summary:finished ? engine.getSummary() : null,
      });
    }
  } catch (error) {
    self.postMessage({error:String(error)});
  }
};
