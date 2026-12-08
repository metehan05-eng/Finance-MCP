import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { errorResponse } from "../utils/fetchWithRetry.js";
import { fetchOhlc } from "../utils/yahoo.js";
import { priceToReturns, annualizedReturn, annualizedVolatility, maxDrawdown, round } from "../utils/financeMath.js";

/** BIST sektör endeksleri ve yerleşik isimleri. */
const BIST_SECTORS: Array<{ code: string; name: string }> = [
  { code: "XU100", name: "BIST 100" },
  { code: "XU030", name: "BIST 30" },
  { code: "XBANK", name: "Bankalar" },
  { code: "XUTEK", name: "Teknoloji" },
  { code: "XGMYO", name: "Gayrimenkul/Yatırım Ortaklıkları" },
  { code: "XILTM", name: "Turizm" },
  { code: "XUSIN", name: "Sanayi" },
  { code: "XFIN", name: "Finansal" },
  { code: "XTUM", name: "Ulaşım" },
  { code: "XTAST", name: "Teknoloji/Tasarlanmış Ürünler" },
  { code: "XBIST", name: "BIST Tüm Hisseler" },
];

interface SectorPerf {
  code: string;
  name: string;
  startPrice: number | null;
  endPrice: number | null;
  returnPct: number | null;
  annualizedReturnPct: number | null;
  volatilityPct: number | null;
  maxDrawdownPct: number | null;
  days: number;
  rank: number;
}

const PERIOD_CONFIG: Record<string, { days: number; yahoo: string }> = {
  "1mo": { days: 30, yahoo: "1mo" },
  "3mo": { days: 90, yahoo: "3mo" },
  "6mo": { days: 180, yahoo: "6mo" },
  "1y": { days: 365, yahoo: "1y" },
};

/**
 * BIST sektör performans panosu: sektör endekslerinin dönem bazlı
 * getirilerini hesaplar, en güçlü ve en zayıf sektörleri belirler.
 */
export function registerGetBistSectorPerformance(server: McpServer) {
  server.tool(
    "get_bist_sector_performance",
    "BIST sektör endekslerinin (XU100, XBANK, XUTEK, XGMYO, XILTM, vb.) dönem bazlı getirilerini hesaplar ve sıralar. En güçlü ve en zayıf sektörleri gösterir. Örn: son 3 ayda hangi BIST sektörü öne çıktı?",
    {
      period: z
        .enum(["1mo", "3mo", "6mo", "1y"])
        .default("3mo")
        .describe("Performans dönemi"),
      includeGlobal: z
        .boolean()
        .default(false)
        .describe("Küresel karşılaştırma için ABD S&P 500 ve Nasdaq eklensin mi?"),
    },
    { readOnlyHint: true, openWorldHint: true },
    async ({ period, includeGlobal }) => {
      const config = PERIOD_CONFIG[period]!;
      const sectors = includeGlobal
        ? [...BIST_SECTORS, { code: "SPY", name: "S&P 500 (ETF)" }, { code: "QQQ", name: "Nasdaq 100 (ETF)" }]
        : BIST_SECTORS;

      const results: SectorPerf[] = [];
      const failed: string[] = [];

      for (const sector of sectors) {
        const ticker = `${sector.code}.IS`;
        try {
          const chart = await fetchOhlc(ticker, { period: config.yahoo, interval: "1d" });
          const rows = chart.rows.filter((r) => r.close !== null && r.close > 0);
          if (rows.length < 5) {
            failed.push(sector.code);
            continue;
          }

          const startPrice = rows[0]!.close!;
          const endPrice = rows[rows.length - 1]!.close!;
          const ret = endPrice / startPrice - 1;
          const dailyReturns = priceToReturns(rows.map((r) => r.close!));
          const annRet = dailyReturns.length >= 2 ? annualizedReturn(dailyReturns, 252) : 0;
          const annVol = dailyReturns.length >= 2 ? annualizedVolatility(dailyReturns, 252) : 0;
          const dd = maxDrawdown(rows.map((r) => r.close!));

          results.push({
            code: sector.code,
            name: sector.name,
            startPrice: round(startPrice, 4),
            endPrice: round(endPrice, 4),
            returnPct: round(ret * 100, 2),
            annualizedReturnPct: round(annRet * 100, 2),
            volatilityPct: round(annVol * 100, 2),
            maxDrawdownPct: round(dd.maxDrawdown * 100, 2),
            days: rows.length,
            rank: 0,
          });
        } catch {
          failed.push(sector.code);
        }
      }

      if (results.length === 0) {
        return errorResponse(`Hiçbir sektör verisi alınamadı (${failed.join(", ")}).`);
      }

      // Getiri'ye göre sırala ve rank ata (descending).
      results.sort((a, b) => (b.returnPct ?? -Infinity) - (a.returnPct ?? -Infinity));
      results.forEach((r, i) => {
        r.rank = i + 1;
      });

      const strongest = results[0]!;
      const weakest = results[results.length - 1]!;
      const avgReturn =
        results.reduce((sum, r) => sum + (r.returnPct ?? 0), 0) / results.length;

      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(
              {
                period,
                periodDays: config.days,
                sectorCount: results.length,
                failed: failed,
                averageReturnPct: round(avgReturn, 2),
                strongestSector: {
                  code: strongest.code,
                  name: strongest.name,
                  returnPct: strongest.returnPct,
                  rank: strongest.rank,
                },
                weakestSector: {
                  code: weakest.code,
                  name: weakest.name,
                  returnPct: weakest.returnPct,
                  rank: weakest.rank,
                },
                ranking: results.map((r) => ({
                  rank: r.rank,
                  code: r.code,
                  name: r.name,
                  returnPct: r.returnPct,
                  annualizedReturnPct: r.annualizedReturnPct,
                  volatilityPct: r.volatilityPct,
                  maxDrawdownPct: r.maxDrawdownPct,
                  startPrice: r.startPrice,
                  endPrice: r.endPrice,
                  days: r.days,
                })),
                source: "Yahoo Finance (BIST sektör endeksleri .IS) + yerel hesaplama",
                dataNote:
                    "Sektör endeksleri 15 dakika gecikmeli olabilir; günlük kapanış bazlı getiri hesaplanır. Yatırım tavsiyesi değildir.",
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
