/**
 * The 22 Arab League countries and their first-level divisions, for the
 * sign-up "Where is your store?" step (mobile + web).
 *
 * Each country names what its divisions are called (`kind`): Egypt has
 * governorates, Saudi Arabia regions, the UAE emirates, and so on. The UI
 * reads the label for that kind from i18n.
 *
 * Codes are ISO 3166-1 alpha-2; division ids are stable lowercase slugs of the
 * English name, so a stored value never depends on the display language.
 */

export type DivisionKind =
  | "governorate"
  | "region"
  | "emirate"
  | "municipality"
  | "state"
  | "district"
  | "island";

export interface Division {
  id: string;
  ar: string;
  en: string;
}

export interface ArabCountry {
  code: string;
  ar: string;
  en: string;
  kind: DivisionKind;
  divisions: Division[];
}

const slug = (en: string) =>
  en
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");

const d = (pairs: [string, string][]): Division[] => pairs.map(([ar, en]) => ({ id: slug(en), ar, en }));

export const ARAB_COUNTRIES: ArabCountry[] = [
  {
    code: "EG", ar: "مصر", en: "Egypt", kind: "governorate",
    divisions: d([
      ["القاهرة", "Cairo"], ["الجيزة", "Giza"], ["الإسكندرية", "Alexandria"], ["القليوبية", "Qalyubia"],
      ["الدقهلية", "Dakahlia"], ["الشرقية", "Sharqia"], ["الغربية", "Gharbia"], ["المنوفية", "Monufia"],
      ["البحيرة", "Beheira"], ["كفر الشيخ", "Kafr El Sheikh"], ["دمياط", "Damietta"], ["بورسعيد", "Port Said"],
      ["الإسماعيلية", "Ismailia"], ["السويس", "Suez"], ["الفيوم", "Faiyum"], ["بني سويف", "Beni Suef"],
      ["المنيا", "Minya"], ["أسيوط", "Asyut"], ["سوهاج", "Sohag"], ["قنا", "Qena"], ["الأقصر", "Luxor"],
      ["أسوان", "Aswan"], ["البحر الأحمر", "Red Sea"], ["الوادي الجديد", "New Valley"], ["مطروح", "Matrouh"],
      ["شمال سيناء", "North Sinai"], ["جنوب سيناء", "South Sinai"],
    ]),
  },
  {
    code: "SA", ar: "السعودية", en: "Saudi Arabia", kind: "region",
    divisions: d([
      ["الرياض", "Riyadh"], ["مكة المكرمة", "Makkah"], ["المدينة المنورة", "Madinah"], ["المنطقة الشرقية", "Eastern Province"],
      ["القصيم", "Qassim"], ["عسير", "Asir"], ["تبوك", "Tabuk"], ["حائل", "Hail"], ["الحدود الشمالية", "Northern Borders"],
      ["جازان", "Jazan"], ["نجران", "Najran"], ["الباحة", "Al Bahah"], ["الجوف", "Al Jawf"],
    ]),
  },
  {
    code: "AE", ar: "الإمارات", en: "UAE", kind: "emirate",
    divisions: d([
      ["أبوظبي", "Abu Dhabi"], ["دبي", "Dubai"], ["الشارقة", "Sharjah"], ["عجمان", "Ajman"],
      ["أم القيوين", "Umm Al Quwain"], ["رأس الخيمة", "Ras Al Khaimah"], ["الفجيرة", "Fujairah"],
    ]),
  },
  {
    code: "KW", ar: "الكويت", en: "Kuwait", kind: "governorate",
    divisions: d([
      ["العاصمة", "Capital"], ["حولي", "Hawalli"], ["الفروانية", "Farwaniya"], ["الأحمدي", "Ahmadi"],
      ["الجهراء", "Jahra"], ["مبارك الكبير", "Mubarak Al-Kabeer"],
    ]),
  },
  {
    code: "QA", ar: "قطر", en: "Qatar", kind: "municipality",
    divisions: d([
      ["الدوحة", "Doha"], ["الريان", "Al Rayyan"], ["الوكرة", "Al Wakrah"], ["الخور", "Al Khor"],
      ["الشمال", "Al Shamal"], ["أم صلال", "Umm Salal"], ["الضعاين", "Al Daayen"], ["الشيحانية", "Al Shahaniya"],
    ]),
  },
  {
    code: "BH", ar: "البحرين", en: "Bahrain", kind: "governorate",
    divisions: d([["العاصمة", "Capital"], ["المحرق", "Muharraq"], ["الشمالية", "Northern"], ["الجنوبية", "Southern"]]),
  },
  {
    code: "OM", ar: "عُمان", en: "Oman", kind: "governorate",
    divisions: d([
      ["مسقط", "Muscat"], ["ظفار", "Dhofar"], ["مسندم", "Musandam"], ["البريمي", "Al Buraimi"],
      ["الداخلية", "Ad Dakhiliyah"], ["شمال الباطنة", "North Al Batinah"], ["جنوب الباطنة", "South Al Batinah"],
      ["شمال الشرقية", "North Ash Sharqiyah"], ["جنوب الشرقية", "South Ash Sharqiyah"], ["الظاهرة", "Ad Dhahirah"],
      ["الوسطى", "Al Wusta"],
    ]),
  },
  {
    code: "JO", ar: "الأردن", en: "Jordan", kind: "governorate",
    divisions: d([
      ["عمّان", "Amman"], ["إربد", "Irbid"], ["الزرقاء", "Zarqa"], ["البلقاء", "Balqa"], ["مأدبا", "Madaba"],
      ["الكرك", "Karak"], ["الطفيلة", "Tafilah"], ["معان", "Ma'an"], ["العقبة", "Aqaba"], ["المفرق", "Mafraq"],
      ["جرش", "Jerash"], ["عجلون", "Ajloun"],
    ]),
  },
  {
    code: "LB", ar: "لبنان", en: "Lebanon", kind: "governorate",
    divisions: d([
      ["بيروت", "Beirut"], ["جبل لبنان", "Mount Lebanon"], ["الشمال", "North"], ["عكار", "Akkar"],
      ["البقاع", "Beqaa"], ["بعلبك الهرمل", "Baalbek-Hermel"], ["الجنوب", "South"], ["النبطية", "Nabatieh"],
      ["كسروان جبيل", "Keserwan-Jbeil"],
    ]),
  },
  {
    code: "PS", ar: "فلسطين", en: "Palestine", kind: "governorate",
    divisions: d([
      ["القدس", "Jerusalem"], ["رام الله والبيرة", "Ramallah and Al-Bireh"], ["الخليل", "Hebron"], ["بيت لحم", "Bethlehem"],
      ["نابلس", "Nablus"], ["جنين", "Jenin"], ["طولكرم", "Tulkarm"], ["قلقيلية", "Qalqilya"], ["سلفيت", "Salfit"],
      ["طوباس", "Tubas"], ["أريحا والأغوار", "Jericho"], ["غزة", "Gaza"], ["شمال غزة", "North Gaza"],
      ["دير البلح", "Deir al-Balah"], ["خان يونس", "Khan Yunis"], ["رفح", "Rafah"],
    ]),
  },
  {
    code: "SY", ar: "سوريا", en: "Syria", kind: "governorate",
    divisions: d([
      ["دمشق", "Damascus"], ["ريف دمشق", "Rif Dimashq"], ["حلب", "Aleppo"], ["حمص", "Homs"], ["حماة", "Hama"],
      ["اللاذقية", "Latakia"], ["طرطوس", "Tartus"], ["إدلب", "Idlib"], ["الرقة", "Raqqa"], ["دير الزور", "Deir ez-Zor"],
      ["الحسكة", "Al-Hasakah"], ["درعا", "Daraa"], ["السويداء", "As-Suwayda"], ["القنيطرة", "Quneitra"],
    ]),
  },
  {
    code: "IQ", ar: "العراق", en: "Iraq", kind: "governorate",
    divisions: d([
      ["بغداد", "Baghdad"], ["البصرة", "Basra"], ["نينوى", "Nineveh"], ["أربيل", "Erbil"], ["السليمانية", "Sulaymaniyah"],
      ["دهوك", "Duhok"], ["كركوك", "Kirkuk"], ["الأنبار", "Anbar"], ["بابل", "Babylon"], ["كربلاء", "Karbala"],
      ["النجف", "Najaf"], ["القادسية", "Al-Qadisiyah"], ["المثنى", "Muthanna"], ["ذي قار", "Dhi Qar"],
      ["ميسان", "Maysan"], ["واسط", "Wasit"], ["ديالى", "Diyala"], ["صلاح الدين", "Saladin"], ["حلبجة", "Halabja"],
    ]),
  },
  {
    code: "YE", ar: "اليمن", en: "Yemen", kind: "governorate",
    divisions: d([
      ["أمانة العاصمة", "Sanaa City"], ["صنعاء", "Sanaa"], ["عدن", "Aden"], ["تعز", "Taiz"], ["الحديدة", "Hodeidah"],
      ["إب", "Ibb"], ["ذمار", "Dhamar"], ["حضرموت", "Hadramaut"], ["المهرة", "Al Mahrah"], ["شبوة", "Shabwah"],
      ["أبين", "Abyan"], ["لحج", "Lahij"], ["الضالع", "Ad Dali"], ["البيضاء", "Al Bayda"], ["مأرب", "Marib"],
      ["الجوف", "Al Jawf"], ["صعدة", "Saada"], ["حجة", "Hajjah"], ["عمران", "Amran"], ["المحويت", "Al Mahwit"],
      ["ريمة", "Raymah"], ["أرخبيل سقطرى", "Socotra"],
    ]),
  },
  {
    code: "LY", ar: "ليبيا", en: "Libya", kind: "district",
    divisions: d([
      ["طرابلس", "Tripoli"], ["بنغازي", "Benghazi"], ["مصراتة", "Misrata"], ["الزاوية", "Zawiya"], ["الجفارة", "Jafara"],
      ["المرقب", "Murqub"], ["النقاط الخمس", "Nuqat al Khams"], ["الجبل الغربي", "Jabal al Gharbi"], ["نالوت", "Nalut"],
      ["سرت", "Sirte"], ["الجفرة", "Jufra"], ["وادي الحياة", "Wadi al Hayaa"], ["وادي الشاطئ", "Wadi al Shatii"],
      ["سبها", "Sabha"], ["مرزق", "Murzuq"], ["غات", "Ghat"], ["الكفرة", "Kufra"], ["الواحات", "Al Wahat"],
      ["البطنان", "Butnan"], ["درنة", "Derna"], ["الجبل الأخضر", "Jabal al Akhdar"], ["المرج", "Marj"],
    ]),
  },
  {
    code: "TN", ar: "تونس", en: "Tunisia", kind: "governorate",
    divisions: d([
      ["تونس", "Tunis"], ["أريانة", "Ariana"], ["بن عروس", "Ben Arous"], ["منوبة", "Manouba"], ["نابل", "Nabeul"],
      ["زغوان", "Zaghouan"], ["بنزرت", "Bizerte"], ["باجة", "Beja"], ["جندوبة", "Jendouba"], ["الكاف", "Kef"],
      ["سليانة", "Siliana"], ["سوسة", "Sousse"], ["المنستير", "Monastir"], ["المهدية", "Mahdia"], ["صفاقس", "Sfax"],
      ["القيروان", "Kairouan"], ["القصرين", "Kasserine"], ["سيدي بوزيد", "Sidi Bouzid"], ["قابس", "Gabes"],
      ["مدنين", "Medenine"], ["تطاوين", "Tataouine"], ["قفصة", "Gafsa"], ["توزر", "Tozeur"], ["قبلي", "Kebili"],
    ]),
  },
  {
    code: "DZ", ar: "الجزائر", en: "Algeria", kind: "state",
    divisions: d([
      ["أدرار", "Adrar"], ["الشلف", "Chlef"], ["الأغواط", "Laghouat"], ["أم البواقي", "Oum El Bouaghi"], ["باتنة", "Batna"],
      ["بجاية", "Bejaia"], ["بسكرة", "Biskra"], ["بشار", "Bechar"], ["البليدة", "Blida"], ["البويرة", "Bouira"],
      ["تمنراست", "Tamanrasset"], ["تبسة", "Tebessa"], ["تلمسان", "Tlemcen"], ["تيارت", "Tiaret"], ["تيزي وزو", "Tizi Ouzou"],
      ["الجزائر", "Algiers"], ["الجلفة", "Djelfa"], ["جيجل", "Jijel"], ["سطيف", "Setif"], ["سعيدة", "Saida"],
      ["سكيكدة", "Skikda"], ["سيدي بلعباس", "Sidi Bel Abbes"], ["عنابة", "Annaba"], ["قالمة", "Guelma"],
      ["قسنطينة", "Constantine"], ["المدية", "Medea"], ["مستغانم", "Mostaganem"], ["المسيلة", "M'Sila"],
      ["معسكر", "Mascara"], ["ورقلة", "Ouargla"], ["وهران", "Oran"], ["البيض", "El Bayadh"], ["إليزي", "Illizi"],
      ["برج بوعريريج", "Bordj Bou Arreridj"], ["بومرداس", "Boumerdes"], ["الطارف", "El Tarf"], ["تندوف", "Tindouf"],
      ["تيسمسيلت", "Tissemsilt"], ["الوادي", "El Oued"], ["خنشلة", "Khenchela"], ["سوق أهراس", "Souk Ahras"],
      ["تيبازة", "Tipaza"], ["ميلة", "Mila"], ["عين الدفلى", "Ain Defla"], ["النعامة", "Naama"],
      ["عين تموشنت", "Ain Temouchent"], ["غرداية", "Ghardaia"], ["غليزان", "Relizane"], ["تيميمون", "Timimoun"],
      ["برج باجي مختار", "Bordj Badji Mokhtar"], ["أولاد جلال", "Ouled Djellal"], ["بني عباس", "Beni Abbes"],
      ["عين صالح", "In Salah"], ["عين قزام", "In Guezzam"], ["توقرت", "Touggourt"], ["جانت", "Djanet"],
      ["المغير", "El M'Ghair"], ["المنيعة", "El Meniaa"],
    ]),
  },
  {
    code: "MA", ar: "المغرب", en: "Morocco", kind: "region",
    divisions: d([
      ["طنجة تطوان الحسيمة", "Tanger-Tetouan-Al Hoceima"], ["الشرق", "Oriental"], ["فاس مكناس", "Fes-Meknes"],
      ["الرباط سلا القنيطرة", "Rabat-Sale-Kenitra"], ["بني ملال خنيفرة", "Beni Mellal-Khenifra"],
      ["الدار البيضاء سطات", "Casablanca-Settat"], ["مراكش آسفي", "Marrakesh-Safi"], ["درعة تافيلالت", "Draa-Tafilalet"],
      ["سوس ماسة", "Souss-Massa"], ["كلميم واد نون", "Guelmim-Oued Noun"], ["العيون الساقية الحمراء", "Laayoune-Sakia El Hamra"],
      ["الداخلة وادي الذهب", "Dakhla-Oued Ed-Dahab"],
    ]),
  },
  {
    code: "SD", ar: "السودان", en: "Sudan", kind: "state",
    divisions: d([
      ["الخرطوم", "Khartoum"], ["الجزيرة", "Al Jazirah"], ["البحر الأحمر", "Red Sea"], ["كسلا", "Kassala"],
      ["القضارف", "Gedaref"], ["سنار", "Sennar"], ["النيل الأبيض", "White Nile"], ["النيل الأزرق", "Blue Nile"],
      ["نهر النيل", "River Nile"], ["الشمالية", "Northern"], ["شمال كردفان", "North Kordofan"],
      ["جنوب كردفان", "South Kordofan"], ["غرب كردفان", "West Kordofan"], ["شمال دارفور", "North Darfur"],
      ["جنوب دارفور", "South Darfur"], ["شرق دارفور", "East Darfur"], ["غرب دارفور", "West Darfur"],
      ["وسط دارفور", "Central Darfur"],
    ]),
  },
  {
    code: "MR", ar: "موريتانيا", en: "Mauritania", kind: "region",
    divisions: d([
      ["نواكشوط الغربية", "Nouakchott-Ouest"], ["نواكشوط الشمالية", "Nouakchott-Nord"], ["نواكشوط الجنوبية", "Nouakchott-Sud"],
      ["داخلت نواذيبو", "Dakhlet Nouadhibou"], ["الحوض الشرقي", "Hodh Ech Chargui"], ["الحوض الغربي", "Hodh El Gharbi"],
      ["العصابة", "Assaba"], ["كوركول", "Gorgol"], ["البراكنة", "Brakna"], ["الترارزة", "Trarza"], ["آدرار", "Adrar"],
      ["تكانت", "Tagant"], ["كيدي ماغا", "Guidimaka"], ["تيرس زمور", "Tiris Zemmour"], ["إينشيري", "Inchiri"],
    ]),
  },
  {
    code: "SO", ar: "الصومال", en: "Somalia", kind: "region",
    divisions: d([
      ["بنادر", "Banadir"], ["أودل", "Awdal"], ["وقوي جلبيد", "Woqooyi Galbeed"], ["توجدير", "Togdheer"], ["سول", "Sool"],
      ["سناج", "Sanaag"], ["باري", "Bari"], ["نوجال", "Nugal"], ["مدق", "Mudug"], ["جلجدود", "Galguduud"],
      ["هيران", "Hiran"], ["شبيلي الوسطى", "Middle Shabelle"], ["شبيلي السفلى", "Lower Shabelle"], ["باي", "Bay"],
      ["بكول", "Bakool"], ["جدو", "Gedo"], ["جوبا الوسطى", "Middle Juba"], ["جوبا السفلى", "Lower Juba"],
    ]),
  },
  {
    code: "DJ", ar: "جيبوتي", en: "Djibouti", kind: "region",
    divisions: d([
      ["جيبوتي", "Djibouti City"], ["علي صبيح", "Ali Sabieh"], ["دخيل", "Dikhil"], ["تاجورة", "Tadjourah"],
      ["أوبوك", "Obock"], ["عرتا", "Arta"],
    ]),
  },
  {
    code: "KM", ar: "جزر القمر", en: "Comoros", kind: "island",
    divisions: d([["القمر الكبرى", "Grande Comore"], ["أنجوان", "Anjouan"], ["موهيلي", "Moheli"]]),
  },
];

export const ARAB_COUNTRY_CODES = ARAB_COUNTRIES.map((c) => c.code);

export function findCountry(code: string | null | undefined): ArabCountry | undefined {
  if (!code) return undefined;
  const up = code.toUpperCase();
  return ARAB_COUNTRIES.find((c) => c.code === up);
}

/** Regional-indicator emoji flag for an ISO code ("EG" → 🇪🇬). */
export function flagEmoji(code: string): string {
  return code
    .toUpperCase()
    .split("")
    .map((ch) => String.fromCodePoint(0x1f1e6 + ch.charCodeAt(0) - 65))
    .join("");
}

/** Arabic letters folded so "أ/إ/آ" match "ا", "ة" matches "ه", "ى" matches "ي". */
function fold(s: string): string {
  return s
    .toLowerCase()
    .replace(/[ً-ْـ]/g, "")
    .replace(/[أإآ]/g, "ا")
    .replace(/ة/g, "ه")
    .replace(/ى/g, "ي")
    .trim();
}

/** Matches a query against both the Arabic and the English name. */
export function matchesQuery(item: { ar: string; en: string }, query: string): boolean {
  const q = fold(query);
  if (!q) return true;
  return fold(item.ar).includes(q) || fold(item.en).includes(q);
}
