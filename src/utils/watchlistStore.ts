import { loadWatchlistFile, saveWatchlistFile } from "./watchlistFile.js";

/** Maksimum saklanan sembol sayısı. */
export const MAX_WATCHLIST_SYMBOLS = 50;

export interface WatchlistFile {
  symbols: string[];
  updatedAt: string | null;
}

/**
 * İzleme listesi deposu soyutlaması.
 * Node/stdio varsayılan olarak dosya sistemini kullanır; Cloudflare Workers gibi
 * kalıcı diski olmayan ortamlar KV veya bellek deposu bağlayabilir.
 */
export interface WatchlistBackend {
  /** Hata mesajlarında ve araç çıktısında görünen etiket (örn. kv://FINANS_KV/watchlist). */
  label: string;
  load(): Promise<WatchlistFile & { invalid: boolean }>;
  save(payload: WatchlistFile): Promise<void>;
}

let backend: WatchlistBackend | null = null;

/** Aktif depoyu değiştirir; `null` dosya sistemine geri döner. */
export function setWatchlistBackend(next: WatchlistBackend | null): void {
  backend = next;
}

/** Aktif depoyu döner (test/hata ayıklama için). */
export function getWatchlistBackend(): WatchlistBackend | null {
  return backend;
}

/** Boş liste nesnesi. */
export function emptyWatchlist(): WatchlistFile {
  return { symbols: [], updatedAt: null };
}

function processEnv(): Record<string, string | undefined> {
  return (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env ?? {};
}

/**
 * İzleme listesi dosyasının yolu.
 * `FINANS_WATCHLIST_PATH` ile geçersiz kılınabilir (test/container için).
 */
export function watchlistPath(
  env: Record<string, string | undefined> = processEnv()
): string {
  if (backend) return backend.label;
  const override = env.FINANS_WATCHLIST_PATH;
  if (override && override.trim()) return override.trim();
  const home = (env.HOME || env.USERPROFILE || "").replace(/\/+$/, "");
  return `${home}/.finans-mcp/watchlist.json`;
}

/** Sembolleri büyük harfe çevirip tekilleştirir; ilk görülen sırayı korur. */
export function normalizeSymbols(symbols: string[]): string[] {
  const seen = new Map<string, string>();
  for (const raw of symbols) {
    const t = String(raw ?? "").trim();
    if (!t) continue;
    const key = t.toUpperCase();
    if (!seen.has(key)) seen.set(key, key);
  }
  return [...seen.values()].slice(0, MAX_WATCHLIST_SYMBOLS);
}

/** Dışarıdan gelen ham JSON'u güvenli biçimde doğrular. */
export function parseWatchlist(raw: unknown): WatchlistFile {
  if (!raw || typeof raw !== "object") return emptyWatchlist();
  const obj = raw as Record<string, unknown>;
  const symbols = Array.isArray(obj.symbols)
    ? normalizeSymbols(obj.symbols.filter((s): s is string => typeof s === "string"))
    : [];
  const updatedAt =
    typeof obj.updatedAt === "string" && Number.isFinite(Date.parse(obj.updatedAt))
      ? obj.updatedAt
      : null;
  return { symbols, updatedAt };
}

/**
 * Listeyi okur. Dosya yoksa boş liste, bozuksa `invalid: true` işaretli boş liste döner —
 * asla throw etmez (araç yolu kesilmemeli).
 */
export async function loadWatchlist(
  file = watchlistPath()
): Promise<WatchlistFile & { invalid: boolean }> {
  if (backend) return backend.load();
  return loadWatchlistFile(file);
}

/**
 * Listeyi atomik olarak yazar (geçici dosya + rename).
 * Dizin yoksa oluşturulur; dosya izinleri 0600.
 */
export async function saveWatchlist(
  symbols: string[],
  file = watchlistPath()
): Promise<WatchlistFile> {
  const normalized = normalizeSymbols(symbols);
  const payload: WatchlistFile = { symbols: normalized, updatedAt: new Date().toISOString() };
  if (backend) {
    await backend.save(payload);
    return payload;
  }
  await saveWatchlistFile(payload, file);
  return payload;
}
