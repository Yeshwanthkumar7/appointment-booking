import type http from 'node:http';
import { createApp } from '../app.js';
import { env } from '../config/env.js';
import { closeEmailQueue } from './email-queue.js';
import { recoverDueReminders, startEmailWorker, type EmailWorkerHandle } from './email-worker.js';
import { prisma } from './prisma.js';
import { redis } from './redis.js';

export interface StartApiRuntimeOptions {
  port?: number;
  runWorker?: boolean;
  disconnectOnShutdown?: boolean;
}

export interface ApiRuntime {
  server: http.Server;
  workerHandle: EmailWorkerHandle | null;
  shutdown: (signal: string) => Promise<void>;
}

/**
 * Starts the Express HTTP server and, when runWorker is true, runs the BullMQ
 * email worker inside the same process with coordinated graceful shutdown.
 */
export async function startApiRuntime(options: StartApiRuntimeOptions = {}): Promise<ApiRuntime> {
  const port = options.port ?? env.PORT;
  const runWorker = options.runWorker ?? env.RUN_WORKER;
  const app = createApp();

  const server = await new Promise<http.Server>((resolve, reject) => {
    const instance = app.listen(port, () => {
      resolve(instance);
    });
    instance.once('error', reject);
  });

  if (env.NODE_ENV !== 'test') {
    const addr = server.address();
    const boundPort = typeof addr === 'object' && addr ? addr.port : port;
    console.log(`API listening on http://localhost:${boundPort} (${env.NODE_ENV})`);
  }

  let workerHandle: EmailWorkerHandle | null = null;
  if (runWorker) {
    if (env.NODE_ENV !== 'test') {
      console.log('[BOOKFLOW WORKER] Embedded worker enabled (RUN_WORKER=true).');
    }
    workerHandle = startEmailWorker({ runRecoveryInterval: true });
    void recoverDueReminders().catch((err) => {
      if (env.NODE_ENV !== 'test') {
        console.error('[BOOKFLOW WORKER] Initial recovery sweep error:', err);
      }
    });
  }

  let shutdownPromise: Promise<void> | null = null;

  const shutdown = (signal: string): Promise<void> => {
    if (shutdownPromise) {
      return shutdownPromise;
    }

    shutdownPromise = (async () => {
      if (env.NODE_ENV !== 'test') {
        console.log(`Received ${signal}, shutting down gracefully...`);
      }

      if (server.listening) {
        await new Promise<void>((resolve) => {
          server.close(() => resolve());
          server.closeIdleConnections?.();
        });
      }

      if (workerHandle) {
        await workerHandle.close().catch(() => undefined);
      }

      if (options.disconnectOnShutdown !== false) {
        await closeEmailQueue();
        await prisma.$disconnect();

        if (redis.status !== 'end') {
          await redis.quit().catch(() => undefined);
        }
      }
    })();

    return shutdownPromise;
  };

  return { server, workerHandle, shutdown };
}
