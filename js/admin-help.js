/* Training text for the admin area. One source for the in-app help (admin.js)
   and the printable guide (admin-guide.html). Text wrapped in **double stars** is shown in bold.
   Keep button names here identical to the buttons in admin.js. */
'use strict';

window.TACOA_HELP = {
  start: {
    title: 'Getting started',
    intro: 'How to get into the admin area and stay informed.',
    tasks: [
      { title: 'Sign in', steps: [
        'Go to **tacoatrading.com/admin.html**.',
        'Enter the email and password you were given and press **Sign in**. Only accounts set up as admin can get in.'
      ] },
      { title: 'Install it as an app (recommended)', steps: [
        'Android or computer: press **Install app** in the top bar.',
        'iPhone or iPad: open the page in Safari, tap **Share**, then **Add to Home Screen**.',
        'Open Tacoa Admin from the home screen or Start menu from now on.'
      ] },
      { title: 'Turn on alerts', steps: [
        'Press **Turn on alerts** in the top bar and allow notifications.',
        'You will now be told when a new website enquiry or job application arrives, even when the app is closed.',
        'Do this on every phone or computer you use. On iPhone it only works from the home screen app.'
      ] },
      { title: 'Signing out', steps: [
        'Press **Sign out** when you finish on a shared or borrowed device.',
        'Signing out also turns alerts off on that device.'
      ] }
    ],
    tips: [
      'An orange number on the **Enquiries** or **Careers** tab shows how many are still marked "new".',
      'After every save, a message appears at the bottom of the screen: green means it worked, red explains what to fix.',
      'Prefer a dark screen? Press the moon button in the top bar (or on the sign-in page). Press the sun to go back. Each phone or computer remembers its own choice.'
    ]
  },

  rules: {
    title: 'Golden rules',
    intro: 'Five things to remember so the stock and the accounts stay correct.',
    tips: [
      '**Nothing is ever deleted.** If you enter something wrong, press **Void** on it and type the reason. Stock and money are reversed and the reason is kept in the Voids log under Accounting. Then enter it again correctly.',
      '**Stock only changes through Purchases, Sales, Fabrication and Breakages & Loss.** You cannot type a stock figure in Inventory. This keeps the books matching the shelf.',
      '**Units:** glass is counted in square metres (sqm), aluminium profiles in metres (m) and accessories in pieces. You enter sheets, lengths, pieces or cut sizes; the app does the maths.',
      '**Quotes do not touch stock or money** until you record that the customer has paid.',
      '**Record things the same day they happen:** every sale, delivery, breakage and expense.'
    ]
  },

  routine: {
    title: 'Daily routine',
    intro: 'A simple checklist for each working day.',
    tasks: [
      { title: 'Every day', steps: [
        'Open **Overview**: check new enquiries and the Low stock list.',
        '**Enquiries**: reply to new ones and change their status.',
        '**Sales**: record every counter sale as it happens and send the receipt.',
        '**Purchases**: record deliveries from suppliers when they arrive.',
        '**Breakages & Loss**: record any broken or missing stock.',
        '**Fabrication**: move jobs to the next step and record payments.',
        '**Accounting**: add expenses paid today (transport, fuel, rent...) with the right category. Pay wages from **Staff**.'
      ] },
      { title: 'Every month', steps: [
        '**Accounting**: press **Last month** to see the profit and loss for the month just ended.',
        'Do a stock count and fix any differences with a **Stock count correction** in Breakages & Loss.'
      ] }
    ]
  },

  overview: {
    title: 'Overview',
    intro: 'A snapshot of this month. Nothing can be changed on this page.',
    tasks: [
      { title: 'What the boxes mean', steps: [
        '**Sales this month**: counter sales (receipts) since the 1st of the month.',
        '**Fabrication received**: money paid on fabrication jobs, and how many jobs are in progress.',
        '**Net profit this month**: what is left after cost of goods, materials, breakages and expenses. Green is a profit, red a loss.',
        '**Stock value (at cost)**: what the stock on the shelf cost to buy. Retail value is what it would sell for.',
        '**Write-offs this month**: the cost of breakages and losses.',
        '**New enquiries**: website enquiries still waiting for a reply.'
      ] },
      { title: 'Low stock', steps: [
        'Lists products at or below their reorder level. Red means none left, orange means running low.',
        'Order more, then record the delivery under **Purchases**.'
      ] }
    ]
  },

  inventory: {
    title: 'Inventory',
    intro: 'The list of products you sell, what they cost and what you charge.',
    tasks: [
      { title: 'Add a new product', steps: [
        'Choose the **Type**: Glass (sqm), Aluminium profile (metres) or Accessory (pieces).',
        'Enter the **Product name**, **Category** and, if it matters, the **Colour / finish**.',
        'Enter the cost and the prices. Glass has a **Whole-sheet price** in whole dollars (e.g. 47) and a cut-to-size price per sqm. Profiles with a full length have a **Full-length price** in whole dollars and a cut-to-length price per metre. Profiles without a length have a price per metre. Accessories have a price each. The form shows what the sheet or length price works out to per sqm or metre.',
        'Glass: enter the **Sheet width** and **Sheet height** in mm. Profiles: enter the **Full length** in mm (e.g. 6000). Leave it blank for items sold only by the metre, such as rubbers and seals.',
        '**Reorder level**: when stock falls to this amount it appears under Low stock.',
        '**Opening stock**: how much is already on the shelf. Enter 0 if none.',
        'Press **Add product**.'
      ] },
      { title: 'Change a price or details', steps: [
        'Find the product in the **Products** list and press **Edit**.',
        'Change what you need and press **Save changes** (or **Cancel**).'
      ] },
      { title: 'Remove a product', steps: [
        '**Archive**: hides a product you no longer stock from sales, quotes, jobs and purchases. Its history stays and it still counts in past reports. To bring it back, choose **Show** → **Archived products** and press **Restore**.',
        '**Delete**: only for a product added by mistake that has never been bought, sold, quoted, used on a job or written off. Press **Delete**, type the reason and confirm. The reason is kept in the Voids log under Accounting.',
        'If Delete says the product has history, use Archive instead.'
      ] }
    ],
    tips: [
      'You cannot change the stock figure here. To fix a count after a stocktake, use **Breakages & Loss** → **Stock count correction**.',
      'Use **Show** above the list to see only glass, profiles or accessories.',
      '**Margin** is the share of the selling price that is profit.'
    ]
  },

  sales: {
    title: 'Sales',
    intro: 'Record counter sales and give the customer a receipt. Stock is taken out and the sale is added to the accounts straight away.',
    tasks: [
      { title: 'Record a sale', steps: [
        'Enter the customer name, phone and email. All are optional; leave them blank for a walk-in customer. The phone is needed to send the receipt on WhatsApp.',
        'Under **Items**, tap the product tile. Type in **Search products** (e.g. grey 4) or tap **Glass**, **Aluminium profiles** or **Accessories** to find it quickly. Pressing Enter in the search picks the first match.',
        'Choose how it is **Sold as**: whole sheets or cut to size (glass), full lengths or cut to length (profiles). Accessories are sold in pieces.',
        'Enter the number of sheets, lengths or pieces, or the cut size in mm and the number of pieces.',
        'The price fills in from Inventory. Whole sheets and full lengths use the **Price per sheet** or **Price per length** (always whole dollars), so 3 sheets at $47 is exactly $141. Change it only if you agreed a different price. The line underneath shows the quantity and amount.',
        'Press **Add item**. Repeat for every item. Press **Remove** to take an item off.',
        'If you are delivering, enter the **Delivery fee**. It shows as its own line on the receipt and is added to the total.',
        'Check the **Total**, then press **Complete sale & create receipt**.'
      ] },
      { title: 'Give the customer the receipt', steps: [
        'The receipt opens at the top of the page after the sale.',
        '**Download PDF** to print or save it.',
        '**Send on WhatsApp**: on a phone choose WhatsApp in the share menu. On a computer the PDF is saved and the customer\u2019s chat opens; attach the PDF with the paperclip.',
        '**Email receipt**: check the address and press the button.'
      ] },
      { title: 'Find an old receipt', steps: [
        'In **Receipts**, type a receipt number (e.g. TAC-000123), name, phone or email in **Search**, or pick dates, and press **Apply**.',
        'Press **View** to open it.'
      ] },
      { title: 'Fix a wrong sale', steps: [
        'Open the receipt with **View** and press **Void receipt**.',
        'Type why it is wrong and confirm. The items go back into stock and the sale is removed from the accounts.',
        'Record the sale again correctly.'
      ] }
    ],
    tips: [
      'The app will not let you sell more than is in stock. If it says there is not enough, check the delivery was recorded under Purchases.',
      'A cut piece cannot be bigger than a full sheet or length.'
    ]
  },

  quotes: {
    title: 'Quotes',
    intro: 'Price up glass, aluminium and accessories before the customer buys. A quote does not take stock and is not a sale.',
    tasks: [
      { title: 'Create a quote', steps: [
        'Enter the customer name, phone and email, and how many days the quote is **Valid for**.',
        'Add the items exactly as in Sales, then press **Add item** for each.',
        'Enter a **Delivery fee** if you will deliver. It is shown as its own line and carried onto the receipt when the customer pays.',
        'Add **Notes** if needed (cutting, payment terms). They are printed on the quote.',
        'Press **Create quote**.'
      ] },
      { title: 'Send the quote', steps: [
        'Use **Download PDF**, **Send on WhatsApp** or **Email quote** on the quote that opens.'
      ] },
      { title: 'When the customer pays', steps: [
        'Open the quote with **View** and press **Customer paid: record sale**.',
        'Stock is taken out, a receipt is created and the Sales page opens so you can send the receipt.'
      ] },
      { title: 'When the customer says no', steps: [
        'Open the quote and press **Mark declined**.'
      ] }
    ],
    tips: [
      'From an enquiry, press **Create quote** in Enquiries and the customer details are filled in for you.',
      'An open quote past its date shows as **Expired**. Create a new one if prices have changed.',
      'The terms & conditions printed on quotes can be changed at the bottom of this tab under **Terms & conditions on quotes**.',
      'Windows, doors and installation are quoted in **Fabrication**, not here.'
    ]
  },

  jobs: {
    title: 'Fabrication',
    intro: 'Windows, doors and other made-to-measure work, from quote to installation and payment.',
    tasks: [
      { title: 'Create a job and quote', steps: [
        'Enter a **Job title** (e.g. Kitchen windows and sliding door), the customer details and the site address.',
        'Under **What the customer pays for**, add each window, door, installation, **Delivery** or extra with its size, colour, quantity and **Price each**. Press **Add item** for each.',
        'Under **Materials and labour**, list the profiles, glass and accessories the job will use, and the labour cost. The customer never sees this part; it works out your estimated profit.',
        'Press **Create job & quote**, then send it with **Download quote PDF** or **Send on WhatsApp**.'
      ] },
      { title: 'Move the job along', steps: [
        '**Customer accepted**: the customer has agreed to the quote. You can still **Edit job**.',
        '**Start production**: all listed materials are taken out of stock now. The job can no longer be edited.',
        '**Mark ready**: the work is finished and ready to install or collect.',
        '**Mark completed (installed / collected)**: the job is done.'
      ] },
      { title: 'Record a payment', steps: [
        'Open the job, enter the **Amount**, **Method** and a **Note** (e.g. Deposit) and press **Record payment**. The first payment is filled in with the deposit from the terms (e.g. 50%); change it if the customer pays a different amount.',
        'Use **PDF** or **WhatsApp** next to the payment to give the customer a receipt for it.',
        'The **Balance due** shows what is still owed. A deposit on a quote also marks it accepted.'
      ] },
      { title: 'Need extra material during production', steps: [
        'Open the job and add it under **Need more material?**. It is taken from stock straight away.'
      ] },
      { title: 'Cancel a job', steps: [
        'Press **Cancel job** and type the reason.',
        'Payments are not refunded automatically: void them, or record the refund as an expense in Accounting.',
        'Unused material that was already taken can be put back with a **Stock count correction**.'
      ] },
      { title: 'Change the terms & conditions or deposit', steps: [
        'At the bottom of the Fabrication tab, open **Terms & conditions on fabrication quotes and orders**.',
        'Edit the terms (one per line) and the **Deposit** %, then press **Save terms**. {deposit} in the text is replaced with the deposit %.',
        'They are printed on every fabrication quote and order PDF made after saving.'
      ] }
    ],
    tips: [
      'Use the **Status** filter (e.g. Open) and **Search** to find jobs by number, title, customer or address.',
      'The app warns you if you mark a job completed while the customer still owes money.'
    ]
  },

  purchases: {
    title: 'Purchases',
    intro: 'Record stock delivered by suppliers. This is how stock goes up. You can type a delivery in, or scan the supplier\u2019s invoice and let it fill everything in for you.',
    tasks: [
      { title: 'Scan a supplier invoice', steps: [
        'Under **Scan a supplier invoice**, take a photo of the invoice (flat, in good light, all of it in the picture) or choose its PDF, then press **Read invoice**. Reading takes up to a minute.',
        'Check the **Supplier**, **Invoice number**, **Invoice date**, **Invoice total** and **Tax / VAT** at the top against the paper invoice.',
        'For **Tax**, choose **Add to the stock cost** (normal), **Record as an expense**, or **Leave out** if the business claims the VAT back.',
        'Check every line. **Goes to** is the product it will be added to, or **Expense** for things like transport and labour, or **Leave out**. Lines marked **No match**, **Unsure** or **Please check** need your attention.',
        'Check the **Qty** and what it is **Counted in** (whole sheets or sqm, full lengths or metres, pieces). The **Result** column shows exactly what will be added to stock and the cost per unit.',
        'If the invoice has a product you don\u2019t stock yet, choose **+ Add as a new product\u2026** in Goes to.',
        'The box at the bottom must say it **matches the invoice total**. Then press **Confirm & record**. Nothing is recorded before this.',
        'Wrong scan? Press **Discard** and nothing is recorded.'
      ] },
      { title: 'Receive a delivery', steps: [
        'Choose the **Product**.',
        'Enter how much arrived: sqm for glass, number of lengths for profiles, number of pieces for accessories.',
        'Enter the cost (per sqm, per length or each), the **Supplier** and the **Date received** (the day the stock arrived).',
        'Press **Receive stock**.'
      ] },
      { title: 'Fix the date of a delivery', steps: [
        'Find it in **Purchase history** and press **Change date**.',
        'Choose the **Date received**, type the reason and press **Change date**. Stock, cost and amounts stay the same; it only moves to the right month.',
        'Scanned supplier invoices are dated on the invoice date automatically.'
      ] },
      { title: 'Fix a wrong delivery', steps: [
        'Find it in **Purchase history**, press **Void** and type the reason, then enter it again correctly.',
        'A whole scanned invoice can be voided from **Supplier invoices**: every stock line and expense from it is reversed, and you can scan it again.',
        'A delivery cannot be voided if some of that stock has already been sold. Use a Stock count correction instead.'
      ] }
    ],
    tips: [
      'The product cost is updated to the average of the old stock and the new delivery, so profit figures stay accurate.',
      'If a product does not exist yet, add it in **Inventory** first with opening stock 0.',
      'Scanning learns: once you have matched a supplier\u2019s wording to a product, the next invoice from that supplier is matched the same way (**Matched before**).',
      'The same invoice number from the same supplier cannot be recorded twice. The original photo or PDF is kept under **Supplier invoices** (**Open**).',
      'Everything is recorded in US dollars. If an invoice is in another currency, convert the amounts before confirming.'
    ]
  },

  adjustments: {
    title: 'Breakages & Loss',
    intro: 'Record stock that is broken, missing, returned, or wrong after a stock count.',
    tasks: [
      { title: 'Record an adjustment', steps: [
        'Choose the **Product** and the **Type**:',
        '**Breakage** or **Loss / theft**: removes the stock and counts its cost as a loss in the accounts.',
        '**Customer return (back in stock)**: puts the stock back. Record any refund in Accounting as an expense.',
        '**Stock count correction (+/\u2212)**: fixes the count after a stocktake. Use a minus number to remove stock. No money is recorded.',
        'Enter the **Quantity** and a short **Reason**, then press **Record**.'
      ] }
    ],
    tips: [
      'Entered something wrong? Press **Void** in the history and type the reason.',
      'Record breakages on the day they happen so the monthly profit is right.'
    ]
  },

  accounting: {
    title: 'Accounting',
    intro: 'Profit and loss for any period, what the money was spent on, plus expenses and other income.',
    tasks: [
      { title: 'See the profit', steps: [
        'Press **This month**, **Last month**, **This year** or **All time**, or pick dates and press **Apply**.',
        'The **Profit & loss** table shows sales, cost of goods, fabrication, breakages and expenses down to **Net profit**.',
        'The **Expenses by category** table below it shows where the money went (wages, rent, transport...).'
      ] },
      { title: 'Add an expense or other income', steps: [
        'Choose **Expense** or **Other income**.',
        'For an expense, choose the **Category** (Wages, Rent, Transport & delivery, Fuel, Job materials...). Use **Other** only if nothing fits.',
        'Enter the **Amount**, the **Date paid** (the date on the receipt) and a clear **Description** (e.g. Fuel for delivery to Gweru).',
        'Add a photo or PDF of the receipt under **Receipt photo or PDF**. It is kept with the entry; press **Receipt** in the Ledger to see it.',
        'Press **Add entry**.',
        'Pay staff from the **Staff** tab instead: it records the wages expense for you and keeps each person\u2019s pay history.'
      ] },
      { title: 'Fix a wrong expense', steps: [
        'Find it in the **Ledger**, press **Void** and type the reason. An opposite entry is added so it no longer counts.',
        'Then add it again correctly.',
        'Expenses that came from a scanned supplier invoice are voided with the whole invoice under **Purchases > Supplier invoices**.'
      ] }
    ],
    tips: [
      'The **Ledger** lists every money entry in the period. The **Voids log** shows everything that was voided, and **Date changes** every purchase moved to another date: when, by whom and why.',
      'Stock bought is shown below the table. It only becomes a cost when the stock is sold.'
    ]
  },

  staff: {
    title: 'Staff',
    intro: 'Your employees, paying wages, and the history of every wage payment.',
    tasks: [
      { title: 'Add an employee', steps: [
        'Press **Add employee**.',
        'Enter their **Full name**, job title and phone, their **Usual pay** and how often they are **Paid** (monthly, fortnightly, weekly or daily).',
        'Press **Add employee**.'
      ] },
      { title: 'Pay wages', steps: [
        'Under **Pay wages**, check the **Pay period** (e.g. December 2026) and how they were **Paid by** (cash, bank transfer, EcoCash...).',
        'Everyone active is ticked with their usual pay. Untick anyone you are not paying now, and change an amount for overtime, deductions or an advance. Add a **Note** to explain.',
        '**Already paid for this period** means that person has a payment for the same period. Only pay them again if it is an extra payment.',
        'Check the total and press **Record wages**, then confirm.'
      ] },
      { title: 'Fix a wrong payment', steps: [
        'Find it under **Wage payments**, press **Void** and type the reason, then pay the correct amount under **Pay wages**.'
      ] },
      { title: 'Someone leaves', steps: [
        'Press **Mark as left**. They no longer appear under Pay wages, but their pay history is kept. **Re-activate** brings them back.'
      ] }
    ],
    tips: [
      'Every wage payment appears in **Accounting** as a **Wages** expense, so the profit is always up to date.',
      'Choose a person under **Wage payments** to see everything they have been paid.'
    ]
  },

  leads: {
    title: 'Enquiries',
    intro: 'Messages sent from the contact form on the website.',
    tasks: [
      { title: 'Reply to an enquiry', steps: [
        'Press **Reply**, write your message under "Thank you for contacting\u2026" and press **Send reply**.',
        'It is sent from info@tacoatrading.com; the customer\u2019s answer arrives in that mailbox.',
        'No email address? Call the number shown (tap it on a phone).'
      ] },
      { title: 'Keep track', steps: [
        'Change the **Status**: new \u2192 contacted \u2192 won or lost.',
        'Only enquiries marked **new** are counted on the tab and in the Overview.'
      ] },
      { title: 'Turn an enquiry into work', steps: [
        '**Create quote**: for glass, aluminium and accessories. Opens Quotes with the details filled in.',
        '**Create job**: for windows, doors and installation. Opens Fabrication with the details filled in.'
      ] }
    ],
    tips: [
      'With alerts on you hear a chime and see a message when a new enquiry arrives while the app is open.'
    ]
  },

  careers: {
    title: 'Careers',
    intro: 'Job adverts on the website and the applications people send.',
    tasks: [
      { title: 'Post a vacancy', steps: [
        'Press **New vacancy**.',
        'Quickest: paste the whole advert into **Paste a full job advert** and press **Fill in the form**. Check every field.',
        'Or type it in. Lists such as responsibilities take one point per line.',
        'Set a **Closing date** (leave it empty for "open until filled") and **Status**: Open shows it on the website, Draft keeps it hidden.',
        'Press **Create vacancy**, then **Share on WhatsApp** to advertise it.'
      ] },
      { title: 'Review applications', steps: [
        'Press the number in the **Applications** column, or use the **Position** and **Status** filters.',
        'Open the CV and documents from the links. They work for one hour; reopen the tab for fresh links.',
        'Contact applicants by phone, **WhatsApp** or email from the Contact column.',
        'Change the **Status**: new \u2192 shortlisted \u2192 interviewed \u2192 hired or rejected.',
        'Choosing **rejected** opens a polite rejection email you can edit. Press **Send email & reject**, or **Reject without email**. If the applicant gave no email, you can send the message on WhatsApp instead.'
      ] },
      { title: 'Close a vacancy', steps: [
        'Press **Close** to hide it from the website. **Publish** puts it back (set a new closing date first if it has passed).'
      ] }
    ],
    tips: [
      'Each application is also emailed to you with its documents attached.',
      '**Delete** on an application removes it and its documents for good. Only delete when you no longer need them.'
    ]
  },

  practice: {
    title: 'Practice with your trainer',
    intro: 'Work through these with someone who knows the system and tick each one off. Practice entries are real records, so void them afterwards with the reason "Training practice".',
    checklist: [
      'Sign in, install the app and turn on alerts on your phone.',
      'Find a product in Inventory and say its stock, cost and price.',
      'Create a quote for 2 cut pieces of glass, download the PDF, then mark it declined. (Quotes do not change stock.)',
      'Record a sale of 1 accessory, send the receipt on WhatsApp to your own number, then void it with the reason "Training practice".',
      'Record a pretend delivery in Purchases, then void it.',
      'Record a breakage, then void it.',
      'Create a fabrication job with one window, one material and labour. Read the estimated profit, then cancel the job.',
      'Reply to an enquiry (or read one with your trainer) and change its status.',
      'In Accounting, show last month\u2019s net profit and find your voids in the Voids log.',
      'Sign out.'
    ]
  }
};

// Order of the printable guide.
window.TACOA_HELP_ORDER = ['start', 'rules', 'routine', 'overview', 'sales', 'quotes', 'jobs', 'purchases',
  'adjustments', 'inventory', 'accounting', 'staff', 'leads', 'careers', 'practice'];
