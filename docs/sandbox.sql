-- Run once, as the database owner, in the database rehearsals use.
-- The role can create its own schemas and nothing else: no access to
-- public, no other databases, no role or database creation.
-- psql -v password="'...'" -f docs/sandbox.sql
create role lockstep_sandbox login password :password
  nosuperuser nocreatedb nocreaterole noinherit noreplication nobypassrls
  connection limit 6;
grant connect, create on database :"DBNAME" to lockstep_sandbox;
revoke all on schema public from public;
alter role lockstep_sandbox set statement_timeout = '5s';
alter role lockstep_sandbox set idle_in_transaction_session_timeout = '20s';
alter role lockstep_sandbox set search_path = '';
