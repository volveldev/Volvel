import pg from "pg"; import mysql from "mysql2/promise"; import tedious from "mssql";
const c = new pg.Client(process.env.PGURL_BASE + "/postgres"); await c.connect();
await c.query("drop database if exists research0120_582"); await c.query("create database research0120_582"); await c.end();
const m = await mysql.createConnection({host:"127.0.0.1",port:33069,user:"root",password:process.env.MYSQL_ROOT_PASSWORD,ssl:{rejectUnauthorized:false}});
await m.query("drop database if exists research0120_582"); await m.query("create database research0120_582"); 
console.log((await m.query("select version() v, @@time_zone tz, @@system_time_zone stz, (select count(*) from mysql.time_zone_name) tzn, @@innodb_lock_wait_timeout l"))[0]); await m.end();
const s = await tedious.connect({server:"127.0.0.1",port:14339,user:"sa",password:process.env.MSSQL_SA_PASSWORD,options:{encrypt:true,trustServerCertificate:true}});
await s.query("if db_id('research0120_582') is not null drop database research0120_582"); await s.query("create database research0120_582");
console.log((await s.query("select @@version v, current_timezone() tz")).recordset); await s.close();
