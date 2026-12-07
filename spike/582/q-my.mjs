import mysql from "mysql2/promise";
const m = await mysql.createConnection({host:"127.0.0.1",port:33069,user:"root",password:process.env.MYSQL_ROOT_PASSWORD,ssl:{rejectUnauthorized:false},database:"research0120_582",multipleStatements:true});
for (const q of process.argv.slice(2)) { try { const [r] = await m.query(q); console.log(JSON.stringify(r)); } catch(e) { console.log("ERR", e.code, e.message); } }
await m.end();
