// Shared settings for the #508 landing prototype. Never merged.
import { S3Client } from "@aws-sdk/client-s3";

export const ADMIN = "postgres://platform:platform@localhost:54329/platform";
export const DB = "research0110_508";
export const OWNER = `postgres://platform:platform@localhost:54329/${DB}`;
export const DATA_ROLE = "r508_data";
export const DATA = `postgres://${DATA_ROLE}:r508pw@localhost:54329/${DB}`;
export const BUCKET = "research0110-508";
export const TABLE_ID = "00000000-0000-7000-8000-000000000508";
export const s3 = () =>
  new S3Client({
    region: "us-east-1",
    forcePathStyle: true,
    endpoint: "http://localhost:8333",
    credentials: { accessKeyId: "platform", secretAccessKey: "platform-dev-secret" },
  });

/** The twelve declared columns of the derived table, as a code model would declare them. */
export const COLUMNS = [
  ["order_no", "bigint"],
  ["customer", "text"],
  ["region", "text"],
  ["status", "text"],
  ["amount", "numeric(12,2)"],
  ["quantity", "integer"],
  ["ordered_at", "timestamp with time zone"],
  ["shipped_on", "date"],
  ["paid", "boolean"],
  ["note", "text"],
  ["discount", "double precision"],
  ["meta", "jsonb"],
];

const REGIONS = ["north", "south", "east", "west", "central"];
const STATUSES = ["new", "paid", "shipped", "returned"];

/** Row i, deterministic. */
export function row(i) {
  const t = new Date(Date.UTC(2024, 0, 1) + i * 37_000);
  return [
    i + 1,
    `Customer ${i % 50_000}`,
    REGIONS[i % 5],
    STATUSES[i % 4],
    ((i * 7919) % 1_000_000) / 100,
    (i % 17) + 1,
    t.toISOString(),
    i % 9 === 0 ? null : t.toISOString().slice(0, 10),
    i % 3 === 0,
    i % 11 === 0 ? `Left at the door, "side gate", ring ${i % 7}` : i % 13 === 0 ? null : "ok",
    (i % 100) / 1000,
    { source: "erp", line: i % 40, tags: ["a", i % 2 ? "b" : "c"] },
  ];
}

const csvField = (v) => {
  if (v === null || v === undefined) return "";
  const s = typeof v === "object" ? JSON.stringify(v) : String(v);
  return /[",\n\r]/.test(s) || s === "" ? `"${s.replaceAll('"', '""')}"` : s;
};
export const csvLine = (r) => `${r.map(csvField).join(",")}\n`;

export const q = (name) => `"${name.replaceAll('"', '""')}"`;
