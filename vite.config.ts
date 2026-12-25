import { defineConfig } from 'vite'
import { cloudflare } from '@cloudflare/vite-plugin'
import { tanstackStart } from '@tanstack/react-start/plugin/vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

const shared = [
  'lucide-react',
  '@ui-sdk/react/button',
  '@ui-sdk/react/input',
  '@ui-sdk/react/textarea',
  '@ui-sdk/react/menu',
  '@ui-sdk/react/dialog',
  '@ui-sdk/react/popover',
  '@ui-sdk/react/alert-dialog',
  '@ui-sdk/react/checkbox',
  '@ui-sdk/react/collapsible',
  '@ui-sdk/react/autocomplete',
  '@ui-sdk/react/radio',
  '@ui-sdk/react/select',
  '@ui-sdk/react/date-picker',
]
export default defineConfig({
  resolve: { dedupe: ['react', 'react-dom'] },
  optimizeDeps: { include: [...shared, 'pdf-lib', '@pdf-lib/fontkit'] },
  environments: { ssr: { optimizeDeps: { include: shared } } },
  plugins: [
    cloudflare({ viteEnvironment: { name: 'ssr' } }),
    tanstackStart({ router: { enableRouteTreeFormatting: false } }),
    react(),
    tailwindcss(),
  ],
  build: {
    // Client-side PDF generation lazy-loads pdf-lib (~512 kB) and @pdf-lib/fontkit (~698 kB)
    // only when a user clicks Download PDF or Download ZIP.
    chunkSizeWarningLimit: 800,
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [
            { name: 'pdf-lib', test: /node_modules[\\/]pdf-lib[\\/]/ },
            { name: 'pdf-fontkit', test: /node_modules[\\/]@pdf-lib[\\/]fontkit[\\/]/ },
          ],
        },
      },
    },
  },
  server: { port: 5173, strictPort: true },
  preview: { port: 5173, strictPort: true },
})
