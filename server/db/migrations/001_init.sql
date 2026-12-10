-- Terra Agent schema. Applied once by src/db.js (tracked in schema_migrations); never edit an applied file, add a new one.

-- One row per upload (a "listing" / product the seller photographed).
-- `data` is the full pipeline record (product fields, condition, listing text, market, pricing...) as JSONB;
-- the columns beside it are what we filter, sort and count by.
CREATE TABLE listings (
  id                uuid PRIMARY KEY,
  status            text        NOT NULL DEFAULT 'processing' CHECK (status IN ('processing', 'ready', 'failed')),
  stage             text,
  category_id       text,
  category_label    text,
  title             text,
  city              text,
  asking_price      text,
  seller_notes      text,
  details_confirmed boolean     NOT NULL DEFAULT false,
  error             text,
  image_count       integer     NOT NULL DEFAULT 0,  -- photos uploaded for this product
  chat_count        integer     NOT NULL DEFAULT 0,  -- chat sessions that discussed this product
  data              jsonb       NOT NULL DEFAULT '{}'::jsonb,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX listings_created_idx  ON listings (created_at DESC);
CREATE INDEX listings_category_idx ON listings (category_id);

-- The uploaded photos. The file is on disk (config.uploadsDir); file_path is relative to it, e.g. "<listing id>/1.jpg".
CREATE TABLE listing_images (
  id          bigserial PRIMARY KEY,
  listing_id  uuid        NOT NULL REFERENCES listings (id) ON DELETE CASCADE,
  position    integer     NOT NULL,                  -- 1-based, the order the seller uploaded them
  file_name   text        NOT NULL,                  -- "1.jpg"
  file_path   text        NOT NULL,                  -- relative to the uploads folder
  width       integer,
  height      integer,
  size_bytes  integer,
  shot_type   text,                                  -- filled in once the photo is classified
  usable      boolean,
  note        text,
  created_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (listing_id, position)
);

-- A sales conversation. listing_id is the uploaded product the chat is about (set when the chat is started for one,
-- or to the first uploaded product the customer shows interest in); every product discussed is in chat_session_products.
CREATE TABLE chat_sessions (
  id              uuid PRIMARY KEY,
  pack_id         text        NOT NULL,
  listing_id      uuid        REFERENCES listings (id) ON DELETE SET NULL,
  language        text,
  script          text,
  stage           text        NOT NULL DEFAULT 'greeting',
  handoff         boolean     NOT NULL DEFAULT false,
  lead_name       text        NOT NULL DEFAULT '',
  lead_phone      text        NOT NULL DEFAULT '',
  lead_visit_time text        NOT NULL DEFAULT '',
  lead_budget     numeric,
  message_count   integer     NOT NULL DEFAULT 0,
  listing_count   integer     NOT NULL DEFAULT 0,    -- how many uploaded products this chat has discussed
  state           jsonb       NOT NULL,              -- what the agent has learned so far (the source of truth for the agent)
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX chat_sessions_updated_idx ON chat_sessions (updated_at DESC);
CREATE INDEX chat_sessions_listing_idx ON chat_sessions (listing_id);

CREATE TABLE chat_messages (
  id          bigserial PRIMARY KEY,
  session_id  uuid        NOT NULL REFERENCES chat_sessions (id) ON DELETE CASCADE,
  seq         integer     NOT NULL,                  -- 0-based position in the conversation
  role        text        NOT NULL CHECK (role IN ('user', 'assistant')),
  content     text        NOT NULL,
  language    text,
  script      text,
  created_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (session_id, seq)
);

-- Which products a chat talked about. listing_id is set when the product is an uploaded listing (not a catalogue item).
CREATE TABLE chat_session_products (
  session_id         uuid        NOT NULL REFERENCES chat_sessions (id) ON DELETE CASCADE,
  product_id         text        NOT NULL,           -- the product pack's id ("L-1a2b3c4d" for uploaded listings)
  listing_id         uuid        REFERENCES listings (id) ON DELETE SET NULL,
  source             text        NOT NULL CHECK (source IN ('pack', 'listing')),
  mention_count      integer     NOT NULL DEFAULT 1,
  agreed_price       numeric,
  first_mentioned_at timestamptz NOT NULL DEFAULT now(),
  last_mentioned_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (session_id, product_id)
);
CREATE INDEX chat_session_products_listing_idx ON chat_session_products (listing_id);
