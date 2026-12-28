import { gatewayPool } from './supreme-gateway.mjs';

// The one place the MCP server reaches the database. Every route here is called
// with the digest of a key the caller already authenticated; the gateway does
// the permission, rate-limit and item work. There is no HTTP surface in this
// module: agents arrive only through /api/mcp.
export async function run(verifier,route,value) {
  const c=await gatewayPool().connect(); let ok=false;
  try {
    await c.query('begin');
    await c.query("set local statement_timeout='4s'");
    const r=route.action==='operations' ? await c.query('select supreme_gateway.request_items($1,$2,$3::jsonb) as result',
      [verifier,route.id,JSON.stringify(value.operations)]) : route.action==='import' ? await c.query('select supreme_gateway.import_items($1,$2,$3,$4,$5::jsonb) as result',
      [verifier,route.id,value.batchId,value.dryRun,JSON.stringify(value.items)]) : await c.query('select supreme_gateway.request($1,$2,$3,$4,$5,$6,$7) as result',
      [verifier,route.action,route.id??null,value.operationId??null,(route.action==='invite'?value.role:value.name)??null,value.generation??null,value.email??null]);
    await c.query('commit'); ok=true; return r.rows[0]?.result;
  } finally { if(!ok)try{await c.query('rollback');}catch{} c.release(ok?undefined:true); }
}

// A caller budget for the MCP endpoint itself, before any key is examined, so a
// forged token cannot make the database work on every request.
export async function limitCaller(caller, scope, limit) {
  const c = await gatewayPool().connect(); let ok = false;
  try {
    const r = await c.query('select supreme_gateway.oauth_rate_hit($1,$2,$3) as result', [caller, scope, limit]);
    ok = r.rows[0]?.result === true;
    return ok;
  } catch { return false; } finally { c.release(); }
}
