-- 0006: kitchen production and stock.
--
-- * chefs: kitchen staff who log in to the kitchen app with their mobile number and a PIN (like drivers).
-- * stock_moves: every stock entry, one row per bread:
--     produced    made in the kitchen today                        kitchen +
--     assigned    given to a driver                                kitchen −, driver +
--     taken_back  taken back from a driver                         kitchen +, driver −
--     damaged     thrown away in the kitchen                       kitchen −
--     repackaged  units packed again (they are already counted     no change
--                 in the kitchen's stock: a count for the records)
--     adjust      owner's correction after counting (+ or −),      kitchen or that driver
--                 for the kitchen or for one driver
--   A driver's stock also goes down with each bill and up with the expired units taken back at shops
--   (from sale_items / sale_returns), counted from the first day the driver was given stock.
--   Chefs can only add entries. Only the owner can change or delete one: the first quantity is kept in
--   original_quantity, and a deleted entry stays (deleted_at) so the history is never lost.
-- * stock_closings: saved end-of-day stock (a cache, rebuilt by the server whenever needed; never backed up).
--
-- Only new tables: an older version of the app keeps working on this database.

CREATE TABLE chefs (
  id                     INTEGER PRIMARY KEY AUTOINCREMENT,
  name                   TEXT NOT NULL,
  phone                  TEXT NOT NULL,
  pin_hash               TEXT NOT NULL,
  is_active              INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
  token_version          INTEGER NOT NULL DEFAULT 0,
  failed_login_attempts  INTEGER NOT NULL DEFAULT 0,
  locked_until           TEXT,
  last_login_at          TEXT,
  last_seen_at           TEXT,
  created_at             TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at             TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE UNIQUE INDEX chefs_phone_key ON chefs (phone);

CREATE TABLE stock_moves (
  id                   INTEGER PRIMARY KEY AUTOINCREMENT,
  -- Entries saved together (e.g. today's production of several breads) share a batch id. The phone makes
  -- it, so an entry sent twice is saved once.
  batch_id             TEXT NOT NULL,
  -- Business day in APP_TIMEZONE.
  day                  TEXT NOT NULL,
  kind                 TEXT NOT NULL CHECK (kind IN ('produced', 'assigned', 'taken_back', 'damaged', 'repackaged', 'adjust')),
  product_id           INTEGER NOT NULL REFERENCES products(id),
  -- The driver given stock / taken back from (adjust: the driver whose stock is corrected, NULL = kitchen).
  driver_id            INTEGER REFERENCES drivers(id),
  quantity             INTEGER NOT NULL CHECK (quantity <> 0 AND (quantity > 0 OR kind = 'adjust')),
  note                 TEXT,
  entered_by_chef_id   INTEGER REFERENCES chefs(id),
  entered_by_admin_id  INTEGER REFERENCES admins(id),
  entered_at           TEXT NOT NULL,
  -- Raw time reported by the phone.
  device_entered_at    TEXT,
  -- Set when the owner first changes the quantity: what was entered at first.
  original_quantity    INTEGER,
  edited_at            TEXT,
  edited_by_admin_id   INTEGER REFERENCES admins(id),
  deleted_at           TEXT,
  deleted_by_admin_id  INTEGER REFERENCES admins(id),
  created_at           TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  CHECK (
    (kind IN ('assigned', 'taken_back') AND driver_id IS NOT NULL)
    OR (kind IN ('produced', 'damaged', 'repackaged') AND driver_id IS NULL)
    OR kind = 'adjust'
  ),
  -- Corrections are the owner's only.
  CHECK (kind <> 'adjust' OR entered_by_admin_id IS NOT NULL),
  CHECK (entered_by_chef_id IS NOT NULL OR entered_by_admin_id IS NOT NULL),
  UNIQUE (batch_id, product_id)
);
CREATE INDEX stock_moves_day_idx ON stock_moves (day);
CREATE INDEX stock_moves_driver_idx ON stock_moves (driver_id, day);

CREATE TABLE stock_closings (
  -- 'kitchen' or 'driver:<id>'
  holder    TEXT NOT NULL,
  day       TEXT NOT NULL,
  -- Saved with the stock revision of that moment; a different revision means "out of date, ignore".
  rev       INTEGER NOT NULL,
  -- JSON object: product id -> units at the end of that day.
  balances  TEXT NOT NULL,
  PRIMARY KEY (holder, day)
);
