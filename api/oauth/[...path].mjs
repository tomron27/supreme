import { makeMetadataHandler, makeRegisterHandler, makeTokenHandler, makeConfigHandler, makeClientInfoHandler } from '../../server/supreme-oauth.mjs';

// One serverless function serves the whole OAuth surface so the deployment
// stays inside the host's function limit. The path decides which handler runs.
const authorizationServer = makeMetadataHandler({ kind: 'authorization-server' });
const protectedResource = makeMetadataHandler({ kind: 'protected-resource' });
const routes = {
  'authorization-server': authorizationServer,
  'protected-resource': protectedResource,
  register: makeRegisterHandler(),
  token: makeTokenHandler(),
  config: makeConfigHandler(),
  client: makeClientInfoHandler(),
};

export default function handler(req, res) {
  const path = (req.url || '/').split('?')[0];
  const name = path.slice(path.lastIndexOf('/') + 1);
  // The discovery documents are rewritten here from /.well-known/, and the host
  // may hand this function the original path, so match on the suffix too.
  const route = Object.hasOwn(routes, name) ? routes[name]
    : name.endsWith('oauth-protected-resource') ? protectedResource
      : name.endsWith('oauth-authorization-server') ? authorizationServer
        : null;
  if (!route) {
    res.statusCode = 404;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    return res.end(JSON.stringify({ error: 'not_found' }));
  }
  return route(req, res);
}
