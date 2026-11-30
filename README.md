# Pons Pays

**What did the creator actually make?**

Pons exposes creator earnings in its API — it just never shows them on the token page.
This puts them on the page. Plus the real creator leaderboard: ranked by fees earned,
not market cap.

No wallet. No login. No build step.

---

## Run locally

```bash
node dev.js
# http://localhost:8787
```

Node 18+ only (uses native `fetch`). Zero dependencies, no `npm install`.

## Deploy

### Vercel (2 minutes)

```bash
npx vercel
```

Vercel picks up `index.html` as a static file and `api/pons.js` as a serverless
function automatically. Nothing to configure.

Or drag the folder into <https://vercel.com/new>.

### Why there is a proxy

The `ponsfamily.com` API **sends no CORS headers**, so the browser cannot call it
cross-origin. `api/pons.js` forwards a closed allowlist of routes and computes the
aggregates the API does not expose.

**If you deploy only `index.html`** (Netlify, GitHub Pages, a plain bucket) nothing
will load. The proxy is not optional.

---

## Proxy routes

| Route | Returns |
|---|---|
| `/api/pons?r=analytics` | Ecosystem totals + 139-day daily series |
| `/api/pons?r=token&a=0x…` | Normalized receipt + peak + creator history |
| `/api/pons?r=earnings&a=0x…` | Raw creator earnings |
| `/api/pons?r=candles&a=0x…` | Peak and series volume |
| `/api/pons?r=identity&q=user` | Creator lookup by `@username` |
| `/api/pons?r=profile&a=0x…` | Creator profile: launches + total earned |
| `/api/pons?r=leaderboard&n=15` | Ranking by real creator earnings (80-token sample) |
| `/api/pons?r=feed&n=20` | Newest launches + each creator's track record |
| `/api/pons?r=art&src=ipfs://…` | Token artwork proxy (IPFS → image) |

## Share routes (clean URLs + dynamic meta)

| URL | What it does |
|---|---|
| `/t/0x…` | Token page, with `<title>`/`og:` rewritten to that token's real numbers |
| `/c/0x…` | Creator page, same treatment |

`api/share.js` serves the same `index.html` with the meta tags rewritten, so a
shared link previews as **"TICKER: the creator made $X"** instead of the
generic card. Rewrites live in `vercel.json`.

Both also work as `/?t=0x…` and `/?c=0x…`; the clean paths are the ones to share.

All cached at the edge (`s-maxage`) so the upstream is not hammered.

---

## Methodology

### Creator earnings
Read from `?view=creator-earnings` — the amount accrued to the creator, denominated
in the asset the token is paired against. Converted to USD at the rate the same API
reports.

### Volume: derived, not reported
The creator keeps `0.70%` of every trade (their share of the 1% fee) plus `100%` of
their creator tax. Knowing the earnings and the rate, volume falls out:

```
volume = earnings / (0.007 + tax)
```

**Why not the `volume` field on `/api/launches`:** on graduated tokens it does not
reconcile: the reported figure can come in several times lower than what earnings
imply, while the hourly candles match the earnings. Two independent sources agree with each other and disagree
with the reported field. On tokens still on the curve the field is usually correct.

### Peak
Highest 1h candle divided by the first price in the series. Truncated series
(>1,000 hours) may understate the peak — flagged as partial in the UI.

---

## What this does not do

- Not financial advice, no price predictions, no token recommendations.
- The leaderboard ranks **fees**, which depend on volume — not on the token going up.
- Most tokens on the platform pay nothing. The median creator earns **$0**.

---

## Roadmap

- [ ] Telegram alerts when a top-20 earner launches something new
- [ ] Volume history instead of just the lifetime total
- [ ] Filter the leaderboard by pair (stock / stable / ETH)
- [ ] Verify totals against the chain RPC (`rpc.mainnet.chain.robinhood.com`)

## Analytics

`index.html` includes `/_vercel/insights/script.js`. It 404s locally and does
nothing; on Vercel, enable **Web Analytics** in the project dashboard and page
views start counting with no extra code. Do this before launch — otherwise you
will not be able to tell on day 14 whether anything worked.
