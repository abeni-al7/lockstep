-- Add a reference from orders to users and backfill a status column.
ALTER TABLE users ADD COLUMN status text NOT NULL DEFAULT 'active';
ALTER TABLE orders ADD CONSTRAINT orders_user_id_fkey
  FOREIGN KEY (user_id) REFERENCES users (id);
CREATE INDEX orders_created_at_idx ON orders (created_at);
ALTER TABLE users ADD COLUMN api_token uuid DEFAULT gen_random_uuid();
UPDATE orders SET total_cents = total * 100;
ALTER TABLE orders ALTER COLUMN note TYPE varchar(500);
