import { NextFunction, Request, Response } from "express";
import { AuthRequest } from "./auth";

interface RateLimitOptions {
  windowMs: number;
  maxRequests: number;
  message: string;
}

interface UserWindow {
  count: number;
  expiresAt: number;
}

export function createUserRateLimiter({
  windowMs,
  maxRequests,
  message,
}: RateLimitOptions) {
  return createRateLimiter(
    { windowMs, maxRequests, message },
    (req) => {
      const userId = (req as AuthRequest).userId;
      return userId === undefined ? undefined : `user:${userId}`;
    }
  );
}

export function createIpRateLimiter({
  windowMs,
  maxRequests,
  message,
}: RateLimitOptions) {
  return createRateLimiter(
    { windowMs, maxRequests, message },
    (req) => `ip:${req.ip || req.socket.remoteAddress || "unknown"}`
  );
}

function createRateLimiter(
  { windowMs, maxRequests, message }: RateLimitOptions,
  getKey: (req: Request) => string | undefined
) {
  const windows = new Map<string, UserWindow>();
  return (
    req: Request,
    res: Response,
    next: NextFunction
  ): void => {
    const key = getKey(req);
    if (key === undefined) {
      res.status(401).json({ error: "Authentication is required" });
      return;
    }

    const now = Date.now();
    let userWindow = windows.get(key);
    if (!userWindow || userWindow.expiresAt <= now) {
      userWindow = { count: 0, expiresAt: now + windowMs };
      windows.set(key, userWindow);
    }

    if (userWindow.count >= maxRequests) {
      const retryAfterSeconds = Math.max(
        1,
        Math.ceil((userWindow.expiresAt - now) / 1000)
      );
      console.warn(
        JSON.stringify({
          event: "rate_limit.rejected",
          requestId: res.getHeader("X-Request-Id"),
          userId: (req as AuthRequest).userId ?? null,
          scope: key.startsWith("ip:") ? "ip" : "user",
          retryAfterSeconds,
          status: 429,
        })
      );
      res.setHeader("Retry-After", String(retryAfterSeconds));
      res.status(429).json({ error: message, retryAfterSeconds });
      return;
    }

    userWindow.count += 1;
    if (windows.size > 10_000) {
      for (const [id, window] of windows) {
        if (window.expiresAt <= now) windows.delete(id);
      }
    }
    next();
  };
}
