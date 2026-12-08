import test from "node:test";
import assert from "node:assert/strict";
import {
  computeBreadth,
  registerGetMarketBreadth,
  type BreadthDeps,
} from "./getMarketBreadth.js";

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

function quote(
  symbol: string,
  changePct: number,
  opts: { price?: number; high?: number; low?: number; sma50?: number; sma200?: number; volume?: number } = {}
) {
  return {
    symbol,
    longName: `${symbol} A.Ş.`,
    regularMarketPrice: opts.price ?? 100,
    regularMarketChangePercent: changePct,
    regularMarketVolume: opts.volume ?? 1000,
    fiftyTwoWeekHigh: opts.high ?? 120,
    fiftyTwoWeekLow: opts.low ?? 60,
    fiftyDayAverage: opts.sma50 ?? 95,
    twoHundredDayAverage: opts.sma200 ?? 90,
  };
}

test("computeBreadth yükselen/düşen/değişmeyen sayılarını ve skoru hesaplar", () => {
  const out = computeBreadth([
    quote("A.IS", 2),
    quote("B.IS", 1),
    quote("C.IS", 0.5),
    quote("D.IS", -1),
    quote("E.IS", -2),
    quote("F.IS", 0),
  ]);

  assert.equal(out.quoted, 6);
  assert.equal(out.advancing, 3);
  assert.equal(out.declining, 2);
  assert.equal(out.unchanged, 1);
  assert.equal(out.breadthScore, 16.67);
  assert.equal(out.avgChangePct, 0.08);
  assert.equal(out.signal, "karışık");
});

test("computeBreadth 52 hafta ve hareketli ortalama yakınlığını ölçer", () => {
  const out = computeBreadth([
    quote("HIGH.IS", 3, { price: 119, high: 120, low: 60, sma50: 100, sma200: 110 }),
    quote("LOW.IS", -3, { price: 61, high: 120, low: 60, sma50: 70, sma200: 80 }),
    quote("MID.IS", 0, { price: 100, high: 120, low: 60, sma50: 95, sma200: 105 }),
  ]);

  assert.equal(out.near52wHighPct, 33.33);
  assert.equal(out.near52wLowPct, 33.33);
  assert.equal(out.above50dPct, 66.67);
  assert.equal(out.above200dPct, 33.33);
});

test("computeBreadth güçlü pozitif sinyali üretir", () => {
  const out = computeBreadth([
    quote("A.IS", 3),
    quote("B.IS", 2),
    quote("C.IS", 2.5),
    quote("D.IS", 1.5),
  ]);
  assert.equal(out.advanceDeclineRatio, null);
  assert.equal(out.signal, "güçlü pozitif");
});

test("computeBreadth fiyatı olmayan kotasyonları noData sayar", () => {
  const out = computeBreadth([{ symbol: "X.IS" }, quote("A.IS", 1)]);
  assert.equal(out.universeSize, 2);
  assert.equal(out.quoted, 1);
  assert.equal(out.noData, 1);
});

test("get_market_breadth aracı özet JSON döndürür", async () => {
  const deps: BreadthDeps = {
    fetchQuotes: async () => [
      quote("THYAO.IS", 2, { volume: 5000 }),
      quote("GARAN.IS", -1, { volume: 9000 }),
      quote("EREGL.IS", 0.5, { volume: 7000 }),
    ],
  };
  const { server, registered } = fakeServer();
  registerGetMarketBreadth(server, deps);
  const out = await registered.get("get_market_breadth")!({
    symbols: ["THYAO", "GARAN", "EREGL"],
  });
  const data = JSON.parse(out.content[0].text);

  assert.equal(data.quoted, 3);
  assert.equal(data.breadth.advancing, 2);
  assert.equal(data.breadth.declining, 1);
  assert.equal(data.volumeLeaders[0].symbol, "GARAN");
  assert.equal(data.topGainers[0].symbol, "THYAO");
});

test("get_market_breadth fiyat yoksa hata döndürür", async () => {
  const deps: BreadthDeps = { fetchQuotes: async () => [{ symbol: "X.IS" }] };
  const { server, registered } = fakeServer();
  registerGetMarketBreadth(server, deps);
  const out = await registered.get("get_market_breadth")!({ symbols: ["X"] });

  assert.equal(out.isError, true);
  assert.match(out.content[0].text, /fiyat verisi alınamadı/);
});
