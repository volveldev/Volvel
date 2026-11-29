---
"@volvel/sdk": minor
"@volvel/app": minor
---

### For operators

- **End users' email addresses are proved.** Where the instance sends mail, an app's sign-up now
  mails a link, and the new account cannot sign in until the link is used. Signing in with the
  right password before then sends a new link. Where the instance sends no mail, sign-up works as
  before and the address is marked unproved: set up mail before you rely on people's addresses.
- An address is also proved when a person uses an invitation or reset link that went to it by
  mail, or signs in through an identity provider that vouches for it (a proved domain, a verified
  email, or a provider whose word on emails the tenant takes). Accounts made before this release
  are unproved until one of these happens.

### For tenant developers

- **A rule can match the person's proved address.** End users have a built-in attribute `email`
  that holds their address once it is proved, and nothing before. A row rule
  `{ when: { column: "owner_email", equals: { attribute: "email" } } }` therefore never shows a
  row to someone who only typed that address at sign-up. A tenant's own attribute called `email`
  is replaced, and can no longer be set.
- Apps' `user` has `emailProved`. The API's sign-up answers `202` with `awaitingProof` where mail
  is sent, and `POST /api/v1/tenants/{t}/end-user-auth/proofs` takes the mailed link's token. A
  sign-in before the link is used is refused with `email_unproved`.
