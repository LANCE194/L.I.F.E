import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'path';
import fs from 'fs';
import crypto from 'crypto';

const apiTarget = process.env.LIFE_API_TARGET || 'http://localhost:3001';

/** Files of the MediaPipe runtime that are not stored for offline use (only for very old browsers). */
const SKIP_OFFLINE = /nosimd/;

function listFiles(dir: string, base = dir): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const full = path.join(dir, entry.name);
    return entry.isDirectory() ? listFiles(full, base) : [path.relative(base, full).split(path.sep).join('/')];
  });
}

/**
 * Emergency offline mode: after each build, writes dist/sw.js (from offline/sw-template.js) with
 * the list of files to store on the computer. The version is a hash of every file, so a new build
 * always installs a new service worker.
 */
function offlinePlugin(): Plugin {
  let outDir = 'dist';
  let failed = false;
  return {
    name: 'life-offline-service-worker',
    apply: 'build',
    configResolved(config) {
      outDir = path.resolve(config.root, config.build.outDir);
    },
    buildEnd(error) {
      failed = Boolean(error);
    },
    closeBundle() {
      if (failed) return; // never describe a broken build
      const files = listFiles(outDir).filter(file => file !== 'sw.js' && !SKIP_OFFLINE.test(file));
      const template = fs.readFileSync(path.resolve(__dirname, 'offline/sw-template.js'), 'utf-8');
      const hash = crypto.createHash('sha256').update(template);
      for (const file of files.sort()) {
        hash.update(file);
        hash.update(fs.readFileSync(path.join(outDir, file)));
      }
      const version = hash.digest('hex').slice(0, 12);
      const shell = ['/index.html', ...files.filter(file => file !== 'index.html' && !file.startsWith('mediapipe/')).map(file => `/${file}`)];
      const models = files.filter(file => file.startsWith('mediapipe/')).map(file => `/${file}`);
      const header = `const VERSION = ${JSON.stringify(version)};\nconst SHELL = ${JSON.stringify(shell)};\nconst MODELS = ${JSON.stringify(models)};\n`;
      fs.writeFileSync(path.join(outDir, 'sw.js'), header + template);
    },
  };
}

export default defineConfig({
  plugins: [react(), offlinePlugin()],
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src'),
    },
  },
  worker: {
    // The vision workers load MediaPipe's ES-module runtime, so they are built as ES modules.
    format: 'es',
  },
  server: {
    port: 5173,
    proxy: {
      '/api': {
        target: apiTarget,
        changeOrigin: true,
      },
    },
  },
  build: {
    outDir: 'dist',
    sourcemap: false,
  },
});
