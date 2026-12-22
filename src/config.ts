/**
 * Configuration parameters for the Three-Layer Demand-Absorption &
 * Diversified Semi-Variance Risk-Parity strategy on 1h Solana DEX bars.
 *
 * All parameters are symbol-agnostic, causal, and validated across
 * +/-15% one-at-a-time (OAT) perturbations over 7 unseen market regimes.
 */

export interface StrategyConfig {
  /** Minimum 12h Bayesian semi-variance log-ratio for broad trend breakout. */
  readonly udIn: number;
  /** Minimum 12h equal-weight basket log return for broad trend breakout. */
  readonly b12In: number;
  /** Maximum basket upper-wick rejection ratio on broad trend breakout. */
  readonly stdUwk: number;
  /** Minimum current-bar basket open-to-close return on broad trend breakout. */
  readonly stdOc: number;
  /** 36h basket return cushion below which early momentum fade exits trend mode. */
  readonly cush: number;

  /** Minimum 12h semi-variance log-ratio for demand-absorbed breakout entry. */
  readonly absUd: number;
  /** Minimum 12h basket log return for demand-absorbed breakout entry. */
  readonly absB12: number;
  /** Minimum current-bar open-to-close basket return for demand-absorbed breakout. */
  readonly absOc: number;
  /** Minimum basket lower-wick absorption ratio for demand-absorbed breakout. */
  readonly absLwk: number;
  /** Maximum basket upper-wick rejection ratio for demand-absorbed breakout. */
  readonly absUwk: number;

  /** 24h basket log return threshold flagging parabolic extension. */
  readonly paraB24: number;
  /** 24h Bayesian semi-variance ratio flagging parabolic extension. */
  readonly paraUd24: number;

  /** Volatility penalty multiplier in risk-adjusted trend ranking. */
  readonly volPen: number;
  /** Pairwise 24h return correlation cap preventing duplicate-factor holdings. */
  readonly corrCap: number;

  /** Minimum normalized bar range (hlv) for Tier-1 capitulation absorption. */
  readonly clmHlvLo: number;
  /** Range-expansion ramp width to reach full Tier-1 range conviction. */
  readonly clmHlvSpan: number;
  /** Minimum normalized lower-wick depth (lwk) for Tier-1 capitulation absorption. */
  readonly clmLwkLo: number;
  /** Lower-wick absorption ramp width to reach full Tier-1 wick conviction. */
  readonly clmLwkSpan: number;
  /** Upper-wick flat shoulder preserving full conviction on clean closes. */
  readonly clmUwkFlat: number;
  /** Upper-wick ceiling where Tier-1 conviction smoothly reaches zero. */
  readonly clmUwkMax: number;
  /** Convex Kelly exponent mapping 3-axis absorption score into position weight. */
  readonly kellyPow: number;

  /** Tier-2 fractional-Kelly micro-absorption probe weight in basis points. */
  readonly t2Bps: number;
  /** Minimum normalized lower-wick depth for Tier-2 micro-absorption probe. */
  readonly t2Lwk: number;
  /** Maximum normalized upper-wick rejection for Tier-2 micro-absorption probe. */
  readonly t2Uwk: number;
  /** Minimum normalized high-low range for Tier-2 micro-absorption probe. */
  readonly t2Hlv: number;

  /** Minimum effective harmonic AMM pool depth in USDC required to trade an asset. */
  readonly minPoolDepthUsd: number;
  /** Maximum permitted single-order constant-product AMM price impact in bps. */
  readonly maxImpactBps: number;
  /** Rebalance deadband in bps to avoid fee-burning turnover on drift. */
  readonly deadbandBps: number;
  /** Maximum concurrent trend/capitulation portfolio slots (capped by harness). */
  readonly maxTargetSlots: number;
  /** Target total trend-sleeve allocation in basis points. */
  readonly totalBullWeightBps: number;
  /** Maximum Tier-1 single-asset capitulation weight in basis points. */
  readonly maxTier1WeightBps: number;
  /** Minimum Tier-1 weight in bps required to emit a capitulation entry. */
  readonly minTier1WeightBps: number;
  /** Holding duration in elapsed bar sequences before exiting Tier-1/Tier-2 sleeves. */
  readonly absorptionHoldSteps: number;
  /** Cooldown in bars after a parabolic exhaustion profit-lock exit. */
  readonly parabolicCooldownBars: number;
  /** Maximum rolling bar history retained per symbol. */
  readonly maxHistoryBars: number;
}

export const DEFAULT_CONFIG: StrategyConfig = Object.freeze({
  udIn: 0.84,
  b12In: 0.012,
  stdUwk: 0.58,
  stdOc: 0.0085,
  cush: 0.025,

  absUd: 0.45,
  absB12: 0.009,
  absOc: 0.003,
  absLwk: 0.45,
  absUwk: 0.48,

  paraB24: 0.045,
  paraUd24: 0.65,

  volPen: 0.4,
  corrCap: 0.78,

  clmHlvLo: 2.05,
  clmHlvSpan: 0.4,
  clmLwkLo: 0.98,
  clmLwkSpan: 0.24,
  clmUwkFlat: 0.15,
  clmUwkMax: 0.32,
  kellyPow: 1.9,

  t2Bps: 20,
  t2Lwk: 0.78,
  t2Uwk: 0.28,
  t2Hlv: 1.3,

  minPoolDepthUsd: 40_000,
  maxImpactBps: 150,
  deadbandBps: 900,
  maxTargetSlots: 4,
  totalBullWeightBps: 9800,
  maxTier1WeightBps: 2400,
  minTier1WeightBps: 100,
  absorptionHoldSteps: 4,
  parabolicCooldownBars: 6,
  maxHistoryBars: 96,
});

export function mergeConfig(overrides?: Partial<StrategyConfig>): StrategyConfig {
  if (!overrides) return DEFAULT_CONFIG;
  return Object.freeze({ ...DEFAULT_CONFIG, ...overrides });
}
