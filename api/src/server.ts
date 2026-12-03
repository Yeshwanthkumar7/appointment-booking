import { createApp } from './app.js';
import { env } from './config/env.js';
import { closeEmailQueue } from './lib/email-queue.js';
import { prisma } from './lib/prisma.js';
import { redis } from './lib/redis.js';

const app = createApp();

const server = app.listen(env.PORT, () => {
  console.log(`API listening on http://localhost:${env.PORT} (${env.NODE_ENV})`);
});

async function shutdown(signal: string): Promise<void> {
  console.log(`Received ${signal}, shutting down gracefully...`);
  server.close(async () => {
    await closeEmailQueue();
    await prisma.$disconnect();
    if (redis.status !== 'end') {
      await redis.quit().catch(() => undefined);
    }
    process.exit(0);
  });
}

process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));
