import { gatewayPool } from '../../server/supreme-gateway.mjs';

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Tells the consent page which app is asking. It refuses to describe a client
// for a redirect URI that client never registered, so a crafted link cannot
// borrow a familiar name.
export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  const send = (status, data) => { res.statusCode = status; res.end(JSON.stringify(data)); };
  if (req.method !== 'GET') { res.setHeader('Allow', 'GET'); return send(405, { error: 'method_not_allowed' }); }
  const url = new URL(req.url || '/', 'https://placeholder.invalid');
  const client = url.searchParams.get('client_id') || '';
  const redirect = url.searchParams.get('redirect_uri') || '';
  if (!uuid.test(client) || !redirect || redirect.length > 512) return send(400, { error: 'invalid_request' });
  let connection; let ok = false;
  try {
    connection = await gatewayPool().connect();
    await connection.query('begin');
    await connection.query("set local statement_timeout='3s'");
    const found = await connection.query('select supreme_gateway.mcp_client_info($1,$2) as result', [client, redirect]);
    await connection.query('commit');
    ok = true;
    const info = found.rows[0]?.result;
    if (!info) return send(404, { error: 'invalid_client' });
    return send(200, info);
  } catch {
    return send(503, { error: 'unavailable' });
  } finally {
    if (!ok && connection) try { await connection.query('rollback'); } catch { /* Discarded below. */ }
    connection?.release(ok ? undefined : true);
  }
}
