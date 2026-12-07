import pg from "pg"; import { from as copyFrom } from "pg-copy-streams";
const csv = (v) => v === null ? "" : '"' + String(v).replaceAll('"', '""') + '"';
export async function landInto(table, ddl, chunks) {
  const c = new pg.Client(process.env.PGURL_BASE + "/research0120_582"); await c.connect();
  await c.query(`drop table if exists ${table}; ${ddl}`);
  let peak = 0, rows = 0;
  for await (const chunk of chunks) {
    const s = c.query(copyFrom(`copy ${table} from stdin with (format csv)`));
    const done = new Promise((res, rej) => { s.on("finish", res); s.on("error", rej); });
    s.end(chunk.map((r) => r.map(csv).join(",")).join("\n") + "\n");
    await done; rows += chunk.length;
    peak = Math.max(peak, process.memoryUsage().rss);
  }
  return { c, rows, peakMb: Math.round(peak / 1048576) };
}
