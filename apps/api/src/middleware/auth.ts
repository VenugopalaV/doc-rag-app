import { NextFunction, Request, Response } from "express";
import jwt from "jsonwebtoken";
import { pool } from "../db/pool";
import { env } from "../config/env";

export interface AuthRequest extends Request {
  userId?: number;
  userEmail?: string;
}

interface JwtPayload {
  userId: number;
}

export function requireAuth(
  req: AuthRequest,
  res: Response,
  next: NextFunction
): void {
  const header = req.headers.authorization;
  if (!header || !header.startsWith("Bearer ")) {
    res.status(401).json({ error: "Missing or invalid authorization token" });
    return;
  }

  const token = header.slice("Bearer ".length).trim();
  let decoded: JwtPayload;
  try {
    decoded = jwt.verify(token, env.jwtSecret) as JwtPayload;
  } catch {
    res.status(401).json({ error: "Invalid or expired token" });
    return;
  }

  if (!Number.isInteger(decoded.userId)) {
    res.status(401).json({ error: "Invalid or expired token" });
    return;
  }

  void pool
    .query<{ id: number; email: string }>(
      "SELECT id, email FROM users WHERE id = $1",
      [decoded.userId]
    )
    .then((result) => {
      const user = result.rows[0];
      if (!user) {
        res.status(401).json({ error: "User no longer exists" });
        return;
      }

      req.userId = user.id;
      req.userEmail = user.email;
      next();
    })
    .catch((err: unknown) => {
      console.error("Authentication error:", err);
      res.status(500).json({ error: "Failed to verify user" });
    });
}