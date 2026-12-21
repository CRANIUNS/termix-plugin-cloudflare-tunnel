# Contributing to Cloudflare Tunnels

## Development

```bash
npm run build      # build into dist/
npm run test       # run this plugin's tests
npm run typecheck  # type-check this plugin
npm run validate   # check manifest.json
npm run migrations # write migrations after changing src/backend/tables.ts
npm run pack       # pack dist/ into a .tmxplug
npm run format     # format the code with Prettier
```

## Docs

The docs for this plugin are in [docs/](docs/), and `docs` in `manifest.json` links to them. Permissions, capabilities, and the API reference are generated from `manifest.json` and the `@openapi` comments in the code.
