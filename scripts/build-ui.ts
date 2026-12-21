#!/usr/bin/env bun
import { mkdirSync, rmSync } from 'node:fs';

rmSync('dist', { recursive: true, force: true });
mkdirSync('dist/assets', { recursive: true });

const collections = await Bun.build({
  entrypoints: ['src/collections.ts'],
  outdir: 'dist/assets',
  target: 'browser',
  format: 'esm',
  minify: true,
  naming: 'collections.js',
});
if (!collections.success) {
  for (const log of collections.logs) console.error(log);
  process.exit(1);
}

const worker = await Bun.build({
  entrypoints: ['src/browser/style-compiler.worker.ts'],
  outdir: 'dist/assets',
  target: 'bun',
  format: 'esm',
  naming: 'style-compiler.worker.js',
});
if (!worker.success) {
  for (const log of worker.logs) console.error(log);
  process.exit(1);
}

console.log('Built dist/assets/collections.js and dist/assets/style-compiler.worker.js');
