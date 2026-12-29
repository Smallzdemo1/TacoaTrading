import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.49.4';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS'
};

const json = (status: number, body: Record<string, unknown>) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' }
  });

const esc = (value: unknown) =>
  String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

const money = (n: number) => '$' + (Math.round(Number(n) * 100) / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const qtyFmt = (n: number) => (Math.round(Number(n) * 100) / 100).toLocaleString('en-US', { maximumFractionDigits: 2 });
// Glass is sold in sqm, aluminium profiles in metres, accessories in pieces.
const qtyUnit = (n: number, kind?: string | null) =>
  kind === 'accessory' ? qtyFmt(n) + (Number(n) === 1 ? ' pc' : ' pcs') : qtyFmt(n) + (kind === 'profile' ? ' m' : ' sqm');
// Product name plus colour, matching the admin ("Slim line handle (Black)").
const itemName = (inv: { product_name: string; colour?: string | null } | null) => {
  if (!inv) return 'Item';
  const c = (inv.colour ?? '').trim();
  return c && !inv.product_name.toLowerCase().includes(c.toLowerCase()) ? `${inv.product_name} (${c})` : inv.product_name;
};
const priceUnit = (n: number, kind?: string | null) =>
  money(n) + (kind === 'accessory' ? ' each' : kind === 'profile' ? ' / m' : ' / sqm');

const wholeWord = (kind?: string | null, n = 1) => (kind === 'profile' ? 'length' : 'sheet') + (n === 1 ? '' : 's');
type WholeLine = { whole_qty?: number | null; whole_price?: number | null };
const lineQty = (l: WholeLine, qty: number, kind?: string | null) =>
  l.whole_qty ? `${l.whole_qty} ${wholeWord(kind, l.whole_qty)}` : qtyUnit(qty, kind);
const linePrice = (l: WholeLine, price: number, kind?: string | null) =>
  l.whole_qty && l.whole_price != null ? `${money(Number(l.whole_price))} / ${wholeWord(kind)}` : priceUnit(price, kind);

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: corsHeaders });
  if (req.method !== 'POST') return json(405, { ok: false, error: 'Method not allowed.' });

  try {
    const supabaseUrl = Deno.env.get('SUPABASE_URL');
    const anonKey = Deno.env.get('SUPABASE_ANON_KEY');
    const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
    const smtpHost = Deno.env.get('SMTP_HOST');
    const smtpPort = Number(Deno.env.get('SMTP_PORT') ?? '465');
    const smtpUser = Deno.env.get('SMTP_USER');
    const smtpPass = Deno.env.get('SMTP_PASS');
    const businessEmail = Deno.env.get('BUSINESS_EMAIL') ?? 'info@tacoatrading.com';
    const smtpFrom = Deno.env.get('SMTP_FROM') ?? `Tacoa General Trading <${businessEmail}>`;

    if (!supabaseUrl || !anonKey || !serviceRoleKey) {
      return json(500, { ok: false, error: 'Supabase environment variables are not configured.' });
    }
    if (!smtpHost || !smtpUser || !smtpPass) {
      return json(500, { ok: false, error: 'Email (SMTP) is not configured.' });
    }

    // Only a signed-in admin may send. is_admin() runs as the caller, so it checks their own JWT.
    const asUser = createClient(supabaseUrl, anonKey, {
      global: { headers: { Authorization: req.headers.get('Authorization') ?? '' } },
      auth: { persistSession: false, autoRefreshToken: false }
    });
    const { data: userData, error: userError } = await asUser.auth.getUser();
    if (userError || !userData?.user?.email) return json(401, { ok: false, error: 'Please sign in again.' });
    const { data: isAdmin, error: adminError } = await asUser.rpc('is_admin');
    if (adminError || isAdmin !== true) return json(403, { ok: false, error: 'Not allowed.' });

    const body = await req.json();
    const receiptId = (body.receiptId ?? '').toString().trim();
    const to = (body.to ?? '').toString().trim();
    const pdfBase64 = (body.pdfBase64 ?? '').toString();

    if (!receiptId) return json(400, { ok: false, error: 'Receipt is required.' });
    if (to.length > 254 || !/^[^\s@,;<>"]+@[^\s@,;<>"]+\.[^\s@,;<>"]+$/.test(to)) {
      return json(400, { ok: false, error: 'Enter a valid email address.' });
    }
    if (pdfBase64 && (pdfBase64.length > 2_000_000 || !/^[A-Za-z0-9+/]+={0,2}$/.test(pdfBase64))) {
      return json(400, { ok: false, error: 'The PDF attachment is not valid.' });
    }

    const admin = createClient(supabaseUrl, serviceRoleKey, {
      auth: { persistSession: false, autoRefreshToken: false }
    });

    // The receipt content always comes from the database, never from the request.
    const { data: receipt, error: receiptError } = await admin
      .from('receipts')
      .select('id, receipt_no, customer_name, total_amount, delivery_fee, created_at, voided_at, sales(qty_sold, whole_qty, whole_price, unit_price, total_amount, detail, inventory(product_name, kind, colour))')
      .eq('id', receiptId)
      .single();
    if (receiptError || !receipt) return json(404, { ok: false, error: 'Receipt not found.' });
    if (receipt.voided_at) return json(409, { ok: false, error: 'This receipt has been voided and cannot be sent.' });

    const receiptNo = 'TAC-' + String(receipt.receipt_no).padStart(6, '0');
    const dateText = new Date(receipt.created_at).toLocaleString('en-GB', {
      dateStyle: 'medium', timeStyle: 'short', timeZone: 'Africa/Harare'
    });
    const lines = (receipt.sales ?? []) as Array<{
      qty_sold: number; whole_qty: number | null; whole_price: number | null; unit_price: number; total_amount: number; detail: string | null; inventory: { product_name: string; kind: string | null; colour: string | null } | null;
    }>;

    const rowsHtml = lines.map((l) => `
      <tr>
        <td style="padding:8px;border-bottom:1px solid #e3ece7">${esc(itemName(l.inventory))}${l.detail ? `<br /><span style="color:#555;font-size:12px">${esc(l.detail)}</span>` : ''}</td>
        <td style="padding:8px;border-bottom:1px solid #e3ece7;text-align:right">${lineQty(l, l.qty_sold, l.inventory?.kind)}</td>
        <td style="padding:8px;border-bottom:1px solid #e3ece7;text-align:right">${linePrice(l, l.unit_price, l.inventory?.kind)}</td>
        <td style="padding:8px;border-bottom:1px solid #e3ece7;text-align:right">${money(l.total_amount)}</td>
      </tr>`).join('') + (Number(receipt.delivery_fee) > 0 ? `
      <tr>
        <td style="padding:8px;border-bottom:1px solid #e3ece7">Delivery</td>
        <td style="padding:8px;border-bottom:1px solid #e3ece7;text-align:right">1</td>
        <td style="padding:8px;border-bottom:1px solid #e3ece7;text-align:right">${money(receipt.delivery_fee)}</td>
        <td style="padding:8px;border-bottom:1px solid #e3ece7;text-align:right">${money(receipt.delivery_fee)}</td>
      </tr>` : '');

    const html = `
      <div style="font-family:Arial,sans-serif;font-size:15px;color:#1a1a1a;max-width:640px">
        <img src="https://www.tacoatrading.com/assets/icons/icon-192.png" width="56" height="56" alt="Tacoa" style="display:block;margin:0 0 10px;border-radius:12px" />
        <h2 style="margin:0 0 4px;color:#0e4d2b">Tacoa General Trading</h2>
        <p style="margin:0 0 16px;color:#555">913 Industrial Road, Kwekwe, Midlands, Zimbabwe<br />+263 78 878 7922 &middot; ${esc(businessEmail)}</p>
        <p>${receipt.customer_name ? 'Hi ' + esc(receipt.customer_name) + ',' : 'Hello,'}</p>
        <p>Thank you for your purchase. Your receipt is below${pdfBase64 ? ' and attached as a PDF' : ''}.</p>
        <p style="margin:16px 0 6px"><strong>Receipt ${esc(receiptNo)}</strong><br />${esc(dateText)}</p>
        <table style="width:100%;border-collapse:collapse;font-size:14px">
          <thead><tr style="background:#eaf5ef;text-align:left">
            <th style="padding:8px">Item</th><th style="padding:8px;text-align:right">Qty</th>
            <th style="padding:8px;text-align:right">Price</th><th style="padding:8px;text-align:right">Amount</th>
          </tr></thead>
          <tbody>${rowsHtml}</tbody>
          <tfoot><tr>
            <td colspan="3" style="padding:10px 8px;text-align:right"><strong>Total</strong></td>
            <td style="padding:10px 8px;text-align:right"><strong>${money(receipt.total_amount)}</strong></td>
          </tr></tfoot>
        </table>
        <p style="margin-top:20px">Please keep this receipt as proof of purchase. Reply to this email or call us if you have any questions.</p>
      </div>`;

    const text = [
      'Tacoa General Trading',
      `Receipt ${receiptNo} - ${dateText}`,
      '',
      ...lines.map((l) => `${itemName(l.inventory)}${l.detail ? ' (' + l.detail + ')' : ''}: ${lineQty(l, l.qty_sold, l.inventory?.kind)} x ${linePrice(l, l.unit_price, l.inventory?.kind)} = ${money(l.total_amount)}`),
      ...(Number(receipt.delivery_fee) > 0 ? [`Delivery: ${money(receipt.delivery_fee)}`] : []),
      '',
      `Total: ${money(receipt.total_amount)}`
    ].join('\n');

    const nodemailer = await import('npm:nodemailer@^7.0.0');
    const transporter = nodemailer.createTransport({
      host: smtpHost,
      port: smtpPort,
      secure: smtpPort === 465,
      requireTLS: smtpPort !== 465,
      auth: { user: smtpUser, pass: smtpPass }
    });

    try {
      await transporter.sendMail({
        from: smtpFrom,
        to,
        bcc: businessEmail,
        replyTo: businessEmail,
        subject: `Your receipt ${receiptNo} from Tacoa General Trading`,
        text,
        html,
        attachments: pdfBase64
          ? [{ filename: `Receipt-${receiptNo}.pdf`, content: pdfBase64, encoding: 'base64', contentType: 'application/pdf' }]
          : []
      });
    } catch (mailError) {
      console.error('Receipt email failed', mailError);
      return json(502, { ok: false, error: 'The email could not be sent. Please try again.' });
    }

    await admin.from('receipts').update({ emailed_at: new Date().toISOString() }).eq('id', receipt.id);

    return json(200, { ok: true, message: 'Receipt emailed.' });
  } catch (error) {
    console.error('send-receipt error', error);
    return json(500, { ok: false, error: 'Something went wrong while sending the receipt.' });
  }
});
