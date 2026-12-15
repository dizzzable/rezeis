import { describe, expect, it } from 'vitest'
import { shellFiles } from '../scripts/admin-precache'

describe('installing the admin PWA', () => {
  it('keeps the delayed registration and Workbox client available offline', () => {
    const files = shellFiles([
      { fileName: 'register', moduleIds: ['/@vite-plugin-pwa/virtual:pwa-register'], imports: ['shared'], isEntry: false },
      { fileName: 'shared', moduleIds: ['common.ts'], imports: [], isEntry: false },
      {
        fileName: 'client', moduleIds: ['C:\\web\\node_modules\\workbox-window\\build\\workbox-window.prod.es5.mjs'],
        imports: [], isEntry: false,
      },
      { fileName: 'other', moduleIds: ['/web/node_modules/not-workbox-window/index.js'], imports: [], isEntry: false },
    ])
    expect([...files].sort()).toEqual(['client', 'register', 'shared'])
  })

  it('keeps the boot and sign-in graph for both locales without pulling in the workspace', () => {
    const chunk = (fileName: string, id: string, imports: string[] = []) => ({
      fileName, moduleIds: [id], imports, isEntry: false,
    })
    const files = shellFiles([
      { ...chunk('boot', 'index.html', ['shared']), isEntry: true, viteMetadata: { importedCss: new Set(['base.css']) } },
      chunk('shared', 'react', ['boot']),
      chunk('form', 'C:\\panel\\src\\features\\auth\\sign-in-page.tsx', ['input']),
      chunk('input', 'input.tsx', ['shared']),
      chunk('ru', '/panel/src/i18n/ru.ts'),
      chunk('en', '/panel/src/i18n/en.ts'),
      chunk('dashboard', '/panel/src/i18n/features/dashboard.ru.ts'),
      chunk('admin', '/panel/src/components/layout/admin-shell.tsx', ['shared', 'chart']),
      chunk('chart', 'chart.ts'),
    ])
    expect([...files].sort()).toEqual(['base.css', 'boot', 'en', 'form', 'input', 'ru', 'shared'])
  })
})
