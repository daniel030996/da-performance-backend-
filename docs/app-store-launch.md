# Ask Toby store launch checklist

This is Daniel’s part. The code, Capacitor projects, and cloud build workflow are in this repo. Nothing here should be committed as a secret.

## 1. Accounts and agreements

1. Enrol in the [Apple Developer Program](https://developer.apple.com/programs/) (£79 / year).
2. Create a [Google Play Console](https://play.google.com/console) account ($25 one-off).
3. In App Store Connect, accept the Paid Apps agreement and add tax / banking details. The app is a **paid download at £3.99**.
4. In Play Console, set up a payments profile. The Android app is also a paid download at £3.99.
5. If the Play account is a **new personal account**, Google requires a **closed test with at least 12 testers for 14 days** before production. Start that clock early.

## 2. Store products

Create the same product id on both stores:

| Product id | Type | Price | What it grants |
|---|---|---|---|
| (paid app) | Paid download | £3.99 | 5 searches |
| `searches_10` | Consumable in-app purchase | £1.99 | 10 searches |

Apple: StoreKit 2 consumable. Google: one-time in-app product, consumable.

## 3. Server secrets (Render)

On `da-performance-dvla-api`, add:

- `APPLE_ISSUER_ID`
- `APPLE_KEY_ID`
- `APPLE_PRIVATE_KEY`
- `APPLE_BUNDLE_ID=uk.co.asktoby.app`
- `GOOGLE_PLAY_PACKAGE_NAME=uk.co.asktoby.app`
- `GOOGLE_SERVICE_ACCOUNT_JSON`

Leave `WEB_FREE_SEARCH_LIMIT` **unset** until the apps are live. Then set it to `3`.

`REDIS_URL` is already used for the search log and will also store credit balances.

To let the owner sign in with unlimited searches, also set `OWNER_EMAIL`, `OWNER_PASSWORD_HASH`, and `OWNER_SESSION_SECRET`. Leave them unset to keep owner login disabled. See `docs/search-credits.md` for the hash format and the one-line Node command that generates the hash and secret.

## 4. Cloud builds (no Mac required)

GitHub Actions workflow: `.github/workflows/mobile-build.yml`

- Android: Ubuntu runner, debug/release APK or AAB
- iOS: macOS runner, archive for TestFlight

Alternative: [Codemagic](https://codemagic.io/) with the same `mobile/` folder.

After the first successful iOS archive, upload to TestFlight. After the first Android AAB, upload to Play Console internal / closed testing.

## 5. Store listing copy (draft)

**Name:** Ask Toby  
**Subtitle:** Your Pocket Mechanic  
**Short description:** Look up a UK reg, describe the fault, and get plain-English likely causes with garage and DIY cost ranges.

**Full description:**

Ask Toby is a pocket mechanic for UK cars. Pop in a registration, or pick the make and model, then say what the car is doing. Toby ranks likely causes from model-specific fault data, shows how common each cause is, and gives typical UK garage and DIY cost ranges.

The app includes:

- UK registration lookup
- Manual make / model / year / engine / trim search
- Quick symptoms: engine light, overheating, brakes, misfire
- Handy Guides: warning lights, safe to drive, before the garage
- Offline OBD code lookup
- My Garage for saved vehicles
- Urgent safety warnings when a symptom means stop driving

The £3.99 download includes 5 searches. You can top up 10 more searches for £1.99.

Guidance only, not professional advice. If the car does not feel safe, stop and call a garage or breakdown service.

**Keywords (Apple):** car, fault, mechanic, OBD, MOT, registration, diagnosis, UK

**Category:** Auto & Vehicles / Reference

## 6. Privacy policy

Use `https://asktoby.co.uk/privacy`. It now covers:

- anonymous app accounts and restore tokens
- search credit balances
- Apple / Google purchase receipts (transaction ids only)
- on-device My Garage and search history

No advertising trackers. No card details stored by Ask Toby.

## 7. Age rating answers (draft)

- Violence: none
- Sexual content: none
- Profanity: none
- Horror: none
- Drugs / alcohol / tobacco: none
- Gambling: none
- Unrestricted web access: no (the app talks to asktoby.co.uk and the stores)
- User-generated content: no public sharing
- Medical / treatment information: no — automotive guidance only
- Age: 4+ / Everyone, with a note that the app discusses vehicle safety

Apple questionnaire: not a medical device; not for children as a primary audience; no loot boxes.

## 8. Screenshots to capture

Capture on a 6.7" iPhone and a Pixel-class Android phone:

1. Home / vehicle search (Pocket Mechanic crest, yellow plate, Start Diagnosis)
2. Fault results with Urgent Safety and Toby’s Top Check
3. Manual search (make / model / year / engine / trim)
4. Handy Guide: Warning Lights
5. Codes tab with an OBD explanation
6. My Garage with a saved vehicle
7. Top Up screen (£1.99 / 10 searches) and Restore Purchases

App Store also wants a 6.5" set if you still support that size. Play wants a feature graphic (1024×500) and at least two phone screenshots.

## 9. Review notes for Apple

- Paid app, 5 searches included
- Consumable IAP `searches_10`
- Restore Purchases is on the Top Up tab
- No login
- Demo: use any valid UK registration the reviewer can supply, or Manual Search → Ford / Focus / 2019 / Petrol / 1.0, then “engine light on”
- Guidance only; urgent symptoms show a stop-driving banner

## 10. After approval

1. Publish both listings.
2. Put the real App Store and Play URLs into the website prompt (currently placeholder links in `public/web-limit.js`).
3. Set `WEB_FREE_SEARCH_LIMIT=3` on Render.
4. Confirm the live website still looks up cars, and that the fourth website search shows the store prompt.
