import test from "node:test";
import assert from "node:assert/strict";
import {
  registerGetGovBondYields,
  extractSocketValues,
  readBondYield,
  type GovBondDeps,
} from "./getGovBondYields.js";

function fakeServer() {
  const registered = new Map<string, (args: any) => Promise<any>>();
  const server = {
    tool(name: string, ...rest: unknown[]) {
      registered.set(name, rest[rest.length - 1] as (args: any) => Promise<any>);
      return { name };
    },
    registerResource() {
      return {};
    },
  };
  return { server: server as any, registered };
}

function html(key: string, value: string, change: string, points: string, ts = "16:49") {
  return [
    `<span data-socket-key="${key}" data-socket-attr="ts">${ts}</span>`,
    `<div class="x" data-socket-key="${key}" data-socket-attr="s">${value}</div>`,
    `<span data-socket-key="${key}" data-socket-attr="c" data-socket-animate="true">${change}</span>`,
    `<span data-socket-key="${key}" data-socket-attr="a">${points}</span>`,
  ].join("\n");
}

const HTML_10Y = html("TAHVIL10Y", "36,290", "%-0,90", "-0,330");
const HTML_2Y = html("TAHVIL", "39,670", "%0,53", "0,209", "17:24");
const HTML_5Y = html("TAHVIL5Y", "39,350", "%0,15", "0,059", "17:24");

function deps(overrides: Partial<Record<"10" | "2" | "5", string | Error>> = {}): GovBondDeps {
  return {
    fetchHtml: async (url: string) => {
      const key = url.includes("10-yillik") ? "10" : url.includes("2-yillik") ? "2" : "5";
      const value = overrides[key] ?? (key === "10" ? HTML_10Y : key === "2" ? HTML_2Y : HTML_5Y);
      if (value instanceof Error) throw value;
      return value;
    },
  };
}

test("extractSocketValues anahtar/attr/değer üçlülerini çıkarır", () => {
  const values = extractSocketValues(HTML_10Y);
  assert.equal(values.length, 4);
  assert.deepEqual(values[1], { key: "TAHVIL10Y", attr: "s", value: "36,290" });
  assert.deepEqual(values[2], { key: "TAHVIL10Y", attr: "c", value: "%-0,90" });
});

test("readBondYield Türkçe sayıları ve değişimi çözer", () => {
  const out = readBondYield(extractSocketValues(HTML_10Y), "TAHVIL10Y");
  assert.equal(out.yield, 36.29);
  assert.equal(out.changePct, -0.9);
  assert.equal(out.changePts, -0.33);
  assert.equal(out.asOf, "16:49");
});

test("10Y, gösterge (2Y) ve 5Y faizleri birlikte döner", async () => {
  const { server, registered } = fakeServer();
  registerGetGovBondYields(server, deps());
  const out = await registered.get("get_gov_bond_yields")!({});
  const data = JSON.parse(out.content[0].text);

  assert.equal(data.tenYearYield, 36.29);
  assert.equal(data.benchmarkYield, 39.67);
  assert.equal(data.benchmarkTenor, "2Y");
  assert.equal(data.fiveYearYield, 39.35);
  assert.deepEqual(data.unavailable, []);
  assert.equal(data.asOf, "16:49");
});

test("2Y sayfası başarısız olsa da 10Y döner ve benchmark null işaretlenir", async () => {
  const { server, registered } = fakeServer();
  registerGetGovBondYields(server, deps({ "2": new Error("ECONNRESET") }));
  const out = await registered.get("get_gov_bond_yields")!({});
  const data = JSON.parse(out.content[0].text);

  assert.equal(data.tenYearYield, 36.29);
  assert.equal(data.benchmarkYield, null);
  assert.equal(data.fiveYearYield, 39.35);
  assert.ok(data.unavailable.includes("2 yıllık gösterge tahvil"));
});

test("10Y sayfası başarısız olursa anlaşılır hata döner", async () => {
  const { server, registered } = fakeServer();
  registerGetGovBondYields(server, deps({ "10": new Error("HTTP 503") }));
  const out = await registered.get("get_gov_bond_yields")!({});

  assert.equal(out.isError, true);
  assert.match(out.content[0].text, /10 yıllık tahvil sayfasına erişilemedi/);
  assert.match(out.content[0].text, /HTTP 503/);
});

test("10Y değeri ayrıştırılamazsa hata döner", async () => {
  const { server, registered } = fakeServer();
  registerGetGovBondYields(server, deps({ "10": "<html>veri yok</html>" }));
  const out = await registered.get("get_gov_bond_yields")!({});

  assert.equal(out.isError, true);
  assert.match(out.content[0].text, /ayrıştırılamadı/);
});
