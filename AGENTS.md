# IPO Master

Aggregates Korean IPO (공모주) subscription schedules/pricing from multiple sites
into one dashboard, and sends a daily Telegram summary.

Tech: Next.js 15 (App Router, Turbopack dev), Playwright for scraping, Cheerio/axios
for simpler fetches, Tailwind CSS 3.

## Commands

- `npm run dev` — dashboard (Turbopack)
- `npm run build` / `npm run start`
- `npm run lint`
- `npm run data:update` — runs `scripts/aggregate.ts`, scrapes IPO sources
- `npm run override:apply` — applies manual corrections from `scripts/override.json`
- `npm run admin:edit` — `scripts/edit-override.mjs`, edit overrides interactively
- `npm run generate:summary` — builds the Telegram summary text
- `npm run notify:telegram` — generates and sends the summary (`--send`)
- `npm run notify:failure` — sends a failure notice (`--failure`)

## Key files

- `scripts/aggregate.ts` — scraper orchestration; add new source classes here
  (uses Playwright, so it can click/interact with pages, not just parse static HTML)
- `scripts/scrapers/` — individual site scraper implementations
- `scripts/generate-ipo-summary.ts` — Telegram message text/layout
- `public/data/ipo_list.json` — the collected IPO data; acts as this app's DB
- `public/data/competition_override.json` — manual corrections applied on top of
  scraped data
- `src/app/page.tsx` — main dashboard UI
- `src/types/` — IPO data shape (`id`, `name`, `date`, etc.)

## Gotchas

- Source sites change their DOM/class names periodically; a "no data" or
  selector error usually means `scripts/aggregate.ts` (or a file in
  `scripts/scrapers/`) needs its selectors updated, not a real outage.
- Manual data fixes go through `scripts/override.json` + `npm run override:apply`,
  not by hand-editing `public/data/ipo_list.json`.
- Duplicate Telegram notifications usually mean the external `scheduler` project
  (`c:/github/scheduler`) is invoking this project more than once a day — check
  there, not here, first.
