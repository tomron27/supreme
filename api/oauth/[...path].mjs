import { makeMetadataHandler, makeRegisterHandler, makeTokenHandler, makeConfigHandler, makeClientInfoHandler } from '../../server/supreme-oauth.mjs';

// One serverless function serves the whole OAuth surface so the deployment
// stays inside the host's function limit. The path decides which handler runs.
const routes = {
  'authorization-server': makeMetadataHandler({ kind: 'authorization-server' }),
  'protected-resource': makeMetadataHandler({ kind: 'protected-resource' }),
  register: makeRegisterHandler(),
  token: makeTokenHandler(),
  config: makeConfigHandler(),
  client: makeClientInfoHandler(),
};

export default function handler(req, res) {
  const path = (req.url || '/').split('?')[0];
  const name = path.slice(path.lastIndexOf('/') + 1);
  const route = Object.hasOwn(routes, name) ? routes[name] : null;
  if (!route) {
    res.statusCode = 404;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    return res.end(JSON.stringify({ error: 'not_found' }));
  }
  return route(req, res);
}
