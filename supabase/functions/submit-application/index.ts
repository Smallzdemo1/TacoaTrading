import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.49.4';
import { encodeBase64 } from 'https://deno.land/std@0.224.0/encoding/base64.ts';

// Public endpoint for the application form on careers.html (multipart/form-data).
// Saves the application and its documents (private "applications" bucket),
// emails it with the documents attached, and sends a push alert to the admin app.

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS'
};

const MAX_FILE = 5 * 1024 * 1024;
const MAX_TOTAL = 15 * 1024 * 1024;
const MAX_BODY = MAX_TOTAL + 1024 * 1024; // files plus form fields and multipart overhead
const MAX_FILES = 6;
const PER_SENDER_PER_DAY = 3;
const ALL_PER_HOUR = 40;
// Must match allowed_mime_types of the bucket in admin.sql.
const TYPES: Record<string, string> = {
  pdf: 'application/pdf',
  doc: 'application/msword',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp',
  heic: 'image/heic', heif: 'image/heif'
};

function reply(status: number, body: Record<string, unknown>) {
  return new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
}

const esc = (value: string) =>
  value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

function text(form: FormData, key: string, max: number) {
  return (form.get(key) ?? '').toString().trim().slice(0, max);
}

// Today in Zimbabwe as YYYY-MM-DD; a vacancy is open through its closing date.
function harareToday() {
  return new Date().toLocaleDateString('en-CA', { timeZone: 'Africa/Harare' });
}

function safeName(name: string) {
  const cleaned = name.normalize('NFKD').replace(/[^\w.\-]+/g, '_').replace(/_+/g, '_').replace(/^[_.]+/, '');
  return (cleaned || 'file').slice(-80);
}

// The file's first bytes must match its extension, so renamed programs are refused.
function contentMatches(ext: string, b: Uint8Array) {
  const ascii = (from: number, to: number) => String.fromCharCode(...b.subarray(from, to));
  switch (ext) {
    case 'pdf': return ascii(0, 1024).includes('%PDF-');
    case 'doc': return b[0] === 0xd0 && b[1] === 0xcf && b[2] === 0x11 && b[3] === 0xe0;
    case 'docx': return b[0] === 0x50 && b[1] === 0x4b && b[2] === 0x03 && b[3] === 0x04;
    case 'jpg': case 'jpeg': return b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff;
    case 'png': return b[0] === 0x89 && ascii(1, 4) === 'PNG';
    case 'webp': return ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WEBP';
    case 'heic': case 'heif': return ascii(4, 8) === 'ftyp';
    default: return false;
  }
}

// Reads the body but stops as soon as it is larger than the limit.
async function readCapped(body: ReadableStream<Uint8Array> | null, limit: number) {
  if (!body) return null;
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > limit) { await reader.cancel(); return null; }
    chunks.push(value);
  }
  const out = new Uint8Array(size);
  let at = 0;
  for (const c of chunks) { out.set(c, at); at += c.length; }
  return out;
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: corsHeaders });
  if (req.method !== 'POST') return reply(405, { ok: false, error: 'Method not allowed.' });

  const supabaseUrl = Deno.env.get('SUPABASE_URL');
  const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  if (!supabaseUrl || !serviceRoleKey) return reply(500, { ok: false, error: 'Supabase environment variables are not configured.' });
  const supabase = createClient(supabaseUrl, serviceRoleKey, { auth: { persistSession: false, autoRefreshToken: false } });

  const tooBig = 'Your application is too large. Please keep your files under 15 MB in total.';
  if (Number(req.headers.get('content-length') ?? '0') > MAX_BODY) return reply(413, { ok: false, error: tooBig });

  let form: FormData;
  try {
    const raw = await readCapped(req.body, MAX_BODY);
    if (!raw) return reply(413, { ok: false, error: tooBig });
    form = await new Response(raw, { headers: { 'content-type': req.headers.get('content-type') ?? '' } }).formData();
  } catch {
    return reply(400, { ok: false, error: 'The application could not be read. Please try again.' });
  }

  // Hidden field that people never see; bots that fill it get a fake success.
  if (text(form, 'website', 200)) return reply(201, { ok: true });

  const vacancyId = text(form, 'vacancyId', 64);
  const fullName = text(form, 'fullName', 120);
  const phone = text(form, 'phone', 40);
  const email = text(form, 'email', 200);
  const location = text(form, 'location', 120);
  const experience = text(form, 'experience', 40);
  const message = text(form, 'message', 5000);

  if (!/^[0-9a-f-]{36}$/i.test(vacancyId) || !fullName || !phone) return reply(400, { ok: false, error: 'Please fill in all required fields.' });
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return reply(400, { ok: false, error: 'Please enter a valid email address.' });
  if (form.get('consent') !== 'yes') return reply(400, { ok: false, error: 'Please agree to us keeping your details for this application.' });

  const cv = form.get('cv');
  const docs = form.getAll('documents').filter((f): f is File => f instanceof File && f.size > 0);
  if (!(cv instanceof File) || cv.size === 0) return reply(400, { ok: false, error: 'Please attach your CV.' });
  const files = [{ file: cv, kind: 'cv' }, ...docs.map((file) => ({ file, kind: 'document' }))];
  if (files.length > MAX_FILES) return reply(400, { ok: false, error: `Please attach no more than ${MAX_FILES} files in total.` });

  let total = 0;
  const prepared: { data: Uint8Array; kind: string; type: string; name: string }[] = [];
  for (const { file, kind } of files) {
    const ext = (file.name.split('.').pop() ?? '').toLowerCase();
    const type = TYPES[ext];
    if (!type) return reply(400, { ok: false, error: `"${file.name}" is not a supported file. Use PDF, Word (DOC/DOCX) or photos (JPG/PNG).` });
    if (file.size > MAX_FILE) return reply(400, { ok: false, error: `"${file.name}" is larger than 5 MB.` });
    const data = new Uint8Array(await file.arrayBuffer());
    if (!contentMatches(ext, data)) return reply(400, { ok: false, error: `"${file.name}" doesn't look like a real ${ext.toUpperCase()} file. Please attach the original document or photo.` });
    total += file.size;
    prepared.push({ data, kind, type, name: file.name.slice(0, 150) });
  }
  if (total > MAX_TOTAL) return reply(400, { ok: false, error: 'Your files add up to more than 15 MB. Please send fewer or smaller files.' });

  // Limits repeated or scripted submissions: a few per phone/email per day, and a cap on all applications per hour.
  const countSince = (ms: number, column?: string, value?: string) => {
    let q = supabase.from('job_applications').select('id', { count: 'exact', head: true }).gte('created_at', new Date(Date.now() - ms).toISOString());
    if (column) q = q.eq(column, value);
    return q.then((r) => r.count ?? 0);
  };
  const [byPhone, byEmail, lastHour] = await Promise.all([
    countSince(86400000, 'phone', phone),
    email ? countSince(86400000, 'email', email) : Promise.resolve(0),
    countSince(3600000)
  ]);
  if (byPhone >= PER_SENDER_PER_DAY || byEmail >= PER_SENDER_PER_DAY) {
    return reply(429, { ok: false, error: 'We have already received several applications from you today. We will be in touch if you are shortlisted.' });
  }
  if (lastHour >= ALL_PER_HOUR) {
    return reply(429, { ok: false, error: 'We are receiving a lot of applications right now. Please try again in an hour.' });
  }

  const { data: vacancy, error: vacancyError } = await supabase
    .from('vacancies').select('id, title, status, closing_date').eq('id', vacancyId).maybeSingle();
  if (vacancyError) {
    console.error('Vacancy lookup failed', vacancyError);
    return reply(500, { ok: false, error: 'Something went wrong. Please try again.' });
  }
  if (!vacancy || vacancy.status !== 'open' || (vacancy.closing_date && vacancy.closing_date < harareToday())) {
    return reply(409, { ok: false, error: 'Sorry, this position is no longer accepting applications.' });
  }

  const id = crypto.randomUUID();
  const stored: { path: string; name: string; size: number; type: string; kind: string }[] = [];

  try {
    for (let i = 0; i < prepared.length; i++) {
      const p = prepared[i];
      const path = `${id}/${i + 1}-${safeName(p.name)}`;
      const { error } = await supabase.storage.from('applications').upload(path, p.data, { contentType: p.type, upsert: false });
      if (error) throw error;
      stored.push({ path, name: p.name, size: p.data.length, type: p.type, kind: p.kind });
    }

    const { error: insertError } = await supabase.from('job_applications').insert([{
      id,
      vacancy_id: vacancy.id,
      vacancy_title: vacancy.title,
      full_name: fullName,
      phone,
      email: email || null,
      location: location || null,
      experience: experience || null,
      message: message || null,
      files: stored
    }]);
    if (insertError) throw insertError;
  } catch (error) {
    console.error('Saving application failed', error);
    if (stored.length) await supabase.storage.from('applications').remove(stored.map((s) => s.path));
    return reply(500, { ok: false, error: 'Your application could not be saved. Please try again.' });
  }

  // Email the application with its documents attached. Failures never lose the application.
  const businessEmail = Deno.env.get('BUSINESS_EMAIL') ?? 'info@tacoatrading.com';
  const toEmail = Deno.env.get('CAREERS_EMAIL') ?? businessEmail;
  const smtpHost = Deno.env.get('SMTP_HOST');
  const smtpPort = Number(Deno.env.get('SMTP_PORT') ?? '465');
  const smtpUser = Deno.env.get('SMTP_USER');
  const smtpPass = Deno.env.get('SMTP_PASS');
  const smtpFrom = Deno.env.get('SMTP_FROM') ?? `Tacoa General Trading <${businessEmail}>`;
  const resendApiKey = Deno.env.get('RESEND_API_KEY');
  const resendFrom = Deno.env.get('RESEND_FROM') ?? 'Tacoa General Trading <onboarding@resend.dev>';
  const subject = `Job application: ${vacancy.title} (${fullName})`;
  const html = `
    <h2>New job application</h2>
    <p><strong>Position:</strong> ${esc(vacancy.title)}</p>
    <p><strong>Name:</strong> ${esc(fullName)}</p>
    <p><strong>Phone:</strong> ${esc(phone)}</p>
    <p><strong>Email:</strong> ${email ? esc(email) : 'Not provided'}</p>
    <p><strong>Location:</strong> ${location ? esc(location) : 'Not provided'}</p>
    <p><strong>Experience:</strong> ${experience ? esc(experience) : 'Not provided'}</p>
    <p><strong>Message:</strong></p>
    <p>${message ? esc(message).replace(/\n/g, '<br />') : 'None'}</p>
    <p><strong>Documents attached:</strong> ${stored.map((s) => esc(s.name)).join(', ')}</p>
    <p>You can also view and track this application in the admin app (Careers tab).</p>
  `;

  try {
    if (smtpHost && smtpUser && smtpPass) {
      const nodemailer = await import('npm:nodemailer@^7.0.0');
      const transporter = nodemailer.createTransport({
        host: smtpHost, port: smtpPort, secure: smtpPort === 465, requireTLS: smtpPort !== 465,
        auth: { user: smtpUser, pass: smtpPass }
      });
      await transporter.sendMail({
        from: smtpFrom, to: toEmail, replyTo: email || undefined, subject, html,
        attachments: stored.map((s, i) => ({ filename: s.name, content: prepared[i].data, contentType: s.type }))
      });
    } else if (resendApiKey) {
      const res = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: { 'Authorization': `Bearer ${resendApiKey}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          from: resendFrom, to: [toEmail], reply_to: email || undefined, subject, html,
          attachments: stored.map((s, i) => ({ filename: s.name, content: encodeBase64(prepared[i].data) }))
        })
      });
      if (!res.ok) console.error('Resend email failed', res.status, await res.text().catch(() => ''));
    }
  } catch (emailError) {
    console.error('Email sending failed', emailError);
  }

  // Push alert to every admin device that turned on alerts in the admin app.
  const vapidPublic = Deno.env.get('VAPID_PUBLIC_KEY');
  const vapidPrivate = Deno.env.get('VAPID_PRIVATE_KEY');
  if (vapidPublic && vapidPrivate) {
    try {
      const webpush = (await import('npm:web-push@3.6.7')).default;
      webpush.setVapidDetails(Deno.env.get('VAPID_SUBJECT') ?? `mailto:${businessEmail}`, vapidPublic, vapidPrivate);
      const { data: subs } = await supabase.from('push_subscriptions').select('id, endpoint, p256dh, auth');
      const payload = JSON.stringify({
        title: `New job application: ${fullName}`,
        body: [vacancy.title, location, experience ? experience + ' experience' : ''].filter(Boolean).join(' · '),
        url: 'admin.html#careers',
        tag: `application-${id}`
      });
      await Promise.all((subs ?? []).map(async (s) => {
        try {
          await webpush.sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, payload, { TTL: 86400, urgency: 'high' });
          await supabase.from('push_subscriptions').update({ last_used_at: new Date().toISOString() }).eq('id', s.id);
        } catch (err) {
          const status = (err as { statusCode?: number }).statusCode;
          // 404/410: the device unsubscribed or the app was removed
          if (status === 404 || status === 410) await supabase.from('push_subscriptions').delete().eq('id', s.id);
          else console.error('Push failed', status, (err as Error).message);
        }
      }));
    } catch (pushError) {
      console.error('Push alerts failed', pushError);
    }
  }

  return reply(201, { ok: true });
});
