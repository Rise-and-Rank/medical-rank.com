// Production Worker: serves the static site and handles the one dynamic route, POST /api/contact.
// Each valid submission becomes a task in a ClickUp list (free plan works); ClickUp then notifies the
// assignee or watchers. The Worker itself stores nothing.
interface Env {
  ASSETS: Fetcher;
  CLICKUP_TOKEN: string;   // secret: ClickUp personal API token
  CLICKUP_LIST_ID: string; // var: list that receives enquiries
  CLICKUP_ASSIGNEE?: string; // optional var: numeric ClickUp user id to assign and notify
  CLICKUP_API?: string;    // optional var: override base URL (local testing)
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });
const clip = (v: FormDataEntryValue | null, max: number) => String(v ?? '').replace(/[\r\n\u0000]+/g, ' ').trim().slice(0, max);
const EMAIL_RE = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]{2,}$/;

async function handleContact(request: Request, env: Env): Promise<Response> {
  if (request.method !== 'POST') return json({ ok: false, error: 'method' }, 405);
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
  try {
    const r = await fetch(`${env.CLICKUP_API ?? 'https://api.clickup.com'}/api/v2/list/${encodeURIComponent(env.CLICKUP_LIST_ID)}/task`, {
      method: 'POST',
      headers: { Authorization: env.CLICKUP_TOKEN, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: `Website enquiry: ${practice} (${name})`,
        markdown_description: description,
        tags: ['website-enquiry'],
        ...(env.CLICKUP_ASSIGNEE ? { assignees: [Number(env.CLICKUP_ASSIGNEE)] } : {}),
      }),
    });
    if (!r.ok) throw new Error(`clickup ${r.status}`);
  } catch (e) {
    console.error('enquiry delivery failed', (e as Error).message);
    return json({ ok: false, error: 'delivery' }, 502);
  }
  return json({ ok: true });
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === '/api/contact') return handleContact(request, env);
    return env.ASSETS.fetch(request);
  },
} satisfies ExportedHandler<Env>;
