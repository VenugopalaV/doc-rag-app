import { NextFunction, Response } from "express";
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
  const windows = new Map<number, UserWindow>();

  return (
    req: AuthRequest,
    res: Response,
    next: NextFunction
  ): void => {
    const userId = req.userId;
    if (userId === undefined) {
      res.status(401).json({ error: "Authentication is required" });
      return;
    }

    const now = Date.now();
    let userWindow = windows.get(userId);
    if (!userWindow || userWindow.expiresAt <= now) {
      userWindow = { count: 0, expiresAt: now + windowMs };
      windows.set(userId, userWindow);
    }

    if (userWindow.count >= maxRequests) {
      const retryAfterSeconds = Math.max(
        1,
        Math.ceil((userWindow.expiresAt - now) / 1000)
      );
      console.warn(
        JSON.stringify({
          event: "rate_limit.rejected",
          userId,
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
