import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createArenaServer } from '../server.mjs';
import { prepareData } from '../desktop/storage.mjs';

test('desktop serves bundled assets and keeps editable bots and reports outside the app', async t => {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'tank-arena-'));
  t.after(() => fs.rm(home, { recursive: true, force: true }));
  const appDir = path.resolve(import.meta.dirname, '..');
  const data = await prepareData(appDir, home);
  const file = 'Step5.js';
  const code = 'export default { id: "edited" };';
  await fs.writeFile(path.join(data.botsDir, file), code);
  await prepareData(appDir, home);
  const server = createArenaServer({ ...data, localOnly: true });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const url = 'http://127.0.0.1:' + server.address().port;
  const bots = await (await fetch(url + '/api/bots')).json();
  assert.ok(bots.bots.length >= 10);
  assert.equal(await (await fetch(url + '/bots/' + file)).text(), code);
  for (const route of ['/', '/api/prompt', '/match-worker.js', '/engine.mjs', '/art/hull.png', '/music/mus01.mp3']) {
    const response = await fetch(url + route);
    assert.equal(response.status, 200, route);
    await response.arrayBuffer();
  }
  const save = origin => fetch(url + '/api/save-report', {
    method: 'POST',
    headers: { origin, 'Content-Type': 'application/json' },
    body: JSON.stringify({ markdown: '# result', filename: 'match.md' }),
  });
  assert.equal((await save('https://example.org')).status, 403);
  assert.equal((await save(url)).status, 200);
  assert.equal(await fs.readFile(path.join(data.reportsDir, 'match.md'), 'utf8'), '# result');
});
