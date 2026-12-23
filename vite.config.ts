import { defineConfig } from 'vite'
import { cloudflare } from '@cloudflare/vite-plugin'
import { tanstackStart } from '@tanstack/react-start/plugin/vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

const shared = ['lucide-react', '@base-ui/react/menu', '@base-ui/react/dialog', '@base-ui/react/popover']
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
  server: { port: 5173, strictPort: true },
  preview: { port: 5173, strictPort: true },
})
