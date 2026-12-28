import { makeMcpHandler } from '../server/supreme-mcp.mjs';
import { limitCaller } from '../server/supreme-agent-api.mjs';

// The per-caller budget lives in the database, so every instance counts together.
export default makeMcpHandler({ limit: limitCaller });
