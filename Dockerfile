# One image for every deployment mode. Differences between modes are configuration.
# The base image is named by digest, which cannot be moved as a tag can; Dependabot keeps it current.
FROM node:26-slim@sha256:0266f6c9d930c7e62881a56f737231ea23fc02b0e96703da0784a09032f71389 AS build
WORKDIR /repo
# Node 25 and later do not ship corepack, so pnpm is installed at the version package.json pins.
RUN npm install -g pnpm@10.34.10
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json .pnpmfile.cjs ./
COPY apps/control-plane/package.json apps/control-plane/
COPY apps/console/package.json apps/console/
COPY packages/app/package.json packages/app/
COPY packages/assistant/package.json packages/assistant/
COPY packages/cli/package.json packages/cli/
COPY packages/compose/package.json packages/compose/
COPY packages/db/package.json packages/db/
COPY packages/docs/package.json packages/docs/
COPY packages/docs-engine/package.json packages/docs-engine/
COPY packages/docs-site/package.json packages/docs-site/
COPY packages/manifest/package.json packages/manifest/
COPY packages/markup/package.json packages/markup/
COPY packages/nodes/package.json packages/nodes/
COPY packages/screens/package.json packages/screens/
COPY packages/sdk/package.json packages/sdk/
COPY packages/sql/package.json packages/sql/
COPY packages/ui/package.json packages/ui/
COPY packages/widget-frame/package.json packages/widget-frame/
COPY packages/widget-sdk/package.json packages/widget-sdk/
COPY packages/widgets-core/package.json packages/widgets-core/
COPY packages/widgets-labs/package.json packages/widgets-labs/
COPY packages/worker/package.json packages/worker/
COPY examples/acme/package.json examples/acme/
RUN pnpm install --frozen-lockfile
COPY tsconfig.json tsconfig.base.json ./
# The documentation's "What's new" is made from it (packages/docs/generators/changelog.mjs).
COPY CHANGELOG.md ./
COPY apps apps
COPY packages packages
# Compiles the services and builds the console's static files, and the app that draws interfaces.
RUN pnpm build
# The licenses of everything the image carries, for /app (the final stage copies it).
COPY scripts/check-licenses.mjs scripts/third-party-notices.mjs scripts/
RUN node scripts/third-party-notices.mjs --out /repo/THIRD_PARTY_NOTICES.md
# A self-contained copy of the control plane with production dependencies only.
# It includes the worker, which the control plane starts for tenants that have work.
RUN pnpm --filter @volvel/control-plane deploy --prod /out

# The program the worker host starts each managed worker through: no unix sockets made with
# socket(), no System V IPC, no new privileges (deploy/image/volvel-confine.c). Static, so it needs
# nothing from the final stage.
FROM node:26-slim@sha256:0266f6c9d930c7e62881a56f737231ea23fc02b0e96703da0784a09032f71389 AS confine
RUN apt-get update \
  && apt-get install -y --no-install-recommends gcc libc6-dev linux-libc-dev \
  && rm -rf /var/lib/apt/lists/*
COPY deploy/image/volvel-confine.c /src/volvel-confine.c
RUN gcc -O2 -Wall -Werror -static -o /volvel-confine /src/volvel-confine.c

# The worker by itself, published as volvel/worker: `docker build --target worker .`. A plain
# `docker build .` builds the instance's image below, and skips these two stages.
# The worker and the production dependencies of it and of the workspace packages it uses, with
# their licenses, and nothing else.
FROM build AS worker-files
RUN node scripts/third-party-notices.mjs --filter "@volvel/worker..." --out /repo/WORKER_NOTICES.md \
  && pnpm --filter @volvel/worker deploy --prod /worker \
  && find /worker/dist -name "*.test.*" -delete

# It runs a tenant's scripts in another network, such as a client's (run-a-standalone-worker in the
# self-host documentation). No control plane, console, documentation, worker host or nftables. It
# starts as root only to read its credential's file, then runs as `node`, and so do the scripts it
# runs: they cannot read a file that only root or the machine's own user may read. `node` is uid
# 10001 here, not the base's 1000, which is often the uid of the person who made the file. Run it
# with a read-only root and a /tmp of its own, as deploy/worker/compose.yaml does.
FROM node:26-slim@sha256:0266f6c9d930c7e62881a56f737231ea23fc02b0e96703da0784a09032f71389 AS worker
# The base's security updates, and no npm, as in the instance's image (#887). No program here runs
# as its file's owner, as in the instance's image (#29).
RUN apt-get update \
  && apt-get upgrade -y --no-install-recommends \
  && rm -rf /var/lib/apt/lists/* \
  && rm -rf /usr/local/lib/node_modules/npm /usr/local/bin/npm /usr/local/bin/npx \
  && groupmod --gid 10001 node \
  && usermod --uid 10001 --gid 10001 node \
  && find / -xdev -type f -perm /6000 -exec chmod a-s {} +
ENV NODE_ENV=production
WORKDIR /app
COPY --from=worker-files /worker .
COPY --from=worker-files /repo/WORKER_NOTICES.md ./THIRD_PARTY_NOTICES.md
# Healthy while the instance answered the worker's last request for work (it asks every 20 seconds
# at most): the same check as deploy/worker/compose.yaml's.
HEALTHCHECK --interval=30s --timeout=5s --retries=3 --start-period=60s \
  CMD ["node", "-e", "const age = Date.now() - require('fs').statSync(require('os').tmpdir() + '/volvel-worker-alive').mtimeMs; process.exit(age < 90000 ? 0 : 1)"]
ENTRYPOINT ["node", "dist/bin.js"]

# The instance: the control plane, the console, the documentation and the worker host.
FROM node:26-slim@sha256:0266f6c9d930c7e62881a56f737231ea23fc02b0e96703da0784a09032f71389
# Managed workers run as vxrun, a user of their own, so a tenant's script can neither read
# the control plane's environment nor signal it. Switching users needs CAP_SETUID and
# CAP_SETGID. Only node-cp, the copy of node the control plane runs on, holds them: a
# worker and its scripts run on plain node and hold none, so they cannot switch back.
# node-cp may be run by root and by the control plane's own group alone, and its owner and mode
# are set before its capabilities, which a change of owner would remove. While anyone could run
# it, a script had only to start it by its path to become any user it liked, root among them.
# Without those capabilities in the container, node-cp cannot start at all, and
# volvel-start runs the control plane on plain node instead: it then refuses managed
# workers to tenants whose code is written outside the operator. See /docs/self-host/explanation/running/managed-workers-and-isolation on an instance.
#
# The same image runs the worker host (volvel-worker-host), which starts managed workers
# in a container of its own; nftables lets it keep them from private addresses.
#
# The base's security updates are applied here, so the image carries no Debian package that has a
# fixed version: release.yml's scan stops a release that does (#887). The npm that the base image
# brings is removed: nothing here runs it, and its own modules would be scanned with the image's.
RUN apt-get update \
  && apt-get upgrade -y --no-install-recommends \
  && apt-get install -y --no-install-recommends libcap2-bin nftables \
  && cp /usr/local/bin/node /usr/local/bin/node-cp \
  && chown root:node /usr/local/bin/node-cp \
  && chmod 0750 /usr/local/bin/node-cp \
  && setcap cap_setuid,cap_setgid+ep /usr/local/bin/node-cp \
  && apt-get purge -y libcap2-bin \
  && apt-get autoremove -y \
  && rm -rf /var/lib/apt/lists/* \
  && rm -rf /usr/local/lib/node_modules/npm /usr/local/bin/npm /usr/local/bin/npx \
  && groupadd --system --gid 10001 vxrun \
  && useradd --system --uid 10001 --gid 10001 --no-create-home --shell /usr/sbin/nologin vxrun \
  # No program here runs as its file's owner (su, mount, passwd...): nothing needs to, and a
  # worker's script would otherwise have a way up to root to try (#29).
  && find / -xdev -type f -perm /6000 -exec chmod a-s {} +
ENV NODE_ENV=production
ENV CONSOLE_DIR=/app/console
ENV SCREENS_DIR=/app/screens
WORKDIR /app
COPY --from=build /out .
COPY --from=build /repo/THIRD_PARTY_NOTICES.md ./THIRD_PARTY_NOTICES.md
COPY --from=build /repo/apps/console/dist ./console
COPY --from=build /repo/packages/screens/runtime/dist ./screens
# The image starts as root, and nothing but the worker host stays root (#29). Fly runs every
# process of an app as the image's user, and the worker host must be root to give each tenant's
# worker a user of its own and to write its firewall rules. volvel-start becomes `node` before the
# control plane starts, and a standalone worker becomes `node` once it has read its credential.
EXPOSE 8080
COPY --chmod=755 deploy/image/volvel-start /usr/local/bin/volvel-start
COPY --chmod=755 deploy/image/volvel-worker-host /usr/local/bin/volvel-worker-host
COPY --from=confine --chmod=755 /volvel-confine /usr/local/bin/volvel-confine
# Every place in the image that every user may write is one the worker host closes to workers and
# its sweep empties (`places` in volvel-worker-host, #29). The build stops at any other, such as
# one a newer base image brings, until it is added there and to `SHARED_PLACES`.
RUN places="$(sed -n 's/^places="\(.*\)"$/\1/p' /usr/local/bin/volvel-worker-host)" \
  && test -n "$places" \
  && for found in $(find / -xdev \( -path /proc -o -path /sys \) -prune -o -perm -0002 ! -type l ! -type c ! -type b -print); do \
    case " $places " in *" $found "*) ;; *) echo "Every user may write $found, and the worker host does not close it." >&2; exit 1 ;; esac; \
  done
CMD ["volvel-start", "dist/main.js"]
