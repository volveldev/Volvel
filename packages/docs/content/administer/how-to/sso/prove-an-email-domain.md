---
title: Prove an email domain
description: "Show that your organization controls an email domain with a DNS TXT record, so that a provider of members may sign in people with an email in it."
subjects: [sso, domains]
---

## Prove an email domain

A provider of members signs in only people whose email is in a proved domain. By the end the domain is **Proved** and the provider can be turned on.

## Before you start

- You hold `sso:write`, and a provider is connected.
- You can create a DNS record in the domain. DNS must carry the record before the check passes, which can take time.
- A domain of members can be proved for one provider on the whole instance. If another provider of members has proved it, adding it is refused: "Another provider of members has already proved <domain>. A domain of members belongs to one provider on the whole instance."

## Steps

:::steps
1. Open **Tenant**, then **Single sign-on**, open the provider and choose **Domains**.
2. Type the domain in **Email domain**, for example `example.com`, and press **Add domain**. The message says "Prove it is yours with the record shown."
3. The domain shows **Not proved** with a TXT record: a **Host** (the name relative to the zone, such as `_vx-challenge` for `example.com`), a **Full name** (`_vx-challenge.<domain>`) and a **Value** (`vx-domain=` and 40 hexadecimal characters). Copy each. Most DNS providers add the zone to what you type in **Host**, so type the **Host** as shown (for `desk.example.com`, `_vx-challenge.desk`) and not the **Full name**. If your provider's zone is different from the one shown, use the full name.
4. Where the domain's DNS is managed, create a TXT record with that host and value.
5. Wait for DNS to carry it, and press **Check now**. If it is found, the domain turns **Proved**.
:::

## The result

The domain shows **Proved**, and the step **Prove domains** on the steps bar says "Proved". You can turn the provider on.

## What a proved domain means

Proving is how Volvel decides to believe an email. A member is signed in only by an email in a proved domain. For end users the provider is optional: with no proved domain, an end-user provider that is required covers everyone, and with some it covers only those domains.

The record is derived from the instance's secret, the tenant and the name, so no other tenant can use yours. See [How a hostname is proved](../../explanation/sso/how-hostnames-are-proved).

## If the record is later removed

A proved domain stays proved after its record is removed. The domain then shows "Proved <time>; record gone since <time>", and the audit log records `identity_domain.record_gone` once. Nothing stops: the domain still signs people in. Create the record again and press **Check now** to clear it.

## Removing a domain

**Remove** asks first. People already tied to the provider still sign in. For a provider of members, nobody new in the domain will.

If it was the last proved domain, the provider changes too:

- A provider of members is turned off and is no longer required.
- A provider of end users stays on and is no longer required, so the people it covered can use a password again. The audit log records `identity_provider.enforcement_lifted`. To require it of everyone, press **Require it** after you remove the domain.

## If it does not work

| You see | Cause and fix |
| --- | --- |
| "No TXT record _vx-challenge.<domain> with the value vx-domain=… was found." | The record is not there yet, or has another value. DNS may take time. Check the host, and that the value is exactly as shown. A notice that says "Found the record at … your DNS provider added … to the host" means the host was typed in full: set it to the one the notice names. |
| **Check now** is missing | A proved domain has no record to check. |
| "Prove at least one email domain before turning this provider on." | Prove a domain first. |
