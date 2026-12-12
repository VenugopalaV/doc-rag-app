import { randomUUID } from "crypto";
import { Request, Response, NextFunction } from "express";

export function assignRequestId(
  _req: Request,
  res: Response,
  next: NextFunction
): void {
  res.setHeader("X-Request-Id", randomUUID());
  next();
}
