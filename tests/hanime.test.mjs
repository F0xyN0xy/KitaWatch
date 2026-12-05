import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

test('local setup only prepares the playback proxy', async () => {
  const source = await readFile(new URL('../scripts/setup-api.mjs', import.meta.url), 'utf8');
  assert.match(source, /proxyDir/);
  assert.match(source, /proxy\/requirements\.txt/);
  assert.doesNotMatch(source, /api\/anime-api|KITAWATCH_ANIVEXA_DIR|git.*clone/i);
});

test('release sidecar builder only builds the playback proxy', async () => {
  const source = await readFile(new URL('../scripts/build-sidecars.mjs', import.meta.url), 'utf8');
  assert.match(source, /kitawatch-proxy/);
  assert.doesNotMatch(source, /kitawatch-kuhi-api.*module|kitawatch-anivexa.*module/i);
  assert.doesNotMatch(source, /path\.join\(root, 'api'/);
});

test('legacy API source folders are not referenced by debug startup', async () => {
  const source = (await readFile(new URL('../src-tauri/src/api_sidecar.rs', import.meta.url), 'utf8')).replace(/\r\n/g, '\n');
  const releaseModuleStart = source.indexOf('#[cfg(not(debug_assertions))]\nmod imp {');
  assert.notEqual(releaseModuleStart, -1);
  const debugModule = source.slice(0, releaseModuleStart);
  assert.doesNotMatch(debugModule, /api\/anime-api|api\/anivexa|KITAWATCH_ANIVEXA_DIR/);
  assert.match(debugModule, /KITAWATCH_PROXY_DIR/);
});
