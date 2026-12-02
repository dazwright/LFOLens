import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import fs from 'fs';
import path from 'path';
import { defineConfig } from 'vite';

const rootDir = import.meta.dirname;

/**
 * Recursively removes empty directories under a given root directory.
 */
function pruneEmptyDirs(dirPath: string): void {
  if (!fs.existsSync(dirPath)) return;
  for (const entry of fs.readdirSync(dirPath, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      const full = path.join(dirPath, entry.name);
      pruneEmptyDirs(full);
      if (fs.readdirSync(full).length === 0) {
        fs.rmdirSync(full);
      }
    }
  }
}

export default defineConfig(() => {
  return {
    base: './',
    build: {
      // Inline all local fonts (.woff2) and images as data URIs so dist/index.html is 100% offline
      assetsInlineLimit: 100_000_000,
      cssCodeSplit: false,
      sourcemap: false,
    },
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
          const distDir = path.resolve(rootDir, 'dist');
          const srcAssets = path.resolve(rootDir, 'src/assets');
          const distAssets = path.resolve(distDir, 'src/assets');
          if (fs.existsSync(distDir) && fs.existsSync(srcAssets)) {
            fs.cpSync(srcAssets, distAssets, { recursive: true, force: true });
          }
        },
      },
      // Compiles dist/index.html into a fully self-contained offline single-file bundle
      // (all CSS, fonts, and JS inlined, zero external URLs or subresource module fetches)
      // so JUCE 8 WKWebView (AUHostingService) and Windows WebView2 render the exact same UI.
      {
        name: 'bundle-offline-for-juce-webview',
        apply: 'build',
        enforce: 'post',
        closeBundle(error?: Error): void {
          if (error) {
            return;
          }
          const distDir = path.resolve(rootDir, 'dist');
          const indexPath = path.join(distDir, 'index.html');
          if (!fs.existsSync(indexPath)) {
            return;
          }

          let html = fs.readFileSync(indexPath, 'utf8');
          const inlinedFiles: string[] = [];

          // 1. Inline all local stylesheets directly into <style> tags
          const cssLinkRegex =
            /<link\s+[^>]*rel=["']stylesheet["'][^>]*href=["']([^"']+\.css)["'][^>]*>/gi;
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
            inlinedFiles.push(cssPath);
            return `<style data-inlined-href="${cleanRel}">\n${cssText}\n</style>`;
          });

          // 2. Inline all local module/classic scripts and move them before </body>
          //    so sandboxed WKWebView / WebView2 never perform external module CORS fetches.
          const inlinedScripts: string[] = [];
          const scriptTagRegex =
            /<script\b([^>]*?)\bsrc=["']([^"']+\.m?js)["']([^>]*)>\s*<\/script>/gi;
          html = html.replace(
            scriptTagRegex,
            (match, beforeSrc: string, src: string, afterSrc: string) => {
              if (/^https?:\/\//i.test(src)) {
                return match;
              }
              const cleanRel = src.replace(/^\.?\//, '');
              const jsPath = path.join(distDir, cleanRel);
              if (!fs.existsSync(jsPath)) {
                return match;
              }
              // Escape any literal closing </script sequence inside string literals
              const jsText = fs
                .readFileSync(jsPath, 'utf8')
                .replace(/<\/script/gi, '<\\/script');
              inlinedFiles.push(jsPath);
              const attrs = `${beforeSrc} ${afterSrc}`
                .replace(/\scrossorigin(?:=["'][^"']*["'])?/gi, '')
                .replace(/\s+/g, ' ')
                .trim();
              inlinedScripts.push(
                `<script${attrs ? ` ${attrs}` : ''} data-inlined-src="${cleanRel}">\n${jsText}\n</script>`
              );
              return '';
            }
          );

          // 3. Remove any leftover modulepreload links pointing to now-inlined scripts
          html = html.replace(/<link\s+[^>]*rel=["']modulepreload["'][^>]*>/gi, '');

          // 4. Guard against any external CDN URLs sneaking into HTML <link> or <script> tags
          const externalTagMatch = html.match(
            /<(?:link|script)\b[^>]*(?:href|src)=["']https?:\/\/[^"']+["'][^>]*>/i
          );
          if (externalTagMatch) {
            throw new Error(
              `Offline JUCE WebView bundle contains forbidden external URL tag: ${externalTagMatch[0]}`
            );
          }

          if (inlinedScripts.length > 0) {
            const scriptBlock = inlinedScripts.join('\n');
            if (/<\/body>/i.test(html)) {
              html = html.replace(/<\/body>/i, () => `${scriptBlock}\n  </body>`);
            } else {
              html += `\n${scriptBlock}\n`;
            }
          }

          fs.writeFileSync(indexPath, html, 'utf8');

          // 5. Remove inlined JS/CSS files so juce_add_binary_data only embeds needed offline assets
          for (const filePath of inlinedFiles) {
            if (fs.existsSync(filePath)) {
              fs.unlinkSync(filePath);
            }
          }
          pruneEmptyDirs(path.join(distDir, 'assets'));
        },
      },
    ],
    resolve: {
      alias: {
        '@': rootDir,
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
