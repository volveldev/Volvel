import mysql from "mysql2";
const c = mysql.createConnection({host:"127.0.0.1",port:33069,user:"root",password:process.env.MYSQL_ROOT_PASSWORD,ssl:{rejectUnauthorized:false},database:"research0120_582"});
await c.promise().query("set session net_write_timeout = 2");
let n = 0, paused = false;
try { for await (const r of c.query({ sql: "select * from t", rowsAsArray: true }).stream({ highWaterMark: 5000 })) { n++; if (n === 10000 && !paused) { paused = true; await new Promise(r => setTimeout(r, 8000)); } } console.log("read all", n); }
catch (e) { console.log("after", n, "rows:", e.code, e.message); }
c.destroy();
