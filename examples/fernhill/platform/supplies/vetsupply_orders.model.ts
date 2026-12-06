import { raw, type ScriptContext } from "@volvel/sdk";

/**
 * VetSupply's orders, each kept as its API gives it: the whole order in `payload`, keyed by the
 * order's `id` (a table has an `id` of its own, so here it is `order_id`). Nothing of the order's
 * shape is written down here: `supplies/order_lines` flattens it in SQL, so a field VetSupply
 * adds is an edit to that model, not a change to this code.
 */
export const output = raw({ key: "order_id", from: "id" });

interface OrdersPage {
  data: Record<string, unknown>[];
  next_page: number | null;
}

/** Every order, a page of 200 at a time, oldest change first. */
export default async function* (ctx: ScriptContext) {
  const api = await ctx.connection("supplier");
  let page: number | null = 1;
  let orders = 0;
  while (page !== null) {
    const answer = (
      await api.get("/orders", { query: { page, per_page: 200 } })
    ).json() as OrdersPage;
    orders += answer.data.length;
    yield* answer.data;
    page = answer.next_page;
  }
  ctx.log.info("VetSupply's orders read", { orders });
}
