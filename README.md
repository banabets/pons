# Pons Pays

**What did the creator make?**

Pons shows you a token's market cap. Pons Pays shows what its creator actually earned,
and who launched it. Live data from Pons's public API. No wallet, no login.

---

## Run locally

```bash
npm install
node dev.js
# http://localhost:8787
```

Node 18+. `dev.js` mirrors Vercel: static files, the `api/` functions and the rewrites.
To try the AI chat locally, create `.env.local` with `ANTHROPIC_API_KEY=...` (never committed).

## Launch checklist

Things only the owner can do, in order:

1. **Domain.** Buy `ponspays.xyz` (Porkbun, ~$1.29 first year).
2. **Vercel.** `npx vercel login`, then `npx vercel` (preview) and `npx vercel --prod`.
   Connect the domain in Vercel → Settings → Domains.
3. **Environment variables** (Vercel → Settings → Environment Variables):

   | Variable | What for | Where to get it |
   |---|---|---|
   | `SITE_URL` | Absolute links in sitemap and Telegram | `https://ponspays.xyz` |
   | `AI_API_KEY` | The "Ask" AI chat (any OpenAI-compatible API) | Free: console.groq.com → API Keys. Or Gemini (aistudio.google.com) / OpenRouter |
   | `AI_BASE_URL` | Optional. Default `https://api.groq.com/openai/v1` | Gemini: `https://generativelanguage.googleapis.com/v1beta/openai` |
   | `AI_MODEL` | Optional. Default `llama-3.3-70b-versatile` | Gemini: `gemini-2.5-flash` |
   | `ANTHROPIC_API_KEY` | Optional: use Claude for the chat instead | console.anthropic.com |
   | `TELEGRAM_BOT_TOKEN` | Daily recap | Telegram → @BotFather → `/newbot` |
   | `TELEGRAM_CHAT_ID` | Daily recap | Your channel, e.g. `@ponspays`. Add the bot as channel admin. |
   | `CRON_SECRET` | Protects the daily recap endpoint | Any long random string |
   | `CHAT_MODEL` | Optional, only with `ANTHROPIC_API_KEY` | — |

4. **`config.json`**: fill in what you have. Empty fields are simply hidden.

   ```json
   { "x": "@ponspays", "telegram": "ponspays", "token": "0x…your token…" }
   ```

5. **Analytics.** Vercel → Analytics → enable Web Analytics (the script is already in the page).
6. **Check after deploy:**
   - `https://ponspays.xyz/api/pons?r=analytics` returns JSON
   - `https://ponspays.xyz/t/<any token>` shows the token, and pasting that link in X shows its image
   - `https://ponspays.xyz/api/digest?dry=1` with header `Authorization: Bearer <CRON_SECRET>` returns the recap text

## Pages

| URL | What it is |
|---|---|
| `/` | Paid to creators (big number + chart), Top earners, Just launched |
| `/t/0x…` | Token: what the creator made, breakdown, price, links, who launched it |
| `/c/0x…` | Creator: total made, every token they launched |
| `/?q=name` | Search tokens by name or ticker |
| `/explore` | Trending · New launches · Top earners, with pair filters |
| `/simulator` | What you'd make for a given volume and tax (`?tax=2&vol=50000` to share) |
| `/how-it-works` | Where the numbers come from |
| `/extension` | The browser extension: what it does, download (`downloads/pons-pays-extension.zip`) and install steps |
| `/#ask` | Opens the AI chat (when `ANTHROPIC_API_KEY` is set) |

## API (`api/`)

| File | Route | Does |
|---|---|---|
| `pons.js` | `/api/pons?r=…` | Proxy to Pons (it sends no CORS headers) + aggregates: `analytics`, `token`, `earnings`, `candles`, `identity`, `profile`, `leaderboard`, `trending`, `search`, `feed`, `art` |
| `share.js` | `/t/…`, `/c/…` | Serves the page with title and preview image for that token/creator |
| `og.js` | `/api/og?t=…` / `?c=…` | Share image (1200×630 PNG): logo, what the creator made, stats, price line |
| `chat.js` | `/api/chat` | AI chat. GET tells the page if it's on; POST answers using the proxy's data as tools |
| `digest.js` | `/api/digest` | Daily Telegram recap + warning if the Pons API fails (Vercel cron, 15:00 UTC) |
| `seo.js` | `/robots.txt`, `/sitemap.xml` | With the real domain; keeps `/api/og` crawlable |

Everything is cached at the edge (`s-maxage`) so Pons isn't hammered.

## How the numbers work

- **Creator earnings** come from `?view=creator-earnings`, converted to USD at Pons's own rate.
- **Real volume** is derived: `volume = earnings / (0.007 + tax)`. On graduated tokens Pons's own
  `volume` field often comes in far too low; the hourly candles match the derived number.
- **Top earners** is a sample: the 80 largest tokens by market cap, not every token ever.
- **Older v1 tokens** have no `creator-earnings` view. Like Pons's own site, we add up their
  `?view=payouts` instead (paid in the quote token). Their total volume is unknown (the formula
  is v2-only and Pons's `volume` field there is 24h), so we show the payout count instead. If payouts can't be loaded: "No data", never $0.

## Known limits

- The Pons API is undocumented. If it changes, the site breaks; the daily recap warns you.
- Hobby (free) Vercel crons run once a day, so Telegram gets a daily recap, not instant alerts.
- `npm audit` flags `fflate` (via `satori`) for malformed ZIP64 input. We only feed it our own
  font files, so it doesn't apply here.

Not financial advice. Not affiliated with Pons.
