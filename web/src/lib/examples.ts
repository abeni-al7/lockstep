export interface Example {
  id: string
  name: string
  sql: string
  /** Tables the rehearsal creates first, with enough rows to be realistic. */
  setup: string
}

const SHOP_SETUP = `-- A small shop schema, created fresh for each rehearsal.
create table users (
  id bigint primary key,
  email text not null,
  name text,
  created_at timestamptz not null default now()
);
create table orders (
  id bigint primary key,
  user_id bigint not null,
  total int not null,
  note varchar(200),
  created_at timestamptz not null default now()
);
insert into users (id, email, name)
  select g, 'user' || g || '@example.com', 'User ' || g from generate_series(1, 20000) g;
insert into orders (id, user_id, total, note)
  select g, 1 + g % 20000, g % 9000, 'n/a' from generate_series(1, 60000) g;
`

export const EXAMPLES: Example[] = [
  {
    id: 'risky',
    name: 'Risky release',
    setup: SHOP_SETUP,
    sql: `-- Add order references, a status column and an API token.
ALTER TABLE users ADD COLUMN status text NOT NULL DEFAULT 'active';

ALTER TABLE orders ADD CONSTRAINT orders_user_id_fkey
  FOREIGN KEY (user_id) REFERENCES users (id);

CREATE INDEX orders_created_at_idx ON orders (created_at);

ALTER TABLE users ADD COLUMN api_token uuid DEFAULT gen_random_uuid();

UPDATE orders SET total = total * 100;

ALTER TABLE orders ALTER COLUMN note TYPE varchar(500);
`,
  },
  {
    id: 'safe',
    name: 'Same change, done safely',
    setup: SHOP_SETUP,
    sql: `-- Runs without a transaction wrapper: each statement commits on its own.
SET lock_timeout = '3s';

ALTER TABLE users ADD COLUMN status text NOT NULL DEFAULT 'active';

-- Instant, and enforced for new rows straight away.
ALTER TABLE orders ADD CONSTRAINT orders_user_id_fkey
  FOREIGN KEY (user_id) REFERENCES users (id) NOT VALID;

-- Checks existing rows without blocking reads or writes.
ALTER TABLE orders VALIDATE CONSTRAINT orders_user_id_fkey;

CREATE INDEX CONCURRENTLY orders_created_at_idx ON orders (created_at);

ALTER TABLE users ADD COLUMN api_token uuid;
ALTER TABLE users ALTER COLUMN api_token SET DEFAULT gen_random_uuid();
`,
  },
  {
    id: 'not-null',
    name: 'Make a column required',
    setup: SHOP_SETUP + "update users set name = 'Unknown' where name is null;\n",
    sql: `BEGIN;
SET LOCAL lock_timeout = '3s';
ALTER TABLE users ALTER COLUMN name SET NOT NULL;
ALTER TABLE users ADD CONSTRAINT users_email_key UNIQUE (email);
COMMIT;
`,
  },
]
