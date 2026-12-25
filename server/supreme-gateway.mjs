import pg from 'pg';

let pool;
export function hasGatewayConfig() {
  return Boolean(process.env.SUPREME_API_DB_URL && process.env.SUPREME_API_DB_CA);
}
export function gatewayPool() {
  if (!hasGatewayConfig()) throw Error('Database gateway unavailable');
  // Do not append sslmode parameters to the connection URL; the pinned CA owns TLS.
  pool ??= new pg.Pool({ connectionString: process.env.SUPREME_API_DB_URL,
    ssl: { rejectUnauthorized: true, ca: process.env.SUPREME_API_DB_CA }, max: 1,
    idleTimeoutMillis: 5000, connectionTimeoutMillis: 2500, query_timeout: 6500 });
  if (!pool.listenerCount('error')) pool.on('error', () => {});
  return pool;
}
