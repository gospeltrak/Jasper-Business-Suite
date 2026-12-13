type Words = readonly [title: string, instruction: string];
type GuideAction = { en: Words; sw: Words; section?: string; permission?: string };
const step = (en: Words, sw: Words, section?: string, permission?: string): GuideAction =>
  ({ en, sw, section, permission });

export const tourFunctions: Record<string, GuideAction[]> = {
  overview: [
    step(['Today’s totals', 'Check today’s sales, orders, purchases and expenses.'], ['Hesabu za leo', 'Angalia mauzo, oda, manunuzi na matumizi ya leo.']),
    step(['Compare sales and purchases', 'Pick a period on the chart to compare sales and purchases.'], ['Linganisha mauzo na manunuzi', 'Chagua siku, wiki au mwezi kwenye grafu.']),
    step(['Open the till', 'Tap Open Till when you’re ready to sell.'], ['Fungua sehemu ya kuuza', 'Bonyeza Fungua Kuuza kuanza mauzo.'], undefined, 'pos.write'),
  ],
  pos: [
    step(['Find a product', 'Search by name or scan its barcode. Tap the item to add it.'], ['Tafuta bidhaa', 'Andika jina au skani barcode. Gusa bidhaa ili iongezeke kwenye kapu.']),
    step(['Check the cart', 'Change quantities or remove an item before taking payment.'], ['Kagua kapu', 'Badili idadi au ondoa bidhaa kabla ya kupokea malipo.'], undefined, 'pos.write'),
    step(['Customer and payment', 'Add the customer if needed, then select how they paid.'], ['Mteja na malipo', 'Weka jina la mteja ikihitajika, kisha chagua njia ya malipo.'], undefined, 'pos.write'),
    step(['Send a receipt', 'Confirm payment, then print or share the receipt.'], ['Toa risiti', 'Thibitisha malipo, kisha chapisha au tuma risiti.'], undefined, 'pos.write'),
  ],
  'sales-list': [
    step(['Find a sale', 'Search for a sale. Open it to check items, totals and the receipt.'], ['Tafuta mauzo', 'Fungua mauzo uone bidhaa, jumla na risiti.'], 'sales'),
    step(['Check unpaid sales', 'Open a sale with a balance to see what the customer owes.'], ['Angalia deni', 'Fungua mauzo ambayo hayajalipwa yote uone kiasi kilichobaki.'], 'debts'),
    step(['Record a payment', 'Open the sale with a balance and enter what the customer paid.'], ['Weka malipo', 'Fungua mauzo yenye deni, kisha weka kiasi alicholipa mteja.'], 'debts', 'pos.write'),
    step(['Settlements', 'Check amounts already collected.'], ['Malipo yaliyopokelewa', 'Angalia malipo ambayo tayari yameingizwa.'], 'settlement'),
    step(['Find an invoice', 'Open Documents to find invoices and proforma invoices.'], ['Tafuta ankara', 'Fungua Nyaraka uone invoice na proforma invoice.'], 'documents'),
  ],
  products: [
    step(['Product list', 'Search for a product. Open it to see the price and stock.'], ['Orodha ya bidhaa', 'Tafuta bidhaa, kisha ifungue uone bei na idadi iliyopo.'], 'catalog'),
    step(['Add a product', 'Tap Add Product. Enter the name, unit, cost, selling price and opening stock.'], ['Ongeza bidhaa', 'Weka jina, kipimo, bei ya kununua, bei ya kuuza na idadi ya kuanzia.'], 'add-product', 'products.write'),
    step(['Update stock', 'Open the product’s menu to add, adjust or transfer stock.'], ['Badili idadi ya bidhaa', 'Fungua menyu ya bidhaa ili kuongeza, kusahihisha au kuhamisha bidhaa.'], 'catalog', 'products.write'),
    step(['Categories', 'Open a category to see products of the same type.'], ['Makundi', 'Fungua kundi uone bidhaa za aina moja.'], 'category'),
    step(['Brands', 'Open a brand to find its products.'], ['Chapa', 'Chagua chapa uone bidhaa zake.'], 'brand'),
    step(['Barcode labels', 'Select products and label quantities, then preview before printing.'], ['Lebo za barcode', 'Chagua bidhaa na idadi ya lebo. Kagua kabla ya kuchapisha.'], 'labels'),
  ],
  __more__: [
    step(['More menus', 'Find Purchases, Expenses, Reports and Settings here.'], ['Menyu nyingine', 'Hapa utapata Manunuzi, Matumizi, Ripoti na Mipangilio.']),
  ],
  'purchases-list': [
    step(['Find a purchase', 'Search by supplier, product or reference number.'], ['Tafuta manunuzi', 'Tafuta kwa jina la msambazaji, bidhaa au namba ya kumbukumbu.']),
    step(['Record a purchase', 'Open the buying till. Add the supplier, products, quantity and cost.'], ['Weka manunuzi', 'Chagua msambazaji, kisha weka bidhaa, idadi na bei ya kununua.'], undefined, 'purchases.write'),
    step(['Record the payment', 'Enter how much you paid and the payment method. Check the total before saving.'], ['Weka malipo ya manunuzi', 'Weka kiasi ulicholipa na njia ya malipo. Kagua jumla kabla ya kuhifadhi.'], undefined, 'purchases.write'),
  ],
  suppliers: [
    step(['Suppliers', 'Open a supplier’s record to see their contact details.'], ['Wasambazaji', 'Fungua jina la msambazaji uone mawasiliano yake.'], 'suppliers'),
    step(['Add a supplier', 'Tap Add Supplier. Save their name and phone number.'], ['Ongeza msambazaji', 'Weka jina na namba ya simu, kisha hifadhi.'], 'suppliers', 'suppliers.write'),
    step(['Customers and suppliers', 'Use the other tabs to find customers or check supplier activity.'], ['Wateja na manunuzi', 'Fungua Wateja uone orodha yao, au angalia shughuli za msambazaji.'], 'customers'),
    step(['Supplier performance', 'See purchases and payments for each supplier.'], ['Historia ya msambazaji', 'Angalia manunuzi na malipo ya kila msambazaji.'], 'performance'),
  ],
  expenses: [
    step(['Check expenses', 'Use the list to find an expense and see its amount and receipt.'], ['Angalia matumizi', 'Fungua matumizi uone kiasi na risiti.'], 'list'),
    step(['Add an expense', 'Enter the amount, date and category. Attach a receipt if you have one.'], ['Weka matumizi', 'Weka kiasi, tarehe na kundi. Ongeza risiti kama unayo.'], 'add', 'expenses.write'),
    step(['Expense categories', 'Use categories like rent and transport to group expenses.'], ['Makundi ya matumizi', 'Panga matumizi kwa aina, kama pango au usafiri.'], 'categories'),
  ],
  reports: [
    step(['Pick dates', 'Choose the dates you want to check. Use search to narrow the results.'], ['Chagua tarehe', 'Weka tarehe za kuanza na kumaliza. Tumia sehemu ya kutafuta ukihitaji.'], 'filters'),
    step(['Profit and loss', 'Compare revenue and costs to see whether you made a profit.'], ['Faida na hasara', 'Linganisha mapato na gharama ujue kama umepata faida au hasara.'], 'p&l', 'reportsProfitCogs.read'),
    step(['Sales', 'Check what you sold and open a sale to see its details.'], ['Mauzo', 'Angalia ulichouza. Fungua mauzo uone taarifa zake.'], 'sales-report'),
    step(['Inventory', 'Check quantities and the value of stock.'], ['Bidhaa zilizopo', 'Angalia idadi na thamani ya bidhaa zilizopo.'], 'inventory'),
    step(['Expenses', 'See how much the business spent in the period you chose.'], ['Matumizi', 'Angalia biashara imetumia kiasi gani kwa tarehe ulizochagua.'], 'expenses'),
    step(['Money and bank', 'Review balances and money moving in or out.'], ['Pesa na benki', 'Angalia salio na pesa zilizoingia au kutoka.'], 'money-bank'),
    step(['Product audit', 'Review changes made to products.'], ['Historia ya bidhaa', 'Angalia mabadiliko yaliyofanywa kwenye bidhaa.'], 'product-monitoring'),
    step(['Deliveries', 'Check deliveries and related payments.'], ['Usafirishaji', 'Angalia mizigo iliyopelekwa na malipo yake.'], 'deliveries'),
    step(['Purchases', 'Check what you bought and how much it cost.'], ['Manunuzi', 'Angalia bidhaa ulizonunua na gharama zake.'], 'purchases-report'),
    step(['Stock adjustments', 'Check when stock changed, by how much and why.'], ['Mabadiliko ya idadi', 'Angalia idadi iliyobadilika, lini na kwa sababu gani.'], 'stock-adjustment'),
    step(['Download a report', 'In a report with a download button, check your dates first, then download.'], ['Pakua ripoti', 'Kagua tarehe, kisha bonyeza kitufe cha kupakua kama kipo.'], 'sales-report'),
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
    step(['Choose a period', 'Compare the forecasts for one month, three months or one year.'], ['Chagua kipindi', 'Angalia makadirio ya mwezi mmoja, miezi mitatu au mwaka.']),
    step(['Plan what to buy', 'Use past sales to plan stock. A forecast is an estimate, not actual sales.'], ['Panga cha kununua', 'Tumia mauzo ya nyuma kupanga bidhaa utakazonunua. Makadirio si mauzo halisi.']),
  ],
  'staff-members': [
    step(['Staff list', 'Open a staff member’s profile to see their role and access.'], ['Orodha ya wafanyakazi', 'Fungua jina la mfanyakazi uone jukumu na ruhusa zake.'], 'list'),
    step(['Add a staff member', 'Add their details, choose a role and set up their sign-in if needed.'], ['Ongeza mfanyakazi', 'Weka taarifa zake, chagua jukumu na andaa akaunti yake ikihitajika.'], 'register', 'settings.write'),
    step(['Staff reports', 'Use Reports to check available staff activity.'], ['Shughuli za wafanyakazi', 'Fungua Ripoti uone shughuli za wafanyakazi.'], 'reports'),
  ],
  branches: [
    step(['Switch branch', 'Use the branch picker to open another branch you can access.'], ['Badili tawi', 'Chagua tawi jingine kwenye menyu ya matawi.']),
    step(['Branch details', 'Open a branch to see its name, address and branding.'], ['Taarifa za tawi', 'Fungua tawi uone jina, anwani na nembo yake.']),
    step(['Add a branch', 'If your package allows it, add a branch from the Branches page.'], ['Ongeza tawi', 'Kama kifurushi chako kinaruhusu, ongeza tawi hapa.'], undefined, 'settings.write'),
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
    step(['Check your plan', 'Open Subscription to see your plan and when it renews.'], ['Angalia kifurushi', 'Fungua Kifurushi uone aina yake na tarehe ya kukihuisha.']),
    step(['Renew or change plans', 'Choose a plan to see the available renewal and payment options.'], ['Huisha au badili kifurushi', 'Chagua kifurushi uone njia zilizopo za kulipia.']),
  ],
};
