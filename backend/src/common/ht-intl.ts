/**
 * Haitian Creole names that Intl does not have (no CLDR data for «ht»; «fr-HT» gives them in French).
 * Same file in frontend/src/lib/i18n/ht-intl.ts and backend/src/common/ht-intl.ts.
 * Countries that are not listed keep the French name.
 */
export const HT_COUNTRIES: Record<string, string> = {
  US: 'Etazini', DO: 'Repiblik Dominikèn', HT: 'Ayiti', CA: 'Kanada', MX: 'Meksik', BR: 'Brezil',
  AR: 'Ajantin', CL: 'Chili', CO: 'Kolonbi', PE: 'Pewou', EC: 'Ekwatè', VE: 'Venezwela',
  BO: 'Bolivi', PY: 'Paragwe', UY: 'Irigwe', GY: 'Giyana', SR: 'Sirinam', GF: 'Giyàn franse',
  GT: 'Gwatemala', HN: 'Ondiras', SV: 'Salvadò', NI: 'Nikaragwa', CR: 'Kosta Rika', PA: 'Panama',
  BZ: 'Beliz', CU: 'Kiba', JM: 'Jamayik', PR: 'Pòtoriko', BS: 'Bahamas', BB: 'Babad',
  TT: 'Trinidad ak Tobago', GP: 'Gwadloup', MQ: 'Matinik', DM: 'Dominik', GD: 'Grenad', LC: 'Sent Lisi',
  VC: 'Sen Vensan ak Grenadin', AG: 'Antigwa ak Babouda', KN: 'Sen Kits ak Nevis', MF: 'Sen Maten (pati franse)', SX: 'Sen Maten (pati olandè)', BL: 'Sen Batelemi',
  AW: 'Awouba', CW: 'Kiraso', TC: 'Zile Tik ak Kayikòs', KY: 'Zile Kayiman', VI: 'Zile Vyèj Etazini', VG: 'Zile Vyèj Britanik',
  BM: 'Bèmid', FR: 'Frans', ES: 'Espay', PT: 'Pòtigal', IT: 'Itali', DE: 'Almay',
  GB: 'Wayòm Ini', IE: 'Ilann', BE: 'Bèljik', NL: 'Peyi Ba', LU: 'Liksanbou', CH: 'Swis',
  AT: 'Otrich', DK: 'Danmak', SE: 'Syèd', NO: 'Nòvèj', FI: 'Fenlann', IS: 'Islann',
  PL: 'Polòy', CZ: 'Repiblik Tchèk', SK: 'Slovaki', HU: 'Ongri', RO: 'Woumani', BG: 'Bilgari',
  GR: 'Grès', TR: 'Tiki', UA: 'Ikrèn', RU: 'Larisi', HR: 'Kwoasi', RS: 'Sèbi',
  SI: 'Sloveni', AL: 'Albani', EE: 'Estoni', LV: 'Letoni', LT: 'Lityani', CY: 'Chip',
  MT: 'Malt', CN: 'Lachin', JP: 'Japon', KR: 'Kore di Sid', KP: 'Kore di Nò', IN: 'End',
  PK: 'Pakistan', ID: 'Endonezi', PH: 'Filipin', TH: 'Tayilann', VN: 'Vyetnam', MY: 'Malezi',
  SG: 'Sengapou', TW: 'Taywan', HK: 'Ong Kong', IL: 'Izrayèl', SA: 'Arabi Sawoudit', AE: 'Emira Arab Ini',
  IQ: 'Irak', IR: 'Iran', SY: 'Siri', LB: 'Liban', JO: 'Jòdani', EG: 'Ejip',
  MA: 'Mawòk', DZ: 'Aljeri', TN: 'Tinizi', LY: 'Libi', SN: 'Senegal', CI: 'Kòt Divwa',
  BJ: 'Benen', TG: 'Togo', GH: 'Gana', NG: 'Nijerya', CM: 'Kamewoun', CD: 'Repiblik Demokratik Kongo',
  CG: 'Kongo', GN: 'Gine', ML: 'Mali', NE: 'Nijè', BF: 'Bikina Faso', ET: 'Etyopi',
  KE: 'Kenya', TZ: 'Tanzani', UG: 'Ouganda', RW: 'Rwanda', BI: 'Bouroundi', AO: 'Angola',
  MZ: 'Mozanbik', ZA: 'Afrik di Sid', MG: 'Madagaska', AU: 'Ostrali', NZ: 'Nouvèl Zeland',
};

const MONTHS: Record<string, string> = {
  janvier: 'janvye', février: 'fevriye', mars: 'mas', avril: 'avril', mai: 'me', juin: 'jen', juillet: 'jiyè', août: 'out',
  septembre: 'septanm', octobre: 'oktòb', novembre: 'novanm', décembre: 'desanm',
  'janv.': 'janv.', 'févr.': 'fevr.', 'juil.': 'jiyè', 'sept.': 'sept.', 'oct.': 'okt.', 'nov.': 'nov.', 'déc.': 'des.',
};
const MONTH_RE = /janvier|février|mars|avril|mai|juin|juillet|août|septembre|octobre|novembre|décembre|janv\.|févr\.|juil\.|sept\.|oct\.|nov\.|déc\./g;

/** Puts the month of a date already formatted with «fr-HT» in Haitian Creole («23 décembre» → «23 desanm»). */
export const htDate = (s: string) => s.replace(MONTH_RE, (m) => MONTHS[m]).replace(' à ', ' a ');
