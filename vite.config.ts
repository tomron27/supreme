import { defineConfig, loadEnv } from 'vite';
import { version } from './package.json';

export default defineConfig(({ mode }) => {
  if (mode === 'staging') {
    const { VITE_SUPABASE_URL, VITE_SUPABASE_PUBLISHABLE_KEY } = loadEnv(mode, '.', 'VITE_');
    if (!VITE_SUPABASE_URL?.trim() || !VITE_SUPABASE_PUBLISHABLE_KEY?.trim()) {
      throw new Error('Staging needs VITE_SUPABASE_URL and VITE_SUPABASE_PUBLISHABLE_KEY.');
    }
    if (!VITE_SUPABASE_PUBLISHABLE_KEY.startsWith('sb_publishable_')) {
      throw new Error('Use only the Supabase publishable key (sb_publishable_…), never a secret key.');
    }
  }
  const env = loadEnv(mode, '.', '');
  const sha = env.VERCEL_GIT_COMMIT_SHA || env.SUPREME_BUILD_SHA;
  return {
    base: './',
    define: { __SUPREME_VERSION__: JSON.stringify(version), __SUPREME_BUILD__: JSON.stringify(sha && /^[0-9a-f]{40}$/.test(sha) ? sha.slice(0, 12) : 'local') },
    build: {
      rollupOptions: {
        output: {
          // React and the Supabase client rarely change, so a returning visitor
          // keeps them cached across releases instead of re-downloading them.
          manualChunks(id: string) {
            if (!id.includes('node_modules')) return;
            if (id.includes('@supabase')) return 'supabase';
            if (/node_modules[\\/](react|react-dom|scheduler)[\\/]/.test(id)) return 'react';
          },
        },
      },
    },
  };
});
