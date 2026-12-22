// @vitest-environment happy-dom
import { cleanup, render } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";
import { SentenceView } from "./StepDrawer.tsx";
import { stepSentence } from "./stepSentence.ts";

afterEach(cleanup);

const said = (node: Record<string, unknown> & { type: string }) =>
  render(<SentenceView parts={stepSentence("reply", node, { next: [] })} />).container.textContent;

test("an answer's sentence separates the fields of its body, each name from its value (#934)", () => {
  expect(said({ type: "respond", body: "{'ok': true, 'id': trigger.id}" })).toBe(
    "Answers the request with 200 and ok: true, id: trigger · id. Then the flow ends.",
  );
});

test("a list or an object over several lines says its first part, then how many more", () => {
  expect(said({ type: "respond", body: "{\n'ok': true,\n'id': 7,\n'n': 1\n}" })).toBe(
    "Answers the request with 200 and ok: true, + 2 more. Then the flow ends.",
  );
  expect(said({ type: "respond", body: "[\n1,\n2\n]" })).toContain("200 and 1, + 1 more.");
});

test("a script's input written as an object reads the same way", () => {
  expect(said({ type: "script", script: "a/b", input: "{'sku': trigger.sku, 'n': 2}" })).toContain(
    "Runs a/b with sku: trigger · sku, n: 2.",
  );
});
