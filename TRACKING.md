# Tracking on tarverart.com

## Tag rules

Every link we share points at the site with three tags:

```
https://tarverart.com/?utm_source=SOURCE&utm_medium=MEDIUM&utm_campaign=CAMPAIGN
```

- Use only **lowercase letters, numbers and underscores**. No spaces, capitals, dashes or other characters. (Stripe silently drops any tag that has other characters or is over 150 characters, and our counter records it as `invalid`.)
- Our counter forgives small slips: it lowercases a tag and trims spaces around it and punctuation after it, so `Bio.` counts as `bio`. Stripe does not, so a slip can still lose the tag on a paid order. Check links before sharing them.
- **utm_source** is *where* the link was: `instagram`, `facebook`, `kit`, `qr`, `dm`.
- **utm_medium** is *how* it got there: `organic`, `email`, `print` or `paid`.
- **utm_campaign** is *what* it was: `bio`, a post (`tides_reel_dec`), a piece (`tides_2027`), an email (`new_piece_jan`).
- Optional **utm_content** tells two links in the same place apart (`top_button`, `photo`). It is passed to Stripe, but it is not in the weekly numbers.
- Pick a name once and never change its spelling. `instagram` and `ig` would be counted as two sources.
- A new channel needs **no site change**: make up a new source value that follows these rules and use it.

### Links in use

| Where | Link |
|---|---|
| Instagram bio | `https://tarverart.com/?utm_source=instagram&utm_medium=organic&utm_campaign=bio` |
| Instagram post or story | `https://tarverart.com/?utm_source=instagram&utm_medium=organic&utm_campaign=POST_NAME` |
| Facebook post | `https://tarverart.com/?utm_source=facebook&utm_medium=organic&utm_campaign=POST_NAME` |
| Kit email | `https://tarverart.com/?utm_source=kit&utm_medium=email&utm_campaign=EMAIL_NAME` |
| QR code on packaging | `https://tarverart.com/?utm_source=qr&utm_medium=print&utm_campaign=packaging` |
| Link sent by text or DM | `https://tarverart.com/?utm_source=dm&utm_medium=organic&utm_campaign=WHAT_IT_IS` |
| A paid ad, if ads come back | `utm_medium=paid`, with the source where the ad ran |

Kit emails, QR codes and texts or DMs send no referrer, so without tags these visits all show up as `none`. Always tag them.

## What the site counts

`site/track.js` sends three kinds of event to our own Worker (`/_ev`, in `worker/index.js`), which stores them in our Cloudflare D1 database:

| Event | When |
|---|---|
| `land` | Once per visit (a browser tab session), on the first page shown. Not on `/thank-you/` or the page not found page. |
| `buy` | A real tap on anything marked `data-track="buy"`. At most once per page view, so a double tap counts once. |
| `paid` | When `/thank-you/` opens after checkout, with the tags Stripe passes back. Not on a reload. |

Each event stores only the time, the Jacksonville date, the event, the page path, and utm_source, utm_medium and utm_campaign (`none` when missing). It never stores names, emails, IP addresses, cookies, the browser's user agent or any visitor ID. Nothing is counted from the page not found page, previews, localhost, automated browsers, crawlers or pages the browser loads ahead of time.

- **Kept 14 months.** Once a day the Worker deletes events older than 14 months.
- **Flood limit.** One sender can add at most 60 events a minute; anything over is dropped. Senders are told apart by a one-way hash of the IP address, used only as a short-lived counter and never stored or logged.

To count another button, give it `data-track="NAME"` (lowercase letters, numbers, underscores). It shows up as its own column on the weekly page. No other code is needed. Buy buttons on new pages use `data-track="buy"`.

## Our own devices

- Open `https://tarverart.com/?us=1` once in each browser on each phone or computer we use. It covers both `tarverart.com` and `www.tarverart.com`. Its events are stored marked `us` and are left out of the weekly numbers.
- `https://tarverart.com/?us=0` clears it in that browser, at both addresses.
- It is a cookie (`tarver_us`) that lasts 400 days and is set only in a browser that opened one of those two links. Do it again after clearing browser data. A private window, or a browser inside another app such as Instagram, is a separate browser.

## Reading the numbers

Every Sunday, for the Sunday to Saturday week just ended:

1. **Site visits**: Cloudflare Web Analytics.
2. **Landings, Buy taps and paid visits by source**: `https://tarverart.com/stats/`. It opens on the last full week; use Previous week for earlier ones. Cloudflare Access asks you to sign in first; no one else can open it. It also lists the latest 25 events, including ours.
3. **Paid orders**: the Stripe dashboard. Stripe is the official count.

Days run midnight to midnight, Jacksonville time.
