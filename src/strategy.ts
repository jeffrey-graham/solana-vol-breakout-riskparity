import type { BarsState, Batch, Bot, OrderInput } from '../vendor/makefun-bars.ts';
import type { StrategyConfig } from './config.ts';
import { mergeConfig } from './config.ts';
import type { BarSample } from './indicators.ts';
import { computeUniverseMetrics, parseBarSample } from './indicators.ts';
import { PortfolioEngine } from './portfolio.ts';
import { buildExecutionOrders } from './execution.ts';

/**
 * Creates a deterministic, zero-dependency `bars-replay/v1` Bot instance.
 * Optional `overrides` are exposed for unit testing and parameter sensitivity audits.
 */
export function createBot(overrides?: Partial<StrategyConfig>): Bot {
  const cfg = mergeConfig(overrides);
  let priceScales = new Map<string, number>();
  let history = new Map<string, BarSample[]>();
  let engine = new PortfolioEngine(cfg);

  return {
    onHello(state: BarsState): void {
      priceScales = new Map<string, number>();
      history = new Map<string, BarSample[]>();
      for (const meta of state.hello.symbols) {
        priceScales.set(meta.symbol, meta.price_scale);
        history.set(meta.symbol, []);
      }
      engine = new PortfolioEngine(cfg);
    },

    onBatch(state: BarsState, batch: Batch): OrderInput[] {
      const freshSymbols = new Set<string>();

      for (const bar of batch.bars) {
        const scale = priceScales.get(bar.symbol);
        if (scale === undefined) continue;
        const sample = parseBarSample(bar, scale);
        if (!sample) continue;

        const series = history.get(bar.symbol);
        if (!series) continue;
        series.push(sample);
        if (series.length > cfg.maxHistoryBars) {
          series.shift();
        }
        freshSymbols.add(bar.symbol);
      }

      // During warm-up batches, accumulate indicator history without trading.
      if (state.warmingUp) return [];

      const basket = computeUniverseMetrics(state.hello.symbols, history, freshSymbols);
      const targets = engine.computeTargets(state, basket, history);
      return buildExecutionOrders(state, targets, freshSymbols, cfg);
    },
  };
}
