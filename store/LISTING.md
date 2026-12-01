# Chrome Web Store: Pons Pays

Everything the developer console asks for, in the order it asks. Copy each block as is.

**Upload:** `pons-pays-extension.zip` at the project root (manifest at the zip root).
Rebuild it with `sh extension/build.sh` after any change, and bump `version` in
`extension/manifest.json` before every new upload.

---

## 1. Package

Upload `pons-pays-extension.zip`. The name, summary and icon come from the manifest:

- **Name:** Pons Pays
- **Summary (132 max):** See what a token's creator actually made, right on ponsfamily.com. Live data from Pons Pays.
- **Version:** 1.2.0

## 2. Store listing

**Description**

```
What did the creator actually make?

Pons shows you a token's market cap. Pons Pays shows what its creator earned, right on the token page.

ON EVERY TOKEN PAGE
Open any token on ponsfamily.com and a small card appears with:
• What the creator made, in dollars and in the paired asset
• The real trading volume behind it, and the creator tax
• The peak price move
• Who launched it, and how many of their tokens graduated
• A link to the full breakdown on ponspays.xyz

Older v1 tokens are covered too: they have no creator tax, so Pons Pays adds up every payout from the pool.

FROM THE TOOLBAR
Click the icon to see the total paid to Pons creators, the top earners, and to search any token by name, ticker or contract address.

PRIVATE BY DESIGN
No wallet, no account, no tracking. It only runs on ponsfamily.com and only asks ponspays.xyz for public token data.

Not affiliated with Pons. Not financial advice.
```

- **Category:** Tools
- **Language:** English

**Graphic assets** (all in `store/`):

| Field | File |
|---|---|
| Store icon (128×128) | `icon-128.png` |
| Screenshots (1280×800) | `screenshot-1.png` … `screenshot-4.png`, in that order |
| Small promo tile (440×280) | `small-promo-tile-440x280.png` |
| Marquee promo tile (1400×560) | `marquee-1400x560.png` (optional) |

- **Homepage URL:** https://www.ponspays.xyz/extension
- **Support URL:** https://www.ponspays.xyz/extension
- **Official URL:** leave empty (needs the domain verified in Google Search Console; optional)

## 3. Privacy

**Single purpose**

```
Show how much a Pons token's creator has earned, on ponsfamily.com token pages and in the toolbar popup.
```

**Permission justifications**

- **storage**
  ```
  Remembers one setting on the user's computer: whether they minimized the card on the token page.
  ```
- **activeTab**
  ```
  When the user opens the popup, it checks whether the current tab is a ponsfamily.com token page so it can show that token's numbers at the top.
  ```
- **Host permission (https://www.ponspays.xyz/\*)**
  ```
  Fetches public token data (creator earnings, volume, top earners, search results) from ponspays.xyz, the extension's own API.
  ```
- **Content script on ponsfamily.com**, if asked separately
  ```
  Reads the token address from the URL of ponsfamily.com token pages and shows a card with that token's creator earnings. It runs on no other site.
  ```

**Remote code:** No, I am not using remote code. (All JavaScript is in the package; the extension only fetches JSON data.)

**Data usage:** don't tick any data type. The extension collects no personal or user data: it sends a public token contract address (from ponsfamily.com URLs) and popup search text to ponspays.xyz, keeps no logs tied to a user, and stores only the minimize setting locally.

Then tick all three certifications:
- I do not sell or transfer user data to third parties, outside of the approved use cases
- I do not use or transfer user data for purposes that are unrelated to my item's single purpose
- I do not use or transfer user data to determine creditworthiness or for lending purposes

**Privacy policy URL:** https://www.ponspays.xyz/privacy

## 4. Distribution

- **Payments:** Free
- **Visibility:** Public
- **Regions:** All regions

## After it's approved

Send the store link: the Download button on ponspays.xyz/extension becomes "Add to Chrome"
and the Developer mode steps go away.
