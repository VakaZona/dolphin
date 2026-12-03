import { createServer } from 'node:http';
import { mkdirSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { Readable } from 'node:stream';
import { localDatabase } from './src/local-db.mjs';
import { assetFiles } from './src/assets.mjs';
import { handle } from './src/http.mjs';

const dbPath = resolve(process.env.DOLPHIN_DATABASE || '.data/game.sqlite');
mkdirSync(dirname(dbPath), { recursive: true });
const DB = localDatabase(dbPath);
const assets = Object.fromEntries(Object.entries(assetFiles).map(([route, asset]) => [
  route, { ...asset, body: () => readFileSync(new URL('./public/' + asset.file, import.meta.url)) },
]));
const handler = handle(assets);
const server = createServer(async (req, res) => {
  try {
    const chunks = [];
    let size = 0;
    for await (const chunk of req) {
      size += chunk.length;
      if (size > 8192) {
        res.writeHead(413).end();
        return;
      }
      chunks.push(chunk);
    }
    const protocol = process.env.DOLPHIN_PROXY_HTTPS === '1' ? 'https' : 'http';
    const request = new Request(`${protocol}://${req.headers.host}${req.url}`, {
      method: req.method, headers: req.headers,
      body: req.method === 'GET' || req.method === 'HEAD' ? undefined : Buffer.concat(chunks),
    });
    const result = await handler(request, { DB }, req.socket.remoteAddress);
    res.writeHead(result.status, Object.fromEntries(result.headers));
    if (result.body) Readable.fromWeb(result.body).pipe(res);
    else res.end();
  } catch (error) {
    console.error(error);
    res.writeHead(500).end();
  }
});
server.listen(Number(process.env.PORT ?? 3000), process.env.HOST ?? '127.0.0.1', () => {
  const address = server.address();
  console.log(`Дельфинчики: http://${address.address}:${address.port}`);
});
