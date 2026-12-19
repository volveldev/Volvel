---
"@volvel/sdk": minor
---

### For operators

- **A password link stops working when the account changes.**
  When a member's account joins another tenant or gets access at the instance, its unused password
  links end. If the person still needs a link, make a new one.
- **A link that the console showed to its maker is checked again when someone opens it.**
  Where the instance sends no mail, the console shows the link to the person who made it. When the
  link is opened, Volvel checks the rules below again. If a rule fails, the link says that it ran
  out.
- **Such a link works only while these rules hold.**
  The account belongs only to the tenant where the link was made, and holds nothing at the instance.
  The maker still holds as much as the account. If an operator made the link, the operator still has
  access to each tenant of the account.
- **Links of this kind that were made before the upgrade stop working.**
  Make a new link for each person who still needs one.

### For tenant developers

- **A member's password link stops working when the member's account changes.**
  When the member joins another tenant or gets access at the instance, their unused password links
  end. If they still need a link, make a new one.
- **A link that the console showed to you works only while two rules hold.**
  The member belongs to your tenant alone, and you hold as much as they do. If a rule fails, the
  link says that it ran out. Make a new one.
- **When the instance sends no mail, an end user's link works only while its maker can still make it.**
  The console shows an invitation or a reset link to the person who made it. The link works while
  that person holds `end_user:write` in the tenant, and otherwise says that it ran out. Links that
  went by mail, and links that end users ask for themselves, do not change.
- **An end user's emailed link is not shown to staff.**
  When the instance sends mail, an invitation or a reset link goes to the end user only. The console
  says that the link was emailed, and the API answers `url: null` with `emailed: true`. When the
  instance sends no mail, you get the link to pass on, as before.
- **Only a link that went by mail proves an end user's email address.**
  A link that went by mail proves it, as before. A link that you pass on does not prove it.
- **A link that staff made before the upgrade no longer proves an address.**
  Before this release, staff saw an end user's invitation or reset link even when it was also
  emailed. After the upgrade, such a link that nobody used still works, but it does not prove the
  person's email address.
