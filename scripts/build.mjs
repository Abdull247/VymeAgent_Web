#!/usr/bin/env node
/**
 * Build the publishable package:
 *   dist/web      web app (Vite)
 *   dist/server   server bundle (esbuild, dependencies stay external)
 *   dist/assets   prompts, provider presets, tool catalog
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { build } from 'esbuild';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIST = path.join(ROOT, 'dist');

function run(command, args) {
  const result = spawnSync(command, args, { cwd: ROOT, stdio: 'inherit', shell: process.platform === 'win32' });
  if (result.status !== 0) process.exit(result.status ?? 1);
}

function copyDir(from, to) {
  fs.rmSync(to, { recursive: true, force: true });
  fs.cpSync(from, to, { recursive: true });
}

const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const external = ['node:*', ...Object.keys(pkg.dependencies || {})];

console.log('1/3 building the web app...');
run('npx', ['vite', 'build', '--outDir', 'dist/web', '--emptyOutDir']);

console.log('2/3 bundling the server...');
await build({
  entryPoints: [path.join(ROOT, 'server', 'index.ts')],
  outfile: path.join(DIST, 'server', 'index.js'),
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node20',
  sourcemap: false,
  logLevel: 'info',
  external,
  banner: {
    // Some dependencies expect CommonJS globals inside an ES module bundle.
    js: "import { createRequire as __vymeCreateRequire } from 'node:module'; const require = __vymeCreateRequire(import.meta.url);",
  },
});

console.log('3/3 copying assets...');
copyDir(path.join(ROOT, 'server', 'assets'), path.join(DIST, 'assets'));

console.log('\nDone. Package folders: dist/web, dist/server, dist/assets');
