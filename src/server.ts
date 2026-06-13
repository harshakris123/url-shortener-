import express from "express";
import cors from "cors";
import path from "path";
import dotenv from "dotenv";
import urlRoutes from "./routes/urlRoutes";

dotenv.config();

const app = express();
const PORT = process.env.PORT || 3000;

// --- Middleware ---
app.use(cors());
app.use(express.json());

// Serve the static frontend (public/index.html, etc.)
app.use(express.static(path.join(__dirname, "..", "public")));

// --- Routes ---
app.use("/", urlRoutes);

// --- Health check (useful for deployment platforms) ---
app.get("/health", (_req, res) => {
  res.json({ status: "ok", timestamp: new Date().toISOString() });
});

// --- 404 handler ---
app.use((_req, res) => {
  res.status(404).json({ error: "Route not found" });
});

app.listen(PORT, () => {
  console.log(`🚀 Server running at http://localhost:${PORT}`);
});
