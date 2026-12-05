#!/usr/bin/env node
/**
 * Prepare the only local Python service shipped with KitaWatch: the playback
 * proxy. The old setup:api name is retained as a compatibility alias.
 */
import { existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const proxyDir = path.join(root, 'proxy');
const requirements = path.join(proxyDir, 'requirements.txt');

if (!existsSync(requirements)) {
  throw new Error('[setup:proxy] proxy/requirements.txt was not found.');
}

const python = process.env.KITAWATCH_PYTHON || (process.platform === 'win32' ? 'py' : 'python3');
const pythonArgs = process.env.KITAWATCH_PYTHON ? [] : process.platform === 'win32' ? ['-3.12'] : [];
const venvPython = path.join(
  proxyDir,
  '.venv',
  process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python3',
);

if (!existsSync(venvPython)) {
  console.log('[setup:proxy] Creating isolated Python 3.12 environment...');
  execFileSync(python, [...pythonArgs, '-m', 'venv', '.venv'], {
    cwd: proxyDir,
    stdio: 'inherit',
  });
}

console.log('[setup:proxy] Installing playback proxy dependencies...');
execFileSync(venvPython, ['-m', 'pip', 'install', '--upgrade', 'pip'], {
  cwd: proxyDir,
  stdio: 'inherit',
});
execFileSync(venvPython, ['-m', 'pip', 'install', '--upgrade', '-r', 'requirements.txt'], {
  cwd: proxyDir,
  stdio: 'inherit',
});
execFileSync(venvPython, ['-m', 'pip', 'check'], {
  cwd: proxyDir,
  stdio: 'inherit',
});

console.log('[setup:proxy] Playback proxy environment is ready.');
