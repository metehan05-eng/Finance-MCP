import test from "node:test";
import assert from "node:assert/strict";
import {
  buildSchedule,
  computeDcaPlan,
  computeIrr,
  registerGetDcaPlan,
  type DcaPlanDeps,
} from "./getDcaPlan.js";
import type { OhlcRow } from "../utils/yahoo.js";

function fakeServer() {
  const registered = new Map<string, (args: any) => Promise<any>>();
  const server = {
    tool(name: string, ...rest: unknown[]) {
      registered.set(name, rest[rest.length - 1] as (args: any) => Promise<any>);
      return { name };
    },
    registerResource() {
      return {};
    },
  };
  return { server: server as any, registered };
}

function bar(date: string, close: number): OhlcRow {
  return { date, open: close, high: close, low: close, close, adjClose: close, volume: 1000 };
}

function dailySeries(start: string, days: number, priceAt: (i: number) => number): OhlcRow[] {
  const out: OhlcRow[] = [];
  const startDate = new Date(start);
  for (let i = 0; i < days; i++) {
    const d = new Date(startDate.getTime() + i * 86_400_000);
    out.push(bar(d.toISOString().slice(0, 10), priceAt(i)));
  }
  return out;
}

test("buildSchedule aylık ay sonu taşmalarını kırpar", () => {
  const out = buildSchedule(new Date("2026-01-31"), new Date("2026-04-30"), "monthly");
  assert.deepEqual(
    out.map((d) => d.toISOString().slice(0, 10)),
    ["2026-01-31", "2026-02-28", "2026-03-31", "2026-04-30"]
  );
});

test("buildSchedule haftalık tarihleri üretir", () => {
  const out = buildSchedule(new Date("2026-01-01"), new Date("2026-01-22"), "weekly");
  assert.equal(out.length, 4);
});

test("computeIrr yıllık getiriyi çözer", () => {
  const irr = computeIrr([
    { date: "2020-01-01", amount: -100 },
    { date: "2021-01-01", amount: 110 },
  ]);
  assert.ok(irr !== null);
  assert.ok(Math.abs(irr! - 0.1) < 0.01, `beklenen ~%10, gelen ${irr}`);
});

test("computeIrr işaret değişimi yoksa null döndürür", () => {
  assert.equal(
    computeIrr([
      { date: "2020-01-01", amount: -100 },
      { date: "2021-01-01", amount: -50 },
    ]),
    null
  );
});

test("computeDcaPlan sabit fiyatta kâr üretmez", () => {
  const rows = dailySeries("2026-01-01", 80, () => 100);
  const plan = computeDcaPlan(rows, 1000, "monthly");
  assert.ok(plan);
  assert.equal(plan.purchases.length, 3);
  assert.equal(plan.totalInvested, 3000);
  assert.equal(plan.units, 30);
  assert.equal(plan.finalValue, 3000);
  assert.equal(plan.profit, 0);
  assert.equal(plan.profitPct, 0);
  assert.ok(Math.abs(plan.irr!) < 0.5);
  assert.equal(plan.maxDrawdownPct, 0);
});

test("computeDcaPlan yükselen fiyatta pozitif getiri ve IRR verir", () => {
  const rows = dailySeries("2026-01-01", 80, (i) => 100 + i);
  const plan = computeDcaPlan(rows, 1000, "monthly");
  assert.ok(plan);
  assert.ok(plan.profit > 0);
  assert.ok(plan.profitPct > 0);
  assert.ok(plan.irr !== null && plan.irr > 0);
  assert.equal(plan.yearly.length, 1);
  assert.equal(plan.yearly[0]!.purchases, 3);
});

test("computeDcaPlan yetersiz veride null döndürür", () => {
  assert.equal(computeDcaPlan([bar("2026-01-01", 100)], 1000, "monthly"), null);
});

test("get_dca_plan aracı özet döndürür", async () => {
  const deps: DcaPlanDeps = {
    fetchChart: async () => ({
      symbol: "THYAO.IS",
      currency: "TRY",
      exchange: "IST",
      quoteType: "EQUITY",
      rows: dailySeries("2026-01-01", 80, (i) => 100 + i),
    }),
  };
  const { server, registered } = fakeServer();
  registerGetDcaPlan(server, deps);
  const out = await registered.get("get_dca_plan")!({
    symbol: "THYAO",
    amount: 1000,
    frequency: "monthly",
    period: "3y",
  });
  const data = JSON.parse(out.content[0].text);

  assert.equal(data.symbol, "THYAO.IS");
  assert.equal(data.currency, "TRY");
  assert.equal(data.purchases, 3);
  assert.ok(data.profit > 0);
  assert.ok(data.irrPct > 0);
  assert.equal(data.recentPurchases.length, 3);
});

test("get_dca_plan veri yoksa hata döndürür", async () => {
  const deps: DcaPlanDeps = {
    fetchChart: async () => ({
      symbol: "X",
      currency: null,
      exchange: null,
      quoteType: null,
      rows: [],
    }),
  };
  const { server, registered } = fakeServer();
  registerGetDcaPlan(server, deps);
  const out = await registered.get("get_dca_plan")!({
    symbol: "X",
    amount: 1000,
    frequency: "monthly",
    period: "1y",
  });
  assert.equal(out.isError, true);
});
