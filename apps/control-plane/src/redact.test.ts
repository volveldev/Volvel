import { describe, expect, test } from "vitest";
import {
  FORMS_LIMIT,
  isSecretKey,
  KNOWN_CHARS_LIMIT,
  maskFor,
  REDACTED,
  redact,
  redactText,
  secretStrings,
  summarize,
  withoutScheme,
} from "./kernel/execution/redact.js";

describe("masking secret-looking values", () => {
  test("keys that name a secret are masked, at any depth, and others are kept", () => {
    expect(
      redact({
        user: "ada",
        password: "hunter2",
        nested: { apiKey: "k", items: [{ github_token: "t", name: "x" }] },
        empty: { secret: "" },
      }),
    ).toEqual({
      user: "ada",
      password: REDACTED,
      nested: { apiKey: REDACTED, items: [{ github_token: REDACTED, name: "x" }] },
      empty: { secret: "" },
    });
    expect(isSecretKey("Authorization")).toBe(true);
    expect(isSecretKey("tokenizer")).toBe(false);
    expect(isSecretKey("tokens_used")).toBe(false);
  });

  test("a schema can mark any field secret", () => {
    const schema = {
      type: "object",
      properties: {
        pin: { type: "string", format: "password" },
        card: { type: "string", writeOnly: true },
        list: {
          type: "array",
          items: { type: "object", properties: { iban: { "x-secret": true } } },
        },
      },
    };
    expect(redact({ pin: "1234", card: "4111", list: [{ iban: "DE00" }], ok: 1 }, schema)).toEqual({
      pin: REDACTED,
      card: REDACTED,
      list: [{ iban: REDACTED }],
      ok: 1,
    });
  });

  test("a stored payload's pointer is left as it is", () => {
    expect(redact({ stored: "payloads/r1/output" })).toEqual({ stored: "payloads/r1/output" });
  });

  test("a summary is one short masked line", () => {
    expect(summarize({ ok: true, token: "abc" })).toBe(`{"ok":true,"token":"${REDACTED}"}`);
    expect(summarize(null)).toBeNull();
    const long = summarize({ text: "x".repeat(500) });
    expect(long?.length).toBe(200);
    expect(long?.endsWith("…")).toBe(true);
  });
});

describe("masking values the run was given", () => {
  test("a known value is masked in any text, by value, in the forms it travels in", () => {
    const secret = "s3cr&t value/+=";
    const known = maskFor([secret]);
    expect(redactText(`plain ${secret} end`, known)).toBe(`plain ${REDACTED} end`);
    expect(redactText(`?key=${encodeURIComponent(secret)}&x=1`, known)).toBe(
      `?key=${REDACTED}&x=1`,
    );
    expect(redactText(Buffer.from(secret).toString("base64"), known)).toBe(REDACTED);
    expect(redactText(JSON.stringify({ k: 'a"b' }), maskFor(['a"b']))).toBe(`{"k":"${REDACTED}"}`);
    expect(redactText("Authorization: Bearer abcd1234efgh", maskFor(["Bearer abcd1234efgh"]))).toBe(
      `Authorization: ${REDACTED}`,
    );
    expect(redactText("here is abcd1234efgh", maskFor(["Bearer abcd1234efgh"]))).toBe(
      `here is ${REDACTED}`,
    );
  });

  test("a value that holds another is masked whole, and a multi-line one by its lines", () => {
    expect(redactText("tokentoken-long", maskFor(["token", "tokentoken-long"]))).toBe(REDACTED);
    const key = "-----BEGIN KEY-----\nMIIEvQIBADANBgkqhkiG9w0B\n-----END KEY-----";
    expect(redactText("failed: MIIEvQIBADANBgkqhkiG9w0B", maskFor([key]))).toBe(
      `failed: ${REDACTED}`,
    );
  });

  test("a short value is masked only as a whole word, so ordinary text is left readable", () => {
    const known = maskFor(["ab", "12"]);
    expect(redactText("about ab, table 12 and 123 and a12", known)).toBe(
      `about ${REDACTED}, table ${REDACTED} and 123 and a12`,
    );
    // The same value as a whole field is masked.
    expect(redact({ pin: "12", other: "ab" }, undefined, known)).toEqual({
      pin: REDACTED,
      other: REDACTED,
    });
  });

  test("an empty or missing value masks nothing", () => {
    expect(maskFor(["", undefined, null])).toEqual([]);
    expect(redactText("anything", maskFor([""]))).toBe("anything");
  });

  test("regex characters in a short value are taken literally", () => {
    expect(redactText("a.b and axb", maskFor(["a.b"]))).toBe(`${REDACTED} and axb`);
    expect(redactText("(x) and x", maskFor(["(x"]))).toBe(`${REDACTED}) and x`);
  });
});

describe("the forms a known value is looked for in", () => {
  const timed = (run: () => unknown) => {
    const start = performance.now();
    run();
    return performance.now() - start;
  };
  test("the credential after a scheme is found when it is one line", () => {
    for (const [text, credential] of [
      ["Bearer abc", "abc"],
      ["bearer   abc def", "abc def"],
      ["BASIC dXNlcjpwYXNz", "dXNlcjpwYXNz"],
      ["Token\tabc", "abc"],
      ["token\n abc", "abc"],
      ["Bearer abc\ndef", undefined],
      ["Bearer", undefined],
      ["Bearerabc", undefined],
      ["Bearer \u2028abc", "abc"],
      ["Bearer abc\u2029", undefined],
      ["Bearer \u00a0abc", "abc"],
      ["Basic  a\rb", undefined],
      ["Tokens abc", undefined],
      ["abc", undefined],
      ["", undefined],
    ] as const) {
      expect(withoutScheme(text), text).toBe(credential);
    }
    expect(maskFor(["Bearer s3cret-value"])).toContain("s3cret-value");
  });

  test("the credential after a scheme in 200 KB of text is found in under 500 ms", () => {
    const text = `Bearer${" ".repeat(200_000)}x\ny`;
    expect(timed(() => withoutScheme(text))).toBeLessThan(500);
  });

  test("a value of 16 KB under a secret key is prepared in under 500 ms", () => {
    const value = `Bearer${" ".repeat(16 * 1024 - 10)}x\ny`;
    expect(value.length).toBeLessThanOrEqual(FORMS_LIMIT);
    const payload = { token: value };
    expect(timed(() => maskFor(secretStrings(payload)))).toBeLessThan(500);
  });

  test("a value of 1 MB under a secret key is prepared in under 1 s, and still masked", () => {
    const value = `Bearer${" ".repeat(1024 * 1024)}x\ny`;
    let known: readonly string[] = [];
    expect(timed(() => (known = maskFor(secretStrings({ token: value }))))).toBeLessThan(1000);
    expect(redactText(`refused: ${value}`, known)).toBe(`refused: ${REDACTED}`);
  });
});

describe("short known values in a text", () => {
  test("are masked where they stand as whole words", () => {
    const known = ["hunter2", "abc", "x1", "é", "7", "a.b", "$", "日本", "😀", "_"];
    for (const [text, masked] of [
      ["", ""],
      ["abc", `${REDACTED}`],
      ["abc abcd xabc abc_ (abc) abc.", `${REDACTED} abcd xabc abc_ (${REDACTED}) ${REDACTED}.`],
      ["x1 x12 ax1 x1-x1", `${REDACTED} x12 ax1 ${REDACTED}-${REDACTED}`],
      ["café é é1 éa", `café ${REDACTED} é1 éa`],
      ["7 77 a7 7a -7- 7.7", `${REDACTED} 77 a7 7a -${REDACTED}- ${REDACTED}.${REDACTED}`],
      ["a.b a.bc za.b a.b.", `${REDACTED} a.bc za.b ${REDACTED}.`],
      ["$ $$ a$ $a 5$", `${REDACTED} ${REDACTED}${REDACTED} a$ $a 5$`],
      ["日本 日本語 本日本", `${REDACTED} 日本語 本日本`],
      ["😀 😀😀 a😀 😀a", `${REDACTED} ${REDACTED}${REDACTED} a😀 😀a`],
      ["_ __ a_ _a", `${REDACTED} __ a_ _a`],
      ["hunter2 hunter2abc abc", `${REDACTED} ${REDACTED}${REDACTED} ${REDACTED}`],
      ["line\nabc\n7", `line\n${REDACTED}\n${REDACTED}`],
    ] as const) {
      expect(redactText(text, known), text).toBe(masked);
    }
    expect(redactText("pin 1234 and code 42 in 421", ["1234", "42"])).toBe(
      `pin ${REDACTED} and code ${REDACTED} in 421`,
    );
  });

  test("46 656 short values over a text of 200 KB are masked in under 500 ms", () => {
    const known: string[] = [];
    // Every value of one to three characters in base 36: 46 656 of them.
    for (let index = 0; index < 36 ** 3; index++) known.push(index.toString(36));
    const text = "zz9 ".repeat(50_000);
    const start = performance.now();
    const out = redactText(text, known);
    expect(performance.now() - start).toBeLessThan(500);
    expect(out).toBe(`${REDACTED} `.repeat(50_000));
  });
});

describe("long known values in a text", () => {
  const timed = (run: () => unknown) => {
    const start = performance.now();
    run();
    return performance.now() - start;
  };
  const letters = (seed: number, length: number) => {
    let out = "";
    let state = seed;
    for (let index = 0; index < length; index++) {
      state = (state * 1103515245 + 12345) % 2147483648;
      out += String.fromCharCode(97 + (state % 26));
    }
    return out;
  };

  test("are masked wherever they stand", () => {
    const known = maskFor([
      "hunter2-very-secret",
      "Bearer abc.def.ghi",
      "-----BEGIN KEY-----\nMIIEvQIBADANBgkqhkiG9w0BAQEF\nAASCBKcwggSjAgEAAoIBAQC7\n-----END KEY-----",
      "p@ss word/with?chars",
      "émile-ünïcode-😀-secret",
      "1234",
    ]);
    for (const [text, masked] of [
      ["", ""],
      ["nothing here", "nothing here"],
      [
        "password=hunter2-very-secret; again hunter2-very-secret.",
        `password=${REDACTED}; again ${REDACTED}.`,
      ],
      ["Authorization: Bearer abc.def.ghi", `Authorization: ${REDACTED}`],
      ["token abc.def.ghi was refused", `token ${REDACTED} was refused`],
      ["key: MIIEvQIBADANBgkqhkiG9w0BAQEF", `key: ${REDACTED}`],
      ["url ?q=p%40ss%20word%2Fwith%3Fchars&x=1", `url ?q=${REDACTED}&x=1`],
      ['{"v":"p@ss word/with?chars"}', `{"v":"${REDACTED}"}`],
      ["b64 aHVudGVyMi12ZXJ5LXNlY3JldA==", `b64 ${REDACTED}`],
      ["émile-ünïcode-😀-secret!", `${REDACTED}!`],
      ["pin 1234 and 12345 and x1234", `pin ${REDACTED} and ${REDACTED}5 and x${REDACTED}`],
      ["hunter2-very-secrethunter2-very-secret", `${REDACTED}${REDACTED}`],
      ["line\nhunter2-very-secret\n", `line\n${REDACTED}\n`],
    ] as const) {
      expect(redactText(text, known), text).toBe(masked);
    }
  });

  test("20 000 values of 8 to 40 characters over a text of 1 MB are masked in under 1 s", () => {
    const values = Array.from({ length: 20_000 }, (_, index) =>
      letters(index + 1, 8 + (index % 33)),
    );
    const known = maskFor(values);
    const text = `${letters(99, 1024 * 1024)} ${values[7]} and ${values[19_999]}.`;
    let out = "";
    expect(timed(() => (out = redactText(text, known)))).toBeLessThan(1000);
    expect(out).not.toContain(values[7] as string);
    expect(out).not.toContain(values[19_999] as string);
    expect(out.endsWith(` ${REDACTED} and ${REDACTED}.`)).toBe(true);
  });

  test("values that share their start, over a text of 1 MB, are masked in under 500 ms", () => {
    const known = Array.from(
      { length: 20_000 },
      (_, index) => `${"a".repeat(8 + (index % 33))}${index}`,
    );
    const text = "a".repeat(1024 * 1024);
    expect(timed(() => redactText(text, known))).toBeLessThan(500);
  });

  test("values that overlap in the text are masked as one, and none is left in part", () => {
    expect(redactText("xxabcdef", ["abcdef", "xxab"])).toBe(REDACTED);
    expect(redactText("s1-secret s2-secret", ["s1-secret", "s2-secret"])).toBe(
      `${REDACTED} ${REDACTED}`,
    );
  });

  test("values too many to look for one by one mask the whole text", () => {
    const known = [letters(5, KNOWN_CHARS_LIMIT + 1)];
    expect(redactText("anything at all", known)).toBe(REDACTED);
  });
});

describe("a payload's keys are its own", () => {
  test("a key named as what every object inherits is masked by the schema of the other keys", () => {
    const schema = { type: "object", additionalProperties: { type: "string", writeOnly: true } };
    const masked = redact(
      JSON.parse(
        '{"constructor":"s3cr3t-a","toString":"s3cr3t-b","__proto__":"s3cr3t-c","plain":"s3cr3t-d"}',
      ),
      schema,
    ) as Record<string, unknown>;
    expect(Object.keys(masked)).toEqual(["constructor", "toString", "__proto__", "plain"]);
    for (const key of Object.keys(masked)) expect(masked[key], key).toBe(REDACTED);
    expect(JSON.stringify(masked)).not.toContain("s3cr3t");
  });

  test("a secret under such a key is masked in a text built from it, as the others are", () => {
    const schema = { type: "object", additionalProperties: { type: "string", writeOnly: true } };
    const payload = JSON.parse(
      '{"constructor":"canary-under-constructor","toString":"canary-under-tostring","plain":"canary-plain"}',
    );
    const found = secretStrings(payload, schema);
    expect(found.sort()).toEqual([
      "canary-plain",
      "canary-under-constructor",
      "canary-under-tostring",
    ]);
    const text = `approved: ${payload.constructor}, ${payload.toString} and ${payload.plain}`;
    expect(redactText(text, maskFor(found))).toBe(
      `approved: ${REDACTED}, ${REDACTED} and ${REDACTED}`,
    );
  });

  test("a property a schema gives is looked up as its own", () => {
    const schema = {
      type: "object",
      properties: { note: { type: "string" } },
      additionalProperties: { type: "object", properties: { pin: { writeOnly: true } } },
    };
    const masked = redact({ constructor: { pin: "4921" }, note: "hello" }, schema);
    expect(masked).toEqual({ constructor: { pin: REDACTED }, note: "hello" });
  });
});
