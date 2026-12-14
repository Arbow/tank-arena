// Bot 安全执行沙盒包装器 —— 捕获异常、清洗输出、统计运行耗时
import { clamp } from './engine.mjs';

export function createSafeBotRunner(botModule, fallbackMeta = {}) {
  const safeMod = botModule && typeof botModule === 'object' ? botModule : {};
  let totalTimeMs = 0;
  let maxTimeMs = 0;
  let calls = 0;
  let errorCount = 0;
  let lastError = null;

  const now = () =>
    typeof performance !== 'undefined' && typeof performance.now === 'function'
      ? performance.now()
      : Date.now();

  return {
    id: safeMod.id || fallbackMeta.id || 'unknown',
    name: safeMod.name || fallbackMeta.name || '未命名坦克',
    color: safeMod.color || fallbackMeta.color || '#3B82F6',
    isStarter: Boolean(safeMod.isStarter),

    init(arenaInfo) {
      if (typeof safeMod.init !== 'function') return;
      try {
        safeMod.init(arenaInfo);
      } catch (err) {
        errorCount += 1;
        lastError = err?.message || String(err);
      }
    },

    update(state) {
      if (typeof safeMod.update !== 'function') {
        return { throttle: 0, turn: 0, fire: false };
      }
      const start = now();
      try {
        const raw = safeMod.update(state);
        const elapsed = now() - start;
        calls += 1;
        totalTimeMs += elapsed;
        if (elapsed > maxTimeMs) maxTimeMs = elapsed;

        if (!raw || typeof raw !== 'object') {
          return { throttle: 0, turn: 0, fire: false };
        }
        return {
          throttle: clamp(Number(raw.throttle ?? 0), -1, 1),
          turn: clamp(Number(raw.turn ?? 0), -1, 1),
          fire: Boolean(raw.fire),
        };
      } catch (err) {
        const elapsed = now() - start;
        calls += 1;
        totalTimeMs += elapsed;
        if (elapsed > maxTimeMs) maxTimeMs = elapsed;
        errorCount += 1;
        lastError = err?.message || String(err);
        return { throttle: 0, turn: 0, fire: false };
      }
    },

    getStats() {
      return {
        calls,
        totalTimeMs,
        avgTimeMs: calls > 0 ? totalTimeMs / calls : 0,
        maxTimeMs,
        errorCount,
        lastError,
      };
    },
  };
}
