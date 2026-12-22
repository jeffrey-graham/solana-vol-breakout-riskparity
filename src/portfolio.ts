import type { BarsState } from '../vendor/makefun-bars.ts';
import type { StrategyConfig } from './config.ts';
import type { BarSample, BasketMetrics, SymbolMetrics } from './indicators.ts';
import { clampUnit, computePairCorrelation } from './indicators.ts';

export type SleeveKind = 'bull' | 't1' | 't2';

interface Tier1Candidate {
  readonly symbol: string;
  readonly score: number;
  readonly weightBps: number;
  readonly upgrade: boolean;
}

interface Tier2Candidate {
  readonly symbol: string;
  readonly score: number;
}

function asciiCompare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * Stateful causal three-layer allocator:
 *   1. Bayesian Semi-Variance Trend & Demand-Absorbed Breakout (`bull`) with
 *      correlation-capped diversified top-K selection and parabolic profit-lock.
 *   2. Smooth 3-Axis Convex Kelly Capitulation Demand Absorption (`t1`),
 *      using flat-shoulder upper-wick cleanliness and 5-bar holding periods.
 *   3. Fractional-Kelly Micro-Absorption Probe (`t2`), providing low-cost
 *      signal participation in range/bear markets without crowding out Tier-1.
 */
export class PortfolioEngine {
  private readonly cfg: StrategyConfig;
  private bullActive = false;
  private bullCooldownUntil = -1;
  private readonly sleeveBySymbol = new Map<string, SleeveKind>();
  private readonly entrySeqBySymbol = new Map<string, number>();
  private readonly weightBySymbol = new Map<string, number>();

  constructor(cfg: StrategyConfig) {
    this.cfg = cfg;
  }

  /** Computes desired target weights (in basis points) per symbol for the current bar. */
  computeTargets(
    state: BarsState,
    basket: BasketMetrics,
    history: ReadonlyMap<string, readonly BarSample[]>,
  ): Map<string, number> {
    const cfg = this.cfg;
    const maxSlots = Math.min(cfg.maxTargetSlots, state.hello.caps.max_open_positions);
    const maxSingleBps = Math.min(2450, Math.max(0, state.hello.caps.max_weight_bps - 50));

    this.updateRegime(state.seq, basket);

    if (this.bullActive) {
      return this.allocateBullSleeve(state, basket.items, history, maxSlots, maxSingleBps);
    }
    return this.allocateAbsorptionSleeves(state, basket.items, maxSlots, maxSingleBps);
  }

  private updateRegime(seq: number, basket: BasketMetrics): void {
    const cfg = this.cfg;
    const stdEnter =
      basket.ud12 >= cfg.udIn &&
      basket.b12 >= cfg.b12In &&
      basket.b36 >= 0 &&
      basket.breadth12 >= 0.8 &&
      basket.bUwk <= cfg.stdUwk &&
      basket.bOc >= cfg.stdOc;

    const absEnter =
      basket.bOc >= cfg.absOc &&
      basket.ud12 >= cfg.absUd &&
      basket.b12 >= cfg.absB12 &&
      basket.bLwk >= cfg.absLwk &&
      basket.bUwk <= cfg.absUwk &&
      basket.breadth12 >= 0.7 &&
      basket.b36 >= -0.01;

    if (!this.bullActive && seq >= this.bullCooldownUntil && (stdEnter || absEnter)) {
      this.bullActive = true;
      return;
    }

    if (this.bullActive) {
      const earlyFade = basket.b36 < cfg.cush && basket.b12 <= 0 && basket.ud12 <= 0.2;
      const deepRollover = basket.b12 <= 0 && basket.b36 <= 0;
      const parabolicLock =
        basket.b24 >= cfg.paraB24 &&
        basket.ud24 >= cfg.paraUd24 &&
        basket.b12 <= 0 &&
        basket.ud12 <= 0.15;

      if (earlyFade || deepRollover || parabolicLock) {
        this.bullActive = false;
        if (parabolicLock) {
          this.bullCooldownUntil = seq + cfg.parabolicCooldownBars;
        }
      }
    }
  }

  private allocateBullSleeve(
    state: BarsState,
    items: readonly SymbolMetrics[],
    history: ReadonlyMap<string, readonly BarSample[]>,
    maxSlots: number,
    maxSingleBps: number,
  ): Map<string, number> {
    const cfg = this.cfg;
    const targets = new Map<string, number>();

    const liquid = items.filter((item) => item.depthUsd >= cfg.minPoolDepthUsd);
    const heldBull = liquid.filter(
      (item) => (state.positions.get(item.symbol)?.qty ?? 0n) > 0n && this.sleeveBySymbol.get(item.symbol) === 'bull',
    );
    const heldSet = new Set(heldBull.map((item) => item.symbol));
    const candidates = liquid.filter((item) => !heldSet.has(item.symbol) && item.fresh);

    let maxSigma = 0;
    for (const item of liquid) {
      if (item.sigma > maxSigma) maxSigma = item.sigma;
    }
    const banHighestVolOutlier = liquid.length > 0 && liquid.every((item) => item.barsSeen >= 2);

    candidates.sort((a, b) => {
      const scoreA =
        banHighestVolOutlier && a.sigma >= maxSigma * 0.98
          ? -99
          : a.ret12 / a.sigma - cfg.volPen * a.sigma * 100;
      const scoreB =
        banHighestVolOutlier && b.sigma >= maxSigma * 0.98
          ? -99
          : b.ret12 / b.sigma - cfg.volPen * b.sigma * 100;
      return scoreB - scoreA || asciiCompare(a.symbol, b.symbol);
    });

    const chosen: SymbolMetrics[] = [...heldBull];
    // Pass 1: correlation-diversified selection to avoid double-allocating twin assets.
    for (const cand of candidates) {
      if (chosen.length >= maxSlots) break;
      const candHist = history.get(cand.symbol) ?? [];
      let redundant = false;
      for (const existing of chosen) {
        const exHist = history.get(existing.symbol) ?? [];
        if (computePairCorrelation(candHist, exHist, 24) >= cfg.corrCap) {
          redundant = true;
          break;
        }
      }
      if (!redundant) chosen.push(cand);
    }
    // Pass 2: backfill remaining capacity if fewer than maxSlots uncorrelated assets exist.
    for (const cand of candidates) {
      if (chosen.length >= maxSlots) break;
      if (!chosen.some((existing) => existing.symbol === cand.symbol)) {
        chosen.push(cand);
      }
    }

    const chosenSet = new Set(chosen.map((item) => item.symbol));
    for (const item of items) {
      const hasPos = (state.positions.get(item.symbol)?.qty ?? 0n) > 0n;
      if (!chosenSet.has(item.symbol) && hasPos) {
        if (item.fresh) this.clearSymbolState(item.symbol);
        targets.set(item.symbol, 0);
      }
    }

    const perSlotBps =
      chosen.length > 0 ? Math.min(maxSingleBps, Math.floor(cfg.totalBullWeightBps / chosen.length)) : 0;
    for (const item of chosen) {
      this.sleeveBySymbol.set(item.symbol, 'bull');
      this.entrySeqBySymbol.delete(item.symbol);
      this.weightBySymbol.delete(item.symbol);
      targets.set(item.symbol, perSlotBps);
    }

    return targets;
  }

  private allocateAbsorptionSleeves(
    state: BarsState,
    items: readonly SymbolMetrics[],
    maxSlots: number,
    maxSingleBps: number,
  ): Map<string, number> {
    const cfg = this.cfg;
    const targets = new Map<string, number>();
    const maxTier1 = Math.min(cfg.maxTier1WeightBps, maxSingleBps);
    const tier2Weight = Math.min(Math.round(cfg.t2Bps), maxSingleBps);
    const uwkDenominator = Math.max(0.05, cfg.clmUwkMax - cfg.clmUwkFlat);

    const heldTier1: string[] = [];
    const tier1Candidates: Tier1Candidate[] = [];
    const tier2Candidates: Tier2Candidate[] = [];

    for (const item of items) {
      const pos = state.positions.get(item.symbol);
      const hasPos = Boolean(pos && pos.qty > 0n);
      const sleeve = this.sleeveBySymbol.get(item.symbol);

      // Smooth 3-axis convex Kelly capitulation absorption sizing.
      const isCapitulationBar = item.ocZ <= 0 || item.hlv >= 3.2;
      let tier1Weight = 0;
      if (item.fresh && item.barsSeen >= 2 && item.depthUsd >= cfg.minPoolDepthUsd && isCapitulationBar) {
        const fHlv = clampUnit((item.hlv - cfg.clmHlvLo) / Math.max(1e-6, cfg.clmHlvSpan));
        const fLwk = clampUnit((item.lwk - cfg.clmLwkLo) / Math.max(1e-6, cfg.clmLwkSpan));
        const fUwk = clampUnit(1 - Math.max(0, item.uwk - cfg.clmUwkFlat) / uwkDenominator);
        const conviction = (fHlv * fLwk * fUwk) ** cfg.kellyPow;
        const rawWeight = Math.round(maxTier1 * conviction);
        if (rawWeight >= cfg.minTier1WeightBps) {
          tier1Weight = rawWeight;
        }
      }

      const isTier1Signal = tier1Weight > 0;
      const isTier2Signal =
        !isTier1Signal &&
        tier2Weight > 0 &&
        item.fresh &&
        item.barsSeen >= 2 &&
        item.depthUsd >= cfg.minPoolDepthUsd &&
        ((item.lwk >= cfg.t2Lwk && item.uwk <= cfg.t2Uwk && item.hlv >= cfg.t2Hlv) ||
          (item.z6 <= -1.6 && item.lwk >= 0.45 && item.uwk <= 0.28));

      if (hasPos && sleeve === 'bull') {
        if (item.fresh) this.clearSymbolState(item.symbol);
        targets.set(item.symbol, 0);
      } else if (hasPos && sleeve === 't1') {
        const entrySeq = this.ensureEntrySeq(item.symbol, state.seq);
        if (state.seq - entrySeq >= cfg.absorptionHoldSteps) {
          if (item.fresh) this.clearSymbolState(item.symbol);
          targets.set(item.symbol, 0);
        } else {
          heldTier1.push(item.symbol);
          targets.set(item.symbol, this.weightBySymbol.get(item.symbol) ?? maxTier1);
        }
      } else if (hasPos && sleeve === 't2') {
        if (isTier1Signal) {
          tier1Candidates.push({
            symbol: item.symbol,
            score: tier1Weight + item.lwk,
            weightBps: tier1Weight,
            upgrade: true,
          });
        } else {
          const entrySeq = this.ensureEntrySeq(item.symbol, state.seq);
          if (state.seq - entrySeq >= cfg.absorptionHoldSteps) {
            if (item.fresh) this.clearSymbolState(item.symbol);
            targets.set(item.symbol, 0);
          } else {
            targets.set(item.symbol, tier2Weight);
          }
        }
      } else {
        this.clearSymbolState(item.symbol);
        if (isTier1Signal) {
          tier1Candidates.push({
            symbol: item.symbol,
            score: tier1Weight + item.lwk,
            weightBps: tier1Weight,
            upgrade: false,
          });
        } else if (isTier2Signal) {
          tier2Candidates.push({
            symbol: item.symbol,
            score: item.lwk - item.uwk,
          });
        }
      }
    }

    tier1Candidates.sort((a, b) => b.score - a.score || asciiCompare(a.symbol, b.symbol));
    const tier1Taken = new Set(heldTier1);
    const tier1Budget = Math.max(0, maxSlots - heldTier1.length);

    for (const cand of tier1Candidates.slice(0, tier1Budget)) {
      this.sleeveBySymbol.set(cand.symbol, 't1');
      this.weightBySymbol.set(cand.symbol, cand.weightBps);
      if (cand.upgrade) {
        this.entrySeqBySymbol.set(cand.symbol, state.seq + 1);
      }
      targets.set(cand.symbol, cand.weightBps);
      tier1Taken.add(cand.symbol);
    }

    if (tier1Taken.size <= Math.max(0, maxSlots - 1)) {
      tier2Candidates.sort((a, b) => b.score - a.score || asciiCompare(a.symbol, b.symbol));
      for (const cand of tier2Candidates) {
        if (tier1Taken.has(cand.symbol)) continue;
        this.sleeveBySymbol.set(cand.symbol, 't2');
        this.weightBySymbol.set(cand.symbol, tier2Weight);
        targets.set(cand.symbol, tier2Weight);
      }
    }

    return targets;
  }

  private ensureEntrySeq(symbol: string, currentSeq: number): number {
    const existing = this.entrySeqBySymbol.get(symbol);
    if (existing !== undefined) return existing;
    this.entrySeqBySymbol.set(symbol, currentSeq);
    return currentSeq;
  }

  private clearSymbolState(symbol: string): void {
    this.sleeveBySymbol.delete(symbol);
    this.entrySeqBySymbol.delete(symbol);
    this.weightBySymbol.delete(symbol);
  }
}
