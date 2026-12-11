# Contributing

Zero runtime dependencies is a design goal for `tracker-cost`.

## Running locally

```sh
npm ci
npm run typecheck
npm run build
npm test
```

## Adding a tracker signature

Edit `data/trackers.json`, include an official `docs-url`, and add a fixture-based test in `test/`.
