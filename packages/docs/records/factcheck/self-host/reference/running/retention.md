# Fact-check: self-host/reference/running/retention.md

Written at commit `14f7d5b9`. Lines are those of that commit. Checked by: second agent, 2026-11-23.

| Claim | Source (file:line) | Checked by | Result |
| --- | --- | --- | --- |
| Defaults and bounds. | `config.ts:137-141,320-323` | writer, 2026-11-23 | holds |
| Figures row: 90 days, `RETENTION_FIGURES_DAYS`, 1 to 3650. | `config.ts:146,323` | Claude, code, 2026-11-28 | holds |
| Assistant conversations row: 90 days, `RETENTION_ASSISTANT_DAYS`, 1 to 3650; removed whole by the last message. | `config.ts:159,337`, `kernel/retention.ts:262` | Claude, code, 2026-12-01 | holds |
| Pass every ten minutes on one replica. | `background.ts:27` | writer, 2026-11-23 | holds |
| Audit months: partitions, export before removal, 50,000 rows a part, key names. | `kernel/retention.ts:29,360,401-427` | writer, 2026-11-23 | holds |
| `GET /api/v1/audit-export` needs `audit:read`. | openapi | writer, 2026-11-23 | holds |
| The restore snippet. | `docs/self-hosting.md` | writer, 2026-11-23 | NOT RUN |

## Second check (2026-11-23)

Every claim read against the code and matched; commands and messages were also run in the drill (see the run log).
