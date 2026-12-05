#!/usr/bin/env node
/**
 * Build the playback proxy sidecar used by KitaWatch releases.
 *
 *   npm run build:sidecars     (then `npm run tauri build`)
 *
 * Produces, in src-tauri/binaries/ (triple-suffixed for Tauri externalBin):
 *   kitawatch-proxy-<triple>[.exe]      (PyInstaller onefile)
 *
 * The generated Python entry also honours KITAWATCH_LOG_DIR: the Rust
 * launcher sets it (plus LOG_NAME/LOG_LEVEL) so windowed sidecars write
 * real logs users can paste into bug reports.
 *
 * Anivexa is hosted separately and is intentionally not built or bundled.
 */
import { existsSync, mkdirSync, writeFileSync, copyFileSync, statSync, chmodSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const triple = (() => {
  if (process.platform === 'win32') return 'x86_64-pc-windows-msvc';
  if (process.env.SIDE_TRIPLE) return process.env.SIDE_TRIPLE;
  if (process.arch === 'arm64') return 'aarch64-unknown-linux-gnu';
  return 'x86_64-unknown-linux-gnu';
})();
const ext = process.platform === 'win32' ? '.exe' : '';
const outDir = path.join(root, 'src-tauri', 'binaries');
mkdirSync(outDir, { recursive: true });
const basePy = process.env.KITAWATCH_PYTHON || (process.platform === 'win32' ? 'py' : 'python3');
const basePyArgs = process.env.KITAWATCH_PYTHON ? [] : process.platform === 'win32' ? ['-3.12'] : [];
const pythonFor = (dir) => {
  const candidate = path.join(dir, '.venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python3');
  if (existsSync(candidate)) return { executable: candidate, prefixArgs: [] };
  return { executable: basePy, prefixArgs: basePyArgs };
};

const entries = [
  { dir: path.join(root, 'proxy'), module: 'server:app', port: 8001, name: 'kitawatch-proxy' },
];

for (const e of entries) {
  if (!existsSync(e.dir)) {
    console.log(`[sidecars] skipping ${e.name} — ${path.relative(root, e.dir)} not found`);
    continue;
  }
  const entryFile = path.join(e.dir, '_kitawatch_entry.py');
  const [mod, attr] = e.module.split(':');
  // Static import + app OBJECT (not "module:attr" string) — the string form
  // makes uvicorn import from CWD, which breaks outside the source dir.
  writeFileSync(
    entryFile,
    `import os\nimport sys\nimport multiprocessing\n\nif __name__ == "__main__":\n    multiprocessing.freeze_support()\n    # windowed (--noconsole) apps have no stdout on Windows; uvicorn's log\n    # formatter calls sys.stdout.isatty() and crashes without one.\n    # When the launcher sets KITAWATCH_LOG_DIR, mirror stdout/stderr to\n    # <dir>/<name>.log so users have something to paste into bug reports;\n    # otherwise fall back to the null device.\n    if sys.stdout is None:\n        log_dir = os.environ.get("KITAWATCH_LOG_DIR", "")\n        if log_dir:\n            os.makedirs(log_dir, exist_ok=True)\n            _log = open(os.path.join(log_dir, os.environ.get("LOG_NAME", "${e.name}") + ".log"), "a", buffering=1)\n            sys.stdout = _log\n            sys.stderr = _log\n        else:\n            sys.stdout = open(os.devnull, "w")\n            sys.stderr = open(os.devnull, "w")\n    import uvicorn\n    import ${mod}\n    uvicorn.run(${mod}.${attr}, host="127.0.0.1", port=int(os.environ.get("PORT", "${e.port}")), log_level=os.environ.get("LOG_LEVEL", "warning"))\n`,
  );
  const py = pythonFor(e.dir);
  console.log(`[sidecars] preparing PyInstaller in ${py.executable} ...`);
  execFileSync(py.executable, [...py.prefixArgs, '-m', 'pip', 'install', '--upgrade', 'pyinstaller'], {
    cwd: e.dir,
    stdio: 'inherit',
  });
  console.log(`[sidecars] pyinstaller: ${e.name} using ${py.executable} ...`);
  // Use the proxy's isolated environment so packaging cannot silently pick
  // up unrelated or incompatible global Python dependencies.
  execFileSync(
    py.executable,
    [
      ...py.prefixArgs,
      '-m', 'PyInstaller',
      '--onefile', '--noconsole', '--noconfirm', '--clean',
      '--name', e.name,
      '--collect-all', 'uvicorn',
      '--collect-all', 'fastapi',
      '--collect-all', 'httpx',
      '--collect-all', 'curl_cffi',
      '--hidden-import', 'multipart',
      entryFile,
    ],
    { cwd: e.dir, stdio: 'inherit' },
  );
  const target = path.join(outDir, `${e.name}-${triple}${ext}`);
  copyFileSync(path.join(e.dir, 'dist', `${e.name}${ext}`), target);
  if (process.platform !== 'win32') {
    try { chmodSync(target, 0o755); } catch {}
  }
  console.log(`[sidecars] -> ${path.relative(root, target)} (${statSync(target).size} bytes)`);
}

// Anivexa is no longer built or bundled. The runtime can still detect a legacy
// kitawatch-anivexa executable supplied separately by an existing installation.
console.log('[sidecars] done. Next: npm run tauri build');
