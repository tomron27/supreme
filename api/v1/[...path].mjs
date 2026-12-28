// The agent REST API is closed. Agents work over the Model Context Protocol,
// which uses the same gateway functions underneath, so a key that worked
// before keeps working at /api/mcp. Nothing here reads a key or a body.
const message = 'The agent REST API has moved. Connect agents to POST /api/mcp and see /mcp.md.';

export default function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Link', '</mcp.md>; rel=service-doc');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Allow', 'POST');
  res.statusCode = 410;
  res.end(JSON.stringify({ error: 'gone', message, mcp: '/api/mcp', documentation: '/mcp.md' }));
}
