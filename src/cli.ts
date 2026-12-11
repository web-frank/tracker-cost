import { analyzeUrl, formatCompareTable, formatReportTable } from './index.js';

export interface CliResult {
  exitCode: number;
  stdout: string;
  stderr: string;
}

function parseNumberFlag(value: string | undefined, flag: string): number {
  const num = Number(value);
  if (!value || !Number.isFinite(num) || num < 0) {
    throw new Error(`Invalid numeric value for ${flag}: ${value ?? '(missing)'}`);
  }
  return num;
}

export async function runCli(
  argv: readonly string[],
  fetchImpl: typeof globalThis.fetch = globalThis.fetch,
): Promise<CliResult> {
  const args = [...argv];
  if (args.length === 0 || args.includes('-h') || args.includes('--help')) {
    return {
      exitCode: 0,
      stdout: [
        'Usage:',
        '  tracker-cost <url> [--json] [--deep] [--timeout 10000] [--max-kb N] [--max-domains N]',
        '  tracker-cost compare <urlA> <urlB> [--json] [--deep] [--timeout 10000]',
      ].join('\n'),
      stderr: '',
    };
  }

  let json = false;
  let deep = false;
  let timeout = 10_000;
  let maxKb: number | undefined;
  let maxDomains: number | undefined;
  const positional: string[] = [];

  try {
    for (let i = 0; i < args.length; i += 1) {
      const arg = args[i];
      if (arg === '--json') {
        json = true;
      } else if (arg === '--deep') {
        deep = true;
      } else if (arg === '--timeout') {
        timeout = parseNumberFlag(args[++i], '--timeout');
      } else if (arg === '--max-kb') {
        maxKb = parseNumberFlag(args[++i], '--max-kb');
      } else if (arg === '--max-domains') {
        maxDomains = parseNumberFlag(args[++i], '--max-domains');
      } else if (arg.startsWith('-')) {
        return { exitCode: 2, stdout: '', stderr: `Unknown option: ${arg}` };
      } else {
        positional.push(arg);
      }
    }

    if (positional[0] === 'compare') {
      const urlA = positional[1];
      const urlB = positional[2];
      if (!urlA || !urlB) {
        return { exitCode: 2, stdout: '', stderr: 'compare requires two URLs: tracker-cost compare <urlA> <urlB>' };
      }
      const [a, b] = await Promise.all([
        analyzeUrl(urlA, { deep, timeout, fetch: fetchImpl }),
        analyzeUrl(urlB, { deep, timeout, fetch: fetchImpl }),
      ]);
      const stdout = json ? JSON.stringify({ a, b }, null, 2) : formatCompareTable(a, b);
      return { exitCode: 0, stdout, stderr: '' };
    }

    const target = positional[0];
    if (!target) {
      return { exitCode: 2, stdout: '', stderr: 'Missing URL argument.' };
    }

    const report = await analyzeUrl(target, { deep, timeout, fetch: fetchImpl });
    const stdout = json ? JSON.stringify(report, null, 2) : formatReportTable(report);

    let exitCode = 0;
    const breaches: string[] = [];
    if (maxKb !== undefined && report.totalRawBytes / 1024 > maxKb) {
      exitCode = 1;
      breaches.push(`Total raw size ${(report.totalRawBytes / 1024).toFixed(1)} KB exceeds --max-kb ${maxKb}`);
    }
    if (maxDomains !== undefined && report.externalDomains.length > maxDomains) {
      exitCode = 1;
      breaches.push(`External domains ${report.externalDomains.length} exceeds --max-domains ${maxDomains}`);
    }

    return { exitCode, stdout, stderr: breaches.join('\n') };
  } catch (err) {
    return {
      exitCode: 1,
      stdout: '',
      stderr: err instanceof Error ? err.message : String(err),
    };
  }
}

const isDirectExecution =
  typeof process !== 'undefined' &&
  process.argv[1] &&
  (process.argv[1].endsWith('cli.js') || process.argv[1].endsWith('tracker-cost'));

if (isDirectExecution) {
  runCli(process.argv.slice(2)).then((res) => {
    if (res.stdout) process.stdout.write(`${res.stdout}\n`);
    if (res.stderr) process.stderr.write(`${res.stderr}\n`);
    process.exitCode = res.exitCode;
  });
}
