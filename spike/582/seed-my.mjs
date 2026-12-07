import mysql from "mysql2/promise";
const m = await mysql.createConnection({host:"127.0.0.1",port:33069,user:"root",password:process.env.MYSQL_ROOT_PASSWORD,ssl:{rejectUnauthorized:false},database:"research0120_582",multipleStatements:true});
const N = Number(process.argv[2] ?? 1000000);
await m.query(`drop table if exists t; create table t (
  id bigint unsigned not null auto_increment primary key,
  flag tinyint(1) not null,
  bits bit(5),
  amount decimal(38,10) not null,
  big bigint unsigned,
  created datetime(6) not null,
  updated timestamp(6) not null default current_timestamp(6),
  day date,
  yr year,
  status enum('new','paid','void'),
  tags set('x','y','z'),
  doc json,
  bin varbinary(16),
  name varchar(100) character set utf8mb4 collate utf8mb4_0900_ai_ci,
  key (updated)
) engine=InnoDB`);
const t0 = Date.now();
await m.query(`set session cte_max_recursion_depth = 2000000`);
await m.query(`insert into t (flag,bits,amount,big,created,updated,day,yr,status,tags,doc,bin,name)
 with recursive n(i) as (select 1 union all select i+1 from n where i < ${N})
 select i%2, i%32, (i*1234567.1234567891) / 7, 18446744073709551615 - i,
   timestamp('2026-01-01 00:00:00') + interval i*37037 microsecond,
   timestamp('2026-01-01 00:00:00.000001') + interval i second,
   date('2020-01-01') + interval (i % 2000) day, 1901 + (i % 254),
   elt(1 + i%3,'new','paid','void'), elt(1 + i%4,'x','x,y','y,z',''),
   json_object('i', i, 'n', concat('é', i)), unhex(lpad(hex(i), 8, '0')), concat('Name ñ ', i, ' 😀')
 from n`);
console.log("seeded", N, "in", Date.now()-t0, "ms");
await m.query(`set session sql_mode=''; insert into t (flag,amount,created,day,name,big,amount) values (1, 0, '0000-00-00 00:00:00', '0000-00-00', 'zero date', 18446744073709551615, 9999999999999999999999999999.9999999999)`).catch(e=>console.log("zero:",e.message));
console.log((await m.query("select count(*) c, sum(amount) s from t"))[0]);
await m.end();
