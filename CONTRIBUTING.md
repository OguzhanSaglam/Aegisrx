# Contributing

Bug reports, ideas and pull requests are welcome. For larger changes, please open an issue first.

## Set up

Node.js 22.18 or newer, PostgreSQL 16, Docker and git.

```bash
npm ci
docker build -t aegis-worker:dev worker-image     # or scripts/build-worker-image.sh --offline
export DATABASE_URL=postgresql://aegis:aegis_dev_only@localhost:5432/aegis ADMIN_PASSWORD=choose-a-password
npm run setup && npm run build
npm run api & npm run worker & npm run web
```

## Check

```bash
npm run typecheck
npm test
npm run test:integration   # erases TEST_DATABASE_URL (default: aegis_test); stop any local worker first
npm run test:e2e           # needs a running installation that was just set up
npm run openapi            # after changing a route; commit docs/openapi.json
```

## Rules that keep the product honest

- Never weaken isolation, approvals or limits for convenience.
- Finished runs, measurements and events are never changed. Corrections are new records.
- Nothing uncertain is counted as success.
- Every new state change happens in the transaction that records its event.
- Released migrations are not edited; add a new file.
- Interface changes follow [the design system](docs/DESIGN_SYSTEM.md) and come with a screenshot.
- Never commit secrets or private repository content.

By contributing you agree that your work is licensed under the MIT license.
