/**
 * Limitador de tentativas (login, orçamento e upload).
 *
 * Com o Supabase configurado e a função `rate_limit_hit` criada (supabase/rate-limit.sql),
 * a contagem fica no banco e vale para todos os servidores da Vercel ao mesmo tempo.
 * Se o banco não estiver disponível, cai para o limitador em memória (por instância),
 * para o site nunca parar de funcionar por causa do limitador.
 */
import { isSupabaseConfigured } from "@/lib/db";
import { supabaseAdmin } from "@/lib/db/supabase-driver";

const buckets = new Map<string, { count: number; reset: number }>();

function memoryLimit(key: string, limit: number, windowMs: number) {
  const now = Date.now();
  const b = buckets.get(key);
  if (!b || b.reset < now) {
    buckets.set(key, { count: 1, reset: now + windowMs });
    return { ok: true };
  }
  b.count += 1;
  if (buckets.size > 5000) {
    for (const [k, v] of buckets) if (v.reset < now) buckets.delete(k);
  }
  return { ok: b.count <= limit };
}

/** Hash do identificador, para não gravar IPs no banco. */
async function hashKey(key: string) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`hp-rl:${key}`));
  return Buffer.from(digest).toString("hex");
}

let sharedUnavailable = false;

export async function rateLimit(key: string, limit: number, windowMs: number): Promise<{ ok: boolean }> {
  // a memória local continua contando sempre: barra rajadas mesmo se o banco falhar
  const local = memoryLimit(key, limit, windowMs);
  if (!local.ok) return local;

  if (!sharedUnavailable && isSupabaseConfigured()) {
    try {
      const { data, error } = await supabaseAdmin().rpc("rate_limit_hit", {
        p_key: await hashKey(key),
        p_limit: limit,
        p_window_seconds: Math.ceil(windowMs / 1000),
      });
      if (!error && typeof data === "boolean") return { ok: data };
      if (error?.code === "PGRST202" || error?.code === "42883") {
        // função ainda não criada no Supabase — evita tentar de novo nesta instância
        sharedUnavailable = true;
        console.warn("[rate-limit] Rode supabase/rate-limit.sql no Supabase para ativar o limite compartilhado.");
      } else if (error) {
        console.error("[rate-limit] falha no banco, usando limite em memória:", error.message);
      }
    } catch (err) {
      console.error("[rate-limit] falha no banco, usando limite em memória:", err);
    }
  }
  return local;
}

export async function clientIp(headersPromise: Promise<Headers> | Headers) {
  const h = await headersPromise;
  return (h.get("x-forwarded-for")?.split(",")[0] || h.get("x-real-ip") || "local").trim();
}
