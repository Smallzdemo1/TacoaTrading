# Tacoa Supabase setup

This project now includes a minimal Supabase-backed lead capture and inventory foundation.

## 1) Create the database schema

In the Supabase SQL editor, run the contents of `supabase/schema.sql`.

## 2) Add the Edge Function

Create a new Supabase Edge Function called `submit-quote` and paste the contents of `supabase/functions/submit-quote/index.ts`.

## 3) Configure environment variables

In the Supabase dashboard, set these environment variables for the function:

- `SUPABASE_URL` = your project URL
- `SUPABASE_SERVICE_ROLE_KEY` = the service role key
- `RESEND_API_KEY` = optional alternative to SMTP
- `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM` = mailbox used to send (SMTP is tried first)
- `BUSINESS_EMAIL` = where lead emails are sent

## 4) Update the site config

Edit `js/supabase-config.js` and replace:

- `https://YOUR_PROJECT_REF.supabase.co`
- `YOUR_SUPABASE_ANON_KEY`

with your project URL and anon key.

## 5) Deploy the function

If using the Supabase CLI:

```bash
supabase login
supabase link --project-ref YOUR_PROJECT_REF
supabase functions deploy submit-quote
```

## 6) Admin area (`admin.html`)

Run `supabase/admin.sql` after `schema.sql` (or `supabase db query --linked -f supabase/admin.sql`). It adds admin-only access, atomic sale/purchase/breakage functions and the profit and loss report.

Then in the Supabase dashboard:

1. Authentication > Users > Add user: use an email listed in the `admins` table, set a password, tick Auto Confirm.
2. Authentication > Sign In / Providers: turn off "Allow new users to sign up".
3. To add another admin: `insert into public.admins (email) values ('name@example.com');` (lowercase).

Replying to enquiries from the Enquiries tab uses a second function, which reuses the same SMTP secrets and only accepts signed-in admins:

```bash
supabase functions deploy reply-lead
```

Emailing a sales receipt (Sales tab) uses `send-receipt`, deployed the same way. Receipts, their PDF and the WhatsApp share are generated in the browser; WhatsApp needs no server setup.

```bash
supabase functions deploy send-receipt
```

Quotes (Quotes tab, or "Create quote" on an enquiry) are emailed with `send-quote`. A quote changes nothing in stock or the accounts until you press "Customer paid: record sale", which turns it into a normal receipt.

```bash
supabase functions deploy send-quote
```

Mistakes are fixed with **Void**, never by deleting. Purchases, sales receipts, stock adjustments and job payments can be voided from their tab, however old they are. A reason is required. The void reverses the stock and money effect with an opposite ledger entry dated today. The original stays visible, crossed out, and the reason, who voided it and a snapshot are kept in the `voids` table (Accounting tab > Voids log). A purchase can't be voided once part of that stock has been sold. After changing `admin.sql`, re-run it and redeploy `send-receipt` and `send-quote`.

**Product types.** Each inventory product is Glass (stocked in sqm, sold as whole sheets or cut to size), Aluminium profile (stocked in metres, sold as full lengths of the product's length or cut to length; purchases are entered in lengths at a cost per length) or Accessory (whole pieces only). Colour/finish is stored per product, so each colour is its own product.

**Whole-sheet prices.** Glass, and profiles with a full length, store `inventory.whole_price` (whole dollars) as the authoritative price per sheet/length; `selling_price` is derived from it per sqm/metre. Whole sales and quote lines store `whole_qty` and `whole_price`, and their total is exactly `whole_qty × whole_price` (the sqm/metres taken from stock come from the product size). Cut-to-size lines still use the per-sqm/metre cut price.

**Fabrication (custom windows and doors).** The Fabrication tab manages jobs: Quote → Accepted → In production → Ready → Completed, or Cancelled with a reason. A job has priced lines for the customer (items with sizes and colour, installation, extras) and an internal list of materials plus a labour cost, which give the estimated profit. Materials leave stock only when production starts; extra material can be added later and leaves stock straight away. Deposits and part payments are recorded against the job (a payment on a quote also accepts it) and appear in the ledger as `job_payment`. Profit and loss counts fabrication as payments come in and as materials leave stock. Quotes, order confirmations and payment receipts are PDFs that can be downloaded or sent on WhatsApp. "Create job" on an enquiry pre-fills the customer.

Open `admin.html` and sign in.

**Careers.** `careers.html` lists open vacancies and shows each one at `careers.html?job=<id>` with an online application form (CV plus up to 5 more documents or photos; PDF, Word, JPG/PNG/WebP/HEIC, 5 MB each, 15 MB in total; large photos are shrunk in the browser first). Vacancies are written in the admin Careers tab, which can also fill the form from a pasted advert (Job Title:, Location:, About the Role, Key Responsibilities...). A vacancy is on the website while its status is Open and its closing date (Harare time) hasn't passed; Draft and Closed are hidden. Applications are sent to the `submit-application` function, which saves them in `job_applications`, stores the documents in the private `applications` storage bucket, emails them with the documents attached (to `CAREERS_EMAIL` if set, otherwise `BUSINESS_EMAIL`, using the same SMTP/Resend secrets) and sends a push alert to the admin app. In the Careers tab you can track each applicant's status, open their documents (one-hour signed links) and delete an application with its documents. A vacancy that has applications can only be closed, not deleted. Setting an application to Rejected offers an editable rejection email, sent by the admin-only `reply-application` function (same SMTP secrets, copy to `BUSINESS_EMAIL`, logged in `application_messages`); you can also reject without emailing. After changing `admin.sql`, re-run it, then:

```bash
supabase functions deploy submit-application
supabase functions deploy reply-application
```

**Scanning supplier invoices.** Purchases tab > Scan a supplier invoice. The photo or PDF is uploaded to the private `invoices` storage bucket and the `scan-invoice` function sends it, with the product list, to OpenAI, which returns the supplier, invoice number, date, totals and every line with a suggested product (or "expense" for transport, labour and other charges). The admin checks and corrects every line (product, quantity in sheets/sqm, lengths/metres or pieces, amount, and whether tax is added to the stock cost, recorded as an expense or left out) and presses Confirm & record. Only then does `post_supplier_invoice` record everything in one transaction, using the normal purchase and expense functions, and save it in `supplier_invoices` with a link to the file. The same invoice number from the same supplier can't be entered twice. Each confirmed line is remembered per supplier in `supplier_item_aliases`, so the next invoice from that supplier is matched the same way. A whole invoice can be voided (Supplier invoices > Void), which voids its purchases and reverses its expenses. Setup: create an API key at platform.openai.com (with billing enabled), re-run `admin.sql`, then:

```bash
supabase secrets set OPENAI_API_KEY=sk-...
supabase functions deploy scan-invoice
```

The model defaults to `gpt-5.4-mini` (a few cents per invoice); set the `OPENAI_MODEL` secret to use another OpenAI model that reads images and PDFs. Invoice images are sent to OpenAI to be read.

**Website prices.** `products.html` shows "from" prices (per full sheet, and the cut-to-size price per sqm) loaded by `js/prices.js` from `public_prices()`, the only inventory data visitors can read: name, type, size and selling prices of active products with a price, never stock or cost. Each product card lists its inventory ids in `data-products`, so renaming a product in the admin doesn't break it; a new product needs its id added to a card. A product with no selling price shows no price.

**Purchase dates.** Purchases have a date received (`record_purchase` `p_received_on`, up to a year back; `created_at` is the received date and `entered_at` when it was typed in); scanned supplier invoices use the invoice date. A purchase on the wrong date can be moved with **Change date** (`set_purchase_date`): the purchase and its ledger entry (`purchases.entry_id`) move together, stock and amounts don't change, and the change is logged in `date_changes` (shown in Accounting).

**Expenses, wages and staff.** Expenses entered in Accounting have a category (Wages, Rent, Transport & delivery, Fuel, Electricity/water/phone, Repairs, Tools & supplies, Job materials, Advertising, Bank charges, Taxes & levies, Other), a date paid (up to a year back; `created_at` is the paid date and `entered_at` when it was typed in) and an optional receipt photo/PDF (`receipt_path`, in the private `invoices` bucket; attached files can't be deleted); `expense_breakdown` gives the per-category totals shown under the profit and loss. Expenses and other income can be voided from the Ledger (`void_expense`): the original is marked voided and an opposite entry (`reversal_of`) is added, logged in `voids`. Expenses from a scanned supplier invoice are voided with the whole invoice. The Staff tab keeps the staff list (`employees`: name, job, phone, usual pay and how often) and records wages with `pay_wages`, which adds one Wages expense per person and a row in `wage_payments` (period, amount, method, note) for their pay history. A wrong payment is voided like any expense. People who leave are marked as left, not deleted. After changing `admin.sql`, re-run it.

**Admin app and alerts.** The admin is an installable app (`admin.webmanifest`, `admin-sw.js` scoped to `/admin`, icons in `assets/icons/`). Install it from the browser's install button (Android/Windows/Mac) or Safari's Share > Add to Home Screen (iPhone/iPad, iOS 16.4+). "Turn on alerts" stores the device's web-push subscription in `push_subscriptions`; `submit-quote` then sends a push to every device for each new enquiry (secrets `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT`; the public key is also in `js/supabase-config.js`). While the admin is open, new enquiries also arrive live (Supabase Realtime on `leads`) with a sound, and the count of "new" enquiries shows on the Enquiries tab and app icon. Signing out turns alerts off on that device.

## 7) Useful tables for the business

- `leads` — inbound quote requests
- `inventory` — product stock levels (glass, aluminium profiles, accessories)
- `purchases` — inventory purchased
- `sales` — inventory sold
- `stock_adjustments` — breakages, losses, returns
- `accounting_entries` — ledger-style accounting tracking
- `voids` — audit log of voided purchases, receipts, adjustments, job payments and supplier invoices (reason, who, when, snapshot)
- `supplier_invoices`, `supplier_item_aliases` — scanned supplier invoices (files in the private `invoices` storage bucket) and how each supplier's wording maps to products
- `employees`, `wage_payments` — staff list and every wage paid (each also a Wages expense in `accounting_entries`)
- `jobs`, `job_lines`, `job_materials`, `job_payments` — fabrication jobs, what the customer pays for, stock used, and payments received
- `vacancies`, `job_applications` — careers page vacancies and the applications received (documents in the private `applications` storage bucket)
- `application_messages` — emails sent to applicants from the Careers tab (e.g. rejections)

This gives you a real starting point for customer enquiries, stock control, and basic accounting without building a full custom ERP immediately.
