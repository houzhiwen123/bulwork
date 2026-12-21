import { createSnapshot, executionInput, requestInput } from "./keeper-simulation.mjs";
import { createReadStream, existsSync, statSync } from "node:fs";
import { createServer } from "node:http";
import { extname, join, normalize, resolve } from "node:path";
import { readInventoryCheckpoint, writeInventoryCheckpoint } from "./inventory-checkpoint.mjs";
import { keeperMarket, previewLocalQuote, readFrontendConfig, readHistorySnapshot, readRuntimeSnapshot } from "./runtime.mjs";

const root = new URL(".", import.meta.url).pathname;
const port = Number(process.env.PORT || 4173);
const mime = {
  ".css": "text/css; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml"
};

const defaultManifest = resolve(root, "../.keeper/anvil-e2e/deployment.json");
const inventoryCheckpointPath = resolve(
  root,
  process.env.FRONTEND_FIXED_TERM_CHECKPOINT || "../.keeper/frontend/fixed-term-inventory-checkpoint.json"
);
let pendingMarket, activeQuotes=0;
const snapshots=new Map();
async function prepare(meta,data,url) {
  const snapshot=await createSnapshot(meta,data,url);
  snapshots.set(meta.blockHash,{...snapshot,start:performance.now()});
  if(snapshots.size>4) snapshots.delete(snapshots.keys().next().value);
  return snapshot.meta;
}
let runtimeInventoryQueue = Promise.resolve();
const securityHeaders = {
  "content-security-policy": "default-src 'self'; connect-src 'self' wss://relay.walletconnect.org https://rpc.walletconnect.org https://verify.walletconnect.org https://verify.walletconnect.com; img-src 'self' data:; style-src 'self'; script-src 'self'; object-src 'none'; base-uri 'none'; form-action 'none'",
  "permissions-policy": "camera=(), geolocation=(), microphone=()",
  "referrer-policy": "no-referrer",
  "x-content-type-options": "nosniff",
  "x-frame-options": "DENY"
};

function sendJson(response, status, body) {
  response.writeHead(status, {
    ...securityHeaders,
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store"
  });
  response.end(JSON.stringify(body,(_,x)=>typeof x==="bigint"?String(x):x));
}

async function readJsonBody(request) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > 16_384) throw new Error("request body is too large");
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
}

function readRuntimeWithCheckpoint() {
  const task = runtimeInventoryQueue.then(async () => {
    const loaded = await readInventoryCheckpoint(inventoryCheckpointPath);
    return readRuntimeSnapshot({
      manifestPath: process.env.FRONTEND_DEPLOYMENT_MANIFEST || defaultManifest,
      rpcUrl: process.env.FRONTEND_RPC_URL,
      inventoryCheckpoint: loaded.checkpoint,
      inventoryCheckpointLoadStatus: loaded.status,
      persistInventoryCheckpoint: (checkpoint) => writeInventoryCheckpoint(inventoryCheckpointPath, checkpoint)
    });
  });
  runtimeInventoryQueue = task.then(() => undefined, () => undefined);
  return task;
}

createServer(async (request, response) => {
  const pathname = decodeURIComponent(new URL(request.url, `http://${request.headers.host}`).pathname);
  if (pathname === "/api/keeper-quote" || pathname === "/api/keeper-execution") {
    const execution=pathname==="/api/keeper-execution";
    if(request.method!=="POST") return sendJson(response,405,{error:"METHOD_NOT_ALLOWED"});
    if(!/^application\/json(?:;|$)/i.test(request.headers["content-type"]||"")) return sendJson(response,415,{error:"JSON_REQUIRED"});
    let body,input;
    try {
      body=await readJsonBody(request);
      if(execution) {
        if(!executionInput(body)) throw new Error("Invalid quote");
      } else input=requestInput(body);
    }
    catch {return sendJson(response,400,{error:"INVALID_INPUT"});}
    const current=snapshots.get(body.blockHash);
    if(!current || performance.now()-current.start>=45000) return sendJson(response,409,{error:"REFRESH_REQUIRED"});
    if(activeQuotes>=4) return sendJson(response,429,{error:"BUSY"});
    activeQuotes++;
    try {
      const result=execution?await current.execution(body):await current.quote(input,body.mode);
      if(performance.now()-current.start>=45000) return sendJson(response,409,{error:"REFRESH_REQUIRED"});
      return sendJson(response,200,result);
    } catch { return sendJson(response,503,{error:"QUOTE_UNAVAILABLE"}); }
    finally {activeQuotes--;}
  }
  if (pathname === "/api/keeper-market") {
    if (request.method!=="GET") return sendJson(response,405,{error:"METHOD_NOT_ALLOWED"});
    try {
      pendingMarket ??= keeperMarket({prepare,
        manifestPath:process.env.FRONTEND_DEPLOYMENT_MANIFEST || defaultManifest,
        rpcUrl:process.env.FRONTEND_RPC_URL
      }).finally(()=>{pendingMarket=null;});
      return sendJson(response,200,await pendingMarket);
    } catch {
      return sendJson(response,503,{error:"KEEPER_MARKET_UNAVAILABLE"});
    }
  }
  if (pathname === "/api/config") {
    if (request.method !== "GET") {
      sendJson(response, 405, { error: "METHOD_NOT_ALLOWED" });
      return;
    }
    try {
      sendJson(response, 200, await readFrontendConfig({
        manifestPath: process.env.FRONTEND_DEPLOYMENT_MANIFEST || defaultManifest,
        transactionMode: process.env.FRONTEND_TRANSACTION_MODE,
        walletConnectMode: process.env.FRONTEND_WALLETCONNECT_MODE,
        walletConnectProjectId: process.env.FRONTEND_WALLETCONNECT_PROJECT_ID
      }));
    } catch (error) {
      sendJson(response, 503, {
        connected: false,
        transactionMode: "preview",
        reason: "FRONTEND_CONFIG_FAILED",
        error: error instanceof Error ? error.message : String(error)
      });
    }
    return;
  }
  if (pathname === "/api/runtime") {
    if (request.method !== "GET") {
      sendJson(response, 405, { error: "METHOD_NOT_ALLOWED" });
      return;
    }
    try {
      const snapshot = await readRuntimeWithCheckpoint();
      sendJson(response, 200, snapshot);
    } catch (error) {
      sendJson(response, 503, {
        connected: false,
        classification: "LOCAL-CLEANROOM",
        reason: "RUNTIME_READ_FAILED",
        error: error instanceof Error ? error.message : String(error)
      });
    }
    return;
  }
  if (pathname === "/api/history") {
    if (request.method !== "GET") {
      sendJson(response, 405, { error: "METHOD_NOT_ALLOWED" });
      return;
    }
    try {
      sendJson(response, 200, await readHistorySnapshot({ historyPath: process.env.FRONTEND_HISTORY_FILE }));
    } catch (error) {
      sendJson(response, 503, {
        connected: false,
        classification: "LOCAL-CLEANROOM",
        reason: "HISTORY_READ_FAILED",
        error: error instanceof Error ? error.message : String(error)
      });
    }
    return;
  }
  if (pathname === "/api/quote") {
    if (request.method !== "POST") {
      sendJson(response, 405, { error: "METHOD_NOT_ALLOWED" });
      return;
    }
    try {
      const quote = await previewLocalQuote({
        manifestPath: process.env.FRONTEND_DEPLOYMENT_MANIFEST || defaultManifest,
        rpcUrl: process.env.FRONTEND_RPC_URL,
        request: await readJsonBody(request)
      });
      sendJson(response, 200, quote);
    } catch (error) {
      sendJson(response, 400, {
        classification: "LOCAL-CLEANROOM",
        error: error instanceof Error ? error.message : String(error)
      });
    }
    return;
  }
  const relative = normalize(pathname).replace(/^(\.\.(\/|\\|$))+/, "");
  let file = join(root, relative);

  if (!existsSync(file) || statSync(file).isDirectory()) file = join(root, "index.html");

  response.writeHead(200, {
    ...securityHeaders,
    "content-type": mime[extname(file)] || "application/octet-stream",
    "cache-control": "no-store"
  });
  createReadStream(file).pipe(response);
}).listen(port, "127.0.0.1", () => {
  console.log(`Clean-room research UI: http://127.0.0.1:${port}`);
});
