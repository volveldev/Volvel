import { afterEach, expect, test, vi } from "vitest";

const RealFunction = globalThis.Function;

afterEach(() => {
  globalThis.Function = RealFunction;
});

test("#892 importing the package makes no code from strings: the console's policy refuses it", async () => {
  // The console imports this package for its helpers. Its content security policy has no
  // `unsafe-eval`, so a schema compiled as the module loads (Ajv makes a function from a string)
  // stops the whole console before it draws. Compile when first needed instead.
  const made: string[] = [];
  globalThis.Function = new Proxy(RealFunction, {
    construct(target, args) {
      made.push(String(args.at(-1)).slice(0, 80));
      return Reflect.construct(target, args);
    },
    apply(target, self, args) {
      made.push(String(args.at(-1)).slice(0, 80));
      return Reflect.apply(target, self, args);
    },
  });
  vi.resetModules();
  await import("./index.js");
  expect(made).toEqual([]);
});
