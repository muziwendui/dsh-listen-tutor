import { readFile, readdir, access } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import assert from 'node:assert/strict';
const dir = new URL('../extension/', import.meta.url);
const manifest = JSON.parse(await readFile(new URL('manifest.json', dir), 'utf8'));
assert.equal(manifest.manifest_version, 3); assert.equal(manifest.name, 'Listen Tutor'); assert.equal(manifest.version, '0.2.0');
assert.deepEqual(manifest.host_permissions, ['https://www.bilibili.com/*']);
assert.deepEqual(manifest.optional_host_permissions, ['https://*/*', 'http://127.0.0.1/*']);
assert.match(manifest.content_security_policy.extension_pages, /connect-src https: http:\/\/127\.0\.0\.1:43187/);
assert.deepEqual(manifest.permissions, ['storage']);
assert.ok(!manifest.background.service_worker); assert.equal(manifest.background.persistent, false);
assert.ok(!manifest.content_security_policy.extension_pages.includes('unsafe-'));
const references = [...manifest.background.scripts, ...manifest.content_scripts.flatMap(x => x.js), manifest.options_ui.page, ...manifest.web_accessible_resources.flatMap(x => x.resources)];
for (const name of references) await access(new URL(name, dir));
for (const file of await readdir(dir)) {
  if (!/\.(js|mjs|html|css)$/.test(file)) continue;
  const source = await readFile(new URL(file, dir), 'utf8');
  assert.ok(!/\b(?:eval\s*\(|new Function\s*\(|innerHTML\s*=|outerHTML\s*=|insertAdjacentHTML\s*\()/.test(source), `unsafe dynamic content: ${file}`);
  assert.ok(!/\b(?:Cordis|AppleScript|osascript|child_process)\b/.test(source), `runtime integration: ${file}`);
  if (/\.(js|mjs)$/.test(file)) {
    const result = spawnSync(process.execPath, ['--check', fileURLToPath(new URL(file, dir))], { encoding: 'utf8' });
    assert.equal(result.status, 0, `${file}: ${result.stderr}`);
  }
  if (file.endsWith('.html')) {
    for (const match of source.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/g)) { assert.match(match[1], /src="[a-z.-]+\.js"/); assert.equal(match[2].trim(), ''); }
    assert.ok(!/\son[a-z]+\s*=/.test(source));
    for (const match of source.matchAll(/(?:src|href)="([^"#]+)"/g)) { assert.ok(!/^https?:/.test(match[1])); await access(new URL(match[1], dir)); }
  }
}
const content = await readFile(new URL('content.js', dir), 'utf8');
assert.ok(!/provider\.(get|save|clear)|apiKey|\bfetch\s*\(/.test(content), 'content must not access credentials or fetch API');
assert.match(content, /attachShadow\(\{ mode: 'closed' \}\)/);
const options = await readFile(new URL('options.js', dir), 'utf8');
assert.match(options, /permissions\.request\(\{ origins: \[provider.origin\] \}\)/);
const bg = await readFile(new URL('background.js', dir), 'utf8');
assert.match(bg, /indexedDB\.open/);
console.log('Standalone static checks passed: manifest, resources, JS syntax, CSP, credential boundary, no runtime dependencies.');
