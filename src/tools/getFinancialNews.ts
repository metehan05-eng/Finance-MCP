import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { fetchWithRetry, errorResponse } from "../utils/fetchWithRetry.js";
import { XMLParser } from "fast-xml-parser";

export interface NewsItem {
  title: string;
  link: string;
  publishedAt: string;
  source: string | null;
  scope: "ticker" | "market";
}

/**
 * Sembole özel feed yetersiz olduğunda kullanılan genel piyasa akışları.
 * Özellikle endeks sembolleri (XU100.IS, ^GSPC) için şirket haberi yerine
 * genel piyasa başlıkları daha anlamlıdır.
 */
const MARKET_FEEDS: Record<"TR" | "US", { url: string; source: string }> = {
  TR: { url: "https://www.bloomberght.com/rss", source: "Bloomberg HT" },
  US: { url: "https://www.investing.com/rss/news_285.rss", source: "Investing.com" },
};

const parser = new XMLParser({ ignoreAttributes: false, cdataPropName: "__cdata" });

/** BIST sembolü mü? (Yalnızca '.IS' soneki; küresel semboller İngilizce akışa gider.) */
export function isBistTicker(ticker: string): boolean {
  return /\.IS$/i.test(ticker.trim());
}

/** RSS/Atom düğümünü metne çevirir (CDATA, #text ve @_href desteğiyle). */
export function textOf(value: unknown): string {
  if (value == null) return "";
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  if (typeof value === "object") {
    const o = value as Record<string, unknown>;
    if (typeof o.__cdata === "string") return o.__cdata;
    if (typeof o["#text"] === "string") return o["#text"];
    if (typeof o["@_href"] === "string") return o["@_href"];
  }
  return "";
}

/** RSS/Atom XML'ini haber listesine ayrıştırır. */
export function parseRss(
  xml: string,
  limit: number,
  defaultSource: string | null,
  scope: "ticker" | "market"
): NewsItem[] {
  const doc = parser.parse(xml);
  const channel = doc?.rss?.channel ?? doc?.feed ?? {};
  const rawItems: unknown[] = channel.item ?? channel.entry ?? [];
  const arr = Array.isArray(rawItems) ? rawItems : [rawItems];

  return arr
    .slice(0, limit)
    .map((i: any) => ({
      title: textOf(i?.title).trim(),
      link: textOf(i?.link).trim(),
      publishedAt: textOf(i?.pubDate ?? i?.updated ?? i?.published).trim(),
      source: i?.source != null ? textOf(i.source) || defaultSource : defaultSource,
      scope,
    }))
    .filter((n) => n.title);
}

async function fetchTickerNews(
  ticker: string,
  region: string,
  lang: string,
  limit: number
): Promise<NewsItem[]> {
  const url = `https://feeds.finance.yahoo.com/rss/2.0/headline?s=${encodeURIComponent(ticker)}&region=${region}&lang=${lang}`;
  const resp = await fetchWithRetry(url, {
    headers: { Accept: "application/rss+xml", "User-Agent": "Mozilla/5.0" },
  });
  if (!resp.ok) throw new Error(`RSS yanıt yok (HTTP ${resp.status})`);
  return parseRss(await resp.text(), limit, "Yahoo Finance", "ticker");
}

async function fetchMarketNews(region: "TR" | "US", limit: number): Promise<NewsItem[]> {
  const feed = MARKET_FEEDS[region];
  const resp = await fetchWithRetry(feed.url, {
    headers: { Accept: "application/rss+xml", "User-Agent": "Mozilla/5.0" },
  });
  if (!resp.ok) throw new Error(`RSS yanıt yok (HTTP ${resp.status})`);
  return parseRss(await resp.text(), limit, feed.source, "market");
}

export interface FinancialNewsDeps {
  fetchTickerNews: (
    ticker: string,
    region: "TR" | "US",
    lang: string,
    limit: number
  ) => Promise<NewsItem[]>;
  fetchMarketNews: (region: "TR" | "US", limit: number) => Promise<NewsItem[]>;
}

export const DEFAULT_FINANCIAL_NEWS_DEPS: FinancialNewsDeps = {
  fetchTickerNews,
  fetchMarketNews,
};

/**
 * Hisse / endeks / kripto hakkındaki güncel haberler (Yahoo Finance RSS).
 * Sembole özel feed az sonuç döndürürse (özellikle endekslerde) genel piyasa
 * akışıyla tamamlanır ve bu durum yanıtta işaretlenir.
 */
export function registerGetFinancialNews(
  server: McpServer,
  deps: FinancialNewsDeps = DEFAULT_FINANCIAL_NEWS_DEPS
) {
  server.tool(
    "get_financial_news",
    "Bir hisse, endeks, kripto veya para birimi hakkındaki güncel finans haberlerini döndürür. Kaynak: Yahoo Finance RSS; az sonuçta genel piyasa akışıyla tamamlanır. Örn: XU100.IS (TR), THYAO.IS, AAPL, BTC-USD, USDTRY=X.",
    {
      ticker: z
        .string()
        .min(1)
        .default("XU100.IS")
        .describe(
          "Haber istenen sembol. BIST için '.IS': 'THYAO.IS', 'XU100.IS'; küresel: 'AAPL', 'TSLA'; kripto: 'BTC-USD'; dolar: 'USDTRY=X'."
        ),
      limit: z
        .number()
        .int()
        .min(1)
        .max(15)
        .default(10)
        .describe("Döndürülecek başlık sayısı (default: 10)"),
    },
    { readOnlyHint: true, openWorldHint: true },
    async ({ ticker, limit }) => {
      const t = ticker.trim().toUpperCase();
      const isBist = isBistTicker(t);
      const region: "TR" | "US" = isBist ? "TR" : "US";
      const lang = isBist ? "tr-TR" : "en-US";

      let news: NewsItem[] = [];
      let tickerError: string | null = null;
      try {
        news = await deps.fetchTickerNews(t, region, lang, limit);
      } catch (err) {
        tickerError = err instanceof Error ? err.message : String(err);
      }

      const tickerSpecificCount = news.length;
      let fallback = false;

      if (news.length < Math.min(limit, 3)) {
        try {
          const market = await deps.fetchMarketNews(region, limit);
          const seen = new Set(news.map((n) => n.link || n.title));
          for (const item of market) {
            if (news.length >= limit) break;
            const key = item.link || item.title;
            if (seen.has(key)) continue;
            seen.add(key);
            news.push(item);
            fallback = true;
          }
        } catch {
          /* Genel akış da başarısızsa eldeki sonuçlarla devam et. */
        }
      }

      if (news.length === 0) {
        const detail = tickerError ? ` (${tickerError})` : "";
        return errorResponse(
          `'${t}' için haber bulunamadı${detail}. Sembol kontrol edin veya XU100.IS deneyin.`
        );
      }

      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(
              {
                ticker: t,
                region,
                itemCount: news.length,
                tickerSpecificCount,
                fallback,
                items: news,
                source: fallback ? "Yahoo Finance RSS + genel piyasa akışı" : "Yahoo Finance RSS",
                dataNote: fallback
                  ? "Sembole özel haber az olduğu için genel piyasa başlıkları eklendi (scope: market). Yatırım kararı için ek kaynak doğrulayın."
                  : "Haber başlıkları otomatik toplanmıştır, yatırım kararı için ek kaynak doğrulayın.",
              },
              null,
              2
            ),
          },
        ],
      };
    }
  );
}
