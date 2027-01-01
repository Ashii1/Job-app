import { chromium } from 'playwright';
import fs from 'node:fs';
import { applyTo, findJobs } from './agent.ts';
import { listen, say } from './telegram.ts';

const LIMIT = Number(process.env.DAILY_LIMIT ?? 15);
const DONE = 'data/history.json';
const history: { url: string; status: string; day: string }[] =
  fs.existsSync(DONE) ? JSON.parse(fs.readFileSync(DONE, 'utf8')) : [];
const today = () => new Date().toISOString().slice(0, 10);
const applied = () => history.filter(h => h.day === today() && h.status === 'applied').length;
const queue: string[] = [];
let busy = false, stop = false;
const ctx = await chromium.launchPersistentContext('data/browser', { headless: false, viewport: { width: 1200, height: 800 } });

async function work() {
  if (busy) return;
  busy = true;
  while (queue.length && !stop) {
    if (applied() >= LIMIT) { await say('Daily limit reached.'); break; }
    const url = queue.shift()!;
    if (history.some(h => h.url === url && ['applied', 'skipped'].includes(h.status))) continue;
    const status = await applyTo(ctx, url, () => stop)
      .catch(async e => (await say(`Error: ${e.message.slice(0, 300)}`), 'failed'));
    history.push({ url, status, day: today() });
    fs.writeFileSync(DONE, JSON.stringify(history, null, 2));
    if (status === 'dry-run') break;
  }
  busy = false;
}

await say('Agent ready. /search <results link>, /apply <job link>, /stop, /status');
await listen(async text => {
  const [cmd, url] = text.split(/\s+/);
  if (cmd === '/stop') { stop = true; queue.length = 0; return say('Stopping.'); }
  if (cmd === '/status') return say(`Queued ${queue.length}. Applied today ${applied()}.`);
  if (!url?.startsWith('https://')) return say('Send /search or /apply followed by an https link.');
  stop = false;
  if (cmd === '/apply') queue.push(url);
  if (cmd === '/search') {
    if (busy) return say('Busy. Try after the queue finishes.');
    const jobs = await findJobs(ctx, url).catch(() => []);
    queue.push(...jobs);
    await say(`Found ${jobs.length} matching jobs.`);
  }
  work();
});
