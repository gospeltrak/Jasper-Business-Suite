import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { generateLlmsIndex } from './generate-llms-index.mjs';

const host = 'https://orvix.africa';
async function page(dir, path, lang, title, description = 'Public article') {
  const folder = join(dir, path.replace(/^\//, ''));
  await mkdir(folder, { recursive: true });
  await writeFile(join(folder, 'index.html'),
    '<html lang="' + lang + '"><head><title>' + title + '</title><meta content="' +
    description + '" name="description"><link href="' + host + path +
    '" rel="canonical"></head></html>');
}
async function sitemap(dir, urls) {
  await writeFile(join(dir, 'sitemap.xml'), '<urlset>' +
    urls.map(url => '<url><loc>' + url + '</loc></url>').join('') + '</urlset>');
}

test('index includes new public posts automatically and excludes private and offsite pages', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'orvix-llms-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await page(dir, '/', 'en', 'ORVIX');
  await page(dir, '/blog', 'sw', 'Makala');
  await page(dir, '/blog/first', 'sw', 'Mauzo &amp; Stoo | ORVIX', 'Bei &amp; faida');
  await sitemap(dir, [host + '/', host + '/blog', host + '/blog/first',
    host + '/blog/first', host + '/admin', host + '/login',
    host + '/blog/first?user=1', 'https://tenant.orvix.africa/blog/private']);
  assert.equal(await generateLlmsIndex(dir), 3);
  const before = await readFile(join(dir, 'llms.txt'), 'utf8');
  assert.ok(before.startsWith('# ORVIX\n'));
  assert.match(before, /\[Mauzo & Stoo\]\(https:\/\/orvix\.africa\/blog\/first\): Bei & faida/);
  assert.equal((before.match(/\]\(https:\/\/orvix\.africa\/blog\/first\)/g) ?? []).length, 1);
  assert.doesNotMatch(before, /\/admin|\/login|tenant\.orvix|\?user/);
  await page(dir, '/blog/new-post', 'en', 'A new post');
  await sitemap(dir, [host + '/', host + '/blog', host + '/blog/first', host + '/blog/new-post']);
  assert.equal(await generateLlmsIndex(dir), 4);
  const after = await readFile(join(dir, 'llms.txt'), 'utf8');
  assert.match(after, /\[A new post\]\(https:\/\/orvix\.africa\/blog\/new-post\)/);
  assert.match(after, /## English articles and tutorials/);
});

test('rejects a missing or mismatched public article rather than silently dropping it', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'orvix-llms-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await page(dir, '/', 'en', 'ORVIX');
  await page(dir, '/blog', 'sw', 'Makala');
  await sitemap(dir, [host + '/', host + '/blog', host + '/blog/missing']);
  await assert.rejects(generateLlmsIndex(dir), /ENOENT/);
  await page(dir, '/blog/missing', 'en', 'Missing');
  await writeFile(join(dir, 'blog/missing/index.html'), '<title>Wrong page</title>');
  await assert.rejects(generateLlmsIndex(dir), /mismatched canonical/);
});
