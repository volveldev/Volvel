import { describe, expect, test } from "vitest";
import { actionWords } from "./audit-words.ts";
import { logTime } from "./kit/format.ts";
import { detailSummary, payloadSummary } from "./screens/Operate.tsx";

describe("an audit action in plain words", () => {
  test("names the subject and what happened", () => {
    expect(actionWords("end_user.signed_in")).toBe("End user signed in");
    expect(actionWords("app_domain.enabled")).toBe("Hostname enabled");
    expect(actionWords("access_grant.revoked")).toBe("Operator access revoked");
    expect(actionWords("portal.logo_set")).toBe("Portal logo set");
    expect(actionWords("run.cancelled")).toBe("Run canceled");
    expect(actionWords("flow_run.bulk_cancelled")).toBe("Flow run bulk canceled");
    expect(actionWords("operator.access")).toBe("Operator opened the tenant");
  });

  test("reads an action it does not know from its words", () => {
    expect(actionWords("purchase_order.placed")).toBe("Purchase order placed");
    expect(actionWords("reindexed")).toBe("Reindexed");
  });
});

describe("what an approval is about", () => {
  test("is the first fields of its detail, in words", () => {
    expect(
      detailSummary({
        clinic: "northside",
        item: "Propofol 20ml",
        total_pence: 37800,
        on_hand: 4,
        more: 1,
      }),
    ).toBe("Clinic: northside · Item: Propofol 20ml · Total pence: 37800 · On hand: 4");
  });

  test("is nothing for no detail, and the value itself for a plain one", () => {
    expect(detailSummary(null)).toBeNull();
    expect(detailSummary({})).toBeNull();
    expect(detailSummary("A-7")).toBe("A-7");
  });
});

describe("an event in the log (#857)", () => {
  test("its data is its first fields as key and value, the IDs last", () => {
    expect(
      payloadSummary({
        pet: "Poppy",
        appointment: "0193b2c4-1111-7000-8000-000000000001",
        clinic: "northside",
      }),
    ).toBe("pet Poppy · clinic northside · appointment 0193b2c4-1111-7000-8000-000000000001");
    expect(payloadSummary({ invoice: "INV-9018", amount: 6500 })).toBe(
      "invoice INV-9018 · amount 6500",
    );
    expect(payloadSummary({ a: 1, b: 2, c: 3, d: 4, e: 5 })).toBe("a 1 · b 2 · c 3 · d 4");
    expect(payloadSummary({ note: "two\nlines", tags: ["x"] })).toBe('note two lines · tags ["x"]');
    expect(payloadSummary({})).toBeNull();
  });

  test("its moment is to the second, with the day in words", () => {
    const now = new Date(2026, 11, 14, 12, 0, 0);
    expect(logTime(new Date(2026, 11, 14, 9, 14, 7), now)).toBe("Today 09:14:07");
    expect(logTime(new Date(2026, 11, 13, 23, 2, 51), now)).toBe("Yesterday 23:02:51");
    expect(logTime(new Date(2026, 11, 1, 9, 14, 7), now)).toBe("Dec 1, 09:14:07");
    expect(logTime(new Date(2025, 11, 14, 9, 14, 7), now)).toBe("Dec 14, 2025, 09:14:07");
  });
});
