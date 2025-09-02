const { spawn } = require('child_process');
const path = require('path');
const { startMockServer } = require('./mock-server');

(async () => {
  const { server, port, close } = await startMockServer(0);
  const MOCK_URL = `http://127.0.0.1:${port}/mock.html`;
  console.log(`[tests] Mock server on ${MOCK_URL}`);

  // Ensure browsers are installed (for Chromium fallback in CI/Windows)
  await new Promise((resolveInstall) => {
    const install = spawn(process.platform === 'win32' ? 'npx.cmd' : 'npx', ['playwright', 'install', 'chromium'], { stdio: 'inherit', shell: true });
    install.on('exit', () => resolveInstall());
  });

  const env = { ...process.env, MOCK_URL, FORCE_COLOR: '1' };
  const cmd = process.platform === 'win32' ? 'npx.cmd' : 'npx';
  const args = ['playwright', 'test', '--project=electron'];

  const child = spawn(cmd, args, { stdio: 'inherit', env, shell: true });
  child.on('exit', async (code) => {
    await close();
    console.log(`[tests] Playwright exit code: ${code}`);
    process.exit(code || 0);
  });
})();
