import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';

export const HOST_ID = 'com.blitframe.stress';

export async function buildHost(repo, cache) {
  const config = path.join(repo, 'node_modules', '.stress-es-config.mjs');
  await build({
    entryPoints: [path.join(repo, 'vite.es.config.ts')],
    outfile: config,
    bundle: true,
    platform: 'node',
    format: 'esm',
    packages: 'external',
    logLevel: 'error',
  });
  const { extendscriptConfig } = await import(pathToFileURL(config).href);
  fs.rmSync(config, { force: true });
  const out = path.join(cache, 'host', 'index.js');
  fs.rmSync(out, { force: true });
  process.chdir(repo);
  extendscriptConfig({
    entry: path.join(repo, 'src/host/index.ts'),
    outPath: out,
    cepConfig: { id: HOST_ID, panels: [], build: { jsxBin: 'off', sourceMap: false } },
    isProduction: true,
  });
  let size = -1;
  for (let i = 0; i < 300; i++) {
    await new Promise((r) => setTimeout(r, 200));
    if (process.exitCode) break;
    const now = fs.existsSync(out) ? fs.statSync(out).size : 0;
    if (now > 0 && now === size) return out;
    size = now;
  }
  throw new Error('The importer did not build');
}

export async function loadPanelSteps(repo, cache) {
  const out = path.join(cache, 'panel-steps.cjs');
  await build({
    stdin: {
      contents: "export { restoreAll } from './src/core/expressions/native'; export { writeEmbeddedImages } from './src/core/files/embedded';",
      resolveDir: repo,
      loader: 'ts',
    },
    outfile: out,
    bundle: true,
    platform: 'node',
    format: 'cjs',
    logLevel: 'error',
  });
  return (await import(pathToFileURL(out).href)).default;
}
