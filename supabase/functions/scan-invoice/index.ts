import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.49.4';
import { encodeBase64 } from 'jsr:@std/encoding@1/base64';

// Reads a supplier invoice (photo or PDF in the private "invoices" bucket) with
// OpenAI and suggests where each line goes. It records nothing: the admin checks
// the lines and confirms in the Purchases tab, which calls post_supplier_invoice.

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

const MAX_BYTES = 10 * 1024 * 1024;
const MIME_BY_EXT: Record<string, string> = {
  pdf: 'application/pdf', jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp'
};

// Same rule as public.alias_key() in admin.sql.
const aliasKey = (s: unknown) => String(s ?? '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

const num = { type: ['number', 'null'] };
const SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['supplier', 'invoice_no', 'invoice_date', 'currency', 'subtotal', 'tax', 'total', 'notes', 'lines'],
  properties: {
    supplier: { type: 'string', description: 'Company that issued the invoice (the seller, not Tacoa).' },
    invoice_no: { type: 'string', description: 'Invoice number, or empty if none.' },
    invoice_date: { type: 'string', description: 'YYYY-MM-DD, or empty if not shown.' },
    currency: { type: 'string', description: 'ISO code such as USD or ZWG, or empty if not shown.' },
    subtotal: num,
    tax: { type: ['number', 'null'], description: 'Total VAT/tax charged, or null if none.' },
    total: { type: ['number', 'null'], description: 'Amount due including tax.' },
    notes: { type: 'string', description: 'Anything the person checking should know (unreadable parts, credit notes, discounts). Empty if nothing.' },
    lines: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['description', 'quantity', 'unit', 'unit_price', 'line_total', 'target', 'product_ref', 'confidence',
          'sheet_width_mm', 'sheet_height_mm', 'length_mm'],
        properties: {
          description: { type: 'string', description: 'Line description exactly as printed.' },
          quantity: num,
          unit: { type: 'string', enum: ['sheet', 'sqm', 'length', 'metre', 'piece', 'other'] },
          unit_price: num,
          line_total: { type: ['number', 'null'], description: 'Line amount before tax, after any line discount.' },
          target: { type: 'string', enum: ['stock', 'expense'] },
          product_ref: { type: 'string', description: 'Catalogue ref such as P12 when target is stock and a product matches, otherwise empty.' },
          confidence: { type: 'string', enum: ['high', 'medium', 'low'] },
          sheet_width_mm: num,
          sheet_height_mm: num,
          length_mm: num
        }
      }
    }
  }
};

const INSTRUCTIONS = `You read supplier invoices for Tacoa General Trading, a glass and aluminium business in Zimbabwe.
Extract the invoice header and every line item exactly as printed. Never invent values: use null or an empty string when something is missing or unreadable, and mention it in notes.

For each line:
- target "stock": goods Tacoa resells or uses (glass, aluminium profiles, rubbers, accessories, handles, locks, screws...).
- target "expense": everything else (transport, delivery, cutting or labour charges, services, fuel, rent, stationery...).
- unit: what quantity counts. "sheet" for whole glass sheets, "sqm" for square metres, "length" for full lengths of aluminium profile, "metre" for metres, "piece" for each/units/pairs/sets, "other" if unclear.
- sheet_width_mm / sheet_height_mm: glass sheet size if printed on the line (e.g. 2440x1830), else null.
- length_mm: profile length if printed (e.g. 6m or 6000mm = 6000), else null.
- line_total: the line amount before tax. If only quantity and unit price are shown, multiply them.
- product_ref: for stock lines, the ref of the catalogue product that is the same item (same type, thickness, colour/finish and size). Leave empty if none fits well; do not guess a different thickness or colour.
- confidence: how sure you are of the product match (or of the expense classification).
Discounts that apply to the whole invoice: mention them in notes. Do not add lines for tax or totals.`;

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: corsHeaders });
  if (req.method !== 'POST') return json(405, { ok: false, error: 'Method not allowed.' });

  try {
    const supabaseUrl = Deno.env.get('SUPABASE_URL');
    const anonKey = Deno.env.get('SUPABASE_ANON_KEY');
    const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
    const openaiKey = Deno.env.get('OPENAI_API_KEY');
    const model = Deno.env.get('OPENAI_MODEL') || 'gpt-5.4-mini';

    if (!supabaseUrl || !anonKey || !serviceRoleKey) {
      return json(500, { ok: false, error: 'Supabase environment variables are not configured.' });
    }
    if (!openaiKey) return json(500, { ok: false, error: 'Invoice reading is not set up yet (OPENAI_API_KEY is missing).' });

    // Only a signed-in admin may scan. is_admin() runs as the caller, so it checks their own JWT.
    const asUser = createClient(supabaseUrl, anonKey, {
      global: { headers: { Authorization: req.headers.get('Authorization') ?? '' } },
      auth: { persistSession: false, autoRefreshToken: false }
    });
    const { data: userData, error: userError } = await asUser.auth.getUser();
    if (userError || !userData?.user?.email) return json(401, { ok: false, error: 'Please sign in again.' });
    const { data: isAdmin, error: adminError } = await asUser.rpc('is_admin');
    if (adminError || isAdmin !== true) return json(403, { ok: false, error: 'Not allowed.' });

    const body = await req.json().catch(() => ({}));
    const path = String(body.path ?? '');
    if (!/^[0-9a-f-]{36}\/[A-Za-z0-9._-]{1,120}$/.test(path)) return json(400, { ok: false, error: 'Invalid invoice file.' });
    const mime = MIME_BY_EXT[path.split('.').pop()!.toLowerCase()];
    if (!mime) return json(400, { ok: false, error: 'Upload a PDF, JPG, PNG or WebP file.' });

    const admin = createClient(supabaseUrl, serviceRoleKey, {
      auth: { persistSession: false, autoRefreshToken: false }
    });

    const [fileRes, productsRes, suppliersRes] = await Promise.all([
      admin.storage.from('invoices').download(path),
      admin.from('inventory')
        .select('id, product_name, colour, kind, category, length_mm, sheet_width_mm, sheet_height_mm')
        .is('archived_at', null).order('product_name'),
      admin.from('supplier_invoices').select('supplier').order('created_at', { ascending: false }).limit(300)
    ]);
    if (fileRes.error || !fileRes.data) return json(404, { ok: false, error: 'The uploaded file could not be found. Please upload it again.' });
    if (productsRes.error) throw productsRes.error;
    const bytes = new Uint8Array(await fileRes.data.arrayBuffer());
    if (bytes.length > MAX_BYTES) return json(400, { ok: false, error: 'The file is larger than 10 MB.' });

    type Product = { id: string; product_name: string; colour: string | null; kind: string; category: string;
      length_mm: number | null; sheet_width_mm: number | null; sheet_height_mm: number | null };
    const products = (productsRes.data ?? []) as Product[];
    const refs = new Map<string, string>();
    const catalogue = products.map((p, i) => {
      const ref = 'P' + (i + 1);
      refs.set(ref, p.id);
      const size = p.kind === 'glass' ? `sheet ${p.sheet_width_mm}x${p.sheet_height_mm} mm`
        : p.kind === 'profile' ? (p.length_mm ? `full length ${p.length_mm} mm` : 'sold by the metre') : 'pieces';
      return `${ref} | ${p.product_name}${p.colour ? ' | colour: ' + p.colour : ''} | ${p.kind} | ${p.category} | ${size}`;
    }).join('\n');
    const knownSuppliers = [...new Set(((suppliersRes.data ?? []) as Array<{ supplier: string }>).map((s) => s.supplier))].slice(0, 100);

    const prompt = [
      'Product catalogue (ref | name | colour | type | category | size):',
      catalogue || '(empty)',
      '',
      knownSuppliers.length
        ? 'Known suppliers (if the invoice is from one of these, use that exact spelling):\n' + knownSuppliers.join('\n')
        : '',
      '',
      'Read the attached invoice.'
    ].join('\n');

    const dataUrl = `data:${mime};base64,${encodeBase64(bytes)}`;
    const filePart = mime === 'application/pdf'
      ? { type: 'file', file: { filename: 'invoice.pdf', file_data: dataUrl } }
      : { type: 'image_url', image_url: { url: dataUrl, detail: 'high' } };

    const aiRes = await fetch('https://api.openai.com/v1/chat/completions', {
      method: 'POST',
      headers: { Authorization: `Bearer ${openaiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model,
        messages: [
          { role: 'system', content: INSTRUCTIONS },
          { role: 'user', content: [{ type: 'text', text: prompt }, filePart] }
        ],
        response_format: { type: 'json_schema', json_schema: { name: 'supplier_invoice', strict: true, schema: SCHEMA } }
      })
    });
    if (!aiRes.ok) {
      console.error('OpenAI error', aiRes.status, await aiRes.text());
      const msg = aiRes.status === 401 ? 'The OpenAI API key is not valid.'
        : aiRes.status === 429 ? 'OpenAI is busy or the account has no credit left. Try again shortly.'
        : 'The invoice could not be read. Please try again.';
      return json(502, { ok: false, error: msg });
    }
    const ai = await aiRes.json();
    const message = ai?.choices?.[0]?.message;
    if (!message?.content || message.refusal) return json(502, { ok: false, error: 'The invoice could not be read. Try a clearer photo.' });
    const inv = JSON.parse(message.content);

    // Lines this supplier has been matched before override the AI's guess.
    const supplierKey = aliasKey(inv.supplier);
    const productIds = new Set(products.map((p) => p.id));
    const aliases = new Map<string, { target: string; product_id: string | null }>();
    if (supplierKey) {
      const { data } = await admin.from('supplier_item_aliases')
        .select('item_key, target, product_id').eq('supplier_key', supplierKey);
      (data ?? []).forEach((a: { item_key: string; target: string; product_id: string | null }) => aliases.set(a.item_key, a));
    }

    const lines = (inv.lines ?? []).map((l: Record<string, unknown>) => {
      const { product_ref, ...rest } = l;
      const learned = aliases.get(aliasKey(l.description));
      if (learned && (learned.target !== 'stock' || productIds.has(learned.product_id ?? ''))) {
        return { ...rest, target: learned.target, product_id: learned.product_id, confidence: 'learned' };
      }
      const productId = l.target === 'stock' ? refs.get(String(product_ref ?? '')) ?? null : null;
      return { ...rest, product_id: productId, confidence: l.target === 'stock' && !productId ? 'none' : l.confidence };
    });

    return json(200, {
      ok: true,
      invoice: {
        supplier: String(inv.supplier ?? '').trim(),
        invoice_no: String(inv.invoice_no ?? '').trim(),
        invoice_date: /^\d{4}-\d{2}-\d{2}$/.test(inv.invoice_date ?? '') ? inv.invoice_date : '',
        currency: String(inv.currency ?? '').trim().toUpperCase(),
        subtotal: inv.subtotal, tax: inv.tax, total: inv.total,
        notes: String(inv.notes ?? '').trim()
      },
      lines,
      model
    });
  } catch (error) {
    console.error('scan-invoice error', error);
    return json(500, { ok: false, error: 'Something went wrong while reading the invoice.' });
  }
});
