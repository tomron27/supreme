import { defineConfig, loadEnv } from 'vite';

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
  return { base: './' };
});
