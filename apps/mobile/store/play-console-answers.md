# Google Play Console — answers for Storo (com.thestoro.app)

## Launch-day order (once Google approves the identity + both phone numbers are verified)

1. **Create app** — App name «Storo», default language **Arabic – ar**, **App**, **Free**,
   tick the two declarations (Developer Program Policies, US export laws) — the account owner ticks these.
2. **Testing → Closed testing → Create track** (name: `beta`) → **Testers**: add the Google Group / ≥12 emails,
   save, copy the **opt-in link**.
3. **Create release** on that track → Play App Signing: **Use Google-generated key** (default) →
   upload `storo-android.aab` (first upload is manual) → release name `1.0.0 (2)` →
   release notes (ar): «أول نسخة تجريبية من ستورو: كاشير بالباركود، مخزون لحظي، عملاء، تقارير، ومساعد ذكي.»
4. **App content** — fill every section from the tables below (Privacy policy, App access, Ads,
   Content rating, Target audience, Data safety, Financial features, News, Government, Health, Data deletion).
5. **Store presence → Main store listing** — texts + icon + feature graphic + 8 screenshots (below);
   **Store settings**: category Business, email support@thestoro.com, website https://thestoro.com.
6. **Countries**: Egypt first (+ Saudi Arabia, UAE, Kuwait, Qatar, Bahrain, Oman, Jordan if wanted).
7. **Send for review** (Publishing overview) → once approved, send the opt-in link to the 12 testers;
   each one opts in and installs. Keep them opted in **14 days**.
8. Day 14+: **Dashboard → Apply for production** → answer the short questionnaire about the test →
   after approval, promote the release to **Production**.

Later releases: `eas build -p android --profile production` then `eas submit -p android`
(needs a Google Cloud service-account JSON at `apps/mobile/secrets/play-service-account.json`, never committed).

Copy these into Play Console → *Policy and programs → App content* and *Grow → Store presence*.
They must match what the app really does (same facts as the iOS privacy manifest in `app.config.ts`).

## Store listing (Main store listing, default language Arabic – ar)

| Field | Value |
|---|---|
| App name (30) | Storo |
| Short description (80) | كاشير ومخزون وعملاء في جيبك. بيع بالباركود، وتابع أرباحك أول بأول. |
| Full description | Same text as `store/store.config.js` → `apple.info["ar-SA"].description` |
| App icon 512×512 | `store/screenshots/android/icon-512.png` |
| Feature graphic 1024×500 | `store/screenshots/android/feature-graphic.png` |
| Phone screenshots (2–8) | `store/screenshots/android/01…08` (Play allows max 8 per device type; use 01–08) |
| Category | Business |
| Email | support@thestoro.com |
| Website | https://thestoro.com |
| Privacy policy | https://thestoro.com/ar/privacy |

Add an English (en-US) translation with the `en-US` texts from `store/store.config.js`.

## App access
**All or some functionality is restricted** → add instructions:
- Username / password: the demo owner account (same as App Store review — enter it yourself, never commit it).
- Note: "B2B point-of-sale. Sign in with the account above; it is the owner of a demo shop with an active plan, so every screen is reachable. Subscriptions are sold on the web only; the app has no purchase UI."

## Ads
**No, my app does not contain ads.**

## Content rating (IARC questionnaire)
- Category: **Utility, Productivity, Communication, or Other**
- Violence / sexual content / language / controlled substances / gambling: **No** to all
- User interaction: users can **not** chat with strangers (staff messaging is inside one shop) → answer **No** to "users can interact or exchange content with other users publicly"
- Shares user location with other users: **No**
- Expected result: **Everyone / 3+**

## Target audience and content
- Target age: **18 and over** only. Not designed for children.

## News app: **No**  ·  Government app: **No**  ·  Health app: **No**
## Financial features: **My app doesn't provide any financial features**
(It records a shop's own sales; it does not move money, lend, trade or hold funds.)

## Data safety

**Does your app collect or share any of the required user data types?** Yes
**Is all of the user data collected by your app encrypted in transit?** Yes
**Do you provide a way for users to request that their data is deleted?** Yes
→ Delete-account URL: https://thestoro.com/delete-account (also in app: Settings → حذف الحساب)

Sharing: **No data is shared.** AI providers (Google Gemini, Groq), hosting, email and crash
reporting process data on our behalf as service providers, which Play does not count as "sharing".

| Data type | Collected | Optional? | Purposes |
|---|---|---|---|
| Personal info → Name | Yes | Required | App functionality, Account management |
| Personal info → Email address | Yes | Required | App functionality, Account management |
| Personal info → Phone number | Yes | Optional | App functionality, Account management |
| Personal info → User IDs | Yes | Required | App functionality, Account management |
| Location → Precise location | Yes | Optional (staff check-in) | App functionality |
| Photos and videos → Photos | Yes | Optional (product photos) | App functionality |
| Audio → Voice or sound recordings | Yes | Optional (AI voice input) | App functionality |
| App activity → Other user-generated content (products, sales, customers, expenses) | Yes | Required | App functionality |
| App info and performance → Crash logs | Yes | Required | App functionality (not linked to the user) |
| App info and performance → Diagnostics | Yes | Required | App functionality (not linked to the user) |
| Device or other IDs | Yes | Optional (push token) | App functionality |

Processed ephemerally? Audio: **Yes** (sent for transcription, not stored). Everything else: No.

## Account deletion (Policy → App content → Data deletion)
- In-app path: Settings → حذف الحساب (confirmation dialog). Owners: store deleted after 30 days, cancellable. Staff: login deleted immediately.
- Web: https://thestoro.com/delete-account

## Testing (personal developer accounts created after Nov 2023)
Closed testing with **at least 12 testers opted in for 14 consecutive days** before applying for production.
1. Testing → Closed testing → create track → add an email list (Gmail addresses) of ≥12 testers.
2. Upload the AAB to that track (first upload must be manual in the console).
3. Share the opt-in link; each tester opts in and installs from Play.
4. After 14 days → Dashboard → Apply for production.
