import { gzipSync } from 'node:zlib';
import trackersData from '../data/trackers.json' with { type: 'json' };
import { extractInlineUrls, parseHtml } from './parser.js';

export type TrackerCategory = 'analytics' | 'ads' | 'session-replay' | 'tag-manager' | 'pixel';

export interface TrackerSignature {
  id: string;
  name: string;
  vendor: string;
  category: TrackerCategory;
  matchers: {
    hosts: string[];
    patterns: string[];
  };
  notes: string;
  'docs-url': string;
}

export interface TrackerMatch {
  id: string;
  name: string;
  vendor: string;
  category: TrackerCategory;
  notes: string;
  docsUrl: string;
  urls: string[];
  rawBytes: number;
  gzipBytes: number;
  requests: number;
  cookies: string[];
  detectedVia: ('script' | 'inline' | 'resource' | 'deep')[];
  dynamicWarning?: string;
}

export interface ConsentReport {
  detected: boolean;
  providers: string[];
}

export interface AnalyzeOptions {
  deep?: boolean;
  timeout?: number;
  maxFiles?: number;
  maxBytes?: number;
  fetch?: typeof globalThis.fetch;
}

export interface AnalyzeReport {
  url: string;
  trackers: TrackerMatch[];
  totalRawBytes: number;
  totalGzipBytes: number;
  totalRequests: number;
  externalDomains: string[];
  cookies: string[];
  consent: ConsentReport;
  warnings: string[];
  summary: string;
  summaryRu: string;
}

export const TRACKERS: readonly TrackerSignature[] = trackersData as TrackerSignature[];

const DEFAULT_TIMEOUT_MS = 10_000;
const DEFAULT_MAX_FILES = 30;
const DEFAULT_MAX_BYTES = 2 * 1024 * 1024;

const CONSENT_SIGNATURES: ReadonlyArray<{ name: string; re: RegExp }> = [
  { name: 'Google Consent Mode', re: /gtag\(\s*['"]consent['"]/i },
  { name: 'Cookiebot', re: /consent\.cookiebot\.com|Cookiebot/i },
  { name: 'OneTrust', re: /cdn\.cookielaw\.org|OneTrust/i },
  { name: 'CookieYes', re: /cdn-cookieyes\.com|cookieyes/i },
  { name: 'Klaro', re: /klaroConfig|klaro\.js/i },
  { name: 'Usercentrics', re: /app\.usercentrics\.eu/i },
  { name: 'Didomi', re: /sdk\.privacy-center\.org|Didomi/i },
  { name: 'Quantcast Choice', re: /quantcast\.mgr\.consensu\.org/i },
];

export function normalizeUrl(input: string): string {
  const trimmed = input.trim();
  if (!/^https?:\/\//i.test(trimmed)) {
    return `https://${trimmed}`;
  }
  return trimmed;
}

function resolveCandidateUrl(raw: string, baseUrl: string): string | null {
  try {
    const resolved = new URL(raw, baseUrl);
    if (resolved.protocol !== 'http:' && resolved.protocol !== 'https:') {
      return null;
    }
    return resolved.toString();
  } catch {
    return null;
  }
}

function matchesSignatureUrl(sig: TrackerSignature, urlStr: string, pageHost = ''): boolean {
  let parsed: URL;
  try {
    parsed = new URL(urlStr);
  } catch {
    return false;
  }
  const hostAndPath = `${parsed.hostname}${parsed.pathname}`.toLowerCase();
  for (const h of sig.matchers.hosts) {
    const needle = h.toLowerCase();
    if (needle.includes('/')) {
      if (hostAndPath.includes(needle)) return true;
    } else if (parsed.hostname.toLowerCase() === needle || parsed.hostname.toLowerCase().endsWith(`.${needle}`)) {
      // On the vendor's own site every file is first-party content, not its tracker: only patterns may match there.
      const host = pageHost.toLowerCase();
      if (host === needle || host.endsWith(`.${needle}`)) continue;
      return true;
    }
  }
  for (const pat of sig.matchers.patterns) {
    if (new RegExp(pat, 'i').test(urlStr)) return true;
  }
  return false;
}

function matchesSignatureText(sig: TrackerSignature, text: string): boolean {
  for (const pat of sig.matchers.patterns) {
    if (new RegExp(pat, 'i').test(text)) return true;
  }
  return false;
}

function parseSetCookieNames(headers: Headers): string[] {
  const names: string[] = [];
  const rawList: string[] =
    typeof headers.getSetCookie === 'function'
      ? headers.getSetCookie()
      : headers.get('set-cookie')
        ? [headers.get('set-cookie') as string]
        : [];

  for (const header of rawList) {
    const firstPart = header.split(';')[0]?.trim();
    if (!firstPart) continue;
    const eq = firstPart.indexOf('=');
    const name = eq > 0 ? firstPart.slice(0, eq).trim() : firstPart;
    if (name && !names.includes(name)) {
      names.push(name);
    }
  }
  return names;
}

async function fetchWithLimits(
  fetchImpl: typeof globalThis.fetch,
  url: string,
  timeoutMs: number,
  maxBytes: number,
): Promise<{ text: string; rawBytes: number; gzipBytes: number; cookies: string[]; truncated: boolean }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetchImpl(url, {
      signal: controller.signal,
      headers: { 'User-Agent': 'tracker-cost/0.1.0 (+https://github.com/web-frank/tracker-cost)' },
    });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status} for ${url}`);
    }
    const cookies = parseSetCookieNames(res.headers);
    const buf = Buffer.from(await res.arrayBuffer());
    const truncated = buf.byteLength > maxBytes;
    const sliced = truncated ? buf.subarray(0, maxBytes) : buf;
    const rawBytes = sliced.byteLength;
    const gzipBytes = gzipSync(sliced, { level: 9 }).byteLength;
    return {
      text: sliced.toString('utf8'),
      rawBytes,
      gzipBytes,
      cookies,
      truncated,
    };
  } catch (err) {
    if (controller.signal.aborted) throw new Error(`Timed out after ${timeoutMs} ms fetching ${url} (try --timeout)`);
    const cause = (err as { cause?: { code?: string; message?: string } })?.cause;
    const detail = cause?.code ?? cause?.message ?? (err instanceof Error ? err.message : String(err));
    throw new Error(`Could not fetch ${url}: ${detail}`);
  } finally {
    clearTimeout(timer);
  }
}

function detectConsent(html: string, inlineScripts: readonly string[]): ConsentReport {
  const combined = `${html}\n${inlineScripts.join('\n')}`;
  const providers: string[] = [];
  for (const sig of CONSENT_SIGNATURES) {
    if (sig.re.test(combined)) {
      providers.push(sig.name);
    }
  }
  return { detected: providers.length > 0, providers };
}

function report0Count(m: Map<string, unknown>): number {
  return m.size;
}

function formatKb(bytes: number): string {
  return (bytes / 1024).toFixed(1);
}

/**
 * Analyzes a URL for analytics and advertising trackers without launching a browser.
 */
export async function analyzeUrl(inputUrl: string, opts: AnalyzeOptions = {}): Promise<AnalyzeReport> {
  const url = normalizeUrl(inputUrl);
  const fetchImpl = opts.fetch ?? globalThis.fetch;
  const timeout = opts.timeout ?? DEFAULT_TIMEOUT_MS;
  const maxFiles = opts.maxFiles ?? DEFAULT_MAX_FILES;
  const maxBytes = opts.maxBytes ?? DEFAULT_MAX_BYTES;
  const deep = opts.deep ?? false;

  const page = await fetchWithLimits(fetchImpl, url, timeout, maxBytes);
  const parsed = parseHtml(page.text);
  const pageOriginHost = new URL(url).hostname.toLowerCase();

  const warnings: string[] = [];
  if (page.truncated) {
    warnings.push(`HTML exceeded ${maxBytes} bytes and was truncated.`);
  }

  const matched = new Map<string, TrackerMatch>();

  function ensureMatch(sig: TrackerSignature): TrackerMatch {
    let entry = matched.get(sig.id);
    if (!entry) {
      entry = {
        id: sig.id,
        name: sig.name,
        vendor: sig.vendor,
        category: sig.category,
        notes: sig.notes,
        docsUrl: sig['docs-url'],
        urls: [],
        rawBytes: 0,
        gzipBytes: 0,
        requests: 0,
        cookies: [],
        detectedVia: [],
      };
      matched.set(sig.id, entry);
    }
    return entry;
  }

  const urlsToFetch = new Map<string, string[]>(); // url -> tracker ids

  function registerUrl(raw: string, via: 'script' | 'resource' | 'inline'): void {
    const resolved = resolveCandidateUrl(raw, url);
    if (!resolved) return;
    for (const sig of TRACKERS) {
      if (matchesSignatureUrl(sig, resolved, pageOriginHost)) {
        const entry = ensureMatch(sig);
        if (!entry.urls.includes(resolved)) entry.urls.push(resolved);
        if (!entry.detectedVia.includes(via)) entry.detectedVia.push(via);
        const list = urlsToFetch.get(resolved) ?? [];
        if (!list.includes(sig.id)) list.push(sig.id);
        urlsToFetch.set(resolved, list);
      }
    }
  }

  for (const src of parsed.scriptSrcs) {
    registerUrl(src, 'script');
  }
  for (const resUrl of parsed.resourceUrls) {
    registerUrl(resUrl, 'resource');
  }
  for (const inline of parsed.inlineScripts) {
    for (const sig of TRACKERS) {
      if (matchesSignatureText(sig, inline)) {
        const entry = ensureMatch(sig);
        if (!entry.detectedVia.includes('inline')) entry.detectedVia.push('inline');
      }
    }
    for (const extracted of extractInlineUrls(inline)) {
      registerUrl(extracted, 'inline');
    }
  }
  for (const ns of parsed.noscriptHtml) {
    for (const sig of TRACKERS) {
      if (matchesSignatureText(sig, ns)) {
        const entry = ensureMatch(sig);
        if (!entry.detectedVia.includes('resource')) entry.detectedVia.push('resource');
      }
    }
  }

  const externalDomains = new Set<string>();
  const allCookies = new Set<string>(page.cookies);
  let totalRawBytes = 0;
  let totalGzipBytes = 0;
  let totalRequests = 0;

  const fetchEntries = Array.from(urlsToFetch.entries());
  if (fetchEntries.length > maxFiles) {
    warnings.push(`Found ${fetchEntries.length} tracker assets; capped at ${maxFiles} requests.`);
  }

  const fetchedContainerBodies: string[] = [];

  for (const [assetUrl, trackerIds] of fetchEntries.slice(0, maxFiles)) {
    const assetHost = new URL(assetUrl).hostname.toLowerCase();
    if (assetHost !== pageOriginHost) {
      externalDomains.add(assetHost);
    }
    try {
      const asset = await fetchWithLimits(fetchImpl, assetUrl, timeout, maxBytes);
      totalRawBytes += asset.rawBytes;
      totalGzipBytes += asset.gzipBytes;
      totalRequests += 1;

      for (const c of asset.cookies) {
        allCookies.add(c);
      }

      for (const id of trackerIds) {
        const entry = matched.get(id);
        if (!entry) continue;
        entry.rawBytes += asset.rawBytes;
        entry.gzipBytes += asset.gzipBytes;
        entry.requests += 1;
        for (const c of asset.cookies) {
          if (!entry.cookies.includes(c)) entry.cookies.push(c);
        }
        if (deep && (entry.category === 'tag-manager' || entry.id === 'ga4')) {
          fetchedContainerBodies.push(asset.text);
        }
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      warnings.push(`Failed to fetch ${assetUrl}: ${message}`);
    }
  }

  // Flag tag managers for dynamically loaded scripts
  for (const entry of matched.values()) {
    if (entry.category === 'tag-manager') {
      entry.dynamicWarning = deep
        ? 'Static scan of container text enabled (--deep); runtime-only tags still require a browser.'
        : 'Nested scripts are not visible without executing JS (try --deep for static container scan).';
    }
  }

  // Deep static scan of fetched GTM/gtag container scripts
  if (deep && fetchedContainerBodies.length > 0) {
    const combinedContainers = fetchedContainerBodies.join('\n');
    for (const sig of TRACKERS) {
      if (matched.has(sig.id)) continue;
      const hostHit = sig.matchers.hosts.some((h) => combinedContainers.toLowerCase().includes(h.toLowerCase()));
      const patHit = matchesSignatureText(sig, combinedContainers);
      if (hostHit || patHit) {
        const entry = ensureMatch(sig);
        entry.detectedVia.push('deep');
        for (const h of sig.matchers.hosts) {
          const hostOnly = h.split('/')[0].toLowerCase();
          if (hostOnly && hostOnly !== pageOriginHost) {
            externalDomains.add(hostOnly);
          }
        }
      }
    }
  }

  const trackers = Array.from(matched.values()).sort((a, b) => b.rawBytes - a.rawBytes || a.name.localeCompare(b.name));
  const consent = detectConsent(page.text, parsed.inlineScripts);
  const domainsList = Array.from(externalDomains).sort();
  const cookiesList = Array.from(allCookies).sort();

  const kbRaw = formatKb(totalRawBytes);
  const kbGzip = formatKb(totalGzipBytes);
  const none = report0Count(matched) === 0;
  const summary = none
    ? 'No known trackers found in the static HTML. Scripts injected at runtime (for example by a tag manager) are not visible without --deep or a browser, so this is a lower bound, not proof of zero.'
    : `Your analytics weigh ${kbRaw} KB (${kbGzip} KB gzip) across ${totalRequests} requests and ${domainsList.length} external domains.`;
  const summaryRu = none
    ? 'Известных счётчиков в статичном HTML не найдено. Скрипты, подгружаемые во время работы страницы (например, через менеджер тегов), без --deep или браузера не видны: это нижняя оценка, а не доказательство, что их нет.'
    : `Ваша аналитика весит ${kbRaw} КБ (${kbGzip} КБ gzip) и обращается к ${domainsList.length} доменам (${totalRequests} запросов).`;

  return {
    url,
    trackers,
    totalRawBytes,
    totalGzipBytes,
    totalRequests,
    externalDomains: domainsList,
    cookies: cookiesList,
    consent,
    warnings,
    summary,
    summaryRu,
  };
}

export function formatReportTable(report: AnalyzeReport): string {
  const lines: string[] = [];
  lines.push(`URL: ${report.url}`);
  lines.push('');

  if (report.trackers.length === 0) {
    lines.push('No known trackers detected.');
  } else {
    const header = `${'Tracker'.padEnd(32)} ${'Category'.padEnd(15)} ${'Raw KB'.padStart(8)} ${'Gzip KB'.padStart(8)} ${'Reqs'.padStart(5)}  Via`;
    lines.push(header);
    lines.push('-'.repeat(header.length + 12));
    for (const t of report.trackers) {
      lines.push(
        `${t.name.slice(0, 31).padEnd(32)} ${t.category.padEnd(15)} ${formatKb(t.rawBytes).padStart(8)} ${formatKb(t.gzipBytes).padStart(8)} ${String(t.requests).padStart(5)}  ${t.detectedVia.join(',')}`,
      );
      if (t.dynamicWarning) {
        lines.push(`  note: ${t.dynamicWarning}`);
      }
    }
  }

  lines.push('');
  lines.push(`External domains (${report.externalDomains.length}): ${report.externalDomains.join(', ') || 'none'}`);
  lines.push(`Set-Cookie headers (${report.cookies.length}): ${report.cookies.join(', ') || 'none'}`);
  lines.push(
    `Consent wrapper: ${report.consent.detected ? report.consent.providers.join(', ') : 'not detected'}`,
  );
  if (report.warnings.length > 0) {
    lines.push(`Warnings: ${report.warnings.join(' | ')}`);
  }
  lines.push('');
  lines.push(report.summary);
  return lines.join('\n');
}

export function formatCompareTable(a: AnalyzeReport, b: AnalyzeReport): string {
  const lines: string[] = [];
  const col = (s: string, w: number) => s.slice(0, w - 1).padEnd(w);
  lines.push(`${col('Metric', 22)} ${col(a.url, 32)} ${col(b.url, 32)}`);
  lines.push('-'.repeat(86));
  lines.push(`${col('Trackers', 22)} ${col(String(a.trackers.length), 32)} ${col(String(b.trackers.length), 32)}`);
  lines.push(`${col('Raw KB', 22)} ${col(formatKb(a.totalRawBytes), 32)} ${col(formatKb(b.totalRawBytes), 32)}`);
  lines.push(`${col('Gzip KB', 22)} ${col(formatKb(a.totalGzipBytes), 32)} ${col(formatKb(b.totalGzipBytes), 32)}`);
  lines.push(`${col('Requests', 22)} ${col(String(a.totalRequests), 32)} ${col(String(b.totalRequests), 32)}`);
  lines.push(`${col('External domains', 22)} ${col(String(a.externalDomains.length), 32)} ${col(String(b.externalDomains.length), 32)}`);
  lines.push(`${col('Cookies', 22)} ${col(String(a.cookies.length), 32)} ${col(String(b.cookies.length), 32)}`);
  lines.push(
    `${col('Consent wrapper', 22)} ${col(a.consent.detected ? a.consent.providers.join(', ') : 'none', 32)} ${col(b.consent.detected ? b.consent.providers.join(', ') : 'none', 32)}`,
  );
  return lines.join('\n');
}
