-- What the seller wants for the item, set after the photos are read (mirrors listings.data -> 'sale').
--   sale_price   the asking price buyers are quoted
--   floor_price  the lowest the seller would accept; PRIVATE - it must never be returned by a customer-facing API or put in a prompt
--                (NULL = the seller did not set one, so the default maximum discount applies)
ALTER TABLE listings ADD COLUMN sale_price  numeric;
ALTER TABLE listings ADD COLUMN floor_price numeric;
