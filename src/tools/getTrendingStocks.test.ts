import test from "node:test";
import assert from "node:assert/strict";
import {
  registerGetTrendingStocks,
  rankByVolume,
  TR_UNIVERSE,
  type TrendingDeps,
} from "./getTrendingStocks.js";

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

const QUOTES: Record<string, any> = {
  "THYAO.IS": {
    symbol: "THYAO.IS",
    shortName: "Türk Hava Yolları",
    regularMarketPrice: 300,
    regularMarketChangePercent: 1.2,
    regularMarketVolume: 900,
    currency: "TRY",
  },
  "ASELS.IS": {
    symbol: "ASELS.IS",
    shortName: "Aselsan",
    regularMarketPrice: 80,
    regularMarketChangePercent: -0.5,
    regularMarketVolume: 500,
    currency: "TRY",
  },
  "GARAN.IS": {
    symbol: "GARAN.IS",
    shortName: "Garanti",
    regularMarketPrice: 120,
    regularMarketChangePercent: 2.1,
    regularMarketVolume: 100,
    currency: "TRY",
  },
  AAPL: {
    symbol: "AAPL",
    shortName: "Apple",
    regularMarketPrice: 200,
    regularMarketChangePercent: 0.8,
    regularMarketVolume: 5000,
    currency: "USD",
  },
  MSFT: {
    symbol: "MSFT",
    shortName: "Microsoft",
    regularMarketPrice: 400,
    regularMarketChangePercent: -0.2,
    regularMarketVolume: 4000,
    currency: "USD",
  },
  NVDA: {
    symbol: "NVDA",
    shortName: "Nvidia",
    regularMarketPrice: 180,
    regularMarketChangePercent: 3,
    regularMarketVolume: 9000,
    currency: "USD",
  },
  INTC: {
    symbol: "INTC",
    shortName: "Intel",
    regularMarketPrice: 25,
    regularMarketChangePercent: 1,
    regularMarketVolume: 8000,
    currency: "USD",
  },
  "BTC-USD": {
    symbol: "BTC-USD",
    shortName: "Bitcoin",
    regularMarketPrice: 90000,
    regularMarketChangePercent: 0.1,
    regularMarketVolume: 1,
    currency: "USD",
  },
};

function deps(overrides: Partial<TrendingDeps> = {}): TrendingDeps {
  return {
    fetchQuotes: async (symbols: string[]) => symbols.map((s) => QUOTES[s]).filter(Boolean),
    trendingSymbols: async () => [],
    mostActive: async () => [],
    ...overrides,
  };
}

test("rankByVolume fiyatsızları eler, hacme göre sıralar ve limit uygular", () => {
  const quotes = [
    QUOTES["GARAN.IS"],
    { symbol: "X.IS", regularMarketPrice: null, regularMarketVolume: 99999 },
    QUOTES["THYAO.IS"],
    QUOTES["ASELS.IS"],
  ];
  assert.deepEqual(
    rankByVolume(quotes, 2).map((q) => q.symbol),
    ["THYAO.IS", "ASELS.IS"]
  );
});

test("TR varsayılanı BIST evrenini hacme göre sıralar ve .IS sonekini kaldırır", async () => {
  const { server, registered } = fakeServer();
  registerGetTrendingStocks(server, deps());
  const out = await registered.get("get_trending_stocks")!({ region: "TR", count: 5 });
  const data = JSON.parse(out.content[0].text);

  assert.equal(data.region, "TR");
  assert.equal(data.method, "volume");
  assert.equal(data.fallback, false);
  assert.equal(data.items.length, 3);
  assert.deepEqual(
    data.items.map((i: any) => i.symbol),
    ["THYAO", "ASELS", "GARAN"]
  );
  assert.equal(data.items[0].rawSymbol, "THYAO.IS");
  assert.equal(data.items[0].volume, 900);
});

test("TR evreni BIST 30'u içerir", () => {
  for (const s of ["THYAO", "ASELS", "GARAN", "AKBNK", "BIMAS"]) {
    assert.ok(TR_UNIVERSE.includes(s), `${s} evrende olmalı`);
  }
});

test("TR için hacim verisi yoksa hata döner", async () => {
  const { server, registered } = fakeServer();
  registerGetTrendingStocks(server, deps({ fetchQuotes: async () => [] }));
  const out = await registered.get("get_trending_stocks")!({ region: "TR", count: 6 });

  assert.equal(out.isError, true);
  assert.match(out.content[0].text, /hacim verisi alınamadı/);
});

test("US trending yeterliyse screener'a düşmez", async () => {
  const { server, registered } = fakeServer();
  let screenerCalled = false;
  registerGetTrendingStocks(
    server,
    deps({
      trendingSymbols: async () => ["AAPL", "MSFT", "NVDA", "INTC"],
      mostActive: async () => {
        screenerCalled = true;
        return ["AAPL"];
      },
    })
  );
  const out = await registered.get("get_trending_stocks")!({ region: "US", count: 7 });
  const data = JSON.parse(out.content[0].text);

  assert.equal(screenerCalled, false);
  assert.equal(data.fallback, false);
  assert.equal(data.source, "Yahoo Finance Trending");
  assert.equal(data.items.length, 4);
});

test("US trending yetersizse screener yedeği kullanılır", async () => {
  const { server, registered } = fakeServer();
  registerGetTrendingStocks(
    server,
    deps({
      trendingSymbols: async () => ["NVDA"],
      mostActive: async () => ["NVDA", "INTC", "AAPL"],
    })
  );
  const out = await registered.get("get_trending_stocks")!({ region: "US", count: 8 });
  const data = JSON.parse(out.content[0].text);

  assert.equal(data.fallback, true);
  assert.match(data.source, /Screener/);
  assert.equal(data.items.length, 3);
});

test("ABD dışı bölgede screener yedeği kullanılmaz, sınırlı veri notu döner", async () => {
  const { server, registered } = fakeServer();
  let screenerCalled = false;
  registerGetTrendingStocks(
    server,
    deps({
      trendingSymbols: async () => ["BTC-USD"],
      mostActive: async () => {
        screenerCalled = true;
        return ["NVDA", "INTC", "AAPL"];
      },
    })
  );
  const out = await registered.get("get_trending_stocks")!({ region: "GB", count: 9 });
  const data = JSON.parse(out.content[0].text);

  assert.equal(screenerCalled, false);
  assert.equal(data.fallback, false);
  assert.equal(data.source, "Yahoo Finance Trending");
  assert.equal(data.items.length, 1);
  assert.match(data.dataNote, /sınırlı/);
});

test("hiç trend sembol yoksa anlaşılır hata döner", async () => {
  const { server, registered } = fakeServer();
  registerGetTrendingStocks(server, deps());
  const out = await registered.get("get_trending_stocks")!({ region: "DE", count: 10 });

  assert.equal(out.isError, true);
  assert.match(out.content[0].text, /trend sembol bulunamadı/);
});
