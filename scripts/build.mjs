import { readFileSync, mkdirSync, writeFileSync, copyFileSync } from 'node:fs';
import { assetFiles } from '../src/assets.mjs';

const assets = Object.entries(assetFiles).map(([route, asset]) => {
  const data = readFileSync(new URL('../public/' + asset.file, import.meta.url), 'base64');
  return `${JSON.stringify(route)}: { type: ${JSON.stringify(asset.type)}, cache: ${JSON.stringify(asset.cache)},
    body: () => Uint8Array.from(atob(${JSON.stringify(data)}), c => c.charCodeAt(0)) }`;
}).join(',\n');
const routes = readFileSync('src/http.mjs', 'utf8')
  .replace("import { api } from './game.mjs';", '').replace('export function handle', 'function handle');
const duels = readFileSync('src/duels.mjs', 'utf8').replace(/^export /gm, '');
const reefEngine = readFileSync('public/reef-game.js', 'utf8').replace(/^export /gm, '');
const reefServer = readFileSync('src/reef.mjs', 'utf8').replace(/^import .*\n|^export /gm, '');
const game = readFileSync('src/game.mjs', 'utf8')
  .replace("import { duelQuery, duelView, playDuel } from './duels.mjs';", '')
  .replace("import { playReefForPlayer } from './reef.mjs';", '')
  .replace('export async function api', 'async function api');
const worker = `${duels}\n${reefEngine}\n${reefServer}\n${game}\n${routes}\nconst fetchAsset = handle({${assets}});
export default { fetch(request, env) { return fetchAsset(request, env, request.headers.get('cf-connecting-ip') || 'site'); } };\n`;

mkdirSync('dist/server', { recursive: true });
mkdirSync('dist/.openai', { recursive: true });
copyFileSync('.openai/hosting.json', 'dist/.openai/hosting.json');
writeFileSync('dist/server/index.js', worker);
