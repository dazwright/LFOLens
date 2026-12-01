import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import fs from 'fs';
import path from 'path';
import {defineConfig} from 'vite';

export default defineConfig(() => {
  return {
    base: './',
    plugins: [
      react(),
      tailwindcss(),
      // Copies src/assets into dist/ so root-relative URLs like
      // "/src/assets/images/..." (e.g. generate_image output) still resolve
      // in production builds. Do not remove.
      {
        name: 'copy-unbundled-src-assets',
        apply: 'build',
        closeBundle(error?: Error): void {
          if (error) {
            return;
          }
          const distDir = path.resolve(__dirname, 'dist');
          const srcAssets = path.resolve(__dirname, 'src/assets');
          const distAssets = path.resolve(distDir, 'src/assets');
          if (fs.existsSync(distDir) && fs.existsSync(srcAssets)) {
            fs.cpSync(srcAssets, distAssets, {recursive: true, force: true});
          }
        },
      },
      // Inlines built CSS directly into dist/index.html and removes crossorigin
      // attributes so JUCE WKWebView / WebView2 custom URL schemes never fail
      // stylesheet CORS checks or fall back to default browser UI chrome.
      {
        name: 'inline-css-for-juce-webview',
        apply: 'build',
        enforce: 'post',
        closeBundle(error?: Error): void {
          if (error) {
            return;
          }
          const distDir = path.resolve(__dirname, 'dist');
          const indexPath = path.join(distDir, 'index.html');
          if (!fs.existsSync(indexPath)) {
            return;
          }

          let html = fs.readFileSync(indexPath, 'utf8');
          const cssLinkRegex = /<link\s+[^>]*rel=["']stylesheet["'][^>]*href=["']([^"']+\.css)["'][^>]*>/gi;
          html = html.replace(cssLinkRegex, (match, href: string) => {
            if (/^https?:\/\//i.test(href)) {
              return match;
            }
            const cleanRel = href.replace(/^\.?\//, '');
            const cssPath = path.join(distDir, cleanRel);
            if (!fs.existsSync(cssPath)) {
              return match;
            }
            const cssText = fs.readFileSync(cssPath, 'utf8');
            return `<style data-inlined-href="${cleanRel}">\n${cssText}\n</style>`;
          });

          // Remove crossorigin attribute from local script tags for JUCE ResourceProvider
          html = html.replace(/(<script\b[^>]*?)\s+crossorigin(?:=["'][^"']*["'])?/gi, '$1');
          fs.writeFileSync(indexPath, html, 'utf8');
        },
      },
    ],
    resolve: {
      alias: {
        '@': path.resolve(__dirname, '.'),
      },
    },
    server: {
      // HMR is disabled in AI Studio via DISABLE_HMR env var.
      // Do not modify—file watching is disabled to prevent flickering during agent edits.
      hmr: process.env.DISABLE_HMR !== 'true',
      // Disable file watching when DISABLE_HMR is true to save CPU during agent edits.
      watch: process.env.DISABLE_HMR === 'true' ? null : {},
    },
  };
});
