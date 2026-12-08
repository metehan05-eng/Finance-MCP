import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { errorResponse } from "../utils/fetchWithRetry.js";
import { fetchOhlc } from "../utils/yahoo.js";
import {
  priceToReturns,
  annualizedReturn,
  annualizedVolatility,
  stdev,
  covariance,
  correlation,
  round,
} from "../utils/financeMath.js";

const TRADING_DAYS = 252;

/** Basit simplex projeksiyon: w >= 0, sum(w) = 1. */
function projectToSimplex(w: number[]): number[] {
  const n = w.length;
  if (n === 0) return [];
  const u = [...w].sort((a, b) => b - a);
  let cssv = 0;
  let rho = 0;
  for (let i = 0; i < n; i++) {
    cssv += u[i];
    if (u[i] * (i + 1) > cssv - 1) rho = i + 1;
  }
  const theta = (cssv - 1) / rho;
  return w.map((v) => Math.max(v - theta, 0));
}

/**
 * Portföy optimizasyonu (Modern Portföy Teorisi):
 * - Maksimum Sharpe oranı veya minimum varyans için en iyi ağırlıkları bulur.
 * - Geçmiş fiyatlardan getiri ve kovaryans matrisi hesaplar.
 * - Projeksiyonel gradyan ile negatif kısıtlı (long-only) optimizasyon yapar.
 */
export function registerOptimizePortfolio(server: McpServer) {
  server.tool(
    "optimize_portfolio",
    "Bir hisse portföyü için Modern Portföy Teorisi (MPT) ile optimal ağırlıkları hesaplar: maksimum Sharpe oranı veya minimum varyans. Geçmiş getiri ve kovaryans temelinde risk-Getiri dengesi kurar. Örn: THYAO, GARAN, ASELS, TUPRS portföyünü optimize et.",
    {
      symbols: z
        .array(z.string().min(1))
        .min(2)
        .max(20)
        .describe("Optimize edilecek semboller (örn. ['THYAO.IS','GARAN.IS','ASELS.IS'])"),
      objective: z
        .enum(["max_sharpe", "min_variance"])
        .default("max_sharpe")
        .describe("Optimizasyon hedefi: max_sharpe = en iyi risk/getiri oranı, min_variance = en düşük risk"),
      riskFreeRatePct: z
        .number()
        .min(0)
        .max(100)
        .default(40)
        .describe("Yıllık risksiz getiri (%, Türkçe ortam için varsayılan %40)"),
      period: z
        .enum(["1y", "2y", "5y"])
        .default("1y")
        .describe("Geçmiş veri dönemi"),
      maxWeightPct: z
        .number()
        .min(5)
        .max(100)
        .default(50)
        .describe("Tek varlık için maksimum ağırlık (%) — konsantrasyonu sınırlar"),
      minWeightPct: z
        .number()
        .min(0)
        .max(50)
        .default(0)
        .describe("Tek varlık için minimum ağırlık (%)"),
    },
    { readOnlyHint: true, openWorldHint: true },
    async ({ symbols, objective, riskFreeRatePct, period, maxWeightPct, minWeightPct }) => {
      const tickers = [...new Set(symbols.map((s) => s.trim().toUpperCase()))];
      const n = tickers.length;
      if (n < 2) return errorResponse("En az 2 farklı simbol girin.");

      // 1) Geçmiş OHLC verilerini çek.
      const closesBySymbol = new Map<string, Map<string, number>>();
      const failed: string[] = [];
      for (const t of tickers) {
        try {
          const chart = await fetchOhlc(t, { period, interval: "1d" });
          const closes = new Map<string, number>();
          for (const row of chart.rows) {
            if (row.close !== null && row.close > 0) closes.set(row.date, row.close);
          }
          if (closes.size < 30) {
            failed.push(t);
            continue;
          }
          closesBySymbol.set(t, closes);
        } catch {
          failed.push(t);
        }
      }

      const validTickers = [...closesBySymbol.keys()];
      if (validTickers.length < 2) {
        return errorResponse(
          `Yeterli geçmiş veri yok. Başarısız: ${failed.join(", ")}`
        );
      }

      // 2) Ortak tarihleri bul ve fiyat matrisini oluştur (validTickers x dates).
      const dateSets = validTickers.map((t) =>
        new Set([...closesBySymbol.get(t)!.keys()])
      );
      const commonDates: string[] = [];
      for (const d of dateSets[0]!) {
        if (dateSets.slice(1).every((s) => s.has(d))) commonDates.push(d);
      }
      commonDates.sort();

      if (commonDates.length < 30) {
        return errorResponse("Ortak geçmiş veri yeterli değil (en az 30 ortak gün gerekli).");
      }

      // 3) Fiyat matrisi: [ticker][dateIndex] = close.
      const prices: number[][] = validTickers.map((t) =>
        commonDates.map((d) => closesBySymbol.get(t)!.get(d)!)
      );

      // 4) Günlük getiri matrisi: [ticker][returnIndex].
      const returns: number[][] = prices.map((p) => priceToReturns(p));

      // 5) Yıllıklandırılmış beklenmiş getiri ve kovaryans.
      const meanReturns = returns.map((r) => annualizedReturn(r, TRADING_DAYS));
      const cov: number[][] = [];
      for (let i = 0; i < validTickers.length; i++) {
        const row: number[] = [];
        for (let j = 0; j < validTickers.length; j++) {
          row.push(covariance(returns[i], returns[j]) * TRADING_DAYS);
        }
        cov.push(row);
      }

      const rf = riskFreeRatePct / 100;
      const maxWeight = maxWeightPct / 100;
      const minWeight = minWeightPct / 100;

      // 6) Optimizasyon: projeksiyonel gradyan.
      let w = new Array(n).fill(1 / n); // eşit ağırlıkla başla

      const portfolioReturn = (weights: number[]): number =>
        weights.reduce((sum, wi, i) => sum + wi * meanReturns[i]!, 0);

      const portfolioVariance = (weights: number[]): number => {
        let v = 0;
        for (let i = 0; i < n; i++)
          for (let j = 0; j < n; j++)
            v += weights[i]! * weights[j]! * cov[i]![j]!;
        return v;
      };

      const portfolioVol = (weights: number[]): number => Math.sqrt(portfolioVariance(weights));

      const sharpe = (weights: number[]): number => {
        const r = portfolioReturn(weights);
        const v = portfolioVol(weights);
        return v > 0 ? (r - rf) / v : 0;
      };

      // Gradyan hesaplama.
      const gradReturn = meanReturns; // dR/dw = mu
      const gradVol = (weights: number[]): number[] => {
        const v = portfolioVol(weights);
        if (v === 0) return new Array(n).fill(0);
        const out: number[] = [];
        for (let i = 0; i < n; i++) {
          let g = 0;
          for (let j = 0; j < n; j++) g += cov[i]![j]! * weights[j]!;
          out.push(g / v);
        }
        return out;
      };

      const gradSharpe = (weights: number[]): number[] => {
        const r = portfolioReturn(weights);
        const v = portfolioVol(weights);
        if (v === 0) return new Array(n).fill(0);
        const gVol = gradVol(weights);
        const s = (r - rf) / v;
        return gradReturn.map((mu, i) => (mu - s * gVol[i]!) / v);
      };

      let lr = 0.1;
      const iterations = objective === "max_sharpe" ? 500 : 300;

      for (let it = 0; it < iterations; it++) {
        const grad =
          objective === "max_sharpe" ? gradSharpe(w) : gradVol(w).map((g) => -g); // min variance = descent on variance

        const newW = w.map((wi, i) => wi + lr * grad[i]!);
        const projected = projectToSimplex(newW);

        // Kapsama kısıtı: minWeight ve maxWeight.
        const capped = projected.map((wi) =>
          Math.min(Math.max(wi, minWeight), maxWeight)
        );
        // Yeniden normalize et (capped sonrası toplam 1 olmadıysa).
        const sum = capped.reduce((a, b) => a + b, 0);
        w = sum > 0 ? capped.map((v) => v / sum) : new Array(n).fill(1 / n);

        // Öğrenme oranını azalt.
        lr *= 0.995;
      }

      // 7) Sonuç metrikleri.
      const finalReturn = portfolioReturn(w);
      const finalVol = portfolioVol(w);
      const finalSharpe = finalVol > 0 ? (finalReturn - rf) / finalVol : 0;

      // Bireysel metrikler.
      const individual = validTickers.map((t, i) => ({
        symbol: t,
        weight: round(w[i]!, 4),
        weightPct: round(w[i]! * 100, 2),
        annualReturnPct: round(meanReturns[i]! * 100, 2),
        annualVolatilityPct: round(
          annualizedVolatility(returns[i]!, TRADING_DAYS) * 100,
          2
        ),
      }));

      // Korelasyon matrisi (kısa özet).
      const corrMatrix: number[][] = [];
      for (let i = 0; i < n; i++) {
        const row: number[] = [];
        for (let j = 0; j < n; j++) {
          const ci = stdev(returns[i]!);
          const cj = stdev(returns[j]!);
          row.push(ci === 0 || cj === 0 ? 0 : correlation(returns[i]!, returns[j]!));
        }
        corrMatrix.push(row);
      }

      // Dağılım özeti.
      const topWeights = individual
        .slice()
        .sort((a, b) => (b.weightPct ?? 0) - (a.weightPct ?? 0))
        .slice(0, 5);

      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(
              {
                objective,
                riskFreeRatePct,
                period,
                assetCount: validTickers.length,
                dataPoints: commonDates.length,
                startDate: commonDates[0]!,
                endDate: commonDates[commonDates.length - 1]!,
                optimalWeights: individual,
                portfolio: {
                  expectedAnnualReturnPct: round(finalReturn * 100, 2),
                  annualVolatilityPct: round(finalVol * 100, 2),
                  sharpeRatio: round(finalSharpe, 4),
                  excessReturnPct: round((finalReturn - rf) * 100, 2),
                },
                topAllocations: topWeights,
                correlationMatrix: corrMatrix.map((row, i) => ({
                  symbol: validTickers[i]!,
                  correlations: row.map((v, j) => ({ symbol: validTickers[j]!, corr: round(v, 3) })),
                })),
                excludedOrFailed: failed,
                constraints: {
                  minWeightPct: round(minWeight * 100, 2),
                  maxWeightPct: round(maxWeight * 100, 2),
                },
                source: "Yahoo Finance OHLC + yerel MPT optimizasyonu",
                dataNote:
                    "Geçmiş getiri geleceği garantilemez. Optimizasyon long-only (sadece alım) ve kısıtlı ağırlıklarla yapılır. Yatırım tavsiyesi değildir.",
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
