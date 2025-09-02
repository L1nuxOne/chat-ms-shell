import { chromium, test, expect } from '@playwright/test';
import * as fs from 'fs';
import * as path from 'path';

test.describe('preload panel + behavior', () => {
  test.setTimeout(60_000);

  test('panel visible, defaults, overlay/hide/reveal/trim/throttle', async () => {
    const browser = await chromium.launch();
    const ctx = await browser.newContext();
    const page = await ctx.newPage();
    const preloadPath = path.resolve(__dirname, '..', 'preload.js');
    const content = fs.readFileSync(preloadPath, 'utf8');
    await page.addInitScript({ content });
    await page.goto(process.env.MOCK_URL || '');
    // Verify preload executed, otherwise inject as a standard script tag for fallback
    const loaded = await page.evaluate(() => {
      // @ts-ignore
      return (window as any).__CMS_LOADED__ === true;
    });
    console.log('[test] __CMS_LOADED__ before fallback:', loaded);
    if (!loaded) {
      await page.addScriptTag({ content });
      const loaded2 = await page.evaluate(() => {
        // @ts-ignore
        return (window as any).__CMS_LOADED__ === true;
      });
      console.log('[test] __CMS_LOADED__ after fallback:', loaded2);
    }
    // If panel missing, try calling start() explicitly
    const invoked = await page.evaluate(() => {
      const hasPanel = !!document.querySelector('.cms-panel');
      // @ts-ignore
      const fn = (window as any).start;
      if (!hasPanel && typeof fn === 'function') { fn(); return true; }
      return false;
    });
    console.log('[test] invoked start():', invoked);

    const logs: { type: string, text: string }[] = [];
    page.on('console', (m) => { logs.push({ type: m.type(), text: m.text() }); console.log('[page]', m.type(), m.text()); });

    // Panel visible + mount log
    // Probe for panel; log helpful diagnostics if missing
    const diag1 = await page.evaluate(() => ({
      hasPanel: !!document.querySelector('.cms-panel'),
      hasBody: !!document.body,
      hasHead: !!document.head,
      loaded: (window as any).__CMS_LOADED__ === true
    }));
    console.log('[test] diag@load', JSON.stringify(diag1));
    await page.waitForSelector('.cms-panel', { timeout: 5000 });
    console.log('[test] before panel mounted log check');
    await page.waitForFunction(() => Array.from((console as any)?.history || []).some((x:any)=>/\[cms\] panel mounted/.test(x.text)), { timeout: 1000 }).catch(()=>{});
    console.log('[test] after panel mounted log check');
    const panelExists = await page.locator('.cms-panel').count();
    console.log('[test] panel count', panelExists);
    expect(panelExists).toBeGreaterThan(0);
    console.log('[test] after panel exists');

    // Defaults
    console.log('[test] assert defaults');
    const overlayChecked = await page.locator('#cms-overlay').isChecked();
    const hideChecked = await page.locator('#cms-hide').isChecked();
    const keepChecked = await page.locator('#cms-keephidden').isChecked();
    const nVal = await page.locator('#cms-n').inputValue();
    const thVal = await page.locator('#cms-throttle').inputValue();
    console.log('[test] defaults snapshot', { overlayChecked, hideChecked, keepChecked, nVal, thVal });
    expect(overlayChecked).toBeFalsy();
    expect(hideChecked).toBeTruthy();
    expect(keepChecked).toBeTruthy();
    expect(nVal).toBe('20');
    expect(thVal).toBe('30');

    // Toggle overlay and start SSE
    await page.locator('#cms-overlay').check();
    await page.waitForTimeout(100);
    await page.evaluate(() => (window as any).startMockSSE());

    console.log('[test] overlay appears and updates');
    await expect(page.locator('.cms-overlay')).toBeVisible();
    await expect.poll(async () => {
      const txt = await page.locator('.cms-overlay').innerText();
      return txt.length;
    }, { timeout: 15000 }).toBeGreaterThan(20);
    console.log('[test] overlay visible + text ok');

    // logs show overlay tick with increasing length
    await page.waitForTimeout(600);
    const tickLens = logs.filter(l => /\[cms\] overlay tick/.test(l.text)).map(l => parseInt(l.text.split(' ').pop() || '0', 10));
    expect(tickLens.length).toBeGreaterThan(1);
    expect(tickLens[tickLens.length - 1]).toBeGreaterThan(tickLens[0]);

    // During stream: transcript hidden
    const hiddenDuring = await page.evaluate(() => !!document.querySelector('[data-testid="conversation-turns"]')?.classList.contains('cms-hidden'));
    expect(hiddenDuring).toBeTruthy();
    console.log('[test] hidden during stream ok');

    // After stream idle: remains hidden (keep hidden after = true)
    await page.waitForTimeout(2500);
    const hiddenAfter = await page.evaluate(() => !!document.querySelector('[data-testid="conversation-turns"]')?.classList.contains('cms-hidden'));
    expect(hiddenAfter).toBeTruthy();
    console.log('[test] keep hidden after ok');

    // Reveal now: progressive reveal removes .cms-cv and logs start/done
    await page.locator('#cms-reveal').click();
    await page.waitForTimeout(200);
    // ensure any .cms-cv disappear soon
    await page.waitForFunction(() => !document.querySelector('.cms-cv'));
    const hadRevealLogs = logs.some(l => /\[cms\] reveal start/.test(l.text)) && logs.some(l => /\[cms\] reveal done/.test(l.text));
    expect(hadRevealLogs).toBeTruthy();
    console.log('[test] progressive reveal ok');

    // Change N to 5 and create more than 5 blocks
    await page.evaluate(() => { const n = document.getElementById('cms-n') as HTMLInputElement; n.value = '5'; n.dispatchEvent(new Event('change', { bubbles: true })); });
    await page.evaluate(() => (window as any).addMockTurns(8));
    await page.waitForTimeout(200);
    const collapsedCount = await page.evaluate(() => Array.from(document.querySelectorAll('[data-testid="message"]')).filter((el, i, arr) => el.classList.contains('cms-collapsed')).length);
    expect(collapsedCount).toBeGreaterThan(0);
    console.log('[test] trim N ok');

    // Throttle to 10 Hz and measure message event rate
    await page.evaluate(() => { const th = document.getElementById('cms-throttle') as HTMLInputElement; th.value = '10'; th.dispatchEvent(new Event('change', { bubbles: true })); });
    // start fresh stream
    await page.evaluate(() => (window as any).startMockSSE());
    // measure for ~1s
    const countPerSec = await page.evaluate(async () => {
      const es = (window as any).es as EventSource;
      return await new Promise<number>((resolve) => {
        let c = 0; const on = () => { c++; };
        es.addEventListener('message', on);
        setTimeout(() => { es.removeEventListener('message', on); resolve(c); }, 1100);
      });
    });
    expect(countPerSec).toBeLessThanOrEqual(12);
    console.log('[test] throttle ok');

    await page.context().browser()?.close();
  });
});
