import { createReadStream, existsSync } from 'node:fs';
import { createServer } from 'node:http';
import { extname, join, normalize } from 'node:path';
import { admin, app } from '../src/index';
import { WORKSPACE } from './fake-atlassian';
import { store } from './shims/state';

const [root, port] = [process.argv[2]!, Number(process.argv[3])];
const TYPES: Record<string, string> = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' };
type Handler = (request: { call: { functionKey: string; payload: unknown }; context: object }, context: object) => Promise<unknown>;
const handlers: Record<string, Handler> = { app: app as unknown as Handler, admin: admin as unknown as Handler };

store.set('settings', { workspace: WORKSPACE, allowedRepos: [], aiEnabled: true, model: 'auto' });
store.set('secret:bitbucket-token', 'local-preview');

createServer(async (request, response) => {
  const path = new URL(request.url ?? '/', 'http://localhost').pathname;
  const call = /^\/invoke\/(app|admin)\/(\w+)$/.exec(path);
  if (call && request.method === 'POST') {
    let body = '';
    for await (const chunk of request) body += chunk;
    const reply = await handlers[call[1]!]!({ call: { functionKey: call[2]!, payload: JSON.parse(body || '{}') }, context: {} }, {});
    response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(reply));
    return;
  }
  const file = join(root, normalize(path === '/' ? '/index.html' : path));
  if (!file.startsWith(root) || !existsSync(file)) return void response.writeHead(404).end();
  response.writeHead(200, { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream' });
  createReadStream(file).pipe(response);
}).listen(port, '127.0.0.1', () => {
  console.log(`Ridian preview: http://localhost:${port}`);
  console.log('Uses the demo repositories and issues in demo/. The AI review only runs in the deployed app.');
});
