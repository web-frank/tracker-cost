**English** · [Русский](README.ru.md)

# tracker-cost

[![CI](https://github.com/web-frank/tracker-cost/actions/workflows/ci.yml/badge.svg)](https://github.com/web-frank/tracker-cost/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

Measure how many kilobytes, requests, external domains, and cookies analytics and ad trackers add to a web page — from the terminal or CI, without launching a browser. Zero runtime dependencies.

<!-- GIF: docs/demo.gif -->

## Install

```sh
npx tracker-cost https://example.com
```

Or as a library:

```sh
npm install tracker-cost
```

## Example

CLI:

```sh
npx tracker-cost https://example.com
npx tracker-cost https://example.com --deep --json
npx tracker-cost https://example.com --max-kb 150 --max-domains 5
npx tracker-cost compare site-a.example site-b.example
```

Library:

```ts
import { analyzeUrl } from 'tracker-cost';

const report = await analyzeUrl('https://example.com', { deep: true });
console.log(report.summary);
// "Your analytics weigh 142.3 KB (51.8 KB gzip) across 4 requests and 3 external domains."
```

## CLI & API Options

| Flag / Option | Type | Default | Description |
| --- | --- | --- | --- |
| `--deep` / `deep` | `boolean` | `false` | Statically scan fetched GTM/gtag container scripts for mentions of known trackers |
| `--json` | `boolean` | `false` | Print machine-readable JSON (CLI only) |
| `--timeout` / `timeout` | `number` | `10000` | Per-request timeout in milliseconds |
| `--max-kb` | `number` | — | Exit with code `1` if total raw tracker size exceeds `N` KB (CLI) |
| `--max-domains` | `number` | — | Exit with code `1` if external tracker domains exceed `N` (CLI) |
| `maxFiles` | `number` | `30` | Maximum tracker assets fetched per page (library) |
| `maxBytes` | `number` | `2097152` | Maximum bytes read per response (2 MB) |
| `fetch` | `typeof fetch` | `globalThis.fetch` | Custom `fetch` implementation for testing or proxies |

## How it compares

| Tool | Detects trackers | Measures transfer weight | Counts external domains | Runs headless browser | CI budget exit code |
| --- | --- | --- | --- | --- | --- |
| **tracker-cost** | Yes (30 signatures) | Yes (raw + gzip) | Yes | No (HTTP + HTML only) | Yes (`--max-kb`, `--max-domains`) |
| BuiltWith / Wappalyzer | Yes | No | No | Varies | No |
| WebPageTest | Partial | Full page waterfall | Yes | Yes (heavy platform) | Via API |
| Blacklight | Privacy focus | No | Yes | Yes | No |

## What it doesn't do (Limitations)

- **No JavaScript execution:** scripts injected dynamically at runtime (for example, inside Google Tag Manager or Segment) are not executed. Use `--deep` to scan container source text statically, but runtime-only tags still require a browser.
- **Cookies:** only `Set-Cookie` HTTP response headers are visible; cookies created via `document.cookie` in JS are not captured.
- **Not a privacy compliance audit:** detecting a consent wrapper (e.g. Google Consent Mode, Cookiebot, OneTrust) does not verify that it is configured legally.

### Planned

- Optional Playwright execution mode to capture runtime-injected scripts and `document.cookie`.

## Sources

Signature matchers in [data/trackers.json](data/trackers.json) include an official `docs-url` for each of the 30 covered services (Google Analytics 4, GTM, Yandex Metrika, Plausible, Umami, PostHog, Matomo, Hotjar, Microsoft Clarity, Meta Pixel, VK Pixel, Top.Mail.Ru, LiveInternet, and more).

## Development

```sh
npm ci
npm run typecheck
npm run build
npm test
```

## License

MIT © 2026 Daniel Raskopin.
