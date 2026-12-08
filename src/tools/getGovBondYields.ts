import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { fetchWithRetry, errorResponse } from "../utils/fetchWithRetry.js";
import { parseTrNumber, round } from "../utils/financeMath.js";

const DOVIZ_10Y_URL = "https://www.doviz.com/tahvil/tr-10-yillik-tahvil";
const DOVIZ_2Y_URL = "https://www.doviz.com/tahvil/tr-2-yillik-tahvil";
const DOVIZ_5Y_URL = "https://www.doviz.com/tahvil/tr-5-yillik-tahvil";

export interface SocketValue {
  key: string;
  attr: string;
  value: string;
}

/** doviz.com sayfalarındaki data-socket-key/attr/value üçlülerini çıkarır. */
export function extractSocketValues(html: string): SocketValue[] {
  const pattern = /data-socket-key="([^"]+)"[^>]*data-socket-attr="([^"]+)"[^>]*>([^<]*)/g;
  const out: SocketValue[] = [];
  let m: RegExpExecArray | null;
  while ((m = pattern.exec(html)) !== null) {
    const value = (m[3] ?? "").trim();
    if (value) out.push({ key: m[1], attr: m[2], value });
  }
  return out;
}

export function pickValue(values: SocketValue[], key: string, attr: string): string | null {
  return values.find((v) => v.key === key && v.attr === attr)?.value ?? null;
}

export interface BondYield {
  yield: number | null;
  changePct: number | null;
  changePts: number | null;
  asOf: string | null;
}

/** Tek bir tahvil anahtarını (TAHVIL10Y, TAHVIL, TAHVIL5Y) faiz/değişim bilgisine çevirir. */
export function readBondYield(values: SocketValue[], key: string): BondYield {
  return {
    yield: round(parseTrNumber(pickValue(values, key, "s")), 2),
    changePct: round(parseTrNumber(pickValue(values, key, "c")), 2),
    changePts: round(parseTrNumber(pickValue(values, key, "a")), 4),
    asOf: pickValue(values, key, "ts"),
  };
}

export interface GovBondDeps {
  fetchHtml: (url: string) => Promise<string>;
}

async function fetchHtml(url: string): Promise<string> {
  const response = await fetchWithRetry(url, {
    headers: {
      "User-Agent": "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36",
      Accept: "text/html",
    },
  });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return response.text();
}

export const DEFAULT_GOV_BOND_DEPS: GovBondDeps = { fetchHtml };

function reasonOf(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/**
 * Türkiye devlet tahvil faizleri: 10 yıllık, gösterge (2 yıllık) ve 5 yıllık.
 * Kaynak: doviz.com (ikincil/anonim toplayıcı). 10Y ve gösterge farklı
 * sayfalarda yayınlandığı için ikisi ayrı ayrı çekilir.
 */
export function registerGetGovBondYields(
  server: McpServer,
  deps: GovBondDeps = DEFAULT_GOV_BOND_DEPS
) {
  server.tool(
    "get_gov_bond_yields",
    "Türkiye 10 yıllık devlet tahvili faizini, gösterge (2 yıllık) tahvil faizini ve 5 yıllık tahvil faizini döndürür. Kaynak: doviz.com tahvil bülteni.",
    {},
    { readOnlyHint: true, openWorldHint: true },
    async () => {
      try {
        const [tenRes, twoRes, fiveRes] = await Promise.allSettled([
          deps.fetchHtml(DOVIZ_10Y_URL),
          deps.fetchHtml(DOVIZ_2Y_URL),
          deps.fetchHtml(DOVIZ_5Y_URL),
        ]);

        if (tenRes.status === "rejected") {
          return errorResponse(
            `10 yıllık tahvil sayfasına erişilemedi: ${reasonOf(tenRes.reason)}`
          );
        }

        const ten = readBondYield(extractSocketValues(tenRes.value), "TAHVIL10Y");
        if (ten.yield === null) {
          return errorResponse("10 yıllık tahvil faizi sayfadan ayrıştırılamadı.");
        }

        const two =
          twoRes.status === "fulfilled"
            ? readBondYield(extractSocketValues(twoRes.value), "TAHVIL")
            : null;
        const five =
          fiveRes.status === "fulfilled"
            ? readBondYield(extractSocketValues(fiveRes.value), "TAHVIL5Y")
            : null;

        const unavailable: string[] = [];
        if (!two || two.yield === null) unavailable.push("2 yıllık gösterge tahvil");
        if (!five || five.yield === null) unavailable.push("5 yıllık tahvil");

        return {
          content: [
            {
              type: "text",
              text: JSON.stringify(
                {
                  tenYearYield: ten.yield,
                  tenYearChangePct: ten.changePct,
                  tenYearChangePts: ten.changePts,
                  benchmarkYield: two?.yield ?? null,
                  benchmarkChangePct: two?.changePct ?? null,
                  benchmarkChangePts: two?.changePts ?? null,
                  benchmarkTenor: "2Y",
                  fiveYearYield: five?.yield ?? null,
                  fiveYearChangePct: five?.changePct ?? null,
                  fiveYearChangePts: five?.changePts ?? null,
                  asOf: ten.asOf,
                  unavailable,
                  unit: "% (yıllık bileşik faiz)",
                  source: "doviz.com (ikincil toplayıcı)",
                  dataNote:
                    "İkincil piyasa güncel verisidir. Yatırım tavsiyesi değildir; resmi veriler için TCMB/HMB'yi teyit edin.",
                },
                null,
                2
              ),
            },
          ],
        };
      } catch (err) {
        return errorResponse(`Tahvil faizi alınamadı: ${reasonOf(err)}`);
      }
    }
  );
}
