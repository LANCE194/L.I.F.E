/**
 * L.I.F.E. Server Entry Point
 * Node.js + Express API, also serving the built React dashboard.
 */

import express from 'express';
import fs from 'fs';
import https from 'https';
import cors from 'cors';
import compression from 'compression';
import helmet from 'helmet';
import path from 'path';
import { fileURLToPath, pathToFileURL } from 'url';
import { initializeDatabase, closeDatabase, resolveDbPath, databaseIsNew, getDatabase } from './db.js';
import { startAutoBackups } from './lib/autoBackup.js';
import { cloudSyncConfig, createFileStore, createHttpTransport, createSnapshotStore, restoreFromCloud, startCloudSync } from './lib/cloudSync.js';
import { fileVaultStatus, reconcile as reconcileCloudFiles, startFileVault } from './lib/fileVault.js';
import { getJwtSecret } from './lib/secret.js';
import { removeOrphanFiles } from './lib/attachments.js';
import { closeAllStreams } from './lib/messageEvents.js';
import { startEmergencySync } from './lib/emergencyLink.js';

import authRoutes from './routes/auth.js';
import traineesRoutes from './routes/trainees.js';
import sessionsRoutes from './routes/sessions.js';
import liveRoutes from './routes/live.js';
import statsRoutes from './routes/stats.js';
import exportRoutes from './routes/export.js';
import settingsRoutes from './routes/settings.js';
import usersRoutes from './routes/users.js';
import healthRoutes from './routes/health.js';
import meRoutes from './routes/me.js';
import surveyRoutes from './routes/survey.js';
import auditRoutes from './routes/audit.js';
import announcementsRoutes from './routes/announcements.js';
import quizRoutes from './routes/quiz.js';
import assignmentsRoutes from './routes/assignments.js';
import messagesRoutes from './routes/messages.js';
import sectionsRoutes from './routes/sections.js';
import emergencyRoutes from './routes/emergency.js';
import { seedAdmin } from './seed_admin.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const PORT = Number(process.env.PORT) || 3001;
// Cloud hosting (Render sets RENDER=true): accept traffic from Render's proxy and trust its
// X-Forwarded-For header so each visitor's real address is used for the sign-in lockout.
export const CLOUD = Boolean(process.env.RENDER) || process.env.LIFE_CLOUD === '1';
// Local-only by default. Set HOST=0.0.0.0 to allow other devices on the network (not recommended
// on shared school Wi-Fi, because trainee records would be reachable).
const HOST = process.env.HOST || (CLOUD ? '0.0.0.0' : '127.0.0.1');
// Emergency server on the training laptop during an outage (start_life.js --emergency).
export const EMERGENCY = process.env.LIFE_EMERGENCY === '1';
// Optional second listener over HTTPS (the emergency server uses it so phones and other
// computers on the network can use the camera, which browsers allow only over HTTPS).
const HTTPS_PORT = Number(process.env.LIFE_HTTPS_PORT) || 0;
const DEV_ORIGINS = new Set(['http://localhost:5173', 'http://127.0.0.1:5173']);
const QUIET_PATHS = new Set(['/api/live', '/api/health']);
// Body-tracking models/runtime (~25 MB) and brand images: cached for a day instead of being
// re-checked on every page load. (Built JS/CSS in /assets has hashed names: cached for a year.)
const DAY_CACHED = [`${path.sep}mediapipe${path.sep}`, `${path.sep}brand${path.sep}`];

export function createApp() {
    const app = express();
    app.disable('x-powered-by');
    // Behind exactly one proxy in the cloud; never trust forwarded headers when running locally.
    app.set('trust proxy', CLOUD ? 1 : false);

    app.use(helmet({
        contentSecurityPolicy: {
            useDefaults: false,
            directives: {
                'default-src': ["'self'"],
                // MediaPipe compiles its WebAssembly model runtime in the page.
                'script-src': ["'self'", "'wasm-unsafe-eval'"],
                'style-src': ["'self'", "'unsafe-inline'"],
                'img-src': ["'self'", 'data:', 'blob:'],
                'media-src': ["'self'", 'blob:'],
                'connect-src': ["'self'"],
                'worker-src': ["'self'", 'blob:'],
                'font-src': ["'self'", 'data:'],
                'object-src': ["'none'"],
                'base-uri': ["'self'"],
                'form-action': ["'self'"],
                'frame-ancestors': ["'none'"],
            },
        },
        crossOriginEmbedderPolicy: false,
    }));

    // Same-origin requests need no CORS; only the Vite dev server is allowed cross-origin.
    app.use(cors({
        origin: (origin, callback) => callback(null, !origin || DEV_ORIGINS.has(origin)),
    }));

    // gzip/brotli for pages, scripts, styles, JSON and the tracking runtime (about 3-4x smaller
    // downloads, so pages open faster on a slow connection). The live message stream is not
    // compressed: it must reach the browser the moment each event is written.
    app.use(compression({
        filter: (req, res) => {
            if (String(res.getHeader('Content-Type') || '').startsWith('text/event-stream')) return false;
            if (String(req.headers.accept || '').includes('text/event-stream')) return false;
            return compression.filter(req, res);
        },
    }));

    app.use(express.json({ limit: '1mb' }));

    app.use((req, res, next) => {
        const start = Date.now();
        res.on('finish', () => {
            if (process.env.NODE_ENV === 'test') return;
            // The live status (every 2-2.5 s per open session/monitor) and health checks would flood
            // the log; console output is synchronous on Windows, so they are only logged on errors.
            // Full path (req.path is only the part after the router's mount point, e.g. "/login").
            const urlPath = req.originalUrl.split('?')[0];
            if (res.statusCode < 400 && QUIET_PATHS.has(urlPath)) return;
            console.log(`${req.method} ${urlPath} ${res.statusCode} ${Date.now() - start}ms`);
        });
        next();
    });

    app.use('/api/auth', authRoutes);
    app.use('/api/trainees', traineesRoutes);
    app.use('/api/sessions', sessionsRoutes);
    app.use('/api/live', liveRoutes);
    app.use('/api/stats', statsRoutes);
    app.use('/api/export', exportRoutes);
    app.use('/api/settings', settingsRoutes);
    app.use('/api/users', usersRoutes);
    app.use('/api/me', meRoutes);
    app.use('/api/survey', surveyRoutes);
    app.use('/api/audit', auditRoutes);
    app.use('/api/announcements', announcementsRoutes);
    app.use('/api/quiz', quizRoutes);
    app.use('/api/assignments', assignmentsRoutes);
    app.use('/api/messages', messagesRoutes);
    app.use('/api/sections', sectionsRoutes);
    app.use('/api/health', healthRoutes);
    app.use('/api/emergency', emergencyRoutes);

    // Opening API addresses in a browser: explain instead of a bare "Not found".
    app.get('/api', (req, res) => {
        res.json({ service: 'L.I.F.E. API', status: 'ok', hint: 'This is the data interface. Open the site address without /api to use L.I.F.E.' });
    });
    app.get('/api/auth/login', (req, res) => {
        res.status(405).json({ error: 'Sign in on the L.I.F.E. sign-in page; this address only accepts the form submission.' });
    });

    app.use('/api', (req, res) => {
        res.status(404).json({ error: 'Not found', hint: 'Open the site address without /api to use L.I.F.E.' });
    });

    // Built React app. Hashed assets can be cached; index.html must always be revalidated.
    const dashboardDist = path.join(__dirname, '..', 'dashboard', 'dist');
    app.use(express.static(dashboardDist, {
        index: false,
        setHeaders: (res, filePath) => {
            if (filePath.includes(`${path.sep}assets${path.sep}`)) {
                res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
            } else if (DAY_CACHED.some(part => filePath.includes(part))) {
                res.setHeader('Cache-Control', 'public, max-age=86400');
            }
        },
    }));

    app.get('*', (req, res) => {
        res.setHeader('Cache-Control', 'no-cache');
        res.sendFile(path.join(dashboardDist, 'index.html'), (err) => {
            if (err && !res.headersSent) {
                res.status(404).send('Dashboard not built. Run "npm run build" in the dashboard folder.');
            }
        });
    });

    // Validation errors and malformed JSON become 4xx (and a full disk 507); everything else is a logged 500.
    // eslint-disable-next-line no-unused-vars
    app.use((err, req, res, next) => {
        const status = Number(err.status || err.statusCode) || 500;
        // 507: not enough disk space for a message attachment; the message says how much is free.
        if ((status >= 400 && status < 500) || status === 507) {
            const message = err.type === 'entity.parse.failed'
                ? 'Request body is not valid JSON'
                : err.type === 'entity.too.large'
                    ? 'Request body is too large'
                    : err.message;
            return res.status(status).json({ error: message });
        }
        console.error('Server error:', err);
        res.status(500).json({ error: 'Internal server error' });
    });

    return app;
}

async function startServer() {
    let cloudSync = null;
    try {
        // Permanent online storage (Turso): bring back the saved data before opening the database.
        // The emergency server runs on a copy of the online data: it must never write to Turso.
        const cloud = EMERGENCY ? null : cloudSyncConfig();
        const cloudTransport = cloud ? createHttpTransport(cloud) : null;
        const cloudStore = cloudTransport ? createSnapshotStore(cloudTransport) : null;
        if (cloudStore) {
            const restored = await restoreFromCloud(resolveDbPath(), cloudStore);
            if (restored.status === 'restored') console.log(`Cloud storage: saved data restored from Turso (copy of ${restored.updatedAt}).`);
            else if (restored.status === 'empty') console.log('Cloud storage: Turso has no saved data yet; starting a new database.');
            else console.log('Cloud storage: using the database already on this machine.');
        }

        initializeDatabase();
        if (CLOUD && databaseIsNew && !cloudStore) {
            console.log('NOTE: a new, empty database was created. On hosting without a persistent disk (e.g. the');
            console.log('      Render free plan) this happens after every restart, redeploy or sleep: earlier trainees,');
            console.log('      accounts, sessions and changed passwords are gone, and the admin password is reset.');
            console.log('      To keep data for free, set TURSO_DATABASE_URL and TURSO_AUTH_TOKEN (docs/deploy-render.md).');
        }
        getJwtSecret();
        // The emergency server's copy already has every account; it must not change any of them.
        if (!EMERGENCY) seedAdmin();
        startAutoBackups(resolveDbPath());
        // Files left behind by deleted accounts or interrupted uploads: at start and every 6 hours.
        const sweepAttachments = () => {
            try {
                const removed = removeOrphanFiles();
                if (removed) console.log(`Attachments: removed ${removed} file(s) no message uses.`);
            } catch (err) {
                console.error('Attachments cleanup failed:', err.message || err);
            }
            if (fileVaultStatus()?.ready) reconcileCloudFiles().catch(err => console.error('Cloud storage: file check failed:', err.message));
        };
        sweepAttachments();
        setInterval(sweepAttachments, 6 * 60 * 60 * 1000).unref();
        if (EMERGENCY) startEmergencySync(getDatabase);
        if (cloudStore) {
            cloudSync = startCloudSync(getDatabase, cloudStore);
            await cloudSync.flush().catch(() => {}); // retried automatically in the background
            // Attached photos and files: kept in Turso too, brought back after a restart.
            void startFileVault(createFileStore(cloudTransport));
        }
    } catch (err) {
        console.error('Failed to start server:', err.message || err);
        process.exit(1);
    }

    const app = createApp();
    let secureServer = null;
    if (HTTPS_PORT && process.env.LIFE_TLS_KEY && process.env.LIFE_TLS_CERT) {
        secureServer = https.createServer({
            key: fs.readFileSync(process.env.LIFE_TLS_KEY),
            cert: fs.readFileSync(process.env.LIFE_TLS_CERT),
        }, app);
        secureServer.requestTimeout = 0;
        secureServer.on('error', err => console.error(`HTTPS on port ${HTTPS_PORT} is not available: ${err.message}`));
        secureServer.listen(HTTPS_PORT, HOST);
    }
    const server = app.listen(PORT, HOST, () => {
        const url = `http://localhost:${PORT}`;
        console.log('');
        console.log('  L.I.F.E. Server - Localized Intelligent First-aid Evaluator');
        console.log(`  Dashboard: ${url}`);
        console.log(`  API:       ${url}/api`);
        console.log(`  Listening on ${HOST}${HOST === '127.0.0.1' ? ' (this computer only)' : ''}`);
        console.log('');
    });

    // Message attachments have no size limit, so a large upload may take longer than Node's default
    // 5 minutes for a whole request; stalled uploads are stopped after 2 minutes without data instead.
    server.requestTimeout = 0;

    server.on('error', (err) => {
        if (err.code === 'EADDRINUSE') {
            console.error(`Port ${PORT} is already in use. Is L.I.F.E. already running?`);
        } else {
            console.error('Server error:', err);
        }
        closeDatabase();
        process.exit(1);
    });

    let stopping = false;
    const shutdown = async () => {
        if (stopping) return;
        stopping = true;
        console.log('\nShutting down...');
        closeAllStreams(); // open live-message connections would otherwise keep the server from closing
        server.close();
        secureServer?.close();
        if (cloudSync) {
            // Save the last changes before the machine goes away (Render allows about 30 s).
            cloudSync.stop();
            const saved = await Promise.race([
                cloudSync.flush().then(() => true, () => false),
                new Promise(resolve => setTimeout(() => resolve(false), 20_000)),
            ]);
            console.log(saved ? 'Cloud storage: final changes saved.' : 'Cloud storage: final save did not finish.');
            const waiting = fileVaultStatus()?.waiting;
            if (waiting) console.log(`Cloud storage: ${waiting} attached file(s) were still being saved online and may be lost.`);
        }
        closeDatabase();
        process.exit(0);
    };
    process.on('SIGINT', shutdown);
    process.on('SIGTERM', shutdown);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    void startServer();
}
