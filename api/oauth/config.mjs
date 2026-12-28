// The consent page runs on this origin and needs the same public Supabase
// project URL and publishable key the app itself ships. Neither is a secret.
export default function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  if (req.method !== 'GET') { res.setHeader('Allow', 'GET'); res.statusCode = 405; return res.end('{}'); }
  const url = (process.env.VITE_SUPABASE_URL || '').trim();
  const key = (process.env.VITE_SUPABASE_PUBLISHABLE_KEY || '').trim();
  res.statusCode = url && key ? 200 : 503;
  res.end(JSON.stringify(url && key ? { url, key } : { error: 'unavailable' }));
}
