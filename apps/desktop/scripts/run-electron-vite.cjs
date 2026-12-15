const { spawn } = require('node:child_process');
const path = require('node:path');

const mode = process.argv[2] || 'dev';
const env = { ...process.env };
// Electron-based IDEs (VS Code, Antigravity) may export ELECTRON_RUN_AS_NODE=1 to child shells,
// which breaks launching the Electron GUI runtime. Always clear it before starting electron-vite.
delete env.ELECTRON_RUN_AS_NODE;

const electronViteEntry = path.resolve(
  __dirname,
  '..',
  'node_modules',
  'electron-vite',
  'bin',
  'electron-vite.js',
);

const child = spawn(process.execPath, [electronViteEntry, mode, ...process.argv.slice(3)], {
  stdio: 'inherit',
  env,
  cwd: path.resolve(__dirname, '..'),
});

child.on('exit', (code, signal) => {
  if (signal) {
    process.kill(process.pid, signal);
    return;
  }
  process.exit(code ?? 0);
});
