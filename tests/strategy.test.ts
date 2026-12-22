import test from 'node:test';
import assert from 'node:assert/strict';
import { BarsState, PROTOCOL } from '../vendor/makefun-bars.ts';
import type { Bar, Batch, Hello, OrderInput } from '../vendor/makefun-bars.ts';
import { createBot } from '../src/strategy.ts';
import { computePairCorrelation, effectiveDepthUsd, parseBarSample } from '../src/indicators.ts';

function makeHello(overrides: Partial<Hello> = {}): Hello {
  return {
    type: 'hello',
    protocol: PROTOCOL,
    seed: '42',
    symbols: [
      { symbol: 'SOL', mint: 'So11111111111111111111111111111111111111112', price_scale: 6, qty_scale: 6 },
      { symbol: 'JITOSOL', mint: 'J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn', price_scale: 6, qty_scale: 6 },
      { symbol: 'WETH', mint: '7vfCXTUXx5WJV5JADk17DUJ4ksgau7utNKj4b963voxs', price_scale: 6, qty_scale: 6 },
      { symbol: 'WIF', mint: 'EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm', price_scale: 6, qty_scale: 6 },
    ],
    capital: { quote: 'USDC', quote_scale: 6, quote_units: '10000000000' },
    bar_interval: '1h',
    first_close_ms: 1_766_361_600_000,
    caps: {
      max_open_positions: 10,
      max_orders_per_bar: 16,
      max_weight_bps: 2500,
      shorts: false,
      leverage: false,
    },
    fees: {
      fee_bps: 10,
      slippage_bps: 5,
      min_notional_quote_units: '1000000',
    },
    latency_bars: 1,
    ...overrides,
  };
}

function toPriceU64(usd: number): string {
  return String(Math.max(1, Math.round(usd * 1_000_000)));
}

function makeBar(
  symbol: string,
  t: number,
  o: number,
  h: number,
  l: number,
  c: number,
  depthUsd = 500_000,
  v: string | null = '1000000',
): Bar {
  const d = String(Math.max(0, Math.round(depthUsd * 1_000_000)));
  return {
    symbol,
    t,
    o: toPriceU64(o),
    h: toPriceU64(h),
    l: toPriceU64(l),
    c: toPriceU64(c),
    v,
    o_depth: [d],
    c_depth: [d],
  };
}

function makeBatch(
  seq: number,
  bars: Bar[],
  cashUnits = '10000000000',
  positions: Batch['account']['positions'] = [],
  equityUnits = cashUnits,
): Batch {
  return {
    type: 'batch',
    seq,
    t: 1_766_361_600_000 + seq * 3_600_000,
    bars,
    fills: [],
    account: {
      cash_quote_units: cashUnits,
      positions,
      equity_quote_units: equityUnits,
    },
  };
}

test('warming_up batches ingest history and emit zero orders', () => {
  const hello = makeHello({ warmup_bars: 5 });
  const state = new BarsState(hello);
  const bot = createBot();
  bot.onHello?.(state);

  // Feed strong uptrend during warm-up that would otherwise trigger bull entry.
  for (let seq = 0; seq < 6; seq++) {
    const px = 100 * (1.02 ** seq);
    const bars = hello.symbols.map((s) =>
      makeBar(s.symbol, 1_766_361_600_000 + seq * 3_600_000, px * 0.99, px * 1.002, px * 0.985, px),
    );
    const batch = makeBatch(seq, bars);
    state.applyBatch(batch);
    const orders = (bot.onBatch(state, batch) ?? []) as OrderInput[];
    if (seq < 5) {
      assert.equal(state.warmingUp, true);
      assert.equal(orders.length, 0, `expected zero orders during warmup seq=${seq}`);
    } else {
      assert.equal(state.warmingUp, false);
      assert.ok(orders.length > 0, 'expected orders once warm-up finishes on strong uptrend');
    }
  }
});

test('missing bars never generate orders for absent symbols', () => {
  const hello = makeHello();
  const state = new BarsState(hello);
  const bot = createBot();
  bot.onHello?.(state);

  // Establish strong uptrend across all 4 symbols on bars 0..3.
  for (let seq = 0; seq < 4; seq++) {
    const px = 100 * (1.025 ** seq);
    const bars = hello.symbols.map((s) =>
      makeBar(s.symbol, 1_766_361_600_000 + seq * 3_600_000, px * 0.988, px * 1.001, px * 0.982, px),
    );
    const batch = makeBatch(seq, bars);
    state.applyBatch(batch);
    bot.onBatch(state, batch);
  }

  // On bar 4, SOL is missing from batch.bars while held and market flips bearish.
  const px4 = 90;
  const partialBars = hello.symbols
    .filter((s) => s.symbol !== 'SOL')
    .map((s) => makeBar(s.symbol, 1_766_361_600_000 + 4 * 3_600_000, 108, 108.5, px4, px4));
  const batch4 = makeBatch(
    4,
    partialBars,
    '7500000000',
    [{ symbol: 'SOL', qty: '20000000', cost_quote_units: '2200000000' }],
    '9500000000',
  );
  state.applyBatch(batch4);
  const orders = (bot.onBatch(state, batch4) ?? []) as OrderInput[];
  for (const ord of orders) {
    assert.notEqual(ord.symbol, 'SOL', 'must never emit order for symbol missing from batch.bars');
  }
});

test('thin $1,000 AMM pool depth blocks entries safely', () => {
  const hello = makeHello();
  const state = new BarsState(hello);
  const bot = createBot();
  bot.onHello?.(state);

  for (let seq = 0; seq < 5; seq++) {
    const px = 100 * (1.03 ** seq);
    // All pools have only $1,000 depth (< $40,000 threshold).
    const bars = hello.symbols.map((s) =>
      makeBar(s.symbol, 1_766_361_600_000 + seq * 3_600_000, px * 0.985, px * 1.001, px * 0.98, px, 1_000),
    );
    const batch = makeBatch(seq, bars);
    state.applyBatch(batch);
    const orders = (bot.onBatch(state, batch) ?? []) as OrderInput[];
    assert.equal(orders.length, 0, 'expected zero entries when pool depth is only $1,000');
  }
});

test('tiny $10 equity respects min_notional and never throws', () => {
  const hello = makeHello({
    capital: { quote: 'USDC', quote_scale: 6, quote_units: '10000000' },
  });
  const state = new BarsState(hello);
  const bot = createBot();
  bot.onHello?.(state);

  for (let seq = 0; seq < 6; seq++) {
    const px = 100 * (1.03 ** seq);
    const bars = hello.symbols.map((s) =>
      makeBar(s.symbol, 1_766_361_600_000 + seq * 3_600_000, px * 0.985, px * 1.002, px * 0.98, px),
    );
    const batch = makeBatch(seq, bars, '10000000', [], '10000000');
    state.applyBatch(batch);
    const orders = (bot.onBatch(state, batch) ?? []) as OrderInput[];
    const wired = state.toOrders(orders);
    let spent = 0n;
    for (const o of wired) {
      if (o.side === 'buy') {
        const amt = BigInt(o.notional_quote_units);
        assert.ok(amt >= 1_000_000n, 'buy order must satisfy min_notional');
        spent += amt;
      }
    }
    assert.ok(spent <= 10_000_000n, 'total spend must not exceed tiny $10 cash');
  }
});

test('zero/null volume, corrupt inverted OHLC, and extreme 500% spike handled safely', () => {
  // Unit-check parseBarSample against corrupt bars.
  const badInverted: Bar = {
    symbol: 'SOL',
    t: 1_766_361_600_000,
    o: '100000000',
    h: '90000000',
    l: '110000000',
    c: '100000000',
    v: null,
    o_depth: ['500000000000'],
    c_depth: ['500000000000'],
  };
  assert.equal(parseBarSample(badInverted, 6), null);
  assert.equal(effectiveDepthUsd(['0']), 0);

  const hello = makeHello();
  const state = new BarsState(hello);
  const bot = createBot();
  bot.onHello?.(state);

  // Bar 0: normal with null/zero volume.
  const b0 = makeBatch(0, [
    makeBar('SOL', 1_766_361_600_000, 100, 102, 99, 101, 500_000, null),
    makeBar('JITOSOL', 1_766_361_600_000, 100, 102, 99, 101, 500_000, '0'),
    makeBar('WETH', 1_766_361_600_000, 2000, 2020, 1990, 2010, 500_000, null),
    makeBar('WIF', 1_766_361_600_000, 1, 1.05, 0.98, 1.02, 500_000, '0'),
  ]);
  state.applyBatch(b0);
  assert.doesNotThrow(() => state.toOrders(bot.onBatch(state, b0)));

  // Bar 1: extreme 500% spike on WIF + inverted corrupt bar on WETH.
  const b1 = makeBatch(1, [
    makeBar('SOL', 1_766_365_200_000, 101, 104, 100, 103.5, 500_000, null),
    makeBar('JITOSOL', 1_766_365_200_000, 101, 104, 100, 103.5, 500_000, '0'),
    badInverted,
    makeBar('WIF', 1_766_365_200_000, 1.02, 6.2, 0.95, 5.5, 500_000, '0'),
  ]);
  state.applyBatch(b1);
  assert.doesNotThrow(() => state.toOrders(bot.onBatch(state, b1)));
});

test('max_open_positions and max_orders_per_bar caps strictly enforced', () => {
  const hello = makeHello({
    caps: {
      max_open_positions: 2,
      max_orders_per_bar: 2,
      max_weight_bps: 2500,
      shorts: false,
      leverage: false,
    },
  });
  const state = new BarsState(hello);
  const bot = createBot();
  bot.onHello?.(state);

  for (let seq = 0; seq < 6; seq++) {
    const px = 100 * (1.03 ** seq);
    const bars = hello.symbols.map((s, idx) =>
      makeBar(
        s.symbol,
        1_766_361_600_000 + seq * 3_600_000,
        px * (1 + idx * 0.002) * 0.985,
        px * (1 + idx * 0.002) * 1.001,
        px * (1 + idx * 0.002) * 0.98,
        px * (1 + idx * 0.002),
      ),
    );
    const batch = makeBatch(seq, bars);
    state.applyBatch(batch);
    const orders = (bot.onBatch(state, batch) ?? []) as OrderInput[];
    assert.ok(orders.length <= 2, `expected <= 2 orders, got ${orders.length}`);
    const wired = state.toOrders(orders);
    assert.ok(wired.length <= 2);
  }
});

test('two independent runs produce bit-identical replies (determinism)', () => {
  function runOnce(): string {
    const hello = makeHello();
    const state = new BarsState(hello);
    const bot = createBot();
    bot.onHello?.(state);
    const log: unknown[] = [];

    const prices = [100, 102, 105, 108, 107, 104, 98, 99, 101, 103, 106, 109];
    for (let seq = 0; seq < prices.length; seq++) {
      const p = prices[seq];
      const prev = seq > 0 ? prices[seq - 1] : p * 0.99;
      const bars = hello.symbols.map((s, idx) => {
        const mult = 1 + (idx - 1.5) * 0.015 * ((seq % 3) - 1);
        const o = prev * mult;
        const c = p * mult;
        const h = Math.max(o, c) * 1.004;
        const l = Math.min(o, c) * (seq === 6 ? 0.91 : 0.992);
        return makeBar(s.symbol, 1_766_361_600_000 + seq * 3_600_000, o, h, l, c);
      });
      const batch = makeBatch(seq, bars);
      state.applyBatch(batch);
      const wired = state.toOrders(bot.onBatch(state, batch));
      state.recordOrders(wired);
      log.push({ seq, orders: wired });
    }
    return JSON.stringify(log);
  }

  const run1 = runOnce();
  const run2 = runOnce();
  assert.equal(run1, run2, 'two identical runs must produce byte-for-byte identical action logs');
});

test('pair correlation detects near-identical liquid staking twins on bar 1', () => {
  const sol = [{ o: 100, h: 102, l: 99, c: 101.5, rsVar: 0.0001, depthUsd: 500_000 }];
  const jitosol = [{ o: 112, h: 114.24, l: 110.88, c: 113.68, rsVar: 0.0001, depthUsd: 500_000 }];
  const wif = [{ o: 1.0, h: 1.08, l: 0.95, c: 1.04, rsVar: 0.002, depthUsd: 500_000 }];
  assert.ok(computePairCorrelation(sol, jitosol) > 0.95);
  assert.equal(computePairCorrelation(sol, wif), 0);
});
