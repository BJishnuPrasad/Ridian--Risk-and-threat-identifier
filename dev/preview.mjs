// Runs the real backend and interface on this computer against the files in demo/.
// Forge's own modules are swapped for the small stand-ins in dev/shims.
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';

const path = (relative) => fileURLToPath(new URL(relative, import.meta.url));
const port = process.env.PORT ?? '4173';
const shim = (name) => path(`./shims/${name}.ts`);

await build({
  entryPoints: [path('./server.ts')], outfile: path('../.preview/server.mjs'), bundle: true, platform: 'node', format: 'esm', logLevel: 'error',
  alias: { '@forge/api': shim('api'), '@forge/kvs': shim('kvs'), '@forge/events': shim('events'), '@forge/llm': shim('llm') },
  define: { 'import.meta.dirname': JSON.stringify(path('.').replace(/[\\/]$/, '')) },
  banner: { js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);" },
});
const ui = path('../static/ridian');
const require = createRequire(`${ui}/package.json`);
const vite = await import(pathToFileURL(require.resolve('vite')).href);
await vite.build({
  root: ui, logLevel: 'error', configFile: `${ui}/vite.config.ts`,
  resolve: { alias: { '@forge/bridge': shim('bridge') } }, build: { outDir: path('../.preview/ui'), emptyOutDir: true },
});
process.argv = [process.argv[0], 'server', path('../.preview/ui'), port];
await import(pathToFileURL(path('../.preview/server.mjs')).href);
