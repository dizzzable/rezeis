import React from 'react'
import ReactDOM from 'react-dom/client'
import App from '@/App'
import { Providers } from '@/app/providers'
import { warmAdminShellForFirstScreen } from '@/app/router'
import { registerServiceWorker } from '@/lib/register-sw'
import { i18nReady } from '@/i18n/i18n'
import '@/index.css'

// Service worker for installable PWA + offline shell. The helper defers the
// actual registration until after window load + idle so the shell precache
// never races the login-critical requests on first visit.
void registerServiceWorker()

// The dictionary is already in flight. Start independent work before waiting.
warmAdminShellForFirstScreen()

// Wait for the initial locale bundle to load before the first paint so the
// pre-auth spinner shows translated copy instead of raw keys like
// "auth.verifyingSession". Keep the recovery UI usable if both requests fail.
void i18nReady.catch((error: unknown) => {
  console.warn('[i18n] no dictionary available at startup', error)
}).then(() => {
  ReactDOM.createRoot(document.getElementById('root') as HTMLElement).render(
    <React.StrictMode>
      <Providers>
        <App />
      </Providers>
    </React.StrictMode>,
  )
})
