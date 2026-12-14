type Words = readonly [title: string, instruction: string];
type GuideAction = { en: Words; sw: Words; section?: string; permission?: string; focus?: string };
const step = (en: Words, sw: Words, section?: string, permission?: string, focus?: string): GuideAction =>
  ({ en, sw, section, permission, focus });

export const tourFunctions: Record<string, GuideAction[]> = {
  overview: [
    step(['Today’s totals', 'Check today’s sales, orders, purchases and expenses.'], ['Hesabu za leo', 'Angalia mauzo, oda, manunuzi na matumizi ya leo.'], undefined, undefined, 'totals'),
    step(['Purchases', 'See the purchase total. If no purchases are recorded, this can show an estimate.'], ['Manunuzi', 'Angalia jumla ya manunuzi. Bila rekodi za manunuzi, unaweza kuona makadirio.'], undefined, undefined, 'purchases'),
    step(['Profit', 'See what remains after subtracting product costs and business expenses from sales.'], ['Faida', 'Hapa unaona kilichobaki baada ya kutoa gharama za bidhaa na matumizi kwenye mauzo.'], undefined, undefined, 'profit'),
    step(['Business expenses', 'This card shows what the business spent, such as rent or transport.'], ['Matumizi', 'Hapa unaona pesa biashara imetumia, kama kodi ya pango au nauli.'], undefined, undefined, 'expenses'),
    step(['Unpaid customer balances', 'See the amount customers still owe on their sales.'], ['Madeni yanayodaiwa', 'Hapa unaona pesa ambazo wateja bado hawajalipa.'], undefined, undefined, 'dues'),
    step(['Choose a period', 'Tap Today, 1 Week, 1 Month, 3 Months or 1 Year to change the sales and purchases chart.'], ['Chagua muda wa grafu', 'Bonyeza Leo, Wiki 1, Mwezi 1, Miezi 3 au Mwaka 1 kuona mauzo na manunuzi ya muda huo.'], undefined, undefined, 'period'),
    step(['Top selling products', 'See which products sold the most in the period you chose.'], ['Bidhaa zinazoongoza kwa mauzo', 'Angalia bidhaa zilizouzwa zaidi kwa muda uliochagua.'], undefined, undefined, 'top-sellers'),
    step(['Low stock alerts', 'See which products are running low and may need to be reordered.'], ['Stock ya tahadhari', 'Angalia bidhaa zinazokaribia kuisha ili ujue zipi za kuagiza tena.'], undefined, undefined, 'low-stock'),
  ],
  pos: [
    step(['Sell products', 'Search by name or scan the barcode. Tap the product to add it to the sales cart.'], ['Kuuza bidhaa', 'Tafuta bidhaa kwa jina au skani barcode. Gusa bidhaa kuiweka kwenye kapu la mauzo.'], undefined, undefined, 'search'),
    step(['Check the cart', 'Check the items and quantities before you take payment.'], ['Kagua kapu la mauzo', 'Kagua bidhaa na idadi yake kabla ya kupokea malipo.'], undefined, 'pos.write', 'cart'),
    step(['Open payment', 'After adding products, tap Checkout to open payment.'], ['Fungua malipo', 'Ukimaliza kuweka bidhaa, bonyeza kitufe hiki kufungua malipo.'], undefined, 'pos.write', 'checkout'),
    step(['Customer name', 'Enter the customer’s name if you need it on the sale.'], ['Jina la mteja', 'Andika jina la mteja hapa kama linahitajika kwenye mauzo.'], 'checkout', 'pos.write', 'customer'),
    step(['Choose a payment method', 'Select how the customer paid, then enter the amount received.'], ['Chagua njia ya malipo', 'Chagua njia aliyotumia mteja, kisha weka kiasi alicholipa.'], 'checkout', 'pos.write', 'methods'),
    step(['Confirm and give a receipt', 'Check the amount before confirming. After payment, print or send the receipt.'], ['Thibitisha malipo na toa risiti', 'Kagua kiasi kabla ya kuthibitisha. Malipo yakikamilika, chapisha au tuma risiti.'], 'checkout', 'pos.write', 'confirm'),
  ],
  'sales-list': [
    step(['Find a sale', 'Search for a sale. Open it to check items, totals and the receipt.'], ['Tafuta mauzo', 'Fungua mauzo uone bidhaa, jumla na risiti.'], 'sales', undefined, 'search'),
    step(['Check unpaid sales', 'Open a sale with a balance to see what the customer owes.'], ['Angalia deni', 'Fungua mauzo ambayo hayajalipwa yote uone kiasi kilichobaki.'], 'debts'),
    step(['Record a payment', 'Open the sale with a balance and enter what the customer paid.'], ['Weka malipo', 'Fungua mauzo yenye deni, kisha weka kiasi alicholipa mteja.'], 'debts', 'pos.write'),
    step(['Settlements', 'Check amounts already collected.'], ['Malipo yaliyopokelewa', 'Angalia malipo ambayo tayari yameingizwa.'], 'settlement'),
    step(['Find an invoice', 'Open Documents to find invoices and proforma invoices.'], ['Tafuta ankara', 'Fungua Nyaraka uone invoice na proforma invoice.'], 'documents', undefined, 'documents-search'),
  ],
  products: [
    step(['Product list', 'Search for a product. Open it to see the price and stock.'], ['Orodha ya bidhaa', 'Tafuta bidhaa, kisha ifungue uone bei na idadi iliyopo.'], 'catalog', undefined, 'search'),
    step(['Add a product', 'Tap Add Product. Enter the name, unit, cost, selling price and opening stock.'], ['Ongeza bidhaa', 'Weka jina, kipimo, bei ya kununua, bei ya kuuza na idadi ya kuanzia.'], 'add-product', 'products.write'),
    step(['Edit a product', 'Open the three-dot menu beside a product, choose Edit Item, then save your changes.'], ['Badili bidhaa', 'Bonyeza nukta tatu pembeni ya bidhaa, chagua kuhariri, kisha hifadhi.'], 'catalog', 'products.edit', 'edit-product'),
    step(['Remove a product', 'Use the product’s three-dot menu. Check the name before confirming removal.'], ['Futa bidhaa', 'Tumia menyu ya nukta tatu. Hakikisha ni bidhaa sahihi kabla ya kuthibitisha.'], 'catalog', 'products.edit', 'remove-product'),
    step(['Update stock', 'Open the product’s menu to add, adjust or transfer stock.'], ['Badili idadi ya bidhaa', 'Fungua menyu ya bidhaa ili kuongeza, kusahihisha au kuhamisha bidhaa.'], 'catalog', 'products.write', 'adjust'),
    step(['Categories', 'Open a category to see products of the same type.'], ['Makundi', 'Fungua kundi uone bidhaa za aina moja.'], 'category'),
    step(['Brands', 'Open a brand to find its products.'], ['Chapa', 'Chagua chapa uone bidhaa zake.'], 'brand'),
    step(['Barcode labels', 'Select products and label quantities, then preview before printing.'], ['Lebo za barcode', 'Chagua bidhaa na idadi ya lebo. Kagua kabla ya kuchapisha.'], 'labels', undefined, 'labels-search'),
  ],
  __more__: [
    step(['More menus', 'Find Purchases, Expenses, Reports and Settings here.'], ['Menyu nyingine', 'Hapa utapata Manunuzi, Matumizi, Ripoti na Mipangilio.']),
  ],
  'purchases-list': [
    step(['Find a purchase', 'Search by supplier, product or reference number.'], ['Tafuta manunuzi', 'Tafuta kwa jina la msambazaji, bidhaa au namba ya kumbukumbu.'], 'history', undefined, 'history'),
    step(['Record a purchase', 'Open the buying till. Add the supplier, products, quantity and cost.'], ['Weka manunuzi', 'Chagua msambazaji, kisha weka bidhaa, idadi na bei ya kununua.'], 'till', 'purchases.write', 'till'),
    step(['Record the payment', 'Enter how much you paid and the payment method. Check the total before saving.'], ['Weka malipo ya manunuzi', 'Weka kiasi ulicholipa na njia ya malipo. Kagua jumla kabla ya kuhifadhi.'], 'till', 'purchases.write', 'payment'),
  ],
  suppliers: [
    step(['Suppliers', 'Open a supplier’s record to see their contact details.'], ['Wasambazaji', 'Fungua jina la msambazaji uone mawasiliano yake.'], 'suppliers'),
    step(['Add a supplier', 'Tap Add Supplier. Save their name and phone number.'], ['Ongeza msambazaji', 'Weka jina na namba ya simu, kisha hifadhi.'], 'suppliers', 'suppliers.write', 'add'),
    step(['Customer list', 'Open a customer to see their purchases and contact details.'], ['Orodha ya wateja', 'Fungua jina la mteja uone manunuzi na mawasiliano yake.'], 'customers'),
    step(['Supplier performance', 'See purchases and payments for each supplier.'], ['Historia ya msambazaji', 'Angalia manunuzi na malipo ya kila msambazaji.'], 'performance'),
  ],
  expenses: [
    step(['Check expenses', 'Use the list to find an expense and see its amount and receipt.'], ['Angalia matumizi', 'Fungua matumizi uone kiasi na risiti.'], 'list', undefined, 'table'),
    step(['Add an expense', 'Enter the amount, date and category. Attach a receipt if you have one.'], ['Weka matumizi', 'Weka kiasi, tarehe na kundi. Ongeza risiti kama unayo.'], 'add', 'expenses.write', 'amount'),
    step(['Edit an expense', 'Use the pencil or three-dot menu beside an expense. Correct the details and save.'], ['Badili matumizi', 'Tumia alama ya penseli au menyu ya nukta tatu. Rekebisha taarifa kisha hifadhi.'], 'list', 'expenses.edit', 'edit-expense'),
    step(['Delete an expense', 'Use Delete or open the three-dot menu. Check the record before confirming.'], ['Futa matumizi', 'Chagua kufuta, au fungua menyu ya nukta tatu. Hakikisha ni rekodi sahihi kabla ya kuthibitisha.'], 'list', 'expenses.edit', 'delete-expense'),
    step(['Expense categories', 'Use categories like rent and transport to group expenses.'], ['Makundi ya matumizi', 'Panga matumizi kwa aina, kama pango au usafiri.'], 'categories', undefined, 'groups'),
  ],
  reports: [
    step(['Pick dates', 'Open the calendar to choose the dates you want to check.'], ['Chagua tarehe za ripoti', 'Bonyeza kalenda uchague tarehe za kuanza na kumaliza.'], undefined, undefined, 'dates'),
    step(['Search a report', 'Type what you want to find in the selected report.'], ['Tafuta kwenye ripoti', 'Andika unachotafuta kwenye ripoti uliyochagua.'], 'filters'),
    step(['Profit and loss', 'Compare revenue and costs to see whether you made a profit.'], ['Faida na hasara', 'Linganisha mapato na gharama ujue kama umepata faida au hasara.'], 'p&l', 'reportsProfitCogs.read', 'body-p&l'),
    step(['Sales', 'Check what you sold and open a sale to see its details.'], ['Mauzo', 'Angalia ulichouza. Fungua mauzo uone taarifa zake.'], 'sales-report', undefined, 'body-sales-report'),
    step(['Inventory', 'Check quantities and the value of stock.'], ['Bidhaa zilizopo', 'Angalia idadi na thamani ya bidhaa zilizopo.'], 'inventory', undefined, 'body-inventory'),
    step(['Expenses', 'See how much the business spent in the period you chose.'], ['Matumizi', 'Angalia biashara imetumia kiasi gani kwa tarehe ulizochagua.'], 'expenses', undefined, 'body-expenses'),
    step(['Money and bank', 'Review balances and money moving in or out.'], ['Pesa na benki', 'Angalia salio na pesa zilizoingia au kutoka.'], 'money-bank', undefined, 'body-money-bank'),
    step(['Product audit', 'Review changes made to products.'], ['Historia ya bidhaa', 'Angalia mabadiliko yaliyofanywa kwenye bidhaa.'], 'product-monitoring', undefined, 'body-product-monitoring'),
    step(['Deliveries', 'Check deliveries and related payments.'], ['Usafirishaji', 'Angalia mizigo iliyopelekwa na malipo yake.'], 'deliveries', undefined, 'body-deliveries'),
    step(['Purchases', 'Check what you bought and how much it cost.'], ['Manunuzi', 'Angalia bidhaa ulizonunua na gharama zake.'], 'purchases-report', undefined, 'body-purchases-report'),
    step(['Stock adjustments', 'Check when stock changed, by how much and why.'], ['Mabadiliko ya idadi', 'Angalia idadi iliyobadilika, lini na kwa sababu gani.'], 'stock-adjustment', undefined, 'body-stock-adjustment'),
    step(['Download a report', 'In a report with a download button, check your dates first, then download.'], ['Pakua ripoti', 'Kagua tarehe, kisha bonyeza kitufe cha kupakua kama kipo.'], 'sales-report', undefined, 'pdf'),
  ],
  deliveries: [
    step(['Delivery list', 'Open a delivery to see the customer and its status.'], ['Orodha ya mizigo', 'Fungua mzigo uone mteja na kama umefika.'], 'queue'),
    step(['Riders', 'Open Riders to see who is assigned to deliver orders.'], ['Wasafirishaji', 'Angalia nani anapeleka oda.'], 'riders'),
    step(['Delivery notes', 'Open a note to print or share it.'], ['Hati ya mzigo', 'Fungua hati ili kuichapisha au kuituma.'], 'notes'),
    step(['Delivery payments', 'Check delivery income, expenses and amounts still due.'], ['Malipo ya usafirishaji', 'Angalia pesa zilizopokelewa, zilizotumika na zinazodaiwa.'], 'accounting'),
  ],
  'cash-bank-matrix': [
    step(['Check balances', 'See how much is in cash, bank and other payment accounts.'], ['Angalia salio', 'Angalia pesa taslimu, za benki na za akaunti nyingine.'], 'overview', 'cashAndBank.read'),
    step(['Accounts', 'Open an account to see its balance and entries.'], ['Akaunti', 'Fungua akaunti uone salio na miamala yake.'], 'accounts', 'cashAndBank.read'),
    step(['Transfer money', 'Choose the two accounts. Enter the amount, then check it before confirming.'], ['Hamisha pesa', 'Chagua pesa zitoke wapi na ziende wapi. Kagua kiasi kabla ya kuthibitisha.'], 'transfer', 'fundTransfers.write'),
    step(['Transaction history', 'Check recorded movements against each account’s balance.'], ['Historia ya miamala', 'Linganisha pesa zilizoingia na kutoka na salio la akaunti.'], 'audit', 'cashAndBank.read'),
  ],
  forecasting: [
    step(['Choose a period', 'Compare the forecasts for one month, three months or one year.'], ['Chagua kipindi', 'Angalia makadirio ya mwezi mmoja, miezi mitatu au mwaka.'], undefined, undefined, 'period'),
    step(['Plan what to buy', 'Use past sales to plan stock. A forecast is an estimate, not actual sales.'], ['Panga cha kununua', 'Tumia makadirio kupanga bidhaa utakazonunua. Kama hakuna makadirio bado, anza kuyatengeneza.'], undefined, undefined, 'stock'),
  ],
  'staff-members': [
    step(['Staff list', 'Open a staff member’s profile to see their role and access.'], ['Orodha ya wafanyakazi', 'Fungua jina la mfanyakazi uone jukumu na ruhusa zake.'], 'list', undefined, 'directory'),
    step(['Add a staff member', 'Add their details, choose a role and set up their sign-in if needed.'], ['Ongeza mfanyakazi', 'Weka taarifa zake, chagua jukumu na andaa akaunti yake ikihitajika.'], 'register', 'settings.write', 'login'),
    step(['Staff reports', 'Use Reports to check available staff activity.'], ['Shughuli za wafanyakazi', 'Fungua Ripoti uone shughuli za wafanyakazi.'], 'reports'),
  ],
  branches: [
    step(['Switch branch', 'Use the branch picker to open another branch you can access.'], ['Badili tawi', 'Chagua tawi jingine kwenye menyu ya matawi.']),
    step(['Branch details', 'Open a branch to see its name, address and branding.'], ['Taarifa za tawi', 'Fungua tawi uone jina, anwani na nembo yake.'], undefined, undefined, 'search'),
    step(['Add a branch', 'If your package allows it, add a branch from the Branches page.'], ['Ongeza tawi', 'Kama kifurushi chako kinaruhusu, ongeza tawi hapa.'], undefined, 'settings.write', 'add'),
  ],
  settings: [
    step(['Business details', 'Set your business name, address, phone number and currency.'], ['Taarifa za biashara', 'Weka jina la biashara, anwani, simu na sarafu.'], 'account', 'settings.write'),
    step(['Business logo', 'In Account Settings, upload your logo and save the change.'], ['Nembo ya biashara', 'Pakia nembo yako hapa, kisha hifadhi.'], 'logo', 'settings.write'),
    step(['Payment methods', 'Add the ways customers pay you, such as cash or mobile money.'], ['Njia za malipo', 'Weka njia unazopokea malipo, kama pesa taslimu au pesa za simu.'], 'payment', 'settings.write'),
    step(['Products and units', 'Set how you measure and organize your products.'], ['Bidhaa na vipimo', 'Weka vipimo na jinsi ya kupanga bidhaa zako.'], 'product-store', 'settings.write'),
    step(['Invoice settings', 'Choose the details and terms shown on invoices.'], ['Mipangilio ya invoice', 'Chagua taarifa na masharti yatakayoonekana kwenye invoice.'], 'invoice-settings', 'settings.write'),
    step(['Staff access', 'Choose what each staff role can open or edit.'], ['Ruhusa za wafanyakazi', 'Chagua sehemu ambazo kila mfanyakazi anaweza kufungua au kubadili.'], 'roles', 'settings.write'),
    step(['Alerts and reports', 'Choose which alerts and reports you want to receive.'], ['Taarifa na ripoti', 'Chagua taarifa na ripoti unazotaka kupokea.'], 'notifications', 'settings.write'),
    step(['Branches', 'Review your branches if your plan includes them.'], ['Matawi', 'Angalia matawi yako kama kifurushi chako kinaruhusu.'], 'branches'),
    step(['Take a tour', 'Come back to Settings to start this guide again.'], ['Rudia mwongozo', 'Rudi Mipangilio ili kuanza mwongozo tena.']),
  ],
  'subscription-modal': [
    step(['See available plans', 'Compare the monthly packages before choosing one.'], ['Angalia vifurushi', 'Linganisha vifurushi vya mwezi kabla ya kuchagua.'], 'subscription-plans', undefined, 'plans'),
    step(['Renew or change plans', 'Choose a package to see the payment options. The guide won’t make a payment.'], ['Huisha au badili kifurushi', 'Chagua kifurushi uone njia za kulipia. Mwongozo huu haufanyi malipo.'], 'subscription-plans', undefined, 'continue'),
  ],
};
