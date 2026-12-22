import type { BarsState, OrderInput } from '../vendor/makefun-bars.ts';
import { BPS, USDC_RAW } from '../vendor/makefun-bars.ts';
import type { StrategyConfig } from './config.ts';

function asciiCompare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * Computes the exact maximum gross USDC buy notional (fee included) whose
 * multi-hop constant-product AMM price impact stays within `maxImpactBps`.
 */
function maxImpactSafeNotional(
  state: BarsState,
  depth: readonly bigint[],
  maxImpactBps: bigint,
): bigint {
  if (depth.length === 0 || depth.some((hop) => hop <= 0n)) return 0n;
  let product = 1n;
  for (const hop of depth) product *= hop;

  let denomSum = 0n;
  for (let i = 0; i < depth.length; i++) {
    let term = 1n;
    for (let j = 0; j < depth.length; j++) {
      if (j !== i) term *= depth[j];
    }
    denomSum += term;
  }
  if (denomSum <= 0n) return 0n;

  const quoteUnit = 10n ** BigInt(state.hello.capital.quote_scale);
  const feeBps = BigInt(state.hello.fees.fee_bps);
  if (feeBps >= BPS) return 0n;

  const maxNetSpend = (maxImpactBps * quoteUnit * product) / (USDC_RAW * BPS * denomSum);
  return (maxNetSpend * BPS) / (BPS - feeBps);
}

/**
 * Translates target portfolio weights (in bps) into exact BigInt bars-replay/v1
 * orders while enforcing AMM impact limits, freshness guards, rebalance deadbands,
 * minimum notional constraints, and all harness position/order/weight caps.
 */
export function buildExecutionOrders(
  state: BarsState,
  targetWeightsBps: ReadonlyMap<string, number>,
  freshSymbols: ReadonlySet<string>,
  cfg: StrategyConfig,
): OrderInput[] {
  const minNotional = BigInt(state.hello.fees.min_notional_quote_units);
  const deadband = (state.equity * BigInt(Math.max(0, Math.round(cfg.deadbandBps)))) / BPS;
  const maxImpactBps = BigInt(Math.max(1, Math.round(cfg.maxImpactBps)));
  const maxOrders = state.hello.caps.max_orders_per_bar;
  const maxPositions = state.hello.caps.max_open_positions;

  const orders: OrderInput[] = [];
  const openSymbols = new Set<string>();
  const heldSymbols = [...state.positions.keys()].sort(asciiCompare);

  // Phase 1: Full exits and deadband-filtered trims on currently held positions.
  for (const symbol of heldSymbols) {
    const pos = state.positions.get(symbol);
    if (!pos || pos.qty <= 0n) continue;
    openSymbols.add(symbol);
    if (orders.length >= maxOrders) continue;
    if (!freshSymbols.has(symbol)) continue;

    const closePrice = state.close(symbol);
    if (!closePrice || closePrice <= 0n) continue;

    const currentValue = state.value(symbol, pos.qty, closePrice);
    const targetBps = Math.round(targetWeightsBps.get(symbol) ?? 0);

    if (targetBps <= 0) {
      orders.push({
        side: 'sell',
        symbol,
        qty: pos.qty,
        max_slippage_bps: 1200,
      });
      continue;
    }

    const targetValue = (state.equity * BigInt(targetBps)) / BPS;
    if (currentValue > targetValue + deadband && currentValue > 0n) {
      let trimQty = (pos.qty * (currentValue - targetValue)) / currentValue;
      if (trimQty > pos.qty) trimQty = pos.qty;
      const remainingQty = pos.qty - trimQty;
      if (remainingQty === 0n || state.value(symbol, remainingQty, closePrice) < minNotional) {
        trimQty = pos.qty;
      }
      if (trimQty > 0n && (trimQty === pos.qty || state.value(symbol, trimQty, closePrice) >= minNotional)) {
        orders.push({
          side: 'sell',
          symbol,
          qty: trimQty,
          max_slippage_bps: 1200,
        });
      }
    }
  }

  // Phase 2: Impact-capped, priority-ordered entries and top-ups.
  let cashAvailable = state.cash;
  const buyQueue = [...targetWeightsBps.entries()]
    .filter(([, weight]) => Number.isFinite(weight) && weight > 0)
    .sort((a, b) => b[1] - a[1] || asciiCompare(a[0], b[0]));

  for (const [symbol, rawWeight] of buyQueue) {
    const targetBps = Math.round(rawWeight);
    if (targetBps <= 0) continue;
    if (orders.length >= maxOrders || cashAvailable < minNotional) break;
    if (!freshSymbols.has(symbol)) continue;

    const closePrice = state.close(symbol);
    if (!closePrice || closePrice <= 0n) continue;

    const pos = state.positions.get(symbol);
    const isNewPosition = !pos || pos.qty <= 0n;
    if (isNewPosition && openSymbols.size >= maxPositions) continue;

    const currentValue = isNewPosition ? 0n : state.value(symbol, pos.qty, closePrice);
    const targetValue = (state.equity * BigInt(targetBps)) / BPS;
    if (targetValue <= currentValue) continue;

    const deficit = targetValue - currentValue;
    if (!isNewPosition && deficit < deadband) continue;

    const rawRoom = state.weightRoom(symbol);
    const weightRoom = rawRoom > 1n ? rawRoom - 1n : 0n;
    const depth = state.depthAt(symbol);
    if (!depth) continue;

    const impactCap = maxImpactSafeNotional(state, depth, maxImpactBps);

    let notional = deficit;
    if (notional > weightRoom) notional = weightRoom;
    if (notional > cashAvailable) notional = cashAvailable;
    if (notional > impactCap) notional = impactCap;
    if (notional < minNotional) continue;

    // Anti-stub filter: skip new positions whose fill size is severely depth-starved.
    if (isNewPosition && Number(notional) < Number(targetValue) * 0.45) continue;

    orders.push({
      side: 'buy',
      symbol,
      notional_quote_units: notional,
      max_slippage_bps: 500,
    });
    cashAvailable -= notional;
    openSymbols.add(symbol);
  }

  return orders;
}
