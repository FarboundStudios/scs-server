import {fileURLToPath} from 'node:url';
import {cleanLog} from './logger.mjs';
import {RESTART_CODE,startupEnvFile,superviseRestarts} from './restart.mjs';

const fileEnv = startupEnvFile();

try {
  const enabled = String(process.env.MANAGER_ENABLED ?? 'true').trim().toLowerCase();
  if (!['true', 'false', '1', '0'].includes(enabled)) throw Error('MANAGER_ENABLED must be true or false.');
  if (['false', '0'].includes(enabled)) {
    await import('./game-main.mjs');
  } else {
    const {startServerManager} = await import('./manager/main.mjs');
    let stopping = false, manager;
    const restart = async resume => {
      if (stopping) return;
      stopping = true;
      await manager.close().catch(error => console.error('[HVMP Server Manager] ' + cleanLog(error)));
      process.stdin.pause();
      if (process.env.HVMP_SHIM && process.send) process.send({type: 'hvmp-restart', resume}, () => process.exit(RESTART_CODE));
      else process.exitCode = await superviseRestarts({script: fileURLToPath(import.meta.url), fileEnv, resume});
    };
    const resume = JSON.parse(process.env.HVMP_RESUME || '[]');
    delete process.env.HVMP_RESUME;
    manager = await startServerManager(process.env, {restart});
    const stop = async () => {
      if (stopping) return;
      stopping = true;
      try { await manager.close(); }
      catch (error) {
        console.error('[HVMP Server Manager] ' + cleanLog(error));
        process.exitCode = 1;
      } finally {
        process.stdin.pause();
      }
    };
    process.on('SIGINT', stop);
    process.on('SIGTERM', stop);
    for (const id of resume) await manager.resume(id).catch(() => console.error('[HVMP Server Manager] Could not start ' + cleanLog(id) + ' again.'));
  }
} catch (error) {
  console.error('[Error] Startup failed: ' + cleanLog(error));
  process.exitCode = 1;
}
