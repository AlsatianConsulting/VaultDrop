import { createWriteStream } from 'node:fs';
import { access, mkdir, open, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import type { Express, Request, Response } from 'express';
import multer from 'multer';
import { pipeline } from 'node:stream/promises';
import { z } from 'zod';
import { readConfig } from './config.js';
import { runCommand } from './command.js';

export interface UploadSessionSummary {
  id: string;
  containerName: string | null;
  containerPath: string | null;
  passwordHint: string;
  createdAt: string;
  state: 'open' | 'closed';
  stage: 'idle' | 'creating' | 'mounting' | 'importing' | 'cleaning' | 'closing' | 'error';
  mounted: boolean;
  sizeBytes: number | null;
  progressPercent: number;
  processedFiles: number;
  totalFiles: number;
  bytesProcessed: number;
  bytesTotal: number;
  currentFileName: string | null;
  lastError: string | null;
}

interface UploadSessionInternal extends UploadSessionSummary {
  password: string;
  mountPath: string;
  queue: Promise<void>;
}

const sessions = new Map<string, UploadSessionInternal>();
const reservedContainerNames = new Set<string>();
const MOUNT_ROOT = '/tmp/vaultdrop-mounts';
const VERACRYPT_TIMEOUT_MS = 5 * 60 * 1000;
const BLEACHBIT_TIMEOUT_MS = 2 * 60 * 1000;
let veracryptQueue: Promise<void> = Promise.resolve();

const createSessionSchema = z.object({
  password: z.string().min(1),
  passwordHint: z.string().max(512).default(''),
});

function pad(value: number) {
  return value.toString().padStart(2, '0');
}

function roundUpToMiB(bytes: number) {
  const mib = 1024 * 1024;
  return Math.ceil(bytes / mib) * mib;
}

export function formatContainerTimestamp(date = new Date()) {
  return [
    'Container',
    `${pad(date.getMonth() + 1)}-${pad(date.getDate())}-${date.getFullYear()}-${pad(date.getHours())}-${pad(date.getMinutes())}-${pad(date.getSeconds())}`,
  ].join('_');
}

function metadataPathFor(containerPath: string) {
  return `${containerPath}.json`;
}

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitForNextSecondTick() {
  const now = Date.now();
  const nextSecond = Math.ceil(now / 1000) * 1000 + 5;
  await sleep(Math.max(25, nextSecond - now));
}

async function reserveContainerTarget(containersDir: string) {
  while (true) {
    const containerName = `${formatContainerTimestamp()}.hc`;
    const containerPath = path.join(containersDir, containerName);

    if (reservedContainerNames.has(containerName)) {
      await waitForNextSecondTick();
      continue;
    }

    // Reserve before awaiting filesystem checks so concurrent calls
    // cannot claim the same timestamped name in the gap.
    reservedContainerNames.add(containerName);
    const exists = await access(containerPath)
      .then(() => true)
      .catch(() => false);

    if (exists) {
      reservedContainerNames.delete(containerName);
      await waitForNextSecondTick();
      continue;
    }

    return {
      containerName,
      containerPath,
      release() {
        reservedContainerNames.delete(containerName);
      },
    };
  }
}

function updateSessionProgress(
  session: UploadSessionInternal,
  updates: Partial<
    Pick<
      UploadSessionInternal,
      | 'stage'
      | 'progressPercent'
      | 'processedFiles'
      | 'totalFiles'
      | 'bytesProcessed'
      | 'bytesTotal'
      | 'currentFileName'
      | 'lastError'
    >
  >,
) {
  Object.assign(session, updates);
}

async function ensureRuntimeDirs() {
  await mkdir(MOUNT_ROOT, { recursive: true, mode: 0o700 });
}

async function ensureDependency(command: string, packageHint: string) {
  try {
    await runCommand('which', [command]);
  } catch {
    throw new Error(`${command} is not installed. Install ${packageHint} on the Raspberry Pi.`);
  }
}

async function mountSession(session: UploadSessionInternal) {
  if (session.mounted) {
    return;
  }

  if (!session.containerPath) {
    throw new Error('Container has not been created for this session yet.');
  }

  const { containerPath } = session;

  await mkdir(session.mountPath, { recursive: true });
  const uid = typeof process.getuid === 'function' ? process.getuid() : 1000;
  const gid = typeof process.getgid === 'function' ? process.getgid() : 1000;
  await enqueueVeracrypt(() =>
    runCommand(
      'sudo',
      [
        'veracrypt',
        '--text',
        '--non-interactive',
        '--password',
        session.password,
        '--fs-options',
        `uid=${uid},gid=${gid},fmask=0117,dmask=0007`,
        containerPath,
        session.mountPath,
      ],
      { timeoutMs: VERACRYPT_TIMEOUT_MS },
    ),
  );
  session.mounted = true;
  updateSessionProgress(session, {
    stage: 'mounting',
    progressPercent: Math.max(session.progressPercent, 45),
  });
}

async function dismountSession(session: UploadSessionInternal) {
  if (!session.mounted) {
    return;
  }

  await enqueueVeracrypt(() =>
    runCommand('sudo', ['veracrypt', '--text', '--non-interactive', '-d', session.mountPath], {
      timeoutMs: VERACRYPT_TIMEOUT_MS,
    }),
  );
  session.mounted = false;
}

async function createContainerIfNeeded(
  session: UploadSessionInternal,
  incomingBytes: number,
  requestedSizeBytes: number | undefined,
) {
  if (session.containerPath) {
    return;
  }

  const config = await readConfig();
  const filesystem = await import('node:fs/promises').then(({ statfs }) => statfs(config.storage.containersDir));
  const availableBytes = filesystem.bavail * filesystem.bsize;
  const minimumBytes = roundUpToMiB(incomingBytes + 128 * 1024 * 1024);
  const requestedAlignedBytes =
    typeof requestedSizeBytes === 'number' && Number.isFinite(requestedSizeBytes)
      ? roundUpToMiB(requestedSizeBytes)
      : 0;
  const chosenBytes = Math.max(requestedAlignedBytes, minimumBytes);

  if (chosenBytes > availableBytes) {
    throw new Error(`Not enough free space. Requested ${chosenBytes} bytes, available ${availableBytes} bytes.`);
  }

  const reservation = await reserveContainerTarget(config.storage.containersDir);
  const { containerName, containerPath } = reservation;
  const metadataPath = metadataPathFor(containerPath);

  await ensureDependency('veracrypt', 'veracrypt');
  updateSessionProgress(session, {
    stage: 'creating',
    progressPercent: 12,
  });
  try {
    await enqueueVeracrypt(() =>
      runCommand(
        'veracrypt',
        [
          '--text',
          '--create',
          containerPath,
          '--size',
          String(chosenBytes),
          '--password',
          session.password,
          '--hash',
          'sha-512',
          '--encryption',
          'AES',
          '--filesystem',
          'exfat',
          '--quick',
          '--non-interactive',
        ],
        { timeoutMs: VERACRYPT_TIMEOUT_MS },
      ),
    );

    await writeFile(
      metadataPath,
      JSON.stringify(
        {
          passwordHint: session.passwordHint,
          createdAt: session.createdAt,
          sizeBytes: chosenBytes,
          containerName,
        },
        null,
        2,
      ),
    );

    session.containerName = containerName;
    session.containerPath = containerPath;
    session.sizeBytes = chosenBytes;
    updateSessionProgress(session, {
      progressPercent: 35,
    });
  } catch (error) {
    reservation.release();
    await removePath(containerPath);
    await removePath(metadataPath);
    throw error;
  }
}

function sanitizeFileName(fileName: string) {
  const base = path.basename(fileName).replace(/[^\w.\-() ]+/g, '_');
  return base || `upload-${Date.now()}`;
}

async function streamIntoMountedContainer(
  session: UploadSessionInternal,
  fileStream: NodeJS.ReadableStream,
  originalName: string,
) {
  await mountSession(session);

  const targetBaseName = sanitizeFileName(originalName);
  let targetPath = path.join(session.mountPath, targetBaseName);
  let suffix = 1;
  let bytesWritten = 0;

  while (true) {
    let fileHandle: Awaited<ReturnType<typeof open>> | null = null;
    let writeStream: ReturnType<typeof createWriteStream> | null = null;
    try {
      fileHandle = await open(targetPath, 'wx', 0o600);
      writeStream = createWriteStream(targetPath, {
        fd: fileHandle.fd,
        autoClose: true,
      });

      fileStream.on('data', (chunk: Buffer | string) => {
        bytesWritten += Buffer.isBuffer(chunk) ? chunk.length : Buffer.byteLength(chunk);
      });

      await pipeline(fileStream, writeStream);
      await fileHandle.close().catch(() => undefined);
      return { targetPath, bytesWritten };
    } catch (error) {
      const code = typeof error === 'object' && error && 'code' in error ? (error as { code?: string }).code : null;
      if (code === 'EEXIST') {
        const parsed = path.parse(targetBaseName);
        targetPath = path.join(session.mountPath, `${parsed.name}-${suffix}${parsed.ext}`);
        suffix += 1;
        continue;
      }

      await removePath(targetPath);
      if (fileHandle) {
        await fileHandle.close().catch(() => undefined);
      }
      if (writeStream) {
        writeStream.destroy();
      }
      if (!(error instanceof Error)) {
        throw error;
      }
      throw error;
    }
  }
}

async function shredFile(filePath: string) {
  await ensureDependency('bleachbit', 'bleachbit');
  await runCommand('bleachbit', ['--shred', filePath], { timeoutMs: BLEACHBIT_TIMEOUT_MS });
}

async function removePath(filePath: string) {
  await rm(filePath, { force: true, recursive: true }).catch(() => undefined);
}

async function cleanupStagedFile(filePath: string) {
  try {
    await shredFile(filePath);
  } catch {
    await removePath(filePath);
  }
}

function enqueue<T>(session: UploadSessionInternal, action: () => Promise<T>) {
  const run = session.queue.then(action, action);
  session.queue = run.then(() => undefined, () => undefined);
  return run;
}

function enqueueVeracrypt<T>(action: () => Promise<T>) {
  const run = veracryptQueue.then(action, action);
  veracryptQueue = run.then(() => undefined, () => undefined);
  return run;
}

interface UploadRequestContext {
  session: UploadSessionInternal;
  initialized: boolean;
  incomingBytesEstimate: number;
  requestedSizeBytes?: number;
}

function getUploadContext(request: Request) {
  const req = request as Request & { __uploadContext?: UploadRequestContext };

  if (req.__uploadContext) {
    return req.__uploadContext;
  }

  const sessionId = Array.isArray(request.params.sessionId) ? request.params.sessionId[0] : request.params.sessionId;
  const session = sessions.get(sessionId);

  if (!session) {
    throw new Error('Upload session not found.');
  }

  if (session.state !== 'open') {
    throw new Error('Upload session is already closed.');
  }

  const requestedSizeRaw = request.body?.sizeOverrideBytes;
  const requestedSizeBytes =
    typeof requestedSizeRaw === 'string' && requestedSizeRaw.length ? Number(requestedSizeRaw) : undefined;
  const contentLengthRaw = request.header('content-length');
  const contentLength = contentLengthRaw ? Number(contentLengthRaw) : NaN;
  const incomingBytesEstimate = Number.isFinite(contentLength) && contentLength > 0 ? contentLength : 0;

  req.__uploadContext = {
    session,
    initialized: false,
    incomingBytesEstimate,
    requestedSizeBytes,
  };
  return req.__uploadContext;
}

function makeStreamingUploadMiddleware() {
  const storage: multer.StorageEngine = {
    _handleFile(request, file, callback) {
      let context: UploadRequestContext;
      try {
        context = getUploadContext(request);
      } catch (error) {
        callback(error instanceof Error ? error : new Error('Upload setup failed.'));
        return;
      }

      enqueue(context.session, async () => {
        if (!context.initialized) {
          updateSessionProgress(context.session, {
            stage: 'creating',
            totalFiles: 0,
            processedFiles: 0,
            bytesTotal: context.incomingBytesEstimate,
            bytesProcessed: 0,
            currentFileName: null,
            progressPercent: 5,
            lastError: null,
          });
          await createContainerIfNeeded(context.session, context.incomingBytesEstimate, context.requestedSizeBytes);
          context.initialized = true;
        }

        updateSessionProgress(context.session, {
          stage: 'importing',
          totalFiles: context.session.totalFiles + 1,
          currentFileName: file.originalname,
          progressPercent: Math.max(context.session.progressPercent, 45),
        });

        const { targetPath, bytesWritten } = await streamIntoMountedContainer(
          context.session,
          file.stream,
          file.originalname,
        );

        const nextBytesProcessed = context.session.bytesProcessed + bytesWritten;
        const nextProgress =
          context.session.bytesTotal > 0
            ? Math.min(97, 45 + Math.round((nextBytesProcessed / context.session.bytesTotal) * 52))
            : Math.min(97, context.session.progressPercent + 5);
        updateSessionProgress(context.session, {
          stage: 'importing',
          processedFiles: context.session.processedFiles + 1,
          bytesProcessed: nextBytesProcessed,
          progressPercent: Math.max(context.session.progressPercent, nextProgress),
          currentFileName: file.originalname,
        });

        return {
          destination: context.session.mountPath,
          filename: path.basename(targetPath),
          path: targetPath,
          size: bytesWritten,
        };
      })
        .then((info) => callback(null, info))
        .catch(async (error) => {
          await dismountSession(context.session).catch(() => undefined);
          updateSessionProgress(context.session, {
            stage: 'error',
            currentFileName: null,
            lastError: error instanceof Error ? error.message : 'Upload failed.',
          });
          callback(error instanceof Error ? error : new Error('Upload failed.'));
        });
    },
    _removeFile(_request, _file, callback) {
      callback(null);
    },
  };

  return multer({
    storage,
    limits: {
      files: 64,
      fileSize: 16 * 1024 * 1024 * 1024, // 16 GB per file
    },
  }).array('files');
}

export async function getUploadSessionSummaries() {
  return Array.from(sessions.values()).map<UploadSessionSummary>((session) => ({
    id: session.id,
    containerName: session.containerName,
    containerPath: session.containerPath,
    passwordHint: session.passwordHint,
    createdAt: session.createdAt,
    state: session.state,
    stage: session.stage,
    mounted: session.mounted,
    sizeBytes: session.sizeBytes,
    progressPercent: session.progressPercent,
    processedFiles: session.processedFiles,
    totalFiles: session.totalFiles,
    bytesProcessed: session.bytesProcessed,
    bytesTotal: session.bytesTotal,
    currentFileName: session.currentFileName,
    lastError: session.lastError,
  }));
}

export function getActiveUploadSessionCount() {
  return Array.from(sessions.values()).filter((session) => session.state === 'open').length;
}

export function registerUploadRoutes(app: Express) {
  const upload = makeStreamingUploadMiddleware();

  app.post('/api/upload/sessions', async (request, response) => {
    const parsed = createSessionSchema.safeParse(request.body);

    if (!parsed.success) {
      response.status(400).json({ ok: false, issues: parsed.error.issues });
      return;
    }

    await ensureRuntimeDirs();
    const id = randomUUID();
    const session: UploadSessionInternal = {
      id,
      containerName: null,
      containerPath: null,
      passwordHint: parsed.data.passwordHint,
      password: parsed.data.password,
      createdAt: new Date().toISOString(),
      state: 'open',
      stage: 'idle',
      mounted: false,
      sizeBytes: null,
      progressPercent: 0,
      processedFiles: 0,
      totalFiles: 0,
      bytesProcessed: 0,
      bytesTotal: 0,
      currentFileName: null,
      lastError: null,
      mountPath: path.join(MOUNT_ROOT, id),
      queue: Promise.resolve(),
    };

    sessions.set(id, session);
    response.status(201).json({ ok: true, session: await getSessionPayload(id) });
  });

  app.get('/api/upload/sessions/:sessionId', async (request, response) => {
    const sessionId = Array.isArray(request.params.sessionId) ? request.params.sessionId[0] : request.params.sessionId;
    const session = sessions.get(sessionId);

    if (!session) {
      response.status(404).json({ ok: false, message: 'Upload session not found.' });
      return;
    }

    response.json({ ok: true, session: await getSessionPayload(session.id) });
  });

  app.post('/api/upload/sessions/:sessionId/files', (request: Request, response: Response) => {
    upload(request, response, async (error) => {
      const sessionId = Array.isArray(request.params.sessionId) ? request.params.sessionId[0] : request.params.sessionId;
      const session = sessions.get(sessionId);

      if (!session) {
        response.status(404).json({ ok: false, message: 'Upload session not found.' });
        return;
      }

      if (error) {
        response.status(500).json({
          ok: false,
          message: error instanceof Error ? error.message : 'Upload failed.',
        });
        return;
      }

      const files = (request.files as Express.Multer.File[] | undefined) ?? [];
      if (!files.length) {
        response.status(400).json({ ok: false, message: 'No files were provided.' });
        return;
      }

      updateSessionProgress(session, {
        stage: 'idle',
        currentFileName: null,
        progressPercent: 100,
      });

      response.json({
        ok: true,
        session: await getSessionPayload(session.id),
      });
    });
  });

  app.post('/api/upload/sessions/:sessionId/close', async (request, response) => {
    const sessionId = Array.isArray(request.params.sessionId) ? request.params.sessionId[0] : request.params.sessionId;
    const session = sessions.get(sessionId);

    if (!session) {
      response.status(404).json({ ok: false, message: 'Upload session not found.' });
      return;
    }

    try {
      await enqueue(session, async () => {
        updateSessionProgress(session, {
          stage: 'closing',
          currentFileName: null,
          progressPercent: 100,
        });
        await dismountSession(session);
        session.state = 'closed';
        updateSessionProgress(session, {
          stage: 'idle',
        });
      });

      response.json({ ok: true, session: await getSessionPayload(session.id) });
    } catch (error) {
      response.status(500).json({
        ok: false,
        message: error instanceof Error ? error.message : 'Failed to close upload session.',
      });
    }
  });
}

async function getSessionPayload(sessionId: string) {
  const session = sessions.get(sessionId);

  if (!session) {
    throw new Error('Upload session not found.');
  }

  return {
    id: session.id,
    containerName: session.containerName,
    containerPath: session.containerPath,
    passwordHint: session.passwordHint,
    createdAt: session.createdAt,
    state: session.state,
    stage: session.stage,
    mounted: session.mounted,
    sizeBytes: session.sizeBytes,
    progressPercent: session.progressPercent,
    processedFiles: session.processedFiles,
    totalFiles: session.totalFiles,
    bytesProcessed: session.bytesProcessed,
    bytesTotal: session.bytesTotal,
    currentFileName: session.currentFileName,
    lastError: session.lastError,
  };
}

export async function secureDeleteContainer(containerPath: string) {
  await cleanupStagedFile(containerPath);
  await removePath(metadataPathFor(containerPath));
}

export async function moveContainer(containerPath: string, destinationDir: string) {
  await mkdir(destinationDir, { recursive: true });
  await rename(containerPath, path.join(destinationDir, path.basename(containerPath)));
}

await ensureRuntimeDirs();
