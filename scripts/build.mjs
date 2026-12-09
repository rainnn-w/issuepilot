import fs from 'node:fs';
import path from 'node:path';
import { build } from 'vite';
import react from '@vitejs/plugin-react';

const projectRoot = path.resolve(import.meta.dirname, '..');
const distDir = path.join(projectRoot, 'dist');

function copyDirSync(src, dest) {
  fs.mkdirSync(dest, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const srcPath = path.join(src, entry.name);
    const destPath = path.join(dest, entry.name);
    if (entry.isDirectory()) {
      copyDirSync(srcPath, destPath);
    } else {
      fs.copyFileSync(srcPath, destPath);
    }
  }
}

async function main() {
  // 1. Build options.html & popup.html
  await build({
    root: projectRoot,
    plugins: [react()],
    base: './',
    build: {
      outDir: 'dist',
      emptyOutDir: true,
      rollupOptions: {
        input: {
          options: path.join(projectRoot, 'options.html'),
          popup: path.join(projectRoot, 'popup.html'),
        },
      },
    },
  });

  // 2. Build MV3 background service worker (single self-contained ESM file)
  await build({
    root: projectRoot,
    configFile: false,
    build: {
      outDir: 'dist',
      emptyOutDir: false,
      lib: {
        entry: path.join(projectRoot, 'src/background/index.ts'),
        formats: ['es'],
        fileName: () => 'background.js',
      },
      rollupOptions: {
        output: {
          inlineDynamicImports: true,
        },
      },
    },
    define: {
      'process.env.NODE_ENV': JSON.stringify('production'),
    },
  });

  // 3. Build content script (single self-contained IIFE bundle)
  await build({
    root: projectRoot,
    configFile: false,
    plugins: [react()],
    build: {
      outDir: 'dist',
      emptyOutDir: false,
      lib: {
        entry: path.join(projectRoot, 'src/content/index.ts'),
        name: 'IssuePilotContent',
        formats: ['iife'],
        fileName: () => 'content.js',
      },
      rollupOptions: {
        output: {
          inlineDynamicImports: true,
        },
      },
    },
    define: {
      'process.env.NODE_ENV': JSON.stringify('production'),
    },
  });

  // 4. Copy manifest.json and icons from public/
  const publicDir = path.join(projectRoot, 'public');
  if (fs.existsSync(publicDir)) {
    copyDirSync(publicDir, distDir);
  }

  console.log('MV3 build complete -> dist/');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
