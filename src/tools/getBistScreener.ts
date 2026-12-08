import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { errorResponse } from "../utils/fetchWithRetry.js";
import { fetchQuotes, fetchQuote, fetchQuoteSummary } from "../utils/yahoo.js";
import { round } from "../utils/financeMath.js";

/** Likit BIST varsayılan evreni (BIST 30 + likit wider). */
const BIST_DEFAULT_UNIVERSE = [
  "THYAO", "GARAN", "ASELS", "BIMAS", "TUPRS", "SISE", "KCHOL", "SAHOL",
  "FROTO", "TCELL", "TOASO", "MGROS", "ARCLK", "KOZAA", "EREGL", "AKBANK",
  "ISCTR", "YKBNK", "HALKB", "VAKBN", "PGSUS", "TATEN", "DOHOL", "EKGYO",
  "CCOLA", "ODAS", "ASTOR", "ENKAI", "BRYSO", "BUCIM", "ODAS", "KONYA",
];

export interface ScreenerQuote {
  symbol: string;
  name: string | null;
  price: number | null;
  changePct: number | null;
  marketCap: number | null;
  fiftyTwoWeekHigh: number | null;
  fiftyTwoWeekLow: number | null;
  pe: number | null;
  roe: number | null;
  dividendYield: number | null;
  distanceFrom52wHighPct: number | null;
  volume: number | null;
}

const num = (v: any): number | null => (v == null || !Number.isFinite(v) ? null : v);

/** Yahoo quoteSummary'dan P/E, ROE, temettü verimi çeker. */
async function fetchFundamentals(symbol: string): Promise<{ pe: number | null; roe: number | null; dividendYield: number | null }> {
  try {
    const result: any = await fetchQuoteSummary(symbol, [
      "defaultKeyStatistics",
      "financialData",
      "summaryDetail",
    ]);
    const k = result?.defaultKeyStatistics ?? {};
    const fd = result?.financialData ?? {};
    const sd = result?.summaryDetail ?? {};
    return {
      pe: num(k.trailingPE) ?? num(fd.forwardPE) ?? null,
      roe: num(fd.returnOnEquity) ?? null,
      dividendYield: num(sd.dividendYield) ?? null,
    };
  } catch {
    return { pe: null, roe: null, dividendYield: null };
  }
}

/**
 * BIST hisse tarayıcı: fiyat, temel göstergeler ve teknik filtreler ile
 * uygun hisseleri bulur, sıralar ve puanlar.
 */
export function registerGetBistScreener(server: McpServer) {
  server.tool(
    "get_bist_screener",
    "BIST'te likit hisseleri fiyat değişimi, F/K, ROE, temettü verimi, piyasa değeri ve 52 hafta yükseğe uzaklık gibi kriterlere göre tarar, puanlar ve sıralar. Örn: F/K'sı 10'ın altında, ROE'sı %15'in üstünde hisseler.",
    {
      symbols: z
        .array(z.string().min(1))
        .max(80)
        .optional()
        .describe(
          "Tarayacak BIST sembolleri (örn. ['THYAO','GARAN']). Verilmezse varsayılan likit BIST evreni (~30 hisse) kullanılır."
        ),
      minChangePct: z.number().optional().describe("Minimum günlük değişim (%)"),
      maxChangePct: z.number().optional().describe("Maksimum günlük değişim (%)"),
      minPe: z.number().min(0).optional().describe("Minimum F/K oranı"),
      maxPe: z.number().min(0).optional().describe("Maksimum F/K oranı"),
      minRoe: z.number().optional().describe("Minimum ROE (%)"),
      minDividendYield: z.number().min(0).optional().describe("Minimum temettü verimi (%)"),
      minMarketCap: z.number().min(0).optional().describe("Minimum piyasa değeri (TRY)"),
      maxDistanceFrom52wHigh: z
        .number()
        .min(0)
        .max(100)
        .optional()
        .describe("Maksimum 52 hafta yükseğe uzaklık (%) — düşük değer = zirveye yakın"),
      includeFundamentals: z
        .boolean()
        .default(true)
        .describe("F/K, ROE ve temettü verimi getirilsin mi? (daha yavaş, daha kapsamlı)"),
      sortBy: z
        .enum(["change", "pe", "roe", "dividendYield", "score", "marketCap"])
        .default("score")
        .describe("Sıralama kriteri"),
      limit: z.number().min(1).max(50).default(20).describe("Maksimum sonuç sayısı"),
    },
    { readOnlyHint: true, openWorldHint: true },
    async ({
      symbols,
      minChangePct,
      maxChangePct,
      minPe,
      maxPe,
      minRoe,
      minDividendYield,
      minMarketCap,
      maxDistanceFrom52wHigh,
      includeFundamentals,
      sortBy,
      limit,
    }) => {
      const universe = (symbols ?? BIST_DEFAULT_UNIVERSE).map((s) =>
        s.trim().toUpperCase().replace(/\.IS$/i, "")
      );
      const yahooSymbols = universe.map((s) => `${s}.IS`);

      try {
        // 1) Anlık kotasyonları toplu al (chunk'lar halinde).
        const quotes: any[] = [];
        const CHUNK = 12;
        for (let i = 0; i < yahooSymbols.length; i += CHUNK) {
          const chunk = yahooSymbols.slice(i, i + CHUNK);
          const res = await fetchQuotes(chunk);
          quotes.push(...res);
        }

        // 2) Temel nesneleri hazırla.
        const rows: ScreenerQuote[] = [];
        for (const q of quotes) {
          if (!q || !q.symbol) continue;
          const sym = q.symbol.toUpperCase().replace(/\.IS$/i, "");
          const price = num(q.regularMarketPrice);
          const changePct = num(q.regularMarketChangePercent);
          const marketCap = num(q.marketCap);
          const high52 = num(q.fiftyTwoWeekHigh);
          const low52 = num(q.fiftyTwoWeekLow);
          const volume = num(q.regularMarketVolume);

          const distFromHigh =
            price !== null && high52 !== null && high52 > 0
              ? round(((price - high52) / high52) * 100, 2)
              : null;

          rows.push({
            symbol: sym,
            name: q.longName ?? q.shortName ?? null,
            price,
            changePct,
            marketCap,
            fiftyTwoWeekHigh: high52,
            fiftyTwoWeekLow: low52,
            pe: null,
            roe: null,
            dividendYield: null,
            distanceFrom52wHighPct: distFromHigh,
            volume,
          });
        }

        // Temel fiyat/teknik filtreler.
        let filtered = rows.filter((r) => {
          if (r.price === null) return false;
          if (minChangePct !== null && minChangePct !== undefined && r.changePct !== null && r.changePct < minChangePct) return false;
          if (maxChangePct !== null && maxChangePct !== undefined && r.changePct !== null && r.changePct > maxChangePct) return false;
          if (minMarketCap !== null && minMarketCap !== undefined && r.marketCap !== null && r.marketCap < minMarketCap) return false;
          if (
            maxDistanceFrom52wHigh !== null &&
            maxDistanceFrom52wHigh !== undefined &&
            r.distanceFrom52wHighPct !== null &&
            r.distanceFrom52wHighPct < -maxDistanceFrom52wHigh
          ) {
            return false;
          }
          return true;
        });

        // 3) İstenirse temel göstergeleri çek ve filtrele.
        if (includeFundamentals && (minPe !== undefined || maxPe !== undefined || minRoe !== undefined || minDividendYield !== undefined)) {
          const withFundamentals: ScreenerQuote[] = [];
          for (const r of filtered) {
            const f = await fetchFundamentals(`${r.symbol}.IS`);
            const pePct = f.pe !== null ? f.pe * 100 : null;
            const roePct = f.roe !== null ? f.roe * 100 : null;
            const divPct = f.dividendYield !== null ? f.dividendYield * 100 : null;

            if (minPe !== undefined && pePct !== null && pePct < minPe) continue;
            if (maxPe !== undefined && pePct !== null && pePct > maxPe) continue;
            if (minRoe !== undefined && roePct !== null && roePct < minRoe) continue;
            if (minDividendYield !== undefined && divPct !== null && divPct < minDividendYield) continue;

            withFundamentals.push({ ...r, pe: f.pe, roe: f.roe, dividendYield: f.dividendYield });
          }
          filtered = withFundamentals;
        }

        // 4) Skor hesapla (0-100): değişim, F/K (düşük iyidir), ROE, temettü, zirveye yakınlık.
        const scored = filtered.map((r) => {
          let score = 50;
          if (r.changePct !== null) score += Math.min(Math.max(r.changePct * 2, -20), 20);
          if (r.roe !== null) score += Math.min(Math.max((r.roe * 100 - 10) / 2, -15), 15);
          if (r.dividendYield !== null) score += Math.min(Math.max(r.dividendYield * 100 * 3, -10), 10);
          if (r.distanceFrom52wHighPct !== null) {
            // Zirveye ne kadar yakınsa o kadar fazla puan (max -10' = %10 aşağıda)
            score += Math.min(Math.max((-r.distanceFrom52wHighPct) / 2, -10), 10);
          }
          return { ...r, score: round(Math.min(Math.max(score, 0), 100), 1) };
        });

        // 5) Sırala.
        scored.sort((a, b) => {
          const va = sortBy === "score" ? a.score : sortBy === "change" ? a.changePct : sortBy === "pe" ? a.pe : sortBy === "roe" ? a.roe : sortBy === "dividendYield" ? a.dividendYield : a.marketCap;
          const vb = sortBy === "score" ? b.score : sortBy === "change" ? b.changePct : sortBy === "pe" ? b.pe : sortBy === "roe" ? b.roe : sortBy === "dividendYield" ? b.dividendYield : b.marketCap;
          // PE için düşük iyi, diğerleri yüksek iyi.
          if (sortBy === "pe") {
            if (va === null && vb === null) return 0;
            if (va === null) return 1;
            if (vb === null) return -1;
            return va - vb;
          }
          if (va === null && vb === null) return 0;
          if (va === null) return 1;
          if (vb === null) return -1;
          return vb - va;
        });

        const top = scored.slice(0, limit);

        return {
          content: [
            {
              type: "text",
              text: JSON.stringify(
                {
                  universeSize: universe.length,
                  quoted: rows.length,
                  filtered: filtered.length,
                  returned: top.length,
                  sortBy,
                  filtersApplied: {
                    minChangePct,
                    maxChangePct,
                    minPe,
                    maxPe,
                    minRoe,
                    minDividendYield,
                    minMarketCap,
                    maxDistanceFrom52wHigh,
                    includeFundamentals,
                  },
                  results: top.map((r) => ({
                    symbol: r.symbol,
                    name: r.name,
                    price: r.price,
                    changePct: r.changePct,
                    pe: r.pe,
                    roePct: r.roe !== null ? round(r.roe * 100, 2) : null,
                    dividendYieldPct: r.dividendYield !== null ? round(r.dividendYield * 100, 2) : null,
                    marketCap: r.marketCap,
                    distanceFrom52wHighPct: r.distanceFrom52wHighPct,
                    volume: r.volume,
                    score: r.score,
                  })),
                  source: "Yahoo Finance (BIST .IS) + yerel hesaplama",
                  dataNote:
                    "Veriler 15 dakika gecikmeli olabilir; F/K, ROE ve temettü verimi quoteSummary üzerinden teker teker çekildiği için uzun süre alabilir. Yatırım tavsiyesi değildir.",
                },
                null,
                2
              ),
            },
          ],
        };
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        return errorResponse(`BIST tarayıcı hatası: ${msg}`);
      }
    }
  );
}
