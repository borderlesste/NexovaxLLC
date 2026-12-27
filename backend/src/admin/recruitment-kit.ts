/**
 * Seller recruitment kit (Admin → Captación, setting recruitment.kit): channels with their tracking link,
 * message templates in the five marketplace languages, and the rules of the «tiendas captadas» report.
 *
 * Templates never carry fixed numbers: {comision}, {retiro_minimo}, {dias_retencion} and {enlace} are filled
 * in the admin screen with the live values (global commission, payout policy, channel link), so a message
 * copied today always says what the marketplace really charges.
 */
import { badRequest } from '../common/errors';

export const RECRUITMENT_LANGS = ['es', 'en', 'fr', 'ht', 'pt'] as const;
export type RecruitmentLang = (typeof RECRUITMENT_LANGS)[number];

export type RecruitmentChannel = { id: string; name: string; source: string; medium: string; active: boolean };
export type RecruitmentTemplate = { id: string; title: string; channelIds: string[]; texts: Record<RecruitmentLang, string> };
export type RecruitmentPlanStep = { day: number; title: string; description: string; channelId: string | null; templateId: string | null };
export type RecruitmentKit = {
  /** Page the links point to (path on marketplace.base_url). */
  landingPath: string;
  /** utm_campaign of the links. */
  campaign: string;
  /** A store counts as recruited by a link only if it registers within these days of the first visit. */
  attributionDays: number;
  /** Published products a recruited store needs to count as «activa» in the report. */
  activeMinProducts: number;
  channels: RecruitmentChannel[];
  templates: RecruitmentTemplate[];
  /** Days after a contact to suggest the next step (follow-up) for a new prospect. */
  followUpDays: number;
  /** Template offered to write to a prospect by WhatsApp (in the prospect's language). */
  followUpTemplateId: string | null;
  /** Prospects marked «No interesado» are deleted after these days without changes (personal data). */
  discardedRetentionDays: number;
  /** Plan loaded as tasks (Tareas → Cargar plan): day 1 is the start date chosen. */
  plan: RecruitmentPlanStep[];
};

export const RECRUITMENT_LIMITS = {
  attributionDays: [1, 180],
  activeMinProducts: [1, 50],
  channels: 40,
  templates: 100,
  textLength: 3000,
  followUpDays: [1, 60],
  discardedRetentionDays: [7, 730],
  planDays: [1, 365],
  planSteps: 200,
} as const;

/** Placeholders the admin screen fills with live values. */
export const RECRUITMENT_PLACEHOLDERS = ['{comision}', '{retiro_minimo}', '{dias_retencion}', '{enlace}'] as const;

const slug = (v: unknown, max: number) =>
  String(v ?? '')
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, max);
const text = (v: unknown, max: number) => String(v ?? '').replace(/\r\n/g, '\n').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').trim().slice(0, max);
const clampInt = (v: unknown, [min, max]: readonly [number, number], def: number) => {
  const n = Number(v);
  return Number.isInteger(n) ? Math.min(Math.max(n, min), max) : def;
};

/** Cleans a kit (from the database or from the admin). Throws a readable error for a kit that can't be saved. */
export function normalizeRecruitmentKit(raw: unknown, strict = false): RecruitmentKit {
  const k = (raw && typeof raw === 'object' ? raw : {}) as Partial<RecruitmentKit>;
  const d = DEFAULT_RECRUITMENT_KIT;
  const path = text(k.landingPath ?? d.landingPath, 120);
  const landingPath = /^\/[A-Za-z0-9/_-]*$/.test(path) && !path.startsWith('//') ? path : d.landingPath;
  const channels: RecruitmentChannel[] = [];
  const seen = new Set<string>();
  for (const c of (Array.isArray(k.channels) ? k.channels : d.channels).slice(0, RECRUITMENT_LIMITS.channels)) {
    const name = text((c as any)?.name, 60);
    const source = slug((c as any)?.source, 40);
    const medium = slug((c as any)?.medium, 40) || 'social';
    if (!name || !source) {
      if (strict) throw badRequest('RECRUITMENT_CHANNEL_INVALID', 'Cada canal necesita un nombre y una fuente (utm_source).');
      continue;
    }
    if (seen.has(`${source}|${medium}`)) {
      if (strict) throw badRequest('RECRUITMENT_CHANNEL_DUPLICATE', 'Hay dos canales con la misma fuente y el mismo medio.');
      continue;
    }
    seen.add(`${source}|${medium}`);
    const id = slug((c as any)?.id, 40) || source;
    channels.push({ id: channels.some((x) => x.id === id) ? `${id}-${channels.length}` : id, name, source, medium, active: (c as any)?.active !== false });
  }
  const ids = new Set(channels.map((c) => c.id));
  const templates: RecruitmentTemplate[] = [];
  for (const t of (Array.isArray(k.templates) ? k.templates : d.templates).slice(0, RECRUITMENT_LIMITS.templates)) {
    const title = text((t as any)?.title, 80);
    const src = ((t as any)?.texts ?? {}) as Record<string, unknown>;
    const texts = Object.fromEntries(RECRUITMENT_LANGS.map((l) => [l, text(src[l], RECRUITMENT_LIMITS.textLength)])) as Record<RecruitmentLang, string>;
    if (!title || !texts.es) {
      if (strict) throw badRequest('RECRUITMENT_TEMPLATE_INVALID', 'Cada plantilla necesita un título y el texto en español.');
      continue;
    }
    const id = slug((t as any)?.id, 40) || `t${templates.length + 1}`;
    templates.push({
      id: templates.some((x) => x.id === id) ? `${id}-${templates.length}` : id,
      title,
      channelIds: (Array.isArray((t as any)?.channelIds) ? (t as any).channelIds : []).map((x: unknown) => slug(x, 40)).filter((x: string) => ids.has(x)),
      texts,
    });
  }
  const tplIds = new Set(templates.map((t) => t.id));
  const plan: RecruitmentPlanStep[] = [];
  for (const p of (Array.isArray(k.plan) ? k.plan : d.plan).slice(0, RECRUITMENT_LIMITS.planSteps)) {
    const title = text((p as any)?.title, 200);
    if (!title) {
      if (strict) throw badRequest('RECRUITMENT_PLAN_INVALID', 'Cada paso del plan necesita un título.');
      continue;
    }
    const cid = slug((p as any)?.channelId, 40);
    const tid = slug((p as any)?.templateId, 40);
    plan.push({
      day: clampInt((p as any)?.day, RECRUITMENT_LIMITS.planDays, 1),
      title,
      description: text((p as any)?.description, 1000),
      channelId: cid && ids.has(cid) ? cid : null,
      templateId: tid && tplIds.has(tid) ? tid : null,
    });
  }
  plan.sort((a, b) => a.day - b.day);
  const fu = slug(k.followUpTemplateId === undefined ? d.followUpTemplateId : k.followUpTemplateId, 40);
  return {
    landingPath,
    campaign: slug(k.campaign, 60) || d.campaign,
    attributionDays: clampInt(k.attributionDays, RECRUITMENT_LIMITS.attributionDays, d.attributionDays),
    activeMinProducts: clampInt(k.activeMinProducts, RECRUITMENT_LIMITS.activeMinProducts, d.activeMinProducts),
    channels,
    templates,
    followUpDays: clampInt(k.followUpDays, RECRUITMENT_LIMITS.followUpDays, d.followUpDays),
    followUpTemplateId: fu && tplIds.has(fu) ? fu : null,
    discardedRetentionDays: clampInt(k.discardedRetentionDays, RECRUITMENT_LIMITS.discardedRetentionDays, d.discardedRetentionDays),
    plan,
  };
}

/** Link of a channel: landing page + utm_source / utm_medium / utm_campaign. */
export function channelLink(baseUrl: string, kit: Pick<RecruitmentKit, 'landingPath' | 'campaign'>, c: Pick<RecruitmentChannel, 'source' | 'medium'>) {
  const u = new URL(kit.landingPath, baseUrl.replace(/\/+$/, '') + '/');
  u.searchParams.set('utm_source', c.source);
  u.searchParams.set('utm_medium', c.medium);
  u.searchParams.set('utm_campaign', kit.campaign);
  return u.toString();
}

/** First-visit campaign data sent with a store registration; null when there is none or it is too old. */
export function normalizeAcquisition(a: unknown, attributionDays: number, now = new Date()) {
  if (!a || typeof a !== 'object') return null;
  const x = a as Record<string, unknown>;
  const source = slug(x.source, 60);
  if (!source) return null;
  const seen = x.firstSeenAt ? new Date(String(x.firstSeenAt)) : now;
  if (Number.isNaN(seen.getTime()) || seen.getTime() > now.getTime() + 300_000) return null;
  if (now.getTime() - seen.getTime() > attributionDays * 86_400_000) return null;
  const path = text(x.landingPath, 200);
  return {
    source,
    medium: slug(x.medium, 60) || null,
    campaign: slug(x.campaign, 60) || null,
    content: slug(x.content, 60) || null,
    landingPath: /^\/[^\s]*$/.test(path) && !path.startsWith('//') ? path : null,
    firstSeenAt: seen,
  };
}

const ch = (id: string, name: string, source: string, medium: string): RecruitmentChannel => ({ id, name, source, medium, active: true });
const step = (day: number, title: string, description: string, channelId: string | null, templateId: string | null): RecruitmentPlanStep => ({ day, title, description, channelId, templateId });
const tpl = (id: string, title: string, channelIds: string[], es: string, en: string, fr: string, ht: string, pt: string): RecruitmentTemplate => ({
  id, title, channelIds, texts: { es, en, fr, ht, pt },
});

/** Starting kit (the 30-day plan of 2026-12-09). Everything here is editable in Admin → Captación. */
export const DEFAULT_RECRUITMENT_KIT: RecruitmentKit = {
  landingPath: '/vende-en-nexovax',
  campaign: 'vendedores30',
  attributionDays: 60,
  activeMinProducts: 3,
  channels: [
    ch('whatsapp', 'WhatsApp', 'whatsapp', 'social'),
    ch('facebook', 'Facebook', 'facebook', 'social'),
    ch('instagram', 'Instagram', 'instagram', 'social'),
    ch('tiktok', 'TikTok', 'tiktok', 'social'),
    ch('youtube', 'YouTube', 'youtube', 'video'),
    ch('linkedin', 'LinkedIn', 'linkedin', 'social'),
    ch('reddit', 'Reddit', 'reddit', 'social'),
    ch('telegram', 'Telegram', 'telegram', 'social'),
    ch('discord', 'Discord', 'discord', 'social'),
    ch('email', 'Correo y alianzas', 'email', 'outreach'),
    ch('qr', 'Volantes y ferias (QR)', 'qr', 'offline'),
  ],
  templates: [
    tpl('estado', 'Estado de WhatsApp / texto corto', ['whatsapp', 'facebook', 'instagram'],
      '¿Tienes algo que vender? 🏪 Abre tu tienda en NEXOVAX en minutos. Sin mensualidad: solo pagas comisión cuando vendes. Tus clientes pagan con tarjeta o transferencia bancaria y compran en 5 idiomas. 👉 {enlace}',
      'Got something to sell? 🏪 Open your store on NEXOVAX in minutes. No monthly fee: you only pay a commission when you sell. Customers pay by card or bank transfer and shop in 5 languages. 👉 {enlace}',
      'Vous avez quelque chose à vendre ? 🏪 Ouvrez votre boutique sur NEXOVAX en quelques minutes. Pas d’abonnement mensuel : vous payez une commission seulement quand vous vendez. Vos clients paient par carte ou virement bancaire et achètent en 5 langues. 👉 {enlace}',
      'Ou gen yon bagay pou vann? 🏪 Louvri boutik ou sou NEXOVAX nan kèk minit. Pa gen frè chak mwa: ou peye yon komisyon sèlman lè ou vann. Kliyan yo peye ak kat oswa transfè labank epi yo achte nan 5 lang. 👉 {enlace}',
      'Tem algo para vender? 🏪 Abra sua loja na NEXOVAX em minutos. Sem mensalidade: você só paga comissão quando vende. Seus clientes pagam com cartão ou transferência bancária e compram em 5 idiomas. 👉 {enlace}'),
    tpl('personal', 'Mensaje personal (alguien que conoces)', ['whatsapp'],
      '¡Hola [nombre]! ¿Cómo estás? Vi que vendes [producto]. Estoy invitando a personas con negocio a abrir su tienda en NEXOVAX, un marketplace nuevo con varios vendedores. La tienda queda activa al instante, subes tus productos con fotos y variantes, y tus clientes pagan con tarjeta o transferencia bancaria. No hay mensualidad: solo una comisión de {comision} cuando vendes. Además, los clientes pueden comprar en español, inglés, francés, criollo y portugués. Aquí ves cómo funciona: {enlace}. Si quieres, te ayudo a abrirla en 10 minutos por videollamada.',
      'Hi [name]! Hope you’re well. I saw you sell [product]. I’m inviting small business owners to open their store on NEXOVAX, a new multi-vendor marketplace. Your store is live right away, you upload products with photos and variants, and customers pay by card or bank transfer. There’s no monthly fee, just a {comision} commission when you make a sale. Shoppers can also buy in English, Spanish, French, Haitian Creole and Portuguese. Here’s how it works: {enlace}. If you’d like, I can help you set it up in 10 minutes on a video call.',
      'Bonjour [prénom] ! J’espère que tu vas bien. J’ai vu que tu vends [produit]. J’invite des entrepreneurs à ouvrir leur boutique sur NEXOVAX, une nouvelle place de marché avec plusieurs vendeurs. Ta boutique est active tout de suite, tu publies tes produits avec photos et variantes, et tes clients paient par carte ou virement bancaire. Pas d’abonnement mensuel : seulement une commission de {comision} quand tu vends. Les clients peuvent acheter en français, créole haïtien, anglais, espagnol et portugais. Voici comment ça marche : {enlace}. Si tu veux, je t’aide à l’ouvrir en 10 minutes par appel vidéo.',
      'Bonjou [non]! Kijan ou ye? Mwen wè ou vann [pwodwi]. M ap envite moun ki gen ti biznis pou yo louvri boutik yo sou NEXOVAX, yon nouvo mache sou entènèt ak plizyè machann. Boutik ou aktif touswit, ou mete pwodwi ou yo ak foto ak varyant, epi kliyan yo peye ak kat oswa transfè labank. Pa gen frè chak mwa: se yon komisyon {comision} sèlman lè ou vann. Kliyan yo ka achte an kreyòl, franse, angle, panyòl ak pòtigè. Gade kijan sa mache: {enlace}. Si ou vle, m ka ede w louvri l nan 10 minit pa apèl videyo.',
      'Oi, [nome]! Tudo bem? Vi que você vende [produto]. Estou convidando pessoas com negócio para abrir sua loja na NEXOVAX, um marketplace novo com vários vendedores. A loja fica ativa na hora, você publica seus produtos com fotos e variações, e seus clientes pagam com cartão ou transferência bancária. Não há mensalidade: só uma comissão de {comision} quando você vende. Os clientes podem comprar em português, espanhol, inglês, francês e crioulo haitiano. Veja como funciona: {enlace}. Se quiser, eu te ajudo a abrir em 10 minutos por videochamada.'),
    tpl('grupo', 'Publicación en grupos (Facebook, Telegram)', ['facebook', 'telegram', 'whatsapp'],
      '🏪 ¿Vendes por Instagram, WhatsApp o en tu local? Abre tu tienda en NEXOVAX\n\n✅ Tu tienda queda activa al instante\n📸 Publica productos con fotos, variantes e inventario, o importa tu catálogo desde Excel\n💳 Tus clientes pagan con tarjeta o transferencia bancaria\n🌎 Clientes que compran en español, inglés, francés, criollo y portugués\n💰 Sin mensualidad: comisión del {comision} solo sobre lo que vendes (no sobre el envío)\n🏦 Retiras desde {retiro_minimo} a tu banco, PayPal, Wise o Zelle\n\nMira los detalles y abre tu tienda aquí 👉 {enlace}\n¿Preguntas? Escríbeme y te ayudo a empezar.',
      '🏪 Selling on Instagram, WhatsApp or from your shop? Open your store on NEXOVAX\n\n✅ Your store goes live right away\n📸 List products with photos, variants and stock, or import your catalog from a spreadsheet\n💳 Customers pay by card or bank transfer\n🌎 Shoppers buy in English, Spanish, French, Haitian Creole and Portuguese\n💰 No monthly fee: {comision} commission only on what you sell (not on shipping)\n🏦 Withdraw from {retiro_minimo} to your bank, PayPal, Wise or Zelle\n\nSee the details and open your store here 👉 {enlace}\nQuestions? Message me and I’ll help you get started.',
      '🏪 Vous vendez sur Instagram, WhatsApp ou en boutique ? Ouvrez votre boutique sur NEXOVAX\n\n✅ Votre boutique est active immédiatement\n📸 Publiez vos produits avec photos, variantes et stock, ou importez votre catalogue depuis Excel\n💳 Vos clients paient par carte ou virement bancaire\n🌎 Des clients qui achètent en français, créole haïtien, anglais, espagnol et portugais\n💰 Pas d’abonnement : commission de {comision} uniquement sur vos ventes (pas sur la livraison)\n🏦 Retraits dès {retiro_minimo} vers votre banque, PayPal, Wise ou Zelle\n\nDétails et inscription ici 👉 {enlace}\nDes questions ? Écrivez-moi, je vous aide à démarrer.',
      '🏪 Ou vann sou Instagram, WhatsApp oswa nan magazen w? Louvri boutik ou sou NEXOVAX\n\n✅ Boutik ou aktif touswit\n📸 Mete pwodwi ou ak foto, varyant ak estòk, oswa enpòte tout katalòg ou ak yon fichye Excel\n💳 Kliyan yo peye ak kat oswa transfè labank\n🌎 Kliyan ki achte an kreyòl, franse, angle, panyòl ak pòtigè\n💰 Pa gen frè chak mwa: komisyon {comision} sèlman sou sa ou vann (pa sou livrezon an)\n🏦 Ou retire lajan w depi {retiro_minimo} nan bank ou, PayPal, Wise oswa Zelle\n\nGade detay yo epi louvri boutik ou isit la 👉 {enlace}\nOu gen kesyon? Ekri m, m ap ede w kòmanse.',
      '🏪 Vende pelo Instagram, WhatsApp ou na sua loja? Abra sua loja na NEXOVAX\n\n✅ Sua loja fica ativa na hora\n📸 Publique produtos com fotos, variações e estoque, ou importe seu catálogo de uma planilha\n💳 Seus clientes pagam com cartão ou transferência bancária\n🌎 Clientes que compram em português, espanhol, inglês, francês e crioulo haitiano\n💰 Sem mensalidade: comissão de {comision} só sobre o que você vende (não sobre o frete)\n🏦 Saque a partir de {retiro_minimo} para seu banco, PayPal, Wise ou Zelle\n\nVeja os detalhes e abra sua loja aqui 👉 {enlace}\nDúvidas? Me chame que eu te ajudo a começar.'),
    tpl('dm', 'Mensaje directo en frío (Instagram)', ['instagram', 'tiktok'],
      '¡Hola! Me encantan tus [producto] 😍 Soy [nombre] de NEXOVAX, un marketplace nuevo con clientes que compran en 5 idiomas. ¿Te gustaría tener tu tienda ahí? Es sin mensualidad, solo comisión cuando vendes, y tus clientes pagan con tarjeta o transferencia bancaria. Te dejo la info: {enlace}. Si te interesa, te ayudo a montarla.',
      'Hi! Love your [product] 😍 I’m [name] from NEXOVAX, a new marketplace with shoppers in 5 languages. Would you like to have your store there? No monthly fee, just a commission when you sell, and customers pay by card or bank transfer. Here’s the info: {enlace}. Happy to help you set it up.',
      'Bonjour ! J’adore vos [produit] 😍 Je suis [prénom] de NEXOVAX, une nouvelle place de marché avec des clients dans 5 langues. Ça vous dirait d’y avoir votre boutique ? Pas d’abonnement, seulement une commission quand vous vendez, et vos clients paient par carte ou virement bancaire. Voici les infos : {enlace}. Je peux vous aider à l’installer.',
      'Bonjou! M renmen [pwodwi] ou yo anpil 😍 Se [non] m ye, nan NEXOVAX, yon nouvo mache sou entènèt ak kliyan nan 5 lang. Ou ta renmen gen boutik ou la? Pa gen frè chak mwa, se yon komisyon sèlman lè ou vann, epi kliyan yo peye ak kat oswa transfè labank. Men enfòmasyon yo: {enlace}. M ka ede w mete l kanpe.',
      'Oi! Adorei seus [produto] 😍 Sou [nome], da NEXOVAX, um marketplace novo com clientes que compram em 5 idiomas. Que tal ter sua loja lá? Sem mensalidade, só comissão quando você vende, e seus clientes pagam com cartão ou transferência bancária. Aqui estão as informações: {enlace}. Se quiser, eu te ajudo a montar.'),
    tpl('reel', 'Texto para Reel, TikTok o anuncio', ['instagram', 'tiktok', 'youtube', 'facebook'],
      'Tu negocio merece su propia tienda en línea 🏪 En NEXOVAX la abres en minutos, sin mensualidad, y vendes a clientes que compran en 5 idiomas. Pagos con tarjeta y transferencia bancaria, envíos desde tu dirección y retiros a tu banco, PayPal, Wise o Zelle. 👉 {enlace} #emprendedoresdominicanos #emprendedoraslatinas #tiendaonline #nexovax',
      'Your business deserves its own online store 🏪 On NEXOVAX you open it in minutes, with no monthly fee, and sell to shoppers in 5 languages. Card and bank transfer payments, shipping from your address, and withdrawals to your bank, PayPal, Wise or Zelle. 👉 {enlace} #smallbusiness #shopsmall #onlinestore #nexovax',
      'Votre entreprise mérite sa propre boutique en ligne 🏪 Sur NEXOVAX, vous l’ouvrez en quelques minutes, sans abonnement, et vous vendez à des clients dans 5 langues. Paiement par carte et virement bancaire, expédition depuis votre adresse, retraits vers votre banque, PayPal, Wise ou Zelle. 👉 {enlace} #entrepreneur #boutiqueenligne #entrepreneurhaitien #nexovax',
      'Biznis ou merite pwòp boutik li sou entènèt 🏪 Sou NEXOVAX ou louvri l nan kèk minit, san frè chak mwa, epi ou vann bay kliyan nan 5 lang. Peman ak kat ak transfè labank, livrezon soti nan adrès ou, epi ou retire lajan w nan bank, PayPal, Wise oswa Zelle. 👉 {enlace} #biznisayisyen #ayisyen #haitianbusiness #nexovax',
      'Seu negócio merece sua própria loja online 🏪 Na NEXOVAX você abre em minutos, sem mensalidade, e vende para clientes em 5 idiomas. Pagamentos com cartão e transferência bancária, envios do seu endereço e saques para seu banco, PayPal, Wise ou Zelle. 👉 {enlace} #empreendedorismo #lojaonline #nexovax'),
    tpl('seguimiento', 'Seguimiento (3 días sin respuesta)', [],
      '¡Hola [nombre]! Te escribo de nuevo por lo de la tienda en NEXOVAX. Si tienes alguna duda sobre la comisión, los envíos o cómo cobras, dime y te la aclaro. Y si ahora no es buen momento, no hay problema 🙂',
      'Hi [name]! Just following up about opening your store on NEXOVAX. If you have any questions about the commission, shipping or how you get paid, let me know. And if now isn’t a good time, no problem at all 🙂',
      'Bonjour [prénom] ! Je reviens vers toi pour la boutique sur NEXOVAX. Si tu as des questions sur la commission, la livraison ou comment tu es payé(e), dis-moi. Et si ce n’est pas le bon moment, aucun souci 🙂',
      'Bonjou [non]! M ap ekri w ankò pou boutik la sou NEXOVAX. Si ou gen kesyon sou komisyon an, livrezon oswa kijan ou resevwa lajan w, di m, m ap eksplike w. E si se pa bon moman kounye a, pa gen pwoblèm 🙂',
      'Oi, [nome]! Estou escrevendo de novo sobre a loja na NEXOVAX. Se tiver alguma dúvida sobre a comissão, os envios ou como você recebe, me fala que eu explico. E se agora não for um bom momento, sem problema 🙂'),
    tpl('plataformas', 'A quien vende en Etsy, eBay o Mercado Libre', ['email', 'instagram', 'facebook'],
      'Hola [nombre], vi tu tienda de [producto] en [plataforma] y me gustó mucho. Soy [nombre] de NEXOVAX, un marketplace nuevo con compradores en español, inglés, francés, criollo y portugués. Puede ser un canal extra para ti: no hay mensualidad ni costo por publicar, solo una comisión de {comision} cuando vendes, y puedes importar tu catálogo desde un archivo. Info aquí: {enlace}. ¿Te interesaría probarlo?',
      'Hi [name], I came across your [product] shop on [platform] and really liked it. I’m [name] from NEXOVAX, a new marketplace with shoppers in English, Spanish, French, Haitian Creole and Portuguese. It could be an extra sales channel for you: no monthly or listing fees, just a {comision} commission when you sell, and you can import your catalog from a spreadsheet. Details here: {enlace}. Would you be open to trying it?',
      'Bonjour [prénom], j’ai découvert votre boutique de [produit] sur [plateforme] et elle m’a beaucoup plu. Je suis [prénom] de NEXOVAX, une nouvelle place de marché avec des acheteurs en français, créole haïtien, anglais, espagnol et portugais. Ça peut être un canal de vente en plus : pas d’abonnement ni de frais de publication, seulement une commission de {comision} quand vous vendez, et vous pouvez importer votre catalogue depuis un fichier. Détails ici : {enlace}. Ça vous intéresserait d’essayer ?',
      'Bonjou [non], m wè boutik [pwodwi] ou sou [platfòm] epi m renmen l anpil. Se [non] m ye, nan NEXOVAX, yon nouvo mache sou entènèt ak achtè ki pale kreyòl, franse, angle, panyòl ak pòtigè. Sa ka yon lòt kanal pou w vann: pa gen frè chak mwa ni frè pou pibliye, se yon komisyon {comision} sèlman lè ou vann, epi ou ka enpòte tout katalòg ou ak yon fichye. Detay yo isit la: {enlace}. Ou ta renmen eseye l?',
      'Olá, [nome], vi sua loja de [produto] na [plataforma] e gostei muito. Sou [nome], da NEXOVAX, um marketplace novo com compradores em português, espanhol, inglês, francês e crioulo haitiano. Pode ser um canal de vendas a mais para você: sem mensalidade nem custo para publicar, só uma comissão de {comision} quando vende, e você pode importar seu catálogo de uma planilha. Detalhes aqui: {enlace}. Gostaria de experimentar?'),
    tpl('linkedin', 'Publicación de LinkedIn', ['linkedin'],
      'Estamos abriendo NEXOVAX a nuevos vendedores. Es un marketplace multivendedor pensado para pequeños negocios y emprendedores de la diáspora: los compradores navegan en español, inglés, francés, criollo haitiano y portugués, y los textos de cada producto se traducen solos. Las tiendas quedan activas al instante, no hay mensualidad (solo una comisión de {comision} por venta), los clientes pagan con tarjeta o transferencia bancaria, y los vendedores tienen chat, cupones, ofertas, equipo y estadísticas en su panel. Toda la información: {enlace}',
      'We’re opening NEXOVAX to new sellers. It’s a multi-vendor marketplace built for small businesses and diaspora entrepreneurs: shoppers browse in English, Spanish, French, Haitian Creole and Portuguese, and every product listing is translated automatically. Stores go live instantly, there’s no monthly fee (just a {comision} commission per sale), customers pay by card or bank transfer, and sellers get chat, coupons, flash deals, team access and analytics. Everything you need: {enlace}',
      'NEXOVAX s’ouvre à de nouveaux vendeurs. C’est une place de marché multi-vendeurs pensée pour les petites entreprises et les entrepreneurs de la diaspora : les acheteurs naviguent en français, créole haïtien, anglais, espagnol et portugais, et chaque fiche produit est traduite automatiquement. Les boutiques sont actives tout de suite, sans abonnement (seulement une commission de {comision} par vente), les clients paient par carte ou virement bancaire, et les vendeurs disposent d’un chat, de coupons, d’offres flash, d’une équipe et de statistiques. Tous les détails : {enlace}',
      'NEXOVAX ap louvri pòt li pou nouvo machann. Se yon mache sou entènèt ak plizyè machann pou ti biznis ak antreprenè dyaspora a: achtè yo navige an kreyòl, franse, angle, panyòl ak pòtigè, epi tèks chak pwodwi tradui poukont li. Boutik yo aktif touswit, pa gen frè chak mwa (se yon komisyon {comision} sou chak vant sèlman), kliyan yo peye ak kat oswa transfè labank, epi machann yo gen chat, koupon, ofrès, ekip ak estatistik. Tout enfòmasyon an: {enlace}',
      'Estamos abrindo a NEXOVAX para novos vendedores. É um marketplace multivendedor pensado para pequenos negócios e empreendedores da diáspora: os compradores navegam em português, espanhol, inglês, francês e crioulo haitiano, e os textos de cada produto são traduzidos automaticamente. As lojas ficam ativas na hora, não há mensalidade (só uma comissão de {comision} por venda), os clientes pagam com cartão ou transferência bancária, e os vendedores têm chat, cupons, ofertas, equipe e estatísticas. Todas as informações: {enlace}'),
    tpl('alianza', 'Correo a cámara de comercio, asociación o universidad', ['email'],
      'Asunto: Propuesta de colaboración: canal de venta en línea para sus miembros\n\nEstimado/a [nombre]:\n\nLe escribo de NEXOVAX, un marketplace multivendedor para pequeños negocios. Nuestros compradores navegan en español, inglés, francés, criollo haitiano y portugués, lo que lo hace útil para negocios que atienden a la comunidad [dominicana / haitiana / latina].\n\nNos gustaría ofrecer a sus miembros una charla gratuita de 30 minutos sobre cómo abrir su tienda y publicar sus primeros productos. Abrir la tienda no tiene costo ni mensualidad; la plataforma cobra solo una comisión de {comision} por venta, con todos los detalles en {enlace}.\n\n¿Tendría disponibilidad para conversar 15 minutos la próxima semana?\n\nSaludos cordiales,\n[Nombre] · NEXOVAX',
      'Subject: Partnership idea: an online sales channel for your members\n\nDear [name],\n\nI’m reaching out from NEXOVAX, a multi-vendor marketplace for small businesses. Our shoppers browse in English, Spanish, French, Haitian Creole and Portuguese, which makes it a good fit for businesses serving the [Dominican / Haitian / Latino] community.\n\nWe’d like to offer your members a free 30-minute session on how to open their store and list their first products. Opening a store has no setup or monthly fee; the platform only charges a {comision} commission per sale, with full details at {enlace}.\n\nWould you have 15 minutes to talk next week?\n\nBest regards,\n[Name] · NEXOVAX',
      'Objet : Proposition de partenariat : un canal de vente en ligne pour vos membres\n\nMadame, Monsieur [nom],\n\nJe vous écris de la part de NEXOVAX, une place de marché multi-vendeurs pour les petites entreprises. Nos acheteurs naviguent en français, créole haïtien, anglais, espagnol et portugais, ce qui convient particulièrement aux entreprises de la communauté [haïtienne / francophone].\n\nNous aimerions proposer à vos membres une séance gratuite de 30 minutes pour ouvrir leur boutique et publier leurs premiers produits. L’ouverture d’une boutique est sans frais ni abonnement ; la plateforme ne prélève qu’une commission de {comision} par vente, détaillée sur {enlace}.\n\nSeriez-vous disponible pour un échange de 15 minutes la semaine prochaine ?\n\nCordialement,\n[Nom] · NEXOVAX',
      'Sijè: Pwopozisyon kolaborasyon: yon fason pou manm ou yo vann sou entènèt\n\nBonjou [non],\n\nM ap ekri w de NEXOVAX, yon mache sou entènèt ak plizyè machann pou ti biznis. Achtè nou yo navige an kreyòl, franse, angle, panyòl ak pòtigè, sa ki fè l itil pou biznis k ap sèvi kominote ayisyen an.\n\nNou ta renmen ofri manm ou yo yon prezantasyon gratis 30 minit sou kijan pou yo louvri boutik yo epi mete premye pwodwi yo. Louvri boutik la pa koute anyen e pa gen frè chak mwa; platfòm nan pran yon komisyon {comision} sou chak vant sèlman, tout detay yo sou {enlace}.\n\nÈske ou ta disponib pou nou pale 15 minit semèn pwochèn?\n\nMèsi anpil,\n[Non] · NEXOVAX',
      'Assunto: Proposta de parceria: um canal de vendas online para seus membros\n\nPrezado(a) [nome],\n\nEscrevo em nome da NEXOVAX, um marketplace multivendedor para pequenos negócios. Nossos compradores navegam em português, espanhol, inglês, francês e crioulo haitiano, o que o torna útil para negócios que atendem à comunidade [brasileira / latina / haitiana].\n\nGostaríamos de oferecer aos seus membros uma palestra gratuita de 30 minutos sobre como abrir a loja e publicar os primeiros produtos. Abrir a loja não tem custo nem mensalidade; a plataforma cobra apenas uma comissão de {comision} por venda, com todos os detalhes em {enlace}.\n\nTeria disponibilidade para conversarmos 15 minutos na próxima semana?\n\nAtenciosamente,\n[Nome] · NEXOVAX'),
    tpl('activar', 'A una tienda abierta con pocos productos', [],
      '¡Hola [nombre]! Vi que ya abriste [tienda] en NEXOVAX 🎉 Las tiendas con al menos 3 productos y buenas fotos se ven mucho mejor para los compradores. ¿Te ayudo 15 minutos a subir los que te faltan? Si tienes tu lista en Excel, también puedes importarla de una vez.',
      'Hi [name]! I saw you opened [store] on NEXOVAX 🎉 Stores with at least 3 products and good photos look much better to shoppers. Want me to help you for 15 minutes to add the rest? If you have your list in a spreadsheet, you can import it all at once.',
      'Bonjour [prénom] ! J’ai vu que tu as ouvert [boutique] sur NEXOVAX 🎉 Les boutiques avec au moins 3 produits et de belles photos inspirent beaucoup plus confiance. Je t’aide 15 minutes à ajouter le reste ? Si ta liste est dans un fichier Excel, tu peux tout importer d’un coup.',
      'Bonjou [non]! M wè ou louvri [boutik] sou NEXOVAX 🎉 Boutik ki gen omwen 3 pwodwi ak bèl foto parèt pi byen anpil pou achtè yo. Ou vle m ede w 15 minit pou mete rès yo? Si ou gen lis ou nan yon fichye Excel, ou ka enpòte tout an menm tan.',
      'Oi, [nome]! Vi que você já abriu [loja] na NEXOVAX 🎉 Lojas com pelo menos 3 produtos e boas fotos chamam muito mais a atenção dos compradores. Quer que eu te ajude 15 minutos a publicar o resto? Se tiver sua lista em uma planilha, dá para importar tudo de uma vez.'),
    tpl('referidos', 'Pedir referidos a una tienda activa', [],
      '¡Gracias por vender en NEXOVAX, [nombre]! ¿Conoces a alguien más que venda por redes o tenga un negocio? Mientras más tiendas haya, más compradores llegan para todos. Puedes pasarle este enlace: {enlace}',
      'Thanks for selling on NEXOVAX, [name]! Do you know anyone else who sells on social media or runs a small business? More stores bring more shoppers for everyone. Feel free to share this link: {enlace}',
      'Merci de vendre sur NEXOVAX, [prénom] ! Tu connais quelqu’un d’autre qui vend sur les réseaux ou qui a une petite entreprise ? Plus il y a de boutiques, plus il y a d’acheteurs pour tout le monde. Tu peux lui partager ce lien : {enlace}',
      'Mèsi paske w ap vann sou NEXOVAX, [non]! Ou konnen yon lòt moun k ap vann sou rezo sosyal oswa ki gen yon ti biznis? Plis gen boutik, plis gen achtè pou tout moun. Ou ka pataje lyen sa a avè l: {enlace}',
      'Obrigado por vender na NEXOVAX, [nome]! Conhece mais alguém que venda pelas redes ou tenha um negócio? Quanto mais lojas, mais compradores chegam para todos. Pode passar este link: {enlace}'),
    tpl('preguntas', 'Respuesta: cuánto cuesta y cómo cobro', [],
      'Abrir la tienda y publicar no cuesta nada ni hay mensualidad. Cuando vendes, NEXOVAX cobra {comision} del precio de los productos; no se cobra sobre el envío ni los impuestos. {dias_retencion} días después de la entrega, si no hay devolución ni reclamo, el dinero queda disponible. Pides el retiro (mínimo {retiro_minimo}) a tu banco, PayPal, Wise o Zelle; tu cuenta se verifica una vez y nuestro equipo procesa el pago.',
      'Opening a store and listing products is free, with no monthly fee. When you sell, NEXOVAX charges {comision} of the product price; there is no commission on shipping or taxes. {dias_retencion} days after delivery, if there is no return or claim, the money becomes available. You request a payout (minimum {retiro_minimo}) to your bank, PayPal, Wise or Zelle; your account is verified once and our team processes the payment.',
      'Ouvrir la boutique et publier ne coûte rien, sans abonnement. Quand vous vendez, NEXOVAX prélève {comision} du prix des produits ; rien sur la livraison ni les taxes. {dias_retencion} jours après la livraison, sans retour ni réclamation, l’argent devient disponible. Vous demandez un retrait (minimum {retiro_minimo}) vers votre banque, PayPal, Wise ou Zelle ; votre compte est vérifié une fois et notre équipe traite le paiement.',
      'Louvri boutik la ak pibliye pwodwi pa koute anyen, e pa gen frè chak mwa. Lè ou vann, NEXOVAX pran {comision} sou pri pwodwi yo; pa gen komisyon sou livrezon ni sou taks. {dias_retencion} jou apre livrezon an, si pa gen retou ni reklamasyon, lajan an disponib. Ou mande retrè a (minimòm {retiro_minimo}) nan bank ou, PayPal, Wise oswa Zelle; nou verifye kont ou yon sèl fwa epi ekip nou an fè peman an.',
      'Abrir a loja e publicar não custa nada, sem mensalidade. Quando você vende, a NEXOVAX cobra {comision} do preço dos produtos; não há comissão sobre frete nem impostos. {dias_retencion} dias após a entrega, sem devolução nem reclamação, o dinheiro fica disponível. Você solicita o saque (mínimo de {retiro_minimo}) para seu banco, PayPal, Wise ou Zelle; sua conta é verificada uma vez e nossa equipe processa o pagamento.'),
  ],
  followUpDays: 3,
  followUpTemplateId: 'seguimiento',
  discardedRetentionDays: 180,
  plan: [
    step(1, 'Publica el video en tu Estado de WhatsApp, Instagram y Facebook', 'Usa el video vertical y el texto corto.', 'whatsapp', 'estado'),
    step(1, 'Envía el mensaje personal a 20 contactos que venden algo', 'Personaliza el nombre y lo que vende cada uno. Regístralos como prospectos.', 'whatsapp', 'personal'),
    step(2, 'Envía 20 mensajes personales más', '', 'whatsapp', 'personal'),
    step(2, 'Únete a 10 grupos de Facebook de emprendedores y de la diáspora', 'Lee las reglas de cada grupo antes de publicar.', 'facebook', null),
    step(3, 'Llama o haz videollamada a quienes respondieron', 'Ayúdales a abrir la tienda en vivo y a publicar su primer producto.', null, 'preguntas'),
    step(4, 'Envía 30 mensajes directos en Instagram', 'A cuentas que venden por mensaje directo y tienen menos de 10.000 seguidores.', 'instagram', 'dm'),
    step(5, 'Publica en 3 grupos que permitan promoción', '', 'facebook', 'grupo'),
    step(5, 'Haz seguimiento a quienes no respondieron en 3 días', 'Revisa la pestaña Prospectos: «Pendientes hoy».', null, 'seguimiento'),
    step(6, 'Graba un Reel o TikTok «cómo abrir tu tienda en 2 minutos»', 'Grabación de pantalla del registro.', 'instagram', 'reel'),
    step(7, 'Revisa los prospectos y escribe a cada tienda sin productos', '', null, 'activar'),
    step(8, 'Envía mensajes en criollo y francés a la comunidad haitiana', 'Miami, Nueva York, Boston, Montreal y París.', 'whatsapp', 'personal'),
    step(9, 'Escribe a 20 vendedores de Etsy, eBay o Mercado Libre', 'Por sus redes o su web, no por la mensajería de esas plataformas.', 'email', 'plataformas'),
    step(10, 'Publica en LinkedIn y escribe a 10 dueños de pequeñas empresas', '', 'linkedin', 'linkedin'),
    step(11, 'Envía 30 mensajes directos más en Instagram', 'En el idioma de cada perfil.', 'instagram', 'dm'),
    step(12, 'Graba un testimonio corto de una tienda con productos', 'Con su permiso.', null, null),
    step(13, 'Publica el video y el testimonio en YouTube Shorts y TikTok', '', 'youtube', 'reel'),
    step(14, 'Revisión semanal y categorías más buscadas', 'Mira Admin → Búsquedas y elige 3 categorías para buscar vendedores.', null, null),
    step(15, 'Escribe a 10 cámaras de comercio y asociaciones de comerciantes', 'Ofrece una charla gratuita de 30 minutos.', 'email', 'alianza'),
    step(16, 'Escribe a 5 universidades', 'Oficinas de emprendimiento y asociaciones de estudiantes.', 'email', 'alianza'),
    step(17, 'Participa en Reddit y Discord donde se permita', 'Aporta respuestas útiles; solo menciona NEXOVAX donde las reglas lo permitan.', 'reddit', null),
    step(18, 'Publica en grupos de Telegram donde esté permitido', '', 'telegram', 'grupo'),
    step(19, 'Haz seguimiento a las alianzas', 'Propón la charla «Vende en línea sin pagar mensualidad».', 'email', 'seguimiento'),
    step(20, 'Visita 10 comercios de tu zona con volantes QR', 'Descarga el QR en Enlaces y QR.', 'qr', null),
    step(21, 'Revisión semanal', 'Compara canales en la pestaña Informe.', null, null),
    step(22, 'Escribe a cada tienda con pocos productos', 'Ofrece 15 minutos de ayuda.', null, 'activar'),
    step(23, 'Duplica el esfuerzo en el canal que más tiendas trae', 'Según la pestaña Informe.', null, null),
    step(25, 'Pide a cada tienda activa que invite a un conocido', '', 'whatsapp', 'referidos'),
    step(26, 'Haz un taller en vivo: abre tu tienda y publica tu primer producto', 'Instagram Live o Zoom.', 'instagram', null),
    step(27, 'Ve a ferias o mercados con volantes QR', '', 'qr', null),
    step(28, 'Último seguimiento a todos los interesados sin tienda', '', null, 'seguimiento'),
    step(30, 'Revisa resultados y decide los canales del mes 2', 'Pestaña Informe y prospectos por estado.', null, null),
  ],
};
