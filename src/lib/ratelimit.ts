import { Ratelimit } from "@upstash/ratelimit";
import { Redis } from "@upstash/redis";

interface RateLimiters {
  ipPerMinute: Ratelimit;
  ipPerDay: Ratelimit;
  globalPerDay: Ratelimit;
}

let limiters: RateLimiters | null = null;
let warnedMissingEnv = false;

function getLimiters(): RateLimiters | null {
  if (limiters) return limiters;

  // Vercel Marketplace entegrasyonu değişkenleri KV_* adıyla da ekleyebiliyor
  const url = process.env.UPSTASH_REDIS_REST_URL || process.env.KV_REST_API_URL;
  const token = process.env.UPSTASH_REDIS_REST_TOKEN || process.env.KV_REST_API_TOKEN;

  if (!url || !token) {
    if (!warnedMissingEnv) {
      console.warn(
        "⚠️ UPSTASH_REDIS_REST_URL veya UPSTASH_REDIS_REST_TOKEN tanımlı değil; rate limit atlanıyor."
      );
      warnedMissingEnv = true;
    }
    return null;
  }

  const redis = new Redis({ url, token });

  limiters = {
    ipPerMinute: new Ratelimit({
      redis,
      limiter: Ratelimit.slidingWindow(5, "1 m"),
      prefix: "ratelimit:ip:min",
    }),
    ipPerDay: new Ratelimit({
      redis,
      limiter: Ratelimit.slidingWindow(30, "1 d"),
      prefix: "ratelimit:ip:day",
    }),
    globalPerDay: new Ratelimit({
      redis,
      limiter: Ratelimit.slidingWindow(300, "1 d"),
      prefix: "ratelimit:global:day",
    }),
  };

  return limiters;
}

/**
 * Extracts the client IP from request headers, falling back to "anonymous".
 */
export function getClientIp(req: Request): string {
  const forwardedFor = req.headers.get("x-forwarded-for");
  if (forwardedFor) {
    const firstIp = forwardedFor.split(",")[0]?.trim();
    if (firstIp) return firstIp;
  }

  const realIp = req.headers.get("x-real-ip")?.trim();
  if (realIp) return realIp;

  return "anonymous";
}

/**
 * Checks per-IP (5/min, 30/day) and global (300/day) rate limits.
 * IP limits are checked before the global limit so rejected IPs do not consume global quota.
 */
export async function checkRateLimit(req: Request): Promise<{ allowed: boolean }> {
  const activeLimiters = getLimiters();
  if (!activeLimiters) {
    return { allowed: true };
  }

  const ip = getClientIp(req);

  const minuteResult = await activeLimiters.ipPerMinute.limit(ip);
  if (!minuteResult.success) {
    return { allowed: false };
  }

  const dayResult = await activeLimiters.ipPerDay.limit(ip);
  if (!dayResult.success) {
    return { allowed: false };
  }

  const globalResult = await activeLimiters.globalPerDay.limit("global");
  if (!globalResult.success) {
    return { allowed: false };
  }

  return { allowed: true };
}
