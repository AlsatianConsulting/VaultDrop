import cors from 'cors';
import express from 'express';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { APP_ROOT, ensureDataDirs, isInitialSetupRequired, readConfig } from './config.js';
import { getRuntimeStatus } from './system.js';
import { registerUploadRoutes, getUploadSessionSummaries } from './upload-manager.js';
import { registerDownloadRoutes } from './download-manager.js';
import { registerAdminRoutes } from './admin-manager.js';

const app = express();
const port = Number(process.env.PORT ?? 8080);
const clientDistDir = path.join(APP_ROOT, 'client', 'dist');

// Restrict CORS to the AP address and local development origins.
// In production the frontend and API share the same origin (served via nginx),
// so cross-origin requests from unrelated sites are not expected or needed.
const AP_ADDRESS = process.env.VAULTDROP_AP_ADDRESS ?? '192.168.5.1';
app.use(
  cors({
    origin: [
      `http://${AP_ADDRESS}`,
      'http://localhost:5173',
      'http://127.0.0.1:5173',
    ],
  }),
);
app.use(express.json({ limit: '10mb' }));

app.get('/api/health', async (_request, response) => {
  response.json({
    ok: true,
    version: '0.1.0',
    status: await getRuntimeStatus(),
  });
});

app.get('/api/bootstrap', async (_request, response) => {
  const [config, status] = await Promise.all([readConfig(), getRuntimeStatus()]);

  response.json({
    config: {
      ap: {
        ssid: config.ap.ssid,
      },
    },
    status,
    security: {
      onboardingRequired: isInitialSetupRequired(config),
    },
    uploadSessions: await getUploadSessionSummaries(),
  });
});

registerUploadRoutes(app);
registerDownloadRoutes(app);
registerAdminRoutes(app);

app.use(express.static(clientDistDir));

app.get('/{*path}', (_request, response) => {
  try {
    response.type('html').send(readFileSync(path.join(clientDistDir, 'index.html'), 'utf8'));
  } catch {
      response.status(503).json({
        ok: false,
        message: `Client build not found. Run npm run build in ${APP_ROOT}.`,
      });
  }
});

await ensureDataDirs();

app.listen(port, '0.0.0.0', () => {
  console.log(`Appliance server listening on http://0.0.0.0:${port}`);
});
