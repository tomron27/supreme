# The agent REST API has moved

`/agent-api.md` used to describe a REST API for agents. That API is closed: every old path (`/api/v1/...`) answers `410 Gone` with a pointer to the MCP server. Agents work over the Model Context Protocol at `POST /api/mcp`.

- Full MCP reference: `/mcp.md`
- Connect page for a person: `/agent.html`
- Endpoint: `POST https://<deployment>/api/mcp`

One key reaches one shopping list with one role. Editor can add, change, tick off and remove items; Reader can only look. A key never reaches accounts, other lists, members or keys.

## Call it with an existing key

The server is stateless: no handshake is needed, and every call carries the key.

```bash
KEY=sup_v1_…   # app → the list's share popup → Connected agents
curl -sS https://<deployment>/api/mcp \
  -H "authorization: Bearer $KEY" \
  -H 'content-type: application/json' \
  --data-binary '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"add_item","arguments":{"name":"אגוזי מלך","note":"300 גרם"}}}'
```

The result carries a JSON payload in `content[0].text`:

```json
{"jsonrpc":"2.0","id":1,"result":{"content":[{"type":"text","text":"{\"applied\":true,\"revision\":396,\"name\":\"אגוזי מלך\"}"}]}}
```

`initialize` and `tools/list` also work on the same address, for clients that insist on them.

## Tools

| Tool | What it does | Needs |
| --- | --- | --- |
| `read_shopping_list` | What to buy, with quantity, unit and note, plus recent purchases | Any key |
| `add_item` | Adds an item with optional `note`, `quantity`, `unit` | Editor |
| `edit_item` | Changes `name`, `note`, `quantity` or `unit`; send only what changes | Editor |
| `mark_bought` | Moves a bought item into the history | Editor |
| `remove_item` | Takes an item off the list | Editor |
| `import_items` | Adds several items, with a `dry_run` preview | Editor |

`unit` is `each` or `kg`. An item bought earlier comes back to the list when it is added again; one that is already on the list is refused, because it is there to edit. Anything a shopper needs to read exactly — a weight in grams, a brand, a variety — goes in `note`.

Before adding, read the list and the bought history and check for a similar name, so the same product does not appear twice.

## No key yet

- A client that speaks OAuth: call the endpoint without a key, read the `resource_metadata` URL from the `401` response, and follow the flow in `/mcp.md`.
- Anything else: open the list's share popup in the app, choose **Connect an agent**, and copy the address and key it shows.

Refusals come back as tool results with `isError: true` and a sentence to act on. `401` means the key is unusable, `403` means the key's role cannot do it, `429` means the per-caller budget (120 calls a minute) is spent.
