import { parseXml } from "../../../apps/control-plane/dist/kernel/sso/metadata.js";
import { hold, only, refused, text, textLike } from "../harness.mjs";
import seeds from "../seeds/saml.json" with { type: "json" };

const words = `< > </ /> <? ?> <!-- --> <![CDATA[ ]]> <!DOCTYPE <!doctype <!ENTITY <!ELEMENT
  <!ATTLIST SYSTEM PUBLIC & &amp; &lt; &#60; &#x3C; &a; xmlns xmlns:md md: saml: ds:
  urn:oasis:names:tc:SAML:2.0:metadata EntityDescriptor IDPSSODescriptor SingleSignOnService
  KeyDescriptor X509Certificate Location= Binding= entityID= " ' = \u0000 \uFEFF`.split(/\s+/);

/** @type {import("../harness.mjs").Harness} */
export default {
  name: "saml",
  what:
    "parseXml (SAML metadata and responses): it throws only its bad-request error; a document " +
    "with a document type or an entity is never read.",
  seeds,
  arbitrary: (fc) => textLike(fc, { seeds, words }),
  ...text,
  sync: true,
  runs: 9000,
  instrument: ["apps/control-plane/dist/kernel/sso/", "@xmldom/"],
  check(xml) {
    const result = only(
      (error) => error?.statusCode === 400,
      () => parseXml(xml, "The metadata"),
    );
    if (refused(result)) return;
    hold(!/<!DOCTYPE|<!ENTITY/i.test(xml), "a document with a document type was read");
    hold(typeof result?.nodeType === "number", "what it read is not a node");
  },
};
