import type { WatchlistFile } from "./watchlistStore.js";

/**
 * Node.js dosya sistemi depolaması.
 * `node:fs` yalnızca çağrıldığında dinamik olarak yüklenir; böylece aynı modül
 * Cloudflare Workers gibi Node API'lerinin bulunmadığı ortamlarda da paketlenebilir.
 */
export async function loadWatchlistFile(
  file: string
): Promise<WatchlistFile & { invalid: boolean }> {
  const { parseWatchlist, emptyWatchlist } = await import("./watchlistStore.js");
  try {
    const { promises: fs } = await import("node:fs");
    const text = await fs.readFile(file, "utf8");
    const parsed = parseWatchlist(JSON.parse(text));
    return { ...parsed, invalid: false };
  } catch (err) {
    const code = (err as { code?: string })?.code;
    if (code === "ENOENT") return { ...emptyWatchlist(), invalid: false };
    return { ...emptyWatchlist(), invalid: true };
  }
}

/** Listeyi atomik olarak yazar (geçici dosya + rename). Dizin yoksa oluşturulur. */
export async function saveWatchlistFile(payload: WatchlistFile, file: string): Promise<void> {
  const { promises: fs } = await import("node:fs");
  const path = await import("node:path");
  const { randomUUID } = await import("node:crypto");

  const dir = path.dirname(file);
  await fs.mkdir(dir, { recursive: true, mode: 0o700 });
  // Benzersiz geçici ad: aynı süreçte eşzamanlı iki kayıt birbirinin üstüne yazmasın.
  const tmp = `${file}.${randomUUID()}.tmp`;
  try {
    await fs.writeFile(tmp, `${JSON.stringify(payload, null, 2)}\n`, { mode: 0o600 });
    await fs.rename(tmp, file);
  } catch (err) {
    await fs.rm(tmp, { force: true }).catch(() => undefined);
    throw err;
  }
}
