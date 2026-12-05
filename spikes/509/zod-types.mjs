// What zod's JSON Schema says of the types a code model's output may use. PROTOTYPE #509.
const { z } = await import(new URL("./repo/node_modules/@volvel/sdk/dist/index.js", import.meta.url));
const s = z.object({
  date: z.date(),
  bigint: z.bigint(),
  enum: z.enum(["x", "y"]),
  uuid: z.uuid(),
  int: z.int(),
  offset: z.iso.datetime({ offset: true }),
  optional: z.string().optional(),
  array: z.array(z.string()),
  literal: z.literal(3),
  defaulted: z.number().nullable().default(0),
  union: z.union([z.string(), z.number()]),
  record: z.record(z.string(), z.number()),
  unknown: z.unknown(),
  coerced: z.coerce.date(),
});
const loose = z.toJSONSchema(s, { io: "output", unrepresentable: "any" });
for (const [k, v] of Object.entries(loose.properties)) console.log(k.padEnd(10), JSON.stringify(v).slice(0, 110));
console.log("required:", loose.required.join(", "));
try {
  z.toJSONSchema(s, { io: "output" });
} catch (e) {
  console.log("strict:", e.message);
}
