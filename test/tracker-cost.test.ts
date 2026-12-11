import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { analyzeUrl, formatCompareTable, formatReportTable, TRACKERS } from '../src/index.js';
import { runCli } from '../src/cli.js';
import { parseHtml } from '../src/parser.js';

const fixturesDir = join(process.cwd(), 'test', 'fixtures');
const heavyHtml = readFileSync(join(fixturesDir, 'heavy.html'), 'utf8');
const lightHtml = readFileSync(join(fixturesDir, 'light.html'), 'utf8');

const GTM_CONTAINER_BODY = `
// Synthetic GTM container bundle
var cfg = { tags: ["https://static.hotjar.com/c/hotjar-00001.js", "https://www.clarity.ms/tag/abc"] };
${'/* padding */'.repeat(400)}
`;

const GTAG_BODY = `// synthetic gtag\n${'var a=1;'.repeat(500)}`;
const METRIKA_BODY = `// synthetic metrika\n${'var m=2;'.repeat(600)}`;
const FB_BODY = `// synthetic fb pixel\n${'var f=3;'.repeat(300)}`;
const PLAUSIBLE_BODY = `// synthetic plausible\n${'var p=1;'.repeat(20)}`;

function createMockFetch(overrides: Record<string, { body: string; status?: number; cookies?: string[] }> = {}) {
  const routes: Record<string, { body: string; status?: number; cookies?: string[] }> = {
    'https://heavy.example/': { body: heavyHtml, cookies: ['_ga=GA1.1.123; Path=/'] },
    'https://light.example/': { body: lightHtml },
    'https://clean.example/': { body: '<html><body>No scripts</body></html>' },
    'https://www.googletagmanager.com/gtm.js?id=GTM-EXAMPLE1': { body: GTM_CONTAINER_BODY },
    'https://www.googletagmanager.com/gtag/js?id=G-EXAMPLE123': { body: GTAG_BODY },
    'https://www.googletagmanager.com/ns.html?id=GTM-EXAMPLE1': { body: '<html></html>' },
    'https://mc.yandex.ru/metrika/tag.js': { body: METRIKA_BODY, cookies: ['_ym_uid=12345; Path=/'] },
    'https://mc.yandex.ru/watch/99999999': { body: 'GIF89a' },
    'https://connect.facebook.net/en_US/fbevents.js': { body: FB_BODY, cookies: ['_fbp=fb.1.123; Path=/'] },
    'https://plausible.io/js/script.js': { body: PLAUSIBLE_BODY },
    ...overrides,
  };

  return (async (input: RequestInfo | URL) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const hit = routes[url];
    if (!hit) {
      return new Response('Not Found', { status: 404 });
    }
    const headers = new Headers({ 'content-type': 'text/plain; charset=utf-8' });
    for (const c of hit.cookies ?? []) {
      headers.append('set-cookie', c);
    }
    return new Response(hit.body, { status: hit.status ?? 200, headers });
  }) as typeof globalThis.fetch;
}

describe('signatures database', () => {
  it('contains at least 25 trackers with valid docs-url and unique ids', () => {
    expect(TRACKERS.length).toBeGreaterThanOrEqual(25);
    const ids = new Set<string>();
    for (const t of TRACKERS) {
      expect(t.id).toBeTruthy();
      expect(ids.has(t.id)).toBe(false);
      ids.add(t.id);
      expect(t['docs-url']).toMatch(/^https?:\/\//);
      expect(t.matchers.hosts.length + t.matchers.patterns.length).toBeGreaterThan(0);
    }
  });
});

describe('HTML parser', () => {
  it('ignores commented-out script tags and extracts scripts, inline, noscript, resources', () => {
    const parsed = parseHtml(heavyHtml);
    expect(parsed.scriptSrcs).toContain('https://www.googletagmanager.com/gtm.js?id=GTM-EXAMPLE1');
    expect(parsed.scriptSrcs.some((s) => s.includes('hotjar'))).toBe(false);
    expect(parsed.inlineScripts.length).toBe(1);
    expect(parsed.noscriptHtml.length).toBe(1);
    expect(parsed.resourceUrls).toContain('https://mc.yandex.ru/watch/99999999');
  });
});

describe('analyzeUrl', () => {
  it('detects trackers, calculates raw/gzip bytes, domains, cookies, and consent', async () => {
    const report = await analyzeUrl('https://heavy.example/', { fetch: createMockFetch() });
    const ids = report.trackers.map((t) => t.id);

    expect(ids).toContain('gtm');
    expect(ids).toContain('ga4');
    expect(ids).toContain('yandex-metrika');
    expect(ids).toContain('facebook-pixel');
    expect(ids).not.toContain('hotjar'); // only inside GTM container (requires --deep)

    expect(report.totalRawBytes).toBeGreaterThan(10_000);
    expect(report.totalGzipBytes).toBeGreaterThan(0);
    expect(report.totalGzipBytes).toBeLessThan(report.totalRawBytes);
    expect(report.totalRequests).toBe(6);
    expect(report.externalDomains).toEqual([
      'connect.facebook.net',
      'mc.yandex.ru',
      'www.googletagmanager.com',
    ]);
    expect(report.cookies).toEqual(['_fbp', '_ga', '_ym_uid']);
    expect(report.consent.detected).toBe(true);
    expect(report.consent.providers).toContain('Google Consent Mode');

    const gtm = report.trackers.find((t) => t.id === 'gtm');
    expect(gtm?.dynamicWarning).toContain('not visible without executing JS');
    expect(report.summaryRu).toMatch(/Ваша аналитика весит .* КБ .* 3 доменам/);
  });

  it('scans GTM container text for nested trackers when deep: true', async () => {
    const report = await analyzeUrl('https://heavy.example/', { deep: true, fetch: createMockFetch() });
    const ids = report.trackers.map((t) => t.id);
    expect(ids).toContain('hotjar');
    expect(ids).toContain('clarity');
    const hotjar = report.trackers.find((t) => t.id === 'hotjar');
    expect(hotjar?.detectedVia).toEqual(['deep']);
  });

  it('handles pages with no trackers', async () => {
    const report = await analyzeUrl('https://clean.example/', { fetch: createMockFetch() });
    expect(report.trackers).toEqual([]);
    expect(report.totalRawBytes).toBe(0);
    expect(report.externalDomains).toEqual([]);
    expect(report.consent.detected).toBe(false);
    expect(formatReportTable(report)).toContain('No known trackers detected.');
  });

  it('respects maxFiles cap and records warning', async () => {
    const report = await analyzeUrl('https://heavy.example/', { maxFiles: 2, fetch: createMockFetch() });
    expect(report.totalRequests).toBe(2);
    expect(report.warnings.some((w) => w.includes('capped at 2'))).toBe(true);
  });

  it('records warning when a tracker script returns HTTP 500 without crashing', async () => {
    const fetchMock = createMockFetch({
      'https://connect.facebook.net/en_US/fbevents.js': { body: 'error', status: 500 },
    });
    const report = await analyzeUrl('https://heavy.example/', { fetch: fetchMock });
    expect(report.warnings.some((w) => w.includes('HTTP 500'))).toBe(true);
  });
});

describe('CLI', () => {
  it('outputs table and exit code 0 within budgets', async () => {
    const res = await runCli(['https://light.example/', '--max-kb', '50', '--max-domains', '5'], createMockFetch());
    expect(res.exitCode).toBe(0);
    expect(res.stdout).toContain('Plausible Analytics');
    expect(res.stderr).toBe('');
  });

  it('exits with code 1 when --max-kb or --max-domains is exceeded', async () => {
    const res = await runCli(['https://heavy.example/', '--max-kb', '1', '--max-domains', '1'], createMockFetch());
    expect(res.exitCode).toBe(1);
    expect(res.stderr).toContain('exceeds --max-kb');
    expect(res.stderr).toContain('exceeds --max-domains');
  });

  it('supports --json output', async () => {
    const res = await runCli(['https://light.example/', '--json'], createMockFetch());
    expect(res.exitCode).toBe(0);
    const parsed = JSON.parse(res.stdout);
    expect(parsed.url).toBe('https://light.example/');
    expect(parsed.trackers[0].id).toBe('plausible');
  });

  it('supports compare mode', async () => {
    const res = await runCli(['compare', 'heavy.example/', 'light.example/'], createMockFetch());
    expect(res.exitCode).toBe(0);
    expect(res.stdout).toContain('heavy.example');
    expect(res.stdout).toContain('light.example');
    const a = await analyzeUrl('https://heavy.example/', { fetch: createMockFetch() });
    const b = await analyzeUrl('https://light.example/', { fetch: createMockFetch() });
    expect(formatCompareTable(a, b)).toContain('External domains');
  });

  it('shows help with --help', async () => {
    const res = await runCli(['--help'], createMockFetch());
    expect(res.exitCode).toBe(0);
    expect(res.stdout).toContain('Usage:');
  });
});

describe('first-party vendor site', () => {
  it('does not count the vendor site\'s own files as its tracker', async () => {
    const html = '<html><head><link rel="stylesheet" href="/assets/style.css"><script src="/assets/app.js"></script></head><body><img src="https://plausible.io/logo.png"></body></html>';
    const fakeFetch = (async (u: string | URL | Request) => {
      const url = String(u);
      return new Response(url.endsWith('.js') ? 'console.log(1)' : url.endsWith('.css') ? 'a{}' : html, { status: 200 });
    }) as typeof fetch;
    const report = await analyzeUrl('https://plausible.io', { fetch: fakeFetch });
    expect(report.trackers.find((t) => t.id === 'plausible')).toBeUndefined();
  });
});
