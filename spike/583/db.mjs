// research0120_583 databases: node db.mjs create|drop
import { createRequire } from "node:module";
const require = createRequire("/home/gplascencia/repos/wt-583/packages/db/");
const pg = require("pg");
const admin = new pg.Client("postgres://platform:platform@localhost:54329/postgres");
await admin.connect();
const what = process.argv[2];
if (what === "create") {
  await admin.query("create database research0120_583");
  await admin.query("create database research0120_583_src");
  await admin.query("create role research0120_583_reader login password 'r583-read'");
  await admin.query("alter role research0120_583_reader set default_transaction_read_only = on");
  const src = new pg.Client("postgres://platform:platform@localhost:54329/research0120_583_src");
  await src.connect();
  const t0 = Date.now();
  await src.query(`create table visits (
    id bigint primary key, clinic text not null, pet_name text, species text, amount numeric(12,2),
    visited_at timestamptz not null, noted_at timestamp, born date, tags text[], extra jsonb,
    ref uuid, done boolean)`);
  await src.query(`insert into visits
    select g, 'clinic-' || (g % 40), 'pet ' || g, (array['dog','cat','rabbit','bird'])[1 + g % 4],
      (g % 10000) / 100.0, timestamptz '2020-01-01' + g * interval '97 seconds',
      timestamp '2020-01-01' + g * interval '61 seconds', date '2010-01-01' + (g % 5000),
      array['a' || (g % 7), 'b' || (g % 11)], jsonb_build_object('n', g, 'w', g % 13),
      md5(g::text)::uuid, g % 2 = 0
    from generate_series(1, 1000000) g`);
  await src.query("create index on visits (visited_at)");
  await src.query("analyze visits");
  await src.query("grant usage on schema public to research0120_583_reader");
  await src.query("grant select on all tables in schema public to research0120_583_reader");
  console.log("source made in", Date.now() - t0, "ms");
  await src.end();
}
if (what === "drop") {
  await admin.query("drop database if exists research0120_583 with (force)");
  await admin.query("drop database if exists research0120_583_src with (force)");
  await admin.query("drop role if exists research0120_583_reader");
}
await admin.end();
console.log(what, "done");
