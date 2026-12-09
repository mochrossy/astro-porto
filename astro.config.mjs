import { defineConfig } from 'astro/config';

export default defineConfig({
  site: 'https://domain-anda.com',
server: { host: true, port: 4321 },
  vite: { server: { allowedHosts: ['.ddev.site'] } },

  i18n: {
    defaultLocale: 'en',              // ← INGGRIS jadi default
    locales: ['en', 'id'],
    routing: {
      prefixDefaultLocale: false,     // EN di '/', ID di '/id/'
    },
  },
});
