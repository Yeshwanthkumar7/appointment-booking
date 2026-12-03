import { startApiRuntime } from './lib/runtime.js';

async function main() {
  const runtime = await startApiRuntime();
  let exiting = false;

  const handleSignal = (signal: string) => {
    if (exiting) return;
    exiting = true;

    const forceExitTimer = setTimeout(() => {
      console.error(`Graceful shutdown timed out after 10s (${signal}), forcing exit.`);
      process.exit(1);
    }, 10_000);
    forceExitTimer.unref();

    void runtime
      .shutdown(signal)
      .then(() => {
        clearTimeout(forceExitTimer);
        process.exit(0);
      })
      .catch((err) => {
        console.error(`Error during graceful shutdown (${signal}):`, err);
        clearTimeout(forceExitTimer);
        process.exit(1);
      });
  };

  process.on('SIGINT', () => handleSignal('SIGINT'));
  process.on('SIGTERM', () => handleSignal('SIGTERM'));
}

void main();
