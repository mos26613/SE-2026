import { defineConfig, loadEnv } from 'vite'
import react from '@vitejs/plugin-react'

// US 4.1.2 (AB#20): <link rel="preconnect"> to the API in index.html, so the browser opens the connection
// to the backend (DNS, TCP, TLS) while it is still downloading the JavaScript, instead of after it.
// The address is VITE_API_URL, with the same default as src/config.js.
export function preconnectToApi(mode) {
  return {
    name: 'preconnect-to-api',
    transformIndexHtml() {
      const { VITE_API_URL } = loadEnv(mode, '..', 'VITE_')
      let origin
      try {
        origin = new URL(VITE_API_URL || 'http://localhost:8000').origin
      } catch {
        return [] // not a URL: no hint, nothing breaks
      }
      // `crossorigin`: the API calls are CORS requests, which use their own connection.
      return [{ tag: 'link', attrs: { rel: 'preconnect', href: origin, crossorigin: '' }, injectTo: 'head' }]
    },
  }
}

export default defineConfig(({ mode }) => ({
  plugins: [react(), preconnectToApi(mode)],
  // Read the repo's root .env, like the backend does. Only VITE_* values reach the
  // browser; GEMINI_API_KEY and the rest stay private.
  envDir: '..',
  server: { port: 5173 },
  build: {
    rolldownOptions: {
      output: {
        // US 4.1.2 (AB#20): the libraries every page needs go in their own file. They change only when
        // a dependency is upgraded, so after a deploy of our own code the browser keeps them cached and
        // downloads only the small app file again (docs/performance/dashboard_load.md).
        codeSplitting: {
          groups: [{ name: 'vendor', test: /node_modules[\/](react|react-dom|react-router|scheduler|@supabase)[\/]/ }],
        },
      },
    },
  },
  test: {
    environment: 'jsdom',
    setupFiles: './src/test/setup.js',
    // Tests never use the real .env.
    env: {
      VITE_API_URL: 'http://api.test',
      VITE_SUPABASE_URL: 'http://supabase.test',
      VITE_SUPABASE_ANON_KEY: 'test-anon-key',
    },
  },
}))
