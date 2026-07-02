# URL Shortener — System Design & SDE Interview Prep

> This document is the **system-design and interview-facing** companion to **[PROJECT_DOCUMENTATION.md](PROJECT_DOCUMENTATION.md)**. It treats the project as a working answer to the classic "Design TinyURL / Design Bitly" system-design interview question: formal requirements, back-of-envelope capacity estimation, architecture, CAP trade-offs, scalability, security, and ready-to-use interview scripts.
>
> For implementation details — tech stack reasoning, folder structure, database schema, frontend/backend code walkthroughs, testing, and deployment — see **[PROJECT_DOCUMENTATION.md](PROJECT_DOCUMENTATION.md)**. The two documents cross-link each other throughout.

**Repo root:** `url-shortener/` · **Project category:** URL shortener (TinyURL/Bitly-style) system-design reference implementation

---

## Table of Contents

1. [System Design Framework: Requirements, Capacity Estimation & Trade-offs](#1-system-design-framework-requirements-capacity-estimation--trade-offs)
2. [System Architecture](#2-system-architecture)
3. [Difficult Parts / Engineering Challenges](#3-difficult-parts--engineering-challenges)
4. [Security Considerations](#4-security-considerations)
5. [Performance Optimizations](#5-performance-optimizations)
6. [Scalability Discussion](#6-scalability-discussion)
7. [Resume Explanation](#7-resume-explanation)
8. [Interview Questions](#8-interview-questions)
9. [Code Walkthrough Guide](#9-code-walkthrough-guide)

> Companion document: **[PROJECT_DOCUMENTATION.md](PROJECT_DOCUMENTATION.md)** — Project Overview, Motivation & Design Decisions, Tech Stack Breakdown, Folder Structure, Database Design, Frontend/Backend Deep Dives, Core Features Deep Dive, Testing & Debugging, Deployment, Improvements/Future Scope.

---

## 1. System Design Framework: Requirements, Capacity Estimation & Trade-offs

A system-design interview doesn't start with code — it follows a specific, expected sequence: **clarify requirements → estimate scale → define the API → design the data model → sketch the high-level architecture → go deep on the hardest part → identify bottlenecks and how to remove them.** This section supplies the two pieces a pure code-walkthrough tends to skip — **formal requirements** and **back-of-envelope capacity estimation math** — which is specifically what interviewers are listening for in the first five minutes of a "design TinyURL" question. Every other stage of that sequence is covered in depth elsewhere, mapped below.

### Where each interview stage lives in these two documents

| System design interview stage | Where it's covered |
|---|---|
| 1. Clarify functional & non-functional requirements | This section, below |
| 2. Back-of-envelope capacity estimation | This section, below |
| 3. Define the API contract | [Backend Deep Dive in PROJECT_DOCUMENTATION.md](PROJECT_DOCUMENTATION.md#7-backend-deep-dive) — endpoint table |
| 4. Design the data model | [Database Design in PROJECT_DOCUMENTATION.md](PROJECT_DOCUMENTATION.md#5-database-design) |
| 5. Sketch the high-level architecture | [Section 2](#2-system-architecture) — diagrams |
| 6. Deep dive on the hardest component | [Core Features Deep Dive in PROJECT_DOCUMENTATION.md](PROJECT_DOCUMENTATION.md#8-core-features-deep-dive) + [Section 3](#3-difficult-parts--engineering-challenges) — ID generation, async click tracking |
| 7. Identify bottlenecks & scale | [Section 6](#6-scalability-discussion) |
| 8. Security & failure modes | [Section 4](#4-security-considerations) |

### Functional requirements

1. Given a long URL, generate a short, unique alias for it.
2. Given a short alias, redirect the client to the original long URL.
3. Support an optional user-chosen custom alias.
4. Support optional link expiration.
5. Track the number of times each short link has been visited.
6. Allow a link to be deleted.

### Non-functional requirements (and how this project answers each one)

| Requirement | Target / reasoning | How the current design addresses it |
|---|---|---|
| **Low redirect latency** | The redirect is the single highest-traffic, most latency-sensitive operation — should resolve in low single-digit milliseconds of app-level work | Indexed lookup (O(log n)) + non-blocking click tracking ([Core Features Deep Dive in PROJECT_DOCUMENTATION.md](PROJECT_DOCUMENTATION.md#8-core-features-deep-dive)) |
| **High availability for redirects** | A user clicking a shared link should essentially never see the *service* fail (a genuinely broken/expired link is a separate, acceptable failure mode) | Documented path to horizontal scaling + a stateless app tier ([Section 6](#6-scalability-discussion)) — not yet load-balanced, but nothing in the design blocks it |
| **Uniqueness** | Two links must never silently share a short code | Enforced at the database layer via a `@unique` constraint — the strongest guarantee available ([Database Design in PROJECT_DOCUMENTATION.md](PROJECT_DOCUMENTATION.md#5-database-design), [Section 4](#4-security-considerations)) |
| **Reasonably short codes** | Codes should be meaningfully shorter than the original URL to be worth using | 7-character nanoid codes vs. arbitrarily long URLs |
| **Read-heavy, write-light traffic pattern** | A link is created once, clicked many times | Schema and caching strategy both explicitly designed around this asymmetry ([Database Design in PROJECT_DOCUMENTATION.md](PROJECT_DOCUMENTATION.md#5-database-design), [Section 6](#6-scalability-discussion)) |
| **Eventual consistency acceptable for analytics** | Click counts don't need to be instantly accurate | Fire-and-forget click updates — see CAP framing below |
| **Strong consistency required for uniqueness** | Two requests must never "both win" the same short code | Database unique constraint (not eventual) — see CAP framing below |

### Back-of-envelope capacity estimation

These are illustrative, textbook-scale assumptions — the kind an interviewer expects you to reason through out loud — **not this project's actual current traffic**, which is effectively zero/demo-scale. Walking through this math is itself the skill being demonstrated, and it's the direct quantitative justification for several design decisions made in the codebase.

**Assumptions:**
- 500 million new short URLs created per month
- Read:write ratio of 100:1 (typical for a URL shortener — a link is created once, clicked many times)
- Average stored record size ≈ 500 bytes (`longUrl` text + `shortCode` + counters + timestamps)
- Data retained for 5 years

**Write throughput (link creation):**
```
500,000,000 links / month
÷ (30 days × 24 hours × 3600 seconds) ≈ 2,592,000 seconds/month
≈ 193 writes/sec (average)
```

**Read throughput (redirects):**
```
193 writes/sec × 100 (read:write ratio) ≈ 19,300 reads/sec (average)
```
Peak traffic is typically 2–5× average, so a real system would provision for roughly 40,000–100,000 reads/sec at peak.

**Storage estimate:**
```
500M links/month × 12 months × 5 years = 30 billion records
30,000,000,000 × 500 bytes ≈ 15 TB over 5 years
```

**Short-code space required:**
```
Need to safely address 30 billion unique codes.
This project's actual scheme: nanoid(7) over a 64-character alphabet
  64^7 ≈ 4.4 × 10^12 (4.4 trillion) possible codes
  → comfortably covers 30 billion, with enormous headroom
  (birthday-paradox collision risk stays negligible well past
   30 billion generated codes at this alphabet size)

A base62, 6-character alternative (0-9, a-z, A-Z):
  62^6 ≈ 56.8 billion possible codes — technically enough, but
  uncomfortably close to the required address space, which is
  why real systems favor 7-8 characters over 6 for headroom.
```

**Cache sizing (if a Redis cache were added, per [Section 6](#6-scalability-discussion)):**
```
Pareto assumption: ~20% of links receive ~80% of traffic.
Caching the "hot" 20% of a given month's new links:
  500M × 20% = 100M records × 500 bytes ≈ 50 GB
→ fits in a modestly-sized Redis cluster (or a single large instance),
  and would absorb the large majority of the ~19,300 reads/sec estimated
  above, leaving only cold-link lookups and cache misses to hit Postgres.
```

**Why this math matters for design decisions already made in the codebase:**
- It's the quantitative justification for *why reads dominate the design* — [Database Design in PROJECT_DOCUMENTATION.md](PROJECT_DOCUMENTATION.md#5-database-design)'s schema choices and this document's "cache before you shard" scaling order ([Section 6](#6-scalability-discussion)).
- It's why `nanoid(7)` was chosen over a shorter code: the estimate shows 6 base62 characters is uncomfortably close to the required address space at this assumed scale, while 7 nanoid characters has orders-of-magnitude headroom ([Core Features Deep Dive in PROJECT_DOCUMENTATION.md](PROJECT_DOCUMENTATION.md#8-core-features-deep-dive)).
- It's the number that tells you *when* to introduce a cache: at 19,300 reads/sec sustained, a single Postgres primary is a realistic bottleneck without one; at the current project's actual (near-zero) traffic, a cache would be premature — which is exactly why one isn't built yet.

### CAP theorem / consistency trade-offs (a common follow-up question)

A subtle but important point worth stating explicitly in an interview: **different operations in this same system deliberately make different consistency trade-offs — there isn't one blanket answer to "is your system CP or AP."**

- **Short-code creation is consistency-favoring (effectively CP):** the database's `@unique` constraint means a create request either succeeds with a guaranteed-unique code or fails outright — there is no scenario where the system accepts a write that silently violates uniqueness in exchange for availability. This is the correct choice here because a uniqueness violation (two links secretly sharing a code) is a correctness bug, not a tolerable inconsistency.
- **Click-count analytics is availability/latency-favoring (effectively AP-ish):** the fire-and-forget update ([Core Features Deep Dive in PROJECT_DOCUMENTATION.md](PROJECT_DOCUMENTATION.md#8-core-features-deep-dive)) means the system prioritizes *never blocking or failing the redirect* over the click counter being instantly, perfectly accurate. If that update is dropped, the count is briefly (or permanently, on failure) off by one — an acceptable inconsistency in exchange for latency and availability on the path the user actually experiences.
- **Redirect reads, once caching is introduced ([Section 6](#6-scalability-discussion)), would also be availability/latency-favoring:** a cached `shortCode → longUrl` mapping could theoretically be stale for the TTL window after an update — acceptable, because URL mappings are effectively immutable after creation in this design (there's no "edit destination" feature), so staleness is a non-issue in practice, not just a tolerated one.

Being able to say *"not every operation in my system needs the same consistency guarantee, and here's which is which and why"* is a stronger answer than a single blanket CAP-theorem statement about "the system" — and it's a direct, honest reflection of choices already made in this codebase, not a hypothetical.

### Load balancing (where it fits once horizontally scaled)

Not present today (single Node process, [Deployment in PROJECT_DOCUMENTATION.md](PROJECT_DOCUMENTATION.md#10-deployment)), but worth being able to sketch on a whiteboard: a load balancer (e.g., an ALB, NGINX, or Cloudflare) would sit in front of N stateless Express instances, distributing both API traffic and redirect traffic across them, using the existing `/health` endpoint ([Backend Deep Dive in PROJECT_DOCUMENTATION.md](PROJECT_DOCUMENTATION.md#7-backend-deep-dive)) for liveness checks to pull unhealthy instances out of rotation. Because the app holds no in-process session state (no server-side sessions — [Section 4](#4-security-considerations)), any instance can serve any request — no sticky sessions required, which is exactly the property you want for simple round-robin or least-connections load balancing.

---

## 2. System Architecture

### Request/response lifecycle, end to end

```mermaid
flowchart TD
    U["User's Browser<br/>(public/index.html)"] -->|"1. fetch('/api/shorten', POST)"| CORS["CORS middleware<br/>(cors())"]
    CORS --> JSON["express.json()<br/>parses request body"]
    JSON --> STATIC["express.static<br/>(skipped for /api/* )"]
    STATIC --> ROUTES["Router<br/>urlRoutes.ts"]
    ROUTES -->|"POST /api/shorten only"| RL["Rate Limiter<br/>rateLimiter.ts<br/>20 req/min/IP"]
    RL -->|"under limit"| CTRL["Controller function<br/>urlController.ts"]
    RL -->|"over limit"| ERR429["429 Too Many Requests"]
    CTRL -->|"validates URL,<br/>generates/validates shortCode"| PRISMA["Prisma Client<br/>db.ts (singleton)"]
    PRISMA -->|"SQL query"| DB[("SQLite (dev)<br/>PostgreSQL (prod)")]
    DB -->|"row(s)"| PRISMA
    PRISMA -->|"typed result"| CTRL
    CTRL -->|"JSON response<br/>201 Created"| U
    ERR429 --> U
```

### The redirect hot path (most frequent operation)

```mermaid
sequenceDiagram
    participant B as Browser
    participant E as Express (urlRoutes.ts)
    participant C as Controller (redirectToLongUrl)
    participant P as Prisma Client
    participant D as Database

    B->>E: GET /aB3xQ9z
    E->>C: routes to redirectToLongUrl
    C->>P: findUnique({ where: { shortCode } })
    P->>D: SELECT * FROM Url WHERE shortCode = ? (indexed lookup)
    D-->>P: row
    P-->>C: typed Url object
    alt not found
        C-->>B: 404 { error: "Short URL not found" }
    else expired (expiresAt < now)
        C-->>B: 410 { error: "This short URL has expired" }
    else valid
        C-->>B: 302 Redirect to longUrl (sent immediately)
        C--)P: update({ clicks: increment(1) }) — fire and forget, NOT awaited
        P--)D: UPDATE Url SET clicks = clicks + 1 (happens after redirect already sent)
    end
```

The key architectural detail here: **the click-count update happens *after* the redirect response has already been sent to the browser.** The `prisma.url.update(...)` call is not `await`-ed — it's a floating promise with a `.catch()` for error logging. This means a slow or even failing analytics write **never adds latency to the user-facing redirect**. This is the single most "senior engineering" decision in the codebase and is a great thing to walk an interviewer through (see [Core Features Deep Dive in PROJECT_DOCUMENTATION.md](PROJECT_DOCUMENTATION.md#8-core-features-deep-dive)).

### How components communicate

- **Frontend → Backend:** Plain `fetch()` calls to relative paths (`/api/shorten`, `/api/urls`) from `public/index.html`'s inline JS — since the frontend is served *by* the same Express server (`express.static`), there's no cross-origin call happening in practice today, even though `cors()` is enabled for future flexibility (e.g., hosting the frontend separately).
- **Backend routing → business logic:** `urlRoutes.ts` is a thin mapping layer — it imports named functions from `urlController.ts` and wires them to HTTP verb + path combinations. No logic lives in the router itself.
- **Backend → Database:** All DB access goes through the single Prisma client instance exported by `db.ts`. No controller ever talks to the database directly via raw SQL or a second client instance — this is the "one connection pool for the whole app" pattern.

---

## 3. Difficult Parts / Engineering Challenges

Framed as real interview-ready STAR-style stories, based on the genuine engineering tensions in this codebase (even at small scale, these are real decisions with real tradeoffs — not manufactured drama):

### Challenge 1: Keeping the redirect fast while still tracking analytics

- **Problem:** The redirect endpoint is the single most latency-sensitive path in the whole system — every millisecond added here is felt by every single user, on every single click, forever. But the product also needs click analytics.
- **Root cause of the tension:** the naive approach (`await` the click-count update before redirecting) directly couples the user-facing critical path to a database write that the user doesn't actually care about waiting for.
- **How it was resolved:** decouple them — fire the update without awaiting it, redirect immediately, and log (not surface) any failure. Discussed in depth in [Core Features Deep Dive in PROJECT_DOCUMENTATION.md](PROJECT_DOCUMENTATION.md#8-core-features-deep-dive).
- **What I learned / how to frame it:** not every side effect needs to be synchronous, and identifying *which* operations are actually on the user's critical path (vs. which just need to eventually happen) is a core system-design skill. The documented next step — moving this to a message queue at higher scale — shows the same principle taken further.

### Challenge 2: Guaranteeing short-code uniqueness without central coordination

- **Problem:** Two concurrent requests could theoretically generate the same random nanoid at nearly the same instant, and you can't just "hope" the database's unique constraint never gets hit.
- **Root cause:** Random ID generation has no built-in coordination between requests — uniqueness is *probabilistic*, not guaranteed, unlike a centralized counter.
- **How it was resolved:** two layers of defense — (1) the database's `@unique` constraint is the ultimate source of truth and cannot be bypassed even by an application bug, and (2) the application proactively checks for a collision *before* inserting and retries up to 5 times, so the (extremely rare) case is handled gracefully with a clear error rather than a confusing DB-level unique-constraint-violation exception bubbling up.
- **What I learned:** always have the database enforce your true invariants (uniqueness, foreign keys) — application-level checks are a UX/performance optimization on top of that guarantee, not a replacement for it, because application-level check-then-insert has an inherent race condition window that only the DB constraint fully closes.

### Challenge 3: Choosing what belongs in the schema vs. what's premature

- **Problem:** it would have been easy to over-engineer the schema up front — a `User` table, a `Click` log table, a `Tag`/`Campaign` table for organizing links — none of which the current feature set actually needs.
- **Root cause:** the temptation to design for imagined future requirements instead of the requirements that actually exist.
- **How it was resolved:** kept the schema to exactly one table, with one deliberate denormalization (the `clicks` counter) chosen because it directly serves the one analytics feature that exists today, and documented (in code comments) exactly when and why you'd add a `Click` log table later.
- **What I learned:** this is a good example to cite when asked "tell me about a time you avoided over-engineering" — the discipline was in *not* adding tables, not in adding them.

### Challenge 4: SQLite-in-dev vs. Postgres-in-prod as a portability constraint

- **Problem:** wanting zero-setup local development while still being honest about what a real production deployment needs.
- **Root cause:** SQLite and PostgreSQL have real behavioral differences (concurrency model, available index types) — code that "works" against SQLite isn't automatically production-correct.
- **How it was resolved:** used Prisma specifically *because* its query API abstracts over both, and constrained all queries to the portable subset (no raw SQL, no SQLite-specific functions) so the swap is a config change, not a rewrite.
- **What I'd watch for if asked to defend this:** SQLite's single-writer lock means this hasn't actually been load-tested for concurrent writes — the honest answer is "the portability was designed in, but not yet validated against Postgres under real concurrent load," which is a more credible answer than claiming it's already battle-tested.

---

## 4. Security Considerations

### Implemented today

| Concern | Status | Where |
|---|---|---|
| Input validation on URL format | ✅ | `isValidUrl()` in `urlController.ts` — rejects anything that isn't a well-formed `http`/`https` URL via the native `URL` constructor |
| Custom alias format validation | ✅ | Regex whitelist `/^[a-zA-Z0-9_-]{3,20}$/` — prevents path-traversal-like or script-injection-shaped aliases |
| SQL injection prevention | ✅ (by construction) | Prisma parameterizes every query internally — there is no string-concatenated SQL anywhere in this codebase, so classic SQL injection isn't reachable through the current API surface |
| Rate limiting on write path | ✅ (single-instance only) | `rateLimiter.ts` — see known limitation in [Core Features Deep Dive in PROJECT_DOCUMENTATION.md](PROJECT_DOCUMENTATION.md#8-core-features-deep-dive) |
| Environment-based secrets/config | ✅ (partial) | `.env` + `dotenv`, `.env.example` documents required vars without real values |
| CORS | ✅ (permissive) | `cors()` with default (allow-all) config — appropriate for a fully public, unauthenticated API with no cookies/credentials in play |

### Not implemented (named honestly, not glossed over)

- **Authentication / authorization:** there is no login and no concept of link ownership. Any client that knows a `shortCode` can view its stats (`GET /api/stats/:shortCode`) or **delete it** (`DELETE /api/urls/:shortCode`) — there's no check that the requester "owns" that link. This is the most important real gap in the project, and the honest framing for an interview is: *"This is a public, unauthenticated MVP by design — production would require a `User` model, an auth layer (JWT is the natural fit here since the API is already stateless), and an ownership check (`WHERE userId = req.user.id`) added to the stats/delete/list queries."*
- **Password handling:** N/A — there are no user accounts, so no passwords are stored or hashed anywhere in this codebase.
- **XSS:** the frontend renders `u.longUrl` into a table cell via `innerHTML` template strings (`public/index.html`, `loadUrls()`), using values that came directly from user-submitted data (any client can `POST` an arbitrary `longUrl` string, and while `isValidUrl` restricts it to well-formed `http(s)://...` URLs, that check does **not** prevent HTML/script-like sequences from appearing inside a technically-valid URL string, e.g. a URL containing `<script>`-like path segments or query params). Because it's injected via `innerHTML` rather than `textContent`, this is a genuine, present **stored XSS risk** worth calling out explicitly as a concrete improvement to make (switch to `textContent`/DOM APIs instead of `innerHTML` string interpolation, or HTML-escape the value before interpolating).
- **CSRF:** not applicable in the traditional cookie-session sense today, since there's no session/cookie-based auth for an attacker to ride on — this becomes relevant *if* cookie-based auth is added later (a JWT-in-Authorization-header approach would sidestep classic CSRF entirely, which is one more reason to prefer that over cookie sessions if/when auth is added).
- **Open redirect risk:** `redirectToLongUrl` will redirect to *any* URL that passed `isValidUrl` at creation time — including to another attacker-controlled domain. Combined with no auth, this means the service could in principle be used to generate short links that redirect to phishing/malware sites, "laundered" under this app's own domain. Production systems typically add a domain allow/deny-list, a Safe Browsing API check, or at minimum manual review/reporting for abuse — worth naming as a known limitation of any *unauthenticated* URL shortener, not unique to this codebase.
- **No secret management beyond `.env`:** fine for local dev; production would use a real secret manager rather than a plaintext file.

---

## 5. Performance Optimizations

### Implemented

- **Indexed lookup on the hot path:** the unique index on `shortCode` makes `redirectToLongUrl`'s DB query O(log n) instead of a full table scan — the single biggest performance decision in the app ([Database Design in PROJECT_DOCUMENTATION.md](PROJECT_DOCUMENTATION.md#5-database-design)).
- **Non-blocking analytics write:** the click-count update never adds latency to the redirect response ([Core Features Deep Dive in PROJECT_DOCUMENTATION.md](PROJECT_DOCUMENTATION.md#8-core-features-deep-dive)) — a latency optimization achieved through *architecture*, not caching.
- **Result capping:** `getAllUrls` uses `take: 50` instead of returning the entire table — bounds both DB work and response payload size as the table grows.
- **Single shared Prisma client:** one connection pool for the whole app instead of a new client per request, avoiding connection exhaustion under concurrent load (`db.ts`).

### Not implemented yet (documented as the clear next steps, in order of impact)

1. **Caching layer (Redis) in front of the redirect lookup** — sized concretely in [Section 1](#1-system-design-framework-requirements-capacity-estimation--trade-offs) (~50 GB for the "hot" 20% of links at textbook scale): cache `shortCode → longUrl` with a TTL; check cache before hitting the DB; populate on miss. Justified by the Pareto principle (a small fraction of links usually receive the large majority of clicks), so a cache would absorb most read traffic and dramatically cut DB load.
2. **Query optimization / EXPLAIN ANALYZE** — not yet done because the project runs on SQLite in dev; this becomes meaningful once on PostgreSQL with realistic data volume.
3. **Pagination beyond a flat `take: 50`** — currently there's no `cursor`/`skip` support, so you can only ever see the latest 50 links, not "page 2."
4. **Debouncing on the frontend** — not needed today (the form only calls the API on explicit submit, not on keystroke), but would matter if e.g. a live "is this alias available?" check were added as the user types.
5. **Memoization** — not applicable without a component re-render model (no frontend framework); would become relevant if the frontend were rebuilt in React ([Frontend Deep Dive in PROJECT_DOCUMENTATION.md](PROJECT_DOCUMENTATION.md#6-frontend-deep-dive)).
6. **Compression (gzip/brotli)** — Express doesn't currently use `compression` middleware; cheap to add, reduces payload size for the JSON API responses and the static HTML.

---

## 6. Scalability Discussion

### At ~100 users (current architecture is already sufficient)

A single Node process, SQLite, and in-memory rate limiting handle this comfortably — traffic and data volume are far below where any of the current shortcuts (no cache, no read replica, single-instance rate limiting) would be noticeable, and far below the textbook capacity estimates in [Section 1](#1-system-design-framework-requirements-capacity-estimation--trade-offs).

### At ~10,000 users

- **First bottleneck:** SQLite's single-writer lock starts to matter if link creation + click-count updates happen concurrently at meaningful volume — this is exactly where the documented SQLite → PostgreSQL migration becomes necessary, not optional.
- **Second bottleneck:** if you scale to multiple Node instances behind a load balancer for availability, the **in-memory rate limiter breaks its own guarantee** ([Core Features Deep Dive in PROJECT_DOCUMENTATION.md](PROJECT_DOCUMENTATION.md#8-core-features-deep-dive)) — needs a shared Redis-backed store at this point.
- Adding a **Redis cache** in front of the redirect lookup starts to pay for itself once DB read volume is high enough to matter for cost/latency.

### At ~1,000,000+ users

- **Database:** PostgreSQL with **read replicas** — since redirects (reads) vastly outnumber link creations (writes), route all `findUnique` redirect lookups to replicas and keep writes on the primary. This is the same 100:1 read:write ratio used in the [Section 1](#1-system-design-framework-requirements-capacity-estimation--trade-offs) capacity math.
- **ID generation:** nanoid's collision-retry loop (up to 5 attempts, each requiring a DB round-trip) becomes a real cost at very high creation throughput; a distributed ID scheme (Snowflake-style, or pre-allocated ID ranges per server) removes the need for a check-then-insert race entirely.
- **Caching:** Redis (or a CDN/edge cache) in front of the redirect path becomes close to mandatory — the goal is that the large majority of redirects never touch the origin database at all.
- **Horizontal scaling:** multiple stateless Express instances behind a load balancer (see load-balancer placement in [Section 1](#1-system-design-framework-requirements-capacity-estimation--trade-offs)); "stateless" is key — the app already has no in-process session state that would prevent this (no server-side sessions, no sticky-session requirement), which is a direct benefit of not having built cookie-based auth yet.
- **Edge redirects:** for a truly global, extremely high-read system, pushing the redirect logic itself to edge compute (e.g., Cloudflare Workers with a KV store) means most redirects are served from a point-of-presence near the user, never reaching a centralized server at all.
- **Analytics:** move click tracking off the synchronous request path entirely — publish a "click happened" event to a queue (Kafka/SQS/similar), and have a separate consumer batch-aggregate counts back into the DB (or into a purpose-built analytics store), fully decoupling "serve the redirect" from "record the analytics."

### Bottleneck summary table

| Layer | Bottleneck at scale | Fix |
|---|---|---|
| Frontend | None significant (static file, tiny payload) | CDN for static assets if desired |
| Backend (app) | Single Node instance = single point of failure & throughput cap | Horizontal scaling behind a load balancer |
| Rate limiting | In-memory store doesn't work across instances | Redis-backed shared store |
| Database (writes) | SQLite single-writer lock; even Postgres primary has a throughput ceiling | Postgres; eventually sharding by shortCode hash if write volume is extreme |
| Database (reads) | Every redirect is a DB round-trip | Redis cache in front of reads; Postgres read replicas |
| ID generation | Retry loop cost rises with collision probability at extreme volume | Distributed/coordinated ID generation (Snowflake-style) |
| Analytics writes | A write on every single redirect, at global read volume | Async queue + batched aggregation |

---

## 7. Resume Explanation

### Resume bullet points (pick 1–3, don't use all of them at once)

- Built a URL shortener REST API using Node.js, Express, TypeScript, and Prisma ORM, implementing collision-resistant short-code generation (nanoid) with a database-enforced uniqueness constraint and indexed O(log n) redirect lookups.
- Designed a non-blocking click-analytics system that decouples the user-facing redirect from the database write, keeping redirect latency independent of analytics recording.
- Performed back-of-envelope capacity estimation (throughput, storage, cache sizing) to justify key design decisions — short-code length/alphabet, indexing strategy, and when caching becomes necessary — and documented a full scaling path (SQLite → PostgreSQL with read replicas, Redis caching, distributed ID generation, async analytics pipeline) from a single-instance MVP to a horizontally-scaled system.
- Implemented per-IP rate limiting on write endpoints with `express-rate-limit`, including a documented migration path to a Redis-backed distributed limiter for multi-instance deployments.

### 30-second explanation (elevator pitch)

"I built a URL shortener — like Bitly — using Node, Express, TypeScript, and Prisma. It generates short, unique codes for long URLs, redirects users instantly, and tracks click counts without slowing down the redirect. I approached it the way a system-design interview expects: I worked through requirements and capacity estimation first, then designed the schema, indexing, and rate limiting around that math, with a clear, documented plan for scaling it from a demo to millions of users."

### 2-minute explanation

"It's a backend service that shortens URLs and redirects users to the original link — the same category of problem as Bitly or TinyURL, which is also a classic system-design interview question, so I treated this as a working answer to that question, starting from requirements and capacity estimation rather than jumping straight to code.

I assumed textbook-scale numbers — around 500 million new links a month, a 100-to-1 read-to-write ratio — and worked out that's roughly 19,000 redirects per second against 190 writes per second, and about 15 terabytes of storage over five years. That math directly drove two decisions: using a 7-character random code instead of 6, because 6 characters of base62 is uncomfortably close to the address space I'd actually need, and treating the redirect path — not link creation — as the one that has to be fast, since reads dominate by two orders of magnitude.

The core is a single `Url` table in Prisma — `shortCode`, `longUrl`, `clicks`, `createdAt`, and an optional `expiresAt`. The `shortCode` field is unique and indexed, so that redirect lookup stays an indexed O(log n) operation as the table grows.

For generating codes, I used `nanoid` for random, URL-safe, collision-resistant IDs, with a retry loop and a database uniqueness constraint as a backstop — the DB is the real source of truth for uniqueness, the app-level check is just a UX optimization.

The decision I'm proudest of is how click tracking works: when someone hits a short link, I redirect them immediately and update the click counter *without waiting for it* — so an analytics write never adds latency to something the user is actually waiting on. That's also a deliberate consistency trade-off: link creation is strongly consistent because uniqueness has to be exact, but click counts are only eventually consistent, because being briefly or occasionally off by one is a fine price for never blocking the redirect.

I also deliberately kept the frontend to a single static HTML page with vanilla JS — no React — because the point of the project was to demonstrate backend and system-design thinking, not frontend framework skills."

### 5-minute detailed walkthrough (structure to follow live)

1. **Start with requirements and capacity estimation** — state the functional requirements, then walk through the back-of-envelope math (writes/sec, reads/sec, storage, short-code space) before touching any code.
2. **Show the schema** — open `prisma/schema.prisma`, explain each field and why `shortCode` is unique + indexed, tying it back to the read-heavy traffic pattern from step 1.
3. **Walk the create flow** — open `urlController.ts`'s `createShortUrl`, explain validation, the two code paths (random vs. custom), and the collision-retry loop.
4. **Walk the redirect flow** — `redirectToLongUrl`, emphasizing the fire-and-forget click update and the `410` expiry handling as your two best "engineering judgment" talking points, and naming the CAP trade-off explicitly (strong consistency for uniqueness, eventual consistency for click counts).
5. **Show the routing layer** — `urlRoutes.ts`, explain why the wildcard `:shortCode` route is registered last, and where rate limiting is applied and why only there.
6. **Acknowledge scope boundaries directly** — no auth, no tests, no deployment yet — and pivot straight into the scaling/security discussion (see [Section 4](#4-security-considerations) through [Section 6](#6-scalability-discussion)) to show you *understand* the gaps, not just that they exist.
7. **Close with the scaling story** — SQLite→Postgres, Redis cache sized against the earlier capacity math, distributed IDs, async analytics — as the natural "where would this go next" answer.

---

## 8. Interview Questions

### Beginner

**Q: What does your project do?**
A: It shortens long URLs into short, shareable codes and redirects users back to the original URL when they visit the short link, while tracking how many times each link is clicked.

**Q: Why did you build it?**
A: URL shortening ("design TinyURL/Bitly") is one of the most common system-design interview questions, so I built a real, working implementation of it to deeply understand the tradeoffs — ID generation strategy, indexing, rate limiting, and scaling — rather than only being able to describe them abstractly on a whiteboard.

**Q: What happens when I submit a URL?**
A: The server validates it's a real `http`/`https` URL, generates a random 7-character code (or uses your custom alias if you provided one and it's available), checks that code doesn't already exist, saves the mapping in the database, and returns the short URL.

### Intermediate

**Q: Why this stack (Node/Express/TypeScript/Prisma)?**
A: See [Motivation & Design Decisions in PROJECT_DOCUMENTATION.md](PROJECT_DOCUMENTATION.md#2-motivation--design-decisions) in full — short version: Node fits an I/O-bound redirect service, TypeScript catches bugs at compile time and pairs naturally with Prisma's generated types, Express is minimal and easy to reason about at this scale, and Prisma gives type-safe queries plus painless portability between SQLite (dev) and PostgreSQL (prod).

**Q: Explain the architecture.**
A: Walk through the Mermaid diagram in [Section 2](#2-system-architecture) — a 3-tier monolith: static frontend → Express controllers → Prisma → relational DB, with the redirect path being the one deliberately optimized (indexed lookup, non-blocking analytics write).

**Q: Why is `shortCode` indexed?**
A: Because `redirectToLongUrl` — the highest-traffic endpoint by far — looks up rows by `shortCode`. Without an index, that's a full table scan; with the unique index (a B-tree), it's O(log n), which is the difference between a system that degrades as it grows and one that doesn't.

**Q: How do you prevent two links from getting the same short code?**
A: Two layers — the database's `@unique` constraint is the actual guarantee (closes the race-condition window that a pure application-level check-then-insert would leave open), and the application proactively checks and retries (up to 5 times) before insert as a graceful-UX layer on top of that guarantee.

**Q: Why did you choose a relational database over MongoDB?**
A: The data is a single, simple, strongly-typed record with a hard uniqueness constraint — a relational DB enforces that constraint natively. There's no variable/nested schema that would benefit from MongoDB's flexibility, so the added complexity of a NoSQL store wouldn't buy anything here.

**Q: Walk me through your capacity estimation.**
A: Full math in [Section 1](#1-system-design-framework-requirements-capacity-estimation--trade-offs) — using textbook assumptions (500M new links/month, 100:1 read:write ratio), that's about 193 writes/sec and 19,300 reads/sec on average, ~15 TB of storage over 5 years, and a required short-code address space of about 30 billion codes — which is why I chose 7-character nanoid codes (4.4 trillion possible values) over a 6-character base62 scheme (56.8 billion, uncomfortably close to the requirement).

### Advanced

**Q: Why not microservices?**
A: At this scale (one team, one small domain, no independent scaling needs between "shortening" and "redirecting"), microservices would add network hops, deployment complexity, and distributed-systems failure modes without a corresponding benefit. I'd revisit this only if a specific piece (e.g., analytics ingestion) needed to scale independently of the rest — and even then, I'd likely extract just that one piece rather than splitting everything up front.

**Q: How would you scale this to a million users?**
A: Full answer in [Section 6](#6-scalability-discussion) — summarized: PostgreSQL with read replicas (reads >> writes, per the capacity math), a Redis cache in front of the redirect lookup sized around the "hot 20% of links" estimate, a distributed ID generation scheme if collision-retry overhead becomes measurable, horizontal scaling of stateless Express instances behind a load balancer, and moving click tracking to an async queue-based pipeline so it never touches the synchronous request path.

**Q: What's the biggest bottleneck right now, as built?**
A: Two, concretely: (1) SQLite's single-writer lock, which is fine for a demo but not for concurrent production writes, and (2) the in-memory rate limiter, which silently stops enforcing its stated limit the moment you run more than one server instance — both are already documented in code comments as known, deferred issues with a specific fix identified.

**Q: How would you optimize the database further?**
A: The unique index on `shortCode` already covers the critical query. Next steps would be: confirm query plans with `EXPLAIN ANALYZE` once on real Postgres data volume, add a partial index on `expiresAt` if expired-link cleanup queries become frequent, and consider read replicas once read QPS is high enough that a single Postgres primary becomes the constraint.

**Q: What are the security concerns with this project as built?**
A: No auth means anyone who knows a short code can view its stats or delete it; the frontend renders user-submitted `longUrl` values via `innerHTML`, which is a real stored-XSS risk that should be fixed by switching to `textContent`/escaped interpolation; and there's no allow/deny-list on redirect destinations, so the service could in principle be abused to redirect through this domain to a malicious site. All three are named directly in [Section 4](#4-security-considerations), with concrete fixes.

**Q: Why is the click-count update not awaited? Isn't that risky? Is your system CP or AP?**
A: Neither, uniformly — different operations make different trade-offs. Link creation is consistency-favoring (the `@unique` constraint means it never sacrifices correctness for availability). Click tracking is availability/latency-favoring: a failed click-count update is invisible to the end user and only logged server-side, which is correct because the user's goal (reach the destination) has already been fulfilled by the time that update runs. I'm explicitly prioritizing the critical path over a non-critical side effect, and I can name exactly which parts of the system make which trade-off and why (full framing in [Section 1](#1-system-design-framework-requirements-capacity-estimation--trade-offs)).

**Q: How would you test this if you were starting the test suite today?**
A: Bottom-up — pure functions first (`isValidUrl`, the alias regex, `generateShortCode`), then integration tests against a real test database for each controller function's happy path and error paths (404/409/410/500), then end-to-end tests with `supertest` against the actual Express app. Full priority list in [Testing & Debugging in PROJECT_DOCUMENTATION.md](PROJECT_DOCUMENTATION.md#9-testing--debugging).

---

## 9. Code Walkthrough Guide

If an interviewer says "open VS Code and walk me through this," follow this exact order — it tells a story (requirements/estimation → schema → business logic → routing → entry point → frontend) rather than a random file tour, and it front-loads your best material before you risk running out of time.

### Step-by-step

1. **State requirements and capacity numbers out loud first, before opening any file** — the functional requirements and the back-of-envelope math from [Section 1](#1-system-design-framework-requirements-capacity-estimation--trade-offs). This costs you 60–90 seconds and immediately signals you think like a system designer, not just a coder.

2. **`prisma/schema.prisma`** — Then open your editor here. It's the smallest file and defines the entire data model in ~10 lines. Explain each field, point out `@unique` and `@@index`, and mention the SQLite-now/Postgres-later comment inline in the file — this immediately signals you think about production concerns, not just "make it work."

3. **`src/controllers/urlController.ts` → `createShortUrl`** — Your best material. Walk the validation steps in order, explain the custom-vs-random branch, and specifically call out the collision-retry loop and *why* the DB constraint is the real guarantee, not the retry loop itself.

4. **`src/controllers/urlController.ts` → `redirectToLongUrl`** — Your second-best material. This is where you explain the fire-and-forget click update — say out loud *"this is the one decision in this codebase I'd point to as the most 'senior engineering' choice"* and explain why ([Core Features Deep Dive in PROJECT_DOCUMENTATION.md](PROJECT_DOCUMENTATION.md#8-core-features-deep-dive)). Also mention the `410` vs `404` choice for expired links — it's a small detail that signals HTTP semantics fluency.

5. **`src/routes/urlRoutes.ts`** — Quick stop. Show the full route table in one glance, point out that rate limiting is scoped to exactly one route (the write path), and explain why the wildcard `:shortCode` route has to come last.

6. **`src/middleware/rateLimiter.ts`** — Quick stop. Read the comment block out loud (it already explains the in-memory-vs-Redis tradeoff for you) — this is a good moment to demonstrate you know the limitation exists *and* the fix, without needing to have implemented the fix.

7. **`src/server.ts`** — Tie it together. Show the middleware order (`cors` → `json` → `static` → `routes` → `404`) and explain *why* order matters here (json parsing must precede any handler reading `req.body`; the 404 catch-all must be last).

8. **`src/config/db.ts`** — 30 seconds. Just point out it's a singleton and explain why (avoiding a new connection pool per request).

9. **`public/index.html`** — Only if there's time left, or if asked specifically about the frontend. Be upfront that it's intentionally minimal/vanilla and why ([Frontend Deep Dive in PROJECT_DOCUMENTATION.md](PROJECT_DOCUMENTATION.md#6-frontend-deep-dive)) — don't let this become the focus of the walkthrough.

### How to avoid confusion while presenting

- **Don't open every file "just to be thorough."** `generateShortCode.ts` is one function — mention it verbally when you reach the collision-retry logic in step 3 rather than context-switching files for three lines of code.
- **Narrate before you scroll.** Say what you're about to show before showing it ("now I'll show you how uniqueness is actually guaranteed") so the interviewer isn't reading code cold while you talk over them.
- **When you hit a gap (no auth, no tests), name it immediately and confidently** rather than hoping they don't ask — it reads as self-awareness, not weakness, and it's a natural bridge into the scaling/security discussion where you have a lot to say.
- **Keep this document's Section 2 Mermaid diagram open in a second tab/preview** so you can point back to "where are we in the request lifecycle" as you move between files.
