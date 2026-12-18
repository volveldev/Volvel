---
"@volvel/sdk": minor
---

### For operators

- **A password link stops working when the account changes.** When the account of a member joins another tenant or gets access at the instance, the password links that nobody used for it end. If the person still needs a link, make a new one.
- **A link that the console showed to its maker is checked again when it is used.** Where the instance sends no mail, the console shows the link to the person who made it. When someone opens that link, Volvel checks the rules again. The account must belong only to the tenant where the link was made and hold nothing at the instance. The maker must still hold as much as the account. For a link that an operator made, the operator must still have access to each tenant of the account. If a rule fails, the link says that it ran out. After the upgrade, links of this kind that were made before it do not work.

### For tenant developers

- **A member's password link stops working when the member's account changes.** When a member joins another tenant or gets access at the instance, the password links that nobody used for them end. A link that the console showed to you works only while the member belongs to your tenant alone and you hold as much as they do. If a rule fails, the link says that it ran out. Make a new one.
- **An end user's link that you pass on needs you to keep the right to make it.** Where the instance sends no mail, the console shows an invitation or a reset link to the person who made it. That link works only while its maker still holds `end_user:write` in the tenant. If they do not, the link says that it ran out. Links that went by mail, and links that end users ask for themselves, do not change.
- **An end user's emailed link is not shown to staff.** Where the instance sends mail, an invitation or a reset link goes to the person only. The console says that the link was emailed, and the API answers `url: null` with `emailed: true`. Where the instance sends no mail, you get the link to pass on, as before. A link that you pass on does not prove the person's email address. A link that went by mail proves it, as before.
- **Links that staff made before the upgrade no longer prove an address.** Before this release, an end user's invitation or reset link that staff made was shown to them even when it was also emailed. After the upgrade, such a link that nobody used still works, but it does not prove the person's email address. A link mailed after the upgrade proves it.
