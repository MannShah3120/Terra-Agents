# Terra Agent - photos in, structured listing out, then a sales chat agent that sells it

Upload photos of any item. The app identifies the product type, reads the details that
category needs (odometer, model, condition, damage...), flags what is missing, writes a listing
draft, and saves everything as JSON.

## Run

```bash
npm install
cp server/.env.example server/.env     # then set FORTIFAI_BEARER_TOKEN
npm run dev                            # server :3001 + client :5173
npm run dev:mock                       # same, but fake AI data - no API calls, no cost
npm test                               # pack + pipeline tests (mock mode)
```

## Run with Docker

```bash
cp server/.env.example server/.env     # set FORTIFAI_BEARER_TOKEN (and FORTIFAI_TIMEOUT_MS)
docker compose up --build              # open http://localhost:8080
MOCK_LLM=1 docker compose up --build   # fake data, no API calls
WEB_PORT=9000 docker compose up        # use another port
docker compose down                    # stop; listings stay in the terra-data volume
docker compose down -v                 # stop AND delete all stored listings
```

Two containers: `web` (nginx serving the built React app and proxying `/api`) and `server`
(the API, not published to the host). Listings and images live in the `terra-data` volume at
`/data/listings`.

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
a category without one falls back to comps-only pricing. Result is stored as `pricing` in listing.json and shown in the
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
  decision: accept, or counter in steps ending at the floor. The floor is never put in a prompt or an API response, and a
  reply that quotes a price not in the data is retried, then replaced by "let me confirm with the team" + hand-off.
- *Phone number*: read from the message with a regex, not by the model.
- *Which products it can talk about*: only the pack's products (a relevant shortlist for large catalogues). Facts not in the
  pack get "I'll confirm with the team" (`handoff` flag), never a guess.
- *Honesty*: it sounds human but does not claim to be one; if sincerely asked it says it is the business's virtual assistant.

API: `GET /api/product-packs`, `POST /api/chat {pack_id}` (returns the opening line), `POST /api/chat/:id/messages {message}`,
`GET /api/chat/:id`, `GET /api/chats` (conversations with lead name / phone / visit time / hand-off). Chats are saved as
JSON in `data/chats/` (the `terra-data` volume in Docker). Customer messages are limited to 1000 characters.

Known limits: no login or rate limiting yet (anyone who can reach the API can chat and list conversations); one agent
persona per pack; text only; leads are stored, not yet pushed to WhatsApp / CRM; not tested with a human Gujarati reviewer
beyond the sample conversations, so have a native speaker review the tone before launch.

## Category packs (server/packs/*.json)

The "product data file". Each pack lists the fields to extract, the photo checklist, a condition
rubric and listing style, and can `extends` another pack (`car` -> `vehicle` -> `_base`).
**To add a category, add one JSON file** - no code changes. The extraction JSON schema is
generated from the pack, so the model can only return the fields you declared.

## Output

Each listing is stored at `server/data/listings/<category>/<id>/listing.json` with its images
in `images/`. Top-level keys: `category`, `images` (shot type per photo), `product.fields` (value,
confidence, source, evidence, source photos per field), `product.attributes` (flat key -> value),
`condition`, `warnings`, `missing`, `listing`, `market`, `pricing`, `meta` (model, timings per step, retries).

## Known limits

- JPEG / PNG / WebP only (iPhone HEIC must be exported as JPEG).
- Odometer tampering and hidden damage cannot be detected from photos. Low-confidence values are
  flagged for the seller to confirm.
- Prices are derived from asking prices on public listing pages, not from completed sales or a price database. Only two-wheelers (BikeWale) and cars (CarWale) have a source so far. Variant/trim is not matched. Rupees only.
- No auth, no database, no publishing yet - those are the next steps. (The sales chat has the same limits; see its section.)
