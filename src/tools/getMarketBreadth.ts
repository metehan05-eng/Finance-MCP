import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { errorResponse } from "../utils/fetchWithRetry.js";
import { fetchQuotes } from "../utils/yahoo.js";
import { mean, round } from "../utils/financeMath.js";
import { TR_UNIVERSE } from "./getTrendingStocks.js";

export interface BreadthQuote {
  symbol: string;
  name: string | null;
  price: number | null;
  changePct: number | null;
  volume: number | null;
  high52: number | null;
  low52: number | null;
  sma50: number | null;
  sma200: number | null;
}

export interface BreadthItem {
  symbol: string;
  name: string | null;
  price: number | null;
  changePct: number | null;
  volume: number | null;
}

export interface BreadthResult {
  universeSize: number;
  quoted: number;
  noData: number;
  advancing: number;
  declining: number;
  unchanged: number;
  advanceDeclineRatio: number | null;
  avgChangePct: number;
  medianChangePct: number;
  breadthScore: number;
  signal: string;
  above50dPct: number | null;
  above200dPct: number | null;
  near52wHighPct: number | null;
  near52wLowPct: number | null;
  topGainers: BreadthItem[];
  topLosers: BreadthItem[];
  volumeLeaders: BreadthItem[];
}

const num = (v: unknown): number | null =>
  typeof v === "number" && Number.isFinite(v) ? v : null;

/** Yahoo kotasyonunu piyasa genişliği hesabı için sadeleştirir. */
export function toBreadthQuote(q: any): BreadthQuote | null {
  if (!q || typeof q.symbol !== "string") return null;
  const price = num(q.regularMarketPrice);
  return {
    symbol: q.symbol,
    name: q.longName ?? q.shortName ?? null,
    price,
    changePct: num(q.regularMarketChangePercent),
    volume: num(q.regularMarketVolume),
    high52: num(q.fiftyTwoWeekHigh),
    low52: num(q.fiftyTwoWeekLow),
    sma50: num(q.fiftyDayAverage),
    sma200: num(q.twoHundredDayAverage),
  };
}

function median(xs: number[]): number {
  if (xs.length === 0) return 0;
  const sorted = [...xs].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[mid - 1]! + sorted[mid]!) / 2 : sorted[mid]!;
}

function pct(part: number, total: number): number | null {
  return total > 0 ? round((part / total) * 100) : null;
}

function toItem(q: BreadthQuote): BreadthItem {
  return {
    symbol: q.symbol.replace(/\.IS$/i, ""),
    name: q.name,
    price: round(q.price),
    changePct: round(q.changePct),
    volume: q.volume,
  };
}

/**
 * BIST likit evrenindeki kotasyonlardan piyasa genişliği (breadth) metrikleri üretir.
 * Ağ erişimi yoktur; saf hesaplama.
 */
export function computeBreadth(quotes: any[]): BreadthResult {
  const parsed = quotes
    .map(toBreadthQuote)
    .filter((q): q is BreadthQuote => q !== null);
  const withPrice = parsed.filter((q) => q.price !== null);
  const withChange = withPrice.filter((q) => q.changePct !== null);

  const advancing = withChange.filter((q) => q.changePct! > 0.01).length;
  const declining = withChange.filter((q) => q.changePct! < -0.01).length;
  const unchanged = withChange.length - advancing - declining;

  const changes = withChange.map((q) => q.changePct!);
  const avgChange = changes.length ? mean(changes) : 0;

  const above50 = withPrice.filter((q) => q.price! >= (q.sma50 ?? Infinity)).length;
  const above200 = withPrice.filter((q) => q.price! >= (q.sma200 ?? Infinity)).length;
  const nearHigh = withPrice.filter(
    (q) => q.high52 !== null && q.high52 > 0 && q.price! >= q.high52 * 0.98
  ).length;
  const nearLow = withPrice.filter(
    (q) => q.low52 !== null && q.low52 > 0 && q.price! <= q.low52 * 1.02
  ).length;

  const ratio = declining > 0 ? advancing / declining : advancing > 0 ? null : 0;
  const score = withChange.length ? ((advancing - declining) / withChange.length) * 100 : 0;

  const signal =
    avgChange > 1 && (ratio === null || ratio > 1.5)
      ? "güçlü pozitif"
      : avgChange > 0.2 && (ratio === null || ratio > 1)
        ? "pozitif"
        : avgChange < -1 && ratio !== null && ratio < 0.67
          ? "güçlü negatif"
          : avgChange < -0.2 && ratio !== null && ratio < 1
            ? "negatif"
            : "karışık";

  const byChange = [...withChange].sort((a, b) => b.changePct! - a.changePct!);
  const byVolume = [...withPrice].sort((a, b) => (b.volume ?? 0) - (a.volume ?? 0));

  return {
    universeSize: parsed.length,
    quoted: withPrice.length,
    noData: parsed.length - withPrice.length,
    advancing,
    declining,
    unchanged,
    advanceDeclineRatio: ratio === null ? null : round(ratio),
    avgChangePct: round(avgChange) as number,
    medianChangePct: round(median(changes)) as number,
    breadthScore: round(score) as number,
    signal,
    above50dPct: pct(above50, withPrice.length),
    above200dPct: pct(above200, withPrice.length),
    near52wHighPct: pct(nearHigh, withPrice.length),
    near52wLowPct: pct(nearLow, withPrice.length),
    topGainers: byChange.slice(0, 5).map(toItem),
    topLosers: byChange.slice(-5).reverse().map(toItem),
    volumeLeaders: byVolume.slice(0, 5).map(toItem),
  };
}

/** Test edilebilirlik için dış bağımlılıklar; varsayılanlar gerçek kaynaklardır. */
export interface BreadthDeps {
  fetchQuotes: (symbols: string[]) => Promise<any[]>;
}

export const DEFAULT_BREADTH_DEPS: BreadthDeps = { fetchQuotes };

async function fetchInChunks(
  symbols: string[],
  fetcher: (s: string[]) => Promise<any[]>,
  size = 12
): Promise<any[]> {
  const out: any[] = [];
  for (let i = 0; i < symbols.length; i += size) {
    const chunk = symbols.slice(i, i + size);
    const quotes = await fetcher(chunk);
    out.push(...quotes);
  }
  return out;
}

/**
 * BIST piyasa genişliği: yükselen/düşen/değişmeyen sayısı, ortalama değişim,
 * 50/200 günlük ortalama ve 52 hafta zirve/dip yakınlığı.
 */
export function registerGetMarketBreadth(
  server: McpServer,
  deps: BreadthDeps = DEFAULT_BREADTH_DEPS
) {
  server.tool(
    "get_market_breadth",
    "BIST piyasa genişliğini ölçer: yükselen/düşen/değişmeyen hisse sayısı, ortalama değişim, 50/200 günlük ortalamanın üzerindekiler, 52 hafta zirve/dip yakınlığı ve hacim liderleri. Örn: piyasa genişliği nasıl?",
    {
      symbols: z
        .array(z.string().min(1))
        .min(5)
        .max(120)
        .optional()
        .describe(
          "İsteğe bağlı BIST sembolleri (örn. ['THYAO','GARAN']). Verilmezse 41 hisselik likit BIST evreni kullanılır."
        ),
    },
    { readOnlyHint: true, openWorldHint: true },
    async ({ symbols }) => {
      const codes = (symbols ?? TR_UNIVERSE).map((s) => s.trim().toUpperCase());
      const yahooSymbols = codes.map((s) => (s.endsWith(".IS") ? s : `${s}.IS`));

      try {
        const quotes = await fetchInChunks(yahooSymbols, deps.fetchQuotes);
        const result = computeBreadth(quotes);

        if (result.quoted === 0) {
          return errorResponse(
            "BIST piyasa genişliği için fiyat verisi alınamadı. Sembolleri veya bağlantıyı kontrol edin."
          );
        }

        return {
          content: [
            {
              type: "text",
              text: JSON.stringify(
                {
                  universe: symbols ? "özel liste" : "BIST likit evren (41 hisse)",
                  universeSize: result.universeSize,
                  quoted: result.quoted,
                  noData: result.noData,
                  breadth: {
                    advancing: result.advancing,
                    declining: result.declining,
                    unchanged: result.unchanged,
                    advanceDeclineRatio: result.advanceDeclineRatio,
                    breadthScore: result.breadthScore,
                    signal: result.signal,
                  },
                  changes: {
                    averagePct: result.avgChangePct,
                    medianPct: result.medianChangePct,
                  },
                  trend: {
                    above50dPct: result.above50dPct,
                    above200dPct: result.above200dPct,
                    near52wHighPct: result.near52wHighPct,
                    near52wLowPct: result.near52wLowPct,
                  },
                  topGainers: result.topGainers,
                  topLosers: result.topLosers,
                  volumeLeaders: result.volumeLeaders,
                  source: "Yahoo Finance kotasyonları + yerel hesaplama",
                  dataNote:
                    "Genişlik, likit BIST evreni örneklemine dayanır; tüm BIST hisselerini kapsamaz. Yatırım tavsiyesi değildir.",
                },
                null,
                2
              ),
            },
          ],
        };
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        return errorResponse(`Piyasa genişliği hesaplanamadı: ${msg}`);
      }
    }
  );
}
