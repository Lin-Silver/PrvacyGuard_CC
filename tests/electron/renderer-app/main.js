'use strict';
// Drives the privacy-guard settings page in a real Chromium renderer with the
// mock bridge from harness.html, checks interactions and saves a screenshot.
const fs = require('node:fs');
const path = require('node:path');
const { app, BrowserWindow, session } = require('electron');

const reportFile = path.join(__dirname, '..', 'renderer-report.json');
const screenshotFile = path.join(__dirname, '..', 'renderer.png');
app.setPath('userData', path.join(__dirname, 'userdata'));
app.commandLine.appendSwitch('disable-gpu');

const results = [];
function check(name, ok, detail) {
  results.push({ name, ok: !!ok, detail: detail === undefined ? '' : String(detail).slice(0, 600) });
}
function finish(code) {
  try { fs.writeFileSync(reportFile, JSON.stringify({ code, results }, null, 2)); } catch { /* ignore */ }
  app.exit(code);
}

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

app.whenReady().then(async () => {
  try {
    const win = new BrowserWindow({
      width: 900,
      height: 1400,
      show: false,
      webPreferences: { contextIsolation: false, nodeIntegration: false, backgroundThrottling: false },
    });
    const consoleErrors = [];
    win.webContents.on('console-message', (event, level, message) => {
      const text = String(message);
      if (level >= 2 && !text.includes('Electron Security Warning')) consoleErrors.push(text);
    });
    await win.loadFile(path.join(__dirname, 'harness.html'));
    await wait(500);
    const run = (code) => win.webContents.executeJavaScript(code, true);

    const initial = await run(`(() => {
      const errors = (window.__errors || []).slice();
      const buttons = [...document.querySelectorAll('button')].map((b) => b.textContent.trim());
      return {
        rendered: window.__rendered === true,
        errors,
        switches: document.querySelectorAll('[role="switch"]').length,
        checked: [...document.querySelectorAll('[role="switch"]')].map((s) => s.getAttribute('aria-checked')),
        buttons,
        rows: document.querySelectorAll('.pg-log details').length,
        nullText: [...document.querySelectorAll('.pg-log summary')].some((s) => s.textContent.includes('null')),
        rowNames: [...document.querySelectorAll('.llcc-row .llcc-name')].map((n) => n.textContent),
        hookTitles: [...document.querySelectorAll('.llcc-card span[title]')].map((s) => s.getAttribute('title')),
        title: document.querySelector('h3') ? document.querySelector('h3').textContent : '',
        statusPill: [...document.querySelectorAll('.llcc-card span')].map((s) => s.textContent)
          .find((t) => t === '全部遥测通道已拦截' || t === '仅部分遥测通道被拦截' || t === '遥测拦截已关闭') || '',
      };
    })()`);
    check('renderer rendered without errors', initial.rendered && initial.errors.length === 0, JSON.stringify(initial.errors));
    check('page title', initial.title === '隐私守卫', initial.title);
    check('13 switches all on', initial.switches === 13 && initial.checked.every((value) => value === 'true'), JSON.stringify(initial.checked));
    check('extended channel rows rendered', ['自动更新检查 (Updater)', '连接器图标 (Google Favicons)', '听写 / 语音转写 (Dictation)', 'OTLP 事件导出', 'Windows 系统代理探测', '网页界面产品分析', '本机信息伪装', 'Claude Code CLI 遥测', '伪装时区']
      .every((label) => initial.rowNames.includes(label)), JSON.stringify(initial.rowNames));
    check('global fetch hook chip present', initial.hookTitles.includes('global fetch: 已安装'), JSON.stringify(initial.hookTitles));
    check('node os hook chip present', initial.hookTitles.includes('node os: 已安装'), JSON.stringify(initial.hookTitles));
    check('timezone hook chip present', initial.hookTitles.includes('时区: 已安装'), JSON.stringify(initial.hookTitles));
    check('claude code hook chip present', initial.hookTitles.includes('Claude Code: 已安装'), JSON.stringify(initial.hookTitles));
    const timezoneInitial = await run(`(() => {
      const select = document.querySelector('select[data-pg-focus="timezone"]');
      return select ? {
        value: select.value,
        options: [...select.options].map((option) => option.value),
        label: select.getAttribute('aria-label'),
      } : null;
    })()`);
    check('timezone selector rendered with options',
      !!timezoneInitial && timezoneInitial.value === 'UTC'
        && timezoneInitial.options.includes('UTC') && timezoneInitial.options.includes('Asia/Tokyo')
        && timezoneInitial.label === '伪装时区',
      JSON.stringify(timezoneInitial));
    const timezoneChanged = await run(`(async () => {
      const select = document.querySelector('select[data-pg-focus="timezone"]');
      select.value = 'Asia/Tokyo';
      select.dispatchEvent(new Event('change', { bubbles: true }));
      await new Promise((r) => setTimeout(r, 200));
      const after = document.querySelector('select[data-pg-focus="timezone"]');
      return {
        calls: window.__calls.map((call) => call.slice(1).join(':')),
        value: after ? after.value : null,
        store: window.__state.settings.timezone,
        result: [...document.querySelectorAll('[role="status"]')].map((s) => s.textContent).join('|'),
      };
    })()`);
    check('timezone selector calls setTimezone and persists',
      timezoneChanged.calls.includes('setTimezone:Asia/Tokyo') && timezoneChanged.store === 'Asia/Tokyo'
        && timezoneChanged.value === 'Asia/Tokyo',
      JSON.stringify(timezoneChanged));
    check('timezone change shows confirmation', timezoneChanged.result.includes('伪装时区已更新'), timezoneChanged.result);
    const timezoneBack = await run(`(async () => {
      const select = document.querySelector('select[data-pg-focus="timezone"]');
      select.value = 'UTC';
      select.dispatchEvent(new Event('change', { bubbles: true }));
      await new Promise((r) => setTimeout(r, 200));
      const after = document.querySelector('select[data-pg-focus="timezone"]');
      return { value: after ? after.value : null, store: window.__state.settings.timezone };
    })()`);
    check('timezone selector can switch back', timezoneBack.store === 'UTC' && timezoneBack.value === 'UTC', JSON.stringify(timezoneBack));
    check('log rows rendered', initial.rows === 9, initial.rows);
    check('no stray null in rows', initial.nullText === false, initial.nullText);
    check('primary button present', initial.buttons.includes('一键永久拦截全部遥测'), JSON.stringify(initial.buttons));
    check('all-blocked status pill', initial.statusPill === '全部遥测通道已拦截', initial.statusPill);

    // Expand the blocked event logging row and check masked headers + body.
    const expanded = await run(`(() => {
      const rows = [...document.querySelectorAll('.pg-log details')];
      const target = rows.find((row) => row.textContent.includes('/api/event_logging/v2/batch'));
      if (!target) return { found: false };
      target.querySelector('summary').click();
      target.scrollIntoView({ block: 'start' });
      const text = target.textContent;
      return {
        found: true,
        open: target.open,
        masked: text.includes('authorization: Bearer •••'),
        body: text.includes('desktop_session_start'),
        hasNote: text.includes('blocked locally'),
        url: text.includes('https://claude.ai/api/event_logging/v2/batch'),
      };
    })()`);
    check('expanded row shows masked headers and body',
      expanded.found && expanded.open && expanded.masked && expanded.body && expanded.hasNote && expanded.url,
      JSON.stringify(expanded));
    const expandedNative = await run(`(() => {
      const rows = [...document.querySelectorAll('.pg-log details')];
      const target = rows.find((row) => row.textContent.includes('native://claude-native/readWindowsProxySetting'));
      if (!target) return { found: false };
      target.querySelector('summary').click();
      const text = target.textContent;
      return {
        found: true,
        source: text.includes('claude-native · 本机原生调用'),
        url: text.includes('native://claude-native/readWindowsProxySetting'),
        tag: text.includes('已拦截 · 系统代理'),
        noProxy: text.includes('已向 Claude 返回「未检测到任何代理」'),
        returnedLabel: text.includes('返回值'),
        returnedJson: text.includes('{"autoDetect":false,"pacAddress":false,"fixed":false}'),
      };
    })()`);
    check('native proxy row shows source, local kind and the spoofed no-proxy result',
      expandedNative.found && expandedNative.source && expandedNative.url && expandedNative.tag
        && expandedNative.noProxy && expandedNative.returnedLabel && expandedNative.returnedJson,
      JSON.stringify(expandedNative));
    const nativeCollapsed = await run(`(() => {
      const rows = [...document.querySelectorAll('.pg-log details')];
      const target = rows.find((row) => row.textContent.includes('native://claude-native/readWindowsProxySetting'));
      if (target && target.open) target.querySelector('summary').click();
      return true;
    })()`);
    await run(`(() => { window.scrollTo(0, 0); return window.scrollY; })()`);
    await wait(100);
    const shotExpanded = await win.webContents.capturePage();
    fs.writeFileSync(screenshotFile, shotExpanded.toPNG());
    const expandedDevice = await run(`(() => {
      const rows = [...document.querySelectorAll('.pg-log details')];
      const target = rows.find((row) => row.textContent.includes('native://node-os/cpus'));
      if (!target) return { found: false };
      target.querySelector('summary').click();
      const text = target.textContent;
      return {
        found: true,
        source: text.includes('node os · 本机原生调用'),
        url: text.includes('native://node-os/cpus'),
        tag: text.includes('已拦截 · 本机信息伪装'),
        returned: text.includes('Generic x64 Processor'),
      };
    })()`);
    check('node os row shows source, local kind and the spoofed CPU model',
      expandedDevice.found && expandedDevice.source && expandedDevice.url && expandedDevice.tag && expandedDevice.returned,
      JSON.stringify(expandedDevice));

    const expandedCli = await run(`(() => {
      const rows = [...document.querySelectorAll('.pg-log details')];
      const target = rows.find((row) => row.textContent.includes('cli://claude-code/env'));
      if (!target) return { found: false };
      target.querySelector('summary').click();
      const text = target.textContent;
      return {
        found: true,
        source: text.includes('Claude Code spawn · 本机原生调用'),
        tag: text.includes('已拦截 · Claude Code CLI'),
        body: text.includes('DISABLE_AUTOUPDATER'),
        note: text.includes('cli-spawn-host'),
      };
    })()`);
    check('claude code row shows source, kind, channel tag and injected env',
      expandedCli.found && expandedCli.source && expandedCli.tag && expandedCli.body && expandedCli.note, JSON.stringify(expandedCli));

    // RUM toggle off -> setChannel(rum,false), partial status.
    const toggled = await run(`(async () => {
      const switches = [...document.querySelectorAll('[role="switch"]')];
      switches[2].click();
      await new Promise((r) => setTimeout(r, 250));
      const calls = window.__calls.map((call) => call.slice(1).join(':'));
      const pill = [...document.querySelectorAll('.llcc-card span')].map((s) => s.textContent);
      return {
        calls,
        switchStates: [...document.querySelectorAll('[role="switch"]')].map((s) => s.getAttribute('aria-checked')),
        status: pill.find((t) => t.includes('遥测')) || '',
        store: window.__state.settings.channels.rum,
      };
    })()`);
    check('rum toggle calls setChannel and persists',
      toggled.calls.includes('setChannel:rum:false') && toggled.store === false,
      JSON.stringify(toggled.calls));
    check('rum toggle updates status to partial', toggled.status === '仅部分遥测通道被拦截', toggled.status);
    check('rum switch is off while others stay on', JSON.stringify(toggled.switchStates) === JSON.stringify(['true', 'true', 'false', 'true', 'true', 'true', 'true', 'true', 'true', 'true', 'true', 'true', 'true']), JSON.stringify(toggled.switchStates));

    // One-click permanent block -> blockAllNow, all switches on, result message.
    const blocked = await run(`(async () => {
      const button = [...document.querySelectorAll('button')].find((b) => b.textContent.trim() === '一键永久拦截全部遥测');
      button.click();
      await new Promise((r) => setTimeout(r, 250));
      return {
        calls: window.__calls.map((call) => call.slice(1).join(':')),
        states: [...document.querySelectorAll('[role="switch"]')].map((s) => s.getAttribute('aria-checked')),
        result: [...document.querySelectorAll('[role="status"]')].map((s) => s.textContent).join('|'),
        store: JSON.stringify(window.__state.settings),
        status: [...document.querySelectorAll('.llcc-card span')].map((s) => s.textContent).find((t) => t.includes('全部遥测')) || '',
      };
    })()`);
    const allChannels = { eventLogging: true, rum: true, crash: true, updater: true, favicons: true, dictation: true, otlp: true, systemProxy: true, analytics: true, deviceInfo: true, claudeCode: true };
    check('one-click block calls blockAllNow and saves all channels',
      blocked.calls.includes('blockAllNow') && blocked.store === JSON.stringify({ enabled: true, observe: true, channels: allChannels, timezone: 'UTC' }),
      blocked.calls.join(',') + ' / ' + blocked.store);
    check('one-click block flips every switch on', blocked.states.every((v) => v === 'true'), JSON.stringify(blocked.states));
    check('one-click block shows confirmation', blocked.result.includes('已拦截全部遥测通道并永久保存'), blocked.result);
    check('one-click block restores all-blocked status', blocked.status === '全部遥测通道已拦截', blocked.status);

    // Filter: blocked rows = 6, allowed rows = 2.
    const filteredBlocked = await run(`(async () => {
      const select = document.querySelector('select[data-pg-focus="log-filter"]');
      select.value = 'blocked';
      select.dispatchEvent(new Event('change', { bubbles: true }));
      await new Promise((r) => setTimeout(r, 50));
      return { rows: document.querySelectorAll('.pg-log details').length, value: document.querySelector('select[data-pg-focus="log-filter"]').value };
    })()`);
    check('filter blocked shows 7 rows', filteredBlocked.rows === 7 && filteredBlocked.value === 'blocked', JSON.stringify(filteredBlocked));
    const filteredAllowed = await run(`(async () => {
      const select = document.querySelector('select[data-pg-focus="log-filter"]');
      select.value = 'allowed';
      select.dispatchEvent(new Event('change', { bubbles: true }));
      await new Promise((r) => setTimeout(r, 50));
      return { rows: document.querySelectorAll('.pg-log details').length, value: document.querySelector('select[data-pg-focus="log-filter"]').value };
    })()`);
    check('filter allowed shows 2 rows', filteredAllowed.rows === 2 && filteredAllowed.value === 'allowed', JSON.stringify(filteredAllowed));

    // Clear log.
    const cleared = await run(`(async () => {
      const button = [...document.querySelectorAll('button')].find((b) => b.textContent.trim() === '清空日志');
      button.click();
      await new Promise((r) => setTimeout(r, 150));
      return {
        calls: window.__calls.map((call) => call.slice(1).join(':')),
        rows: document.querySelectorAll('.pg-log details').length,
        text: document.querySelector('.pg-log') ? document.querySelector('.pg-log').textContent : '',
      };
    })()`);
    check('clear log empties the list', cleared.calls.includes('clearLog') && cleared.rows === 0 && cleared.text.includes('暂无匹配的记录'), JSON.stringify(cleared));

    check('no console errors', consoleErrors.length === 0, consoleErrors.join(' | '));

    // English locale renders the same page.
    const winEn = new BrowserWindow({
      width: 900,
      height: 800,
      show: false,
      webPreferences: { contextIsolation: false, nodeIntegration: false, backgroundThrottling: false },
    });
    await winEn.loadFile(path.join(__dirname, 'harness.html'), { query: { lang: 'en' } });
    await wait(400);
    const english = await winEn.webContents.executeJavaScript(`(() => ({
      rendered: window.__rendered === true,
      errors: window.__errors || [],
      title: document.querySelector('h3') ? document.querySelector('h3').textContent : '',
      buttons: [...document.querySelectorAll('button')].map((b) => b.textContent.trim()),
      rows: document.querySelectorAll('.pg-log details').length,
    }))()`, true);
    check('english page renders', english.rendered && english.errors.length === 0 && english.title === 'Privacy Guard'
      && english.buttons.includes('Block all telemetry permanently') && english.rows === 9, JSON.stringify(english));
    winEn.destroy();

    finish(results.every((item) => item.ok) ? 0 : 1);
  } catch (err) {
    check('exception in renderer test', false, err && err.stack ? err.stack : String(err));
    finish(1);
  }
});
