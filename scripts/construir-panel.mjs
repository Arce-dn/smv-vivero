// Compila el panel React con esbuild y copia los archivos estáticos a panel/dist.
import { build } from 'esbuild';
import { copyFile, mkdir } from 'node:fs/promises';

await mkdir('panel/dist', { recursive: true });
await build({
  entryPoints: ['panel/src/main.tsx'],
  bundle: true,
  minify: true,
  jsx: 'automatic',
  outfile: 'panel/dist/app.js',
  define: { 'process.env.NODE_ENV': '"production"' },
  logLevel: 'info',
});
await copyFile('panel/index.html', 'panel/dist/index.html');
await copyFile('panel/estilos.css', 'panel/dist/estilos.css');
