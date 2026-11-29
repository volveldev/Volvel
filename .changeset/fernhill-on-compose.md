---
"@volvel/sdk": patch
---

### For operators

- **Fernhill's example works on a Compose install.** The scripts that call the example's outside systems (TextLine and VetSupply) ran in the worker host's container, where `127.0.0.1` is the container, so they failed and the tenant showed "Failing". The setup page now has "On a Compose install": start the stand-ins with `HOST=0.0.0.0`, set `WORKER_EGRESS_ALLOW=host.docker.internal` for the trial, and give the script `STAND_INS_FOR_INSTANCE=http://host.docker.internal:4020`. The Compose file gives the worker host the name `host.docker.internal` on Linux too; scripts still reach nothing private unless `WORKER_EGRESS_ALLOW` lists it.
