import test from "node:test";
import assert from "node:assert/strict";
import {
  computeFundStats,
  mapLimit,
  normalizeNavRows,
  registerCompareFunds,
  type CompareFundsDeps,
} from "./compareFunds.js";
import type { NavRow, TefasSeriesResult } from "../utils/tefas.js";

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

function rows(pairs: Array<[string, number]>): NavRow[] {
  return pairs.map(([date, nav]) => ({ date, nav, name: "Test Fonu" }));
}

function series(pairs: Array<[string, number]>): TefasSeriesResult {
  return { rows: rows(pairs), failedWindows: 0 };
}

test("normalizeNavRows tarihe göre sıralar ve tekrarları temizler", () => {
  const out = normalizeNavRows([
    { date: "2026-01-03", nav: 103, name: null },
    { date: "2026-01-01", nav: 101, name: null },
    { date: "2026-01-03", nav: 104, name: null },
    { date: "2026-01-02", nav: 0, name: null },
  ]);
  assert.deepEqual(
    out.map((r) => [r.date, r.nav]),
    [
      ["2026-01-01", 101],
      ["2026-01-03", 104],
    ]
  );
});

test("computeFundStats getiri, volatilite ve düşüşü hesaplar", () => {
  const out = computeFundStats(
    "gaf",
    rows([
      ["2026-01-01", 100],
      ["2026-01-02", 120],
      ["2026-01-03", 90],
      ["2026-01-04", 110],
    ])
  );
  assert.ok(out);
  assert.equal(out.code, "GAF");
  assert.equal(out.startNav, 100);
  assert.equal(out.endNav, 110);
  assert.equal(out.totalReturnPct, 10);
  assert.equal(out.maxDrawdownPct, -25);
  assert.equal(out.observations, 3);
  assert.equal(out.bestDayPct, 22.22);
  assert.equal(out.worstDayPct, -25);
  assert.ok(out.cagrPct !== null && out.cagrPct > 0);
  assert.ok(out.sharpeRatio !== null);
});

test("computeFundStats 3'ten az gözlemde null döndürür", () => {
  assert.equal(computeFundStats("X", rows([["2026-01-01", 100], ["2026-01-02", 101]])), null);
});

test("mapLimit sırayı korur ve eşzamanlılığı sınırlar", async () => {
  let active = 0;
  let peak = 0;
  const out = await mapLimit([1, 2, 3, 4, 5], 2, async (n) => {
    active += 1;
    peak = Math.max(peak, active);
    await new Promise((r) => setTimeout(r, 5));
    active -= 1;
    return n * 2;
  });
  assert.deepEqual(out, [2, 4, 6, 8, 10]);
  assert.ok(peak <= 2);
});

test("compare_funds fonları getiriye göre sıralar", async () => {
  const deps: CompareFundsDeps = {
    fetchSeries: async (code) => {
      if (code === "A") return series([["2026-01-01", 100], ["2026-01-02", 105], ["2026-01-03", 110]]);
      if (code === "B") return series([["2026-01-01", 100], ["2026-01-02", 101], ["2026-01-03", 102]]);
      return series([["2026-01-01", 100], ["2026-01-02", 98], ["2026-01-03", 96]]);
    },
  };
  const { server, registered } = fakeServer();
  registerCompareFunds(server, deps);
  const out = await registered.get("compare_funds")!({
    fundCodes: ["A", "B", "C"],
    period: "3mo",
    riskFreeRate: 0,
  });
  const data = JSON.parse(out.content[0].text);

  assert.deepEqual(data.funds.map((f: any) => f.code), ["A", "B", "C"]);
  assert.deepEqual(data.funds.map((f: any) => f.rank), [1, 2, 3]);
  assert.equal(data.summary.bestPerformer, "A");
  assert.equal(data.summary.worstPerformer, "C");
  assert.equal(data.summary.returnSpreadPct, 14);
});

test("compare_funds başarısız fonu errors içinde raporlar", async () => {
  const deps: CompareFundsDeps = {
    fetchSeries: async (code) => {
      if (code === "BAD") throw new Error("TEFAS erişilemedi");
      return series([["2026-01-01", 100], ["2026-01-02", 103], ["2026-01-03", 106]]);
    },
  };
  const { server, registered } = fakeServer();
  registerCompareFunds(server, deps);
  const out = await registered.get("compare_funds")!({
    fundCodes: ["GOOD", "BAD"],
    period: "1mo",
    riskFreeRate: 0,
  });
  const data = JSON.parse(out.content[0].text);

  assert.equal(data.funds.length, 1);
  assert.equal(data.errors[0].code, "BAD");
  assert.match(data.errors[0].error, /erişilemedi/);
});

test("compare_funds tüm fonlar başarısızsa hata döndürür", async () => {
  const deps: CompareFundsDeps = {
    fetchSeries: async () => {
      throw new Error("yok");
    },
  };
  const { server, registered } = fakeServer();
  registerCompareFunds(server, deps);
  const out = await registered.get("compare_funds")!({
    fundCodes: ["X", "Y"],
    period: "1mo",
    riskFreeRate: 0,
  });
  assert.equal(out.isError, true);
});
