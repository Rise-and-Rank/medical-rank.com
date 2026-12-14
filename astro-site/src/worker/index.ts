// Production Worker: serves the static site and handles the one dynamic route, POST /api/contact.
// Each valid submission goes to every configured destination at once: a task in a ClickUp list (free plan works;
// ClickUp then notifies the assignee or watchers) and, with the RR_NOTIFY_TOKEN secret, an R&R Notify alert that is
// routed to ClickUp from its dashboard. The visitor sees success when at least one accepts; with neither configured the
// route answers 503. The Worker itself stores nothing.
interface Env {
  ASSETS: Fetcher;
  CLICKUP_TOKEN?: string;   // secret: ClickUp personal API token
  CLICKUP_LIST_ID?: string; // var: list that receives enquiries
  CLICKUP_ASSIGNEE?: string; // optional var: numeric ClickUp user id to assign and notify
  CLICKUP_API?: string;    // optional var: override base URL (local testing)
  RR_NOTIFY_TOKEN?: string;  // secret: R&R Notify project token
  RR_NOTIFY_URL?: string;    // optional var: override the R&R Notify endpoint
  RR_NOTIFY_PROJECT?: string; // optional var: R&R Notify project slug, if the token's project needs naming
}

const RR_NOTIFY_DEFAULT_URL = 'https://notify-api.riseandrank.com';
type Enquiry = { name: string; email: string; practice: string; website: string; message: string; page: string };

// Same enquiry sent twice (a double click, a retry) gets the same id, so R&R Notify stores it once.
async function enquiryId(q: Enquiry): Promise<string> {
  const raw = [q.name, q.email, q.practice, q.website, q.message].join('\n');
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(raw));
  return 'enquiry-' + [...new Uint8Array(hash)].slice(0, 16).map((b) => b.toString(16).padStart(2, '0')).join('');
}

function sendClickUp(env: Env, q: Enquiry, description: string): Promise<Response> {
  return fetch(`${env.CLICKUP_API ?? 'https://api.clickup.com'}/api/v2/list/${encodeURIComponent(env.CLICKUP_LIST_ID!)}/task`, {
    method: 'POST',
    headers: { Authorization: env.CLICKUP_TOKEN!, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      name: `Website enquiry: ${q.practice} (${q.name})`,
      markdown_description: description,
      tags: ['website-enquiry'],
      ...(env.CLICKUP_ASSIGNEE ? { assignees: [Number(env.CLICKUP_ASSIGNEE)] } : {}),
    }),
  });
}

async function sendNotify(env: Env, q: Enquiry, description: string): Promise<Response> {
  const body: Record<string, unknown> = {
    event: 'enquiry.received',
    level: 'success',
    title: `Website enquiry: ${q.practice} (${q.name})`.slice(0, 200),
    message: description.slice(0, 5000),
    event_id: await enquiryId(q),
    metadata: { brand: 'Medical Rank', name: q.name, email: q.email, practice: q.practice, website: q.website || null, page: q.page || null },
  };
  if (env.RR_NOTIFY_PROJECT) body.project = env.RR_NOTIFY_PROJECT;
  return fetch(`${(env.RR_NOTIFY_URL || RR_NOTIFY_DEFAULT_URL).replace(/\/+$/, '')}/v1/notify`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${env.RR_NOTIFY_TOKEN}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(8000),
  });
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });
const clip = (v: FormDataEntryValue | null, max: number) => String(v ?? '').replace(/[\r\n\u0000]+/g, ' ').trim().slice(0, max);
const EMAIL_RE = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]{2,}$/;

async function handleContact(request: Request, env: Env): Promise<Response> {
  if (request.method !== 'POST') return json({ ok: false, error: 'method' }, 405);
  const useClickUp = !!(env.CLICKUP_TOKEN && env.CLICKUP_LIST_ID);
  const useNotify = !!env.RR_NOTIFY_TOKEN;
  if (!useClickUp && !useNotify) return json({ ok: false, error: 'unconfigured' }, 503);
  // Same-origin only: the Origin header's host must match the host being served.
  let originHost = '';
  try { originHost = new URL(request.headers.get('origin') ?? '').host; } catch { /* missing or malformed */ }
  if (!originHost || originHost !== new URL(request.url).host) return json({ ok: false, error: 'origin' }, 403);
  if (Number(request.headers.get('content-length') ?? 0) > 20_000) return json({ ok: false, error: 'size' }, 413);

  let form: FormData;
  try { form = await request.formData(); } catch { return json({ ok: false, error: 'form' }, 400); }

  // Honeypot: bots fill the hidden field. Answer success so they do not retry.
  if (clip(form.get('company_fax'), 50)) return json({ ok: true });

  const name = clip(form.get('name'), 120);
  const email = clip(form.get('email'), 200);
  const practice = clip(form.get('practice'), 200);
  const website = clip(form.get('website'), 300);
  const message = String(form.get('message') ?? '').replace(/\u0000/g, '').trim().slice(0, 4000);
  const page = clip(form.get('page'), 200);
  if (!name || !practice || !EMAIL_RE.test(email)) return json({ ok: false, error: 'invalid' }, 422);

  const description = [
    `**Name:** ${name}`, `**Email:** ${email}`, `**Practice:** ${practice}`, `**Website:** ${website || 'not given'}`,
    `**Came from:** ${page || 'unknown'}`, '', message || '(no message)',
  ].join('\n');
  const q: Enquiry = { name, email, practice, website, message, page };
  const attempts: [string, () => Promise<Response>][] = [];
  if (useClickUp) attempts.push(['clickup', () => sendClickUp(env, q, description)]);
  if (useNotify) attempts.push(['rr-notify', () => sendNotify(env, q, description)]);
  // Logged by destination and status only, never tokens or enquiry details.
  const results = await Promise.all(attempts.map(async ([dest, send]) => {
    try {
      const r = await send();
      if (!r.ok) console.error(`enquiry: ${dest} answered ${r.status}`);
      return r.ok;
    } catch (e) {
      console.error(`enquiry: ${dest} failed: ${(e as Error)?.name ?? 'error'}`);
      return false;
    }
  }));
  if (!results.some(Boolean)) return json({ ok: false, error: 'delivery' }, 502);
  return json({ ok: true });
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === '/api/contact') return handleContact(request, env);
    return env.ASSETS.fetch(request);
  },
} satisfies ExportedHandler<Env>;
