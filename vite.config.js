import dns from 'dns';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { sveltekit } from '@sveltejs/kit/vite';

const nodeVersion = Number.parseInt(process.versions.node.match(/^(\d+)\./)?.[1] || '17', 10);

if (nodeVersion < 17) {
  dns.setDefaultResultOrder('verbatim');
}

// Read package.json version at config-load time and inject as a compile-time
// constant. Avoids a runtime `import '../../../package.json'`, which Vite dev
// refuses to serve because package.json sits outside server.fs.allow.
const pkgVersion = JSON.parse(
  readFileSync(fileURLToPath(new URL('./package.json', import.meta.url)), 'utf8')
).version;

/** @type {import('vite').UserConfig} */
const config = {
  plugins: [sveltekit()],
  // 5173 gets held by NetEase HYPERS on some Windows setups; move to a port
  // outside common third-party ranges and lock it so any mismatch with
  // tauri.conf.json's devUrl fails loud instead of silently 404-ing.
  server: {
    port: 5281,
    strictPort: true,
    // src-tauri/target holds 70k+ build files. Watching them kept the server
    // from answering for minutes after `tauri dev` (blank window); tauri
    // watches the Rust side itself.
    watch: { ignored: ['**/src-tauri/**'] },
    // Dev only: compile every page right after start instead of on its first
    // visit — the first switch to 设置 took 3 s in dev (0.15 s when built).
    warmup: {
      clientFiles: ['./src/routes/**/+page.svelte', './src/routes/+layout.svelte']
    }
  },
  define: {
    __APP_VERSION__: JSON.stringify(pkgVersion)
  },
  resolve: {
    // OCR runs in a worker with its own bundled OpenCV; the page copy would
    // only trip the CSP on load. See opencv-page-stub.ts.
    alias: [
      {
        find: /^@techstark\/opencv-js$/,
        replacement: fileURLToPath(
          new URL('./src/lib/functions/file-loaders/pdf/opencv-page-stub.ts', import.meta.url)
        )
      }
    ]
  },
  build: {
    minify: false,
    cssMinify: false
  },
  css: {
    preprocessorOptions: {
      scss: {
        api: 'modern-compiler'
      }
    }
  },
  ssr: {
    // https://github.com/FortAwesome/Font-Awesome/issues/18677
    noExternal: ['@fortawesome/*', '@popperjs/*']
  },
  // Reached only through dynamic import, so Vite discovers them on first use,
  // re-optimizes and reloads the page — mid-import, which dropped half of a
  // batch import (and the first smoke run after a lockfile change).
  optimizeDeps: {
    include: ['pdfjs-dist', 'fast-xml-parser', 'kokoro-js', 'ua-parser-js']
  },
  experimental: {
    prebundleSvelteLibraries: true
  }
};

export default config;
