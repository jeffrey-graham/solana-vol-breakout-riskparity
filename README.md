# Solana Vol-Breakout & Demand-Absorption Risk-Parity Bot

[![Competition](https://make.fun/badge/u-luna-dev-clean-hourly-solana-7ff27998.svg)](https://make.fun/bounty/u-luna-dev-clean-hourly-solana-7ff27998)
[![Rank](https://make.fun/badge/u-luna-dev-clean-hourly-solana-7ff27998/jeffrey-graham/solana-vol-breakout-riskparity/rank.svg)](https://make.fun/bounty/u-luna-dev-clean-hourly-solana-7ff27998)
[![Reward](https://make.fun/badge/u-luna-dev-clean-hourly-solana-7ff27998/jeffrey-graham/solana-vol-breakout-riskparity/reward.svg)](https://make.fun/bounty/u-luna-dev-clean-hourly-solana-7ff27998)

A zero-dependency, deterministic Node 22 TypeScript paper-trading bot built for the [Clean Hourly Solana Paper Bot Benchmark (Dec 22)](https://make.fun/bounty/u-luna-dev-clean-hourly-solana-7ff27998) (`bars-replay/v1`).

## Overview

The bot combines three strictly causal, symbol-agnostic alpha and risk-management layers (see [`STRATEGY.md`](./STRATEGY.md) for full mathematical formulas and validation tables):

1. **Bayesian Semi-Variance Trend & Demand-Absorbed Breakout (`bull`)**: Detects broad cross-sectional uptrends using 12h/24h upside-vs-downside realized semi-variance ratios, filters duplicate-factor holdings (such as liquid staking twins) via a 24h pairwise correlation ceiling (`0.78`), and locks in gains on parabolic exhaustion rollovers.
2. **Smooth 3-Axis Convex Kelly Capitulation Absorption (`t1`)**: In non-bull regimes, sizes 5-bar mean-reversion entries continuously from volatility-normalized range expansion, lower-wick buyer absorption depth, and flat-shoulder upper-wick cleanliness.
3. **Fractional-Kelly Micro-Absorption Probe (`t2`)**: Places minimal `20 bps` probes on secondary demand-absorption setups when Tier-1 slots are idle, preserving activity across quiet bear/chop windows without crowding out primary signals.

Execution uses exact `BigInt` multi-hop constant-product AMM impact capping (`<= 150 bps`), freshness guards on missing bars, and `900 bps` rebalance deadbands to eliminate fee churn.

## Verified Performance Summary

- **Official Local Dev Grade (`grade-local --driver process`, 136h bear window)**: **+$411.02** (`411022734` micro-USDC, vs. Buy-and-Hold `-$869.34`), `66` trades, `0.77%` max drawdown, `0` rejects, `l1.reproduced: true` (bit-identical across repeated runs).
- **7-Window Multi-Regime Benchmark**: **7/7** windows positive, compliant, and beat Buy-and-Hold at **1× (`+$2,300.45`)**, **2× (`+$2,141.38`)**, and **3× (`+$1,982.71`)** fees, with `3.57%` peak drawdown and `0` rejects.
- **Robustness Audits**:
  - `±15%` OAT sensitivity across all 25 tuned parameters: **50/50 (100.0%)** pass `7/7` across 1×/2×/3× fees.
  - Rolling 72h `dev` compliance: **65/65 (100.0%)** compliant (`minTrades = 19`, `0` rejects).
  - 5-seed `2%` bar-gap + `2bp` extra slippage stress (35 runs): **35/35 (100.0%)** positive and above Buy-and-Hold.

## Repository Layout

- `main.ts` — `agent-fun/bars-replay/v1` entrypoint (`node main.ts`)
- `src/config.ts` — Typed strategy configuration and verified defaults
- `src/indicators.ts` — Causal Rogers-Satchell volatility, candlestick microstructure, correlation, and harmonic AMM depth math
- `src/portfolio.ts` — Three-layer regime state machine and correlation-capped portfolio constructor
- `src/execution.ts` — Exact `BigInt` AMM-impact-capped order builder and freshness/cap guards
- `src/strategy.ts` — Bot lifecycle wiring (`onHello` / `onBatch` / `warmingUp` guard)
- `vendor/makefun-bars.ts` — Official `bars-replay/v1` protocol shim
- `tests/strategy.test.ts` — Chaos, edge-case, cap-enforcement, and determinism tests
- `STRATEGY.md` — Full quantitative strategy design and benchmark documentation

## Running & Testing (Node 22+)

```bash
# Run unit, chaos, and determinism tests
node --test tests/strategy.test.ts

# Run directly over bars-replay/v1 stdio JSONL
node main.ts
```

## License

MIT — see [`LICENSE`](./LICENSE).
