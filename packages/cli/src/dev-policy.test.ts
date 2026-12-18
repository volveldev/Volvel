import { expect, test } from "vitest";
import { importModuleScripts, nonceToolingScripts } from "./dev.js";

test("a module script that names a file is loaded by an inline import of the same file, in order", () => {
  const html = `<head><script type="module" src="/@vite/client"></script><script type="module">x()</script></head><body><script type="module" crossorigin src="./main.tsx?a=1&amp;b=2"></script><script src="/classic.js"></script><img data-src="/x.js"></body>`;
  const out = importModuleScripts(html, "abc");
  expect(out).toBe(
    `<head><script nonce="abc" type="module">import "/@vite/client";</script><script type="module">x()</script></head><body><script nonce="abc" type="module">import "./main.tsx?a=1&b=2";</script><script src="/classic.js"></script><img data-src="/x.js"></body>`,
  );
  // A name that would end the script is written so that it cannot.
  expect(
    importModuleScripts(`<script type="module" src="/a&lt;/script&gt;.js"></script>`, "n"),
  ).toBe(`<script nonce="n" type="module">import "/a\\u003c/script>.js";</script>`);
});

test("only the scripts the tooling added carry the run's nonce, not the app's own inline script", () => {
  const own = `<html><head><script>window.mine = 1;</script></head><body><script type="module" src="/main.tsx"></script></body></html>`;
  const built = own.replace(
    "<head>",
    `<head><script type="module">import RefreshRuntime from "/@react-refresh";</script>`,
  );
  const out = nonceToolingScripts(built, own, "abc");
  expect(out).toContain(`<script nonce="abc" type="module">import RefreshRuntime`);
  expect(out).toContain("<script>window.mine = 1;</script>");
  expect(out).toContain(`<script type="module" src="/main.tsx"></script>`);
});
