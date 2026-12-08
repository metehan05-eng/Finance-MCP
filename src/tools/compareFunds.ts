import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { errorResponse } from "../utils/fetchWithRetry.js";
import { fetchTefasNavSeries, type NavRow, type TefasSeriesResult } from "../utils/tefas.js";
import {
  annualizedReturn,
  annualizedVolatility,
  maxDrawdown,
  priceToReturns,
  round,
} from "../utils/financeMath.js";

export interface FundStats {
  code: string;
  name: string | null;
  observations: number;
  startDate: string;
  endDate: string;
  startNav: number;
  endNav: number;
  totalReturnPct: number;
  cagrPct: number | null;
  annualVolatilityPct: number;
  sharpeRatio: number | null;
  maxDrawdownPct: number;
  bestDayPct: number;
  worstDayPct: number;
  positiveDaysPct: number;
}

/** NAV satırlarını tarihe göre sıralar ve aynı günün tekrarını temizler. */
export function normalizeNavRows(rows: NavRow[]): NavRow[] {
  const byDate = new Map<string, NavRow>();
  for (const r of rows) {
    if (!r || typeof r.date !== "string" || !Number.isFinite(r.nav) || r.nav <= 0) continue;
    byDate.set(r.date.slice(0, 10), { ...r, date: r.date.slice(0, 10) });
  }
  return [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date));
}

/**
 * Bir fonun NAV serisinden getiri, volatilite, Sharpe ve maksimum düşüş hesaplar.
 * Ağ erişimi yoktur; saf matematik.
 */
export function computeFundStats(
  code: string,
  rows: NavRow[],
  riskFreeRate = 0
): FundStats | null {
  const clean = normalizeNavRows(rows);
  if (clean.length < 3) return null;

  const navs = clean.map((r) => r.nav);
  const returns = priceToReturns(navs);
  const first = clean[0]!;
  const last = clean[clean.length - 1]!;
  const totalReturn = last.nav / first.nav - 1;

  const years = (new Date(last.date).getTime() - new Date(first.date).getTime()) / (365.25 * 86_400_000);
  const cagr = years > 0 ? Math.pow(last.nav / first.nav, 1 / years) - 1 : null;

  const annVol = annualizedVolatility(returns, 252);
  const annReturn = annualizedReturn(returns, 252);
  const rf = riskFreeRate / 100;
  const sharpe = annVol > 0 ? (annReturn - rf) / annVol : null;
  const dd = maxDrawdown(navs);

  return {
    code: code.trim().toUpperCase(),
    name: clean.find((r) => r.name)?.name ?? null,
    observations: returns.length,
    startDate: first.date,
    endDate: last.date,
    startNav: round(first.nav, 6) as number,
    endNav: round(last.nav, 6) as number,
    totalReturnPct: round(totalReturn * 100) as number,
    cagrPct: cagr === null ? null : round(cagr * 100),
    annualVolatilityPct: round(annVol * 100) as number,
    sharpeRatio: round(sharpe),
    maxDrawdownPct: round(dd.maxDrawdown * 100) as number,
    bestDayPct: returns.length ? round(Math.max(...returns) * 100) as number : 0,
    worstDayPct: returns.length ? round(Math.min(...returns) * 100) as number : 0,
    positiveDaysPct: returns.length
      ? (round((returns.filter((r) => r > 0).length / returns.length) * 100) as number)
      : 0,
  };
}

export const PERIOD_TO_DAYS: Record<string, number> = {
  "1mo": 30,
  "3mo": 90,
  "6mo": 180,
  "1y": 365,
};

/** Sırayı koruyarak en fazla `limit` eşzamanlı görev çalıştırır. */
export async function mapLimit<T, R>(
  items: T[],
  limit: number,
  fn: (item: T, index: number) => Promise<R>
): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, async () => {
    while (next < items.length) {
      const index = next++;
      results[index] = await fn(items[index]!, index);
    }
  });
  await Promise.all(workers);
  return results;
}

/** Test edilebilirlik için dış bağımlılıklar; varsayılanlar gerçek kaynaklardır. */
export interface CompareFundsDeps {
  fetchSeries: (code: string, days: number) => Promise<TefasSeriesResult>;
}

export const DEFAULT_COMPARE_FUNDS_DEPS: CompareFundsDeps = {
  fetchSeries: (code, days) => fetchTefasNavSeries(code, days),
};

/**
 * TEFAS fonlarını aynı dönemde getiri, volatilite, Sharpe ve maksimum düşüş
 * açısından karşılaştırır.
 */
export function registerCompareFunds(
  server: McpServer,
  deps: CompareFundsDeps = DEFAULT_COMPARE_FUNDS_DEPS
) {
  server.tool(
    "compare_funds",
    "2-5 TEFAS yatırım fonunu aynı dönemde karşılaştırır: toplam getiri, yıllık volatilite, Sharpe, maksimum düşüş ve pozitif gün oranı. Örn: GAF, ABA, TCD.",
    {
      fundCodes: z
        .array(z.string().min(1))
        .min(2)
        .max(5)
        .describe("Karşılaştırılacak TEFAS fon kodları (2-5 adet, örn. ['GAF','ABA'])"),
      period: z
        .enum(["1mo", "3mo", "6mo", "1y"])
        .default("3mo")
        .describe("Karşılaştırma dönemi"),
      riskFreeRate: z
        .number()
        .min(0)
        .max(100)
        .default(0)
        .describe("Yıllık risksiz getiri (%, Sharpe için). Varsayılan 0."),
    },
    { readOnlyHint: true, openWorldHint: true },
    async ({ fundCodes, period, riskFreeRate }) => {
      const codes = [...new Set(fundCodes.map((c) => c.trim().toUpperCase()))];
      if (codes.length < 2) {
        return errorResponse("En az 2 farklı fon kodu girin.");
      }

      const days = PERIOD_TO_DAYS[period]!;
      const settled = await mapLimit(codes, 3, async (code) => {
        try {
          const series = await deps.fetchSeries(code, days);
          return { code, series, error: null as string | null };
        } catch (err) {
          return {
            code,
            series: null,
            error: err instanceof Error ? err.message : String(err),
          };
        }
      });

      const errors = settled
        .filter((s) => s.error !== null)
        .map((s) => ({ code: s.code, error: s.error }));
      const stats = settled
        .filter((s) => s.series !== null)
        .map((s) => {
          const computed = computeFundStats(s.code, s.series!.rows, riskFreeRate);
          return computed
            ? { ...computed, partial: s.series!.failedWindows > 0 }
            : null;
        })
        .filter((s): s is FundStats & { partial: boolean } => s !== null)
        .sort((a, b) => b.totalReturnPct - a.totalReturnPct)
        .map((s, i) => ({ rank: i + 1, ...s }));

      if (stats.length === 0) {
        const detail = errors.map((e) => `${e.code}: ${e.error}`).join("; ");
        return errorResponse(`Fon verileri alınamadı. ${detail}`);
      }

      const best = stats[0]!;
      const worst = stats[stats.length - 1]!;

      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(
              {
                period,
                periodDays: days,
                riskFreeRatePct: riskFreeRate,
                fundCount: stats.length,
                funds: stats,
                summary: {
                  bestPerformer: best.code,
                  bestReturnPct: best.totalReturnPct,
                  worstPerformer: worst.code,
                  worstReturnPct: worst.totalReturnPct,
                  returnSpreadPct: round(best.totalReturnPct - worst.totalReturnPct),
                  averageReturnPct: round(
                    stats.reduce((a, b) => a + b.totalReturnPct, 0) / stats.length
                  ),
                },
                errors,
                source: "TEFAS (günlük NAV serisi) + yerel hesaplama",
                dataNote:
                  "Getiriler NAV bazlıdır; fon yönetim ücreti ve vergiler düşülmemiştir. Farklı başlangıç tarihleri karşılaştırmayı etkileyebilir. Yatırım tavsiyesi değildir.",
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
