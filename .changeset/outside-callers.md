---
"@volvel/sdk": minor
---

### For tenant developers

- **People outside a tenant get 404 from its list of access changes.**
  This is the same answer as for a tenant that does not exist.
  A caller who is not signed in gets 401. A member without `access:read` sees only the access changes that they asked for.
- **A person who leaves a tenant can no longer act on their own requests there.**
  When they list their promotion requests, or withdraw a promotion request or an access change that
  waits, they get 404. A suspended member gets 403 for the same requests.
- **A person reads their own runs and flow runs only while they belong to the tenant.**
  This includes the run event stream. A member who was removed gets 404. A suspended member gets 403.
- **An app that is open to anyone no longer makes a person part of its tenant.**
  A person with no other place in that tenant now gets 404 there, the same as for a tenant that does
  not exist. Before, they got 403.
- **An operator whose access grant is revoked or expired is no longer part of the tenant.**
  `GET /tenants/{t}/access/member/{id}` answers 404 for them.
- **Signing out without a session writes no audit entry.**
  `POST /tenants/{t}/end-user-auth/sign-out` ends the request's session of that tenant, and writes
  one `app_session.ended` entry to the audit log. A request without a session of that tenant gets
  204, and the audit log gets no entry.
