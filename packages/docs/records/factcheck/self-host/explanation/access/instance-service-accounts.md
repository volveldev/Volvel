# Fact-check: self-host/explanation/access/instance-service-accounts

Commit: 8f5b304d plus the working tree, 2026-11-28. Written by the access writer.

| Claim | Source (file:line) | Checked by | Result |
| --- | --- | --- | --- |
| An instance account is a `service_account` with no tenant; the roles `instance_reader` (…0020) and `instance_operator` (…0021) | `packages/db/migrations/0108_instance_service_accounts.sql:28-31`; `apps/control-plane/src/kernel/authorize.ts` (`isInstanceAccount`) | writer, 2026-11-28 | holds as read |
| Never binding, access_grant, member, service_account or role write at the instance; reads allowed | `apps/control-plane/src/kernel/authorize.ts` (`GROWS_ITSELF`, `answerWithoutReading`); `apps/control-plane/src/instance-accounts.test.ts` ("no role makes an instance account able to grow itself") | writer, 2026-11-28 | holds; run by the tests |
| Instance roles reach nothing in a tenant (404) | `apps/control-plane/src/instance-accounts.test.ts` ("its instance roles reach nothing inside a tenant") | writer, 2026-11-28 | holds; run by the tests |
| Keys: 90 days by default, 365 at most; routes and permissions | `apps/control-plane/src/routes/instance-accounts.ts:24-26,182-500` | writer, 2026-11-28 | holds as read |
| An operator's grant for an account: `serviceAccountId`, audited as operator access under its name; refused for an account turned off | `apps/control-plane/src/routes/permissions.ts` (`access-grants`, `serviceAccountId`); `instance-accounts.test.ts` ("an operator's grant lets it in…", "a grant for an account turned off…") | writer, 2026-11-28 | holds; run by the tests |
| The tenant's binding gives standing; the workspace MCP works for it | `apps/control-plane/src/instance-mcp.test.ts` ("the workspace's endpoint, for an instance account") | writer, 2026-11-28 | holds; run by the tests |
| Instance MCP endpoint, its six tools and arguments, 401, 403 | `apps/control-plane/src/routes/instance-mcp.ts`; `instance-mcp.test.ts` | writer, 2026-11-28 | holds; run by the tests |
