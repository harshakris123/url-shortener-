import { Request, Response } from "express";
import prisma from "../config/db";
import { generateShortCode } from "../utils/generateShortCode";

const isValidUrl = (url: string): boolean => {
  try {
    const parsed = new URL(url);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
};

/**
 * POST /api/shorten
 * Body: { longUrl: string, customCode?: string, expiresInDays?: number }
 *
 * Creates a new short URL. If `customCode` is provided, uses that
 * (checking for uniqueness); otherwise generates a random code.
 */
export const createShortUrl = async (req: Request, res: Response) => {
  try {
    const { longUrl, customCode, expiresInDays } = req.body;

    if (!longUrl || typeof longUrl !== "string") {
      return res.status(400).json({ error: "longUrl is required" });
    }

    if (!isValidUrl(longUrl)) {
      return res.status(400).json({ error: "Invalid URL format" });
    }

    let shortCode: string;

    if (customCode) {
      // Custom alias requested — validate format and uniqueness
      if (!/^[a-zA-Z0-9_-]{3,20}$/.test(customCode)) {
        return res.status(400).json({
          error:
            "customCode must be 3-20 characters (letters, numbers, _ or -)",
        });
      }

      const existing = await prisma.url.findUnique({
        where: { shortCode: customCode },
      });

      if (existing) {
        return res.status(409).json({ error: "This alias is already taken" });
      }

      shortCode = customCode;
    } else {
      // Generate a unique random short code.
      // Collision handling: retry generation if (rare) collision occurs.
      let attempts = 0;
      let candidate = generateShortCode();

      while (
        (await prisma.url.findUnique({ where: { shortCode: candidate } })) &&
        attempts < 5
      ) {
        candidate = generateShortCode();
        attempts++;
      }

      if (attempts === 5) {
        return res
          .status(500)
          .json({ error: "Could not generate a unique short code, try again" });
      }

      shortCode = candidate;
    }

    let expiresAt: Date | undefined;
    if (expiresInDays) {
      expiresAt = new Date();
      expiresAt.setDate(expiresAt.getDate() + Number(expiresInDays));
    }

    const url = await prisma.url.create({
      data: { shortCode, longUrl, expiresAt },
    });

    const baseUrl = process.env.BASE_URL || `http://localhost:${process.env.PORT}`;

    return res.status(201).json({
      shortCode: url.shortCode,
      shortUrl: `${baseUrl}/${url.shortCode}`,
      longUrl: url.longUrl,
      createdAt: url.createdAt,
      expiresAt: url.expiresAt,
    });
  } catch (err) {
    console.error("Error creating short URL:", err);
    return res.status(500).json({ error: "Internal server error" });
  }
};

/**
 * GET /:shortCode
 * Redirects to the original long URL and increments the click counter.
 */
export const redirectToLongUrl = async (req: Request, res: Response) => {
  try {
    const { shortCode } = req.params;

    const url = await prisma.url.findUnique({ where: { shortCode } });

    if (!url) {
      return res.status(404).json({ error: "Short URL not found" });
    }

    if (url.expiresAt && url.expiresAt < new Date()) {
      return res.status(410).json({ error: "This short URL has expired" });
    }

    // Fire-and-forget click increment so redirect isn't delayed.
    // In a high-scale system, this would instead be pushed to a
    // message queue (Kafka/SQS) and aggregated asynchronously to
    // avoid a write on every single redirect.
    prisma.url
      .update({
        where: { shortCode },
        data: { clicks: { increment: 1 } },
      })
      .catch((err: unknown) => console.error("Failed to update click count:", err));

    return res.redirect(url.longUrl);
  } catch (err) {
    console.error("Error redirecting:", err);
    return res.status(500).json({ error: "Internal server error" });
  }
};

/**
 * GET /api/stats/:shortCode
 * Returns metadata + click analytics for a short URL.
 */
export const getUrlStats = async (req: Request, res: Response) => {
  try {
    const { shortCode } = req.params;

    const url = await prisma.url.findUnique({ where: { shortCode } });

    if (!url) {
      return res.status(404).json({ error: "Short URL not found" });
    }

    return res.json(url);
  } catch (err) {
    console.error("Error fetching stats:", err);
    return res.status(500).json({ error: "Internal server error" });
  }
};

/**
 * GET /api/urls
 * Returns all URLs (most recent first). Useful for a dashboard view.
 */
export const getAllUrls = async (_req: Request, res: Response) => {
  try {
    const urls = await prisma.url.findMany({
      orderBy: { createdAt: "desc" },
      take: 50,
    });
    return res.json(urls);
  } catch (err) {
    console.error("Error fetching urls:", err);
    return res.status(500).json({ error: "Internal server error" });
  }
};

/**
 * DELETE /api/urls/:shortCode
 * Deletes a short URL.
 */
export const deleteShortUrl = async (req: Request, res: Response) => {
  try {
    const { shortCode } = req.params;

    const url = await prisma.url.findUnique({ where: { shortCode } });
    if (!url) {
      return res.status(404).json({ error: "Short URL not found" });
    }

    await prisma.url.delete({ where: { shortCode } });
    return res.json({ message: "Short URL deleted successfully" });
  } catch (err) {
    console.error("Error deleting url:", err);
    return res.status(500).json({ error: "Internal server error" });
  }
};
