import {
  TAR_END,
  tarEntry,
  tarIndex,
  tarRead,
} from "../../../apps/control-plane/dist/kernel/tenancy/tar.js";
import { hold, only, refused } from "../harness.mjs";

const BLOCK = 512;

/** An archive in memory, read as `tarIndex` and `tarRead` read a file on disk. */
const handle = (bytes) => ({
  stat: async () => ({ size: bytes.length }),
  read: async (buffer, offset, length, position) => {
    const bytesRead = Math.max(0, Math.min(length, bytes.length - position));
    if (bytesRead > 0) bytes.copy(buffer, offset, position, position + bytesRead);
    return { bytesRead, buffer };
  },
});

const archive = (files) =>
  Buffer.concat([
    ...files.flatMap(([path, content]) => tarEntry(path, Buffer.from(content))),
    TAR_END,
  ]);

/**
 * The same bytes with every header's checksum made right, so that a changed header is read past
 * its checksum, where the rest of its fields are judged.
 */
function withSums(bytes) {
  const out = Buffer.from(bytes);
  for (let at = 0; at + BLOCK <= out.length; at += BLOCK) {
    if (out.toString("latin1", at + 257, at + 262) !== "ustar") continue;
    out.fill(" ", at + 148, at + 156);
    let sum = 0;
    for (let i = at; i < at + BLOCK; i += 1) sum += out[i];
    out.write(`${sum.toString(8).padStart(6, "0")}\0 `, at + 148, 8, "latin1");
  }
  return out;
}

const seeds = [
  archive([]),
  archive([["manifest.json", '{"format":"volvel-tenant-export","formatVersion":2}']]),
  archive([
    ["members.0001.jsonl", '{"id":"a"}\n'],
    [`data/${"w".repeat(36)}/orders.0001.jsonl`, "{}\n".repeat(300)],
    ["objects/a/b", "x"],
    ["manifest.json", "{}"],
  ]),
  archive([[`${"p".repeat(150)}/${"n".repeat(99)}`, ""]]),
  archive([["a", "x"]]).subarray(0, 700),
  Buffer.alloc(BLOCK * 2),
  Buffer.alloc(10),
];

/** @type {import("../harness.mjs").Harness} */
export default {
  name: "archive",
  what:
    "tarIndex and tarRead (a tenant export, on import): they throw only their own words, never " +
    "hang, list only entries inside the file in order, and read each entry's bytes whole.",
  seeds,
  arbitrary: (fc) =>
    fc.oneof(
      fc
        .tuple(
          fc.constantFrom(...seeds),
          fc.array(fc.record({ at: fc.nat(), byte: fc.integer({ min: 0, max: 255 }) }), {
            maxLength: 8,
          }),
          fc.option(fc.nat()),
        )
        .map(([seed, flips, cut]) => {
          const out = Buffer.from(seed);
          for (const { at, byte } of flips) if (out.length > 0) out[at % out.length] = byte;
          return cut === null ? out : out.subarray(0, cut % (out.length + 1));
        }),
      fc
        .array(
          fc.tuple(
            fc.stringMatching(/^[a-z0-9_.-]{1,40}(\/[a-z0-9_.-]{1,40}){0,4}$/),
            fc.string({ maxLength: 1200 }),
          ),
          { maxLength: 4 },
        )
        .map(archive),
    ),
  fromBytes: (data) => Buffer.from(data),
  toBytes: (input) => Buffer.from(input),
  runs: 9000,
  instrument: ["apps/control-plane/dist/kernel/tenancy/tar.js"],
  async check(bytes) {
    for (const candidate of [bytes, withSums(bytes)]) {
      const file = handle(candidate);
      const index = await only(
        (error) => error?.constructor === Error,
        () => tarIndex(file),
      );
      if (refused(index)) continue;
      let after = 0;
      for (const entry of index) {
        hold(
          entry.offset % BLOCK === 0 && entry.offset >= after,
          "an entry begins where it may not",
        );
        hold(
          Number.isSafeInteger(entry.size) && entry.size >= 0,
          "an entry has a size that is not one",
        );
        hold(
          entry.offset + entry.size <= candidate.length,
          "an entry runs past the end of the file",
        );
        hold(typeof entry.path === "string", "an entry has no path");
        after = entry.offset + entry.size;
        const content = await only(
          (error) => error?.constructor === Error,
          () => tarRead(file, entry),
        );
        hold(!refused(content), "an entry it listed could not be read");
        hold(
          content.equals(candidate.subarray(entry.offset, entry.offset + entry.size)),
          "an entry's bytes are not the file's",
        );
      }
    }
  },
};
