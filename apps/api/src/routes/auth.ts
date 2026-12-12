import { Router, Request, Response } from "express";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import { pool } from "../db/pool";
import { AuthRequest, requireAuth } from "../middleware/auth";
import { env } from "../config/env";

const router = Router();

router.get(
  "/me",
  requireAuth,
  (req: AuthRequest, res: Response): void => {
    if (!req.userId || !req.userEmail) {
      res.status(401).json({ error: "User could not be verified" });
      return;
    }

    res.json({ user: { id: req.userId, email: req.userEmail } });
  }
);

function signToken(userId: number): string {
  return jwt.sign({ userId }, env.jwtSecret, { expiresIn: "7d" });
}

router.post("/signup", async (req: Request, res: Response): Promise<void> => {
  const { email, password } = req.body as { email?: string; password?: string };

  if (!email || !password || password.length < 6) {
    res
      .status(400)
      .json({ error: "Valid email and password (min 6 chars) are required" });
    return;
  }

  const normalizedEmail = email.trim().toLowerCase();

  try {
    const existing = await pool.query(
      "SELECT id FROM users WHERE email = $1",
      [normalizedEmail]
    );
    if (existing.rows.length > 0) {
      res.status(409).json({ error: "Email is already registered" });
      return;
    }

    const passwordHash = await bcrypt.hash(password, 10);
    const created = await pool.query(
      "INSERT INTO users (email, password_hash) VALUES ($1, $2) RETURNING id, email",
      [normalizedEmail, passwordHash]
    );

    const user = created.rows[0];
    res.status(201).json({
      token: signToken(user.id),
      user: { id: user.id, email: user.email },
    });
  } catch (err) {
    console.error("Signup error:", err);
    res.status(500).json({ error: "Failed to create account" });
  }
});

router.post("/login", async (req: Request, res: Response): Promise<void> => {
  const { email, password } = req.body as { email?: string; password?: string };

  if (!email || !password) {
    res.status(400).json({ error: "Email and password are required" });
    return;
  }

  const normalizedEmail = email.trim().toLowerCase();

  try {
    const result = await pool.query(
      "SELECT id, email, password_hash FROM users WHERE email = $1",
      [normalizedEmail]
    );
    const user = result.rows[0];
    if (!user) {
      res.status(401).json({ error: "Invalid email or password" });
      return;
    }

    const valid = await bcrypt.compare(password, user.password_hash);
    if (!valid) {
      res.status(401).json({ error: "Invalid email or password" });
      return;
    }

    res.json({
      token: signToken(user.id),
      user: { id: user.id, email: user.email },
    });
  } catch (err) {
    console.error("Login error:", err);
    res.status(500).json({ error: "Failed to sign in" });
  }
});

export default router;