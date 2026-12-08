import { fetchWithRetry } from "./fetchWithRetry.js";

const TEFAS_URL = "https://www.tefas.gov.tr/api/funds/fonGnlBlgSiraliGetir";

export const TEFAS_HEADERS: Record<string, string> = {
  "Content-Type": "application/json",
  Accept: "application/json",
  Origin: "https://www.tefas.gov.tr",
  Referer: "https://www.tefas.gov.tr/tr/fon-verileri",
  "User-Agent":
    "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36",
};

export interface NavRow {
  date: string;
  nav: number;
  name: string | null;
}

/** Date → TEFAS'ın beklediği YYYYMMDD biçimi. */
export function tefasDate(d: Date): string {
  return `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, "0")}${String(d.getDate()).padStart(2, "0")}`;
}

/** TEFAS yanıtındaki sonuç listesini (farklı sarmalayıcı adlarını) çıkarır. */
export function extractTefasRows(json: any): any[] {
  if (!json || typeof json !== "object") return [];
  if (Array.isArray(json.resultList)) return json.resultList;
  if (Array.isArray(json.result)) return json.result;
  if (Array.isArray(json.sonucListe)) return json.sonucListe;
  return [];
}

function parseNav(raw: unknown): number | null {
  if (typeof raw === "number" && Number.isFinite(raw)) return raw;
  if (typeof raw === "string") {
    const n = Number(raw.replace(",", "."));
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

export interface TefasSeriesResult {
  rows: NavRow[];
  failedWindows: number;
}

/**
 * Bir fonun son `days` günlük NAV serisini 28 günlük dilimlerle çeker.
 * TEFAS tek istekte en fazla 1 aylık aralık kabul eder.
 */
export async function fetchTefasNavSeries(
  fundCode: string,
  days: number,
  fetcher: typeof fetchWithRetry = fetchWithRetry
): Promise<TefasSeriesResult> {
  const code = fundCode.trim().toUpperCase();
  const today = new Date();
  const byDate = new Map<string, NavRow>();
  let failedWindows = 0;

  for (let offset = 0; offset < days; offset += 28) {
    const windowDays = Math.min(28, days - offset);
    const to = new Date(today.getTime() - offset * 86_400_000);
    const from = new Date(to.getTime() - windowDays * 86_400_000);

    const body = {
      fonTipi: "YAT",
      fonKodu: code,
      aramaMetni: null,
      fonTurKod: null,
      fonGrubu: null,
      sfonTurKod: null,
      fonTurAciklama: null,
      kurucuKod: null,
      basTarih: tefasDate(from),
      bitTarih: tefasDate(to),
      basSira: 1,
      bitSira: 40,
      dil: "TR",
      sFonTurKod: "",
      fonKod: "",
      fonGrup: "",
      fonUnvanTip: "",
    };

    try {
      const resp = await fetcher(TEFAS_URL, {
        method: "POST",
        headers: TEFAS_HEADERS,
        body: JSON.stringify(body),
      });
      if (!resp.ok) {
        failedWindows += 1;
        continue;
      }
      const json = await resp.json();
      for (const r of extractTefasRows(json)) {
        const date = typeof r?.tarih === "string" ? r.tarih.slice(0, 10) : null;
        const nav = parseNav(r?.fiyat ?? r?.nav);
        if (!date || nav === null || nav <= 0) continue;
        byDate.set(date, { date, nav, name: r?.fonUnvan ?? null });
      }
    } catch {
      failedWindows += 1;
    }
  }

  const rows = [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date));
  if (rows.length === 0) {
    throw new Error(`'${code}' için TEFAS NAV verisi alınamadı (${failedWindows} dilim başarısız).`);
  }
  return { rows, failedWindows };
}
