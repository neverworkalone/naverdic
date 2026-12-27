import { build as bundle } from 'esbuild'
import vue from '@vitejs/plugin-vue'
import { dirname, resolve } from 'path'
import { defineConfig } from 'vite'
import { viteStaticCopy } from 'vite-plugin-static-copy'
import { fileURLToPath } from 'url'

const projectRoot = dirname(fileURLToPath(import.meta.url))

export default defineConfig({
  server: {
    port: 3000,
  },
  build: {
    // Keep the Chrome target used by the Vite 6 build.
    target: 'chrome87',
    rolldownOptions: {
      input: {
        index: resolve(projectRoot, 'index.html'),
        popup: resolve(projectRoot, 'popup.html'),
        options: resolve(projectRoot, 'options.html'),
      }
    }
  },
  plugins: [
    viteStaticCopy({
      targets: [
        {
          src: 'src/contentWrapper.js',
          dest: '.',
          rename: { stripBase: 1 },
          // Start the frame's settings read at injection, without a module fetch.
          async transform(_, entry) {
            const result = await bundle({
              entryPoints: [entry],
              bundle: true,
              format: 'iife',
              target: 'chrome87',
              minify: process.env.NAVERDIC_MINIFY === 'true',
              write: false
            })
            return result.outputFiles[0].text
          }
        },
        {
          src: [
            'src/background.js',
            'src/background-handler.mjs',
            'src/messaging.mjs',
            'src/translation-engine.mjs',
            'src/translation-provider.mjs',
            'src/content.js',
            'src/content-data.mjs',
            'src/content-position.mjs',
            'src/content-popup.mjs',
            'src/popup-state.mjs',
            'src/content-request.mjs',
            'src/content-interaction.mjs',
            'src/content-settings.mjs',
            'src/recent-search.mjs',
            'src/chrome-translator.mjs',
            'src/settings.mjs',
            'src/settings-v2.mjs',
            'src/settings-v2-storage.mjs',
            'src/settings-migration-v2.mjs',
            'src/translation-settings.mjs',
            'src/translation-testing.mjs',
            'src/dictionary/parser.mjs',
            'src/dictionary/normalizer.mjs',
            'src/dictionary/result-model.mjs',
            'src/content.css',
            'src/_locales'
          ],
          dest: '.',
          rename: { stripBase: 1 }
        }
      ]
    }),
    {
      name: 'CustomHot',
      handleHotUpdate({ file, server }) {
        if (file.endsWith('.js')) {
          server.ws.send({
            type: 'full-reload',
            path: '*'
          })
        }
      }
    },
    vue()
  ]
})
