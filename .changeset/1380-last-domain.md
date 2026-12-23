---
"@volvel/sdk": patch
---

### For operators

- **When you remove the last proved email domain of a sign-in that end users must use, their passwords work again.** Before, the provider then covered every end user of the tenant, so nobody could sign in with a password. Now the provider stays on and is no longer required. The dialog says so before you remove the domain, and the audit log has an entry. To require the provider of everyone, press **Require it** after you remove the domain.
- **A sign-in through a provider that is refused because the account exists here now gives the true reason.** The page said that the account was tied to a different identity, also when it was not.
