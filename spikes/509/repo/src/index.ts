// PROTOTYPE #509, never merged: one code model, as a tenant would write it.
import { defineModel, defineVariable, z } from "@volvel/sdk";

export const mode = defineVariable({ path: "feed/mode", default: "good" });

/** A stand-in for a paged API: 1,000 orders a page, with a little wait for each. */
async function* pages(count: number, duplicate: boolean) {
  for (let at = 0; at < count; at += 1000) {
    await new Promise((resolve) => setTimeout(resolve, 1));
    const page = [];
    for (let i = at; i < Math.min(at + 1000, count); i++) {
      const t = new Date(Date.UTC(2026, 0, 1) + i * 61_000);
      page.push({
        order_no: duplicate && i === count - 1 ? 1 : i + 1,
        customer: `Customer ${i % 5000}`,
        amount: Math.round(((i * 7919) % 100000)) / 100,
        ordered_at: t.toISOString(),
        shipped_on: i % 9 === 0 ? null : t.toISOString().slice(0, 10),
        paid: i % 3 === 0,
        note: i % 11 === 0 ? `Left at the door, "side gate", ring ${i % 7}` : null,
        meta: { source: "shop", line: i % 40 },
      });
    }
    yield page;
  }
}

export const ordersFeed = defineModel({
  path: "shop/orders-feed",
  description: "Orders from the shop's API, every run all of them.",
  variables: [mode],
  output: z.object({
    order_no: z.number().int(),
    customer: z.string(),
    amount: z.number(),
    ordered_at: z.iso.datetime(),
    shipped_on: z.iso.date().nullable(),
    paid: z.boolean(),
    note: z.string().nullable(),
    meta: z.object({ source: z.string(), line: z.number() }),
  }),
  tests: [
    { type: "not_null", column: "order_no" },
    { type: "unique", columns: ["order_no"] },
  ],
  async *run(ctx) {
    const feed = await ctx.variable("feed/mode");
    let n = 0;
    for await (const page of pages(feed === "million" ? 1_000_000 : 100_000, feed === "duplicate")) {
      for (const row of page) {
        n += 1;
        // A value the API sent that does not fit: what the check and Postgres each say of it.
        yield feed === "badvalue" && n === 25_003 ? { ...row, amount: "12,50" as unknown as number } : row;
      }
    }
  },
});
