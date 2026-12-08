import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { errorResponse } from "../utils/fetchWithRetry.js";
import { fetchOhlc } from "../utils/yahoo.js";
import { correlation, priceToReturns, alignByDate, round } from "../utils/financeMath.js";

/**
 * N varlık arası korelasyon ısı haritası: fiyat serilerini indirir,
 * günlük getirilerden Pearson korelasyon matrisini hesaplar ve
 * metin tabanlı bir ısı haritası özeti döndürür. Çeşitlendirme analizi için kritik.
 */
export function registerGetCorrelationHeatmap(server: McpServer) {
  server.tool(
    "get_correlation_heatmap",
    "Birden fazla varlık (hisse, endeks, kripto, emtia) arasındaki fiyat korelasyon matrisini hesaplar ve ısı haritası olarak döndürür. Çeşitlendirme / portföy bağımlılık analizi için kritik. Örn: THYAO, GARAN, ASELS, TUPRS, XU100.IS, GOLD arası korelasyon.",
    {
      symbols: z
        .array(z.string().min(1))
        .min(2)
        .max(15)
        .describe(
          "Korelasyon hesaplanacak semboller (örn. ['THYAO.IS','GARAN.IS','ASELS.IS','XU100.IS','GOLD','BTC-USD'])"
        ),
      period: z
        .enum(["1mo", "3mo", "6mo", "1y", "2y", "5y"])
        .default("1y")
        .describe("Korelasyonun hesaplanacağı tarih aralığı"),
      interval: z
        .enum(["1d", "1wk", "1mo"])
        .default("1d")
        .describe("Getiri periyodu: günlük, haftalık veya aylık"),
      minCorrAbs: z
        .number()
        .min(0)
        .max(1)
        .default(0.3)
        .describe("İsı haritasında vurgulanacak minimum mutlak korelasyon eşiği (0-1)"),
    },
    { readOnlyHint: true, openWorldHint: true },
    async ({ symbols, period, interval, minCorrAbs }) => {
      const tickers = [...new Set(symbols.map((s) => s.trim().toUpperCase()))];
      const n = tickers.length;
      if (n < 2) return errorResponse("En az 2 farklı simbol girin.");

      // 1) Tüm sembolleri paralel olarak indir.
      const results = await Promise.allSettled(
        tickers.map((t) => fetchOhlc(t, { period, interval }))
      );

      const seriesByTicker = new Map<string, { date: string; close: number }[]>();
      const failed: string[] = [];

      for (let i = 0; i < tickers.length; i++) {
        const r = results[i]!;
        if (r.status === "rejected") {
          failed.push(tickers[i]!);
          continue;
        }
        const rows = r.value.rows
          .filter((row) => row.close !== null && row.close > 0)
          .map((row) => ({ date: row.date.slice(0, 10), close: row.close as number }));
        if (rows.length < 10) {
          failed.push(tickers[i]!);
          continue;
        }
        seriesByTicker.set(tickers[i]!, rows);
      }

      const validTickers = [...seriesByTicker.keys()];
      if (validTickers.length < 2) {
        return errorResponse(
          `Yeterli veri yok. Başarısız/verisiz: ${failed.join(", ")}`
        );
      }

      // 2) Korelasyon matrisi: [i][j] = corr(i, j).
      const matrix: number[][] = [];
      for (let i = 0; i < validTickers.length; i++) {
        const row: number[] = [];
        const ti = validTickers[i]!;
        const seriesI = seriesByTicker.get(ti)!;

        for (let j = 0; j < validTickers.length; j++) {
          if (i === j) {
            row.push(1);
            continue;
          }
          const tj = validTickers[j]!;
          const seriesJ = seriesByTicker.get(tj)!;

          // İki seriyi ortak tarihlere göre eşitle ve getiriye çevir.
          const { xs, ys } = alignByDate(seriesI, seriesJ);
          if (xs.length < 5) {
            row.push(0);
            continue;
          }
          const rI = priceToReturns(xs);
          const rJ = priceToReturns(ys);
          row.push(correlation(rI, rJ));
        }
        matrix.push(row);
      }

      // 3) En yüksek / en düşük korelasyon çiftleri (diyagonal hariç).
      const pairs: Array<{ a: string; b: string; corr: number; abs: number }> = [];
      for (let i = 0; i < validTickers.length; i++) {
        for (let j = i + 1; j < validTickers.length; j++) {
          const c = matrix[i]![j]!;
          pairs.push({ a: validTickers[i]!, b: validTickers[j]!, corr: c, abs: Math.abs(c) });
        }
      }
      pairs.sort((x, y) => y.abs - x.abs);
      const topPositive = pairs
        .filter((p) => p.corr > 0)
        .slice(0, 5)
        .map((p) => ({ pair: `${p.a} ↔ ${p.b}`, corr: round(p.corr, 3) }));
      const topNegative = pairs
        .filter((p) => p.corr < 0)
        .slice(0, 5)
        .map((p) => ({ pair: `${p.a} ↔ ${p.b}`, corr: round(p.corr, 3) }));

      // 4) Metin tabanlı ısı haritası özeti.
      const heatmapLines: string[] = [];
      const header = ["symbol", ...validTickers.map((t) => t.padEnd(10))];
      heatmapLines.push(header.join(" | "));
      heatmapLines.push("-".repeat(header.join(" | ").length));
      for (let i = 0; i < validTickers.length; i++) {
        const cells = validTickers.map((_, j) =>
          i === j
            ? " 1.000 "
            : matrix[i]![j]! !== null
              ? matrix[i]![j]!.toFixed(3).padStart(7)
            : "    n/a "
        );
        heatmapLines.push(`${validTickers[i]!.padEnd(7)}| ${cells.join(" | ")}`);
      }

      // 5) Çeşitlendirme önerisi: düşük korelasyonlu çiftler.
      const lowCorrPairs = pairs
        .filter((p) => p.abs < minCorrAbs)
        .slice(0, 8)
        .map((p) => ({
          pair: `${p.a} ↔ ${p.b}`,
          corr: round(p.corr, 3),
          note: "Düşük korelasyon — çeşitlendirme faydalı olabilir",
        }));

      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(
              {
                symbolCount: validTickers.length,
                period,
                interval,
                minCorrAbs,
                failedOrInsufficient: failed,
                matrix: matrix.map((row, i) => ({
                  symbol: validTickers[i]!,
                  correlations: row.map((v, j) => ({
                    symbol: validTickers[j]!,
                    corr: round(v, 3),
                  })),
                })),
                strongestPositive: topPositive,
                strongestNegative: topNegative,
                lowCorrelationPairs: lowCorrPairs,
                heatmap: heatmapLines.join("\n"),
                source: "Yahoo Finance OHLC + yerel Pearson korelasyon hesaplaması",
                dataNote:
                  "Korelasyon geçmiş verilere dayanır; zamanla değişebilir. Düşük/negatif korelasyonlu varlıklar portföyde çeşitlendirme sağlayabilir. Yatırım tavsiyesi değildir.",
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
