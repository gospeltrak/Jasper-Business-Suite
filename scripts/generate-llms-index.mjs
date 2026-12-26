// Generate the public, static AI reading list from the deployed sitemap.
// No network calls, credentials, customer data, SDKs or runtime work.
import { readFile, writeFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const origin = 'https://orvix.africa';
const sections = {
  overview: 'Website and article indexes',
  sw: 'Makala na mafunzo kwa Kiswahili',
  en: 'English articles and tutorials',
};

function decodeText(value) {
  const entities = { amp: '&', quot: '"', apos: "'", lt: '<', gt: '>', nbsp: ' ', ndash: '–', mdash: '—', rsquo: '’', lsquo: '‘', ldquo: '“', rdquo: '”' };
  return value.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (full, code) => {
    if (code.startsWith('#')) {
      const hex = code[1].toLowerCase() === 'x';
      const number = parseInt(code.slice(hex ? 2 : 1), hex ? 16 : 10);
      return number > 0 && number <= 0x10ffff ? String.fromCodePoint(number) : full;
    }
    return entities[code.toLowerCase()] ?? full;
  }).replace(/\s+/g, ' ').trim();
}

function attributes(tag) {
  const result = new Map();
  for (const match of tag.matchAll(/([\w:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) {
    result.set(match[1].toLowerCase(), match[2] ?? match[3]);
  }
  return result;
}

function markdownText(value) {
  return value.replace(/[\\\[\]]/g, '\\$&');
}

export async function generateLlmsIndex(outputDir = 'dist') {
  const directory = resolve(outputDir);
  const sitemap = await readFile(join(directory, 'sitemap.xml'), 'utf8');
  const links = [...sitemap.matchAll(/<loc>\s*([^<]+?)\s*<\/loc>/g)].map(match => decodeText(match[1]));
  if (links.length === 0) throw new Error('ORVIX sitemap has no URLs');
  const seen = new Set();
  const entries = { overview: [], sw: [], en: [] };

  for (const href of links) {
    const url = new URL(href);
    // Deliberate public-only scope: do not add URLs of authenticated modules,
    // tenant subdomains, external sites, or unlisted content.
    if (url.origin !== origin || url.search || url.hash || url.username || url.password) continue;
    const path = url.pathname.replace(/\/$/, '') || '/';
    if (path !== '/' && !/^\/blog(?:\/[a-z0-9-]+)?$/.test(path)) continue;
    const canonical = origin + (path === '/' ? '/' : path);
    if (seen.has(canonical)) continue;
    seen.add(canonical);

    const htmlPath = path === '/' ? 'index.html' : path.slice(1) + '/index.html';
    const html = await readFile(join(directory, htmlPath), 'utf8');
    const titleTag = html.match(/<title\b[^>]*>([^<]+)<\/title>/i);
    const title = titleTag ? decodeText(titleTag[1]).replace(/\s*\|\s*ORVIX$/i, '') : '';
    const meta = [...html.matchAll(/<meta\b[^>]*>/gi)].map(match => attributes(match[0]))
      .find(item => item.get('name')?.toLowerCase() === 'description');
    const description = decodeText(meta?.get('content') ?? '');
    const canonicalTag = [...html.matchAll(/<link\b[^>]*>/gi)].map(match => attributes(match[0]))
      .find(item => item.get('rel')?.toLowerCase() === 'canonical');
    if (!title || canonicalTag?.get('href') !== canonical) {
      throw new Error('Missing title or mismatched canonical: ' + canonical);
    }

    const lang = attributes(html.match(/<html\b[^>]*>/i)?.[0] ?? '').get('lang')?.toLowerCase();
    const isIndex = ['/', '/blog', '/blog/en', '/blog/tutorials', '/blog/tutorials-en'].includes(path);
    if (!isIndex && lang !== 'sw' && lang !== 'en') {
      throw new Error('Unknown article language: ' + canonical);
    }
    entries[isIndex ? 'overview' : lang].push({
      title, canonical, description,
    });
  }
  if (!seen.has(origin + '/') || !seen.has(origin + '/blog')) {
    throw new Error('ORVIX sitemap is missing its public homepage or blog');
  }
  const lines = [
    '# ORVIX',
    '',
    '> ORVIX is a POS and business management system for shops and businesses in Tanzania. This reading list links to publicly available guides in Kiswahili and English on sales, stock, purchases, expenses, business finances and using ORVIX.',
    '',
    'Base URL: ' + origin + '/',
    '',
    'This index is generated from the public sitemap on every website build. Read the linked original pages for current details; this file does not contain private customer records.',
    '',
  ];
  for (const [key, label] of Object.entries(sections)) {
    lines.push('## ' + label, '');
    for (const entry of entries[key]) {
      lines.push('- [' + markdownText(entry.title) + '](' + entry.canonical + ')' +
        (entry.description ? ': ' + markdownText(entry.description) : ''));
    }
    lines.push('');
  }
  await writeFile(join(directory, 'llms.txt'), lines.join('\n'), 'utf8');
  return seen.size;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const count = await generateLlmsIndex(process.argv[2] ?? 'dist');
  console.log('ORVIX llms.txt generated: ' + count + ' public URLs.');
}
