import { Router } from "express";
import {
  createShortUrl,
  redirectToLongUrl,
  getUrlStats,
  getAllUrls,
  deleteShortUrl,
} from "../controllers/urlController";
import { createUrlLimiter } from "../middleware/rateLimiter";

const router = Router();

// --- API routes (prefixed with /api in server.ts) ---
router.post("/api/shorten", createUrlLimiter, createShortUrl);
router.get("/api/urls", getAllUrls);
router.get("/api/stats/:shortCode", getUrlStats);
router.delete("/api/urls/:shortCode", deleteShortUrl);

// --- Redirect route (root level, e.g. GET /abc123) ---
router.get("/:shortCode", redirectToLongUrl);

export default router;
