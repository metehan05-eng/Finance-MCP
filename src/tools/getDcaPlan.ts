import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { errorResponse } from "../utils/fetchWithRetry.js";
import { tryBoth, type ChartResult, type OhlcRow } from "../utils/yahoo.js";
import { maxDrawdown, round } from "../utils/financeMath.js";

export type DcaFrequency = "weekly" | "biweekly" | "monthly";

export interface DcaPurchase {
  date: string;
  price: number;
  units: number;
  invested: number;
}

export interface DcaYear {
  year: string;
  invested: number;
  purchases: number;
  endValue: number;
  profit: number;
  profitPct: number | null;
}

export interface DcaPlan {
  purchases: DcaPurchase[];
  totalInvested: number;
  units: number;
  avgCost: number;
  finalPrice: number;
  finalValue: number;
  profit: number;
  profitPct: number;
  irr: number | null;
  maxDrawdownPct: number;
  firstBuyDate: string;
  lastBuyDate: string;
  yearly: DcaYear[];
}

const MS_PER_YEAR = 365.25 * 86_400_000;

function addMonths(date: Date, n: number): Date {
  const d = new Date(date);
  const day = d.getDate();
  d.setDate(1);
  d.setMonth(d.getMonth() + n);
  const lastDay = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate();
  d.setDate(Math.min(day, lastDay));
  return d;
}

/** Başlangıçtan bitişe kadar alım tarihlerini üretir (ay sonu taşmaları kırpılır). */
export function buildSchedule(start: Date, end: Date, frequency: DcaFrequency): Date[] {
  const dates: Date[] = [];
  for (let i = 0; ; i++) {
    const d =
      frequency === "weekly"
        ? new Date(start.getTime() + i * 7 * 86_400_000)
        : frequency === "biweekly"
          ? new Date(start.getTime() + i * 14 * 86_400_000)
          : addMonths(start, i);
    if (d.getTime() > end.getTime()) break;
    dates.push(d);
    if (dates.length > 10_000) break;
  }
  return dates;
}

/** Tarihli nakit akışlarından yıllık IRR'yi ikiye bölme ile çözer. */
export function computeIrr(flows: Array<{ date: string; amount: number }>): number | null {
  if (flows.length < 2) return null;
  const t0 = new Date(flows[0]!.date).getTime();
  const npv = (r: number) =>
    flows.reduce((sum, f) => {
      const years = (new Date(f.date).getTime() - t0) / MS_PER_YEAR;
      return sum + f.amount / Math.pow(1 + r, years);
    }, 0);

  let lo = -0.9999;
  let hi = 10;
  let fLo = npv(lo);
  let fHi = npv(hi);

  // Aralığın dışında kalabilir (kısa vadede yüksek yıllık IRR); işaret değişimi
  // olana kadar hi'yi yukarı, lo'yu aşağı doğru genişlet.
  let expanded = 0;
  while ((!Number.isFinite(fLo) || !Number.isFinite(fHi) || fLo * fHi > 0) && expanded < 25) {
    if (fLo > 0 && fHi > 0) {
      hi = hi * 2 + 1; // 10 → 21 → 43 → 87 → 175 → …
      fHi = npv(hi);
    } else if (fLo < 0 && fHi < 0) {
      lo = -0.9999 + (lo + 0.9999) * 0.5; // -1'e doğru yaklaş
      fLo = npv(lo);
    } else {
      break;
    }
    expanded++;
  }
  if (!Number.isFinite(fLo) || !Number.isFinite(fHi) || fLo * fHi > 0) return null;

  for (let i = 0; i < 200; i++) {
    const mid = (lo + hi) / 2;
    const fMid = npv(mid);
    if (Math.abs(fMid) < 1e-9) return mid;
    if (fLo * fMid <= 0) {
      hi = mid;
      fHi = fMid;
    } else {
      lo = mid;
      fLo = fMid;
    }
  }
  return (lo + hi) / 2;
}

/**
 * Düzenli alım (DCA) planını fiyat serisi üzerinde simüle eder.
 * Ağ erişimi yoktur; saf hesaplama.
 */
export function computeDcaPlan(
  rows: OhlcRow[],
  amount: number,
  frequency: DcaFrequency
): DcaPlan | null {
  const bars = rows
    .filter(
      (r): r is OhlcRow & { close: number } =>
        typeof r.date === "string" && typeof r.close === "number" && r.close > 0
    )
    .sort((a, b) => a.date.localeCompare(b.date));
  if (bars.length < 2 || !(amount > 0)) return null;

  const schedule = buildSchedule(new Date(bars[0]!.date), new Date(bars[bars.length - 1]!.date), frequency);
  if (schedule.length === 0) return null;

  let units = 0;
  let invested = 0;
  let scheduleIndex = 0;
  const purchases: DcaPurchase[] = [];
  const cashFlows: Array<{ date: string; amount: number }> = [];
  const valueSeries: number[] = [];
  const yearly = new Map<string, { invested: number; purchases: number; endValue: number }>();

  for (const bar of bars) {
    const barTime = new Date(bar.date).getTime();
    while (
      scheduleIndex < schedule.length &&
      schedule[scheduleIndex]!.getTime() <= barTime
    ) {
      const buyUnits = amount / bar.close;
      units += buyUnits;
      invested += amount;
      purchases.push({ date: bar.date, price: bar.close, units: buyUnits, invested: amount });
      cashFlows.push({ date: bar.date, amount: -amount });
      scheduleIndex += 1;
    }

    if (units > 0) valueSeries.push(units * bar.close);

    const year = bar.date.slice(0, 4);
    const entry = yearly.get(year) ?? { invested: 0, purchases: 0, endValue: 0 };
    entry.endValue = units * bar.close;
    yearly.set(year, entry);
  }

  for (const p of purchases) {
    const year = p.date.slice(0, 4);
    const entry = yearly.get(year)!;
    entry.invested += p.invested;
    entry.purchases += 1;
  }

  if (purchases.length === 0) return null;

  const lastBar = bars[bars.length - 1]!;
  const finalValue = units * lastBar.close;
  const profit = finalValue - invested;
  const dd = maxDrawdown(valueSeries);
  const irr = computeIrr([...cashFlows, { date: lastBar.date, amount: finalValue }]);

  const yearlyOut: DcaYear[] = [...yearly.entries()]
    .filter(([, e]) => e.purchases > 0)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([year, e]) => ({
      year,
      invested: round(e.invested) as number,
      purchases: e.purchases,
      endValue: round(e.endValue) as number,
      profit: round(e.endValue - e.invested) as number,
      profitPct: e.invested > 0 ? round((e.endValue / e.invested - 1) * 100) : null,
    }));

  return {
    purchases,
    totalInvested: round(invested) as number,
    units: round(units, 4) as number,
    avgCost: round(invested / units, 4) as number,
    finalPrice: round(lastBar.close, 4) as number,
    finalValue: round(finalValue) as number,
    profit: round(profit) as number,
    profitPct: round((finalValue / invested - 1) * 100) as number,
    irr: irr === null ? null : round(irr * 100, 2),
    maxDrawdownPct: round(dd.maxDrawdown * 100) as number,
    firstBuyDate: purchases[0]!.date,
    lastBuyDate: purchases[purchases.length - 1]!.date,
    yearly: yearlyOut,
  };
}

export const PERIOD_CONFIG: Record<string, { days: number | null; yahoo: string }> = {
  "1y": { days: 365, yahoo: "1y" },
  "3y": { days: 1095, yahoo: "5y" },
  "5y": { days: 1825, yahoo: "5y" },
  max: { days: null, yahoo: "max" },
};

/** Test edilebilirlik için dış bağımlılıklar; varsayılanlar gerçek kaynaklardır. */
export interface DcaPlanDeps {
  fetchChart: (symbol: string, period: string, startDate?: string) => Promise<ChartResult>;
}

export const DEFAULT_DCA_PLAN_DEPS: DcaPlanDeps = {
  fetchChart: (symbol, period, startDate) => tryBoth(symbol, period, "1d", startDate),
};

/**
 * Bir hisse/döviz için düzenli alım (DCA) simülasyonu: toplam yatırım, güncel
 * değer, kâr, IRR, ortalama maliyet ve portföy maksimum düşüşü.
 */
export function registerGetDcaPlan(
  server: McpServer,
  deps: DcaPlanDeps = DEFAULT_DCA_PLAN_DEPS
) {
  server.tool(
    "get_dca_plan",
    "Bir hisse veya döviz için düzenli alım (DCA) simülasyonu yapar: toplam yatırım, güncel değer, kâr, IRR, ortalama maliyet ve maksimum düşüş. Örn: THYAO'ya ayda 1000 TL 3 yıl.",
    {
      symbol: z.string().min(1).describe("Sembol (örn. THYAO, AAPL, USD/TRY)"),
      amount: z
        .number()
        .min(1)
        .max(100_000_000)
        .default(1000)
        .describe("Her alımda yatırılacak tutar (varsayılan 1000)"),
      frequency: z
        .enum(["weekly", "biweekly", "monthly"])
        .default("monthly")
        .describe("Alım sıklığı: haftalık, iki haftada bir veya aylık"),
      period: z
        .enum(["1y", "3y", "5y", "max"])
        .default("3y")
        .describe("Simülasyon dönemi"),
    },
    { readOnlyHint: true, openWorldHint: true },
    async ({ symbol, amount, frequency, period }) => {
      const config = PERIOD_CONFIG[period]!;
      const startDate =
        config.days === null
          ? undefined
          : new Date(Date.now() - config.days * 86_400_000).toISOString().slice(0, 10);

      try {
        const chart = await deps.fetchChart(symbol, config.yahoo, startDate);
        const plan = computeDcaPlan(chart.rows, amount, frequency);
        if (!plan) {
          return errorResponse(
            `'${symbol}' için yeterli fiyat verisi yok veya alım planı oluşturulamadı.`
          );
        }

        return {
          content: [
            {
              type: "text",
              text: JSON.stringify(
                {
                  symbol: chart.symbol ?? symbol,
                  currency: chart.currency,
                  exchange: chart.exchange,
                  period,
                  frequency,
                  amountPerBuy: amount,
                  purchases: plan.purchases.length,
                  firstBuyDate: plan.firstBuyDate,
                  lastBuyDate: plan.lastBuyDate,
                  totalInvested: plan.totalInvested,
                  units: plan.units,
                  avgCost: plan.avgCost,
                  finalPrice: plan.finalPrice,
                  finalValue: plan.finalValue,
                  profit: plan.profit,
                  profitPct: plan.profitPct,
                  irrPct: plan.irr,
                  maxDrawdownPct: plan.maxDrawdownPct,
                  recentPurchases: plan.purchases.slice(-12),
                  yearly: plan.yearly,
                  source: "Yahoo Finance günlük kapanışlar + yerel simülasyon",
                  dataNote:
                    "Alımlar planlanan tarihteki ilk işlem gününün kapanışından yapılır; komisyon, vergi ve temettü dikkate alınmaz. Geçmiş performans gelecek getiriyi garanti etmez.",
                },
                null,
                2
              ),
            },
          ],
        };
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        return errorResponse(`DCA planı hesaplanamadı: ${msg}`);
      }
    }
  );
}
