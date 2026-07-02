# URL Shortener — Project & Code Documentation

> **Read this first:** This document describes the project **exactly as it exists in the repo today** — no invented features. Where a section asks about something not present (React, authentication, unit tests, MongoDB, Zustand, Docker, CI/CD), I say so explicitly and explain (a) why it's reasonable that it's missing at this stage, and (b) how you'd add it. Treat those as **future-scope talking points**, not gaps to be embarrassed about.
>
> **This file covers implementation:** what was built, why each technology was chosen, how the code is organized, and how each feature works. For the **system-design / SDE-interview material** — formal requirements, back-of-envelope capacity estimation, CAP trade-offs, scalability, security, resume pitches, and interview Q&A — see **[SDE_INTERVIEW_PREP.md](SDE_INTERVIEW_PREP.md)**.

**Repo root:** `url-shortener/` · **Language:** TypeScript · **Stack:** Node.js + Express + Prisma + SQLite/PostgreSQL · **Frontend:** static HTML/CSS/vanilla JS · **Status:** single-commit MVP, not yet deployed, no automated tests

---

## Table of Contents

1. [Project Overview](#1-project-overview)
2. [Motivation & Design Decisions](#2-motivation--design-decisions)
3. [Full Tech Stack Breakdown](#3-full-tech-stack-breakdown)
4. [Folder Structure Deep Dive](#4-folder-structure-deep-dive)
5. [Database Design](#5-database-design)
6. [Frontend Deep Dive](#6-frontend-deep-dive)
7. [Backend Deep Dive](#7-backend-deep-dive)
8. [Core Features Deep Dive](#8-core-features-deep-dive)
9. [Testing & Debugging](#9-testing--debugging)
10. [Deployment](#10-deployment)
11. [Improvements / Future Scope](#11-improvements--future-scope)

> Companion document: **[SDE_INTERVIEW_PREP.md](SDE_INTERVIEW_PREP.md)** — System Design Framework, Architecture, Difficult Parts, Security, Performance, Scalability, Resume Explanation, Interview Questions, Code Walkthrough Guide.

---

## 1. Project Overview

### What it is (plain language)

It's a service that turns a long, ugly URL like
`https://example.com/products/category/shoes?ref=email&utm_campaign=summer2026`
into a short one like `http://localhost:3000/aB3xQ9z`. When someone visits the short link, the server looks up what it points to and instantly redirects them to the original page — while quietly counting how many times that link has been clicked.

Think of it like a **phone book, but for links**: you give it a long address, it hands you back a short "nickname," and it remembers the mapping so it can always send people to the right place.

### Problem statement

Long URLs are:
- Hard to share verbally, in print, or in space-constrained places (SMS, Twitter/X, business cards, QR codes)
- Ugly and untrustworthy-looking (tracking parameters, deep paths)
- Impossible to reuse consistently across campaigns without a way to track engagement

A URL shortener solves this by providing a **stable, short, memorable alias** for a destination, plus **click analytics** as a side benefit of owning the redirect step.

### Why this project was built

This project was built as a **system-design-focused portfolio piece** — it deliberately keeps the UI thin so that all the engineering effort goes into things that come up constantly in backend/SWE interviews:
- Generating unique, collision-resistant identifiers at scale
- Designing a database schema and choosing the right indexes for a read-heavy workload
- Handling the redirect as a hot path with predictable latency
- Rate limiting to prevent abuse
- Having a real, defensible answer to "how would you scale this to a million users?"

It's the same category of project as "Design TinyURL" / "Design Bitly," which is one of the most common system-design interview questions — so this repo doubles as a working reference implementation of that whiteboard answer. See **[SDE_INTERVIEW_PREP.md](SDE_INTERVIEW_PREP.md)** for the full system-design walkthrough: requirements, capacity estimation, CAP trade-offs, scalability, and interview Q&A.

### Real-world use case

Identical to production systems like **Bitly, TinyURL, Rebrandly, or a company's internal `go/` link service** (e.g., Google's internal `go/` links). Marketing teams use short links in campaigns and track click-through rates; internal tools teams use them so employees can remember `go/onboarding` instead of a long SharePoint URL.

### Target users

- **End users** pasting a long URL into the web UI to get a shareable short link
- **Developers / other services** calling the JSON API directly (`POST /api/shorten`) to programmatically generate short links (e.g., a marketing automation tool)
- **Link owners** checking click counts via the stats endpoint or the dashboard table

### Key features

| Feature | Where implemented |
|---|---|
| Shorten a long URL into a random short code | [`urlController.ts`](src/controllers/urlController.ts) → `createShortUrl` |
| Optional custom alias (e.g. `/my-brand`) | same function, `customCode` branch |
| Redirect short code → original URL | `redirectToLongUrl` |
| Click tracking (non-blocking) | `redirectToLongUrl`, fire-and-forget `prisma.url.update` |
| Optional link expiration (`expiresInDays`) | `createShortUrl` + `redirectToLongUrl` (410 Gone check) |
| Per-IP rate limiting on the write path | [`rateLimiter.ts`](src/middleware/rateLimiter.ts) |
| View recent links + click counts | `getAllUrls` + [`public/index.html`](public/index.html) dashboard table |
| Delete a short link | `deleteShortUrl` |
| Health check endpoint | [`server.ts`](src/server.ts) `/health` |

### High-level architecture summary

```
Browser (public/index.html)
        │  fetch() JSON over HTTP
        ▼
Express App (server.ts)
        │  middleware: cors → json parser → static files → routes
        ▼
Router (urlRoutes.ts)  ──rate limit on write path──▶ Controller (urlController.ts)
        │
        ▼
Prisma Client (db.ts, singleton)
        │
        ▼
SQLite (dev) — documented drop-in swap to PostgreSQL (prod)
```

It's a classic **3-tier monolith**: presentation (static HTML/JS) → application (Express controllers) → data (Prisma + relational DB), all running as a single Node process. There is no microservice split, no message queue, and no cache layer yet — and that's a deliberate, explainable scope choice for a project this size (see [Scalability Discussion in SDE_INTERVIEW_PREP.md](SDE_INTERVIEW_PREP.md#6-scalability-discussion)). A full request-lifecycle diagram and the redirect sequence diagram live in [System Architecture in SDE_INTERVIEW_PREP.md](SDE_INTERVIEW_PREP.md#2-system-architecture).

---

## 2. Motivation & Design Decisions

The most important interview skill this project trains is: **for every technology, know what problem it solves and what you'd lose by removing it.** Below is that reasoning for every major choice actually made in this repo.

### Why TypeScript over plain JavaScript

- **What it solves:** JavaScript fails silently at runtime when you pass the wrong shape of data (e.g., forgetting `longUrl` in a request body). TypeScript catches that at compile time.
- **Concretely in this repo:** [`urlController.ts`](src/controllers/urlController.ts) types every Express handler as `(req: Request, res: Response)`, so autocomplete and compiler errors catch typos like `req.boyd` instantly, and Prisma's generated types mean `url.shortCode` is guaranteed to exist and be a `string` — no guessing what a DB row looks like.
- **Tradeoff:** Extra build step (`tsc`), slightly more verbose code, and a learning curve. For a project this size, the payoff (fewer runtime surprises, self-documenting function signatures) outweighs the cost.

### Why Node.js (not Python/Java/Go) for the backend

- A URL shortener's hot path (`GET /:shortCode`) is **I/O-bound**, not CPU-bound: the server does almost no computation — it does one DB lookup and one redirect. Node's non-blocking, single-threaded event loop is built exactly for this workload (many concurrent I/O-bound requests, little CPU work).
- Secondary reason: the whole stack (frontend fetch calls, backend, tooling) can stay in one language (JS/TS), reducing context-switching for a solo project.
- **Tradeoff to know:** Node is single-threaded for JS execution — a genuinely CPU-heavy task (e.g., image processing) would block the event loop. Not a concern here since nothing in this app is CPU-bound.

### Why Express (not Fastify/NestJS/Koa)

- Express is the most widely recognized Node web framework — an interviewer can look at [`server.ts`](src/server.ts) and immediately understand the middleware chain without extra explanation.
- It's unopinionated and minimal: routing (`urlRoutes.ts`), middleware (`rateLimiter.ts`), and controllers stay as plain functions with no framework-specific decorators or DI container to explain.
- **Tradeoff:** Fastify is meaningfully faster and NestJS gives you structure (DI, modules) for free at larger scale. For a handful of endpoints, that structure would be overhead without benefit — Express is the right-sized tool here.

### Why Prisma ORM (not raw SQL / another ORM like TypeORM or Sequelize)

- **Type safety end-to-end:** `prisma.url.findUnique({ where: { shortCode } })` is fully typed — the compiler knows the shape of `url` afterward, catching typos in field names before runtime.
- **Migrations as code:** [`prisma/migrations/20260613085411_init/migration.sql`](prisma/migrations/20260613085411_init/migration.sql) is generated automatically from the schema, giving a reviewable, versioned history of every schema change instead of hand-written SQL migration files.
- **Database portability:** Swapping SQLite → PostgreSQL is a one-line change in [`prisma/schema.prisma`](prisma/schema.prisma) (`provider = "sqlite"` → `"postgresql"`) plus an updated `DATABASE_URL` — no rewriting of queries, because Prisma's query API is DB-agnostic.
- **Tradeoff:** Prisma's generated client adds a build step (`prisma generate`) and its query API is less flexible than hand-written SQL for very complex queries (deep joins, window functions) — you can drop to `$queryRaw` when needed, but that's an escape hatch, not the common path here.

### Why SQLite for development, PostgreSQL documented for production

This is a deliberate two-database strategy, visible directly in the schema:

```prisma
datasource db {
  // SQLite for easy local development — zero setup required.
  // For production, switch to: provider = "postgresql"
  provider = "sqlite"
  url      = env("DATABASE_URL")
}
```

- **SQLite in dev:** zero install, zero server process, the whole DB is one file (`prisma/dev.db`) — anyone can `git clone` and run the project in under a minute with no Postgres/Docker setup.
- **PostgreSQL in prod (documented, not yet wired up):** proper concurrent-write handling, read replicas, connection pooling, and the ability to run `EXPLAIN ANALYZE` and add advanced indexes — all things SQLite is not built for at scale (SQLite's single-writer lock becomes a bottleneck under concurrent writes).
- **Why not MongoDB / a NoSQL store:** the data here is a single, simple, strongly-typed record (`Url`) with **no nested or variable-shape data** and a hard uniqueness constraint on `shortCode`. A relational DB gives you that uniqueness constraint and an index natively and for free. NoSQL's main selling points — flexible schema, horizontal write scaling for huge unstructured datasets — aren't needed here; a relational DB is the simpler, more correct default until there's a specific reason (e.g., extreme write volume needing sharding) to move away from it.

### Why nanoid for short code generation (not UUID or a counter)

Covered in depth in [Section 8](#8-core-features-deep-dive), but briefly: nanoid produces short (7-char), URL-safe, random, collision-resistant IDs — a UUID (36 chars) would defeat the purpose of a *short* URL, and a naive auto-increment counter is simple but predictable/guessable and reveals total link volume.

### Why express-rate-limit (not a custom solution)

It's a small, well-tested, purpose-built middleware that plugs directly into Express's middleware chain (`router.post("/api/shorten", createUrlLimiter, createShortUrl)`). Writing rate limiting from scratch (tracking timestamps per IP, expiring old entries) is a solved problem — reinventing it adds risk without adding learning value proportional to the effort.

### Why a static HTML/CSS/vanilla-JS frontend (not React/Vue/Angular)

- **No frontend framework is used in this project** — `public/index.html` is a single static file with inline `<style>` and `<script>` tags, served directly by Express's `express.static()` middleware.
- **Why:** the project's stated purpose is to demonstrate *backend* system-design skills (ID generation, indexing, rate limiting, scaling strategy). A full SPA framework, build pipeline (Vite/Webpack), and component tree would add surface area to explain without adding backend-engineering signal — it would dilute the story rather than strengthen it.
- **What this means for interviews:** if asked "why React over Vue/Angular," the honest and correct answer is *"I intentionally didn't use one — this project is scoped to showcase backend/system-design skills, so the frontend is deliberately minimal."* That is a legitimate, defensible scoping decision, not a gap. If you want to demonstrate frontend framework skills, that's explicitly listed as a **future extension** in [Section 11](#11-improvements--future-scope), not a claim you should make about the current code.
- Similarly: **there is no Zustand/Redux/Context state management** in this project, because there is no component tree to share state across — the entire client-side "state" is a handful of DOM element values read directly with `document.getElementById(...).value` in `public/index.html`.

### Alternative approaches considered (and why not taken, for this scope)

| Alternative | Why not chosen (for this project's scope) |
|---|---|
| Microservices (separate shortening service, redirect service, analytics service) | Massive overkill for current traffic/team-of-one; adds network hops, deployment complexity, and distributed-systems failure modes with no current benefit. Revisit only if a specific bottleneck demands independent scaling of one piece. |
| GraphQL API | REST is simpler to reason about for 5 CRUD-shaped endpoints; GraphQL's benefits (flexible querying, avoiding over-fetching) matter more with many resource types and diverse clients — not the case here. |
| Serverless functions (AWS Lambda per route) | Would remove the always-on Node process, but introduces cold starts (bad for a latency-sensitive redirect path) and more infra complexity than a single Express app for this scale. |
| NoSQL (MongoDB/DynamoDB) | See above — the data is simple, relational, and benefits from a native uniqueness constraint; no schema flexibility is needed. |

---

## 3. Full Tech Stack Breakdown

### Backend / Runtime

**Node.js** — JavaScript runtime built on Chrome's V8 engine.
- *Why used:* Non-blocking I/O model fits a read-heavy redirect service.
- *Where:* Runs the entire `src/` application via `ts-node-dev` (dev) or `node dist/server.js` (prod, after `tsc` build).
- *Problem solved:* Lets JavaScript run outside the browser, as a server.
- *Advantages:* Huge ecosystem (npm), single language across stack, great for I/O-bound workloads.
- *Limitations:* Single-threaded execution — a CPU-bound task would block the event loop (not an issue in this app).

**TypeScript** (`^5.5.4`) — typed superset of JavaScript, compiled via `tsc`.
- *Where:* All of `src/**/*.ts`; configured in [`tsconfig.json`](tsconfig.json) (`strict: true`, target `ES2020`, `outDir: dist`).
- *Problem solved:* Catches type errors (wrong argument types, typo'd property names) at compile time instead of in production.
- *Advantages:* Better autocomplete/refactoring safety, self-documenting function signatures, works natively with Prisma's generated types.
- *Limitations:* Adds a compile step; types can be bypassed with `any` if discipline slips (not done in this codebase — every handler is typed).

**Express.js** (`^4.19.2`) — minimal web application framework.
- *Where:* [`server.ts`](src/server.ts) creates the app; [`urlRoutes.ts`](src/routes/urlRoutes.ts) defines routes.
- *Problem solved:* Provides routing, middleware chaining, and request/response abstractions on top of Node's raw `http` module.
- *Advantages:* Minimal, huge community, easy to explain line-by-line in an interview.
- *Limitations:* No built-in structure for larger apps (no DI, no module system) — fine at this scale, would need discipline or a framework like NestJS at much larger scale.

**ts-node-dev** (`^2.0.0`, dev dependency) — auto-restarting TypeScript execution for development.
- *Where:* `npm run dev` script → `ts-node-dev --respawn --transpile-only src/server.ts`.
- *Problem solved:* Restarts the server automatically on file changes without a manual `tsc` + `node` cycle every time.
- *Advantages:* Fast iteration loop; `--transpile-only` skips full type-checking on every restart for speed.
- *Limitations:* `--transpile-only` means type errors won't stop the dev server — you still need `npm run build` (`tsc`) to catch them before shipping.

### Database & ORM

**Prisma** (`^5.18.0`, `@prisma/client` + `prisma` CLI) — next-generation ORM.
- *Where:* Schema in [`prisma/schema.prisma`](prisma/schema.prisma); generated client wrapped as a singleton in [`src/config/db.ts`](src/config/db.ts); used throughout [`urlController.ts`](src/controllers/urlController.ts).
- *Problem solved:* Type-safe database access without hand-writing SQL for common CRUD operations; manages schema migrations.
- *Advantages:* Autocomplete for queries, compile-time safety, DB-agnostic query API (SQLite ↔ PostgreSQL ↔ MySQL with minimal changes), auto-generated migration SQL.
- *Limitations:* An abstraction layer — very complex queries (deep aggregations, recursive CTEs) sometimes need `$queryRaw`; adds a `prisma generate` build step.

**SQLite** (dev database, file `prisma/dev.db`) — embedded, file-based relational database.
- *Problem solved:* Zero-setup local persistence — no separate DB server process needed to run the project.
- *Advantages:* Instant setup, portable single-file DB, perfect for local dev/demos.
- *Limitations:* Single-writer lock (poor concurrent write throughput), not suited for a real multi-instance production deployment — hence the documented PostgreSQL migration path.

**PostgreSQL** (documented production target, not yet wired up) — object-relational database.
- *Problem solved (once adopted):* Handles concurrent writes correctly, supports read replicas, advanced indexing (partial/expression indexes), and full `EXPLAIN ANALYZE` query planning.
- *Advantages:* Production-grade reliability, strong consistency, mature tooling.
- *Limitations:* Requires a running DB server (or managed service) — more setup than SQLite.

### Utility Libraries

**nanoid** (`^3.3.7`) — tiny, URL-safe unique ID generator.
- *Where:* [`src/utils/generateShortCode.ts`](src/utils/generateShortCode.ts).
- *Problem solved:* Generates the actual short code (e.g., `aB3xQ9z`) used in the URL path.
- *Advantages:* Cryptographically strong randomness, URL-safe alphabet by default (`A-Za-z0-9_-`), smaller and faster than `uuid`.
- *Limitations:* Purely random — needs a uniqueness check against the DB before insert (handled via a retry loop in `createShortUrl`); does not guarantee global uniqueness by itself (though collision odds at 7 chars are astronomically low until billions of rows — see the capacity estimate in [SDE_INTERVIEW_PREP.md, Section 1](SDE_INTERVIEW_PREP.md#1-system-design-framework-requirements-capacity-estimation--trade-offs)).

**cors** (`^2.8.5`) — Express middleware to enable Cross-Origin Resource Sharing.
- *Where:* `app.use(cors())` in [`server.ts`](src/server.ts).
- *Problem solved:* Without it, a browser would block API calls made from a different origin than the API server (relevant if the frontend were ever hosted separately from the backend).
- *Advantages:* One-line, standards-based fix for a real browser security restriction.
- *Limitations:* Currently configured wide-open (`cors()` with no options = allow all origins) — fine for a public API with no auth/cookies, but should be locked down to specific origins if credentials or private data are ever involved (see [Security Considerations in SDE_INTERVIEW_PREP.md](SDE_INTERVIEW_PREP.md#4-security-considerations)).

**dotenv** (`^16.4.5`) — loads environment variables from a `.env` file into `process.env`.
- *Where:* `dotenv.config()` at the top of [`server.ts`](src/server.ts); variables defined in `.env` / [`.env.example`](.env.example) (`DATABASE_URL`, `PORT`, `BASE_URL`, rate-limit settings).
- *Problem solved:* Keeps configuration (and eventually secrets) out of source code, and lets dev/prod use different values without code changes.
- *Advantages:* Simple, standard convention (12-factor app config).
- *Limitations:* Does not encrypt or manage secrets — for real production secrets you'd use a secret manager (AWS Secrets Manager, Doppler, etc.), not a plaintext `.env` file.

**express-rate-limit** (`^7.4.0`) — request rate-limiting middleware for Express.
- *Where:* [`src/middleware/rateLimiter.ts`](src/middleware/rateLimiter.ts), applied only to `POST /api/shorten`.
- *Problem solved:* Prevents a single client from spamming the link-creation endpoint (abuse, DB flooding).
- *Advantages:* Simple config (`windowMs`, `max`), returns standard `RateLimit-*` headers, easy to swap the storage backend.
- *Limitations:* Default store is **in-memory** — this breaks correctness the moment you run more than one server instance (each instance has its own counter). The code comments in `rateLimiter.ts` explicitly document the fix (Redis-backed store) as a known, deferred improvement.

### Authentication / Authorization

**Not implemented.** There is no login, no user accounts, no API keys, and no per-user ownership of links — every link is globally visible and globally deletable via the API. This is a conscious scope boundary for an MVP focused on the shortening/redirect mechanics, not a bug. See [Security Considerations in SDE_INTERVIEW_PREP.md](SDE_INTERVIEW_PREP.md#4-security-considerations) and [Section 11](#11-improvements--future-scope) for what a real implementation would add (JWT-based auth, a `User` table, `userId` foreign key on `Url`, ownership checks in `deleteShortUrl`/`getUrlStats`).

### APIs

A single **REST/JSON API** exposed by the Express server itself (no separate API gateway, no GraphQL). Fully documented in [Section 7](#7-backend-deep-dive).

### State Management

**None on the frontend** — no React, so no `useState`/Context/Zustand/Redux exists in this codebase. Client-side "state" is just values read from and written to the DOM directly in `public/index.html`'s inline `<script>` block (e.g., `document.getElementById('longUrl').value`).

On the backend, the closest thing to "state" is the **Prisma client singleton** ([`db.ts`](src/config/db.ts)) — one shared connection pool object reused across all requests instead of instantiating a new `PrismaClient` per request (which would exhaust DB connections under load).

### Deployment / Dev Tools

- **npm** — package manager and script runner (`npm run dev`, `npm run build`, `npm start`).
- **TypeScript Compiler (`tsc`)** — compiles `src/**/*.ts` → `dist/**/*.js` for production (`npm run build`).
- **Prisma CLI** — `prisma generate` (build the typed client) and `prisma migrate dev` (apply schema migrations, used to produce [`prisma/migrations/20260613085411_init/migration.sql`](prisma/migrations/20260613085411_init/migration.sql)).
- **No Dockerfile, no CI/CD pipeline, and no hosting configuration exist in this repo yet** — deployment today is manual (`npm install && npm run build && npm start` on any Node host). This is called out explicitly (not glossed over) in [Section 10](#10-deployment) and [Section 11](#11-improvements--future-scope).

### Testing

**Not implemented.** There is no test runner (Jest/Vitest/Mocha) in `package.json`, and no `*.test.ts` files exist in the repo. All verification so far has been manual (via the web UI and `curl`, per the README). This is the single most important gap to be upfront about in an interview — see [Section 9](#9-testing--debugging) for how to talk about it and what you'd add first.

---

## 4. Folder Structure Deep Dive

```
url-shortener/
├── src/
│   ├── server.ts                 # Composition root: builds and starts the Express app
│   ├── config/
│   │   └── db.ts                 # Prisma client singleton
│   ├── controllers/
│   │   └── urlController.ts      # All business logic (5 handler functions)
│   ├── routes/
│   │   └── urlRoutes.ts          # URL → handler mapping, rate-limit wiring
│   ├── middleware/
│   │   └── rateLimiter.ts        # express-rate-limit configuration
│   └── utils/
│       └── generateShortCode.ts  # nanoid wrapper + design-decision documentation
├── prisma/
│   ├── schema.prisma             # Single source of truth for the DB schema
│   ├── dev.db                    # SQLite database file (gitignored in spirit; present locally)
│   └── migrations/
│       ├── migration_lock.toml   # Tracks which DB provider migrations were generated for
│       └── 20260613085411_init/
│           └── migration.sql     # Auto-generated SQL for the initial `Url` table + indexes
├── public/
│   └── index.html                # Entire frontend: HTML + inline CSS + inline vanilla JS
├── .env                          # Local environment variables (not committed with real secrets)
├── .env.example                  # Template documenting required env vars
├── package.json                  # Dependencies + npm scripts
├── tsconfig.json                 # TypeScript compiler configuration
├── PROJECT_DOCUMENTATION.md      # This file — implementation-level documentation
├── SDE_INTERVIEW_PREP.md         # System-design & interview-prep companion document
└── README.md                     # Existing build-log-style documentation
```

### Why this structure (the reasoning, not just the layout)

This follows a **layered/MVC-ish architecture** — each folder represents one *responsibility*, not one *feature*. For a project with a single resource (`Url`), this is the right granularity: a "feature-folder" structure (`features/shorten/`, `features/redirect/`) would be premature — it only pays off once you have several independent resources that don't share code.

| Folder | Purpose | Why it exists as a separate folder |
|---|---|---|
| `config/` | Cross-cutting setup (currently just the DB client) | Isolates "how we connect to infrastructure" from "what we do with it" — if Redis or another service were added later, its client would live here too |
| `controllers/` | Request handling + business logic | Keeps HTTP concerns (reading `req.body`, writing `res.json`) bundled with the logic that decides *what* to do — appropriate at this scale; a larger app would split business logic into a separate `services/` layer that controllers call into, so logic is reusable outside of an HTTP request context |
| `routes/` | Declares *which* URL triggers *which* controller function, and applies route-specific middleware (rate limiting) | Separating this from controllers means you can see the entire API surface (all endpoints) in one file without reading implementation details |
| `middleware/` | Cross-request behavior that isn't specific to one route's business logic | Rate limiting applies *around* a handler, not *inside* it — Express's middleware pattern is the natural place for this |
| `utils/` | Pure, reusable helper functions with no dependency on Express or the DB | `generateShortCode.ts` doesn't know about HTTP or Prisma — it's independently testable in isolation (even though no test currently exercises it) |

### Why there's no `services/` layer yet

In a larger app, you'd typically insert a `services/urlService.ts` between the controller and Prisma, so the controller only handles HTTP (parsing, status codes) and the service holds pure business logic (validation, retry logic, expiry rules) callable from anywhere — not just an Express request. Right now, `urlController.ts` does both jobs directly. This is a reasonable simplification at 5 endpoints; it's flagged as the first refactor to do if the controller keeps growing (see [Section 11](#11-improvements--future-scope)).

### Why there's no `models/` folder

Prisma auto-generates the typed model (`PrismaClient`'s `url` property and its associated TypeScript types) directly from `schema.prisma` — there's no hand-written model file to maintain, which is one of Prisma's core value propositions over ORMs like Sequelize where you write model classes by hand.

---

## 5. Database Design

### Schema (from `prisma/schema.prisma`)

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

### ER Diagram

```mermaid
erDiagram
    Url {
        Int id PK "autoincrement"
        String shortCode UK "unique + indexed"
        String longUrl "the original destination"
        Int clicks "default 0, incremented on redirect"
        DateTime createdAt "default now()"
        DateTime expiresAt "nullable — null means never expires"
    }
```

There's currently **one table**. That's not an oversight — a URL shortener's core domain genuinely is a single entity (a mapping from code → destination), and adding tables prematurely (e.g., a `Click` table logging every individual click, a `User` table) is exactly the kind of speculative complexity worth avoiding until a real feature requires it. [Section 11](#11-improvements--future-scope) discusses when you *would* add more tables.

### Field-by-field reasoning

| Field | Type | Why this design |
|---|---|---|
| `id` | `Int @id @default(autoincrement())` | Internal primary key. Never exposed in API responses or URLs — `shortCode` is the public identifier. Keeping them separate means you could regenerate/rotate short codes without changing the row's true identity, and integer PKs are cheaper to index/join than strings. |
| `shortCode` | `String @unique` | The public-facing identifier used in the URL path. `@unique` makes the database itself enforce "no two links share a code" — this constraint can't be bypassed even by a bug in application code, which is a stronger guarantee than an application-level check alone. |
| `longUrl` | `String` | The destination. No `@unique` — the same long URL is allowed to have multiple different short codes (e.g., two campaigns pointing to the same landing page need separate click counts). |
| `clicks` | `Int @default(0)` | Denormalized counter, updated via atomic `increment` on every redirect. Chosen over counting rows in a separate `Click` table because a single UPDATE is far cheaper than a COUNT(*) aggregate query on every stats lookup — a deliberate normalization tradeoff (see below). |
| `createdAt` | `DateTime @default(now())` | Set once at insert time by the database; used to order the "recent URLs" dashboard list (`orderBy: { createdAt: "desc" }`). |
| `expiresAt` | `DateTime?` (nullable) | Optional — `null` means the link never expires. Nullable fields model "this attribute doesn't always apply" more honestly than a sentinel value like a far-future date would. |

### The one index that matters: `@@index([shortCode])`

```sql
-- from migration.sql
CREATE UNIQUE INDEX "Url_shortCode_key" ON "Url"("shortCode");
CREATE INDEX "Url_shortCode_idx" ON "Url"("shortCode");
```

Note there are actually **two** indexes on `shortCode` in the generated migration: the implicit unique index Prisma always creates for a `@unique` field, and the explicit `@@index([shortCode])` the schema declares. In practice the unique index alone is already usable for lookups, so the explicit `@@index` is redundant here (Postgres/SQLite would use the unique index for equality lookups regardless) — worth knowing as a *"if I revisited this, I'd remove the redundant explicit index"* talking point, but harmless as-is.

**Why this index matters:** `redirectToLongUrl` — the single most frequently called function in the entire app — does `prisma.url.findUnique({ where: { shortCode } })`. Without an index, that's a full table scan (O(n)) on every single redirect. With the unique index (a B-tree under the hood), it's an O(log n) lookup. For a table that could grow to millions of rows, this is the difference between a system that stays fast and one that degrades linearly with data volume — this single design decision is the crux of the "make the hot path fast" story for this project.

### Normalization considerations

The schema is already in **3rd Normal Form** — every non-key column depends only on the primary key, there's no repeating group, and there's no transitive dependency. The one intentional denormalization is `clicks` as a running counter instead of deriving it from a `Click` log table via `COUNT(*)`:

- **Normalized alternative:** a `Click(id, urlId, clickedAt, ipHash, ...)` table, with `clicks` computed as `COUNT(*) WHERE urlId = ?`.
- **Why the denormalized counter was chosen instead:** the redirect path is the hottest, most latency-sensitive path in the app — doing a cheap atomic `UPDATE ... SET clicks = clicks + 1` is far faster than inserting a full click-event row on every single redirect, and a simple counter is all the current dashboard needs (total clicks per link, not click timestamps/geography/referrer).
- **When you'd switch:** the moment you need per-click detail (when did clicks happen, from where, referrer breakdown) — at that point you'd add a `Click` table *in addition to* the counter (keep the fast counter for the hot path, add the detailed log for analytics, and reconcile/aggregate asynchronously — this is exactly the "message queue + async aggregation" idea already called out in the code comments in `urlController.ts`).

### Performance considerations

- **Reads vastly outnumber writes** in a URL shortener (every redirect is a read; a link is created once but clicked many times) — this is the standard justification for eventually adding read replicas and/or a cache layer (see [Performance Optimizations in SDE_INTERVIEW_PREP.md](SDE_INTERVIEW_PREP.md#5-performance-optimizations)) rather than optimizing for write throughput. The capacity math backing this (~193 writes/sec vs. ~19,300 reads/sec at textbook scale) is worked out in [SDE_INTERVIEW_PREP.md, Section 1](SDE_INTERVIEW_PREP.md#1-system-design-framework-requirements-capacity-estimation--trade-offs).
- `getAllUrls` uses `take: 50` to cap the result set — an unbounded `findMany()` on a growing table would become slower and more memory-hungry over time; capping plus `orderBy` is a basic form of pagination (though not cursor/offset-based pagination yet — see [Section 11](#11-improvements--future-scope)).

---

## 6. Frontend Deep Dive

**Important scope note:** there is no React (or any framework) in this project. This section explains the *actual* vanilla implementation in [`public/index.html`](public/index.html), and maps the requested React concepts (`useState`, `useEffect`, hooks, memoization) to their closest real equivalents in this codebase so you can speak to the underlying concepts either way in an interview.

### UI architecture

A single static HTML file with three parts:
1. **Inline `<style>`** — a dark-themed, single-column layout, no CSS framework (no Tailwind/Bootstrap).
2. **HTML structure** — one form (long URL input + optional custom alias input + submit button), a result/error display area, and a table for recent links.
3. **Inline `<script>`** — plain JavaScript functions calling the backend via `fetch`.

There is no build step for the frontend (no bundler, no JSX, no transpilation) — the browser runs the JS exactly as written.

### "Component hierarchy" (there isn't one — and why that's fine here)

Because this isn't a component-based framework, there's no tree of reusable components — just one flat page. If this were rewritten in React, the natural decomposition would be:
- `<ShortenForm />` (owns the two input values and calls the API on submit)
- `<ResultBanner />` (shows the generated short URL or an error)
- `<RecentLinksTable />` (fetches and renders the `getAllUrls` list)

That's a legitimate thing to sketch on a whiteboard if asked "how would you structure this in React" — but be clear that it's a hypothetical, not something implemented here.

### "State management" — mapped to what actually exists

| React concept | What this codebase does instead |
|---|---|
| `useState` for form inputs | Reads values directly from the DOM on submit: `document.getElementById('longUrl').value` — the DOM *is* the state, there's no JS variable mirroring it |
| `useEffect` on mount (e.g., "fetch data when component loads") | `loadUrls()` is called once, unconditionally, at the bottom of the `<script>` block — the direct imperative equivalent of `useEffect(() => { loadUrls() }, [])` |
| Re-render on state change | After a successful shorten, the code manually calls `loadUrls()` again to refresh the table — imperative DOM re-rendering (clearing `tbody.innerHTML` and rebuilding rows) instead of a framework diffing a virtual DOM |
| Custom hooks | N/A — logic is just two plain functions, `shortenUrl()` and `loadUrls()` |
| Context / Zustand | N/A — no state is shared across "components" because there are no components; everything lives in one script scope |
| Memoization (`useMemo`/`React.memo`) | N/A — not relevant without a component re-render model; the DOM is only touched when data actually changes (after a fetch resolves) |

### Walkthrough of the actual logic (`public/index.html`)

**`shortenUrl()`** — triggered by the button's `onclick`:
1. Reads and trims `longUrl` and `customCode` from the two inputs.
2. Hides any previous error/result banners.
3. Client-side check: if `longUrl` is empty, shows an inline error and returns early — a cheap first line of validation before even hitting the network (the backend re-validates regardless, since client-side checks can always be bypassed).
4. `fetch('/api/shorten', { method: 'POST', ... })` with a JSON body.
5. On non-`ok` response, shows the server's `error` message (or a generic fallback) in the error banner.
6. On success, displays the returned `shortUrl` as a clickable link, clears the inputs, and calls `loadUrls()` to refresh the table.
7. Wraps the whole thing in `try/catch` to handle network failures (server down, no connection) with a generic "Failed to connect to server" message.

**`loadUrls()`** — called on page load and after every successful shorten:
1. `fetch('/api/urls')`.
2. Clears the table body (`tbody.innerHTML = ''`).
3. Rebuilds one `<tr>` per URL, truncating long URLs to 40 characters with `...` (full URL kept in the `title` attribute as a hover tooltip) and linking the short code to the actual redirect endpoint (`/${u.shortCode}`).

### Forms & validation

Validation is **layered**, which is the correct pattern even for a tiny app: a cheap, fast client-side check (is the field non-empty?) improves UX by failing instantly without a network round trip, while the **authoritative** check — is this a real `http`/`https` URL, is the custom code well-formed, is it actually unique — happens server-side in `urlController.ts`, because client-side validation can always be bypassed (disabled JS, direct `curl` calls, malicious clients).

### API integration

Every call is a same-origin relative-path `fetch()` (`/api/shorten`, `/api/urls`) — because Express serves this HTML file itself via `express.static`, there's no CORS boundary being crossed in practice today, even though the server has `cors()` enabled (useful if the frontend were ever split out to its own host/CDN later).

### Re-render optimization

Not applicable in the React sense (no virtual DOM diffing to optimize). The one real perf-relevant choice: `loadUrls()` fully rebuilds the table's `innerHTML` rather than doing incremental DOM patches — acceptable given the table is capped at 50 rows (`take: 50` server-side) and refreshes are infrequent (only on page load and after a new link is created).

---

## 7. Backend Deep Dive

### Server setup (`src/server.ts`)

```
dotenv.config()                          // load .env into process.env
app.use(cors())                          // allow cross-origin requests
app.use(express.json())                  // parse JSON request bodies into req.body
app.use(express.static(".../public"))    // serve public/index.html and any static assets
app.use("/", urlRoutes)                  // mount all API + redirect routes
app.get("/health", ...)                  // liveness check
app.use((_req, res) => 404)              // catch-all for unmatched routes
app.listen(PORT, ...)
```

Middleware order matters here and is worth being able to explain: `express.json()` must run before any route handler that reads `req.body` (otherwise `req.body` is `undefined`), and the catch-all 404 handler must be registered **last**, after every real route — Express matches middleware/routes in registration order, so anything after the catch-all would never be reached.

### Why a `/health` endpoint exists

A near-universal convention for deployment platforms (Render, Railway, AWS ELB, Kubernetes) and for load balancers ([SDE_INTERVIEW_PREP.md, Section 1](SDE_INTERVIEW_PREP.md#1-system-design-framework-requirements-capacity-estimation--trade-offs)) to programmatically verify "is this instance alive and should traffic be routed to it?" — returns a simple JSON status + timestamp, deliberately with zero dependencies on the database, so it reflects whether *the Node process itself* is up (a DB-down scenario is a separate failure mode you'd want to distinguish, not conflate with "server is dead").

### Middleware

1. **`cors()`** (global) — see [Section 3](#3-full-tech-stack-breakdown).
2. **`express.json()`** (global) — parses `Content-Type: application/json` request bodies.
3. **`express.static(...)`** (global) — serves `public/` for any path not otherwise matched by a route (e.g., `GET /` returns `index.html`).
4. **`createUrlLimiter`** (route-specific, only on `POST /api/shorten`) — see below.

### Routing (`src/routes/urlRoutes.ts`)

| Method | Path | Handler | Rate limited? |
|---|---|---|---|
| POST | `/api/shorten` | `createShortUrl` | ✅ 20 req/min/IP |
| GET | `/api/urls` | `getAllUrls` | ❌ |
| GET | `/api/stats/:shortCode` | `getUrlStats` | ❌ |
| DELETE | `/api/urls/:shortCode` | `deleteShortUrl` | ❌ |
| GET | `/:shortCode` | `redirectToLongUrl` | ❌ |

**Route-ordering note worth knowing cold:** `GET /:shortCode` is a catch-all wildcard route. It's registered *after* the more specific `/api/...` routes, which is required — Express matches top-to-bottom, so if the wildcard were registered first, a request to `/api/urls` would incorrectly match `:shortCode = "api"` — actually, in this router, the `/api/*` paths and `/:shortCode` don't literally collide because `/api/urls` has two path segments and `/:shortCode` only matches one segment — but the *general principle* (specific routes before wildcards) is still exactly why the router file lists `/api/*` routes first. This is a great "explain routing order" interview moment.

### Controllers — full endpoint-by-endpoint reference

#### `POST /api/shorten`

**Purpose:** Create a new short URL.
**Request body:** `{ longUrl: string, customCode?: string, expiresInDays?: number }`

**Logic flow:**
```
1. Validate longUrl is present and a string           → 400 if not
2. Validate longUrl is a real http(s) URL (new URL())  → 400 if not
3. If customCode provided:
     a. Validate format: /^[a-zA-Z0-9_-]{3,20}$/       → 400 if not
     b. Check uniqueness via findUnique                → 409 if taken
   Else:
     a. Generate a candidate via nanoid(7)
     b. Loop up to 5 times, re-generating on collision  → 500 if 5 collisions in a row
4. Compute expiresAt from expiresInDays, if provided
5. prisma.url.create({ shortCode, longUrl, expiresAt })
6. Return 201 with { shortCode, shortUrl, longUrl, createdAt, expiresAt }
```

**Response codes:** `201` created · `400` invalid input · `409` alias taken · `500` unexpected error / exhausted collision retries.

#### `GET /:shortCode`

**Purpose:** Redirect to the original URL and count the click. This is the hot path.

```
1. findUnique({ where: { shortCode } })                → 404 if not found
2. If expiresAt is set and in the past                  → 410 Gone
3. res.redirect(url.longUrl)                             → sent immediately (302)
4. (not awaited) prisma.url.update({ clicks: increment(1) }).catch(logError)
```

#### `GET /api/stats/:shortCode`

**Purpose:** Return full metadata (including click count) for one short URL — powers a "how is my link doing" lookup.
`404` if not found; otherwise `200` with the raw row.

#### `GET /api/urls`

**Purpose:** List the 50 most recent links, newest first — powers the dashboard table.
No pagination cursor (see [Section 11](#11-improvements--future-scope)); always the latest 50.

#### `DELETE /api/urls/:shortCode`

**Purpose:** Remove a short URL entirely.
`404` if it doesn't exist, `200` with a confirmation message otherwise.

**Note (worth naming as a real gap):** there's no ownership check — *anyone* who knows a `shortCode` can delete it via this endpoint, because there's no authentication layer yet. This is a direct, honest consequence of the "no auth" scope decision (see [Security Considerations in SDE_INTERVIEW_PREP.md](SDE_INTERVIEW_PREP.md#4-security-considerations)).

### Error handling pattern

Every controller function follows the same shape: `try { ... } catch (err) { console.error(...); return res.status(500).json({ error: "Internal server error" }) }`. This is a simple, consistent pattern appropriate at this scale. At a larger scale, you'd centralize this into Express error-handling middleware (a single `app.use((err, req, res, next) => ...)` at the bottom of the middleware chain) so controllers can just `throw` and not repeat the same `try/catch` boilerplate in every function — a good, low-risk refactor to mention as a next step.

### Business logic worth highlighting

- **Retry-on-collision loop** for random short codes (max 5 attempts) — a pragmatic, simple way to guarantee uniqueness without a distributed coordination system, appropriate given how astronomically unlikely a collision is at 7 nanoid characters.
- **Fire-and-forget click tracking** — already covered in [System Architecture in SDE_INTERVIEW_PREP.md](SDE_INTERVIEW_PREP.md#2-system-architecture) and [Section 8](#8-core-features-deep-dive), the standout "systems thinking" decision in the code.
- **Dual short-code strategies** (random vs. custom) sharing one insert path but different validation branches.

---

## 8. Core Features Deep Dive

### Feature: Short code generation & collision handling

**Problem solved:** Need a compact, unique, URL-safe identifier for every link, generated fast enough to not slow down link creation, with negligible chance of collision.

**Implementation** ([`generateShortCode.ts`](src/utils/generateShortCode.ts)):
```ts
export const generateShortCode = (length: number = 7): string => {
  return nanoid(length);
};
```
`nanoid`'s default alphabet has 64 URL-safe characters. At 7 characters, that's `64^7 ≈ 4.4 × 10^12` (≈4.4 trillion) possible codes. Using the birthday-paradox approximation, you'd need roughly the square root of that (~2.1 million codes generated) before a 50% chance of any collision — and at the textbook capacity-estimate scale worked out in [SDE_INTERVIEW_PREP.md, Section 1](SDE_INTERVIEW_PREP.md#1-system-design-framework-requirements-capacity-estimation--trade-offs) (30 billion codes over 5 years), this alphabet/length combination still has enormous headroom. For a portfolio/demo-scale project, collisions are a non-issue in practice, but the code doesn't just *assume* that: `createShortUrl` still defensively checks uniqueness and retries (up to 5 times) before failing loudly with a 500, rather than silently overwriting an existing mapping.

**Alternatives considered and documented directly in code comments:**
1. **Counter + base62 encoding** (auto-increment ID → base62 string): guarantees no collisions and is simple, but is *predictable* (sequential, guessable — someone could enumerate all links by incrementing) and reveals total link volume to any outside observer. At scale, it also needs a centralized or distributed ID generator (e.g., Twitter's Snowflake) if you shard the database, because auto-increment doesn't work cleanly across multiple DB writers.
2. **Hash-based** (MD5/SHA-256 of the long URL, truncated): deterministic — the same input always produces the same short code, which could be a feature (dedup identical URLs automatically) — but truncating a hash reintroduces collision risk and needs its own resolution strategy (append a disambiguating suffix, re-hash with a salt, etc.).

**Why nanoid won here:** best balance of simplicity, non-predictability (can't be enumerated/scraped), and no need for centralized coordination — the right tradeoff for this project's scale and threat model.

### Feature: Custom aliases

**Problem solved:** Users/brands often want a memorable, on-brand short code (`/black-friday`) instead of a random string.

**Implementation:** In `createShortUrl`, if `customCode` is present, it takes a different validation branch: regex-checked for allowed characters and length (`/^[a-zA-Z0-9_-]{3,20}$/`), then checked for uniqueness with the exact same `findUnique` used for redirects (reusing the indexed lookup) — returning `409 Conflict` if taken, which is the semantically correct HTTP status for "this resource already exists and conflicts with your request."

**Edge case handled:** a custom alias that happens to collide with an existing random code (or vice versa) — because both live in the same `shortCode` column with a single `@unique` constraint, there's no possibility of a random code and a custom alias silently colliding; the database guarantees it.

### Feature: Redirect + async click tracking

**Problem solved:** The core value of the product (make link `X` take you to page `Y`), while also capturing analytics — without making analytics slow down the thing users actually came for.

**Implementation walkthrough:**
```ts
prisma.url
  .update({ where: { shortCode }, data: { clicks: { increment: 1 } } })
  .catch((err) => console.error("Failed to update click count:", err));

return res.redirect(url.longUrl);
```
Wait — actually in the real code the redirect line comes *before* this comment logically in terms of "what the user experiences," but let's be precise about execution order: the `.update()` call *starts* (fires the DB write), and **without awaiting it**, execution immediately continues to `res.redirect(...)`. Node's event loop keeps the update's promise running in the background; whether it resolves before or after the HTTP response is flushed to the client is irrelevant to the user's experienced latency — they get redirected the instant the URL lookup completes, not after an additional DB write completes.

**Edge case handled:** if the update fails (DB hiccup), it's caught and logged — but critically, **that failure never surfaces to the user and never blocks the redirect.** A user is never shown an error because an internal analytics counter failed to increment; that would be prioritizing the wrong thing. This asymmetry (analytics failures are logged, not user-facing; redirect failures are user-facing) is a deliberate, defensible design choice — a good one to narrate explicitly in an interview as "protecting the critical path from a non-critical side effect," and maps directly onto the CAP framing in [SDE_INTERVIEW_PREP.md, Section 1](SDE_INTERVIEW_PREP.md#1-system-design-framework-requirements-capacity-estimation--trade-offs) (this operation is availability/latency-favoring, not consistency-favoring).

**Documented scaling path (in code comments):** at real production scale, even a non-blocking single-row `UPDATE` on every redirect adds DB write load proportional to *all* traffic, not just link-creation traffic (writes >> reads would flip from the normal pattern). The comment in `urlController.ts` documents the fix: push click events to a message queue (Kafka/SQS) and aggregate/batch-write them asynchronously, decoupling "count a click" from "block on a synchronous DB write."

### Feature: Expiration

**Problem solved:** Some links are meant to be temporary (a time-limited promo, a link shared for a single event) — without expiry, every link lives forever, potentially becoming stale or abused indefinitely.

**Implementation:** `expiresInDays` (optional, in the create request) is converted to an absolute `expiresAt` timestamp at creation time (`new Date(); setDate(getDate() + N)`), stored once, and checked on every redirect: `if (url.expiresAt && url.expiresAt < new Date()) return res.status(410)`.

**Why `410 Gone` and not `404 Not Found`:** this is a deliberate, correct HTTP semantics choice — `404` means "nothing here, never was, or we won't say"; `410` specifically means "this *used to* exist and is now permanently gone," which is the true state of an expired link and is more informative to API consumers (and search engines, which treat `410` as a stronger signal to de-index than `404`).

**Edge case not handled (worth naming):** expired rows are never deleted — they just become permanently unreachable via redirect while still occupying a row and still showing up in `getAllUrls`/`getUrlStats`. A production system would add a scheduled cleanup job (or a `WHERE expiresAt IS NULL OR expiresAt > now()` filter on list queries) — a good, concrete "future improvement" to name.

### Feature: Rate limiting

**Problem solved:** Without it, a single client (or bot) could spam `POST /api/shorten` — flooding the database with junk rows and/or exhausting the pool of "cheap to generate" short codes.

**Implementation:** `express-rate-limit` configured for 20 requests/minute/IP, applied *only* to the write endpoint (not to reads or redirects — read traffic to a redirect service is expected to be far higher volume and rate-limiting it would break the product's core purpose).

**Known, documented limitation:** the default store is in-memory, meaning each server instance tracks its own per-IP counters — if you ran 3 instances behind a load balancer, a client could actually get up to `3 × 20 = 60` requests/minute by chance of load-balancer routing, not the intended 20. The fix (swap to `rate-limit-redis` with a shared Redis store) is already documented directly in the code comments — this is intentionally left as a "here's the known gap and the known fix" rather than solved prematurely, since there's no multi-instance deployment yet to actually need it.

---

## 9. Testing & Debugging

### Current state (be direct about this in interviews)

**There are no automated tests in this repository** — no Jest/Vitest/Mocha, no `*.test.ts` files, no test script wired into `package.json`. Verification has been **manual**: running `npm run dev` and exercising the API via the web UI and `curl` (as documented in the README's "How to Run" section).

This is the single most important honest answer to have ready: *"This project doesn't have automated tests yet — verification has been manual so far. If I were to harden it next, testing is exactly where I'd start, and here's precisely what I'd write first..."*

### What you'd add, in priority order (and why each is the natural first choice)

1. **Unit tests for `isValidUrl()` and `generateShortCode()`** — pure functions, no DB/network dependency, fastest to write and highest signal-to-effort ratio. Example cases: valid `http`/`https` URLs pass; `ftp://`, malformed strings, and empty strings fail.
2. **Unit tests for the custom-alias regex** — boundary cases: exactly 3 chars (pass), 2 chars (fail), exactly 20 chars (pass), 21 chars (fail), disallowed characters like spaces or `/`.
3. **Integration tests for the controller functions**, using a real (test) SQLite DB or Prisma's mocking support — covering: creating a URL returns 201 with the right shape; duplicate custom alias returns 409; redirecting to a nonexistent code returns 404; redirecting to an expired link returns 410; the click counter actually increments after a redirect.
4. **A concurrency test** for the collision-retry loop — hard to trigger naturally given nanoid's odds, but worth at least testing the retry logic in isolation (e.g., mock `generateShortCode` to return a fixed value twice, then a unique one, and assert the loop retries correctly).
5. **End-to-end / API tests** with `supertest` against the real Express app (not just unit-testing functions in isolation) — the standard tool for Express integration testing.

### Debugging workflow used during development

- `console.error` calls in every controller's `catch` block are the current logging strategy — sufficient for local development, but production would benefit from structured logging (e.g., `pino`) so errors can be filtered/searched/alerted on.
- Manual testing via the browser UI for the "happy path," and `curl` for testing error cases and edge cases directly against the JSON API (bypassing the frontend's client-side validation) — this is explicitly documented in the README (`curl -X POST http://localhost:3000/api/shorten ...`).
- Prisma Studio (`npx prisma studio`, available via the installed `prisma` CLI though not documented in this repo's scripts) is the natural tool to visually inspect the SQLite database's contents while debugging — worth mentioning as a tool you know exists even if not explicitly used/documented here.

---

## 10. Deployment

### Current state

**Not yet deployed anywhere.** There is no Dockerfile, no CI/CD workflow file (no `.github/workflows/`), and no hosting-specific configuration in this repo. This is worth stating plainly rather than implying a deployment that doesn't exist.

### Local development setup (what actually works today)

```bash
npm install
npx prisma generate
npx prisma migrate dev --name init
npm run dev          # ts-node-dev, auto-restarts on file changes
# → http://localhost:3000
```

### Production build (scripted, not yet deployed anywhere)

```bash
npm run build   # tsc: compiles src/**/*.ts → dist/**/*.js
npm start        # node dist/server.js
```

### What a real deployment would need (concrete, not hand-wavy)

1. **Database:** switch `provider = "sqlite"` → `"postgresql"` in `schema.prisma`, point `DATABASE_URL` at a managed Postgres instance (e.g., Render Postgres, Supabase, RDS, Neon), and run `prisma migrate deploy` (the production-safe migration command, as opposed to `migrate dev`).
2. **App hosting:** any Node-capable platform works as-is since it's a single stateless Express process — Render, Railway, Fly.io, or a container on ECS/Cloud Run are all natural fits.
3. **Environment variables:** `DATABASE_URL`, `PORT` (usually platform-assigned), `BASE_URL` (must match the real public domain so generated `shortUrl` values in API responses are correct), and the rate-limit tuning vars — all already externalized via `.env`/`dotenv`, so this is just a matter of setting them in the host's dashboard, no code changes needed.
4. **Containerization (not present):** a minimal `Dockerfile` would be: multi-stage build (install deps + `tsc` build in one stage, copy only `dist/` + `node_modules` + `prisma/` into a slim runtime image), plus running `prisma generate` and `migrate deploy` as part of the container's startup or CI step.
5. **CI/CD (not present):** the natural first workflow (e.g., GitHub Actions) would run `npm ci`, `npm run build`, and (once they exist) the test suite on every PR, then deploy on merge to `main`.

---

## 11. Improvements / Future Scope

### Missing features (concrete, prioritized)

1. **Authentication & link ownership** — a `User` model, JWT-based auth (fits the already-stateless API well), and a `userId` foreign key on `Url`, with ownership checks added to `getUrlStats`, `deleteShortUrl`, and a per-user filter on `getAllUrls`. This is the single highest-value addition, since it unlocks "my links" as a real product concept and closes the current "anyone can delete anyone's link" gap.
2. **Automated tests** — see the exact priority order in [Section 9](#9-testing--debugging).
3. **Redis caching layer** in front of the redirect lookup — the most impactful performance addition, sized concretely in [SDE_INTERVIEW_PREP.md, Section 1](SDE_INTERVIEW_PREP.md#1-system-design-framework-requirements-capacity-estimation--trade-offs), and a great one to actually implement and benchmark (before/after latency numbers make for a strong, quantified resume line).
4. **Click analytics detail** — a `Click` log table (timestamp, referrer, rough geography) alongside the existing fast counter, aggregated asynchronously — turns "how many clicks" into "where are my clicks coming from."
5. **Pagination** on `GET /api/urls` (cursor-based, not just `take: 50`).
6. **Expired-link cleanup** — a scheduled job (or a filtered query) so expired rows don't linger indefinitely in listings.
7. **QR code generation** per short URL — a small, visually compelling feature, cheap to add (a `qrcode` npm package call), good for a demo/resume screenshot.
8. **Dockerfile + docker-compose** (app + Postgres + Redis) — makes the project trivially runnable by anyone and is expected groundwork before real deployment.
9. **CI/CD** (GitHub Actions: lint/build/test on PR, deploy on merge) — currently entirely absent.
10. **Fix the frontend `innerHTML` XSS risk** (see [Security Considerations in SDE_INTERVIEW_PREP.md](SDE_INTERVIEW_PREP.md#4-security-considerations)) — small, concrete, and a good "I found and fixed a real security issue in my own code" story.

### Technical debt

- `urlController.ts` mixes HTTP concerns and business logic — extracting a `services/urlService.ts` layer would make the business logic (validation, retry logic, expiry checks) independently testable and reusable outside of an Express request context.
- Repeated `try/catch` → `500` boilerplate in every controller function — a candidate for centralized Express error-handling middleware.
- The redundant explicit `@@index([shortCode])` alongside the implicit unique index ([Section 5](#5-database-design)) — harmless, but worth cleaning up for schema clarity.
- No structured logging — `console.error` works for local dev, not for production observability/alerting.

### Better architecture options (for a significantly larger version of this project)

- Extract analytics into its own service/pipeline (queue + consumer) once click volume is high enough to justify the operational overhead — but not before, per the "don't build for imagined scale" principle already applied throughout this project.
- Consider a `services/` layer (see Technical Debt above) as the immediate next structural step, well before considering a full microservices split.
- If multi-tenant "workspaces"/team link management were ever added, that's when a `Workspace`/`Team` table and more complex authorization (not just "who owns this link" but "who's a member of this workspace") would become justified.

### Summary framing for interviews

The strongest way to close any discussion of this project: *"I approached this the way a system-design interview expects — requirements and capacity estimation before code — and I can point to exactly what I left out and why (auth, tests, caching, deployment), because those were conscious scope boundaries for an MVP, not blind spots. I know precisely what I'd build next, in what order, and roughly what scale would force each decision."* See **[SDE_INTERVIEW_PREP.md](SDE_INTERVIEW_PREP.md)** for the full framing, Q&A, and delivery scripts.
