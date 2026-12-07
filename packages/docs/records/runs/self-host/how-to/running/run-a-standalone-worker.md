# Run log: self-host/how-to/running/run-a-standalone-worker.md

- Commit `14f7d5b9`. Instance: the throwaway Compose stack described in [the drill log](../../running-drill) (project `p31host` or `p31restore`, ports 18480 and 18481, never the instance on 8091).
- Who: `ops@example.com`, the first operator, through the API, headless; no browser walk of a screen.

## What was run
Steps 1 and 3 to 5: a credential with the pool `plant` through the API, the token in `worker-token`, `docker compose -p p31worker up -d --wait`, the log "worker started", `GET /workers` listing it with `managed:false`.

## What the page got wrong
The Compose file cannot reach `control-plane:8080` unless it joins a network that does: the run added a `networks:` block. The page says `VOLVEL_URL` is the instance's address, which is the case for another network.

## Not run
Step 2 (a script naming the pool, run on the worker), the console's Workers page, a run on the worker, `--token-stdin`.

## Second check (2026-11-23)

On the checker's own stack (`-p p31chk`, port 18590, torn down after). Run: credential with pool `plant`, worker from deploy/worker/compose.yaml (with a networks block), a draft script with `worker: "plant"` run through test-runs succeeded while the worker was up and stayed queued with the worker stopped. Merged in from the sso page: token options, uid 1000 note, ptrace warning. fault: sso/workers TASKS_SINCE (worker shows outdated at its own version). Key screens walked at 390 px and in dark on that stack (Health, Triggers, Database locations): no horizontal overflow, labels as the page says.

## The worker's own image (#596), 2026-12-07

- Instance: a throwaway one at http://localhost:8596, built from the branch and seeded by `examples/fernhill/setup/setup.mjs`, version 0.11.0; torn down after.
- Image: `docker build --target worker -t volvel/worker:b596 .` from the branch. 391 MB on disk against 788 MB for `volvel/volvel` built from the same commit (`du -sxm /` inside each). It runs as `node`, has the health check, and holds no console, worker host, `nft` or tests (`node scripts/release-images.mjs b596`).
- Step 1: credentials made on the tenant's **Workers** page as Maya Brooks (tenant admin). Step 3: `compose.yaml` and `.env.example` copied to a folder of their own, `.env` with `VOLVEL_URL=http://localhost:8596` and `VOLVEL_VERSION=b596`. Step 4: `umask 077` and the token written to `worker-token`, mode 600, owned by uid 1000 (the machine's user is uid 1000). Step 5: `docker compose up -d`, with one change a reader on another machine would not need: a second file gave the service `network_mode: host`, because the instance listens on the host's localhost.
- Seen: "worker started" in the log a second after the start; `GET /api/v1/tenants/<id>/workers` listed it with `managed: false`, the credential's name and version 0.11.0; the **Workers** page showed it; the container was healthy 25 seconds after the start; root read-only. `docker compose stop` ended it with "worker exiting: stopped".
- The console's command, run as shown with `--network host` added: the worker started from standard input and stopped cleanly on SIGTERM. Without arguments the image says "volvel-worker needs --url and a credential: …".
- Not run: step 2 and a script on the worker (the image's worker is the same code as before; only how it is packaged changed); `docker compose pull` of a published tag (no `volvel/worker` is published before 0.12.0).
