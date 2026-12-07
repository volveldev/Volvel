import sql from "mssql";
export const cfg = (db="research0120_582") => ({server:"127.0.0.1",port:14339,user:"sa",password:process.env.MSSQL_SA_PASSWORD,database:db,options:{encrypt:true,trustServerCertificate:true},requestTimeout:600000});
export async function q(pool, text){ try { const r = await pool.request().query(text); return r.recordsets.length>1? r.recordsets : r.recordset; } catch(e){ return "ERR "+e.number+" "+e.message; } }
if (import.meta.url === `file://${process.argv[1]}`) {
  const p = await sql.connect(cfg()); for (const t of process.argv.slice(2)) console.log(JSON.stringify(await q(p,t))); await p.close();
}
