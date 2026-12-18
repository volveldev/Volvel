---
"@volvel/sdk": minor
---

### For tenant developers

- **The list of access changes answers only people of the tenant.** A member without `access:read` sees the access changes that they asked for. A caller who is not signed in gets 401. A caller with no place in the tenant gets 404. This is the same answer as for a tenant that does not exist.
- **A person who leaves a tenant no longer acts on their own requests there.** The list of promotion requests no longer shows their requests. They cannot withdraw a promotion request or an access change that waits. Each of these gets 404. A suspended member gets 403 for the same requests.
- **A person reads their own runs and flow runs only while they are in the tenant.** The same is true for the run event stream. A member who was removed gets 404. A suspended member gets 403.
- **A binding to anyone no longer makes a person part of the tenant.** A tenant can open an app to anyone. A person with no other place in that tenant now gets 404 there, the same as for a tenant that does not exist. Before, they got 403.
- **A revoked or expired access grant no longer makes its holder part of the tenant.** `GET /tenants/{t}/access/member/{id}` answers 404 for an operator whose grant ended.
- **Signing out without a session writes no audit entry.** `POST /tenants/{t}/end-user-auth/sign-out` ends the session of that tenant that the request carries. The audit log gets one `app_session.ended` entry for it. A request without a session of that tenant gets 204, and the audit log gets no entry.
