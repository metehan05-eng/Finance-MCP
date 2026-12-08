import test from "node:test";
import assert from "node:assert/strict";
import {
  registerGetFinancialNews,
  isBistTicker,
  textOf,
  parseRss,
  type FinancialNewsDeps,
  type NewsItem,
} from "./getFinancialNews.js";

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

function item(title: string, scope: "ticker" | "market" = "ticker"): NewsItem {
  return {
    title,
    link: `https://example.com/${encodeURIComponent(title)}`,
    publishedAt: "Sat, 21 Nov 2026 10:00:00 GMT",
    source: scope === "market" ? "Bloomberg HT" : "Yahoo Finance",
    scope,
  };
}

function deps(overrides: Partial<FinancialNewsDeps> = {}): FinancialNewsDeps {
  return {
    fetchTickerNews: async () => [item("Ticker 1"), item("Ticker 2")],
    fetchMarketNews: async () => [item("Piyasa 1", "market"), item("Piyasa 2", "market")],
    ...overrides,
  };
}

const SAMPLE_XML = `<?xml version="1.0"?>
<rss version="2.0"><channel>
  <item><title><![CDATA[CDATA başlık]]></title><link>https://x/1</link><pubDate>Sat, 21 Nov 2026 10:00:00 GMT</pubDate><source>Kaynak A</source></item>
  <item><title>Düz başlık</title><link>https://x/2</link></item>
  <item><title></title><link>https://x/3</link></item>
</channel></rss>`;

test("isBistTicker yalnızca .IS sonekini BIST sayar", () => {
  assert.equal(isBistTicker("XU100.IS"), true);
  assert.equal(isBistTicker("thyao.is"), true);
  assert.equal(isBistTicker("AAPL"), false);
  assert.equal(isBistTicker("%5EGSPC"), false);
  assert.equal(isBistTicker("BTC-USD"), false);
});

test("textOf CDATA, #text ve @_href biçimlerini çözer", () => {
  assert.equal(textOf("düz"), "düz");
  assert.equal(textOf({ __cdata: "cdata" }), "cdata");
  assert.equal(textOf({ "#text": "metin" }), "metin");
  assert.equal(textOf({ "@_href": "https://x" }), "https://x");
  assert.equal(textOf(null), "");
});

test("parseRss CDATA başlıkları, kaynağı ve limiti işler", () => {
  const news = parseRss(SAMPLE_XML, 10, "Varsayılan", "ticker");
  assert.equal(news.length, 2);
  assert.equal(news[0].title, "CDATA başlık");
  assert.equal(news[0].link, "https://x/1");
  assert.equal(news[0].source, "Kaynak A");
  assert.equal(news[0].scope, "ticker");
  assert.equal(news[1].title, "Düz başlık");
  assert.equal(news[1].source, "Varsayılan");

  assert.equal(parseRss(SAMPLE_XML, 1, null, "market").length, 1);
});

test("sembole özel haber azsa genel piyasa akışıyla tamamlanır", async () => {
  const { server, registered } = fakeServer();
  registerGetFinancialNews(server, deps());
  const out = await registered.get("get_financial_news")!({ ticker: "XU100.IS", limit: 4 });
  const data = JSON.parse(out.content[0].text);

  assert.equal(data.region, "TR");
  assert.equal(data.tickerSpecificCount, 2);
  assert.equal(data.itemCount, 4);
  assert.equal(data.fallback, true);
  assert.equal(data.items.filter((i: any) => i.scope === "market").length, 2);
});

test("sembole özel feed hata verse de genel akış kurtarır", async () => {
  const { server, registered } = fakeServer();
  registerGetFinancialNews(
    server,
    deps({
      fetchTickerNews: async () => {
        throw new Error("HTTP 500");
      },
    })
  );
  const out = await registered.get("get_financial_news")!({ ticker: "AAPL", limit: 3 });
  const data = JSON.parse(out.content[0].text);

  assert.equal(data.region, "US");
  assert.equal(data.tickerSpecificCount, 0);
  assert.equal(data.fallback, true);
  assert.equal(data.itemCount, 2);
});

test("yeterli sembol haberi varsa genel akışa düşülmez", async () => {
  const { server, registered } = fakeServer();
  let marketCalled = false;
  registerGetFinancialNews(
    server,
    deps({
      fetchTickerNews: async () => [item("a"), item("b"), item("c")],
      fetchMarketNews: async () => {
        marketCalled = true;
        return [];
      },
    })
  );
  const out = await registered.get("get_financial_news")!({ ticker: "THYAO.IS", limit: 5 });
  const data = JSON.parse(out.content[0].text);

  assert.equal(marketCalled, false);
  assert.equal(data.fallback, false);
  assert.equal(data.itemCount, 3);
});

test("hem sembol hem piyasa akışı boşsa anlaşılır hata döner", async () => {
  const { server, registered } = fakeServer();
  registerGetFinancialNews(
    server,
    deps({
      fetchTickerNews: async () => {
        throw new Error("HTTP 404");
      },
      fetchMarketNews: async () => {
        throw new Error("HTTP 503");
      },
    })
  );
  const out = await registered.get("get_financial_news")!({ ticker: "ZZZZ", limit: 5 });

  assert.equal(out.isError, true);
  assert.match(out.content[0].text, /haber bulunamadı/);
  assert.match(out.content[0].text, /HTTP 404/);
});

test("BIST sembolü TR/tr-TR, küresel sembol US/en-US ile istenir", async () => {
  const { server, registered } = fakeServer();
  const calls: any[] = [];
  registerGetFinancialNews(
    server,
    deps({
      fetchTickerNews: async (ticker, region, lang, limit) => {
        calls.push({ ticker, region, lang, limit });
        return [item("a"), item("b"), item("c")];
      },
    })
  );

  await registered.get("get_financial_news")!({ ticker: "thyao.is", limit: 3 });
  await registered.get("get_financial_news")!({ ticker: "AAPL", limit: 3 });

  assert.deepEqual(calls[0], { ticker: "THYAO.IS", region: "TR", lang: "tr-TR", limit: 3 });
  assert.deepEqual(calls[1], { ticker: "AAPL", region: "US", lang: "en-US", limit: 3 });
});
