import { defineConfig } from 'astro/config';
import sitemap from '@astrojs/sitemap';

export default defineConfig({
  site: 'https://site1.clarinsantista.workers.dev',
  integrations: [sitemap()],
  build: { inlineStylesheets: 'auto' },
});
