import sql from "mssql"; import {cfg,q} from "./ms.mjs";
const N = Number(process.argv[2] ?? 1000000);
const p = await sql.connect(cfg());
console.log(await q(p, `drop table if exists t; create table t (
  id bigint identity primary key,
  flag bit not null,
  amount decimal(38,10) not null,
  cash money,
  created datetime2(7) not null,
  legacy datetime,
  offs datetimeoffset(7),
  day date,
  tm time(7),
  guid uniqueidentifier,
  name nvarchar(max),
  doc xml,
  bin varbinary(16),
  rv rowversion,
  variant sql_variant
); create index t_created on t(created);`));
const t0 = Date.now();
console.log(await q(p, `insert into t (flag,amount,cash,created,legacy,offs,day,tm,guid,name,doc,bin,variant)
 select value % 2, cast(value as decimal(38,10)) * 1234567.1234567891 / 7, value * 1.2345,
   dateadd(microsecond, (value % 1000) * 37, dateadd(second, value, cast('2026-01-01T00:00:00.0000001' as datetime2(7)))),
   dateadd(millisecond, value * 7, cast('2020-01-01' as datetime)),
   todatetimeoffset(dateadd(second, value, cast('2026-01-01T00:00:00.1234567' as datetime2(7))), (value % 27 - 13) * 60),
   dateadd(day, value % 2000, cast('2020-01-01' as date)), cast(dateadd(nanosecond, (value%1000)*100, cast('12:34:56.1234567' as time(7))) as time(7)),
   newid(), concat(N'Name ñ ', value, N' 😀'), cast(concat('<r i="', value, '"/>') as xml), cast(value as varbinary(8)),
   case value % 3 when 0 then cast(value as sql_variant) when 1 then cast(N'v' as sql_variant) else cast(cast('2026-01-01' as date) as sql_variant) end
 from generate_series(1, ${N})`));
console.log("seeded", Date.now()-t0, "ms");
console.log(await q(p, `insert into t (flag,amount,created,name) values (1, 9999999999999999999999999999.9999999999, '9999-12-31T23:59:59.9999999', N'max'); select count(*) c, sum(amount) s from t`));
await p.close();
