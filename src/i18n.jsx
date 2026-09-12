import { useEffect, useState } from 'react';

/**
 * Bilingual support for the preview UI (BRD AC-17).
 *
 * Keys are the English strings themselves rather than invented identifiers.
 * That is a deliberate choice for a screen set that is expected to be replaced:
 * a missing translation falls back to readable English instead of leaking a key
 * like `brain.icp.title` into the page, and adding a string to a view does not
 * require editing two files to stay legible.
 *
 * Arabic also flips the page direction, which is the part that actually has to
 * be right — `dir` is set on the document element so the browser handles
 * mirroring, and the views use logical utilities (`ms-`, `text-end`) so nothing
 * is pinned to the left by hand.
 */

const STORAGE_KEY = 'skylens.lang';

export const LANGUAGES = { EN: 'EN', AR: 'AR' };

const AR = {
  // --- Shell ---------------------------------------------------------------
  'SkyLens AI Sales Intelligence': 'سكاي لينس للذكاء التجاري',
  'Sign in to continue': 'سجّل الدخول للمتابعة',
  'Sign in': 'تسجيل الدخول',
  'Signing in…': 'جارٍ الدخول…',
  'Sign out': 'تسجيل الخروج',
  Email: 'البريد الإلكتروني',
  Password: 'كلمة المرور',
  'Seeded accounts': 'حسابات تجريبية',
  Dashboard: 'لوحة التحكم',
  'Company Brain': 'عقل الشركة',
  Campaigns: 'الحملات',
  Leads: 'العملاء المحتملون',
  Learning: 'التعلّم',
  Budget: 'الميزانية',

  // --- Common --------------------------------------------------------------
  'Loading…': 'جارٍ التحميل…',
  Save: 'حفظ',
  Saving: 'جارٍ الحفظ',
  'Saving…': 'جارٍ الحفظ…',
  Saved: 'تم الحفظ',
  Cancel: 'إلغاء',
  Remove: 'حذف',
  Add: 'إضافة',
  Refresh: 'تحديث',
  Optional: 'اختياري',
  Required: 'إجباري',
  None: 'لا يوجد',
  All: 'الكل',
  Never: 'أبدًا',
  Total: 'الإجمالي',
  Status: 'الحالة',
  Name: 'الاسم',
  Reason: 'السبب',
  Dismiss: 'إغلاق',
  Simulated: 'محاكاة',
  simulated: 'محاكاة',
  'One per line': 'عنصر في كل سطر',

  // --- Simulation notice ---------------------------------------------------
  'Simulated mode.': 'وضع المحاكاة.',
  'No AI key is configured, and no real source connector is registered — companies named':
    'لا يوجد مفتاح ذكاء اصطناعي ولا مصدر بيانات حقيقي — الشركات المسماة',
  'are fabricated and can never reach Qualified.': 'مُختلقة ولا يمكن أن تصل إلى حالة "مؤهّل".',

  // --- Company Brain -------------------------------------------------------
  'Three quick steps. Your answers become targeting and scoring rules automatically.':
    'ثلاث خطوات سريعة. إجاباتك تتحول تلقائيًا إلى استهداف وقواعد تقييم.',
  'What do you sell?': 'ماذا تبيع؟',
  'Who is a good customer?': 'من هو العميل المناسب؟',
  'Who should we avoid?': 'من يجب استبعاده؟',
  'Setup progress': 'خطوات الإعداد',
  'One clear description is enough.': 'وصف واحد واضح يكفي.',
  'Filled from your company profile when available.': 'يُملأ تلقائيًا من ملف الشركة عند توفره.',
  'Describe what you sell and the problem it solves': 'اشرح ماذا تبيع وما المشكلة التي تحلها',
  'A couple of sentences is plenty.': 'جملتان واضحتان كافيتان.',
  'We help growing retailers manage paid media and creative without building a large in-house team.':
    'نساعد شركات التجزئة النامية في إدارة الإعلانات والمحتوى دون بناء فريق داخلي كبير.',
  'These answers automatically become your Good Fit rules and campaign defaults.':
    'هذه الإجابات تتحول تلقائيًا إلى قواعد ملاءمة وقيم افتراضية للحملات.',
  'Who usually makes the buying decision?': 'من يتخذ قرار الشراء عادةً؟',
  'Optional. Add job titles, one per line.': 'اختياري. أضف المناصب، منصبًا في كل سطر.',
  'Marketing Director\nFounder': 'مدير التسويق\nالمؤسس',
  'Retail\nHospitality': 'التجزئة\nالضيافة',
  'Egypt\nSaudi Arabia': 'مصر\nالسعودية',
  'Optional. Leave everything blank if you do not need exclusions yet.':
    'اختياري. اترك الحقول فارغة إذا لم تحتج إلى استبعادات الآن.',
  'Excluded industries': 'مجالات مستبعدة',
  'Excluded locations': 'مواقع مستبعدة',
  'Excluded company sizes': 'أحجام شركات مستبعدة',
  'Excluded industry': 'مجال مستبعد',
  'Excluded location': 'موقع مستبعد',
  'Excluded company size': 'حجم شركة مستبعد',
  'Ready to save. The system will create your scoring rules automatically.':
    'جاهز للحفظ. النظام سينشئ قواعد التقييم تلقائيًا.',
  Back: 'السابق',
  Continue: 'متابعة',
  'Save and finish': 'حفظ وإنهاء',
  'Company Brain saved successfully.': 'تم حفظ عقل الشركة بنجاح.',
  'Unsaved changes': 'تغييرات غير محفوظة',
  'Advanced details': 'تفاصيل متقدمة',
  '(optional)': '(اختياري)',
  'Your company industry, not the customer industry.': 'مجال شركتك أنت، وليس مجال العميل.',
  'Custom Good Fit rules': 'قواعد ملاءمة مخصصة',
  'Only use this when industry, location and size are not enough.':
    'استخدمها فقط عندما لا يكفي المجال والموقع والحجم.',
  'Custom exclusion rules': 'قواعد استبعاد مخصصة',
  'Only use this for exclusions that are not an industry, location or company size.':
    'استخدمها فقط للاستبعادات التي لا تعتمد على المجال أو الموقع أو حجم الشركة.',
  'Improve the sales copilot': 'تحسين مساعد المبيعات',
  'Optional. You can come back to this after setup.': 'اختياري. يمكنك الرجوع إليه بعد الإعداد.',
  'Everything downstream — scoring, fit, the questions the copilot asks — is derived from this.':
    'كل ما يأتي بعد ذلك — التقييم والملاءمة والأسئلة التي يطرحها المساعد — مشتق من هنا.',
  'Save brain': 'حفظ العقل',
  'Loading the company brain…': 'جارٍ تحميل عقل الشركة…',
  'Your role can view the brain but not change it.': 'صلاحيتك تسمح بعرض العقل دون تعديله.',
  'Company basics': 'بيانات الشركة',
  'Company name': 'اسم الشركة',
  Industry: 'المجال',
  'Business model': 'نموذج العمل',
  Both: 'الاثنان',
  Websites: 'المواقع الإلكترونية',
  'One URL per line': 'رابط في كل سطر',
  'What the company does': 'ماذا تقدّم الشركة',
  'At least 10 characters — this is the text the AI reasons over':
    '١٠ أحرف على الأقل — هذا هو النص الذي يحلّله الذكاء الاصطناعي',
  'Who it sells to, in a sentence': 'لمن تبيع، في جملة واحدة',
  'Ideal customer': 'العميل المثالي',
  'Industries and locations are required': 'المجالات والمواقع إجبارية',
  'Customer type': 'نوع العميل',
  'Company sizes': 'أحجام الشركات',
  'One per line, e.g. 11-50': 'عنصر في كل سطر، مثل ١١-٥٠',
  'Target industries': 'المجالات المستهدفة',
  'One per line — at least one': 'عنصر في كل سطر — واحد على الأقل',
  'Target locations': 'المواقع المستهدفة',
  'Buyer roles': 'المناصب المسؤولة عن الشراء',
  'Traits that matter': 'الصفات المهمة',
  'Good Fit rules': 'قواعد الملاءمة',
  'At least one is required — these decide Customer Fit':
    'واحدة على الأقل إجبارية — هذه تحدّد ملاءمة العميل',
  'Bad Fit rules': 'قواعد عدم الملاءمة',
  'Optional — a match here marks a lead Wrong Fit, and the reason is shown to the seller (BR-07)':
    'اختيارية — المطابقة هنا تُصنّف العميل كغير ملائم، ويظهر السبب للبائع (BR-07)',
  'Add rule': 'إضافة قاعدة',
  'No rules yet.': 'لا توجد قواعد بعد.',
  Dimension: 'البُعد',
  'e.g. industry, size, location': 'مثل: المجال، الحجم، الموقع',
  Operator: 'المُعامل',
  Weight: 'الوزن',
  '0 to 1': 'من ٠ إلى ١',
  Values: 'القيم',
  'Shown to the seller when this rule decides the verdict':
    'يظهر للبائع عندما تحسم هذه القاعدة النتيجة',
  'Sales knowledge': 'معرفة المبيعات',
  'Optional — used by the copilot, not by scoring':
    'اختيارية — يستخدمها المساعد، ولا تدخل في التقييم',
  'Selling points': 'نقاط البيع',
  'Past winner patterns': 'أنماط الصفقات الناجحة',
  Competitors: 'المنافسون',
  'Common objections': 'الاعتراضات الشائعة',
  'Add objection': 'إضافة اعتراض',
  'None recorded.': 'لا شيء مسجّل.',
  Objection: 'الاعتراض',
  'How to answer it': 'كيف تردّ عليه',
  'AI reading': 'قراءة الذكاء الاصطناعي',
  'Generated from the text above and stored beside it — never over it (FR-CB-05)':
    'مستخرجة من النص أعلاه ومحفوظة بجانبه — لا تحلّ محلّه أبدًا (FR-CB-05)',
  'Read the brain': 'اقرأ العقل',
  'Re-read': 'أعد القراءة',
  'Reading…': 'جارٍ القراءة…',
  'The AI has not read this brain yet. Scoring uses the rules above either way.':
    'لم يقرأ الذكاء الاصطناعي هذا العقل بعد. التقييم يعتمد على القواعد أعلاه في الحالتين.',
  'AI interpretation — not your input': 'تفسير الذكاء الاصطناعي — ليس ما كتبته',
  confidence: 'الثقة',
  Positioning: 'التموضع',
  'Value proposition': 'القيمة المقدَّمة',
  'Signals that suggest a need': 'مؤشرات تدل على وجود حاجة',
  'Search terms': 'كلمات البحث',
  Locations: 'المواقع',
  Exclusions: 'الاستثناءات',
  'Everything the AI extracted': 'كل ما استخرجه الذكاء الاصطناعي',

  // --- Dashboard -----------------------------------------------------------
  'BRD 7.14 — generation, sales, quality, spend and learning.':
    'BRD 7.14 — التوليد والمبيعات والجودة والإنفاق والتعلّم.',
  Generation: 'التوليد',
  Quality: 'الجودة',
  Sales: 'المبيعات',
  'Leads generated': 'عملاء تم توليدهم',
  Qualified: 'مؤهّل',
  Verified: 'مُتحقَّق منه',
  'Average score': 'متوسط التقييم',
  'Time per 100 leads': 'الزمن لكل ١٠٠ عميل',
  'Verification rate': 'نسبة التحقق',
  Contactability: 'إمكانية التواصل',
  'Decision maker found': 'تم إيجاد صاحب القرار',
  'Wrong fit rate': 'نسبة عدم الملاءمة',
  'Wrong fit': 'غير ملائم',
  Contacted: 'تم التواصل',
  Interested: 'مهتم',
  Won: 'صفقة ناجحة',
  'No answer': 'بلا رد',
  'Sales-Validated Lead Accuracy': 'دقة العملاء المؤكَّدة بالمبيعات',
  'AC-14 — the headline KPI. Target ≥ 75%.': 'AC-14 — المؤشر الرئيسي. الهدف ٧٥٪ فأكثر.',
  'AI usage': 'استهلاك الذكاء الاصطناعي',
  'BRD 7.15 — spend, and what it bought.': 'BRD 7.15 — الإنفاق ومقابله.',
  'BRD 7.13 — signals climbing towards a decision.': 'BRD 7.13 — إشارات تتقدّم نحو قرار.',

  // --- Budget --------------------------------------------------------------
  'This month': 'هذا الشهر',
  'Monthly limit': 'الحد الشهري',
  'Hard cap': 'الحد الأقصى القاطع',
  Spent: 'المصروف',
  Remaining: 'المتبقي',
  Utilisation: 'نسبة الاستهلاك',
  'Room to run a campaign': 'يوجد متسع لتشغيل حملة',
  'Budget-to-Leads calculator': 'حاسبة الميزانية إلى عملاء',
  'BRD 7.3 — how many leads a monthly budget buys.': 'BRD 7.3 — كم عميلًا تشتري ميزانية الشهر.',
  'Monthly budget': 'الميزانية الشهرية',
  'Quality mode': 'نمط الجودة',
  'Leads per month': 'عملاء شهريًا',
  'Leads per week': 'عملاء أسبوعيًا',
  'Leads per day': 'عملاء يوميًا',
  'Leave empty to use the configured limit.': 'اتركه فارغًا لاستخدام الحد المضبوط.',
  'use configured': 'الحد المضبوط',
  'Your role sees a limited summary (BRD 5).': 'صلاحيتك تعرض ملخصًا محدودًا (BRD 5).',
  'More leads': 'عملاء أكثر',
  Balanced: 'متوازن',
  'High quality': 'جودة أعلى',

  // --- Learning ------------------------------------------------------------
  'The ladder': 'سُلّم التعلّم',
  'Both repetition and confidence are required — volume alone never promotes.':
    'التكرار والثقة مطلوبان معًا — الكثرة وحدها لا تُرقّي أبدًا.',
  Signals: 'الإشارات',
  New: 'جديد',
  Emerging: 'ناشئ',
  Strong: 'قوي',
  Confirmed: 'مؤكَّد',
  'Awaiting you': 'بانتظارك',
  Pattern: 'النمط',
  Accept: 'قبول',
  Ignore: 'تجاهل',
  'Proposed rule': 'القاعدة المقترحة',
  'This pattern proposes no change.': 'هذا النمط لا يقترح أي تغيير.',
  'No patterns yet. They appear once feedback starts producing signals.':
    'لا توجد أنماط بعد. تظهر عندما تبدأ التغذية الراجعة في إنتاج إشارات.',

  // --- Campaigns -----------------------------------------------------------
  'BRD 7.2 — targeting, quality mode and the pre-Generate estimate.':
    'BRD 7.2 — الاستهداف ونمط الجودة والتقدير قبل التوليد.',
  'New campaign': 'حملة جديدة',
  Campaign: 'الحملة',
  Goal: 'الهدف',
  Service: 'الخدمة',
  'FR-CA-02 — one service per campaign keeps search and scoring sharp.':
    'FR-CA-02 — خدمة واحدة لكل حملة تُبقي البحث والتقييم دقيقين.',
  Industries: 'المجالات',
  'Comma separated. At least one is required.': 'مفصولة بفواصل. واحدة على الأقل إجبارية.',
  'Optional in the MVP (FR-CA-02).': 'اختياري في النسخة الأولى (FR-CA-02).',
  'Optional.': 'اختياري.',
  'Requested leads': 'عدد العملاء المطلوب',
  'BRD 7.7 — quality against volume and cost.': 'BRD 7.7 — الجودة مقابل الكم والتكلفة.',
  'No campaigns yet. Create one to generate leads.': 'لا توجد حملات بعد. أنشئ واحدة لتوليد العملاء.',
  'View leads': 'عرض العملاء',
  'Retry remaining': 'إعادة محاولة المتبقي',
  Stop: 'إيقاف',
  Sources: 'المصادر',
  Open: 'فتح',
  Close: 'إغلاق',
  'Q4 retail push': 'حملة تجزئة للربع الأخير',

  // --- Leads ---------------------------------------------------------------
  Lead: 'العميل المحتمل',
  Filters: 'عوامل التصفية',
  'Every filter BRD 7.9 names, all combinable.': 'كل عوامل التصفية في BRD 7.9، ويمكن دمجها.',
  'Company name': 'اسم الشركة',
  search: 'بحث',
  'AI status': 'حالة الذكاء الاصطناعي',
  'Minimum score': 'أقل تقييم',
  'Previously contacted': 'سبق التواصل معه',
  Contact: 'وسيلة التواصل',
  'Simulated leads': 'عملاء محاكاة',
  'Sort by': 'ترتيب حسب',
  Order: 'الاتجاه',
  any: 'الكل',
  Any: 'الكل',
  Ascending: 'تصاعدي',
  Descending: 'تنازلي',
  'Show all campaigns': 'عرض كل الحملات',
  'Show them': 'إظهارهم',
  'Hide them': 'إخفاؤهم',
  'Has a contact': 'لديه وسيلة تواصل',
  'No contact': 'بلا وسيلة تواصل',
  'Never contacted': 'لم يتم التواصل معه',
  'Spoken to before': 'سبق التحدث معه',
  Company: 'الشركة',
  Score: 'التقييم',
  Contacts: 'وسائل التواصل',
  Timeline: 'التسلسل الزمني',
  'No leads match these filters.': 'لا يوجد عملاء مطابقون لعوامل التصفية.',
  'No sourced evidence was gathered.': 'لم يتم جمع أي دليل من مصدر.',
  'Sales copilot': 'مساعد المبيعات',
  'Why this lead': 'لماذا هذا العميل',
  'Discovery questions': 'أسئلة الاستكشاف',
  'Likely objections': 'الاعتراضات المتوقعة',
  'Possible pain points': 'نقاط الألم المحتملة',
  'Suggested opening': 'افتتاحية مقترحة',
  'Not generated yet. Each generation is a paid AI call, so it is cached for a week.':
    'لم يُولَّد بعد. كل توليد هو نداء مدفوع للذكاء الاصطناعي، لذلك يُحفظ مؤقتًا لمدة أسبوع.',
  'Record an outcome': 'تسجيل النتيجة',
  'Record another': 'تسجيل نتيجة أخرى',
  'What happened?': 'ماذا حدث؟',
  Note: 'ملاحظة',
  'Stored exactly as typed and never rewritten (BR-07).': 'تُحفظ كما كُتبت تمامًا ولا يُعاد صياغتها أبدًا (BR-07).',
  'Follow up on': 'المتابعة في',
  'Required for a follow-up (AC-10).': 'مطلوب للمتابعة (AC-10).',
  'Your answer': 'إجابتك',
  Send: 'إرسال',
  'Feedback complete': 'اكتملت التغذية الراجعة',

  'BRD 7.15 — a job that would pass a known cap is refused before any spend reaches the provider.':
    'BRD 7.15 — أي مهمة تتجاوز حدًا معروفًا تُرفض قبل أن يصل أي إنفاق إلى المزود.',
  'BRD 7.9 — sorted by score, highest first. Missing information reads as “Not Found”, never as a blank.':
    'BRD 7.9 — مرتبة بالتقييم من الأعلى. المعلومة الناقصة تظهر “غير موجودة” ولا تُترك فارغة أبدًا.',
  'BRD 7.13 — one piece of feedback is a signal, never a rule. Only an admin turns a pattern into one.':
    'BRD 7.13 — التغذية الراجعة الواحدة إشارة وليست قاعدة. المدير وحده من يحوّل النمط إلى قاعدة.',

  'Thanks — that is all we needed.': 'تمام، ده كل اللي احنا محتاجينه.',
  'What we took from it': 'اللي فهمناه',
  'not certain yet': 'لسه مش متأكدين',
  'Not now — we will keep the outcome and learn nothing from it':
    'مش دلوقتي — هنحتفظ بالنتيجة ومش هنتعلّم منها حاجة',
  'Save outcome': 'حفظ النتيجة',
  'BR-08 — “no answer” and “couldn’t reach” never become a loss.':
    'BR-08 — «مردّش» و«مقدرناش نوصله» مش بيتحسبوا صفقة خسرانة أبدًا.',

  Done: 'خلصنا',
  'Your answer': 'إجابتك',

  'Held in Review': 'محجوز للمراجعة',
  'Evidence & sources': 'الأدلة والمصادر',
  'Customer Fit': 'مدى الملاءمة',
  'Evidence of Need': 'دليل الاحتياج',
  'Campaign / Location Fit': 'مطابقة الحملة والموقع',
  'Verification Quality': 'جودة التحقق',
  'Information Freshness': 'حداثة المعلومات',

  'Learned automatically': 'تعلّمه النظام تلقائيًا',
  'The system learned this by itself and applied it on': 'النظام تعلّم هذا بنفسه وطبّقه في',
  Undo: 'تراجع',

  // --- Draft ---------------------------------------------------------------
  'Unsaved changes restored from this browser.': 'تم استرجاع تعديلات غير محفوظة من هذا المتصفح.',
  'Discard draft': 'تجاهل المسودة',
  'Unsaved draft': 'مسودة غير محفوظة',
};

const DICTS = { AR };

function initial() {
  try {
    const stored = localStorage.getItem(STORAGE_KEY);
    if (stored === LANGUAGES.AR || stored === LANGUAGES.EN) return stored;
  } catch {
    /* a private window just means the choice lasts one tab */
  }
  return LANGUAGES.EN;
}

let language = initial();
const listeners = new Set();

function applyDocument() {
  const isArabic = language === LANGUAGES.AR;
  document.documentElement.lang = isArabic ? 'ar' : 'en';
  document.documentElement.dir = isArabic ? 'rtl' : 'ltr';
}

applyDocument();

export const getLanguage = () => language;

export function setLanguage(next) {
  if (next !== LANGUAGES.AR && next !== LANGUAGES.EN) return;

  language = next;
  try {
    localStorage.setItem(STORAGE_KEY, next);
  } catch {
    /* nothing to do: the toggle still works for this tab */
  }
  applyDocument();
  for (const listener of listeners) listener(next);
}

/**
 * Adopts the signed-in user's language the first time they sign in.
 *
 * Only when they have not chosen one themselves — an explicit toggle is theirs
 * to keep, and being overridden by a profile setting on every reload would make
 * the button look broken.
 */
export function adoptLanguage(preferred) {
  try {
    if (localStorage.getItem(STORAGE_KEY)) return;
  } catch {
    /* fall through and just apply it for this tab */
  }
  if (preferred === LANGUAGES.AR || preferred === LANGUAGES.EN) setLanguage(preferred);
}

/** Translates one string, falling back to the English it was written in. */
export function translate(text) {
  if (language === LANGUAGES.EN) return text;
  return DICTS[language]?.[text] ?? text;
}

/** Subscribes a component to language changes and hands it a translator. */
export function useT() {
  const [, setTick] = useState(language);

  useEffect(() => {
    const listener = next => setTick(next);
    listeners.add(listener);
    return () => listeners.delete(listener);
  }, []);

  return translate;
}

export function useLanguage() {
  const [current, setCurrent] = useState(language);

  useEffect(() => {
    const listener = next => setCurrent(next);
    listeners.add(listener);
    return () => listeners.delete(listener);
  }, []);

  return current;
}

/** Numbers and dates read better in the page's own locale. */
export const locale = () => (language === LANGUAGES.AR ? 'ar-EG' : 'en-US');
