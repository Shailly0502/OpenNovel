// npm run worker: takes jobs off the pg-boss queue: book indexing, build_world and test_world.
// The MCP server only queues and waits, so it stays responsive while this does the heavy lifting.
import pino from 'pino';
import { queue, QUEUES } from '../../packages/storage/db.ts';
import { indexBook } from './jobs/index-book.ts';
import { runBuild } from './jobs/build.ts';
import type { BuildJob } from './jobs/build.ts';
import { runTest } from './jobs/test.ts';
import type { TestJob } from './jobs/test.ts';

const log = pino({ name: 'worker' });
const boss = await queue();

await boss.work<{ gutenbergId: number }>(QUEUES.indexBook, async ([job]) => {
  log.info({ book: job.data.gutenbergId }, 'indexing');
  return indexBook(job.data.gutenbergId, m => log.info(m));
});
await boss.work<BuildJob>(QUEUES.build, async ([job]) => {
  log.info({ scene: job.data.sceneId }, 'building');
  return runBuild(job.data);
});
// one test at a time: headless Chromium is CPU-heavy
await boss.work<TestJob>(QUEUES.test, { batchSize: 1 }, async ([job]) => {
  log.info({ scene: job.data.sceneId }, 'testing');
  return runTest(job.data);
});

log.info('worker ready: index-book, build-world, test-world');
const stop = async () => { log.info('stopping'); await boss.stop({ graceful: true, timeout: 30_000 }); process.exit(0); };
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
