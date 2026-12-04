// npm run worker: takes jobs off the pg-boss queue: build_world and test_world.
// The MCP server only queues and waits, so it stays responsive while this does the heavy lifting.
import pino from 'pino';
import { setPriority, constants } from 'node:os';
import { queue, QUEUES } from '../../packages/storage/db.ts';
import { runBuild } from './jobs/build.ts';
import type { BuildJob } from './jobs/build.ts';
import { runTest } from './jobs/test.ts';
import type { TestJob } from './jobs/test.ts';

const log = pino({ name: 'worker' });
// Background work: below normal priority, so a test (headless Chromium rendering in software, every core busy)
// can't starve the MCP server or Postgres. Chromium inherits it.
try { setPriority(constants.priority.PRIORITY_BELOW_NORMAL); } catch { /* not allowed here: run at normal */ }
const boss = await queue();

await boss.work<BuildJob>(QUEUES.build, async ([job]) => {
  log.info({ scene: job.data.sceneId }, 'building');
  return runBuild(job.data);
});
// one test at a time: headless Chromium is CPU-heavy
await boss.work<TestJob>(QUEUES.test, { batchSize: 1 }, async ([job]) => {
  log.info({ scene: job.data.sceneId }, 'testing');
  return runTest(job.data);
});

log.info('worker ready: build-world, test-world');
const stop = async () => { log.info('stopping'); await boss.stop({ graceful: true, timeout: 30_000 }); process.exit(0); };
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
