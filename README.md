# URL Shortener — Full Documentation

A backend-focused URL shortener service, built to demonstrate core system-design
concepts for SWE/STE interviews: ID generation, database modeling, rate limiting,
caching strategy, and scalability trade-offs.

---

## 1. Tech Stack & Why

| Component | Choice | Reasoning |
|---|---|---|
| Language | TypeScript | Type safety, catches bugs at compile time, expected in most SWE roles |
| Runtime | Node.js | Fast I/O for a read-heavy redirect service |
| Web framework | Express.js | Minimal, widely used, easy to explain in interviews |
| ORM | Prisma | Type-safe DB queries, easy migration between SQLite ↔ PostgreSQL |
| Database (dev) | SQLite | Zero setup — runs locally with no installs |
| Database (prod, documented) | PostgreSQL | Production-grade, supports indexing/scaling discussions |
| ID generation | nanoid | Generates URL-safe random short codes (base62-like alphabet) |
| Rate limiting | express-rate-limit | Prevents abuse of the shortening endpoint |
| Frontend | Static HTML/CSS/JS | Keeps focus on backend logic, no framework overhead |

---

## 2. What You Need to Know Before Building This

- **Basic Node.js & Express**: routing, middleware, request/response cycle
- **REST API design**: HTTP methods (GET/POST/DELETE), status codes (200, 201, 400, 404, 409, 410, 500)
- **Databases & ORMs**: what a schema/model is, what `unique` and `index` mean
- **Async/await & Promises**: all DB calls are asynchronous
- **Environment variables**: using `.env` files for config (`dotenv`)
- **HTTP redirects**: `301` vs `302` (this project uses Express's default `302`)

---

## 3. Folder Structure

```
url-shortener/
├── src/
│   ├── server.ts                 # App entry point — starts Express server
│   ├── config/
│   │   └── db.ts                 # Prisma client singleton
│   ├── controllers/
│   │   └── urlController.ts      # All business logic (create, redirect, stats, delete)
│   ├── routes/
│   │   └── urlRoutes.ts          # Route definitions, maps URLs to controllers
│   ├── middleware/
│   │   └── rateLimiter.ts        # Rate limiting config
│   └── utils/
│       └── generateShortCode.ts  # Short code generation logic
├── prisma/
│   └── schema.prisma             # Database schema (the Url model)
├── public/
│   └── index.html                # Frontend UI (vanilla HTML/CSS/JS)
├── .env                          # Environment variables (DB url, port, etc.)
├── .env.example                  # Template for environment variables
├── .gitignore
├── package.json
├── tsconfig.json
└── README.md                     # This file
```

---

## 4. Step-by-Step: How This Project Was Built

### Step 1 — Initialize the project
```bash
mkdir url-shortener && cd url-shortener
npm init -y
```

### Step 2 — Install dependencies
```bash
# Runtime dependencies
npm install express cors dotenv @prisma/client nanoid express-rate-limit

# Dev dependencies
npm install -D typescript ts-node-dev @types/express @types/node @types/cors prisma
```

**What each library does:**
- `express` — web server framework, handles routing & middleware
- `cors` — allows the frontend (different origin in some setups) to call the API
- `dotenv` — loads `.env` variables into `process.env`
- `@prisma/client` — auto-generated, type-safe database client
- `nanoid` — generates short, unique, URL-safe random IDs
- `express-rate-limit` — limits how many requests an IP can make in a time window
- `prisma` (CLI) — used for schema migrations and generating the client
- `typescript`, `ts-node-dev` — TypeScript compiler + auto-restarting dev server
- `@types/*` — TypeScript type definitions for plain JS libraries

### Step 3 — Configure TypeScript
Created `tsconfig.json` with `target: ES2020`, `module: commonjs`, `strict: true`,
`outDir: dist`, `rootDir: src`.

### Step 4 — Set up Prisma + database schema
```bash
npx prisma init --datasource-provider sqlite
```
This created `prisma/schema.prisma` and a `.env` file. Then defined the `Url` model:

```prisma
model Url {
  id          Int       @id @default(autoincrement())
  shortCode   String    @unique
  longUrl     String
  clicks      Int       @default(0)
  createdAt   DateTime  @default(now())
  expiresAt   DateTime?

  @@index([shortCode])
}
```

**Design decisions:**
- `shortCode` is `@unique` → database enforces no duplicate short codes
- `@@index([shortCode])` → fast lookups on redirect (the most frequent operation)
- `clicks` tracks analytics
- `expiresAt` is optional → supports temporary links

### Step 5 — Generate Prisma client & run migration
```bash
npx prisma generate
npx prisma migrate dev --name init
```
This creates `dev.db` (SQLite file) and generates TypeScript types matching the schema.

### Step 6 — Build the short code generator (`src/utils/generateShortCode.ts`)
Uses `nanoid(7)` — 7 characters from a 64-character URL-safe alphabet gives
~3.5 trillion possible combinations.

### Step 7 — Build the rate limiter (`src/middleware/rateLimiter.ts`)
Limits the `/api/shorten` endpoint to 20 requests/minute per IP using
`express-rate-limit`'s in-memory store.

### Step 8 — Build the controller (`src/controllers/urlController.ts`)
Five core functions:
1. `createShortUrl` — validates input URL, generates/checks short code, saves to DB
2. `redirectToLongUrl` — looks up short code, checks expiry, increments click count, redirects
3. `getUrlStats` — returns metadata for one short URL
4. `getAllUrls` — returns recent URLs for the dashboard
5. `deleteShortUrl` — removes a short URL

### Step 9 — Wire up routes (`src/routes/urlRoutes.ts`)
```
POST   /api/shorten          -> createShortUrl (rate-limited)
GET    /api/urls             -> getAllUrls
GET    /api/stats/:shortCode -> getUrlStats
DELETE /api/urls/:shortCode  -> deleteShortUrl
GET    /:shortCode           -> redirectToLongUrl
```

### Step 10 — Build the server entry point (`src/server.ts`)
- Loads `.env` with `dotenv`
- Sets up `cors()` and `express.json()` middleware
- Serves the static frontend from `public/`
- Mounts routes
- Adds a `/health` check endpoint
- Adds a catch-all 404 handler

### Step 11 — Build the frontend (`public/index.html`)
A single static page with:
- An input form to submit a long URL (+ optional custom alias)
- A results display showing the generated short URL
- A table listing recent URLs with click counts

### Step 12 — Run it
```bash
npm run dev
```
Visit `http://localhost:3000`

---

## 5. How to Run This Project (VS Code)

1. Open the `url-shortener` folder in VS Code
2. Open a terminal (`` Ctrl+` ``) and run:
   ```bash
   npm install
   npx prisma generate
   npx prisma migrate dev --name init
   npm run dev
   ```
3. Open `http://localhost:3000` in your browser
4. Test the API directly with curl:
   ```bash
   curl -X POST http://localhost:3000/api/shorten \
     -H "Content-Type: application/json" \
     -d '{"longUrl": "https://www.google.com"}'
   ```

---

## 6. Techniques & Concepts Used (Interview Talking Points)

### a) Short code generation
Used `nanoid` (random, URL-safe, base62-like alphabet). Discussed alternatives:
- **Counter + base62 encoding**: sequential IDs encoded to base62 — predictable but collision-free, needs a centralized/distributed ID generator at scale (e.g., Twitter Snowflake)
- **Hashing (MD5/SHA-256)**: deterministic but needs collision handling

### b) Database indexing
`shortCode` is indexed and unique — redirects (the hottest path) are O(1) lookups.

### c) Rate limiting
Implemented per-IP rate limiting on the write path (`/api/shorten`) to prevent abuse.
**Scaling discussion**: in-memory rate limiting breaks across multiple server
instances; the fix is a shared store (Redis) so all instances see the same counters.

### d) Caching strategy (documented, not implemented — good to discuss)
For a high-traffic system, the redirect lookup (`GET /:shortCode`) would be cached
in Redis:
```
1. Request comes in for /abc123
2. Check Redis cache for "abc123" -> if hit, redirect immediately
3. If miss, query Postgres, then populate Redis cache (with TTL)
4. This reduces DB load since most traffic hits a small set of "hot" URLs
   (Pareto principle — 80% of traffic to 20% of links)
```

### e) Async click tracking
Click counts are updated via a "fire-and-forget" promise so the redirect isn't
delayed. At larger scale, this would be replaced by pushing click events to a
message queue (Kafka/SQS) and aggregating asynchronously — avoids a DB write on
every single redirect.

### f) Expiration handling
URLs can have an `expiresAt` timestamp; expired links return `410 Gone`.

### g) Custom aliases vs random codes
Supports both — custom aliases are validated for format and uniqueness before insert.

---

## 7. Scaling This System (System Design Discussion)

If asked "how would this scale to millions of users":

1. **Database**: Move from SQLite → PostgreSQL with read replicas (reads >> writes for a URL shortener)
2. **Caching**: Add Redis in front of the DB for redirect lookups (as above)
3. **ID generation at scale**: Move from random nanoid to a distributed ID generator
   (e.g., Snowflake-style) if collision checks under heavy write load become a bottleneck
4. **Horizontal scaling**: Run multiple stateless Express instances behind a load
   balancer; move rate limiting to Redis so limits are shared across instances
5. **CDN/Edge redirects**: For extremely high read traffic, cache redirects at the
   edge (e.g., Cloudflare Workers) so most redirects never hit the origin server
6. **Analytics pipeline**: Move click tracking to an async queue + batch processor
   instead of synchronous DB writes

---

## 8. Possible Extensions (for resume bullet points)

- Add user authentication (JWT) so users can manage their own links
- Add QR code generation for each short URL
- Add a Redis caching layer (mentioned above) and measure latency improvement
- Add Dockerfile + docker-compose for Postgres + Redis + app
- Deploy to Render/Railway/AWS and add the live link to your resume
- Add unit tests (Jest) for the controller functions

---

## 9. Resume Bullet Point Examples

- "Built a URL shortener REST API using Node.js, Express, TypeScript, and Prisma ORM with SQLite/PostgreSQL, implementing collision-safe short-code generation (nanoid) and unique-indexed lookups for O(1) redirects."
- "Implemented per-IP rate limiting on write endpoints using express-rate-limit, with a documented migration path to a Redis-backed distributed limiter for horizontal scaling."
- "Designed a click-analytics tracking system with async update strategy to avoid blocking redirect latency, with a documented path to a message-queue-based aggregation pipeline."
