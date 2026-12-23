-- Seller accounts. A seller owns listings; buyers stay anonymous (they only ever use the chat).

CREATE TABLE users (
  id            uuid PRIMARY KEY,
  email         text        NOT NULL,                  -- stored lower-case
  name          text        NOT NULL,
  password_hash text        NOT NULL,                  -- "scrypt$<salt>$<key>", see src/auth.js
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX users_email_idx ON users (email);

-- A login. Only a hash of the cookie's token is stored, so a copy of this table cannot be used to sign in.
CREATE TABLE user_sessions (
  token_hash text        PRIMARY KEY,
  user_id    uuid        NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL
);
CREATE INDEX user_sessions_user_idx ON user_sessions (user_id);

-- Whose listing it is. NULL = created before accounts existed (the first account to sign up takes those over).
ALTER TABLE listings ADD COLUMN user_id uuid REFERENCES users (id) ON DELETE SET NULL;
CREATE INDEX listings_user_idx ON listings (user_id, created_at DESC);

-- The AI read of one buyer chat (summary, what the buyer wants, status, how likely they are to buy).
-- message_count is how long the chat was when it was written, so the UI can tell when it is out of date.
CREATE TABLE chat_insights (
  session_id    uuid PRIMARY KEY REFERENCES chat_sessions (id) ON DELETE CASCADE,
  message_count integer     NOT NULL,
  data          jsonb       NOT NULL,
  model         text,
  created_at    timestamptz NOT NULL DEFAULT now()
);
