import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { errorResponse } from "../utils/fetchWithRetry.js";
import { getYahoo, fetchQuotes, cachedYahooQuery } from "../utils/yahoo.js";
import { round } from "../utils/financeMath.js";

/**
 * BIST'te trend/en aktif listesi için küratörlü evren (BIST 30 + popüler hisseler).
 * Yahoo'nun trending uç noktası TR için neredeyse boş döndüğünden bu evren
 * hacme göre sıralanır.
 */
export const TR_UNIVERSE = [
  "AKBNK",
  "ARCLK",
  "ASELS",
  "BIMAS",
  "EKGYO",
  "ENKAI",
  "EREGL",
  "FROTO",
  "GARAN",
  "HALKB",
  "ISCTR",
  "KCHOL",
  "KOZAA",
  "KOZAL",
  "KRDMD",
  "ODAS",
  "PETKM",
  "PGSUS",
  "SAHOL",
  "SASA",
  "SISE",
  "TAVHL",
  "TCELL",
  "THYAO",
  "TKFEN",
  "TOASO",
  "TTKOM",
  "TUPRS",
  "VAKBN",
  "YKBNK",
  "ZOREN",
  "AEFES",
  "ASTOR",
  "DOHOL",
  "HEKTS",
  "ISDMR",
  "OYAKC",
  "SOKM",
  "ULKER",
  "ENJSA",
  "CCOLA",
];

/** Fiyatı olan kotasyonları işlem hacmine göre azalan sıralar. */
export function rankByVolume(quotes: any[], count: number): any[] {
  return quotes
    .filter((q) => q && typeof q.symbol === "string" && q.regularMarketPrice != null)
    .sort((a, b) => (b.regularMarketVolume ?? 0) - (a.regularMarketVolume ?? 0))
    .slice(0, count);
}

function toItem(q: any) {
  return {
    symbol: String(q.symbol).replace(/\.IS$/i, ""),
    rawSymbol: q.symbol,
    name: q.shortName ?? q.longName ?? null,
    price: q.regularMarketPrice ?? null,
    changePercent: round(q.regularMarketChangePercent),
    volume: q.regularMarketVolume ?? null,
    currency: q.currency ?? null,
    exchange: q.fullExchangeName ?? q.exchange ?? null,
  };
}

async function fetchQuotesInChunks(
  fetcher: (symbols: string[]) => Promise<any[]>,
  symbols: string[],
  chunkSize = 12
): Promise<any[]> {
  const out: any[] = [];
  for (let i = 0; i < symbols.length; i += chunkSize) {
    try {
      out.push(...(await fetcher(symbols.slice(i, i + chunkSize))));
    } catch {
      /* Bir parça başarısız olsa da diğerleri dönsün. */
    }
  }
  return out;
}

export interface TrendingDeps {
  fetchQuotes: (symbols: string[]) => Promise<any[]>;
  trendingSymbols: (region: string, count: number) => Promise<string[]>;
  mostActive: (region: string, count: number) => Promise<string[]>;
}

async function defaultTrendingSymbols(region: string, count: number): Promise<string[]> {
  const yf = await getYahoo();
  const trending = await yf.trendingSymbols(region, { count });
  return (trending?.quotes ?? [])
    .map((q: any) => q?.symbol)
    .filter((s: unknown): s is string => typeof s === "string");
}

async function defaultMostActive(region: string, count: number): Promise<string[]> {
  const yf = await getYahoo();
  const screener = await yf.screener({ scrIds: "most_actives", count, region });
  return (screener?.quotes ?? [])
    .map((q: any) => q?.symbol)
    .filter((s: unknown): s is string => typeof s === "string");
}

export const DEFAULT_TRENDING_DEPS: TrendingDeps = {
  fetchQuotes,
  trendingSymbols: defaultTrendingSymbols,
  mostActive: defaultMostActive,
};

/**
 * Bölgesel olarak trend olan (en çok aranan/işlem gören) sembollerin
 * fiyat bilgisiyle birlikte listesi.
 *
 * TR için Yahoo trending neredeyse boş döndüğü için küratörlü BIST evreni
 * işlem hacmine göre sıralanır. Diğer bölgelerde Yahoo trending, yetersizse
 * screener yedeği kullanılır.
 */
export function registerGetTrendingStocks(
  server: McpServer,
  deps: TrendingDeps = DEFAULT_TRENDING_DEPS
) {
  server.tool(
    "get_trending_stocks",
    "Belirli bir bölgede en çok trend olan / ilgi gören hisseleri fiyat ve değişim bilgisiyle döndürür. TR için BIST'te en aktif (hacme göre) hisseler.",
    {
      region: z.string().length(2).default("TR").describe("Bölge kodu (TR, US, GB, DE, JP vb.)"),
      count: z.number().int().min(1).max(30).default(10).describe("Döndürülecek sembol sayısı"),
    },
    { readOnlyHint: true, openWorldHint: true },
    async ({ region, count }) => {
      try {
        const reg = region.toUpperCase();

        if (reg === "TR") {
          const items = await cachedYahooQuery(`trending:TR:${count}`, async () => {
            const quotes = await fetchQuotesInChunks(
              deps.fetchQuotes,
              TR_UNIVERSE.map((s) => `${s}.IS`)
            );
            return rankByVolume(quotes, count).map(toItem);
          });

          if (items.length === 0) {
            return errorResponse("BIST için hacim verisi alınamadı, lütfen tekrar deneyin.");
          }

          return {
            content: [
              {
                type: "text",
                text: JSON.stringify(
                  {
                    region: reg,
                    count: items.length,
                    method: "volume",
                    items,
                    source: "BIST en aktif (Yahoo Finance hacim sıralaması)",
                    fallback: false,
                    dataNote:
                      "BIST 30 ve popüler hisselerden oluşan evren, günlük işlem hacmine göre sıralanır. Yatırım tavsiyesi değildir.",
                  },
                  null,
                  2
                ),
              },
            ],
          };
        }

        const resolved = await cachedYahooQuery(`trending:${reg}:${count}`, async () => {
          let symbols: string[] = [];
          let source = "Yahoo Finance Trending";
          let fallback = false;
          try {
            symbols = await deps.trendingSymbols(reg, count);
          } catch {
            /* Bu bölge Yahoo trending tarafından desteklenmiyor olabilir. */
          }

          if (symbols.length < Math.min(count, 3)) {
            // Screener bölge filtresini yok sayıp ABD hisseleri döndürebilir;
            // bu yüzden yalnızca ABD için güvenilir yedek olarak kullanılır.
            if (reg === "US" || symbols.length === 0) {
              try {
                const active = await deps.mostActive(reg, count);
                if (active.length > symbols.length) {
                  symbols = active;
                  source = "Yahoo Finance Screener (most_actives) — trending yedeği";
                  fallback = true;
                }
              } catch {
                /* Screener da başarısızsa eldeki sonuçlarla devam. */
              }
            }
          }

          return { symbols: symbols.slice(0, count), source, fallback };
        });

        if (resolved.symbols.length === 0) {
          return errorResponse(`'${reg}' bölgesi için trend sembol bulunamadı.`);
        }

        let quotes: any[] = [];
        try {
          quotes = await deps.fetchQuotes(resolved.symbols);
        } catch {
          quotes = [];
        }
        const bySymbol = new Map(
          quotes.filter((q: any) => q?.symbol).map((q: any) => [q.symbol, q])
        );

        const items = resolved.symbols.map((s) => {
          const q: any = bySymbol.get(s) ?? {};
          return toItem({ ...q, symbol: s });
        });

        return {
          content: [
            {
              type: "text",
              text: JSON.stringify(
                {
                  region: reg,
                  count: items.length,
                  items,
                  source: resolved.source,
                  fallback: resolved.fallback,
                  dataNote: resolved.fallback
                    ? "Bu bölge için Yahoo trend verisi sınırlıydı; en aktif hisseler listelendi. Bölge filtresi her zaman uygulanmayabilir."
                    : items.length < count
                      ? "Bu bölge için Yahoo yalnızca sınırlı trend verisi döndürdü."
                      : "Trend listesi arama ve işlem aktivitesine göre güncellenir. Yatırım tavsiyesi değildir.",
                },
                null,
                2
              ),
            },
          ],
        };
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        return errorResponse(`Trend semboller alınamadı: ${msg}`);
      }
    }
  );
}
