import test from 'node:test';
import assert from 'node:assert/strict';
import { join, resolve } from 'node:path';
import { createServer } from 'vite';
import react from '@vitejs/plugin-react';

test('store-local exposes recording only and keeps prior caption preferences and drafts untouched', async t => {
  const { chromium } = await import('playwright');
  const output = resolve('../.tmp/local-lan/recording');
  const server = await createServer({ configFile: false, mode: 'store-local', plugins: [react()],
    cacheDir: join(output, 'vite'), logLevel: 'error',
    optimizeDeps: { noDiscovery: true, include: ['react', 'react-dom/client', '@phosphor-icons/react'] },
    server: { host: '127.0.0.1', port: 0, hmr: false, watch: null, fs: { allow: [process.cwd(), output] } } });
  t.after(async () => { server.httpServer?.closeAllConnections(); await server.close(); });
  await server.listen();
  const base = 'http://127.0.0.1:' + server.httpServer.address().port;
  const browser = await chromium.launch({ headless: true, channel: process.env.BC_TEST_BROWSER || 'msedge',
    args: ['--mute-audio'] });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1400, height: 1050 } });
  page.setDefaultTimeout(6000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/*', request => {
    const url = request.request().url();
    if (url.startsWith(base + '/')) return request.continue();
    errors.push('external request');
    return request.abort();
  });
  const button = name => page.getByRole('button', { name, exact: true });
  const consent = page.getByRole('checkbox', { name: /녹음 동의/ });
  const devices = page.getByRole('combobox', { name: '마이크 입력' });
  const noCaptions = async () => {
    assert.doesNotMatch(await page.locator('body').innerText(), /자막|화자|관리케이스|AI 보조|첫 표시/);
    assert.equal(await page.getByRole('region', { name: '상담 자막' }).count(), 0);
  };

  const html = await server.transformIndexHtml('/recording-test.html',
    '<html><head></head><body><div id="root"></div><script type="module" src="/tests/local-lan-recording-fixture.jsx"></script></body></html>');
  await page.route(base + '/recording-test.html', route => route.fulfill({ contentType: 'text/html', body: html }));
  await page.goto(base + '/recording-test.html');
  const setting = page.getByRole('checkbox', { name: '상담 녹음', exact: true });
  await setting.waitFor();
  assert.equal(await page.locator('.consultation-settings input').count(), 1);
  await button('상담 녹음').click();
  await devices.waitFor();
  await setting.uncheck();
  await page.getByText(/녹음을 껐습니다/).waitFor();
  assert.equal(await devices.count(), 0);
  assert.deepEqual(await page.evaluate(() => recordingCheck.loads), [undefined, 'macros']);
  assert.deepEqual(await page.evaluate(() => recordingCheck.writes), []);
  assert.ok(await page.evaluate(() => localStorage.getItem(recordingCheck.key) === recordingCheck.previous));
  await noCaptions();
  await setting.check();
  await consent.waitFor();
  assert.ok(await button('녹음 시작').isDisabled());
  assert.equal(await page.evaluate(() => recordingCheck.calls.some(request => request.action === 'open')), false);
  await consent.check();
  await button('녹음 시작').click();
  await button('일시정지').click();
  await button('녹음 재개').click();
  await button('일시정지').waitFor();
  await button('종료').click();
  await page.getByText('녹음 종료 · PC에 원음 보관됨').waitFor();
  const pcCalls = await page.evaluate(() => recordingCheck.calls.filter(request => !['ready', 'devices', 'read', 'heartbeat'].includes(request.action)));
  assert.deepEqual(pcCalls.map(({ action, id }) => [action, id]), [
    ['open', undefined], ['claim', 'original'], ['frame', 'original'], ['pause', 'original'], ['release', 'original'],
    ['resume', 'original'], ['claim', 'resumed'], ['frame', 'resumed'], ['release', 'resumed'],
  ]);
  assert.deepEqual(pcCalls[0], {
    action: 'open', customerId: 'synthetic-customer', visitId: 'synthetic-visit', targetDeviceId: 'pc',
    transcriptionEnabled: false, consentConfirmed: true,
  });
  await noCaptions();

  const open = async () => {
    await page.goto(base + '/tests/fixtures/live-caption-feature-settings.html?recover');
    await page.getByText('이 PC에 원음만 보관합니다.').waitFor();
    await devices.waitFor();
    assert.ok(await button('녹음 시작').isDisabled());
    await noCaptions();
  };
  const requests = () => page.evaluate(() => panelCheck.calls);
  const confirmSaved = async () => {
    await page.getByText('녹음 종료 · PC에 원음 보관됨').waitFor();
    await noCaptions();
    assert.deepEqual(await page.evaluate(() => [panelCheck.reviews, panelCheck.source, panelCheck.drafts]), [[], null, []]);
    for (const request of await requests()) {
      if (['ready', 'open', 'open-tablet'].includes(request.action)) assert.equal(request.transcriptionEnabled, false);
      else assert.ok(['devices', 'tablet-status', 'claim', 'release', 'read', 'pause', 'resume', 'end'].includes(request.action));
    }
  };
  await open();
  await consent.check();
  await button('녹음 시작').click();
  await page.waitForFunction(() => panelCheck.mics === 1);
  await button('종료').click();
  await confirmSaved();
  assert.equal(await page.evaluate(() => panelCheck.microphoneClosed), 1);

  await open();
  await consent.check();
  await devices.selectOption('tab');
  await page.getByText('태블릿 마이크 준비됨').waitFor();
  assert.ok(!await consent.isChecked());
  await consent.check();
  await button('녹음 시작').click();
  await button('일시정지').click();
  await button('녹음 재개').click();
  await button('일시정지').waitFor();
  await button('종료').click();
  await confirmSaved();
  assert.deepEqual((await requests()).find(request => request.action === 'open-tablet'), {
    action: 'open-tablet', customerId: 'customer', visitId: 'visit', targetDeviceId: 'tab',
    transcriptionEnabled: false, consentConfirmed: true, receiptId: 'receipt',
  });
  // Exercise the actual chart and employee settings, including reloading on login.
  const preferred = page.getByRole('combobox', { name: '기본 마이크' });
  async function chooseTablet(count) {
    await page.evaluate(n => {
      recordingCheck.tablets = Array.from({length:n}, (_, i) => ({ kind:'tablet', id:'t'+i, label:'Tab '+i }));
      recordingCheck.tabletState = 'permission';
    }, count);
    await button('마이크 다시 찾기').click();
    await page.waitForFunction(n => document.querySelectorAll('.live-caption-controls option[value^="t"]').length === n, count);
  }
  await page.goto(base + '/recording-test.html');
  await button('상담 녹음').click();
  await devices.waitFor();
  assert.equal(await preferred.inputValue(), 'auto');
  await chooseTablet(1);
  assert.equal(await devices.inputValue(), 't0');
  await page.getByText(/태블릿 설정 → 애플리케이션/).waitFor();
  assert.ok(await button('녹음 시작').isDisabled());
  await page.evaluate(() => { recordingCheck.tabletState = 'ready'; });
  await page.getByText('태블릿 마이크 준비됨').waitFor();
  await consent.check();
  assert.ok(await button('녹음 시작').isEnabled());
  await page.evaluate(() => { recordingCheck.tabletState = 'different-survey'; });
  await page.getByText(/태블릿이 다른 설문/).waitFor();
  assert.ok(!await consent.isChecked() && await button('녹음 시작').isDisabled());
  await chooseTablet(2);
  assert.equal(await devices.inputValue(), '');
  assert.ok(await button('녹음 시작').isDisabled());
  await preferred.selectOption('pc');
  await page.waitForFunction(() => document.querySelector('.live-caption-controls select')?.value==='pc');
  await preferred.selectOption('tablet');
  await page.reload();
  await button('상담 녹음').click();
  await devices.waitFor();
  assert.equal(await preferred.inputValue(), 'tablet');
  assert.equal(await devices.inputValue(), '');
  assert.ok(await button('녹음 시작').isDisabled());
  await chooseTablet(1);
  await page.getByText(/태블릿 설정 → 애플리케이션/).waitFor();
  assert.equal(await devices.inputValue(), 't0');
  assert.ok(await page.evaluate(() => recordingCheck.calls.every(r => ['devices','ready','tablet-status'].includes(r.action))));
  assert.deepEqual(errors, []);
});
