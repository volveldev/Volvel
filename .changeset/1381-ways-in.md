---
"@volvel/sdk": patch
---

### For operators

- **An invitation or a password reset link leads to single sign-on where it is required.** The page asked for a password, refused it and showed no way on. Now it has a button to the identity provider and no field for a password. The dialog that shows the link names the provider too.
- **You can give an end user a new way in after you remove their identity provider.** If someone has no password and no provider signs them in, their panel on **End users** shows **New invitation link**. This includes a provider that is off or paused. Before, the console showed no link to anyone who had signed in once.
- **A staff sign-in that is refused shows a page, not JSON.** The page says why, and has a link back to the app.
