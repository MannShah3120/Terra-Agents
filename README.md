# Terra Agent - photos in, structured listing out, then a sales chat agent that sells it

Upload photos of any item. The app identifies the product type, reads the details that
category needs (odometer, model, condition, damage...), flags what is missing, writes a listing
draft, and saves everything as JSON.

## Run

```bash
npm install
cp server/.env.example server/.env     # then set FORTIFAI_BEARER_TOKEN
npm run db:up                          # Postgres on localhost:5432 (docker compose); tables are created on server start
npm run dev                            # server :3001 + client :5173
npm run dev:mock                       # same, but fake AI data - no API calls, no cost
TEST_DATABASE_URL=postgres://terra:terra@localhost:5432/terra npm test   # needs Postgres; each test file uses its own throwaway schema
```

## Run with Docker

```bash
cp server/.env.example server/.env     # set FORTIFAI_BEARER_TOKEN (and FORTIFAI_TIMEOUT_MS)
docker compose up --build              # open http://localhost:8080
MOCK_LLM=1 docker compose up --build   # fake data, no API calls
WEB_PORT=9000 docker compose up        # use another port
docker compose down                    # stop; the database (terra-db) and photos (terra-data) stay in their volumes
docker compose down -v                 # stop AND delete the database and all uploaded photos
```

Three containers: `db` (Postgres 16), `web` (nginx serving the built React app and proxying `/api`) and `server`
(the API, not published to the host). Listings, chats and photo paths live in Postgres (`terra-db` volume); the photo
files live in the `terra-data` volume at `/data/uploads`.

## Accounts: selling and buying

One account does both. The top bar has two groups: **Buy** (Browse, My chats) and **Sell** (My listings, Buyers).

Sign-up is with name, email and password (`server/src/auth.js`: scrypt-hashed passwords, a random session token in an
HttpOnly cookie, only its hash stored). Every listing belongs to the seller who uploaded it, and listing / buyer endpoints answer
404 for anyone else's. `/api/chat` and `/api/product-packs` stay open to people without an account.
The first account created takes over any listings that existed before accounts (they have no owner).

### Selling

- **My listings**: one card per product, led by its best photo (`server/src/cover.js` ranks photos by what they show). A listing has two tabs,
  *Description* and *Interested buyers* (`#/listings/<id>/buyers`); *Price & details* opens the editor for the asking / lowest price and confirming details.
- **Buyers** (`#/buyers`): every buyer across all listings. Each buyer card has a status and a buying chance (green 65%+, yellow 35-64%, red below 35%).
  The number is an instant estimate from chat signals (`assess()` in `server/src/sales/leads.js`: agreed price, offers, contact details, how recently they wrote).
  An agreed price only counts while the buyer holds to it: the chat model reports each message's `buyer_stance`, and a buyer who asks for less after agreeing, or says they are out, is no longer shown as "Deal agreed".
  The small **AI** button reads the whole chat with the model and shows a summary, what the buyer wants, concerns, next steps and its own status and percentage;
  that reading is saved (`chat_insights`) and used on the card from then on. The seller's lowest price is never sent to the model.

A seller's own "Try the buyer chat" sessions are marked as previews and do not count as buyers.

### Buying

- **Browse** (`#/browse`, `server/src/market.js`): the finished, confirmed listings of *other* sellers, grouped by type (cars, two-wheelers, electronics, furniture) with search.
  Your own listings are never shown. A product page (`#/browse/<id>`) has the photos, description, condition, details and the seller; what a buyer sees is whitelisted field by field,
  so the seller's lowest price and private fields (e.g. a number plate) never leave the server.
- **Chat with seller** starts the sales chat about that product (`POST /api/market/<id>/chat`); the reply comes from the seller's sales assistant, which holds the seller's price rules.
  One chat per buyer and product: pressing it again goes back to the same conversation. A chat started this way is private to its buyer (`chat_sessions.buyer_id`; anyone else gets 404),
  and the seller sees that buyer by account name under *Buyers*. Nobody can chat to buy their own listing.
- **My chats** (`#/chats`): the buyer's own chats, one per product, with the product's photo, price and the last message. Just the conversation: no summary, status or score (those are the seller's view).

## Pipeline (server/src/pipeline.js)

| Step | Uses the LLM? | What it does |
|---|---|---|
| 1. Prepare images | no | Fix rotation, strip EXIF/GPS, make a small and a large copy |
| 2. Classify | yes (vision) | Category + shot type of every photo (small copies) |
| 3. Extract | yes (vision) | Fills the category pack's fields with value, confidence, evidence and source photo; grades condition; lists damage and inconsistencies |
| 4. Listing draft | yes (text) | Title, description, highlights, keywords from the verified record only |
| 5. Price estimate | no | Range, tiers and asking-price verdict from market comps (see Pricing) |

Missing fields, missing photos and follow-up questions are computed in code from the pack, not by the model.

## LLM provider (server/ai/provider.js)

All model calls go through `runLLM()` in `server/ai/provider.js`. `LLM_PROVIDER` picks the primary
(`gemini` recommended; `fortifai` = Qwen on vLLM, `groq` and `claude` are also wired up there) and Groq is the
automatic fallback when `GROQ_API_KEY` is set. For Gemini set `GEMINI_API_KEY` and `LLM_PROVIDER=gemini`; the
default model is `gemini-3.5-flash-lite` (about 10 s for a 2-photo listing; `gemini-3.5-flash` was far slower when tested).
For Fortifai set `FORTIFAI_BEARER_TOKEN` and `FORTIFAI_TIMEOUT_MS=180000` (the 30 s default is too short for several photos).

`FORTIFAI_INSECURE_TLS=1` skips HTTPS certificate verification for the Fortifai connection only (a temporary workaround
while its certificate is expired; the app logs a warning). Gemini, Groq and Claude connections stay fully verified.

Fortifai is called with `temperature` 0.1 and `presence_penalty` 0 for every profile (override with `FORTIFAI_TEMPERATURE` /
`FORTIFAI_PRESENCE_PENALTY`); `top_p` 0.8 and `top_k` 20 are unchanged. Other providers keep their own sampling.

### Choosing the model

Signed-in users get a model picker in the top bar (`GET` / `PUT /api/llm`) listing the three providers and the models
each offers; providers without an API key on the server are greyed out. Switching applies to the running server for
everyone and resets to `.env` on restart; `LLM_SWITCHING=off` makes it read-only.

| Provider | Models offered | Key |
|---|---|---|
| Gemini | `gemini-3.5-flash-lite` (default), `gemini-3.5-flash` | `GEMINI_API_KEY` |
| Fortifai | `Qwen/Qwen3.6-35B-A3B-FP8` | `FORTIFAI_BEARER_TOKEN` |
| Claude | `claude-sonnet-5-5` (default), `claude-haiku-5-5`, `claude-opus-5-5`, `claude-fable-5-2` | `ANTHROPIC_API_KEY` |

The model set in `.env` (`GEMINI_MODEL`, `CLAUDE_MODEL`, ...) is always offered, and `GEMINI_MODELS`, `FORTIFAI_MODELS`,
`CLAUDE_MODELS` (comma separated) add more. Groq stays the automatic fallback and is not in the picker. Claude receives
photos as image blocks, so the photo steps work with it too.

Note: Groq's free tier caps at about 8k tokens/minute, which is too small for multi-photo extraction, so as a fallback it can fail with 413.

Fortifai's JSON mode guarantees valid JSON but not *our* schema, so `server/src/llm.js` puts a
template of the expected output in the prompt, validates the reply with Ajv, and retries once with
the validation errors if it does not match.

`provider.js` is CommonJS; `server/ai/package.json` marks that folder as such so the ESM server can import it.

## Market check (server/src/marketSearch.js)

After extraction, the app looks for similar items listed elsewhere and shows them in the "Market check" tab, and
the Pricing step prices against them. It never fails a listing: if no source works the tab explains why.
`MARKET_PROVIDER` (default `scrape`) lists the providers to try, in order.

**`scrape`** (server/src/marketScrape.js): no search API and no Google. It builds a listing-page URL from the extracted
brand / model / city, opens it in headless Chromium (Playwright) so the page's JavaScript runs, and reads the
listing cards (year, km, city, asking price) from the page text.
- Sources: **BikeWale** for two-wheelers, **CarWale** for cars. Other categories (electronics, furniture, other) have
  no source yet and say so. Adding one means a new entry in `ADAPTERS` plus a hand check that its page renders prices.
- OLX and Droom were tested and refuse automated browsers (connection reset / 403). A site that blocks us is reported
  as blocked and skipped; there is no attempt to get around it. Check each site's terms before using this commercially.
- Polite by design: 1-4 page loads per listing, pages one at a time, images/fonts not downloaded, results cached for
  `MARKET_CACHE_MINUTES` (default 360). Only brand / model / city leave the server (in the URL); photos never do.
- First run needs the browser: `npx playwright install chromium` (the Docker image does this, adding ~400 MB).
- The model page is tried most-specific first ("Swift VXi", then "Swift"). If a page layout changes, `parseCards`
  finds nothing and the status becomes `unavailable` rather than returning wrong data.

**`gemini`** (opt-in, `MARKET_PROVIDER=scrape,gemini` or `gemini`): asks Gemini with Google Search grounding. Needs
`GEMINI_API_KEY` and a billed Google AI project (a free key returns 429). Only extracted attributes are sent.

`MARKET_SEARCH=0` turns the whole market check, and so pricing, off. This is not a reverse image search (see below).

- Reverse image search (to detect reused or stolen photos) is not built: Google Cloud Vision refuses API keys and
  needs a service account, and TinEye / SerpAPI need paid keys.

## Pricing (server/src/pricing.js)

Runs after the market check and is plain code, not an LLM call: the model reads photos and searches the web, the
price itself is arithmetic on those results, so it is repeatable, explainable and unit-tested.

1. **Parse** the market listings into numbers (`Rs 4,50,000`, `4.7 lakh`, `85k`, `45k km`, year from the title).
2. **Filter** comps that are unreadable, in another currency, duplicated, for a different model (checked against the
   extracted model, skipped when the model was low-confidence) or price outliers. Every exclusion is kept with its reason.
3. **Adjust** each remaining comp to this item for age and kilometres; comps that share more known facts get more weight.
4. **Estimate**: weighted median and quartiles, times a condition multiplier (excellent 1.05 / good 1.0 / fair 0.88 / poor 0.70).
5. **Judge**: price range, tiers (quick sale / expected sale / recommended listing / stretch), confidence
   (comp count, spread, unknown condition/year/model, no verifiable sources) and a verdict on the seller's asking price.

Comps are asking prices, so `expected_sale` is `asking_discount` (default 5%) below them. Parameters live in each pack's
`pricing` block (`depreciation_per_year`, `per_10k_km`, `asking_discount`, `condition`) and are validated at start-up;
a category without one falls back to comps-only pricing. Result is stored as `pricing` in the listing record and shown in the
"Pricing" tab. If there are no usable comps it says `insufficient_data` and why, rather than guessing a number.

## Sales chat agent (server/src/sales/)

A chat agent that talks to buyers like a friendly shop executive and sells whatever a **product pack** contains. The agent
code knows nothing about any product: swap the pack and it sells something else. Open the **Sales chat** tab in the app.

```bash
npm run dev:mock      # fake replies, to try the UI with no API cost
npm run dev           # real model (see "LLM provider"); set LLM_PROVIDER=gemini or claude for the best Gujarati / Hindi
```

**Product pack** = one JSON file in `server/product_packs/` (see `terra-demo.json`, which is sample data):
`business` (name, hours, address), `persona`, `greeting`, `policies` and `faqs` (free text: payment, warranty, delivery...),
`qualifying_questions` (what to learn from the buyer; `required` ones are asked first, like the seller's compulsory
details), and `products[]` (id, name, price, `negotiable` + `min_price` or `max_discount_pct`, `status`, condition, highlights,
honest `drawbacks`, `specs`, `tags`, `images`). A pack with `"include_listings": true` also sells every confirmed listing
made by the photo flow (private fields such as the number plate are left out). Packs are validated at start-up.

**Language.** The customer chooses: English, Hindi, Gujarati, Hinglish or Gujlish (Hindi / Gujarati in English letters),
in English, Gujarati or Devanagari script. The script is read from the characters in code; the reply is checked against it
and against real Gujarati / Hindi words for Hinglish / Gujlish, with one corrective retry. A short message like "ok" keeps
the language so far, and the customer can ask to switch at any time.

**What the model decides and what code decides.** The model writes the words. Code owns what must be right:
- *Prices*: the customer's offer is read in code ("4.8 lakh", "૪ લાખ", "५० हजार") and `negotiation.js` returns a binding
  decision. The price does not drop at the first ask: round 1 keeps the asking price and the agent makes the case for the item,
  then it comes down in steps (about 40%, then 75% of the room), the last step is the floor, said once as the best price and
  after that only repeated. An offer that reaches the price of the current round is accepted at the offer; a far-too-low offer
  is not a round; a settled price is not reopened. The floor is never put in a prompt or an API response, a reply that
  mentions a percentage while negotiating is rejected (buyers never learn how much room there is), and a reply that quotes a
  price not in the data is retried, then replaced by "let me confirm with the team" + hand-off.
- *Phone number*: read from the message with a regex, not by the model.
- *Which products it can talk about*: only the pack's products (a relevant shortlist for large catalogues). Facts not in the
  pack get "I'll confirm with the team" (`handoff` flag), never a guess.
- *Honesty*: it sounds human but does not claim to be one; if sincerely asked it says it is the business's virtual assistant.

**The seller's price for an uploaded listing.** Once the photos are read, the listing page has a *Price for buyers* card:
the asking price (pre-filled from the market recommendation, or the price typed at upload) and an optional lowest price,
entered as an amount or as a percentage below the asking price (`PUT /api/listings/:id/sale-price
{asking_price, floor_mode: "value"|"percent", floor}`; stored in `listings.data.sale` and mirrored in `sale_price` /
`floor_price`). With no lowest price the chat goes at most `LISTING_DEFAULT_DISCOUNT_PCT` (default 10) below the asking price
(a pack's `listing_defaults.max_discount_pct` overrides that). A lowest price equal to the asking price makes it a fixed
price. The seller can open a buyer chat for the listing straight from that card (the pack needs `"include_listings": true`).

**Offers near the lowest price.** Code decides what to do with an offer; the model only words it. An offer far below the lowest price is declined politely
(the chat never hands over to a person for it). One that the buyer holds just under the lowest price (within `NEGOTIATION_NEAR_MISS_PCT`, default 5, as a % of the asking
price) tells the buyer the seller will look at it and raises an alert for the seller: a "close offer" pill in the chat list, a banner on the listing, and `seller_alerts` on
`GET /api/chats` and `GET /api/listings/:id/chats`. These numbers live in config only, never in a prompt, and the alert never contains the lowest price.

**All, demo or live.** The Sales chat picker offers, for each pack, *Live listings* (confirmed uploads only; the default), *All products* (sample items plus every confirmed upload; the catalogue is re-read on every message, so something listed mid-chat is found too) and *Demo products* (the pack's own sample items). Live listings and
All products need `"include_listings": true` in the pack. A chat only ever sees the source it was started with
(`POST /api/chat {pack_id, source: "demo"|"live"}`; no `source` = both, as before; a chat started for a `listing_id` is live).
`GET /api/product-packs` lists each pack with its sources and item counts.

API: `GET /api/product-packs`, `POST /api/chat {pack_id}` (returns the opening line), `POST /api/chat/:id/messages {message}`,
`GET /api/chat/:id`, `GET /api/chats` (conversations with lead name / phone / visit time / hand-off).
`POST /api/chat` also takes an optional `listing_id` (an uploaded product from the photo flow, when the pack has
`include_listings`): the chat is then about that product from the first message. `GET /api/listings/:id/chats` lists the chats
about one upload. Chats are saved in Postgres (see Database). Customer messages are limited to 1000 characters.

Known limits: no login or rate limiting yet (anyone who can reach the API can chat and list conversations); one agent
persona per pack; text only; leads are stored, not yet pushed to WhatsApp / CRM; not tested with a human Gujarati reviewer
beyond the sample conversations, so have a native speaker review the tone before launch.

## Category packs (server/packs/*.json)

The "product data file". Each pack lists the fields to extract, the photo checklist, a condition
rubric and listing style, and can `extends` another pack (`car` -> `vehicle` -> `_base`).
**To add a category, add one JSON file** - no code changes. The extraction JSON schema is
generated from the pack, so the model can only return the fields you declared.

## Database (Postgres)

Set `DATABASE_URL` (default in `server/.env.example`; docker compose sets it for the server). The server applies the SQL
files in `server/db/migrations/` on start-up and records them in `schema_migrations`; to change the schema add a new
numbered file, never edit an applied one. `DB_SCHEMA` (default `public`) keeps everything in its own schema.

| Table | What it holds |
|---|---|
| `listings` | One row per upload: status, category, title, city, asking price, `details_confirmed`, **`image_count`** (photos uploaded), **`chat_count`** (chats about it), and `data` (JSONB, the full record below) |
| `listing_images` | One row per photo: `file_path` (relative to the uploads folder), size, dimensions, classified `shot_type`, `usable`, `note` |
| `chat_sessions` | One row per chat: **`listing_id`** (the uploaded product it is about), language, script, stage, hand-off, lead name / phone / visit time / budget, `message_count`, **`listing_count`** (uploaded products discussed), `state` (JSONB, what the agent has learned) |
| `chat_messages` | The transcript, one row per message (`seq`, `role`, `content`, `language`, `script`) |
| `chat_session_products` | Every product a chat discussed: `product_id`, `listing_id` (set for uploads), `source` (`pack` / `listing`), `mention_count`, `agreed_price` |

`chat_sessions.listing_id` is set when a chat is started for an upload, or to the first upload the customer shows interest
in. Counters are recomputed from the rows whenever a chat is saved, so they cannot drift.

Photos are saved as files in `UPLOADS_DIR` (default `server/data/uploads`; `/data/uploads` in Docker) as
`<listing id>/<n>.jpg` and served at `/api/uploads/<listing id>/<n>.jpg` (the older `/api/listings/:id/images/:file` still works).
Back up the database and the uploads folder together.

## Output

Each listing's full record is the `data` column of its `listings` row (and `GET /api/listings/:id`), with its photos in
`listing_images`. Top-level keys: `category`, `images` (shot type per photo), `product.fields` (value,
confidence, source, evidence, source photos per field), `product.attributes` (flat key -> value),
`condition`, `warnings`, `missing`, `listing`, `market`, `pricing`, `meta` (model, timings per step, retries).

## Known limits

- JPEG / PNG / WebP only (iPhone HEIC must be exported as JPEG).
- Odometer tampering and hidden damage cannot be detected from photos. Low-confidence values are
  flagged for the seller to confirm.
- Prices are derived from asking prices on public listing pages, not from completed sales or a price database. Only two-wheelers (BikeWale) and cars (CarWale) have a source so far. Variant/trim is not matched. Rupees only.
- No auth and no publishing yet - those are the next steps. (The sales chat has the same limits; see its section.)
