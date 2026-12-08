import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { registerToolCatalog } from "./utils/toolCatalog.js";

import { registerGetExchangeRate } from "./tools/getExchangeRate.js";
import { registerGetCryptoPrice } from "./tools/getCryptoPrice.js";
import { registerConvertCurrency } from "./tools/convertCurrency.js";
import { registerGetTcmbRate } from "./tools/getTcmbRate.js";
import { registerGetBistPrice } from "./tools/getBistPrice.js";
import { registerGetInflationData } from "./tools/getInflationData.js";
import { registerGetHistoricalRate } from "./tools/getHistoricalRate.js";
import { registerGetMultiCryptoPrice } from "./tools/getMultiCryptoPrice.js";
import { registerGetGlobalStockPrice } from "./tools/getGlobalStockPrice.js";

// Modül 1: Piyasa Verisi
import { registerGetStockHistory } from "./tools/getStockHistory.js";
import { registerGetCryptoHistory } from "./tools/getCryptoHistory.js";
import { registerGetCommodityPrice } from "./tools/getCommodityPrice.js";
import { registerSearchSymbol } from "./tools/searchSymbol.js";
import { registerGetBistIndices } from "./tools/getBistIndices.js";

// Modül 2: Makroekonomi
import { registerGetMacroIndicators } from "./tools/getMacroIndicators.js";
import { registerGetPolicyRate } from "./tools/getPolicyRate.js";
import { registerGetGovBondYields } from "./tools/getGovBondYields.js";

// Modül 3: Yatırım Analizi
import { registerGetFundamentals } from "./tools/getFundamentals.js";
import { registerGetCorrelation } from "./tools/getCorrelation.js";
import { registerAnalyzePortfolio } from "./tools/analyzePortfolio.js";
import { registerCompareFunds } from "./tools/compareFunds.js";
import { registerOptimizePortfolio } from "./tools/optimizePortfolio.js";

// Modül 4: BIST'e Özel
import { registerGetFundPrice } from "./tools/getFundPrice.js";
import { registerGetViopQuote } from "./tools/getViopQuote.js";
import { registerGetMarketSummary } from "./tools/getMarketSummary.js";

// Modül 5: Haber & Takvim
import { registerGetEconomicCalendar } from "./tools/getEconomicCalendar.js";
import { registerGetFinancialNews } from "./tools/getFinancialNews.js";

// Modül 6: Teknik Analiz
import { registerGetTechnicalIndicators } from "./tools/getTechnicalIndicators.js";
import { registerGetMarketMovers } from "./tools/getMarketMovers.js";
import { registerGetMarketBreadth } from "./tools/getMarketBreadth.js";
import { registerGetBistScreener } from "./tools/getBistScreener.js";
import { registerGetBistSectorPerformance } from "./tools/getBistSectorPerformance.js";
import { registerGetCorrelationHeatmap } from "./tools/getCorrelationHeatmap.js";
import { registerGetTrendingStocks } from "./tools/getTrendingStocks.js";

// Modül 7: Türkiye & Piyasa Göstergeleri
import { registerGetMarketIndicators } from "./tools/getMarketIndicators.js";
import { registerGetAltinGramPrice } from "./tools/getAltinGramPrice.js";
import { registerGetTcmbSnapshot } from "./tools/getTcmbSnapshot.js";

// Modül 8: Gelişmiş Analiz
import { registerBacktestPortfolio } from "./tools/backtestPortfolio.js";
import { registerGetCryptoFearGreed } from "./tools/getCryptoFearGreed.js";
import { registerGetDcaPlan } from "./tools/getDcaPlan.js";

// Modül 9: Temettü, Bilanço & Analist
import { registerGetDividendHistory } from "./tools/getDividendHistory.js";
import { registerGetEarningsInfo } from "./tools/getEarningsInfo.js";
import { registerGetAnalystConsensus } from "./tools/getAnalystConsensus.js";

// Modül 10: Kripto Piyasa & Sistem
import { registerGetCryptoMarketOverview } from "./tools/getCryptoMarketOverview.js";
import { registerGetDataHealth } from "./tools/getDataHealth.js";

import { registerGetCompanyProfile } from "./tools/getCompanyProfile.js";
import { registerCompareStocks } from "./tools/compareStocks.js";
import { registerGetSectorPerformance } from "./tools/getSectorPerformance.js";
import { registerGetWatchlist } from "./tools/getWatchlist.js";
import { registerGetCryptoMovers } from "./tools/getCryptoMovers.js";
import { registerSaveWatchlist } from "./tools/saveWatchlist.js";

// Modül 12: Risk, Sahiplik & Türev
import { registerGetRiskMetrics } from "./tools/getRiskMetrics.js";
import { registerGetSeasonality } from "./tools/getSeasonality.js";
import { registerGetInsiderTransactions } from "./tools/getInsiderTransactions.js";
import { registerGetInstitutionalHolders } from "./tools/getInstitutionalHolders.js";
import { registerGetEtfHoldings } from "./tools/getEtfHoldings.js";
import { registerGetOptionsChain } from "./tools/getOptionsChain.js";
import { registerGetRebalancingPlan } from "./tools/getRebalancingPlan.js";
import { registerFinancePrompts } from "./utils/financePrompts.js";
import { loadWatchlist, watchlistPath } from "./utils/watchlistStore.js";
import { installResponseMetadata } from "./utils/responseMetadata.js";

/**
 * Tüm araç, kaynak ve promptları kaydedilmiş bir MCP sunucusu oluşturur.
 * Hem stdio (Node) hem de Cloudflare Workers girişleri bu fonksiyonu kullanır.
 */
export function createFinansServer(): McpServer {
  const server = new McpServer({
    name: "finans-mcp",
    version: "1.7.0",
  });
  installResponseMetadata(server);

  // Döviz & para birimi (Frankfurter / ECB)
  registerGetExchangeRate(server); // Güncel veya geçmiş kur
  registerConvertCurrency(server); // Para birimi çevirici
  registerGetHistoricalRate(server); // Geçmiş tarihe göre kur

  // TCMB resmi kur bülteni (alış/satış ayrımlı)
  registerGetTcmbRate(server);

  // Kripto para (CoinGecko)
  registerGetCryptoPrice(server); // Tekli kripto fiyatı
  registerGetMultiCryptoPrice(server); // Çoklu kripto fiyatı

  // Borsa İstanbul & Küresel Piyasalar (Yahoo Finance)
  registerGetBistPrice(server);
  registerGetGlobalStockPrice(server); // Dünyadaki tüm hisseler (AAPL, NVDA, TSLA vb.)

  // Makroekonomik veri (Dünya Bankası / TÜİK)
  registerGetInflationData(server); // Türkiye TÜFE enflasyon verisi

  // --- Modül 1: Piyasa Verisi ---
  registerGetStockHistory(server); // Geçmiş OHLC / grafik verisi
  registerGetCryptoHistory(server); // Kripto geçmiş (USD/TRY)
  registerGetCommodityPrice(server); // Altın, petrol, gümüş vb.
  registerSearchSymbol(server); // Sembol arama (Yahoo)
  registerGetBistIndices(server); // BIST endeksleri

  // --- Modül 2: Makroekonomi ---
  registerGetMacroIndicators(server); // GSYİH, enflasyon, istihdam vb.
  registerGetPolicyRate(server); // TCMB politika faizi
  registerGetGovBondYields(server); // 10 yıllık / gösterge tahvil

  // --- Modül 3: Yatırım Analizi ---
  registerGetFundamentals(server); // F/K, EPS, temettü vb.
  registerGetCorrelation(server); // Varlık korelasyonu
  registerAnalyzePortfolio(server); // Portföy analizi
  registerCompareFunds(server); // TEFAS fon karşılaştırması
  registerOptimizePortfolio(server); // MPT portföy optimizasyonu (max Sharpe / min varyans)

  // --- Modül 4: BIST'e Özel ---
  registerGetFundPrice(server); // TEFAS fon fiyatları
  registerGetViopQuote(server); // VİOP kontratları
  registerGetMarketSummary(server); // Piyasa özeti

  // --- Modül 5: Haber & Takvim ---
  registerGetEconomicCalendar(server); // Ekonomik takvim
  registerGetFinancialNews(server); // Finans haberleri (RSS)

  // --- Modül 6: Teknik Analiz ---
  registerGetTechnicalIndicators(server); // RSI, MACD, Bollinger, SMA/EMA/ATR
  registerGetMarketMovers(server); // Günün yükselen/düşen/en aktif hisseleri
  registerGetMarketBreadth(server); // BIST piyasa genişliği (yükselen/düşen/emde)
  registerGetBistScreener(server); // BIST hisse tarayıcısı (F/K, ROE, temettü, 52w uzaklık)
  registerGetBistSectorPerformance(server); // BIST sektör performans panosu (XU100, XBANK, XUTEK vb.)
  registerGetCorrelationHeatmap(server); // N varlık arası korelasyon ısı haritası
  registerGetTrendingStocks(server); // Bölgesel trend semboller

  // --- Modül 7: Türkiye & Piyasa Göstergeleri ---
  registerGetMarketIndicators(server); // VIX, ABD tahvil faizleri, DXY
  registerGetAltinGramPrice(server); // Gram altın (USD/TRY)
  registerGetTcmbSnapshot(server); // Türkiye ekonomik göstergeleri özeti

  // --- Modül 8: Gelişmiş Analiz ---
  registerBacktestPortfolio(server); // Portföy backtest / performans
  registerGetCryptoFearGreed(server); // Kripto korku-açgözlülük endeksi
  registerGetDcaPlan(server); // Düzenli alım (DCA) simülasyonu

  // --- Modül 9: Temettü, Bilanço & Analist ---
  registerGetDividendHistory(server); // Temettü geçmişi + verim
  registerGetEarningsInfo(server); // Yaklaşan bilanço tarihi + beklentiler
  registerGetAnalystConsensus(server); // Analist konsensüsü + hedef fiyat

  // --- Modül 10: Kripto Piyasa & Sistem ---
  registerGetCryptoMarketOverview(server); // Kripto piyasa genel görünümü
  registerGetDataHealth(server); // Veri kaynakları sağlık kontrolü

  // --- Modül 11: Şirket & Karşılaştırma ---
  registerGetCompanyProfile(server); // Şirket profili (sektör, çalışan, iş özeti)
  registerCompareStocks(server); // Çoklu hisse karşılaştırma tablosu
  registerGetSectorPerformance(server); // ABD sektör performans sıralaması
  registerGetWatchlist(server); // İzleme listesi anlık durum
  registerSaveWatchlist(server); // Kalıcı izleme listesi kaydetme
  registerGetCryptoMovers(server); // Kripto en çok yükselen/düşen

  // --- Modül 12: Risk, Sahiplik & Türev ---
  registerGetRiskMetrics(server); // VaR/CVaR, drawdown, Sharpe/Sortino/Calmar
  registerGetSeasonality(server); // Ay bazlı mevsimsel performans
  registerGetInsiderTransactions(server); // Insider alım-satımları
  registerGetInstitutionalHolders(server); // Kurumsal/fon sahipliği
  registerGetEtfHoldings(server); // ETF/fon içeriği, sektör dağılımı
  registerGetOptionsChain(server); // Opsiyon zinciri özeti
  registerGetRebalancingPlan(server); // Hedef ağırlıklara göre al/sat planı

  // Araç kataloğu kaynağı (istemciler doğru aracı seçebilsin diye)
  registerToolCatalog(server);

  // Kalıcı izleme listesi kaynağı (diske kaydedilen semboller)
  server.registerResource(
    "izleme-listesi",
    "finans://watchlist",
    {
      title: "Finans-MCP İzleme Listesi",
      description:
        "save_watchlist ile diske kaydedilen sembol listesi. get_watchlist bu listeyi sembol vermeden okur.",
      mimeType: "application/json",
    },
    async (uri) => {
      const file = watchlistPath();
      const wl = await loadWatchlist(file);
      return {
        contents: [
          {
            uri: uri.href,
            mimeType: "application/json",
            text: JSON.stringify(
              {
                file,
                count: wl.symbols.length,
                symbols: wl.symbols,
                updatedAt: wl.updatedAt,
                invalid: wl.invalid,
                note: "Listeyi save_watchlist aracıyla güncelleyebilirsiniz.",
              },
              null,
              2
            ),
          },
        ],
      };
    }
  );

  // Hazır soru şablonları (prompt/list)
  registerFinancePrompts(server);

  return server;
}
