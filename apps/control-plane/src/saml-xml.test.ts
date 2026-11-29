import { expect, test } from "vitest";
import { elements, parseXml } from "./kernel/sso/metadata.js";

const refused = (xml: string) => {
  try {
    parseXml(xml, "The metadata");
  } catch (error) {
    return (error as Error).message;
  }
  return "accepted";
};

test("well-formed metadata is read, with its namespaces", () => {
  const root = parseXml(
    '<md:EntityDescriptor xmlns:md="urn:oasis:names:tc:SAML:2.0:metadata" entityID="x"><md:IDPSSODescriptor/></md:EntityDescriptor>',
    "The metadata",
  );
  expect(root.localName).toBe("EntityDescriptor");
  expect(elements(root, "IDPSSODescriptor")).toHaveLength(1);
});

test("a document type is refused before it is parsed, in any case", () => {
  expect(refused('<!DOCTYPE x [<!ENTITY a "b">]><x>&a;</x>')).toContain("document type");
  expect(refused("<!doctype x><x/>")).toContain("document type");
});

test("XML that is not well-formed is refused, recoverable errors too (xmldom 0.9)", () => {
  for (const xml of [
    "",
    "not xml",
    "<a><b></a>",
    "<a>",
    // An end tag with content after its name: 0.9 reports it as a recoverable error.
    "<a></a b>",
    '<a x="1" x="2"/>',
    "<p:a/>",
  ]) {
    expect(refused(xml), xml).toBe("The metadata is not well-formed XML.");
  }
});

test("deeply nested namespaces are parsed without the time 0.8 took (GHSA-965w-775f-mr7g)", () => {
  const depth = 3000;
  const xml = `${Array.from({ length: depth }, (_, i) => `<n${i}:e xmlns:n${i}="urn:${i}">`).join("")}${Array.from({ length: depth }, (_, i) => `</n${depth - 1 - i}:e>`).join("")}`;
  const started = Date.now();
  expect(parseXml(xml, "The metadata").localName).toBe("e");
  expect(Date.now() - started).toBeLessThan(2000);
});
