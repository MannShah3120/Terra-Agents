-- Anyone with an account can also buy. A chat started from the marketplace remembers who the buyer is, so it shows up under
-- their "My chats" and nobody else can read or write it. NULL = an anonymous buyer (the open chat) or a seller's own preview.
ALTER TABLE chat_sessions ADD COLUMN buyer_id uuid REFERENCES users (id) ON DELETE SET NULL;
CREATE INDEX chat_sessions_buyer_idx ON chat_sessions (buyer_id, updated_at DESC) WHERE buyer_id IS NOT NULL;
