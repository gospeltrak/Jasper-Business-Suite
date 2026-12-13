type Localized = readonly [label: string, description: string];
type TourFunction = { en: Localized; sw: Localized; permission?: string };
const action = (en: Localized, sw: Localized, permission?: string): TourFunction => ({ en, sw, permission });

export const tourFunctions: Record<string, TourFunction[]> = {
  overview: [
    action(['Today’s numbers', 'Read the cards for sales, orders, purchases and expenses.'], ['Takwimu za leo', 'Angalia kadi za mauzo, oda, manunuzi na matumizi.']),
    action(['Sales trends', 'Scroll down to compare sales and purchases over time.'], ['Mwenendo wa mauzo', 'Sogeza chini ulinganishe mauzo na manunuzi kwa vipindi tofauti.']),
    action(['Start selling', 'Use Open Till to go straight to the sales screen.'], ['Anza kuuza', 'Bonyeza Fungua Kuuza uende moja kwa moja kwenye sehemu ya mauzo.'], 'pos.write'),
  ],
  pos: [
    action(['Find a product', 'Search by name, code or barcode, then tap the item to add it to the cart.'], ['Tafuta bidhaa', 'Tafuta kwa jina, kodi au barcode, kisha gusa bidhaa kuiweka kwenye kapu.']),
    action(['Review the cart', 'Change quantities or remove items before you take payment.'], ['Kagua kapu', 'Badili idadi au ondoa bidhaa kabla ya kupokea malipo.'], 'pos.write'),
    action(['Customer and payment', 'Enter the customer’s details when needed and choose a payment method.'], ['Mteja na malipo', 'Weka taarifa za mteja ikihitajika, kisha chagua njia ya malipo.'], 'pos.write'),
    action(['Finish the sale', 'Confirm payment, then open the receipt to share or print it.'], ['Maliza mauzo', 'Thibitisha malipo, kisha fungua risiti ili uichapishe au uitume.'], 'pos.write'),
  ],
  'sales-list': [
    action(['Sales history', 'Search for a sale and open it to review the items, totals and receipt.'], ['Historia ya mauzo', 'Tafuta mauzo na uyafungue uone bidhaa, jumla na risiti.']),
    action(['Debts and settlement', 'Check unpaid balances and review recorded payments.'], ['Madeni na malipo', 'Angalia salio la madeni na malipo yaliyorekodiwa.']),
    action(['Record a payment', 'Open an unpaid sale to add a payment against its balance.'], ['Rekodi malipo', 'Fungua mauzo yenye deni urekodi malipo yanayopunguza salio.'], 'pos.write'),
    action(['Sales documents', 'Use Documents to find invoices and proforma invoices.'], ['Nyaraka za mauzo', 'Fungua Nyaraka utafute invoice na proforma invoice.']),
  ],
  products: [
    action(['Product list', 'Search the catalog and open an item to see its price and available quantity.'], ['Orodha ya bidhaa', 'Tafuta bidhaa na uifungue uone bei na idadi iliyopo.']),
    action(['Add a product', 'Enter the name, unit, cost, selling price and starting quantity.'], ['Sajili bidhaa', 'Weka jina, kipimo, gharama, bei ya kuuza na idadi ya kuanzia.'], 'products.write'),
    action(['Stock movements', 'Use replenishment, adjustments and transfers to keep quantities accurate.'], ['Mabadiliko ya stoo', 'Ongeza stoo, sahihisha idadi au hamisha bidhaa inapohitajika.'], 'products.write'),
    action(['Categories, brands and labels', 'Organize the catalog and open Labels to prepare barcode labels.'], ['Makundi, chapa na lebo', 'Panga bidhaa kwa makundi na chapa, kisha tumia Lebo kuandaa lebo za barcode.']),
  ],
  __more__: [
    action(['Business tools', 'Find purchases, suppliers, expenses and reports that are available to your account.'], ['Zana za biashara', 'Pata manunuzi, wasambazaji, matumizi na ripoti unazoruhusiwa kutumia.']),
    action(['System options', 'Find Settings and Subscription farther down the menu.'], ['Mipangilio ya mfumo', 'Sogeza chini kufungua Mipangilio au Kifurushi.']),
  ],
  'purchases-list': [
    action(['Purchase history', 'Search by supplier, item or reference to find an earlier purchase.'], ['Historia ya manunuzi', 'Tafuta manunuzi kwa jina la msambazaji, bidhaa au namba ya kumbukumbu.']),
    action(['Record a purchase', 'Open the buying till, choose the supplier and add items, quantities and costs.'], ['Rekodi manunuzi', 'Fungua sehemu ya kununua, chagua msambazaji na uweke bidhaa, idadi na gharama.'], 'purchases.write'),
    action(['Payment details', 'Enter an amount and payment source, then check the total before saving.'], ['Taarifa za malipo', 'Weka kiasi na chanzo cha malipo, kisha hakiki jumla kabla ya kuhifadhi.'], 'purchases.write'),
  ],
  suppliers: [
    action(['Supplier directory', 'Open Suppliers to find contact details and view a supplier’s record.'], ['Orodha ya wasambazaji', 'Fungua Wasambazaji utafute mawasiliano na taarifa za msambazaji.']),
    action(['Add a supplier', 'Use Add Supplier to save a name, phone number and other contact details.'], ['Ongeza msambazaji', 'Bonyeza Ongeza Msambazaji uhifadhi jina, simu na mawasiliano mengine.'], 'suppliers.write'),
    action(['Customers and performance', 'Use the other tabs to review registered customers and supplier performance.'], ['Wateja na utendaji', 'Tumia menyu ndogo kuangalia wateja waliosajiliwa na utendaji wa wasambazaji.']),
  ],
  expenses: [
    action(['Expense list', 'Filter the list and open a record to check the amount and receipt.'], ['Orodha ya matumizi', 'Chuja orodha kisha fungua rekodi uone kiasi na risiti.']),
    action(['Add an expense', 'Enter the amount, date and category. Attach a receipt when you have one.'], ['Rekodi matumizi', 'Weka kiasi, tarehe na kundi la matumizi. Ambatisha risiti ikiwa unayo.'], 'expenses.write'),
    action(['Expense categories', 'Group costs like rent and transport so the reports are easier to read.'], ['Makundi ya matumizi', 'Panga gharama kama kodi ya pango na usafiri ili ripoti ziwe rahisi kusoma.']),
  ],
  reports: [
    action(['Period and filters', 'Select the dates, then narrow the report by the filters shown.'], ['Tarehe na vichujio', 'Chagua tarehe, kisha chuja ripoti kwa vichujio vinavyoonekana.']),
    action(['Sales, payments and expenses', 'Compare sales with money received and expenses paid.'], ['Mauzo, malipo na matumizi', 'Linganisha mauzo na pesa zilizopokelewa pamoja na matumizi yaliyolipwa.'], 'reportsSalesExpenses.read'),
    action(['Profit and loss', 'Review revenue and costs to see whether the business made a profit.'], ['Faida na hasara', 'Angalia mapato na gharama ujue kama biashara imepata faida.'], 'reportsProfitCogs.read'),
    action(['Stock and product reports', 'Check stock movement, adjustments and products that sell quickly.'], ['Ripoti za stoo na bidhaa', 'Angalia mabadiliko ya stoo, masahihisho na bidhaa zinazouzwa haraka.']),
    action(['Other report tabs', 'If available, review purchases, deliveries, staff activity and money accounts.'], ['Ripoti nyingine', 'Zikipatikana, angalia ripoti za manunuzi, usafirishaji, wafanyakazi na akaunti za fedha.']),
    action(['Export a report', 'Use the export action provided by the selected report.'], ['Pakua ripoti', 'Tumia kitufe cha kupakua kilicho kwenye ripoti uliyochagua.']),
  ],
  deliveries: [
    action(['Delivery queue', 'Open a delivery to review its customer and current status.'], ['Orodha ya mizigo', 'Fungua mzigo uangalie mteja na hatua ya usafirishaji iliyofikiwa.']),
    action(['Riders', 'Open Riders for the people assigned to deliver orders.'], ['Wasafirishaji', 'Fungua Wasafirishaji uone watu wanaopeleka oda.']),
    action(['Delivery Notes', 'Open a note and use the available option to print or share it.'], ['Delivery Note', 'Fungua hati ya mzigo kisha tumia chaguo la kuchapisha au kuituma.']),
    action(['Delivery accounts', 'Review delivery income, expenses and outstanding amounts.'], ['Fedha za usafirishaji', 'Angalia mapato, matumizi na fedha ambazo bado hazijalipwa.']),
  ],
  'cash-bank-matrix': [
    action(['Overview and accounts', 'Check balances for cash, bank and other payment accounts.'], ['Muhtasari na akaunti', 'Angalia salio la fedha taslimu, benki na akaunti nyingine za malipo.'], 'cashAndBank.read'),
    action(['Transfer funds', 'Select where the money is coming from and going, enter the amount and confirm.'], ['Hamisha fedha', 'Chagua akaunti inayotoa na inayopokea, weka kiasi kisha thibitisha.'], 'fundTransfers.write'),
    action(['Audit', 'Review recorded movements before reconciling account balances.'], ['Historia ya miamala', 'Kagua miamala iliyorekodiwa kabla ya kulinganisha salio.'], 'cashAndBank.read'),
  ],
  forecasting: [
    action(['Forecast period', 'Compare one month, three months and one year.'], ['Kipindi cha makadirio', 'Linganisha makadirio ya mwezi mmoja, miezi mitatu na mwaka mmoja.']),
    action(['Planning', 'Use available trends when planning stock and sales. Forecasts are estimates, not recorded revenue.'], ['Mipango', 'Tumia mwenendo wa biashara kupanga stoo na mauzo. Makadirio si mapato yaliyopokelewa.']),
  ],
  'staff-members': [
    action(['Directory', 'Find a staff member and open their profile and role.'], ['Orodha ya wafanyakazi', 'Tafuta mfanyakazi na ufungue wasifu wake pamoja na jukumu lake.']),
    action(['Register staff', 'Add staff details, assign a role and set up their login if needed.'], ['Sajili mfanyakazi', 'Weka taarifa, mpe jukumu na andaa akaunti yake ya kuingia ikihitajika.'], 'settings.write'),
    action(['Staff reports', 'Use the Reports tab to review available staff activity.'], ['Ripoti za wafanyakazi', 'Fungua Ripoti uangalie shughuli za wafanyakazi zinazoonekana.']),
  ],
  branches: [
    action(['Switch branch', 'Use the branch selector to open another workspace you can access.'], ['Badili tawi', 'Tumia menyu ya matawi kufungua tawi jingine unaloruhusiwa kutumia.']),
    action(['Branch settings', 'Open a branch to review its own details and branding.'], ['Mipangilio ya tawi', 'Fungua tawi uangalie taarifa na nembo zake.']),
    action(['Add a branch', 'When your package allows it, register a new branch from Branches.'], ['Ongeza tawi', 'Kifurushi kikikuruhusu, sajili tawi jipya kupitia Matawi.'], 'settings.write'),
  ],
  settings: [
    action(['Account Settings', 'Edit the business name, address, contact details, currency and tax details.'], ['Mipangilio ya akaunti', 'Hariri jina la biashara, anwani, mawasiliano, sarafu na taarifa za kodi.'], 'settings.write'),
    action(['Logo and payment methods', 'In Account Settings, upload your logo and set the payment methods you accept.'], ['Nembo na njia za malipo', 'Kwenye Mipangilio ya Akaunti, pakia nembo na uweke njia unazokubali kupokea malipo.'], 'settings.write'),
    action(['Product & Store Units', 'Manage product categories, units, brands and store settings.'], ['Bidhaa na vipimo', 'Simamia makundi, vipimo, chapa na mipangilio ya stoo.'], 'settings.write'),
    action(['Invoice Settings', 'Set the invoice’s branding, payment details and terms.'], ['Mipangilio ya invoice', 'Weka mwonekano wa invoice, taarifa za malipo na masharti.'], 'settings.write'),
    action(['Staff Roles & Access', 'Choose which actions each staff role can perform.'], ['Majukumu na ruhusa', 'Chagua kazi ambazo kila jukumu la mfanyakazi linaruhusiwa kufanya.'], 'settings.write'),
    action(['Alerts & Reports', 'Set your alert and report preferences.'], ['Arifa na ripoti', 'Weka mapendeleo yako ya arifa na ripoti.'], 'settings.write'),
    action(['Branches', 'Open Branches if your package and role allow branch management.'], ['Matawi', 'Fungua Matawi ikiwa kifurushi na jukumu lako vinakuruhusu kuyasimamia.']),
    action(['Take a tour', 'Restart this guide anytime from Settings.'], ['Rudia mwongozo', 'Rudia mwongozo wakati wowote kupitia Mipangilio.']),
  ],
  'subscription-modal': [
    action(['Current package', 'Review your package, renewal date and the features it includes.'], ['Kifurushi chako', 'Angalia kifurushi, tarehe ya kukihuisha na vipengele vinavyojumuishwa.']),
    action(['Renew or change package', 'Choose a package to see the payment and verification options currently available.'], ['Huisha au badili kifurushi', 'Chagua kifurushi uone njia za malipo na uthibitisho zinazopatikana.']),
  ],
};
