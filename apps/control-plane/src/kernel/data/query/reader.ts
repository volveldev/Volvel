import { HttpError } from "../../errors.js";
import type { RequestContext } from "../../http.js";

/** Refuses a table the caller may not read, naming it. */
export const reader =
  (ctx: Pick<RequestContext, "allowed">, params: { t: string; w: string }) =>
  async (table: { name: string; resourceId: string | null }) => {
    const allowed = await ctx.allowed("data:read", {
      tenantId: params.t,
      workspaceId: params.w,
      resourceId: table.resourceId ?? undefined,
    });
    if (!allowed) {
      throw new HttpError(
        403,
        "forbidden",
        `The query reads the table "${table.name}", which needs the data:read permission there.`,
      );
    }
  };
