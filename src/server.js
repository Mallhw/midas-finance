import { serve } from '@hono/node-server';
import { serveStatic } from '@hono/node-server/serve-static';
import { Hono } from 'hono';
import { page } from './views/layout.js';
import { dashboardFragment, moneyFlowFragment, collegeFragment, investFragment } from './views/dashboard.js';
import { CATEGORIES } from './lib/categorize.js';
import { db } from './db.js';
import { doSync } from './sync/run.js';

const app = new Hono();

// PORT env override exists so a second copy (e.g. a worktree under test) can
// run beside the LaunchAgent instance that owns 4321
const port = Number(process.env.PORT) || 4321;

// DNS-rebinding defense: a rebound attacker hostname carries its own Host
// header, so require exactly ours on every request (reads included)
const ALLOWED_HOSTS = new Set([`127.0.0.1:${port}`, `localhost:${port}`]);
app.use('/*', async (c, next) => {
  if (!ALLOWED_HOSTS.has(c.req.header('host'))) return c.text('forbidden', 403);
  await next();
  // no inline scripts/styles anywhere; keeps a future raw()/innerHTML slip
  // from becoming an exfiltration vector
  c.header('Content-Security-Policy', "default-src 'self'; img-src 'self' data:; frame-ancestors 'none'");
  c.header('X-Content-Type-Options', 'nosniff');
  c.header('Referrer-Policy', 'no-referrer');
});

app.use('/*', serveStatic({ root: './public' }));

app.get('/', (c) => c.html(page('Midas', dashboardFragment())));
app.get('/charts', (c) => c.html(page('Charts · Midas', moneyFlowFragment())));
app.get('/college', (c) => c.html(page('College · Midas', collegeFragment())));
app.get('/invest', async (c) => c.html(page('Investments · Midas', await investFragment())));
app.get('/flow', (c) => c.redirect('/charts', 301));
app.get('/networth', (c) => c.redirect('/charts', 301));

const ALLOWED_ORIGINS = new Set([`http://127.0.0.1:${port}`, `http://localhost:${port}`]);

app.post('/api/sync', async (c) => {
  // CSRF guard: exact origin match (a prefix check would pass
  // http://localhost.evil.com); origin-less CLI requests stay allowed
  const origin = c.req.header('origin');
  if (origin && !ALLOWED_ORIGINS.has(origin)) {
    return c.text('forbidden', 403);
  }
  const result = await doSync('manual');
  return c.html(dashboardFragment(result.message).s);
});

app.post('/api/txns/:id/category', async (c) => {
  const origin = c.req.header('origin');
  if (origin && !ALLOWED_ORIGINS.has(origin)) return c.text('forbidden', 403);
  const id = Number(c.req.param('id'));
  const body = await c.req.parseBody();
  const category = typeof body.category === 'string' ? body.category : '';
  if (!Number.isInteger(id) || (category !== '' && !CATEGORIES.includes(category))) {
    return c.text('bad request', 400);
  }
  // '' = clear the override, back to rule-based categorization
  db.prepare('UPDATE transactions SET category = ? WHERE id = ?')
    .run(category === '' ? null : category, id);
  return c.html((body.view === 'charts' ? moneyFlowFragment() : dashboardFragment()).s);
});

serve({ fetch: app.fetch, port, hostname: '127.0.0.1' }, () => {
  console.log(`midas on http://127.0.0.1:${port}`);
});
