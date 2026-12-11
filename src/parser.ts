export interface ParsedHtml {
  scriptSrcs: string[];
  inlineScripts: string[];
  resourceUrls: string[];
  noscriptHtml: string[];
}

function getAttr(tagAttrs: string, name: string): string | null {
  const re = new RegExp(`(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'=<>` + '`' + `]+))`, 'i');
  const match = re.exec(tagAttrs);
  if (!match) return null;
  return (match[1] ?? match[2] ?? match[3] ?? '').trim();
}

/**
 * Lightweight zero-dependency HTML scanner that extracts script sources, inline scripts,
 * noscript blocks, and external resource URLs from link/img/iframe tags.
 */
export function parseHtml(html: string): ParsedHtml {
  const withoutComments = html.replace(/<!--[\s\S]*?-->/g, '');
  const scriptSrcs: string[] = [];
  const inlineScripts: string[] = [];
  const resourceUrls: string[] = [];
  const noscriptHtml: string[] = [];

  const scriptRe = /<script\b([^>]*)>([\s\S]*?)<\/script>/gi;
  let m: RegExpExecArray | null;
  while ((m = scriptRe.exec(withoutComments)) !== null) {
    const attrs = m[1] ?? '';
    const body = m[2] ?? '';
    const src = getAttr(attrs, 'src');
    if (src) {
      scriptSrcs.push(src);
    } else if (body.trim().length > 0) {
      inlineScripts.push(body);
    }
  }

  const noscriptRe = /<noscript\b[^>]*>([\s\S]*?)<\/noscript>/gi;
  while ((m = noscriptRe.exec(withoutComments)) !== null) {
    const inner = m[1] ?? '';
    if (inner.trim().length > 0) {
      noscriptHtml.push(inner);
    }
  }

  const tagRe = /<(img|iframe|link)\b([^>]*)>/gi;
  while ((m = tagRe.exec(withoutComments)) !== null) {
    const tag = m[1].toLowerCase();
    const attrs = m[2] ?? '';
    const attrName = tag === 'link' ? 'href' : 'src';
    const url = getAttr(attrs, attrName);
    if (url) {
      resourceUrls.push(url);
    }
  }

  return { scriptSrcs, inlineScripts, resourceUrls, noscriptHtml };
}

export function extractInlineUrls(code: string): string[] {
  const urls: string[] = [];
  const re = /https?:\/\/[^\s"'`<>\\)]+|\/\/[a-z0-9.-]+\.[a-z]{2,}\/[^\s"'`<>\\)]+/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(code)) !== null) {
    urls.push(m[0]);
  }
  return urls;
}
