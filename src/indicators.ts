import type { Bar, HelloSymbol, U64 } from '../vendor/makefun-bars.ts';

/** Validated OHLC bar summary stored in bounded per-symbol causal history. */
export interface BarSample {
  readonly o: number;
  readonly h: number;
  readonly l: number;
  readonly c: number;
  /** Single-bar Rogers-Satchell drift-independent variance contribution. */
  readonly rsVar: number;
  /** Effective multi-hop AMM pool depth in USDC at bar close. */
  readonly depthUsd: number;
}

/** Causal per-symbol feature snapshot computed at the current bar close. */
export interface SymbolMetrics {
  readonly symbol: string;
  readonly barsSeen: number;
  readonly close: number;
  /** Empirical-Bayes Rogers-Satchell 1h volatility estimate. */
  readonly sigma: number;
  /** Current-bar open-to-close log return. */
  readonly oc: number;
  /** Volatility-normalized open-to-close return. */
  readonly ocZ: number;
  readonly ret6: number;
  readonly ret12: number;
  readonly ret24: number;
  readonly ret36: number;
  /** Volatility-scaled 6h cumulative return z-score. */
  readonly z6: number;
  /** Volatility-normalized lower-wick buyer absorption depth. */
  readonly lwk: number;
  /** Volatility-normalized upper-wick supply rejection ratio. */
  readonly uwk: number;
  /** Volatility-normalized total high-low range expansion. */
  readonly hlv: number;
  /** Effective multi-hop AMM pool depth in USDC. */
  readonly depthUsd: number;
  /** True iff the symbol received a valid bar in the current batch. */
  readonly fresh: boolean;
}

/** Cross-sectional market regime summary across all active symbols. */
export interface BasketMetrics {
  readonly count: number;
  /** 12h Bayesian upside-vs-downside realized semi-variance log ratio. */
  readonly ud12: number;
  /** 24h Bayesian upside-vs-downside realized semi-variance log ratio. */
  readonly ud24: number;
  readonly bOc: number;
  readonly b12: number;
  readonly b24: number;
  readonly b36: number;
  readonly bLwk: number;
  readonly bUwk: number;
  /** Fraction of tracked symbols with positive 12h log return. */
  readonly breadth12: number;
  readonly items: SymbolMetrics[];
}

const SEMI_VAR_PRIOR_BASE = 7 * 3 * (0.008 * 0.008);
const RS_PRIOR_WEIGHT = 3;
const RS_PRIOR_VAR = RS_PRIOR_WEIGHT * 0.006 * 0.006;
const MIN_SIGMA = 0.0025;

/** Clamps a numeric score into the closed unit interval [0, 1]. */
export function clampUnit(value: number): number {
  if (!Number.isFinite(value) || value <= 0) return 0;
  if (value >= 1) return 1;
  return value;
}

/**
 * Computes effective single-hop equivalent AMM depth in USDC from multi-hop
 * constant-product route reserves: D_eff = 1 / sum(1 / D_i).
 */
export function effectiveDepthUsd(cDepth: readonly U64[]): number {
  if (!Array.isArray(cDepth) || cDepth.length === 0) return 0;
  let invSum = 0;
  for (const raw of cDepth) {
    const usd = Number(raw) / 1_000_000;
    if (!Number.isFinite(usd) || usd <= 0) return 0;
    invSum += 1 / usd;
  }
  return invSum > 0 && Number.isFinite(invSum) ? 1 / invSum : 0;
}

/**
 * Validates raw wire OHLC strings and computes the bar's Rogers-Satchell
 * variance term. Returns null on corrupt, zero, negative, or inverted bars.
 */
export function parseBarSample(bar: Bar, priceScale: number): BarSample | null {
  if (!Number.isInteger(priceScale) || priceScale < 0 || priceScale > 18) return null;
  const scale = 10 ** priceScale;
  const o = Number(bar.o) / scale;
  const h = Number(bar.h) / scale;
  const l = Number(bar.l) / scale;
  const c = Number(bar.c) / scale;

  if (!Number.isFinite(o) || !Number.isFinite(h) || !Number.isFinite(l) || !Number.isFinite(c)) {
    return null;
  }
  if (!(o > 0 && h > 0 && l > 0 && c > 0)) return null;
  if (h < l || h < o || h < c || l > o || l > c) return null;

  const rawRs = Math.log(h / c) * Math.log(h / o) + Math.log(l / c) * Math.log(l / o);
  const rsVar = Number.isFinite(rawRs) && rawRs > 0 ? rawRs : 0;
  const depthUsd = effectiveDepthUsd(bar.c_depth);
  return { o, h, l, c, rsVar, depthUsd };
}

/**
 * Computes causal Pearson correlation of hourly log returns between two assets
 * over the trailing `window` bars. On bar 1, detects near-identical twin moves
 * (such as liquid staking derivatives and their underlying spot asset).
 */
export function computePairCorrelation(
  seriesA: readonly BarSample[],
  seriesB: readonly BarSample[],
  window = 24,
): number {
  const n = Math.min(seriesA.length, seriesB.length);
  if (n === 0) return 0;
  if (n === 1) {
    const a0 = seriesA[0];
    const b0 = seriesB[0];
    const diff =
      Math.abs(Math.log(a0.c / a0.o) - Math.log(b0.c / b0.o)) +
      Math.abs(Math.log(a0.h / a0.l) - Math.log(b0.h / b0.l));
    return diff < 0.0008 ? 0.995 : 0;
  }

  const len = Math.min(n, window);
  const xs: number[] = [];
  const ys: number[] = [];
  for (let i = n - len; i < n; i++) {
    const rx = i === 0 ? Math.log(seriesA[0].c / seriesA[0].o) : Math.log(seriesA[i].c / seriesA[i - 1].c);
    const ry = i === 0 ? Math.log(seriesB[0].c / seriesB[0].o) : Math.log(seriesB[i].c / seriesB[i - 1].c);
    xs.push(rx);
    ys.push(ry);
  }

  let meanX = 0;
  let meanY = 0;
  for (let i = 0; i < xs.length; i++) {
    meanX += xs[i];
    meanY += ys[i];
  }
  meanX /= xs.length;
  meanY /= ys.length;

  let cov = 0;
  let varX = 0;
  let varY = 0;
  for (let i = 0; i < xs.length; i++) {
    const dx = xs[i] - meanX;
    const dy = ys[i] - meanY;
    cov += dx * dy;
    varX += dx * dx;
    varY += dy * dy;
  }
  if (varX <= 1e-14 || varY <= 1e-14) return 0;
  const corr = cov / Math.sqrt(varX * varY);
  return Number.isFinite(corr) ? corr : 0;
}

/**
 * Aggregates per-symbol volatility, multi-horizon returns, candlestick wick
 * absorption ratios, and cross-sectional Bayesian semi-variance ratios.
 */
export function computeUniverseMetrics(
  symbols: readonly HelloSymbol[],
  history: ReadonlyMap<string, readonly BarSample[]>,
  freshSymbols: ReadonlySet<string>,
): BasketMetrics {
  let up12 = SEMI_VAR_PRIOR_BASE;
  let dn12 = SEMI_VAR_PRIOR_BASE;
  let up24 = SEMI_VAR_PRIOR_BASE * 1.5;
  let dn24 = SEMI_VAR_PRIOR_BASE * 1.5;

  let sumOc = 0;
  let sum12 = 0;
  let sum24 = 0;
  let sum36 = 0;
  let sumLwk = 0;
  let sumUwk = 0;
  let positive12 = 0;
  let count = 0;

  const items: SymbolMetrics[] = [];

  for (const meta of symbols) {
    const symbol = meta.symbol;
    const arr = history.get(symbol);
    if (!arr || arr.length === 0) continue;

    const n = arr.length;
    const last = arr[n - 1];

    for (let i = Math.max(0, n - 12); i < n; i++) {
      const r = i === 0 ? Math.log(arr[0].c / arr[0].o) : Math.log(arr[i].c / arr[i - 1].c);
      if (r > 0) up12 += r * r;
      else dn12 += r * r;
    }
    for (let i = Math.max(0, n - 24); i < n; i++) {
      const r = i === 0 ? Math.log(arr[0].c / arr[0].o) : Math.log(arr[i].c / arr[i - 1].c);
      if (r > 0) up24 += r * r;
      else dn24 += r * r;
    }

    const volWin = Math.min(n, 16);
    let sumVar = RS_PRIOR_VAR;
    for (let i = n - volWin; i < n; i++) {
      sumVar += arr[i].rsVar;
    }
    const sigma = Math.max(MIN_SIGMA, Math.sqrt(sumVar / (RS_PRIOR_WEIGHT + volWin)));

    const logRet = (lookback: number): number => {
      if (n === 1) return Math.log(last.c / last.o);
      const refIdx = n - 1 - Math.min(n - 1, lookback);
      return Math.log(last.c / arr[refIdx].c);
    };

    const oc = Math.log(last.c / last.o);
    const ocZ = oc / sigma;
    const ret6 = logRet(6);
    const ret12 = logRet(12);
    const ret24 = logRet(24);
    const ret36 = logRet(36);
    const z6 = ret6 / (sigma * Math.sqrt(Math.max(1, Math.min(n - 1, 6))));

    const bodyLow = Math.min(last.o, last.c);
    const bodyHigh = Math.max(last.o, last.c);
    const lwk = Math.log(bodyLow / last.l) / sigma;
    const uwk = Math.log(last.h / bodyHigh) / sigma;
    const hlv = Math.log(last.h / last.l) / sigma;

    sumOc += oc;
    sum12 += ret12;
    sum24 += ret24;
    sum36 += ret36;
    sumLwk += lwk;
    sumUwk += uwk;
    if (ret12 > 0) positive12++;
    count++;

    items.push({
      symbol,
      barsSeen: n,
      close: last.c,
      sigma,
      oc,
      ocZ,
      ret6,
      ret12,
      ret24,
      ret36,
      z6,
      lwk,
      uwk,
      hlv,
      depthUsd: last.depthUsd,
      fresh: freshSymbols.has(symbol),
    });
  }

  return {
    count,
    ud12: Math.log(up12 / dn12),
    ud24: Math.log(up24 / dn24),
    bOc: count > 0 ? sumOc / count : 0,
    b12: count > 0 ? sum12 / count : 0,
    b24: count > 0 ? sum24 / count : 0,
    b36: count > 0 ? sum36 / count : 0,
    bLwk: count > 0 ? sumLwk / count : 0,
    bUwk: count > 0 ? sumUwk / count : 0,
    breadth12: count > 0 ? positive12 / count : 0,
    items,
  };
}
