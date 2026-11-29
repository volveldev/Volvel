---
"@volvel/sdk": minor
---

### For operators

- **Volvel runs on Node 26.** The Docker image is built on `node:26-slim`, and the repository's `package.json`
  says `"node": ">=26"`. If you run the image from Docker Hub you change nothing. If you build the
  image yourself, the build now installs pnpm with `npm install -g pnpm@9.15.0` instead of
  corepack, which Node 25 and later no longer ship. If you run Volvel or its command line outside
  the image, install Node 26 first.
- **Building from source needs Node 26.** Use the version in `.nvmrc` (`nvm use`), then run
  `pnpm install` as before. If your pnpm came from corepack, install it with
  `npm install -g pnpm@9.15.0`, the version in `package.json`'s `packageManager` field.

### For tenant developers

- **Scripts on an instance run on Node 26.** Volvel is tested on Node 26 only, so move your own
  machine and CI to Node 26 when you run the command line or test a script locally.
