#!/usr/bin/env node
/**
 * L.I.F.E. launcher (used by run_life.bat, or `npm start` in this folder).
 *
 *  1. Checks the Node.js version.
 *  2. Installs server/dashboard dependencies only if they are missing.
 *  3. Rebuilds the dashboard only if its source is newer than the last build.
 *  4. Starts the server (it creates/migrates the database and the first admin itself).
 *  5. Waits until the server answers, then opens the browser.
 *
 * Options: --no-browser (or LIFE_NO_BROWSER=1), --rebuild (force a dashboard build),
 *          --emergency (run as the emergency server on a copy of the online data; see
 *          run_emergency.bat and the README section "Emergency server").
 * The port comes from PORT (default 3001); the emergency server also uses HTTPS_PORT (3443).
 */

import { spawn } from 'node:child_process';
import { existsSync, readdirSync, statSync } from 'node:fs';
import { networkInterfaces } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT) || 3001;
const URL_BASE = `http://localhost:${PORT}`;
const args = new Set(process.argv.slice(2));
const openBrowserAfterStart = !args.has('--no-browser') && process.env.LIFE_NO_BROWSER !== '1';
const EMERGENCY = args.has('--emergency');
const HTTPS_PORT = Number(process.env.HTTPS_PORT) || 3443;
const MIN_NODE_MAJOR = 20;
const HEALTH_TIMEOUT_MS = 30_000;

const log = (scope, message) => console.log(`[${scope}] ${message}`);

function run(command, commandArgs, cwd) {
  return new Promise((resolve, reject) => {
    // npm is a .cmd script on Windows, which needs a shell to run.
    const child = spawn(command, commandArgs, { cwd, stdio: 'inherit', shell: process.platform === 'win32' });
    child.on('error', reject);
    child.on('exit', code => (code === 0 ? resolve() : reject(new Error(`${command} ${commandArgs.join(' ')} failed (exit ${code})`))));
  });
}

async function ensureDependencies(folder, label) {
  if (existsSync(join(ROOT, folder, 'node_modules'))) return;
  log(label, 'Installing dependencies (first run only)...');
  await run('npm', ['install', '--no-audit', '--no-fund'], join(ROOT, folder));
}

/** Newest modification time of a file or of anything inside a folder. */
function newestMtime(path) {
  if (!existsSync(path)) return 0;
  const stats = statSync(path);
  if (!stats.isDirectory()) return stats.mtimeMs;
  let newest = stats.mtimeMs;
  for (const entry of readdirSync(path)) newest = Math.max(newest, newestMtime(join(path, entry)));
  return newest;
}

async function ensureDashboardBuild() {
  const dashboard = join(ROOT, 'dashboard');
  const builtIndex = join(dashboard, 'dist', 'index.html');
  const builtAt = existsSync(builtIndex) ? statSync(builtIndex).mtimeMs : 0;
  const sourceAt = Math.max(
    ...['src', 'public', 'offline', 'index.html', 'vite.config.ts', 'package.json', 'tsconfig.json'].map(name => newestMtime(join(dashboard, name))),
    // Shared with the server: the procedure checklist and the analytics demo use these files.
    newestMtime(join(ROOT, 'server', 'lib', 'procedure.js')),
    newestMtime(join(ROOT, 'server', 'lib', 'analytics.js')),
  );

  if (!args.has('--rebuild') && builtAt > 0 && builtAt >= sourceAt) {
    log('Dashboard', 'Build is up to date');
    return;
  }
  log('Dashboard', builtAt ? 'Source changed; rebuilding...' : 'Building (first run only)...');
  await run('npm', ['run', 'build'], dashboard);
}

async function health() {
  try {
    const response = await fetch(`${URL_BASE}/api/health`, { signal: AbortSignal.timeout(2000) });
    return response.ok ? await response.json().catch(() => ({})) : null;
  } catch {
    return null;
  }
}

async function isHealthy() {
  return (await health()) !== null;
}

/** This computer's addresses on the local network (Wi-Fi, cable or a phone hotspot). */
function lanAddresses() {
  return Object.values(networkInterfaces()).flat()
    .filter(net => net && net.family === 'IPv4' && !net.internal)
    .map(net => net.address);
}

/**
 * Emergency server: send unsent changes and refresh the copy when the online site answers,
 * then run on the copy, open to the network, never writing to the cloud storage.
 */
async function emergencyEnvironment() {
  log('Emergency', 'Emergency server: everyone signs in here with their usual account while the online site is down.');
  // Node itself, without a shell (its path may contain spaces, e.g. C:\Program Files).
  const code = await new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['emergency.js', 'prepare'], { cwd: join(ROOT, 'server'), stdio: 'inherit' });
    child.on('error', reject);
    child.on('exit', resolve);
  });
  if (code !== 0) throw new Error('The emergency server was not started (see the message above).');
  const dir = process.env.LIFE_EMERGENCY_DIR || join(ROOT, 'database', 'emergency');
  const env = {
    ...process.env,
    LIFE_EMERGENCY: '1',
    LIFE_EMERGENCY_DIR: dir,
    LIFE_DB_PATH: join(dir, 'working.db'),
    HOST: process.env.HOST || '0.0.0.0',
    LIFE_HTTPS_PORT: String(HTTPS_PORT),
    LIFE_TLS_KEY: join(dir, 'tls', 'key.pem'),
    LIFE_TLS_CERT: join(dir, 'tls', 'cert.pem'),
    TURSO_DATABASE_URL: '',
    TURSO_AUTH_TOKEN: '',
  };
  delete env.RENDER;
  delete env.LIFE_CLOUD;
  return env;
}

async function waitForHealth(server) {
  const deadline = Date.now() + HEALTH_TIMEOUT_MS;
  while (Date.now() < deadline) {
    if (server.exitCode !== null) return false;
    if (await isHealthy()) return true;
    await new Promise(resolve => setTimeout(resolve, 500));
  }
  return false;
}

function openBrowser(url) {
  const [command, commandArgs] =
    process.platform === 'win32' ? ['cmd', ['/c', 'start', '""', url]] :
    process.platform === 'darwin' ? ['open', [url]] :
    ['xdg-open', [url]];
  try {
    const child = spawn(command, commandArgs, { stdio: 'ignore', detached: true, windowsVerbatimArguments: process.platform === 'win32' });
    child.on('error', () => log('System', `Open ${url} in your browser.`));
    child.unref();
  } catch {
    log('System', `Open ${url} in your browser.`);
  }
}

async function main() {
  console.log('');
  console.log('  L.I.F.E. - Localized Intelligent First-aid Evaluator');
  console.log('');

  const major = Number(process.versions.node.split('.')[0]);
  if (major < MIN_NODE_MAJOR) {
    throw new Error(`Node.js ${MIN_NODE_MAJOR} or newer is required (found ${process.version}). Install the LTS version from https://nodejs.org/`);
  }
  log('System', `Node.js ${process.version}`);

  const running = await health();
  if (running && EMERGENCY && !running.emergency) {
    throw new Error(`The normal L.I.F.E. server is already running on port ${PORT}. Close its window first, then start the emergency server again.`);
  }
  if (running && !EMERGENCY && running.emergency) {
    throw new Error(`The emergency server is running on port ${PORT}. Close its window first, then start L.I.F.E. again.`);
  }
  if (running) {
    log('System', `L.I.F.E. is already running at ${URL_BASE}`);
    if (openBrowserAfterStart) openBrowser(URL_BASE);
    return;
  }

  await ensureDependencies('server', 'Server');
  await ensureDependencies('dashboard', 'Dashboard');
  await ensureDashboardBuild();
  const serverEnv = EMERGENCY ? await emergencyEnvironment() : process.env;

  log('Server', 'Starting...');
  const server = spawn(process.execPath, ['index.js'], { cwd: join(ROOT, 'server'), stdio: 'inherit', env: serverEnv });

  const stop = () => {
    if (server.exitCode === null) server.kill();
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);

  const exited = new Promise(resolve => server.on('exit', code => resolve(code)));

  if (await waitForHealth(server)) {
    console.log('');
    log('System', `Ready: ${URL_BASE}`);
    if (EMERGENCY) {
      log('Emergency', 'Other phones and computers on the same Wi-Fi or hotspot can open:');
      for (const address of lanAddresses()) {
        log('Emergency', `  https://${address}:${HTTPS_PORT}   (camera works; accept the security warning once)`);
      }
      log('Emergency', 'Changes are sent to the online site automatically as soon as it can be reached.');
    } else {
      log('System', 'First time? Sign in as "admin" with the initial password from the README; you will be asked to choose your own.');
    }
    log('System', 'Keep this window open while using L.I.F.E. Press Ctrl+C to stop.');
    console.log('');
    if (openBrowserAfterStart) openBrowser(URL_BASE);
  } else if (server.exitCode === null) {
    log('System', `The server did not respond within ${HEALTH_TIMEOUT_MS / 1000} s. Check the messages above, or open ${URL_BASE} manually.`);
  }

  const code = await exited;
  process.exitCode = code ?? 0;
}

main().catch(error => {
  console.error(`[System] ${error.message}`);
  process.exitCode = 1;
});
