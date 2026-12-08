/**
 * Cloudflare Workers giriş noktası.
 *
 * Node stdio yerine MCP "Streamable HTTP" taşıması sunar. Her istek için
 * durumsuz (stateless) bir sunucu örneği oluşturulur; böylece Workers'ın
 * istekler arasında bellek paylaşmayan modeliyle uyumlu çalışır.
 *
 * Dağıtım: `npm run deploy` (önce `npm run build`, ardından `wrangler deploy`).
 */
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { createFinansServer } from "./server.js";
import {
  setWatchlistBackend,
  type WatchlistBackend,
  type WatchlistFile,
} from "./utils/watchlistStore.js";

interface KVNamespaceLike {
  get(key: string): Promise<string | null>;
  put(key: string, value: string): Promise<void>;
}

interface Env {
  /** İsteğe bağlı: izleme listesini kalıcı tutmak için KV binding'i. */
  FINANS_WATCHLIST_KV?: KVNamespaceLike;
  /** İsteğe bağlı: doluysa istekler `Authorization: Bearer <token>` ister. */
  MCP_AUTH_TOKEN?: string;
}

const KV_KEY = "finans-mcp:watchlist";

function memoryBackend(): WatchlistBackend {
  let stored: WatchlistFile = { symbols: [], updatedAt: null };
  return {
    label: "memory://watchlist (kalıcı değil)",
    async load() {
      return { ...stored, invalid: false };
    },
    async save(payload) {
      stored = payload;
    },
  };
}

function kvBackend(kv: KVNamespaceLike): WatchlistBackend {
  return {
    label: "kv://FINANS_WATCHLIST_KV/watchlist",
    async load() {
      try {
        const raw = await kv.get(KV_KEY);
        if (!raw) return { symbols: [], updatedAt: null, invalid: false };
        const parsed: unknown = JSON.parse(raw);
        const symbols = Array.isArray((parsed as WatchlistFile)?.symbols)
          ? ((parsed as WatchlistFile).symbols as unknown[]).filter(
              (s): s is string => typeof s === "string"
            )
          : [];
        const updatedAt = (parsed as WatchlistFile)?.updatedAt ?? null;
        return { symbols, updatedAt, invalid: false };
      } catch {
        return { symbols: [], updatedAt: null, invalid: true };
      }
    },
    async save(payload) {
      await kv.put(KV_KEY, JSON.stringify(payload));
    },
  };
}

const CORS_HEADERS: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization, Mcp-Session-Id, MCP-Protocol-Version",
  "Access-Control-Expose-Headers": "Mcp-Session-Id, MCP-Protocol-Version",
};

function withCors(response: Response): Response {
  const headers = new Headers(response.headers);
  for (const [key, value] of Object.entries(CORS_HEADERS)) headers.set(key, value);
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

function json(data: unknown, status = 200): Response {
  return withCors(
    new Response(JSON.stringify(data, null, 2), {
      status,
      headers: { "Content-Type": "application/json; charset=utf-8" },
    })
  );
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);

    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }

    // Sağlık kontrolü / tanıtım sayfası
    if (request.method === "GET" && (url.pathname === "/" || url.pathname === "/health")) {
      return json({
        name: "finans-mcp",
        version: "1.7.0",
        transport: "streamable-http",
        endpoint: "/mcp",
        status: "ok",
        watchlistStorage: env.FINANS_WATCHLIST_KV
          ? "cloudflare-kv"
          : "memory (kalıcı değil; KV binding ekleyin)",
        auth: env.MCP_AUTH_TOKEN ? "bearer" : "yok",
        hint: "MCP istemcinizi https://<worker>.workers.dev/mcp adresine bağlayın.",
      });
    }

    if (env.MCP_AUTH_TOKEN) {
      const auth = request.headers.get("Authorization") ?? "";
      if (auth !== `Bearer ${env.MCP_AUTH_TOKEN}`) {
        return json({ error: "unauthorized" }, 401);
      }
    }

    setWatchlistBackend(
      env.FINANS_WATCHLIST_KV ? kvBackend(env.FINANS_WATCHLIST_KV) : memoryBackend()
    );

    const server = createFinansServer();
    const transport = new WebStandardStreamableHTTPServerTransport({
      // Stateless mod: oturum kimliği üretilmez, her istek bağımsızdır.
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    });

    try {
      await server.connect(transport);
      const response = await transport.handleRequest(request);
      return withCors(response);
    } catch (err) {
      console.error("MCP isteği işlenemedi:", err);
      return json(
        { jsonrpc: "2.0", error: { code: -32603, message: "internal_error" }, id: null },
        500
      );
    }
  },
};
