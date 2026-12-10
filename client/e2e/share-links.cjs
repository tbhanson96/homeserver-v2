// Browser regression against the real built UI/backend. No API interception,
// traces, HARs, credentials, or capability URLs are written to test output.
const { chromium } = require('playwright');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');
const assert = require('node:assert/strict');
const content = 'Harmless browser share verification.\n';
const filename = 'harmless #%.txt';
let stage = 'setup';

async function fixture() {
  if (process.argv.includes('--production')) {
    const data = JSON.parse(execFileSync('podman', ['exec', 'homeserver', 'node', '-e', `
      const fs=require('fs'),path=require('path');
      const c=new(require('./server/config/config.service').ConfigService)().config;
      const d=fs.mkdtempSync(path.join(c.files.homeDir,'Documents','share-ui-check-'));
      fs.writeFileSync(path.join(d,${JSON.stringify(filename)}),${JSON.stringify(content)});
      process.stdout.write(JSON.stringify({username:c.auth.username,password:c.auth.password,directory:'Documents/'+path.basename(d)}));
    `], { encoding: 'utf8' }));
    return { ...data, origin: 'https://files.timbhanson.com', cleanup: async () => {
      execFileSync('podman', ['exec', 'homeserver', 'node', '-e', `
        const fs=require('fs'),path=require('path');const root=new(require('./server/config/config.service').ConfigService)().config.files.homeDir;
        fs.rmSync(path.join(root,${JSON.stringify(data.directory)}),{recursive:true,force:true});
      `]);
    } };
  }
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'share-browser-'));
  let app;
  try {
    const root = path.join(tmp, 'home'), disk = path.join(tmp, 'disk');
    fs.mkdirSync(root); fs.mkdirSync(disk);
    fs.symlinkSync(disk, path.join(root, 'Documents'));
    fs.mkdirSync(path.join(disk, 'fixture'));
    fs.writeFileSync(path.join(disk, 'fixture', filename), content);
    execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', path.join(tmp, 'key'), '-out', path.join(tmp, 'cert'), '-days', '1', '-subj', '/CN=localhost'], { stdio: 'ignore' });
    const username = 'browser-fixture', password = 'fixture-only-password';
    const configFile = path.join(tmp, 'config.json');
    fs.writeFileSync(configFile, JSON.stringify({
      app: { requireAuth: true, serveSwagger: false, clientDir: path.resolve(__dirname, '../dist'), configOverridePath: configFile },
      db: { path: ':memory:' }, auth: { username, password, jwtSecret: 'private-browser-fixture-only-key', sessionTimeout: '5m' },
      files: { homeDir: root, uploadDir: tmp, shareMounts: { Documents: disk } },
    }));
    process.env.APP_app_configOverridePath = configFile;
    const { NestFactory } = require('../../server/node_modules/@nestjs/core');
    const { AppModule } = require('../../server/dist/app.module');
    const { ConfigService } = require('../../server/dist/config/config.service');
    app = await NestFactory.create(AppModule, { logger: false, httpsOptions: { key: fs.readFileSync(path.join(tmp, 'key')), cert: fs.readFileSync(path.join(tmp, 'cert')) } });
    await app.listen(0, '127.0.0.1');
    const origin = 'https://127.0.0.1:' + app.getHttpServer().address().port;
    app.get(ConfigService).config.app.publicOrigin = origin;
    return { origin, username, password, directory: 'Documents/fixture', cleanup: async () => { await app.close(); fs.rmSync(tmp, { recursive: true, force: true }); } };
  } catch (error) { if (app) await app.close(); fs.rmSync(tmp, { recursive: true, force: true }); throw error; }
}

(async () => {
  const f = await fixture();
  let browser;
  const tokens = [];
  const errors = [];
  const started = new Date().toISOString();
  try {
    browser = await chromium.launch({ headless: true, args: process.argv.includes('--production') ? [] : ['--ignore-certificate-errors'] });
    const context = await browser.newContext({ ignoreHTTPSErrors: !process.argv.includes('--production'), permissions: ['clipboard-read', 'clipboard-write'] });
    const page = await context.newPage(); page.setDefaultTimeout(15000);
    page.on('pageerror', () => errors.push('pageerror'));
    // Do not print browser console URLs, cookie headers, or response bodies.
    stage = 'login in production Files UI';
    await page.goto(f.origin + '/home/files/' + f.directory);
    await page.getByRole('button', { name: 'Login', exact: true }).waitFor();
    await page.locator('input:not([type=password])').fill(f.username);
    await page.locator('input[type=password]').fill(f.password);
    await page.getByRole('button', { name: 'Login', exact: true }).click();
    const card = page.locator('.file-card').filter({ hasText: filename });
    await card.waitFor();
    console.log('PASS login and real Files listing through Documents storage alias');

    async function shareFromMenu(mode, label) {
      stage = mode + ' menu share creation and clipboard';
      const entry = page.locator(mode === 'cards' ? '.file-card' : '.file-row').filter({ hasText: filename });
      await entry.locator('button').click();
      const response = page.waitForResponse(r => new URL(r.url()).pathname === '/api/file-shares' && r.request().method() === 'POST');
      await page.getByRole('menuitem', { name: label, exact: true }).click();
      const r = await response;
      assert.equal(r.status(), 201, 'Files menu creation must succeed for storage aliases');
      const data = await r.json(); tokens.push(new URL(data.url).searchParams.get('token'));
      await page.locator('mat-snack-bar-container').filter({ hasText: 'Link copied. Expires' }).last().waitFor();
      assert.ok(await page.evaluate(url => navigator.clipboard.readText().then(text => text === url), data.url), 'clipboard must match API URL');
      assert.ok(new URL(data.url).origin === f.origin, 'share must use the configured origin');
      return data;
    }
    const share = await shareFromMenu('cards', 'Copy share link (24 hours)');
    assert.ok(Date.parse(share.expiresAt) - Date.now() > 86380000, 'default expiry must be 24h');
    console.log('PASS actual cards menu creates and copies a 24h link');

    const recipient = await browser.newContext({ ignoreHTTPSErrors: !process.argv.includes('--production'), acceptDownloads: true });
    assert.equal((await recipient.cookies()).length, 0);
    const rp = await recipient.newPage();
    stage = 'open copied link in fresh anonymous recipient browser';
    const downloading = rp.waitForEvent('download');
    await rp.goto(share.url).catch(e => { if (!/Download is starting|ERR_ABORTED/.test(e.message)) throw e; });
    const download = await downloading;
    assert.ok(await download.failure() === null, 'recipient download must complete');
    assert.ok(fs.readFileSync(await download.path(), 'utf8') === content, 'download bytes must match');
    assert.equal(download.suggestedFilename(), filename);
    console.log('PASS copied link opens as an anonymous browser download with exact filename and bytes');

    stage = 'list menu share';
    await page.locator('mat-button-toggle[value="list"] button').click();
    const week = await shareFromMenu('list', 'Copy share link (7 days)');
    assert.ok(Date.parse(week.expiresAt) - Date.now() > 604780000, 'week expiry must be seven days');
    console.log('PASS actual list menu creates and copies a 7-day link');

    stage = 'clipboard denial fallback';
    await page.evaluate(() => { navigator.clipboard.writeText = async () => { throw new DOMException('Denied', 'NotAllowedError'); }; });
    const row = page.locator('.file-row').filter({ hasText: filename });
    await row.locator('button').click();
    const fallback = page.waitForEvent('dialog').then(async dialog => {
      try {
        assert.ok(dialog.type() === 'prompt' && dialog.defaultValue().startsWith(f.origin + '/api/file-shares/download?token='), 'fallback must expose a selectable share URL');
        tokens.push(new URL(dialog.defaultValue()).searchParams.get('token'));
      } finally { await dialog.dismiss(); }
    });
    await Promise.all([fallback, page.getByRole('menuitem', { name: 'Copy share link (24 hours)', exact: true }).click()]);
    console.log('PASS denied clipboard offers a selectable link');

    stage = 'anonymous browser expiry, tampering and authentication checks';
    const bad = new URL(share.url); bad.searchParams.set('token', tokens[0].slice(0, -4) + 'AAAA');
    tokens.push(bad.searchParams.get('token'));
    const tampered = await rp.goto(bad.href); assert.equal(tampered.status(), 404);
    assert.ok((await rp.textContent('body')).includes('Share unavailable'));
    const shortResponse = await context.request.post(f.origin + '/api/file-shares', { data: { file: '/' + f.directory + '/' + filename, expiresIn: 1 } });
    assert.equal(shortResponse.status(), 201); const short = await shortResponse.json(); tokens.push(new URL(short.url).searchParams.get('token'));
    await new Promise(resolve => setTimeout(resolve, 1500));
    const expired = await rp.goto(short.url); assert.equal(expired.status(), 404);
    for (const endpoint of ['/api/auth', '/api/files/path?path=/', '/api/files/file?file=' + encodeURIComponent('/' + f.directory + '/' + filename), '/api/settings/update']) {
      const r = await rp.goto(f.origin + endpoint); assert.ok([401, 403].includes(r.status()), 'existing endpoint must deny anonymous access');
    }
    const creation = await recipient.request.post(f.origin + '/api/file-shares', { data: { file: '/' + f.directory + '/' + filename } });
    assert.equal(creation.status(), 401);
    const safe = await recipient.request.get(share.url);
    assert.equal(safe.status(), 200);
    assert.ok(safe.headers()['content-disposition'].startsWith('attachment;'));
    assert.equal(safe.headers()['content-type'], 'application/octet-stream');
    assert.ok(safe.headers()['cache-control'].includes('no-store'));
    assert.equal(safe.headers()['x-content-type-options'], 'nosniff');
    assert.equal(safe.headers()['referrer-policy'], 'no-referrer');
    assert.deepEqual(errors, []);
    console.log('PASS browser rejects tampered/expired links; creation and existing endpoints stay authenticated; safe download headers');
    if (process.argv.includes('--production')) {
      for (const container of ['nginx', 'homeserver']) {
        const logResult = spawnSync('podman', ['logs', '--since', started, container], { encoding: 'utf8' });
        assert.equal(logResult.status, 0);
        const logs = logResult.stdout + logResult.stderr;
        assert.ok(!tokens.some(token => logs.includes(token)), 'logs must not contain capability tokens');
      }
      console.log('PASS production proxy/application logs contain no verification tokens');
    }
    await recipient.close(); await context.close();
  } finally {
    if (browser) await browser.close();
    await f.cleanup();
    console.log('CLEANUP harmless browser fixtures removed');
  }
})().catch(error => { console.error('FAIL at ' + stage + ': ' + error.message.split('\n')[0].replace(/https?:\/\/[^\s]+/g, '[URL]') + ' (credentials and capability URLs withheld)'); process.exitCode = 1; });
