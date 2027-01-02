import { createHash, randomUUID } from 'node:crypto';
import { run } from './supreme-agent-api.mjs';

// The Model Context Protocol endpoint. It is a thin layer over the same
// gateway calls the REST API uses, so every permission check, rate limit and
// item rule stays in one place. A key is still per list, so no tool takes a
// list identifier: the key decides which list the agent can reach.
const token = /^Bearer (sup_v1_[0-9a-f]{64})$/;
const protocolVersion = '2025-06-18';
const maxBytes = 32768;

const instructions = [
  'This server exposes one Supreme shopping list, the list the presented key belongs to.',
  'Read the list before changing it, and keep item names exactly as the user wrote them.',
  'Quantities are numbers; unit is "each" for whole items or "kg" for weight.',
  'The note is the place for the exact product: brand, variety and size.',
  'Never invent items the user did not ask for, and never rename an item to merge two names.',
  'Payment and ordering happen outside this server; it only records what should be bought and what was bought.',
].join(' ');

const itemSchema = {
  type: 'object',
  properties: {
    name: { type: 'string', minLength: 1, maxLength: 80, description: 'Exact item name as it appears on the list.' },
    note: { type: 'string', maxLength: 160, description: 'Exact product: brand, variety and size. An empty string clears the note.' },
    quantity: { type: 'number', minimum: 0.001, maximum: 999, description: 'Amount to buy. Send together with unit.' },
    unit: { type: 'string', enum: ['each', 'kg'], description: 'Whole items or kilograms. Send together with quantity.' },
  },
  required: ['name'],
  additionalProperties: false,
};

const tools = [
  {
    name: 'read_shopping_list',
    title: 'Read the shopping list',
    description: 'Use this when you need to know what to buy, with quantities, units, notes and recent purchases. It returns every item on the list and the last purchases, newest first.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true, openWorldHint: false },
    call: async (ctx) => {
      const snapshot = await ctx.read();
      return {
        revision: snapshot.revision,
        toBuy: snapshot.items.filter(item => item.active).map(item => ({
          name: item.name, quantity: item.quantity, unit: item.unit, note: item.note, category: item.category ?? null,
        })),
        bought: snapshot.items.filter(item => !item.active && item.lastBought !== null).map(item => ({
          name: item.name, lastBought: item.lastBought, lastQuantity: item.purchases?.[0]?.quantity ?? null,
          lastNote: item.purchases?.[0]?.note ?? '', purchases: item.purchases?.length ?? 0,
        })),
      };
    },
  },
  {
    name: 'add_item',
    title: 'Add an item',
    description: 'Use this when the user wants something added to the shopping list. It adds the item and, when given, stores the note, quantity and unit in the same call. An item that was bought or removed before comes back to the list, keeping what was bought last time, including its note: a call that sends no note leaves the stored note as it is. Before adding, look for a similar name in the active list and in the bought history, and decide: skip it, edit the existing item with edit_item, or add it only if it is genuinely a separate product. Hebrew names differ by small things: "חלב" and "חלב 3%" are different products, "עגבניות" and "עגבניה" are the same item, and a leading ה does not make a new item.',
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string', minLength: 1, maxLength: 80, description: 'Item name as the user wrote it.' },
        note: { type: 'string', maxLength: 160, description: 'Exact product: brand, variety and size.' },
        quantity: { type: 'number', minimum: 0.001, maximum: 999, description: 'Amount to buy. Send together with unit.' },
        unit: { type: 'string', enum: ['each', 'kg'], description: 'Whole items or kilograms. Send together with quantity.' },
      },
      required: ['name'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    call: async (ctx, args) => {
      // One call, one transaction: the add and the details that follow it land
      // together or not at all. A new item's generation is its add operation id,
      // so the edit can be built before the add runs. An item bought or removed
      // earlier still has a row, and bringing it back is an add carrying that
      // row's generation, which the list read already holds.
      const addId = randomUUID();
      const snapshot = await ctx.read();
      const existing = snapshot.items.find(item => item.name === args.name);
      if (existing?.active) {
        return { applied: false, reason: 'The item is already on the list. Read the list and edit it instead.' };
      }
      const operations = [{ kind: 'add', name: args.name, operationId: addId,
        ...(existing ? { generation: existing.generation } : {}),
        ...(args.note === undefined ? {} : { note: args.note }) }];
      const weighed = args.quantity === undefined && args.unit === undefined && looksProduce(args.name);
      const detailed = args.quantity !== undefined || args.note !== undefined || weighed;
      if (detailed) {
        // A note already on the item survives a call that only sets an amount.
        // Writing '' here wiped a bought item's note when it came back to the list.
        operations.push({ kind: 'edit', name: args.name, generation: addId, operationId: randomUUID(),
          quantity: args.quantity ?? 1, unit: args.unit ?? (weighed ? 'kg' : 'each'),
          note: args.note ?? existing?.note ?? '' });
      }
      const result = await ctx.operations(operations);
      if (result.results?.[0]?.applied !== true) {
        return { applied: false, reason: 'The item was not added: the list changed while it was being written. Read the list again and retry.' };
      }
      if (detailed && result.results?.[1]?.applied !== true) {
        return { applied: true, name: args.name, revision: result.revision,
          detailStored: false, reason: 'The item was added, but its quantity or note was not stored. Edit it again to set them.' };
      }
      return { applied: true, revision: result.revision, name: args.name };
    },
  },
  {
    name: 'edit_item',
    title: 'Edit an item',
    description: 'Use this when the user wants to change the quantity, unit, note or name of an item already on the list. Send only the fields that change.',
    inputSchema: {
      type: 'object',
      properties: {
        ...itemSchema.properties,
        new_name: { type: 'string', minLength: 1, maxLength: 80, description: 'Rename the item. Only when the user asked for a rename.' },
      },
      required: ['name'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    call: async (ctx, args) => {
      const snapshot = await ctx.read();
      const item = snapshot.items.find(entry => entry.name === args.name);
      if (!item) return { applied: false, reason: 'No item with that name is on the list.' };
      if (args.quantity !== undefined && args.unit === undefined && item.unit !== undefined) {
        // Keep the stored unit when the caller only changes the amount.
        args.unit = item.unit;
      }
      const operation = { kind: item.active ? 'edit' : 'edit_history', name: item.name, generation: item.generation, operationId: randomUUID() };
      if (args.quantity !== undefined) Object.assign(operation, { quantity: args.quantity, unit: args.unit });
      if (args.note !== undefined) operation.note = args.note;
      if (args.new_name !== undefined) operation.newName = args.new_name;
      if (operation.quantity === undefined && operation.note === undefined && operation.newName === undefined) {
        return { applied: false, reason: 'Nothing to change. Send quantity with unit, note, or new_name.' };
      }
      const result = await ctx.operations([operation]);
      return { applied: result.results?.[0]?.applied === true, revision: result.revision };
    },
  },
  {
    name: 'mark_bought',
    title: 'Mark an item bought',
    description: 'Use this when the item has actually been purchased. It moves the item to the bought history with the quantity and note it had.',
    inputSchema: { type: 'object', properties: { name: itemSchema.properties.name }, required: ['name'], additionalProperties: false },
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    call: async (ctx, args) => {
      const snapshot = await ctx.read();
      const item = snapshot.items.find(entry => entry.name === args.name && entry.active);
      if (!item) return { applied: false, reason: 'No active item with that name is on the list.' };
      const result = await ctx.operations([{ kind: 'buy', name: item.name, generation: item.generation, operationId: randomUUID() }]);
      return { applied: result.results?.[0]?.applied === true, revision: result.revision };
    },
  },
  {
    name: 'remove_item',
    title: 'Remove an item',
    description: 'Use this when an item was added by mistake or is no longer needed, and the user does not want it marked as bought. Do not use it for something that was actually purchased: mark_bought is for that.',
    inputSchema: { type: 'object', properties: { name: itemSchema.properties.name }, required: ['name'], additionalProperties: false },
    annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false },
    call: async (ctx, args) => {
      const snapshot = await ctx.read();
      const item = snapshot.items.find(entry => entry.name === args.name && entry.active);
      if (!item) return { applied: false, reason: 'No active item with that name is on the list.' };
      const result = await ctx.operations([{ kind: 'remove', name: item.name, generation: item.generation, operationId: randomUUID() }]);
      return { applied: result.results?.[0]?.applied === true, revision: result.revision };
    },
  },
  {
    name: 'import_items',
    title: 'Import several items',
    description: 'Use this when several items arrive at once, for example a pasted message or a recipe. Preview with dry_run first, then commit. Check each name against the active list and the bought history before writing: "חלב" and "חלב 3%" are different products, "עגבניות" and "עגבניה" are the same item, and a leading ה does not make a new item.',
    inputSchema: {
      type: 'object',
      properties: {
        items: {
          type: 'array', minItems: 1, maxItems: 80,
          items: {
            type: 'object',
            properties: {
              name: { type: 'string', minLength: 1, maxLength: 80 },
              status: { type: 'string', enum: ['to_buy', 'bought', 'both'] },
            },
            required: ['name', 'status'], additionalProperties: false,
          },
        },
        dry_run: { type: 'boolean', description: 'Preview the plan without writing anything.' },
      },
      required: ['items'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    call: async (ctx, args) => {
      if (args.dry_run !== undefined && typeof args.dry_run !== 'boolean') {
        return { applied: false, reason: 'dry_run must be true or false, not text.' };
      }
      return ctx.import({ batchId: randomUUID(), dryRun: args.dry_run === true, items: args.items });
    },
  },
];

// Fruit and vegetables are bought by weight, so an agent add without an amount
// starts at one kilo. This mirrors the app's produce category for the default only.
const produceWords = new Set(['עגבניה','עגבניות','עגבנייה','מלפפון','מלפפונים','בצל','בצלים','שום','גזר','גזרים','פלפל','פלפלים','גמבה','חסה','כרוב','כרובית','ברוקולי','תרד','חציל','חצילים','קישוא','קישואים','סלק','תפוח אדמה','תפוחי אדמה','בטטה','בטטות','אבוקדו','לימון','לימונים','תפוח','תפוחים','בננה','בננות','תפוז','תפוזים','קלמנטינה','קלמנטינות','ענבים','תות','תותים','אבטיח','מלון','מנגו','אגס','אגסים','אפרסק','אפרסקים','שזיף','שזיפים','רימון','רימונים','קיווי','פומלה','פטרוזיליה','כוסברה','שמיר','נענע','פטריות','פטריה','בזיליקום','רוקט','צנונית','כרישה','סלרי','אספרגוס','תירס','דלורית','דלעת','פירות','ירקות']);
function looksProduce(name) {
  const words = name.normalize('NFC').replace(/[׳’'״"]/gu, '').replace(/[\u05BE–-]/gu, ' ').toLowerCase().split(/[^\p{L}\p{M}\p{N}]+/u).filter(Boolean);
  return words.some(word => produceWords.has(word));
}

const byName = new Map(tools.map(tool => [tool.name, tool]));

function publicTools() {
  return tools.map(({ name, title, description, inputSchema, annotations }) => ({ name, title, description, inputSchema, annotations }));
}

function rpcError(id, code, message) {
  return { jsonrpc: '2.0', id: id ?? null, error: { code, message } };
}

async function readBody(req) {
  const length = req.headers['content-length'];
  if (length !== undefined && (!/^\d+$/.test(length) || Number(length) > maxBytes)) return null;
  const chunks = []; let total = 0;
  for await (const part of req) {
    const chunk = Buffer.isBuffer(part) ? part : Buffer.from(part);
    total += chunk.length;
    if (total > maxBytes) return null;
    chunks.push(chunk);
  }
  if (length !== undefined && total !== Number(length)) return null;
  return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks, total)));
}

function outcome(result, action) {
  if (result?.status === 200) return { ok: true, data: result.data };
  const code = result?.status === 401 ? 'invalid_token' : result?.status === 403 ? 'permission_denied' : result?.status === 429 ? 'rate_limited' : result?.status === 409 ? 'limit_reached' : 'unavailable';
  return { ok: false, code, status: result?.status ?? 503, error: result?.error ?? 'unavailable' };
}

function headerOrigin(req) {
  const proto = typeof req.headers['x-forwarded-proto'] === 'string' ? req.headers['x-forwarded-proto'].split(',')[0].trim() : 'https';
  const host = typeof req.headers.host === 'string' ? req.headers.host : '';
  return host ? `${proto}://${host}` : '';
}

function callerOf(req) {
  const forwarded = typeof req.headers['x-forwarded-for'] === 'string' ? req.headers['x-forwarded-for'].split(',')[0].trim() : '';
  const address = forwarded || (typeof req.headers['x-real-ip'] === 'string' ? req.headers['x-real-ip'] : '') || 'unknown';
  return createHash('sha256').update(address).digest();
}

export function makeMcpHandler({ dispatch = run, limit = async () => true, origin = (req) => process.env.SUPREME_MCP_ORIGIN || headerOrigin(req) } = {}) {
  return async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    const send = (status, data) => {
      res.statusCode = status;
      if (data === undefined) return res.end();
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.end(JSON.stringify(data));
    };
    if (req.method === 'GET' || req.method === 'DELETE') {
      // No server-initiated stream and no session to delete in this stateless server.
      res.setHeader('Allow', 'POST');
      return send(405, rpcError(null, -32000, 'This server accepts POST only.'));
    }
    if (req.method !== 'POST') {
      res.setHeader('Allow', 'POST');
      return send(405, rpcError(null, -32000, 'This server accepts POST only.'));
    }
    // A forged key still costs a database round trip, so the caller pays a small
    // budget before the key is looked at. Failures here deny rather than allow.
    let withinBudget = true;
    try { withinBudget = await limit(callerOf(req), 'mcp', 120); } catch { withinBudget = false; }
    if (!withinBudget) {
      res.setHeader('Retry-After', '60');
      return send(429, rpcError(null, -32000, 'Too many requests. Try again in a minute.'));
    }
    const match = typeof req.headers.authorization === 'string' && token.exec(req.headers.authorization);
    // Advertising the protected-resource metadata is what tells an MCP client
    // that it can sign in with OAuth instead of asking for a pasted key. Every
    // unusable key answers this way, so a client re-authenticates instead of
    // reporting a tool error forever.
    const unauthorized = (message) => {
      const base = origin(req);
      res.setHeader('WWW-Authenticate', base
        ? `Bearer realm="supreme", resource_metadata="${base}/.well-known/oauth-protected-resource"`
        : 'Bearer realm="supreme"');
      return send(401, rpcError(null, -32001, message));
    };
    if (!match) return unauthorized('Authentication required.');
    const verifier = createHash('sha256').update(match[1]).digest();
    let payload;
    try { payload = await readBody(req); } catch { return send(400, rpcError(null, -32700, 'Parse error.')); }
    if (!payload || typeof payload !== 'object' || Array.isArray(payload) || payload.jsonrpc !== '2.0' || typeof payload.method !== 'string') {
      return send(400, rpcError(null, -32600, 'Invalid request.'));
    }
    const id = payload.id ?? null;
    const isNotification = payload.id === undefined;
    const params = payload.params && typeof payload.params === 'object' && !Array.isArray(payload.params) ? payload.params : {};
    try {
      switch (payload.method) {
        case 'initialize': {
          const usable = outcome(await dispatch(verifier, { action: 'lists' }, {}), 'lists');
          if (!usable.ok && usable.code === 'invalid_token') return unauthorized('This connection was disconnected. Sign in again to reconnect.');
          return send(200, { jsonrpc: '2.0', id, result: {
            protocolVersion,
            capabilities: { tools: { listChanged: false } },
            serverInfo: { name: 'supreme', title: 'Supreme shopping list', version: '1.0.0' },
            instructions,
          } });
        }
        case 'notifications/initialized':
        case 'notifications/cancelled':
          return send(202);
        case 'ping':
          return send(200, { jsonrpc: '2.0', id, result: {} });
        case 'tools/list':
          return send(200, { jsonrpc: '2.0', id, result: { tools: publicTools() } });
        case 'tools/call': {
          const name = params.name;
          const args = params.arguments && typeof params.arguments === 'object' && !Array.isArray(params.arguments) ? params.arguments : {};
          const tool = typeof name === 'string' ? byName.get(name) : undefined;
          if (!tool) return send(200, rpcError(id, -32602, 'Unknown tool.'));
          const lists = outcome(await dispatch(verifier, { action: 'lists' }, {}), 'lists');
          if (!lists.ok) {
            if (lists.code === 'invalid_token') return unauthorized('This connection was disconnected. Sign in again to reconnect.');
            return send(200, { jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: `The key is not usable: ${lists.error}` }], isError: true } });
          }
          const listId = lists.data?.lists?.[0]?.id;
          if (!listId) return send(200, { jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: 'The key is not attached to a list.' }], isError: true } });
          const ctx = {
            read: async () => {
              const result = outcome(await dispatch(verifier, { action: 'read', id: listId }, {}), 'read');
              if (!result.ok) throw Object.assign(Error(result.error), { code: result.code, status: result.status });
              return result.data;
            },
            operations: async (operations) => {
              const result = outcome(await dispatch(verifier, { action: 'operations', id: listId }, { operations }), 'operations');
              if (!result.ok) throw Object.assign(Error(result.error), { code: result.code, status: result.status });
              return result.data;
            },
            import: async (value) => {
              const result = outcome(await dispatch(verifier, { action: 'import', id: listId }, value), 'import');
              if (!result.ok) throw Object.assign(Error(result.error), { code: result.code, status: result.status });
              return result.data;
            },
          };
          try {
            const data = await tool.call(ctx, args);
            return send(200, { jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: JSON.stringify(data) }] } });
          } catch (error) {
            const text = error?.code === 'rate_limited'
              ? 'A quick pause: too many requests in a short time. Try again in a minute.'
              : error?.code === 'permission_denied'
                ? 'This key does not allow that action. Ask the list owner for a key with edit permission.'
                : `The list could not complete that action (${error?.message || 'unavailable'}).`;
            return send(200, { jsonrpc: '2.0', id, result: { content: [{ type: 'text', text }], isError: true } });
          }
        }
        default:
          if (isNotification) return send(202);
          return send(200, rpcError(id, -32601, 'Method not found.'));
      }
    } catch {
      return send(500, rpcError(id, -32603, 'Internal error.'));
    }
  };
}

export default makeMcpHandler();
