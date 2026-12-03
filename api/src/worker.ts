import './config/env.js';
import { closeEmailQueue } from './lib/email-queue.js';
import { recoverDueReminders, startEmailWorker } from './lib/email-worker.js';
import { prisma } from './lib/prisma.js';

async function main() {
  console.log('[BOOKFLOW WORKER] Starting BullMQ email worker...');
  const handle = startEmailWorker({ runRecoveryInterval: true });

  const recovery = await recoverDueReminders().catch((err) => {
    console.error('[BOOKFLOW WORKER] Initial recovery sweep error:', err);
    return { retriedFailed: 0, recoveredDue: 0 };
  });
  console.log('[BOOKFLOW WORKER] Ready.', recovery);

  const shutdown = async (signal: string) => {
    console.log(`[BOOKFLOW WORKER] Received ${signal}, shutting down...`);
    await handle.close();
    await closeEmailQueue();
    await prisma.$disconnect();
    process.exit(0);
  };

  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
}

void main();
