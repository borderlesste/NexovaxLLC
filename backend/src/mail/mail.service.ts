import { Injectable, Logger, Optional } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { config } from '../config';
import { trackingLink } from '../common/tracking-links';
import { DbService } from '../db/db.service';
import { categoryForTemplate, NoticeInput, NotificationsService } from '../notifications/notifications.service';
import { orderRef, paymentRef, payoutRef, refundRef, returnRef, ticketRef } from '../common/refs';
import { HT_COUNTRIES } from '../common/ht-intl';
import { TODO, WHY, type Five, type LocalizedNotice, type WeeklySummary } from '../capacity/capacity-notices';
import { esc, intlLocale, mailDate, mailRuntime, webUrl, ItemLine, itemsTable, itemsText, layout, Locale, money, p, Rendered, rows } from './mail.templates';
import { orderFxSnapshot } from '../fx/fx-snapshot';
import { DEFAULT_SECURITY_CONTROLS } from '../common/security-controls';
import { boxCodeText, HUB_CARRIER, HUB_TIMEZONE, HubSnapshot } from '../hubs/hub-delivery';
import { STORE_PICKUP } from '../shipping/store-pickup';
import { SettingsService } from '../settings/settings.service';
import { rejectionText, type RejectionText } from '../admin/payout-rejection-reasons';
import type { OrderInvoice } from '../admin/order-invoices.service';

interface SendInput {
  template: string;
  dedupeKey: string;
  to: string;
  userId?: string | null;
  entityType?: string;
  entityId?: string | null;
  message: Rendered;
  /** Reply-To other than the support address (guest support requests: the visitor's own e-mail). */
  replyTo?: string;
}

interface Contact {
  email: string;
  name: string;
  locale: Locale;
}

const RESEND_URL = 'https://api.resend.com/emails';
/** E-mails are written in Spanish, English, French, Haitian Creole and Brazilian Portuguese. */
/** User language; users who never chose one get the marketplace default language. */
const loc = (v: unknown): Locale => (v === 'es' || v === 'en' || v === 'fr' || v === 'ht' || v === 'pt' ? v : mailRuntime.locale);
/** Picks the Spanish or English variant. */
/** Kinds of payout method whose name is translated (es, en, fr, ht, pt); the rest are brands. */
const PAYOUT_METHOD_NAMES: Record<string, [string, string, string, string, string]> = {
  BANK_ACCOUNT: ['cuenta bancaria', 'bank account', 'compte bancaire', 'kont labank', 'conta bancária'],
  DIGITAL_WALLET: ['billetera digital', 'digital wallet', 'portefeuille numérique', 'bous dijital', 'carteira digital'],
  ...Object.fromEntries(Object.entries({ PAYPAL: 'PayPal', WISE: 'Wise', PAYONEER: 'Payoneer', ZELLE: 'Zelle', SKRILL: 'Skrill', MONCASH: 'MonCash', NATCASH: 'NatCash' })
    .map(([k, v]) => [k, [v, v, v, v, v]])),
};
/** Sent even with "Notificaciones por email" off: account access, bank details to pay, account deletion, the code to collect a package. */
const ESSENTIAL = /^(EMAIL_VERIFICATION|PASSWORD_RECOVERY|BANK_TRANSFER_PENDING|BANK_TRANSFER_EXPIRED|ACCOUNT_DELET|SELLER_TEAM_INVITATION|SUPPORT_GUEST_REQUEST|ORDER_HUB_)/;
/** Sender shows the marketplace name from Configuración, keeping the verified address. */
const senderFrom = () => {
  const addr = /<([^>]+)>/.exec(config.mailFrom)?.[1] ?? config.mailFrom;
  const name = mailRuntime.name.replace(/["<>\r\n]/g, '').trim() || 'NEXOVAX';
  return `${name} <${addr}>`;
};
/** Marketplace name from Configuración (raw for subjects/plain text, escaped for HTML bodies). */
const brand = () => mailRuntime.name.trim() || 'NEXOVAX';
const brandHtml = () => esc(brand());
/**
 * Every translated text remembers its other languages (bounded, content-addressed), so the bell notice that
 * mirrors an e-mail can be shown in whatever language the person picks later, not only the one used to send it.
 */
type Variants = Record<Locale, string>;
const VARIANTS = new Map<string, Variants>();
const VARIANTS_MAX = 5000;
const remember = (l: Locale, text: string, v: Variants) => {
  const k = `${l}\u0000${text}`;
  if (VARIANTS.has(k)) VARIANTS.delete(k);
  else if (VARIANTS.size >= VARIANTS_MAX) VARIANTS.delete(VARIANTS.keys().next().value as string);
  VARIANTS.set(k, v);
};
/** The language versions of a text produced by `tr`, if it was one. */
export const variantsOf = (l: Locale, text: string | undefined | null): Variants | undefined => (text ? VARIANTS.get(`${l}\u0000${text}`) : undefined);
const tr = (l: Locale) => (es: string, en: string, fr?: string, ht?: string, pt?: string) => {
  const v: Variants = { es, en, fr: fr ?? en, ht: ht ?? fr ?? en, pt: pt ?? es };
  remember(l, v[l], v);
  return v[l];
};

/** Bell notice of an e-mail in every language (title must be a translated text; body falls back per language). */
const noticeVariants = (m: Rendered) => {
  const l = m.locale;
  const n = m.notice;
  if (!l || !n) return undefined;
  const title = variantsOf(l, n.title);
  if (!title) return undefined;
  const body = variantsOf(l, n.preheader);
  return Object.fromEntries((['es', 'en', 'fr', 'ht', 'pt'] as Locale[]).map((x) => [x, { title: title[x], body: body ? body[x] : x === l ? n.preheader : null }])) as NoticeInput['localized'];
};

/**
 * Transactional e-mail through Resend, in the recipient's language (users.locale).
 * - Every business event is sent at most once (`email_deliveries.dedupe_key`).
 * - Sending never breaks the business operation: callers fire-and-forget
 *   after their transaction commits and failures are only logged/recorded.
 * - Demo/seed domains are suppressed to protect the sender reputation.
 */
@Injectable()
export class MailService {
  private readonly logger = new Logger(MailService.name);

  constructor(
    private readonly db: DbService,
    private readonly notifications: NotificationsService,
    @Optional() private readonly settings?: SettingsService,
  ) {
    if (!config.resendApiKey) this.logger.warn('RESEND_API_KEY not configured: transactional e-mails are disabled.');
  }

  get enabled() {
    return !!config.resendApiKey;
  }

  /** Runs an e-mail job in the background; never throws. */
  fire(job: () => Promise<unknown>) {
    setImmediate(() => job().catch((e) => this.logger.error(`E-mail job failed: ${e?.message ?? e}`)));
  }

  async send(i: SendInput): Promise<'SENT' | 'FAILED' | 'SUPPRESSED' | 'SKIPPED' | 'DUPLICATE'> {
    // Every business e-mail also shows up in the bell; the e-mail itself respects the user's preferences.
    if (i.userId && i.message.notice)
      await this.notifications.fromEmail(i.userId, i.template, i.dedupeKey, { ...i.message.notice, localized: noticeVariants(i.message) }, { type: i.entityType, id: i.entityId });
    if (i.userId && !(await this.notifications.enabled(i.userId, categoryForTemplate(i.template), 'EMAIL').catch(() => true))) return 'SKIPPED';
    // "Notificaciones por email" off: only e-mails people need to use or protect their account still go out.
    if (!mailRuntime.emailsOn && !ESSENTIAL.test(i.template)) return 'SKIPPED';
    const to = (config.mailRedirectTo ?? i.to).trim().toLowerCase();
    const domain = to.split('@')[1] ?? '';
    const status = !this.enabled ? 'SKIPPED' : config.mailSuppressDomains.includes(domain) ? 'SUPPRESSED' : 'PENDING';
    if (config.mailRedirectTo) i = { ...i, message: { ...i.message, subject: `[→ ${i.to}] ${i.message.subject}` } };
    const row = await this.db.one<{ id: string }>(
      `insert into public.email_deliveries (template_code, dedupe_key, to_email, user_id, entity_type, entity_id, subject, status)
       values ($1,$2,$3,$4,$5,$6,$7,$8) on conflict (dedupe_key) do nothing returning id`,
      [i.template, i.dedupeKey, to, i.userId ?? null, i.entityType ?? null, i.entityId ?? null, i.message.subject, status],
    );
    if (!row) return 'DUPLICATE';
    if (status !== 'PENDING') return status;

    let lastError = '';
    for (let attempt = 1; attempt <= 3; attempt++) {
      try {
        const res = await fetch(RESEND_URL, {
          method: 'POST',
          headers: { Authorization: `Bearer ${config.resendApiKey}`, 'Content-Type': 'application/json', 'Idempotency-Key': i.dedupeKey.slice(0, 256) },
          body: JSON.stringify({
            from: senderFrom(),
            to: [to],
            subject: i.message.subject,
            html: i.message.html,
            text: i.message.text,
            reply_to: i.replyTo || mailRuntime.supportEmail || config.mailReplyTo,
            tags: [{ name: 'template', value: i.template.replace(/[^A-Za-z0-9_-]/g, '_') }],
          }),
          signal: AbortSignal.timeout(15_000),
        });
        const body: any = await res.json().catch(() => ({}));
        if (res.ok) {
          await this.db.exec(
            `update public.email_deliveries set status = 'SENT', provider_message_id = $2, attempts = $3, sent_at = now(), last_error = null, updated_at = now() where id = $1`,
            [row.id, body?.id ?? null, attempt],
          );
          this.logger.log(`E-mail ${i.template} sent (${body?.id})`);
          return 'SENT';
        }
        lastError = `${res.status} ${body?.name ?? ''} ${body?.message ?? ''}`.trim();
        if (res.status !== 429 && res.status < 500) break;
      } catch (e: any) {
        lastError = e?.message ?? String(e);
      }
      await new Promise((r) => setTimeout(r, 1000 * attempt));
    }
    await this.db.exec(`update public.email_deliveries set status = 'FAILED', attempts = attempts + 1, last_error = $2, updated_at = now() where id = $1`, [row.id, lastError.slice(0, 500)]);
    this.logger.warn(`E-mail ${i.template} failed: ${lastError}`);
    return 'FAILED';
  }

  private async userContact(userId: string): Promise<Contact | null> {
    const r = await this.db.one(
      `select u.email::text as email, u.locale, coalesce(nullif(up.first_name, ''), nullif(up.display_name, ''), split_part(u.email::text, '@', 1)) as name
         from public.users u left join public.user_profiles up on up.user_id = u.id where u.id = $1`,
      [userId],
    );
    return r ? { email: r.email, name: r.name, locale: loc(r.locale) } : null;
  }

  private async sellerContact(sellerId: string) {
    const r = await this.db.one(
      `select u.email::text as email, u.locale, coalesce(nullif(up.first_name, ''), nullif(up.display_name, ''), split_part(u.email::text, '@', 1)) as name,
              coalesce(ssp.display_name, s.slug) as store, s.owner_user_id
         from public.sellers s join public.users u on u.id = s.owner_user_id
         left join public.user_profiles up on up.user_id = u.id
         left join public.seller_store_profiles ssp on ssp.seller_id = s.id
        where s.id = $1`,
      [sellerId],
    );
    return r ? { email: r.email as string, name: r.name as string, store: r.store as string, ownerUserId: r.owner_user_id as string, locale: loc(r.locale) } : null;
  }

  private async orderItems(orderId: string, sellerOrderId?: string): Promise<ItemLine[]> {
    const items = await this.db.many(
      `select coalesce(ois.product_title, 'Producto') as title, ois.variant_title, oi.quantity::int as quantity,
              coalesce(oifs.product_net_amount, 0)::text as total
         from public.order_items oi
         left join public.order_item_snapshots ois on ois.order_item_id = oi.id
         left join public.order_item_financial_snapshots oifs on oifs.order_item_id = oi.id
        where oi.order_id = $1 and ($2::uuid is null or oi.seller_order_id = $2) order by oi.created_at`,
      [orderId, sellerOrderId ?? null],
    );
    return items.map((r) => ({ title: r.title, variant: r.variant_title, quantity: r.quantity, total: r.total }));
  }

  // ------------------------------------------------------------------ account

  async welcome(userId: string) {
    const u = await this.userContact(userId);
    if (!u) return;
    const t = tr(u.locale);
    await this.send({
      template: 'WELCOME',
      dedupeKey: `welcome:${userId}`,
      to: u.email,
      userId,
      entityType: 'USER',
      entityId: userId,
      message: layout({
        locale: u.locale,
        subject: t(`¡Bienvenido a ${brand()}!`, `Welcome to ${brand()}!`, `Bienvenue sur ${brand()} !`, `Byenvini sou ${brand()}!`, `Bem-vindo(a) à ${brand()}!`),
        preheader: t('Tu cuenta está lista. Descubre tiendas de todo el mundo.', 'Your account is ready. Discover stores from around the world.', 'Votre compte est prêt. Découvrez des boutiques du monde entier.', 'Kont ou pare. Dekouvri boutik toupatou nan mond lan.', 'Sua conta está pronta. Descubra lojas do mundo todo.'),
        title: t(`¡Hola, ${u.name}!`, `Hi ${u.name}!`, `Bonjour ${u.name} !`, `Bonjou ${u.name}!`, `Olá, ${u.name}!`),
        body:
          p(t(`Tu cuenta en <b>${brandHtml()}</b> fue creada con éxito. Ya puedes comprar en múltiples tiendas con un solo carrito, guardar favoritos y seguir tus pedidos.`,
              `Your <b>${brandHtml()}</b> account is ready. Shop from multiple stores with a single cart, save favorites and track your orders.`, `Votre compte <b>${brandHtml()}</b> est prêt. Achetez dans plusieurs boutiques avec un seul panier, enregistrez vos favoris et suivez vos commandes.`, `Kont <b>${brandHtml()}</b> ou pare. Achte nan plizyè boutik ak yon sèl panye, sere favori ou epi swiv kòmand ou yo.`, `Sua conta na <b>${brandHtml()}</b> foi criada com sucesso. Agora você pode comprar em várias lojas com um só carrinho, salvar favoritos e acompanhar seus pedidos.`)) +
          p(t('¿Tienes un negocio? También puedes abrir tu tienda y vender a clientes de todo el mundo.', 'Own a business? Open your store and sell to customers worldwide.', 'Vous avez une entreprise ? Ouvrez votre boutique et vendez à des clients du monde entier.', 'Ou gen yon biznis? Louvri boutik ou epi vann bay kliyan toupatou nan mond lan.', 'Tem um negócio? Você também pode abrir sua loja e vender para clientes do mundo todo.')),
        cta: { label: t('Explorar productos', 'Browse products', 'Parcourir les produits', 'Gade pwodwi yo', 'Explorar produtos'), url: `${webUrl()}/catalogo` },
        text: t(`Tu cuenta en ${brand()} fue creada con éxito.`, `Your ${brand()} account is ready.`, `Votre compte ${brand()} est prêt.`, `Kont ${brand()} ou pare.`, `Sua conta na ${brand()} foi criada com sucesso.`),
      }),
    });
  }

  async emailVerification(userId: string, email: string, link: string) {
    const u = await this.userContact(userId);
    const l = loc(u?.locale);
    const t = tr(l);
    await this.send({
      template: 'EMAIL_VERIFICATION',
      dedupeKey: `verify:${userId}:${randomUUID()}`,
      to: email,
      userId,
      entityType: 'USER',
      entityId: userId,
      message: layout({
        locale: l,
        subject: t(`Confirma tu correo en ${brand()}`, `Confirm your ${brand()} e-mail`, `Confirmez votre e-mail ${brand()}`, `Konfime imèl ${brand()} ou`, `Confirme seu e-mail na ${brand()}`),
        preheader: t('Un paso más para activar tu cuenta.', 'One more step to activate your account.', 'Plus qu’une étape pour activer votre compte.', 'Yon sèl etap ki rete pou aktive kont ou.', 'Só mais um passo para ativar sua conta.'),
        title: t(`¡Hola${u?.name ? `, ${u.name}` : ''}!`, `Hi${u?.name ? ` ${u.name}` : ''}!`, `Bonjour${u?.name ? ` ${u.name}` : ''} !`, `Bonjou${u?.name ? ` ${u.name}` : ''}!`, `Olá${u?.name ? `, ${u.name}` : ''}!`),
        body:
          p(t(`Gracias por registrarte en <b>${brandHtml()}</b>. Confirma que este correo te pertenece para activar tu cuenta.`,
              `Thanks for signing up to <b>${brandHtml()}</b>. Confirm this e-mail belongs to you to activate your account.`, `Merci de vous être inscrit sur <b>${brandHtml()}</b>. Confirmez que cet e-mail vous appartient pour activer votre compte.`, `Mèsi paske w enskri sou <b>${brandHtml()}</b>. Konfime imèl sa a se pou ou pou aktive kont ou.`, `Obrigado por se cadastrar na <b>${brandHtml()}</b>. Confirme que este e-mail é seu para ativar sua conta.`)) +
          p(`<span style="color:#64748b;font-size:13px">${t('El enlace solo puede usarse una vez y vence pronto. Si no creaste esta cuenta, ignora este correo.', 'The link can be used once and expires soon. If you didn’t create this account, ignore this e-mail.', 'Le lien ne peut être utilisé qu’une fois et expire bientôt. Si vous n’avez pas créé ce compte, ignorez cet e-mail.', 'Ou ka itilize lyen an yon sèl fwa epi l ap ekspire talè. Si se pa ou ki kreye kont sa a, inyore imèl sa a.', 'O link só pode ser usado uma vez e expira em breve. Se você não criou esta conta, ignore este e-mail.')}</span>`),
        cta: { label: t('Confirmar correo', 'Confirm e-mail', 'Confirmer l’e-mail', 'Konfime imèl', 'Confirmar e-mail'), url: link },
        text: t(`Confirma tu correo para activar tu cuenta de ${brand()}.`, `Confirm your e-mail to activate your ${brand()} account.`, `Confirmez votre e-mail pour activer votre compte ${brand()}.`, `Konfime imèl ou pou aktive kont ${brand()} ou.`, `Confirme seu e-mail para ativar sua conta na ${brand()}.`),
      }),
    });
  }

  async passwordRecovery(userId: string | null, email: string, link: string) {
    const u = userId ? await this.userContact(userId) : null;
    const l = loc(u?.locale);
    const t = tr(l);
    await this.send({
      template: 'PASSWORD_RECOVERY',
      dedupeKey: `recovery:${email.toLowerCase()}:${randomUUID()}`,
      to: email,
      userId,
      entityType: 'USER',
      entityId: userId,
      message: layout({
        locale: l,
        subject: t(`Restablece tu contraseña de ${brand()}`, `Reset your ${brand()} password`, `Réinitialisez votre mot de passe ${brand()}`, `Chanje modpas ${brand()} ou`, `Redefina sua senha da ${brand()}`),
        preheader: t('Usa este enlace para crear una nueva contraseña.', 'Use this link to create a new password.', 'Utilisez ce lien pour créer un nouveau mot de passe.', 'Itilize lyen sa a pou kreye yon nouvo modpas.', 'Use este link para criar uma nova senha.'),
        title: t('Restablecer contraseña', 'Reset your password', 'Réinitialisez votre mot de passe', 'Chanje modpas ou', 'Redefinir senha'),
        body:
          p(t('Recibimos una solicitud para restablecer la contraseña de tu cuenta. Haz clic en el botón para crear una nueva.', 'We received a request to reset your password. Click the button to create a new one.', 'Nous avons reçu une demande de réinitialisation de votre mot de passe. Cliquez sur le bouton pour en créer un nouveau.', 'Nou resevwa yon demann pou chanje modpas ou. Klike sou bouton an pou kreye yon nouvo.', 'Recebemos uma solicitação para redefinir a senha da sua conta. Clique no botão para criar uma nova.')) +
          p(`<span style="color:#64748b;font-size:13px">${t('El enlace vence en 1 hora y solo puede usarse una vez. Si no fuiste tú, ignora este correo: tu contraseña no cambiará.', 'The link expires in 1 hour and can be used once. If this wasn’t you, ignore this e-mail: your password won’t change.', 'Le lien expire dans 1 heure et ne peut être utilisé qu’une fois. Si ce n’était pas vous, ignorez cet e-mail : votre mot de passe ne changera pas.', 'Lyen an ekspire nan 1 èdtan epi ou ka itilize l yon sèl fwa. Si se pa ou, inyore imèl sa a: modpas ou p ap chanje.', 'O link expira em 1 hora e só pode ser usado uma vez. Se não foi você, ignore este e-mail: sua senha não será alterada.')}</span>`),
        cta: { label: t('Crear nueva contraseña', 'Create a new password', 'Créer un nouveau mot de passe', 'Kreye yon nouvo modpas', 'Criar nova senha'), url: link },
        text: t('Recibimos una solicitud para restablecer tu contraseña. El enlace vence en 1 hora.', 'We received a request to reset your password. The link expires in 1 hour.', 'Nous avons reçu une demande de réinitialisation de votre mot de passe. Le lien expire dans 1 heure.', 'Nou resevwa yon demann pou chanje modpas ou. Lyen an ekspire nan 1 èdtan.', 'Recebemos uma solicitação para redefinir sua senha. O link expira em 1 hora.'),
      }),
    });
  }

  /** Invitation to join a store's team; the link expires in 7 days. */
  async sellerTeamInvitation(invitationId: string, sellerId: string, inviterId: string, email: string, areas: string[], link: string) {
    const [store, inviter, invitee] = await Promise.all([
      this.sellerContact(sellerId),
      this.userContact(inviterId),
      this.db.one<{ id: string }>(`select id from public.users where lower(email::text) = $1`, [email.toLowerCase()]),
    ]);
    const l = invitee ? (await this.userContact(invitee.id))?.locale ?? inviter?.locale ?? 'es' : inviter?.locale ?? 'es';
    const t = tr(l);
    const label: Record<string, [string, string, string, string, string]> = {
      PRODUCTS: ['Productos e inventario', 'Products and inventory', 'Produits et stock', 'Pwodwi ak envantè', 'Produtos e estoque'],
      ORDERS: ['Pedidos, envíos y devoluciones', 'Orders, shipping and returns', 'Commandes, expéditions et retours', 'Kòmand, livrezon ak retou', 'Pedidos, envios e devoluções'],
      MESSAGES: ['Mensajes con compradores', 'Messages with buyers', 'Messages avec les acheteurs', 'Mesaj ak achtè', 'Mensagens com compradores'],
      MARKETING: ['Cupones, ofertas y afiliados', 'Coupons, offers and affiliates', 'Coupons, offres et affiliés', 'Kupon, òf ak afilye', 'Cupons, ofertas e afiliados'],
      FINANCE: ['Finanzas (solo consulta)', 'Finance (view only)', 'Finances (consultation)', 'Finans (gade sèlman)', 'Finanças (somente consulta)'],
      STATS: ['Estadísticas', 'Statistics', 'Statistiques', 'Estatistik', 'Estatísticas'],
      SETTINGS: ['Configuración de la tienda', 'Store settings', 'Paramètres de la boutique', 'Paramèt boutik la', 'Configurações da loja'],
    };
    const list = areas.map((a) => `<li>${esc(t(...(label[a] ?? [a, a, a, a])))}</li>`).join('');
    const storeName = store?.store ?? mailRuntime.name;
    const who = inviter?.name ?? storeName;
    await this.send({
      template: 'SELLER_TEAM_INVITATION',
      dedupeKey: `team-invite:${invitationId}`,
      to: email,
      userId: invitee?.id ?? null,
      entityType: 'SELLER',
      entityId: sellerId,
      message: layout({
        locale: l,
        subject: t(`Te invitaron al equipo de ${storeName}`, `You're invited to the ${storeName} team`, `Invitation à rejoindre l’équipe de ${storeName}`, `Yo envite w nan ekip ${storeName}`, `Você foi convidado(a) para a equipe de ${storeName}`),
        preheader: t(`${who} quiere que le ayudes a gestionar su tienda.`, `${who} wants you to help run their store.`, `${who} souhaite que vous l’aidiez à gérer sa boutique.`, `${who} vle ou ede l jere boutik li.`, `${who} quer que você ajude a gerenciar a loja.`),
        title: t('Invitación al equipo', 'Team invitation', 'Invitation à l’équipe', 'Envitasyon nan ekip la', 'Convite para a equipe'),
        body:
          p(t(`<b>${esc(who)}</b> te invitó a unirte al equipo de la tienda <b>${esc(storeName)}</b> en ${brandHtml()}. Podrás trabajar en:`,
              `<b>${esc(who)}</b> invited you to join the <b>${esc(storeName)}</b> store team on ${brandHtml()}. You'll be able to work on:`,
              `<b>${esc(who)}</b> vous a invité à rejoindre l’équipe de la boutique <b>${esc(storeName)}</b> sur ${brandHtml()}. Vous pourrez gérer :`,
              `<b>${esc(who)}</b> envite w antre nan ekip boutik <b>${esc(storeName)}</b> sou ${brandHtml()}. W ap ka travay sou:`, `<b>${esc(who)}</b> convidou você para fazer parte da equipe da loja <b>${esc(storeName)}</b> na ${brandHtml()}. Você poderá trabalhar em:`)) +
          `<ul style="margin:0 0 14px;padding-left:20px">${list}</ul>` +
          p(`<span style="color:#64748b;font-size:13px">${t(`Inicia sesión o crea tu cuenta con este mismo correo (${esc(email)}) para aceptar. La invitación vence en 7 días.`, `Sign in or create your account with this same e-mail (${esc(email)}) to accept. The invitation expires in 7 days.`, `Connectez-vous ou créez votre compte avec cet e-mail (${esc(email)}) pour accepter. L’invitation expire dans 7 jours.`, `Konekte oswa kreye kont ou ak menm imèl sa a (${esc(email)}) pou aksepte. Envitasyon an ekspire nan 7 jou.`, `Entre ou crie sua conta com este mesmo e-mail (${esc(email)}) para aceitar. O convite expira em 7 dias.`)}</span>`),
        cta: { label: t('Aceptar invitación', 'Accept invitation', 'Accepter l’invitation', 'Aksepte envitasyon an', 'Aceitar convite'), url: link },
        text: t(`${who} te invitó al equipo de ${storeName} en ${brand()}. Acepta aquí: ${link}`, `${who} invited you to the ${storeName} team on ${brand()}. Accept here: ${link}`, `${who} vous a invité dans l’équipe de ${storeName} sur ${brand()}. Acceptez ici : ${link}`, `${who} envite w nan ekip ${storeName} sou ${brand()}. Aksepte la a: ${link}`, `${who} convidou você para a equipe de ${storeName} na ${brand()}. Aceite aqui: ${link}`),
      }),
    });
  }

  // ------------------------------------------------------------------ orders

  /** Buyer confirmation + one "new sale" e-mail per seller. Call once the payment is captured. */
  async orderConfirmed(orderId: string) {
    const o = await this.db.one(
      `select o.id, o.public_number, o.customer_id, o.currency_code, ofs.product_net_amount::text as subtotal, ofs.product_gross_amount::text as gross_subtotal, ofs.discount_total::text as discount,
              ofs.shipping_total::text as shipping, ofs.tax_total::text as tax, ofs.grand_total::text as total,
              case when ofs.calculation_breakdown->'tax'->>'mixed' is null then ofs.calculation_breakdown->'tax'->>'code' end as tax_name, ofs.calculation_breakdown->'tax'->>'rate' as tax_rate,
              a.recipient_name, a.line1, a.line2, a.city, a.region, a.postal_code, a.country_code
         from public.orders o
         left join public.order_financial_snapshots ofs on ofs.order_id = o.id
         left join public.order_address_snapshots a on a.order_id = o.id and a.address_type = 'SHIPPING'
        where o.id = $1`,
      [orderId],
    );
    if (!o) return;
    const cur = o.currency_code;
    const u = await this.userContact(o.customer_id);
    const items = await this.orderItems(orderId);
    const ref = orderRef(o.public_number);
    if (u) {
      const l = u.locale;
      const t = tr(l);
      const country = countryName(o.country_code, l);
      const address = [o.recipient_name, o.line1, o.line2, [o.city, o.region, o.postal_code].filter(Boolean).join(', '), country].filter(Boolean);
      const receiptUrl = `${webUrl()}/cuenta/pedidos/${orderId}/recibo`;
      // Names the store(s) that sold the order: "La tienda X ya fue notificada" / "Las tiendas X y Y ya fueron notificadas".
      const storeRows = await this.db.many(
        `select coalesce(ssp.display_name, s.slug) as store from public.seller_orders so join public.sellers s on s.id = so.seller_id
           left join public.seller_store_profiles ssp on ssp.seller_id = s.id where so.order_id = $1 order by so.created_at`,
        [orderId],
      );
      const names = storeRows.map((r) => `<b>${esc(r.store)}</b>`);
      const join = (and: string) => (names.length <= 1 ? names.join('') : `${names.slice(0, -1).join(', ')} ${and} ${names[names.length - 1]}`);
      const one = names.length === 1;
      const storesNotified = !names.length
        ? { es: 'Las tiendas ya fueron notificadas y te avisaremos cuando tus productos vayan en camino.', en: 'The stores have been notified and we’ll let you know when your items ship.',
            fr: 'Les boutiques ont été prévenues et nous vous avertirons quand vos articles seront expédiés.', ht: 'Boutik yo resevwa avi epi n ap fè w konnen lè atik ou yo pati.', pt: 'As lojas já foram notificadas e avisaremos você quando seus produtos estiverem a caminho.' }
        : {
            es: one ? `La tienda ${join('y')} ya fue notificada y te avisaremos cuando tus productos vayan en camino.` : `Las tiendas ${join('y')} ya fueron notificadas y te avisaremos cuando tus productos vayan en camino.`,
            en: one ? `The store ${join('and')} has been notified and we’ll let you know when your items ship.` : `The stores ${join('and')} have been notified and we’ll let you know when your items ship.`,
            fr: one ? `La boutique ${join('et')} a été prévenue et nous vous avertirons quand vos articles seront expédiés.` : `Les boutiques ${join('et')} ont été prévenues et nous vous avertirons quand vos articles seront expédiés.`,
            ht: one ? `Boutik ${join('ak')} resevwa avi epi n ap fè w konnen lè atik ou yo pati.` : `Boutik ${join('ak')} resevwa avi epi n ap fè w konnen lè atik ou yo pati.`, pt: one ? `A loja ${join('e')} já foi notificada e avisaremos você quando seus produtos estiverem a caminho.` : `As lojas ${join('e')} já foram notificadas e avisaremos você quando seus produtos estiverem a caminho.`,
          };
      const discount = Number(o.discount ?? 0);
      const fx = await orderFxSnapshot(this.db, orderId);
      const fxRate = fx ? Number(fx.rate.toFixed(4)) : 0;
      const fxLine = fx && fx.baseCurrency === cur
        ? p(`<span style="color:#64748b;font-size:13px">${esc(t(
            `Cobrado en ${cur}. Equivale a ≈ ${money(fx.localTotal, fx.currency, l)} con la tasa del día (1 ${cur} = ${fxRate} ${fx.currency}). Tu banco puede usar su propia tasa.`,
            `Charged in ${cur}. That’s about ${money(fx.localTotal, fx.currency, l)} at the day’s rate (1 ${cur} = ${fxRate} ${fx.currency}). Your bank may use its own rate.`,
            `Débité en ${cur}. Cela équivaut à environ ${money(fx.localTotal, fx.currency, l)} au taux du jour (1 ${cur} = ${fxRate} ${fx.currency}). Votre banque peut appliquer son propre taux.`,
            `Peye an ${cur}. Sa vo apeprè ${money(fx.localTotal, fx.currency, l)} ak to jodi a (1 ${cur} = ${fxRate} ${fx.currency}). Bank ou ka itilize pwòp to li.`, `Cobrado em ${cur}. Equivale a ≈ ${money(fx.localTotal, fx.currency, l)} pela cotação do dia (1 ${cur} = ${fxRate} ${fx.currency}). Seu banco pode usar a própria cotação.`,
          ))}</span>`)
        : '';
      const taxRate = o.tax_rate != null && o.tax_rate !== '' && Number(o.tax_rate) > 0 ? +(Number(o.tax_rate) * 100).toFixed(2) : null;
      await this.send({
        template: 'ORDER_CONFIRMED',
        dedupeKey: `order-confirmed:${orderId}`,
        to: u.email,
        userId: o.customer_id,
        entityType: 'ORDER',
        entityId: orderId,
        message: layout({
          locale: l,
          subject: t(`Confirmamos tu pedido ${ref}`, `Your order ${ref} is confirmed`, `Votre commande ${ref} est confirmée`, `Kòmand ou ${ref} konfime`, `Confirmamos seu pedido ${ref}`),
          preheader: t(`Total pagado ${money(o.total, cur, l)}. Te avisaremos cuando se envíe.`, `Total paid ${money(o.total, cur, l)}. We’ll let you know when it ships.`, `Total payé ${money(o.total, cur, l)}. Nous vous préviendrons de son expédition.`, `Total peye ${money(o.total, cur, l)}. N ap fè w konnen lè l pati.`, `Total pago ${money(o.total, cur, l)}. Avisaremos quando for enviado.`),
          title: t('¡Gracias por tu compra!', 'Thanks for your order!', 'Merci pour votre commande !', 'Mèsi pou kòmand ou!', 'Obrigado pela sua compra!'),
          body:
            p(t(`Hola ${esc(u.name)}, recibimos el pago de tu pedido <b>${ref}</b>. ${storesNotified.es}`,
                `Hi ${esc(u.name)}, we received the payment for order <b>${ref}</b>. ${storesNotified.en}`, `Bonjour ${esc(u.name)}, nous avons reçu le paiement de la commande <b>${ref}</b>. ${storesNotified.fr}`, `Bonjou ${esc(u.name)}, nou resevwa peman kòmand <b>${ref}</b>. ${storesNotified.ht}`, `Olá ${esc(u.name)}, recebemos o pagamento do seu pedido <b>${ref}</b>. ${storesNotified.pt}`)) +
            itemsTable(items, cur, l) +
            rows(
              [
                [t('Productos', 'Products', 'Produits', 'Pwodwi', 'Produtos'), esc(money(discount > 0 ? o.gross_subtotal ?? o.subtotal : o.subtotal, cur, l))],
                ...(discount > 0 ? [[t('Descuento por cupón', 'Coupon discount', 'Remise du coupon', 'Rabè koupon', 'Desconto do cupom'), esc(money(-discount, cur, l))] as [string, string]] : []),
                [t('Envío', 'Shipping', 'Livraison', 'Livrezon', 'Frete'), esc(money(o.shipping, cur, l))],
                [`${o.tax_name || t('Impuestos', 'Tax', 'Taxes', 'Taks', 'Impostos')}${taxRate ? ` (${taxRate} %)` : ''}`, esc(money(o.tax, cur, l))],
                [t('Total pagado', 'Total paid', 'Total payé', 'Total peye', 'Total pago'), esc(money(o.total, cur, l))],
              ],
              { boldLast: true },
            ) +
            fxLine +
            (address.length ? p(`<b>${t('Dirección de entrega', 'Shipping address', 'Adresse de livraison', 'Adrès livrezon', 'Endereço de entrega')}</b><br>${address.map(esc).join('<br>')}`) : '') +
            p(`<a href="${esc(receiptUrl)}" style="color:#0a6cf5">${t('Ver o descargar el recibo de compra', 'View or download your receipt', 'Voir ou télécharger le reçu', 'Wè oswa telechaje resi a', 'Ver ou baixar o recibo de compra')}</a>`),
          cta: { label: t('Ver mi pedido', 'View my order', 'Voir ma commande', 'Wè kòmand mwen', 'Ver meu pedido'), url: `${webUrl()}/cuenta/pedidos/${orderId}` },
          text: `${t('Pedido', 'Order', 'Commande', 'Kòmand', 'Pedido')} ${ref}\n\n${itemsText(items, cur, l)}\n\n${t('Total pagado', 'Total paid', 'Total payé', 'Total peye', 'Total pago')}: ${money(o.total, cur, l)}\n\n${t('Recibo', 'Receipt', 'Reçu', 'Resi', 'Recibo')}: ${receiptUrl}`,
        }),
      });
    }

    const sellerOrders = await this.db.many(
      `select so.id, so.seller_id, sofs.product_net_amount::text as subtotal, sofs.platform_commission_total::text as commission,
              sofs.seller_entitlement_estimate::text as net, sofs.discount_total::text as discount,
              (select string_agg(pc.code::text, ', ') from public.order_promotion_snapshots ops join public.promotion_codes pc on pc.id = ops.promotion_code_id
                where ops.order_id = so.order_id and ops.application_snapshot->>'sellerId' = so.seller_id::text) as coupon
         from public.seller_orders so left join public.seller_order_financial_snapshots sofs on sofs.seller_order_id = so.id
        where so.order_id = $1`,
      [orderId],
    );
    // Admin → Configuración → Comisiones: off, the store's e-mail shows sales and earnings without the commission line.
    const showCommission = this.settings ? (await this.settings.get('features.seller_commission_breakdown').catch(() => false)) === true : true;
    for (const so of sellerOrders) {
      const s = await this.sellerContact(so.seller_id);
      if (!s) continue;
      const l = s.locale;
      const t = tr(l);
      const soItems = await this.orderItems(orderId, so.id);
      const couponUsed = so.coupon && Number(so.discount) > 0;
      if (couponUsed) {
        // In-app notice for the store: one of its coupons was redeemed in this order.
        const d = (lc: Locale) => money(so.discount, cur, lc);
        await this.notifications.notify(s.ownerUserId, {
          category: 'ORDERS', eventType: 'SELLER_COUPON_USED',
          title: `Se usó tu cupón ${so.coupon}`,
          body: `En el pedido ${ref} se aplicó un descuento de ${d('es')}.`,
          localized: {
            es: { title: `Se usó tu cupón ${so.coupon}`, body: `En el pedido ${ref} se aplicó un descuento de ${d('es')}.` },
            en: { title: `Your coupon ${so.coupon} was used`, body: `A discount of ${d('en')} was applied on order ${ref}.` },
            fr: { title: `Votre coupon ${so.coupon} a été utilisé`, body: `Une remise de ${d('fr')} a été appliquée à la commande ${ref}.` },
            ht: { title: `Yo itilize koupon ou ${so.coupon}`, body: `Yo aplike yon rabè ${d('ht')} sou kòmand ${ref}.` }, pt: { title: `Seu cupom ${so.coupon} foi usado`, body: `Um desconto de ${d('pt')} foi aplicado no pedido ${ref}.` },
          },
          url: `/vendedor/pedidos/${orderId}`, entityType: 'SELLER_ORDER', entityId: so.id, dedupeKey: `seller-coupon-used:${so.id}`,
        });
      }
      await this.send({
        template: 'SELLER_NEW_ORDER',
        dedupeKey: `seller-new-order:${so.id}`,
        to: s.email,
        userId: s.ownerUserId,
        entityType: 'SELLER_ORDER',
        entityId: so.id,
        message: layout({
          locale: l,
          subject: t(`Nueva venta en ${s.store}: pedido ${ref}`, `New sale at ${s.store}: order ${ref}`, `Nouvelle vente chez ${s.store} : commande ${ref}`, `Nouvo vant nan ${s.store}: kòmand ${ref}`, `Nova venda em ${s.store}: pedido ${ref}`),
          preheader: t('Prepara el pedido para enviarlo lo antes posible.', 'Prepare the order so it ships as soon as possible.', 'Préparez la commande pour qu’elle parte au plus vite.', 'Prepare kòmand lan pou l pati pi vit posib.', 'Prepare o pedido para enviá-lo o quanto antes.'),
          title: t('¡Tienes una nueva venta!', 'You have a new sale!', 'Vous avez une nouvelle vente !', 'Ou gen yon nouvo vant!', 'Você tem uma nova venda!'),
          body:
            p(t(`El pedido <b>${ref}</b> fue pagado y está listo para que lo prepares.`, `Order <b>${ref}</b> has been paid and is ready to be prepared.`, `La commande <b>${ref}</b> a été payée et est prête à être préparée.`, `Kòmand <b>${ref}</b> peye epi li pare pou prepare.`, `O pedido <b>${ref}</b> foi pago e está pronto para você preparar.`)) +
            itemsTable(soItems, cur, l) +
            rows(
              [
                [t('Venta de productos', 'Product sales', 'Ventes de produits', 'Vant pwodwi', 'Venda de produtos'), esc(money(so.subtotal, cur, l))],
                ...(couponUsed ? [[t(`Cupón ${so.coupon} (ya descontado de la venta)`, `Coupon ${so.coupon} (already deducted from sales)`, `Coupon ${so.coupon} (déjà déduit des ventes)`, `Koupon ${so.coupon} (deja retire nan vant lan)`, `Cupom ${so.coupon} (já descontado da venda)`), esc(`− ${money(so.discount, cur, l)}`)] as [string, string]] : []),
                ...(showCommission ? [[t('Comisión de la plataforma', 'Platform commission', 'Commission de la plateforme', 'Komisyon platfòm lan', 'Comissão da plataforma'), esc(`− ${money(so.commission, cur, l)}`)] as [string, string]] : []),
                [t('Ingreso estimado', 'Estimated earnings', 'Gains estimés', 'Benefis estime', 'Receita estimada'), esc(money(so.net, cur, l))],
              ],
              { boldLast: true },
            ) +
            p(t('El dinero se libera unos días después de la entrega, si no hay devoluciones ni disputas. Al entregarse te diremos la fecha exacta y te avisaremos cuando puedas solicitarlo.',
              'Funds are released a few days after delivery if there are no returns or disputes. Once it is delivered we will tell you the exact date and let you know when you can request them.',
              'Les fonds sont débloqués quelques jours après la livraison s’il n’y a ni retour ni litige. À la livraison, nous vous indiquerons la date exacte et vous préviendrons quand vous pourrez les demander.',
              'Lajan an debloke kèk jou apre livrezon an si pa gen retou ni diskisyon. Lè l livre n ap ba w dat egzak la epi n ap fè w konnen lè w ka mande l.',
              'O dinheiro é liberado alguns dias após a entrega, se não houver devoluções nem disputas. Na entrega informaremos a data exata e avisaremos quando você puder solicitá-lo.')),
          cta: { label: t('Gestionar pedido', 'Manage order', 'Gérer la commande', 'Jere kòmand lan', 'Gerenciar pedido'), url: `${webUrl()}/vendedor/pedidos/${orderId}` },
          text: `${t('Pedido', 'Order', 'Commande', 'Kòmand', 'Pedido')} ${ref}\n\n${itemsText(soItems, cur, l)}\n\n${t('Ingreso estimado', 'Estimated earnings', 'Gains estimés', 'Benefis estime', 'Receita estimada')}: ${money(so.net, cur, l)}`,
        }),
      });
    }
  }

  /** Bank-transfer instructions right after checkout. */
  async transferInstructions(paymentId: string, bt: { reference: string; bank: string; accountName: string; accountNumber: string; routingOrSwift?: string | null; iban?: string | null; instructions: string; instructionsEn?: string | null; instructionsFr?: string | null; instructionsHt?: string | null; instructionsPt?: string | null }) {
    const pay = await this.db.one(`select p.customer_id, p.expected_amount::text as amount, p.currency_code, round(extract(epoch from cs.expires_at - p.created_at) / 3600)::int as hours
         from public.payments p join public.checkout_sessions cs on cs.id = p.checkout_session_id where p.id = $1`, [paymentId]);
    if (!pay) return;
    const u = await this.userContact(pay.customer_id);
    if (!u) return;
    const l = u.locale;
    const t = tr(l);
    const amount = money(pay.amount, pay.currency_code, l);
    const details: Array<[string, string]> = [
      [t('Monto', 'Amount', 'Montant', 'Montan', 'Valor'), `<b>${esc(amount)}</b>`],
      [t('Referencia', 'Reference', 'Référence', 'Referans', 'Referência'), `<b>${esc(bt.reference)}</b>`],
      [t('Banco', 'Bank', 'Banque', 'Bank', 'Banco'), esc(bt.bank)],
      [t('Titular', 'Account holder', 'Titulaire', 'Titilè', 'Titular'), esc(bt.accountName)],
      [t('Cuenta', 'Account', 'Compte', 'Kont', 'Conta'), esc(bt.accountNumber)],
    ];
    if (bt.routingOrSwift) details.push(['Routing / SWIFT', esc(bt.routingOrSwift)]);
    if (bt.iban) details.push(['IBAN', esc(bt.iban)]);
    const h = Math.max(1, pay.hours);
    const deadline = t(`Guardamos tus productos durante ${h} h. Si el dinero no llega en ese tiempo, la compra se cierra.`,
      `We keep your products for ${h} h. If the money does not arrive in that time, the purchase is closed.`,
      `Nous gardons vos produits pendant ${h} h. Si l’argent n’arrive pas dans ce délai, l’achat est clos.`,
      `N ap kenbe pwodwi ou yo pandan ${h} è. Si lajan an pa rive nan tan sa a, acha a ap fèmen.`,
      `Guardamos seus produtos por ${h} h. Se o dinheiro não chegar nesse prazo, a compra é encerrada.`);
    const es = bt.instructions;
    const instructions = t(es, bt.instructionsEn || es, bt.instructionsFr || es, bt.instructionsHt || es, bt.instructionsPt || es);
    await this.send({
      template: 'BANK_TRANSFER_PENDING',
      dedupeKey: `transfer-pending:${paymentId}`,
      to: u.email,
      userId: pay.customer_id,
      entityType: 'PAYMENT',
      entityId: paymentId,
      message: layout({
        locale: l,
        subject: t(`Completa tu pago por transferencia (${bt.reference})`, `Complete your bank transfer (${bt.reference})`, `Effectuez votre virement bancaire (${bt.reference})`, `Fè transfè labank ou (${bt.reference})`, `Conclua seu pagamento por transferência (${bt.reference})`),
        preheader: t(`Transfiere ${amount} con la referencia ${bt.reference}.`, `Transfer ${amount} using reference ${bt.reference}.`, `Virez ${amount} avec la référence ${bt.reference}.`, `Voye ${amount} ak referans ${bt.reference}.`, `Transfira ${amount} com a referência ${bt.reference}.`),
        title: t('Tu pedido está reservado', 'Your order is reserved', 'Votre commande est réservée', 'Kòmand ou rezève', 'Seu pedido está reservado'),
        body:
          p(t(`Hola ${esc(u.name)}, para confirmar tu compra realiza una transferencia por el monto exacto e incluye la referencia.`,
              `Hi ${esc(u.name)}, to confirm your purchase send a bank transfer for the exact amount and include the reference.`, `Bonjour ${esc(u.name)}, pour confirmer votre achat, effectuez un virement bancaire du montant exact en indiquant la référence.`, `Bonjou ${esc(u.name)}, pou konfime acha ou fè yon transfè labank pou montan egzak la epi mete referans lan.`, `Olá ${esc(u.name)}, para confirmar sua compra faça uma transferência do valor exato e inclua a referência.`)) +
          rows(details) +
          p(`<b>${esc(deadline)}</b>`) +
          p(esc(instructions)),
        cta: { label: t('Ver mis pedidos', 'View my orders', 'Voir mes commandes', 'Wè kòmand mwen yo', 'Ver meus pedidos'), url: `${webUrl()}/cuenta/pedidos` },
        text: `${t('Transfiere', 'Transfer', 'Virement', 'Transfè', 'Transfira')} ${amount} → ${bt.bank}, ${bt.accountNumber} (${bt.accountName}). ${t('Referencia', 'Reference', 'Référence', 'Referans', 'Referência')}: ${bt.reference}. ${deadline} ${instructions}`,
      }),
    });
  }

  /** The time for the transfer is over: the purchase was closed and its products are on sale again. */
  async transferExpired(paymentId: string) {
    const pay = await this.db.one(`select customer_id, public_number, expected_amount::text as amount, currency_code from public.payments where id = $1 and status = 'CANCELLED'`, [paymentId]);
    if (!pay) return;
    const u = await this.userContact(pay.customer_id);
    if (!u) return;
    const l = u.locale;
    const t = tr(l);
    const ref = paymentRef(pay.public_number);
    const amount = `<b>${esc(money(pay.amount, pay.currency_code, l))}</b>`;
    const sent = t(`Si ya enviaste la transferencia, escríbenos con la referencia ${ref} y el comprobante: buscaremos tu dinero para completar la compra o devolvértelo.`,
      `If you already sent the transfer, write to us with reference ${ref} and the receipt: we will look for your money to complete the purchase or return it to you.`,
      `Si vous avez déjà envoyé le virement, écrivez-nous avec la référence ${ref} et le justificatif : nous chercherons votre argent pour finaliser l’achat ou vous le rendre.`,
      `Si ou te deja voye transfè a, ekri nou ak referans ${ref} epi resi a: n ap chèche lajan ou pou nou fini acha a oswa remèt ou li.`,
      `Se você já enviou a transferência, escreva para nós com a referência ${ref} e o comprovante: vamos localizar seu dinheiro para concluir a compra ou devolvê-lo.`);
    const again = t('Si no la enviaste, no la envíes ahora: tus productos siguen en el carrito y puedes volver a comprar.',
      'If you did not send it, do not send it now: your products are still in the cart and you can buy again.',
      'Si vous ne l’avez pas envoyé, ne l’envoyez pas maintenant : vos produits sont toujours dans le panier et vous pouvez recommencer l’achat.',
      'Si ou pa t voye l, pa voye l kounye a: pwodwi ou yo toujou nan panye a epi ou ka achte ankò.',
      'Se você não a enviou, não envie agora: seus produtos continuam no carrinho e você pode comprar novamente.');
    await this.send({
      template: 'BANK_TRANSFER_EXPIRED',
      dedupeKey: `transfer-expired:${paymentId}`,
      to: u.email,
      userId: pay.customer_id,
      entityType: 'PAYMENT',
      entityId: paymentId,
      message: layout({
        locale: l,
        subject: t(`Se acabó el tiempo para tu transferencia ${ref}`, `Time ran out for your transfer ${ref}`, `Le délai de votre virement ${ref} est écoulé`, `Tan pou transfè ou ${ref} fini`, `O prazo da sua transferência ${ref} terminou`),
        preheader: t('No recibimos el dinero a tiempo y la compra se cerró.', 'We did not receive the money in time and the purchase was closed.', 'Nous n’avons pas reçu l’argent à temps et l’achat a été clos.', 'Nou pa t resevwa lajan an a tan epi acha a fèmen.', 'Não recebemos o dinheiro a tempo e a compra foi encerrada.'),
        title: t('Tu compra se cerró', 'Your purchase was closed', 'Votre achat a été clos', 'Acha ou fèmen', 'Sua compra foi encerrada'),
        body:
          p(t(`Hola ${esc(u.name)}, no recibimos a tiempo la transferencia de ${amount} (referencia ${ref}), por lo que la compra se cerró y los productos volvieron a la venta.`,
              `Hi ${esc(u.name)}, we did not receive the transfer of ${amount} (reference ${ref}) in time, so the purchase was closed and the products are on sale again.`,
              `Bonjour ${esc(u.name)}, nous n’avons pas reçu à temps le virement de ${amount} (référence ${ref}) ; l’achat a donc été clos et les produits sont de nouveau en vente.`,
              `Bonjou ${esc(u.name)}, nou pa t resevwa transfè ${amount} (referans ${ref}) a tan, kidonk acha a fèmen epi pwodwi yo retounen nan vant.`,
              `Olá ${esc(u.name)}, não recebemos a tempo a transferência de ${amount} (referência ${ref}), por isso a compra foi encerrada e os produtos voltaram à venda.`)) +
          p(`<b>${sent}</b>`) +
          p(again),
        cta: { label: t('Contactar soporte', 'Contact support', 'Contacter le support', 'Kontakte sipò', 'Falar com o suporte'), url: `${webUrl()}/ayuda/reportar` },
        text: `${ref}: ${sent} ${again}`,
      }),
    });
  }

  async transferRejected(paymentId: string, reason: string) {
    const pay = await this.db.one(`select customer_id, public_number, expected_amount::text as amount, currency_code from public.payments where id = $1`, [paymentId]);
    if (!pay) return;
    const u = await this.userContact(pay.customer_id);
    if (!u) return;
    const l = u.locale;
    const t = tr(l);
    const ref = paymentRef(pay.public_number);
    await this.send({
      template: 'BANK_TRANSFER_REJECTED',
      dedupeKey: `transfer-rejected:${paymentId}`,
      to: u.email,
      userId: pay.customer_id,
      entityType: 'PAYMENT',
      entityId: paymentId,
      message: layout({
        locale: l,
        subject: t(`No pudimos validar tu transferencia ${ref}`, `We couldn’t verify your transfer ${ref}`, `Nous n’avons pas pu vérifier votre virement ${ref}`, `Nou pa t ka verifye transfè ou ${ref}`, `Não conseguimos validar sua transferência ${ref}`),
        preheader: t('Tu compra fue cancelada.', 'Your purchase was cancelled.', 'Votre achat a été annulé.', 'Acha ou anile.', 'Sua compra foi cancelada.'),
        title: t('Transferencia no validada', 'Transfer not verified', 'Virement non vérifié', 'Transfè pa verifye', 'Transferência não validada'),
        body:
          p(t(`Hola ${esc(u.name)}, no pudimos validar la transferencia de <b>${esc(money(pay.amount, pay.currency_code, l))}</b> (referencia ${ref}), por lo que la compra fue cancelada.`,
              `Hi ${esc(u.name)}, we couldn’t verify the transfer of <b>${esc(money(pay.amount, pay.currency_code, l))}</b> (reference ${ref}), so the purchase was cancelled.`, `Bonjour ${esc(u.name)}, nous n’avons pas pu vérifier le virement de <b>${esc(money(pay.amount, pay.currency_code, l))}</b> (référence ${ref}), l’achat a donc été annulé.`, `Bonjou ${esc(u.name)}, nou pa t ka verifye transfè <b>${esc(money(pay.amount, pay.currency_code, l))}</b> (referans ${ref}), kidonk acha a anile.`, `Olá ${esc(u.name)}, não conseguimos validar a transferência de <b>${esc(money(pay.amount, pay.currency_code, l))}</b> (referência ${ref}), por isso a compra foi cancelada.`)) +
          p(`<b>${t('Motivo', 'Reason', 'Motif', 'Rezon', 'Motivo')}:</b> ${esc(reason || t('No especificado', 'Not specified', 'Non précisé', 'Pa presize', 'Não informado'))}`),
        cta: { label: t('Contactar soporte', 'Contact support', 'Contacter le support', 'Kontakte sipò', 'Falar com o suporte'), url: `${webUrl()}/ayuda/reportar` },
        text: `${ref}: ${reason || ''}`,
      }),
    });
  }

  async sellerOrderShipped(sellerOrderId: string) {
    const list = await this.db.many(
      `select so.order_id, o.public_number, o.customer_id, o.currency_code, coalesce(ssp.display_name, s.slug) as store,
              sh.id as shipment_id, sh.actual_carrier_name as carrier, sh.actual_service_name as service, st.tracking_number, st.tracking_url, st.carrier_code, st.provider_tracking_id
         from public.seller_orders so join public.orders o on o.id = so.order_id
         join public.sellers s on s.id = so.seller_id left join public.seller_store_profiles ssp on ssp.seller_id = s.id
         join public.shipments sh on sh.seller_order_id = so.id and sh.status not in ('CANCELLED','READY_TO_SHIP','DRAFT')
         left join lateral (select * from public.shipment_trackings t where t.shipment_id = sh.id order by t.created_at desc limit 1) st on true
        where so.id = $1`,
      [sellerOrderId],
    );
    for (const r of list) {
      if (r.carrier_code === STORE_PICKUP) {
        // Nothing travels: the buyer goes to the store.
        await this.storePickupBuyer(r.shipment_id, 'READY');
        continue;
      }
      const u = await this.userContact(r.customer_id);
      if (!u) continue;
      const l = u.locale;
      const t = tr(l);
      const ref = orderRef(r.public_number);
      const items = await this.orderItems(r.order_id, sellerOrderId);
      if (r.carrier_code === HUB_CARRIER) {
        // One parcel, one notice: the other shipments of the same box repeat its code with a suffix.
        if (String(r.tracking_number ?? '').includes('/')) continue;
        const line = t(`${r.store} envió tu paquete al Hub ${r.carrier}. Te avisaremos cuando llegue, con el código para retirarlo.`, `${r.store} sent your package to the Hub ${r.carrier}. We’ll let you know when it arrives, with the code to collect it.`, `${r.store} a envoyé votre colis au Hub ${r.carrier}. Nous vous préviendrons à son arrivée, avec le code de retrait.`, `${r.store} voye pakè ou a nan Hub ${r.carrier}. N ap fè w konnen lè l rive, ak kòd pou pran l lan.`, `${r.store} enviou seu pacote para o Hub ${r.carrier}. Avisaremos quando chegar, com o código para retirá-lo.`);
        await this.send({
          template: 'ORDER_SHIPPED', dedupeKey: `shipped:${r.shipment_id}`, to: u.email, userId: r.customer_id, entityType: 'SHIPMENT', entityId: r.shipment_id,
          message: layout({
            locale: l,
            subject: t(`Tu pedido ${ref} va en camino al Hub`, `Your order ${ref} is on its way to the Hub`, `Votre commande ${ref} est en route vers le Hub`, `Kòmand ou ${ref} sou wout pou Hub la`, `Seu pedido ${ref} está a caminho do Hub`),
            preheader: line,
            title: t('Tu paquete va en camino al Hub', 'Your package is on its way to the Hub', 'Votre colis est en route vers le Hub', 'Pakè ou a sou wout pou Hub la', 'Seu pacote está a caminho do Hub'),
            body:
              p(`${t('Hola', 'Hi', 'Bonjour', 'Bonjou', 'Olá')} ${esc(u.name)}, ${esc(line)}`) +
              rows([[t('Punto de retiro', 'Pickup point', 'Point de retrait', 'Pwen pou pran l', 'Ponto de retirada'), esc(r.carrier)], [t('Código de la caja', 'Box code', 'Code du colis', 'Kòd bwat la', 'Código da caixa'), `<b>${esc(r.tracking_number ?? '—')}</b>`]]) +
              itemsTable(items, r.currency_code, l),
            cta: { label: t('Seguir mi pedido', 'Track my order', 'Suivre ma commande', 'Swiv kòmand mwen', 'Acompanhar meu pedido'), url: `${webUrl()}/cuenta/pedidos/${r.order_id}` },
            text: `${ref}: ${line}`,
          }),
        });
        continue;
      }
      const link = trackingLink(r);
      const tracking = link.url
        ? `<a href="${esc(link.url)}" style="color:#0a6cf5">${esc(r.tracking_number)}</a>${link.external ? ` <span style="color:#64748b;font-size:12px">(${esc(t('enlace externo', 'external link', 'lien externe', 'lyen deyò', 'link externo'))}: ${esc(link.host)})</span>` : ''}`
        : `<b>${esc(r.tracking_number ?? '—')}</b>`;
      await this.send({
        template: 'ORDER_SHIPPED',
        dedupeKey: `shipped:${r.shipment_id}`,
        to: u.email,
        userId: r.customer_id,
        entityType: 'SHIPMENT',
        entityId: r.shipment_id,
        message: layout({
          locale: l,
          subject: t(`Tu pedido ${ref} va en camino`, `Your order ${ref} is on its way`, `Votre commande ${ref} est en route`, `Kòmand ou ${ref} sou wout`, `Seu pedido ${ref} está a caminho`),
          preheader: t(`${r.store} despachó tu paquete con ${r.carrier}.`, `${r.store} shipped your package with ${r.carrier}.`, `${r.store} a expédié votre colis avec ${r.carrier}.`, `${r.store} voye koli ou ak ${r.carrier}.`, `${r.store} despachou seu pacote com ${r.carrier}.`),
          title: t('¡Tu paquete va en camino!', 'Your package is on its way!', 'Votre colis est en route !', 'Koli ou sou wout!', 'Seu pacote está a caminho!'),
          body:
            p(t(`Hola ${esc(u.name)}, <b>${esc(r.store)}</b> despachó tu paquete del pedido <b>${ref}</b>.`, `Hi ${esc(u.name)}, <b>${esc(r.store)}</b> shipped your package for order <b>${ref}</b>.`, `Bonjour ${esc(u.name)}, <b>${esc(r.store)}</b> a expédié votre colis de la commande <b>${ref}</b>.`, `Bonjou ${esc(u.name)}, <b>${esc(r.store)}</b> voye koli kòmand <b>${ref}</b> ou.`, `Olá ${esc(u.name)}, <b>${esc(r.store)}</b> despachou o pacote do seu pedido <b>${ref}</b>.`)) +
            rows([
              [t('Transportadora', 'Carrier', 'Transporteur', 'Transpòtè', 'Transportadora'), esc(r.service || r.carrier || '—')],
              [t('Número de rastreo', 'Tracking number', 'Numéro de suivi', 'Nimewo swivi', 'Código de rastreio'), tracking],
            ]) +
            itemsTable(items, r.currency_code, l),
          cta: { label: t('Seguir mi pedido', 'Track my order', 'Suivre ma commande', 'Swiv kòmand mwen', 'Acompanhar meu pedido'), url: `${webUrl()}/cuenta/pedidos/${r.order_id}` },
          text: `${ref}: ${r.carrier} ${r.tracking_number ?? ''}`,
        }),
      });
    }
  }

  /** An order left ready at the store: the place of the purchase, the store's hours and until when it waits. */
  private pickupShipment(shipmentId: string) {
    return this.db.one(
      `select sh.id, sh.order_id, sh.seller_id, sh.seller_order_id, sh.pickup_code, sh.pickup_deadline, sh.picked_up_at, sh.status, o.public_number, o.customer_id, o.currency_code,
              coalesce(ssp.display_name, s.slug) as store, ssp.support_phone, ssp.timezone, g.ship_from_snapshot as place, l.hours, l.instructions
         from public.shipments sh join public.orders o on o.id = sh.order_id join public.sellers s on s.id = sh.seller_id
         left join public.seller_store_profiles ssp on ssp.seller_id = s.id
         left join public.order_shipping_groups g on g.id = sh.order_shipping_group_id
         left join lateral (select il.pickup_hours as hours, il.pickup_instructions as instructions from public.inventory_locations il
                             where il.ship_from_address_id = g.ship_from_address_id and il.status = 'ACTIVE' order by il.fulfillment_priority limit 1) l on true
        where sh.id = $1`,
      [shipmentId],
    );
  }

  private pickupDay(r: any, l: Locale) {
    if (!r.pickup_deadline) return '';
    const day = (timeZone: string) => mailDate(new Date(r.pickup_deadline), l, { weekday: 'long', day: 'numeric', month: 'long', timeZone });
    try {
      return day(r.timezone || 'UTC');
    } catch {
      return day('UTC'); // time zone the runtime doesn't know
    }
  }

  /**
   * Store pickup, for the buyer: the order is ready, a reminder, more time, or its time is over. The code is only in
   * the body: never in the subject, the preview or the bell notice, which show on a locked phone.
   */
  async storePickupBuyer(shipmentId: string, event: 'READY' | 'REMINDER' | 'EXTENDED' | 'EXPIRED', occurrence = '') {
    const r = await this.pickupShipment(shipmentId);
    if (!r || r.picked_up_at || ['DELIVERED', 'RETURNED', 'LOST', 'CANCELLED'].includes(r.status)) return;
    const u = await this.userContact(r.customer_id);
    if (!u) return;
    const l = u.locale;
    const t = tr(l);
    const ref = orderRef(r.public_number);
    const until = (x: Locale) => this.pickupDay(r, x);
    const [title, line] = {
      READY: [
        t('Tu pedido está listo para retirar', 'Your order is ready to collect', 'Votre commande est prête à être retirée', 'Kòmand ou pare pou w pran l', 'Seu pedido está pronto para retirada'),
        t(`${r.store} tiene listo tu pedido ${ref}. Puedes retirarlo en la tienda hasta el ${until('es')}.`, `${r.store} has your order ${ref} ready. You can collect it at the store until ${until('en')}.`, `${r.store} a préparé votre commande ${ref}. Vous pouvez la retirer à la boutique jusqu’au ${until('fr')}.`, `${r.store} gen kòmand ou ${ref} pare. Ou ka pran l nan boutik la jiska ${until('ht')}.`, `${r.store} está com seu pedido ${ref} pronto. Você pode retirá-lo na loja até ${until('pt')}.`),
      ],
      REMINDER: [
        t('Tu pedido te espera en la tienda', 'Your order is waiting at the store', 'Votre commande vous attend à la boutique', 'Kòmand ou ap tann ou nan boutik la', 'Seu pedido espera por você na loja'),
        t(`Retira el pedido ${ref} en ${r.store} antes de que termine el ${until('es')}. Si necesitas más tiempo, escríbele a la tienda.`, `Collect order ${ref} at ${r.store} by the end of ${until('en')}. If you need more time, write to the store.`, `Retirez la commande ${ref} chez ${r.store} avant la fin du ${until('fr')}. S’il vous faut plus de temps, écrivez à la boutique.`, `Pran kòmand ${ref} nan ${r.store} anvan ${until('ht')} fini. Si w bezwen plis tan, ekri boutik la.`, `Retire o pedido ${ref} em ${r.store} até o fim de ${until('pt')}. Se precisar de mais tempo, escreva para a loja.`),
      ],
      EXTENDED: [
        t('Tienes más tiempo para retirar tu pedido', 'You have more time to collect your order', 'Vous avez plus de temps pour retirer votre commande', 'Ou gen plis tan pou w pran kòmand ou', 'Você tem mais tempo para retirar seu pedido'),
        t(`Ahora puedes retirar el pedido ${ref} en ${r.store} hasta el ${until('es')}.`, `You can now collect order ${ref} at ${r.store} until ${until('en')}.`, `Vous pouvez maintenant retirer la commande ${ref} chez ${r.store} jusqu’au ${until('fr')}.`, `Kounye a ou ka pran kòmand ${ref} nan ${r.store} jiska ${until('ht')}.`, `Agora você pode retirar o pedido ${ref} em ${r.store} até ${until('pt')}.`),
      ],
      EXPIRED: [
        t('Se acabó el plazo para retirar tu pedido', 'The time to collect your order is over', 'Le délai pour retirer votre commande est terminé', 'Tan pou w pran kòmand ou fini', 'O prazo para retirar seu pedido terminou'),
        t(`No retiraste a tiempo el pedido ${ref} en ${r.store}. Si todavía lo quieres, escríbele hoy a la tienda. Si no, puedes pedir la cancelación desde tu pedido; la tienda también puede cancelarlo y te devolveremos el dinero.`, `Order ${ref} was not collected in time at ${r.store}. If you still want it, write to the store today. If not, you can ask to cancel it from your order; the store can cancel it too, and we will refund you.`, `La commande ${ref} n’a pas été retirée à temps chez ${r.store}. Si vous la voulez toujours, écrivez à la boutique aujourd’hui. Sinon, vous pouvez demander l’annulation depuis votre commande ; la boutique peut aussi l’annuler et nous vous rembourserons.`, `Ou pa t pran kòmand ${ref} atan nan ${r.store}. Si w toujou vle l, ekri boutik la jodi a. Si w pa vle l, ou ka mande anile l nan kòmand ou; boutik la ka anile l tou epi n ap ranbouse w.`, `O pedido ${ref} não foi retirado a tempo em ${r.store}. Se você ainda o quer, escreva para a loja hoje. Se não, pode pedir o cancelamento no seu pedido; a loja também pode cancelá-lo e devolveremos o seu dinheiro.`),
      ],
    }[event];
    const place = r.place ?? {};
    const address = [place.line1, place.line2, [place.city, place.region, place.postal_code].filter(Boolean).join(', ')].filter(Boolean).join(', ');
    const advice = t('Muestra este código en la tienda cuando te entreguen el pedido: con él confirmas que lo recibiste. No lo compartas antes.', 'Show this code at the store when they hand you the order: it confirms that you received it. Don’t share it before.', 'Montrez ce code à la boutique lorsque l’on vous remet la commande : il confirme que vous l’avez reçue. Ne le partagez pas avant.', 'Montre kòd sa a nan boutik la lè yo ba w kòmand lan: li konfime ou resevwa l. Pa pataje l anvan.', 'Mostre este código na loja quando entregarem o pedido: ele confirma que você o recebeu. Não o compartilhe antes.');
    const items = event === 'READY' ? await this.orderItems(r.order_id, r.seller_order_id) : [];
    await this.send({
      template: `ORDER_PICKUP_${event}`,
      dedupeKey: event === 'READY' ? `shipped:${shipmentId}` : `store-pickup:${shipmentId}:${event}:${occurrence}`,
      to: u.email, userId: r.customer_id, entityType: 'ORDER', entityId: r.order_id,
      message: layout({
        locale: l, subject: `${title} (${ref})`, preheader: line, title,
        body:
          p(`${t('Hola', 'Hi', 'Bonjour', 'Bonjou', 'Olá')} ${esc(u.name)}. ${esc(line)}`) +
          `<p style="margin:14px 0;padding:14px;border-radius:12px;background:#eef5ff;text-align:center;font-size:30px;font-weight:800;letter-spacing:8px">${esc(r.pickup_code)}</p>` +
          p(esc(advice)) +
          rows([
            [t('Tienda', 'Store', 'Boutique', 'Boutik', 'Loja'), esc(r.store)],
            [t('Dirección', 'Address', 'Adresse', 'Adrès', 'Endereço'), esc(address || '—')],
            ...(r.hours ? [[t('Horario', 'Opening hours', 'Horaires', 'Orè', 'Horário'), esc(r.hours)] as [string, string]] : []),
            ...(r.instructions ? [[t('Instrucciones', 'Instructions', 'Instructions', 'Enstriksyon', 'Instruções'), esc(r.instructions)] as [string, string]] : []),
            ...(r.support_phone ? [[t('Teléfono', 'Phone', 'Téléphone', 'Telefòn', 'Telefone'), esc(r.support_phone)] as [string, string]] : []),
          ]) +
          (items.length ? itemsTable(items, r.currency_code, l) : ''),
        cta: { label: t('Ver mi pedido', 'View my order', 'Voir ma commande', 'Wè kòmand mwen', 'Ver meu pedido'), url: `${webUrl()}/cuenta/pedidos/${r.order_id}` },
        text: [line, `${t('Código', 'Code', 'Code', 'Kòd', 'Código')}: ${r.pickup_code}`, advice, `${r.store}, ${address}`, r.hours ?? '', r.instructions ?? ''].filter(Boolean).join('\n'),
      }),
    });
  }

  /** The buyer did not come for the order in time: the store decides whether to wait or to cancel it. */
  async storePickupExpiredSeller(shipmentId: string, occurrence = '') {
    const r = await this.pickupShipment(shipmentId);
    const s = r && (await this.sellerContact(r.seller_id));
    if (!s) return;
    const t = tr(s.locale);
    const ref = orderRef(r.public_number);
    const title = t('No retiraron un pedido a tiempo', 'An order was not collected in time', 'Une commande n’a pas été retirée à temps', 'Yo pa t pran yon kòmand atan', 'Um pedido não foi retirado a tempo');
    const line = t(`El plazo para retirar el pedido ${ref} terminó. Puedes darle más tiempo al comprador o cancelar el pedido: el stock vuelve a tu inventario y le devolvemos el dinero.`, `The time to collect order ${ref} is over. You can give the buyer more time or cancel the order: the stock goes back to your inventory and we refund the buyer.`, `Le délai pour retirer la commande ${ref} est terminé. Vous pouvez donner plus de temps à l’acheteur ou annuler la commande : le stock revient dans votre inventaire et nous remboursons l’acheteur.`, `Tan pou pran kòmand ${ref} fini. Ou ka bay achtè a plis tan oswa anile kòmand lan: stòk la tounen nan envantè ou epi n ap ranbouse achtè a.`, `O prazo para retirar o pedido ${ref} terminou. Você pode dar mais tempo ao comprador ou cancelar o pedido: o estoque volta para o seu inventário e devolvemos o dinheiro ao comprador.`);
    await this.send({
      template: 'ORDER_PICKUP_EXPIRED_SELLER', dedupeKey: `store-pickup:${shipmentId}:EXPIRED:seller:${occurrence}`, to: s.email, userId: s.ownerUserId, entityType: 'ORDER', entityId: r.order_id,
      message: layout({ locale: s.locale, subject: `${title} (${ref})`, preheader: line, title, body: p(`${t('Hola', 'Hi', 'Bonjour', 'Bonjou', 'Olá')} ${esc(s.name)}. ${esc(line)}`),
        cta: { label: t('Ver pedido', 'View order', 'Voir la commande', 'Wè kòmand lan', 'Ver pedido'), url: `${webUrl()}/vendedor/pedidos/${r.order_id}` }, text: line }),
    });
  }

  async shipmentDelivered(shipmentId: string) {
    const r = await this.db.one(
      `select sh.order_id, sh.seller_id, o.public_number, o.customer_id, coalesce(ssp.display_name, s.slug) as store
         from public.shipments sh join public.orders o on o.id = sh.order_id
         join public.sellers s on s.id = sh.seller_id left join public.seller_store_profiles ssp on ssp.seller_id = s.id
        where sh.id = $1`,
      [shipmentId],
    );
    if (!r) return;
    const ref = orderRef(r.public_number);
    const u = await this.userContact(r.customer_id);
    if (u) {
      const t = tr(u.locale);
      await this.send({
        template: 'ORDER_DELIVERED',
        dedupeKey: `delivered:${shipmentId}`,
        to: u.email,
        userId: r.customer_id,
        entityType: 'SHIPMENT',
        entityId: shipmentId,
        message: layout({
          locale: u.locale,
          subject: t(`Entregamos tu pedido ${ref}`, `Your order ${ref} was delivered`, `Votre commande ${ref} a été livrée`, `Kòmand ou ${ref} livre`, `Entregamos seu pedido ${ref}`),
          preheader: t('Cuéntanos qué te parecieron tus productos.', 'Tell us what you think of your products.', 'Dites-nous ce que vous pensez de vos produits.', 'Di nou sa w panse de pwodwi ou yo.', 'Conte o que achou dos seus produtos.'),
          title: t('¡Pedido entregado!', 'Order delivered!', 'Commande livrée !', 'Kòmand livre!', 'Pedido entregue!'),
          body:
            p(t(`Hola ${esc(u.name)}, tu paquete de <b>${esc(r.store)}</b> (pedido ${ref}) fue entregado.`, `Hi ${esc(u.name)}, your package from <b>${esc(r.store)}</b> (order ${ref}) was delivered.`, `Bonjour ${esc(u.name)}, votre colis de <b>${esc(r.store)}</b> (commande ${ref}) a été livré.`, `Bonjou ${esc(u.name)}, koli ou soti nan <b>${esc(r.store)}</b> (kòmand ${ref}) livre.`, `Olá ${esc(u.name)}, seu pacote de <b>${esc(r.store)}</b> (pedido ${ref}) foi entregue.`)) +
            p(t('Tu opinión ayuda a otros compradores: deja una reseña de los productos que recibiste.', 'Your feedback helps other shoppers: leave a review of the products you received.', 'Votre avis aide les autres acheteurs : laissez un avis sur les produits reçus.', 'Avi ou ede lòt achtè: kite yon avi sou pwodwi ou resevwa yo.', 'Sua opinião ajuda outros compradores: deixe uma avaliação dos produtos que você recebeu.')),
          cta: { label: t('Calificar productos', 'Review products', 'Donner mon avis', 'Bay avi sou pwodwi yo', 'Avaliar produtos'), url: `${webUrl()}/cuenta/pedidos/${r.order_id}` },
          text: `${ref}: ${t('entregado', 'delivered', 'livré', 'livre', 'entregue')}`,
        }),
      });
    }
    const s = await this.sellerContact(r.seller_id);
    if (s) {
      const t = tr(s.locale);
      // When the sale's money becomes available: delivery + the longer of the dispute window
      // (Admin → Configuración → Seguridad, default 7 days) and the payout policy hold, shown in the
      // store's time zone. The release job moves it within 30 minutes of that moment.
      const rel = await this.db
        .one<{ release_at: string; timezone: string | null }>(
          `select coalesce(sh.delivered_at, now()) + greatest(
                    make_interval(days => coalesce((select (v.value->>'payoutHoldDays')::int from public.system_setting_values v
                                                     where v.setting_key = 'security.controls' and v.scope_type = 'GLOBAL' and v.status = 'ACTIVE'
                                                       and (v.effective_at is null or v.effective_at <= now()) and (v.expires_at is null or v.expires_at > now())
                                                     order by v.version_number desc limit 1), $2::int)),
                    make_interval(secs => coalesce((select ppd.hold_period_seconds from public.payout_policy_definitions ppd
                                                     where ppd.rule_version_id = public.resolve_payout_policy(sh.seller_id, so.currency_code, now())), 0)::double precision)) as release_at,
                  ssp.timezone
             from public.shipments sh join public.seller_orders so on so.id = sh.seller_order_id
             left join public.seller_store_profiles ssp on ssp.seller_id = sh.seller_id
            where sh.id = $1`,
          [shipmentId, DEFAULT_SECURITY_CONTROLS.payoutHoldDays],
        )
        .catch(() => null);
      const when = (() => {
        if (!rel?.release_at) return null;
        const f = (timeZone: string) => mailDate(new Date(rel.release_at), s.locale, { dateStyle: 'long', timeStyle: 'short', timeZone });
        try { return f(rel.timezone || 'UTC'); } catch { return f('UTC'); }
      })();
      const release = when
        ? t(`Si no hay devoluciones ni disputas, los fondos de esta venta pasan a tu saldo disponible el ${when} y te avisaremos cuando puedas solicitarlos.`,
            `If there are no returns or disputes, the funds from this sale move to your available balance on ${when}, and we will let you know when you can request them.`,
            `S’il n’y a ni retour ni litige, les fonds de cette vente passent sur votre solde disponible le ${when} et nous vous préviendrons quand vous pourrez les demander.`,
            `Si pa gen retou ni diskisyon, lajan vant sa a pase sou balans disponib ou ${when} epi n ap fè w konnen lè w ka mande l.`,
            `Se não houver devoluções nem disputas, o valor desta venda passa para o seu saldo disponível em ${when} e avisaremos quando você puder solicitá-lo.`)
        : t('Los fondos de esta venta pasan a tu saldo disponible según la política de pagos, y te avisaremos cuando puedas solicitarlos.',
            'Funds from this sale move to your available balance according to the payout policy, and we will let you know when you can request them.',
            'Les fonds de cette vente passent sur votre solde disponible selon la politique de versement, et nous vous préviendrons quand vous pourrez les demander.',
            'Lajan vant sa a pase sou balans disponib ou selon règ peman an, epi n ap fè w konnen lè w ka mande l.',
            'O valor desta venda passa para o seu saldo disponível conforme a política de pagamentos, e avisaremos quando você puder solicitá-lo.');
      await this.send({
        template: 'SELLER_ORDER_DELIVERED',
        dedupeKey: `seller-delivered:${shipmentId}`,
        to: s.email,
        userId: s.ownerUserId,
        entityType: 'SHIPMENT',
        entityId: shipmentId,
        message: layout({
          locale: s.locale,
          subject: t(`Pedido ${ref} entregado`, `Order ${ref} delivered`, `Commande ${ref} livrée`, `Kòmand ${ref} livre`, `Pedido ${ref} entregue`),
          preheader: release,
          title: t('Pedido entregado', 'Order delivered', 'Commande livrée', 'Kòmand livre', 'Pedido entregue'),
          body: p(t(`El pedido <b>${ref}</b> fue entregado al cliente.`, `Order <b>${ref}</b> was delivered to the customer.`, `La commande <b>${ref}</b> a été livrée au client.`, `Kòmand <b>${ref}</b> livre bay kliyan an.`, `O pedido <b>${ref}</b> foi entregue ao cliente.`)) + p(esc(release)),
          cta: { label: t('Ver mis finanzas', 'View my finances', 'Voir mes finances', 'Wè finans mwen', 'Ver minhas finanças'), url: `${webUrl()}/vendedor/finanzas` },
          text: `${ref}: ${t('entregado', 'delivered', 'livré', 'livre', 'entregue')}`,
        }),
      });
    }
  }

  // ------------------------------------------------------------------ sellers

  async sellerApplicationReceived(sellerId: string) {
    const s = await this.sellerContact(sellerId);
    if (!s) return;
    const t = tr(s.locale);
    await this.send({
      template: 'SELLER_APPLICATION_RECEIVED',
      dedupeKey: `seller-application:${sellerId}`,
      to: s.email,
      userId: s.ownerUserId,
      entityType: 'SELLER',
      entityId: sellerId,
      message: layout({
        locale: s.locale,
        subject: t(`¡${s.store} ya está activa en ${brand()}!`, `${s.store} is now live on ${brand()}!`, `${s.store} est maintenant en ligne sur ${brand()} !`, `${s.store} an liy sou ${brand()} kounye a!`, `${s.store} já está ativa na ${brand()}!`),
        preheader: t('Ya puedes publicar tus productos.', 'You can start publishing your products.', 'Vous pouvez dès maintenant publier vos produits.', 'Ou ka kòmanse pibliye pwodwi ou yo.', 'Você já pode publicar seus produtos.'),
        title: t('¡Tu tienda está activa!', 'Your store is live!', 'Votre boutique est en ligne !', 'Boutik ou an liy!', 'Sua loja está ativa!'),
        body: p(t(`Hola ${esc(s.name)}, <b>${esc(s.store)}</b> ya está activa. Publica tus productos y aparecerán en el marketplace al instante. Para recibir tus ganancias, agrega una cuenta de cobro: la verificaremos antes de habilitar los retiros.`,
                  `Hi ${esc(s.name)}, <b>${esc(s.store)}</b> is now live. Publish your products and they will appear on the marketplace right away. To receive your earnings, add a payout account: we’ll verify it before enabling withdrawals.`, `Bonjour ${esc(s.name)}, <b>${esc(s.store)}</b> est maintenant en ligne. Publiez vos produits et ils apparaîtront aussitôt sur la marketplace. Pour recevoir vos gains, ajoutez un compte de versement : nous le vérifierons avant d’activer les retraits.`, `Bonjou ${esc(s.name)}, <b>${esc(s.store)}</b> an liy kounye a. Pibliye pwodwi ou yo epi y ap parèt sou maketplas la touswit. Pou resevwa lajan ou, ajoute yon kont peman: n ap verifye l anvan nou aktive retrè yo.`, `Olá ${esc(s.name)}, <b>${esc(s.store)}</b> já está ativa. Publique seus produtos e eles aparecerão no marketplace na hora. Para receber seus ganhos, adicione uma conta de recebimento: vamos verificá-la antes de liberar os saques.`)),
        cta: { label: t('Ir a mi panel', 'Go to my dashboard', 'Aller à mon panneau', 'Ale nan panèl mwen', 'Ir para o meu painel'), url: `${webUrl()}/vendedor/dashboard` },
        text: t(`${s.store} ya está activa en ${brand()}.`, `${s.store} is now live on ${brand()}.`, `${s.store} est maintenant en ligne sur ${brand()}.`, `${s.store} an liy sou ${brand()} kounye a.`, `${s.store} já está ativa na ${brand()}.`),
      }),
    });
  }

  async sellerStatusChanged(sellerId: string, action: 'APPROVE' | 'REJECT' | 'SUSPEND' | 'REACTIVATE', reason?: string) {
    const s = await this.sellerContact(sellerId);
    if (!s) return;
    const t = tr(s.locale);
    const copy = {
      APPROVE: { subject: t(`¡${s.store} fue aprobada!`, `${s.store} has been approved!`, `${s.store} a été approuvée !`, `${s.store} apwouve!`, `${s.store} foi aprovada!`), title: t('¡Tu tienda está activa!', 'Your store is live!', 'Votre boutique est en ligne !', 'Boutik ou an liy!', 'Sua loja está ativa!'),
        body: t('Tu tienda fue aprobada. Tus productos aprobados ya pueden verse en el marketplace.', 'Your store was approved. Your approved products are now visible on the marketplace.', 'Votre boutique a été approuvée. Vos produits approuvés sont désormais visibles sur la marketplace.', 'Boutik ou apwouve. Pwodwi ou ki apwouve yo parèt sou maketplas la kounye a.', 'Sua loja foi aprovada. Seus produtos aprovados já podem ser vistos no marketplace.'), cta: t('Ir a mi panel', 'Go to my dashboard', 'Aller à mon panneau', 'Ale nan panèl mwen', 'Ir para o meu painel') },
      REJECT: { subject: t(`Solicitud de ${s.store} no aprobada`, `${s.store}’s application was not approved`, `La demande de ${s.store} n’a pas été approuvée`, `Demann ${s.store} pa apwouve`, `Solicitação de ${s.store} não aprovada`), title: t('Solicitud no aprobada', 'Application not approved', 'Demande non approuvée', 'Demann pa apwouve', 'Solicitação não aprovada'),
        body: t('Revisamos tu solicitud y no pudimos aprobarla en este momento.', 'We reviewed your application and couldn’t approve it at this time.', 'Nous avons examiné votre demande et ne pouvons pas l’approuver pour le moment.', 'Nou revize demann ou epi nou pa ka apwouve l kounye a.', 'Analisamos sua solicitação e não pudemos aprová-la neste momento.'), cta: t('Revisar mi información', 'Review my information', 'Vérifier mes informations', 'Revize enfòmasyon mwen', 'Revisar minhas informações') },
      SUSPEND: { subject: t(`${s.store} fue suspendida`, `${s.store} has been suspended`, `${s.store} a été suspendue`, `${s.store} sispann`, `${s.store} foi suspensa`), title: t('Tienda suspendida', 'Store suspended', 'Boutique suspendue', 'Boutik sispann', 'Loja suspensa'),
        body: t('Tu tienda fue suspendida y tus productos dejaron de mostrarse temporalmente.', 'Your store was suspended and your products are temporarily hidden.', 'Votre boutique a été suspendue et vos produits sont temporairement masqués.', 'Boutik ou sispann epi pwodwi ou yo kache pou kounye a.', 'Sua loja foi suspensa e seus produtos deixaram de ser exibidos temporariamente.'), cta: t('Contactar soporte', 'Contact support', 'Contacter le support', 'Kontakte sipò', 'Falar com o suporte') },
      REACTIVATE: { subject: t(`${s.store} fue reactivada`, `${s.store} has been reactivated`, `${s.store} a été réactivée`, `${s.store} reaktive`, `${s.store} foi reativada`), title: t('Tienda reactivada', 'Store reactivated', 'Boutique réactivée', 'Boutik reaktive', 'Loja reativada'),
        body: t('Tu tienda fue reactivada. Ya puedes volver a publicar tus productos.', 'Your store was reactivated. You can publish your products again.', 'Votre boutique a été réactivée. Vous pouvez de nouveau publier vos produits.', 'Boutik ou reaktive. Ou ka pibliye pwodwi ou yo ankò.', 'Sua loja foi reativada. Você já pode voltar a publicar seus produtos.'), cta: t('Ir a mi panel', 'Go to my dashboard', 'Aller à mon panneau', 'Ale nan panèl mwen', 'Ir para o meu painel') },
    }[action];
    await this.send({
      template: `SELLER_${action}`,
      dedupeKey: `seller-status:${sellerId}:${action}:${randomUUID()}`,
      to: s.email,
      userId: s.ownerUserId,
      entityType: 'SELLER',
      entityId: sellerId,
      message: layout({
        locale: s.locale,
        subject: copy.subject,
        preheader: copy.body,
        title: copy.title,
        body: p(`${t('Hola', 'Hi', 'Bonjour', 'Bonjou', 'Olá')} ${esc(s.name)}, ${esc(copy.body.charAt(0).toLowerCase() + copy.body.slice(1))}`) + (reason?.trim() ? p(`<b>${t('Motivo', 'Reason', 'Motif', 'Rezon', 'Motivo')}:</b> ${esc(reason.trim())}`) : ''),
        cta: { label: copy.cta, url: action === 'SUSPEND' ? `${webUrl()}/ayuda/reportar` : `${webUrl()}/vendedor/dashboard` },
        text: `${copy.body}${reason?.trim() ? `\n${t('Motivo', 'Reason', 'Motif', 'Rezon', 'Motivo')}: ${reason.trim()}` : ''}`,
      }),
    });
  }

  /** «Identidad verificada» request decided by an administrator. */
  async identityVerificationDecided(sellerId: string, approved: boolean, reason?: string | null, note?: string | null) {
    const s = await this.sellerContact(sellerId);
    if (!s) return;
    const t = tr(s.locale);
    const reasons: Record<string, string> = {
      ILLEGIBLE: t('El documento no se puede leer bien.', 'The document can’t be read clearly.', 'Le document n’est pas lisible.', 'Dokiman an pa ka li byen.', 'O documento não está legível.'),
      EXPIRED: t('El documento está vencido.', 'The document has expired.', 'Le document est expiré.', 'Dokiman an ekspire.', 'O documento está vencido.'),
      MISMATCH: t('Los datos del documento no coinciden con los de la tienda.', 'The document’s details don’t match the store’s.', 'Les informations du document ne correspondent pas à celles de la boutique.', 'Enfòmasyon dokiman an pa koresponn ak pa boutik la.', 'Os dados do documento não correspondem aos da loja.'),
      INCOMPLETE: t('Falta una parte del documento (por ejemplo, el reverso).', 'Part of the document is missing (for example, the back).', 'Une partie du document manque (par exemple, le verso).', 'Gen yon pati dokiman an ki manke (pa egzanp, do a).', 'Falta uma parte do documento (por exemplo, o verso).'),
      OTHER: t('Otro motivo.', 'Another reason.', 'Autre motif.', 'Lòt rezon.', 'Outro motivo.'),
    };
    const subject = approved
      ? t(`${s.store}: identidad verificada`, `${s.store}: identity verified`, `${s.store} : identité vérifiée`, `${s.store}: idantite verifye`, `${s.store}: identidade verificada`)
      : t(`${s.store}: no pudimos verificar tu identidad`, `${s.store}: we couldn’t verify your identity`, `${s.store} : nous n’avons pas pu vérifier votre identité`, `${s.store}: nou pa t ka verifye idantite w`, `${s.store}: não conseguimos verificar sua identidade`);
    const body = approved
      ? t('Revisamos tus documentos y tu tienda ya muestra la insignia «Identidad verificada».', 'We reviewed your documents and your store now shows the “Identity verified” badge.', 'Nous avons examiné vos documents et votre boutique affiche désormais le badge « Identité vérifiée ».', 'Nou revize dokiman w yo epi boutik ou montre badj «Idantite verifye» a kounye a.', 'Analisamos seus documentos e sua loja já exibe o selo «Identidade verificada».')
      : t('Revisamos tus documentos y no pudimos verificar tu identidad. Puedes enviar una nueva solicitud desde Configuración.', 'We reviewed your documents and couldn’t verify your identity. You can send a new request from Settings.', 'Nous avons examiné vos documents et n’avons pas pu vérifier votre identité. Vous pouvez envoyer une nouvelle demande depuis Paramètres.', 'Nou revize dokiman w yo epi nou pa t ka verifye idantite w. Ou ka voye yon nouvo demann nan Paramèt.', 'Analisamos seus documentos e não conseguimos verificar sua identidade. Você pode enviar uma nova solicitação em Configurações.');
    const why = !approved && reason ? `${reasons[reason] ?? ''}${note?.trim() ? ` ${note.trim()}` : ''}`.trim() : '';
    await this.send({
      template: approved ? 'SELLER_IDENTITY_VERIFIED' : 'SELLER_IDENTITY_REJECTED',
      dedupeKey: `seller-identity:${sellerId}:${randomUUID()}`,
      to: s.email,
      userId: s.ownerUserId,
      entityType: 'SELLER',
      entityId: sellerId,
      message: layout({
        locale: s.locale,
        subject,
        preheader: body,
        title: approved ? t('Identidad verificada', 'Identity verified', 'Identité vérifiée', 'Idantite verifye', 'Identidade verificada') : t('Identidad no verificada', 'Identity not verified', 'Identité non vérifiée', 'Idantite pa verifye', 'Identidade não verificada'),
        body: p(`${t('Hola', 'Hi', 'Bonjour', 'Bonjou', 'Olá')} ${esc(s.name)}, ${esc(body.charAt(0).toLowerCase() + body.slice(1))}`) + (why ? p(`<b>${t('Motivo', 'Reason', 'Motif', 'Rezon', 'Motivo')}:</b> ${esc(why)}`) : ''),
        cta: { label: t('Ir a Configuración', 'Go to Settings', 'Aller aux Paramètres', 'Ale nan Paramèt', 'Ir para Configurações'), url: `${webUrl()}/vendedor/configuracion` },
        text: `${body}${why ? `\n${t('Motivo', 'Reason', 'Motif', 'Rezon', 'Motivo')}: ${why}` : ''}`,
      }),
    });
  }

  /** Mi cuenta → Hub: application received, sent back for corrections, approved or rejected. */
  async hubApplicationEvent(applicationId: string, event: 'RECEIVED' | 'CHANGES' | 'APPROVED' | 'REJECTED') {
    const a = await this.db.one(
      `select a.user_id, a.point_name, a.submissions, a.decision_reason, a.decision_note, h.public_number, h.currency_code, h.max_package_value::text as pkg, h.max_held_value::text as held
         from public.nx_hub_applications a left join public.nx_hubs h on h.application_id = a.id where a.id = $1`,
      [applicationId],
    );
    const u = a && (await this.userContact(a.user_id));
    if (!u) return;
    const t = tr(u.locale);
    const point: string = a.point_name;
    const reasons: Record<string, string> = {
      PHOTOS: t('Las fotos del local no se ven bien o faltan.', 'The photos of the premises are unclear or missing.', 'Les photos du local sont peu lisibles ou manquantes.', 'Foto lokal la pa klè oswa yo manke.', 'As fotos do local não estão nítidas ou faltam.'),
      DOCUMENT: t('El documento de identidad no se lee bien, está vencido o falta una parte.', 'The ID document can’t be read clearly, has expired or part of it is missing.', 'La pièce d’identité est illisible, expirée ou incomplète.', 'Pyès idantite a pa li byen, li ekspire oswa gen yon pati ki manke.', 'O documento de identidade não está legível, está vencido ou falta uma parte.'),
      ADDRESS: t('La dirección está incompleta o no pudimos ubicarla.', 'The address is incomplete or we couldn’t find it.', 'L’adresse est incomplète ou nous n’avons pas pu la localiser.', 'Adrès la pa konplè oswa nou pa t ka jwenn li.', 'O endereço está incompleto ou não conseguimos localizá-lo.'),
      CONTACT: t('No pudimos hablar contigo en el teléfono que indicaste.', 'We couldn’t reach you at the phone number you gave.', 'Nous n’avons pas pu vous joindre au numéro indiqué.', 'Nou pa t ka jwenn ou nan nimewo telefòn ou te bay la.', 'Não conseguimos falar com você no telefone informado.'),
      HOURS_CAPACITY: t('Hay que corregir el horario o la capacidad.', 'The opening hours or the capacity need to be corrected.', 'Les horaires ou la capacité doivent être corrigés.', 'Orè a oswa kapasite a bezwen korije.', 'É preciso corrigir o horário ou a capacidade.'),
      UNVERIFIED: t('No pudimos confirmar la información del punto.', 'We couldn’t confirm the information about the point.', 'Nous n’avons pas pu confirmer les informations du point.', 'Nou pa t ka konfime enfòmasyon pwen an.', 'Não conseguimos confirmar as informações do ponto.'),
      MISMATCH: t('Los datos de la solicitud no coinciden con lo que comprobamos.', 'The details in the application don’t match what we checked.', 'Les données de la demande ne correspondent pas à nos vérifications.', 'Done ki nan demann lan pa koresponn ak sa nou verifye.', 'Os dados da solicitação não correspondem ao que verificamos.'),
      REQUIREMENTS: t('El local no reúne lo necesario para guardar paquetes.', 'The premises don’t meet what is needed to store packages.', 'Le local ne réunit pas les conditions nécessaires pour garder des colis.', 'Lokal la pa gen sa ki nesesè pou konsève pakè.', 'O local não reúne o necessário para guardar pacotes.'),
      AREA_COVERED: t('Ya tenemos suficientes Hubs en esa zona.', 'We already have enough Hubs in that area.', 'Nous avons déjà assez de Hubs dans cette zone.', 'Nou deja gen ase Hub nan zòn sa a.', 'Já temos Hubs suficientes nessa região.'),
      OTHER: '',
    };
    const [subject, title, line, cta] = {
      RECEIVED: [
        t(`Recibimos tu solicitud de Hub: ${point}`, `We received your Hub application: ${point}`, `Nous avons reçu votre demande de Hub : ${point}`, `Nou resevwa demann Hub ou a: ${point}`, `Recebemos sua solicitação de Hub: ${point}`),
        t('Recibimos tu solicitud de Hub', 'We received your Hub application', 'Nous avons reçu votre demande de Hub', 'Nou resevwa demann Hub ou a', 'Recebemos sua solicitação de Hub'),
        t('Nuestro equipo comprobará los datos y puede llamarte al teléfono que indicaste. Te avisaremos cuando haya una decisión.', 'Our team will check the details and may call you at the phone number you gave. We’ll let you know when there is a decision.', 'Notre équipe vérifiera les informations et pourra vous appeler au numéro indiqué. Nous vous préviendrons dès qu’une décision sera prise.', 'Ekip nou an ap verifye enfòmasyon yo epi li ka rele w nan nimewo ou te bay la. N ap fè w konnen lè gen yon desizyon.', 'Nossa equipe vai conferir os dados e pode ligar para o telefone informado. Avisaremos quando houver uma decisão.'),
        t('Ver mi solicitud', 'View my application', 'Voir ma demande', 'Wè demann mwen', 'Ver minha solicitação'),
      ],
      CHANGES: [
        t(`Corrige tu solicitud de Hub: ${point}`, `Correct your Hub application: ${point}`, `Corrigez votre demande de Hub : ${point}`, `Korije demann Hub ou a: ${point}`, `Corrija sua solicitação de Hub: ${point}`),
        t('Tu solicitud de Hub necesita una corrección', 'Your Hub application needs a correction', 'Votre demande de Hub doit être corrigée', 'Demann Hub ou a bezwen yon koreksyon', 'Sua solicitação de Hub precisa de uma correção'),
        t('Revisa lo que te pedimos y vuelve a enviarla desde Mi cuenta. No tienes que empezar de nuevo.', 'Check what we ask for and send it again from My account. You don’t have to start over.', 'Vérifiez ce que nous demandons et renvoyez-la depuis Mon compte. Vous n’avez pas à recommencer.', 'Gade sa nou mande a epi voye l ankò nan Kont mwen. Ou pa bezwen rekòmanse.', 'Veja o que pedimos e envie de novo em Minha conta. Não é preciso começar do zero.'),
        t('Corregir mi solicitud', 'Correct my application', 'Corriger ma demande', 'Korije demann mwen', 'Corrigir minha solicitação'),
      ],
      APPROVED: [
        t(`${point} fue aprobado como Hub`, `${point} was approved as a Hub`, `${point} a été approuvé comme Hub`, `${point} apwouve kòm Hub`, `${point} foi aprovado como Hub`),
        t('Tu Hub fue aprobado', 'Your Hub was approved', 'Votre Hub a été approuvé', 'Hub ou a apwouve', 'Seu Hub foi aprovado'),
        t('Todavía no recibirás paquetes: te avisaremos cuando empiece la operación en tu zona.', 'You won’t receive packages yet: we’ll let you know when the service starts in your area.', 'Vous ne recevrez pas encore de colis : nous vous préviendrons quand le service démarrera dans votre zone.', 'Ou poko ap resevwa pakè: n ap fè w konnen lè sèvis la kòmanse nan zòn ou an.', 'Você ainda não receberá pacotes: avisaremos quando a operação começar na sua região.'),
        t('Ver mi Hub', 'View my Hub', 'Voir mon Hub', 'Wè Hub mwen', 'Ver meu Hub'),
      ],
      REJECTED: [
        t(`Solicitud de Hub no aprobada: ${point}`, `Hub application not approved: ${point}`, `Demande de Hub non approuvée : ${point}`, `Demann Hub pa apwouve: ${point}`, `Solicitação de Hub não aprovada: ${point}`),
        t('Tu solicitud de Hub no fue aprobada', 'Your Hub application was not approved', 'Votre demande de Hub n’a pas été approuvée', 'Demann Hub ou a pa apwouve', 'Sua solicitação de Hub não foi aprovada'),
        t('Revisamos tu solicitud y no podemos aprobarla en este momento.', 'We reviewed your application and can’t approve it at this time.', 'Nous avons examiné votre demande et ne pouvons pas l’approuver pour le moment.', 'Nou revize demann ou an epi nou pa ka apwouve l kounye a.', 'Analisamos sua solicitação e não podemos aprová-la neste momento.'),
        t('Ver mi solicitud', 'View my application', 'Voir ma demande', 'Wè demann mwen', 'Ver minha solicitação'),
      ],
    }[event];
    const why = event === 'CHANGES' || event === 'REJECTED' ? [reasons[a.decision_reason] ?? '', a.decision_note?.trim() ?? ''].filter(Boolean).join(' ') : '';
    const m = (v: string) => money(Number(v), a.currency_code, u.locale);
    const limits: Array<[string, string]> = event === 'APPROVED' && a.pkg
      ? [
          [t('Hub', 'Hub', 'Hub', 'Hub', 'Hub'), `HUB-${a.public_number}`],
          [t('Valor máximo por paquete', 'Maximum value per package', 'Valeur maximale par colis', 'Valè maksimòm pa pakè', 'Valor máximo por pacote'), m(a.pkg)],
          [t('Valor máximo guardado a la vez', 'Maximum value held at once', 'Valeur maximale gardée en même temps', 'Valè maksimòm ou ka kenbe an menm tan', 'Valor máximo guardado ao mesmo tempo'), m(a.held)],
        ]
      : [];
    await this.send({
      template: `HUB_APPLICATION_${event}`,
      dedupeKey: `hub-application:${applicationId}:${a.submissions}:${event}`,
      to: u.email,
      userId: a.user_id,
      entityType: 'HUB_APPLICATION',
      entityId: applicationId,
      message: layout({
        locale: u.locale,
        subject,
        preheader: line,
        title,
        body: p(`${t('Hola', 'Hi', 'Bonjour', 'Bonjou', 'Olá')} ${esc(u.name)}, ${esc(line.charAt(0).toLowerCase() + line.slice(1))}`) + (limits.length ? rows(limits) : '') + (why ? p(`<b>${t('Motivo', 'Reason', 'Motif', 'Rezon', 'Motivo')}:</b> ${esc(why)}`) : ''),
        cta: { label: cta, url: `${webUrl()}/cuenta/hub` },
        text: `${line}${limits.length ? `\n${limits.map(([k, v]) => `${k}: ${v}`).join('\n')}` : ''}${why ? `\n${t('Motivo', 'Reason', 'Motif', 'Rezon', 'Motivo')}: ${why}` : ''}`,
      }),
    });
  }

  /** A Hub was suspended, reactivated or closed by an administrator. */
  async hubStatusChanged(hubId: string, status: 'ACTIVE' | 'SUSPENDED' | 'CLOSED') {
    const h = await this.db.one(`select user_id, name, status_reason from public.nx_hubs where id = $1`, [hubId]);
    const u = h && (await this.userContact(h.user_id));
    if (!u) return;
    const t = tr(u.locale);
    const [title, line] = {
      ACTIVE: [t('Tu Hub fue reactivado', 'Your Hub was reactivated', 'Votre Hub a été réactivé', 'Hub ou a reaktive', 'Seu Hub foi reativado'),
        t('Tu Hub vuelve a estar activo.', 'Your Hub is active again.', 'Votre Hub est de nouveau actif.', 'Hub ou a aktif ankò.', 'Seu Hub está ativo novamente.')],
      SUSPENDED: [t('Tu Hub fue suspendido', 'Your Hub was suspended', 'Votre Hub a été suspendu', 'Hub ou a sispann', 'Seu Hub foi suspenso'),
        t('Mientras esté suspendido no se le asignarán paquetes.', 'While it is suspended, no packages will be assigned to it.', 'Tant qu’il est suspendu, aucun colis ne lui sera attribué.', 'Pandan li sispann, yo pap ba li okenn pakè.', 'Enquanto estiver suspenso, nenhum pacote será atribuído a ele.')],
      CLOSED: [t('Tu Hub fue cerrado', 'Your Hub was closed', 'Votre Hub a été fermé', 'Hub ou a fèmen', 'Seu Hub foi encerrado'),
        t('Tu punto ya no forma parte de la red de Hubs.', 'Your point is no longer part of the Hub network.', 'Votre point ne fait plus partie du réseau de Hubs.', 'Pwen ou an pa fè pati rezo Hub yo ankò.', 'Seu ponto não faz mais parte da rede de Hubs.')],
    }[status];
    const why = status === 'ACTIVE' ? '' : h.status_reason?.trim() ?? '';
    await this.send({
      template: `HUB_${status}`,
      dedupeKey: `hub-status:${hubId}:${status}:${randomUUID()}`,
      to: u.email,
      userId: h.user_id,
      entityType: 'HUB',
      entityId: hubId,
      message: layout({
        locale: u.locale,
        subject: `${title}: ${h.name}`,
        preheader: line,
        title,
        body: p(`${t('Hola', 'Hi', 'Bonjour', 'Bonjou', 'Olá')} ${esc(u.name)}, ${esc(line.charAt(0).toLowerCase() + line.slice(1))}`) + (why ? p(`<b>${t('Motivo', 'Reason', 'Motif', 'Rezon', 'Motivo')}:</b> ${esc(why)}`) : ''),
        cta: { label: t('Ver mi Hub', 'View my Hub', 'Voir mon Hub', 'Wè Hub mwen', 'Ver meu Hub'), url: `${webUrl()}/cuenta/hub` },
        text: `${line}${why ? `\n${t('Motivo', 'Reason', 'Motif', 'Rezon', 'Motivo')}: ${why}` : ''}`,
      }),
    });
  }

  /** Weekly hours in one line per group of days, e.g. «lunes a viernes 09:00–18:00». */
  private hubHours(hours: HubSnapshot['hours'], l: Locale) {
    const name = (d: number) => mailDate(new Date(Date.UTC(2026, 0, 4 + d)), l, { weekday: 'short', timeZone: 'UTC' });
    return [1, 2, 3, 4, 5, 6, 0]
      .map((d) => ({ d, text: hours.filter((h) => h.day === d).map((h) => `${h.open}–${h.close}`).join(', ') }))
      .filter((x) => x.text)
      .map((x) => `${name(x.d)} ${x.text}`)
      .join(' · ');
  }

  private hubPackage(packageId: string) {
    return this.db.one(
      `select k.id, k.order_id, k.seller_order_id, k.seller_id, k.status, k.box_code, k.pickup_code, k.return_code, k.pickup_deadline, k.condition, k.condition_note, k.hub_snapshot,
              h.phone, h.hours, o.public_number, o.customer_id, coalesce(ssp.display_name, s.slug) as store
         from public.nx_hub_packages k join public.nx_hubs h on h.id = k.hub_id join public.orders o on o.id = k.order_id
         join public.sellers s on s.id = k.seller_id left join public.seller_store_profiles ssp on ssp.seller_id = s.id where k.id = $1`,
      [packageId],
    );
  }

  /**
   * Package at a pickup point («Hub»), for the buyer: it arrived (with the code to collect it), a new code, a
   * reminder, the code was locked, nobody collected it in time, or it was lost. The code is only in the body:
   * never in the subject, the preview or the bell notice, which show on a locked phone.
   */
  async hubPackageBuyer(packageId: string, event: 'READY' | 'NEW_CODE' | 'REMINDER' | 'LOCKED' | 'EXPIRED' | 'LOST', occurrence = '', feeKept = false) {
    const k = await this.hubPackage(packageId);
    const u = k && (await this.userContact(k.customer_id));
    if (!u) return;
    const l = u.locale;
    const t = tr(l);
    const place = k.hub_snapshot as HubSnapshot;
    const ref = orderRef(k.public_number);
    const until = (x: Locale) => (k.pickup_deadline ? mailDate(new Date(k.pickup_deadline), x, { weekday: 'long', day: 'numeric', month: 'long', timeZone: HUB_TIMEZONE[place.countryCode] ?? 'UTC' }) : '');
    const withCode = ['READY', 'NEW_CODE', 'REMINDER'].includes(event);
    if (withCode && !k.pickup_code) return;
    const [title, line] = {
      READY: [
        t('Tu paquete está listo para retirar', 'Your package is ready to collect', 'Votre colis est prêt à être retiré', 'Pakè ou a pare pou w pran l', 'Seu pacote está pronto para retirada'),
        t(`Tu paquete de ${k.store} (pedido ${ref}) llegó al Hub ${place.name}. Tienes hasta el ${until('es')} para retirarlo.`, `Your package from ${k.store} (order ${ref}) arrived at the Hub ${place.name}. You have until ${until('en')} to collect it.`, `Votre colis de ${k.store} (commande ${ref}) est arrivé au Hub ${place.name}. Vous avez jusqu’au ${until('fr')} pour le retirer.`, `Pakè ou a soti nan ${k.store} (kòmand ${ref}) rive nan Hub ${place.name}. Ou gen jiska ${until('ht')} pou w pran l.`, `Seu pacote de ${k.store} (pedido ${ref}) chegou ao Hub ${place.name}. Você tem até ${until('pt')} para retirá-lo.`),
      ],
      NEW_CODE: [
        t('Tienes un código nuevo para retirar tu paquete', 'You have a new code to collect your package', 'Vous avez un nouveau code pour retirer votre colis', 'Ou gen yon nouvo kòd pou w pran pakè ou a', 'Você tem um novo código para retirar seu pacote'),
        t(`El código anterior del pedido ${ref} ya no sirve. Usa el nuevo hasta el ${until('es')}.`, `The previous code for order ${ref} no longer works. Use the new one until ${until('en')}.`, `L’ancien code de la commande ${ref} n’est plus valable. Utilisez le nouveau jusqu’au ${until('fr')}.`, `Ansyen kòd kòmand ${ref} pa bon ankò. Sèvi ak nouvo a jiska ${until('ht')}.`, `O código anterior do pedido ${ref} não vale mais. Use o novo até ${until('pt')}.`),
      ],
      REMINDER: [
        t('Tu paquete te espera en el Hub', 'Your package is waiting at the Hub', 'Votre colis vous attend au Hub', 'Pakè ou a ap tann ou nan Hub la', 'Seu pacote espera por você no Hub'),
        t(`Retira el paquete del pedido ${ref} antes del ${until('es')}. Después volverá a la tienda.`, `Collect the package for order ${ref} by ${until('en')}. After that it goes back to the store.`, `Retirez le colis de la commande ${ref} avant le ${until('fr')}. Ensuite, il retournera à la boutique.`, `Pran pakè kòmand ${ref} la anvan ${until('ht')}. Apre sa, l ap tounen nan boutik la.`, `Retire o pacote do pedido ${ref} até ${until('pt')}. Depois disso ele volta para a loja.`),
      ],
      LOCKED: [
        t('Bloqueamos el código de tu paquete', 'We locked the code of your package', 'Nous avons bloqué le code de votre colis', 'Nou bloke kòd pakè ou a', 'Bloqueamos o código do seu pacote'),
        t(`En el Hub ${place.name} escribieron varias veces un código incorrecto para el pedido ${ref}. Tu paquete sigue ahí; nuestro equipo lo revisará y te enviará un código nuevo.`, `At the Hub ${place.name}, a wrong code was entered several times for order ${ref}. Your package is still there; our team will check it and send you a new code.`, `Au Hub ${place.name}, un code incorrect a été saisi plusieurs fois pour la commande ${ref}. Votre colis y est toujours ; notre équipe vérifiera et vous enverra un nouveau code.`, `Nan Hub ${place.name}, yo mete yon move kòd plizyè fwa pou kòmand ${ref}. Pakè ou a toujou la; ekip nou an ap verifye epi voye yon nouvo kòd ba ou.`, `No Hub ${place.name} digitaram várias vezes um código errado para o pedido ${ref}. Seu pacote continua lá; nossa equipe vai verificar e enviar um novo código.`),
      ],
      EXPIRED: [
        t('No retiraste tu paquete a tiempo', 'Your package was not collected in time', 'Votre colis n’a pas été retiré à temps', 'Ou pa t pran pakè ou a atan', 'Seu pacote não foi retirado a tempo'),
        t(`El plazo para retirar el pedido ${ref} en el Hub ${place.name} terminó y el paquete volverá a ${k.store}. Cuando la tienda lo tenga, te devolveremos el dinero.`, `The time to collect order ${ref} at the Hub ${place.name} is over and the package will go back to ${k.store}. Once the store has it, we will refund you.`, `Le délai pour retirer la commande ${ref} au Hub ${place.name} est terminé et le colis retournera à ${k.store}. Dès que la boutique l’aura, nous vous rembourserons.`, `Tan pou w pran kòmand ${ref} nan Hub ${place.name} fini epi pakè a ap tounen nan ${k.store}. Lè boutik la genyen l, n ap ranbouse w.`, `O prazo para retirar o pedido ${ref} no Hub ${place.name} terminou e o pacote voltará para ${k.store}. Quando a loja estiver com ele, devolveremos o seu dinheiro.`)
          + (feeKept ? ` ${t('La tarifa del Hub no se devuelve, como viste al comprar.', 'The Hub fee is not refunded, as shown when you bought it.', 'Les frais du Hub ne sont pas remboursés, comme indiqué lors de l’achat.', 'Frè Hub la pa ranbouse, jan w te wè l lè w t ap achte a.', 'A tarifa do Hub não é devolvida, como você viu na compra.')}` : ''),
      ],
      LOST: [
        t('Hay un problema con tu paquete', 'There is a problem with your package', 'Il y a un problème avec votre colis', 'Gen yon pwoblèm ak pakè ou a', 'Há um problema com seu pacote'),
        t(`No encontramos el paquete del pedido ${ref}. Te devolveremos todo lo que pagaste por él y te avisaremos cuando salga el reembolso.`, `We can’t find the package for order ${ref}. We will refund everything you paid for it and let you know when the refund is issued.`, `Nous ne trouvons pas le colis de la commande ${ref}. Nous vous rembourserons tout ce que vous avez payé pour celui-ci et nous vous préviendrons lorsque le remboursement sera effectué.`, `Nou pa jwenn pakè kòmand ${ref} la. N ap ranbouse w tout sa ou te peye pou li epi n ap fè w konnen lè ranbousman an fèt.`, `Não encontramos o pacote do pedido ${ref}. Devolveremos tudo o que você pagou por ele e avisaremos quando o reembolso for emitido.`),
      ],
    }[event];
    const advice = t('Muestra este código en el Hub solo cuando tengas la caja delante: con él confirmas que la recibiste. No lo envíes a nadie más que a quien vaya a retirarla por ti.', 'Show this code at the Hub only when the box is in front of you: it confirms that you received it. Don’t send it to anyone except the person collecting it for you.', 'Montrez ce code au Hub uniquement lorsque le colis est devant vous : il confirme que vous l’avez reçu. Ne l’envoyez à personne d’autre que celle qui le retire pour vous.', 'Montre kòd sa a nan Hub la sèlman lè bwat la devan w: li konfime ou resevwa l. Pa voye l bay pèsonn, eksepte moun ki pral pran l pou ou a.', 'Mostre este código no Hub somente quando a caixa estiver na sua frente: ele confirma que você a recebeu. Não o envie a ninguém além de quem vai retirá-la por você.');
    const address = [place.addressLine, place.sector, place.city].filter(Boolean).join(', ');
    const damaged = withCode && k.condition === 'DAMAGED'
      ? t('El Hub anotó que la caja llegó con daños: revísala antes de dar el código.', 'The Hub noted that the box arrived damaged: check it before giving the code.', 'Le Hub a noté que le colis est arrivé endommagé : vérifiez-le avant de donner le code.', 'Hub la note bwat la rive domaje: verifye l anvan ou bay kòd la.', 'O Hub anotou que a caixa chegou danificada: confira antes de dar o código.')
      : '';
    await this.send({
      template: `ORDER_HUB_${event}`,
      dedupeKey: `hub-package:${packageId}:${event}${occurrence ? `:${occurrence}` : ''}`,
      to: u.email, userId: k.customer_id, entityType: 'ORDER', entityId: k.order_id,
      message: layout({
        locale: l, subject: `${title} (${ref})`, preheader: line, title,
        body:
          p(`${t('Hola', 'Hi', 'Bonjour', 'Bonjou', 'Olá')} ${esc(u.name)}. ${esc(line)}`) +
          (withCode
            ? `<p style="margin:14px 0;padding:14px;border-radius:12px;background:#eef5ff;text-align:center;font-size:30px;font-weight:800;letter-spacing:8px">${esc(k.pickup_code)}</p>` +
              p(esc(advice)) + (damaged ? p(`<b>${esc(damaged)}</b>`) : '') +
              rows([
                [t('Hub', 'Hub', 'Hub', 'Hub', 'Hub'), esc(place.name)],
                [t('Dirección', 'Address', 'Adresse', 'Adrès', 'Endereço'), esc(address)],
                ...(place.reference ? [[t('Referencia', 'Directions', 'Repère', 'Referans', 'Referência'), esc(place.reference)] as [string, string]] : []),
                [t('Teléfono', 'Phone', 'Téléphone', 'Telefòn', 'Telefone'), esc(k.phone)],
                [t('Horario', 'Opening hours', 'Horaires', 'Orè', 'Horário'), esc(this.hubHours(k.hours, l))],
                [t('Código de la caja', 'Box code', 'Code du colis', 'Kòd bwat la', 'Código da caixa'), esc(boxCodeText(k.box_code))],
              ])
            : ''),
        cta: { label: t('Ver mi pedido', 'View my order', 'Voir ma commande', 'Wè kòmand mwen', 'Ver meu pedido'), url: `${webUrl()}/cuenta/pedidos/${k.order_id}` },
        text: [line, withCode ? `${t('Código', 'Code', 'Code', 'Kòd', 'Código')}: ${k.pickup_code}` : '', withCode ? advice : '', damaged, withCode ? `${place.name}, ${address}, ${k.phone}` : ''].filter(Boolean).join('\n'),
      }),
    });
  }

  /** The store has to act on a package at a Hub: nobody collected it (with the code to take it back), or it was lost. */
  async hubPackageSeller(packageId: string, event: 'EXPIRED' | 'LOST', occurrence = '') {
    const k = await this.hubPackage(packageId);
    const s = k && (await this.sellerContact(k.seller_id));
    if (!s || (event === 'EXPIRED' && !k.return_code)) return;
    const l = s.locale;
    const t = tr(l);
    const place = k.hub_snapshot as HubSnapshot;
    const ref = orderRef(k.public_number);
    const [title, line] = {
      EXPIRED: [
        t('Recoge un paquete que no fue retirado', 'Pick up a package that was not collected', 'Récupérez un colis non retiré', 'Al chèche yon pakè moun pa t pran', 'Busque um pacote que não foi retirado'),
        t(`El comprador del pedido ${ref} no retiró su paquete a tiempo. Está en el Hub ${place.name}: pasa a buscarlo y muestra tu código.`, `The buyer of order ${ref} did not collect the package in time. It is at the Hub ${place.name}: go and get it, and show your code.`, `L’acheteur de la commande ${ref} n’a pas retiré son colis à temps. Il est au Hub ${place.name} : passez le chercher et montrez votre code.`, `Achtè kòmand ${ref} la pa t pran pakè li a atan. Li nan Hub ${place.name}: pase chèche l epi montre kòd ou a.`, `O comprador do pedido ${ref} não retirou o pacote a tempo. Ele está no Hub ${place.name}: passe para buscá-lo e mostre seu código.`),
      ],
      LOST: [
        t('Un paquete tuyo se perdió', 'One of your packages was lost', 'Un de vos colis a été perdu', 'Youn nan pakè ou yo pèdi', 'Um pacote seu foi perdido'),
        t(`No encontramos el paquete del pedido ${ref} (Hub ${place.name}). Le devolveremos el dinero al comprador y te avisaremos cómo queda tu venta.`, `We can’t find the package for order ${ref} (Hub ${place.name}). We will refund the buyer and let you know how your sale is settled.`, `Nous ne trouvons pas le colis de la commande ${ref} (Hub ${place.name}). Nous rembourserons l’acheteur et vous dirons comment votre vente est réglée.`, `Nou pa jwenn pakè kòmand ${ref} la (Hub ${place.name}). N ap ranbouse achtè a epi n ap fè w konnen kijan vant ou a regle.`, `Não encontramos o pacote do pedido ${ref} (Hub ${place.name}). Devolveremos o dinheiro ao comprador e avisaremos como fica a sua venda.`),
      ],
    }[event];
    const address = [place.addressLine, place.sector, place.city].filter(Boolean).join(', ');
    await this.send({
      template: `ORDER_HUB_SELLER_${event}`,
      dedupeKey: `hub-package-seller:${packageId}:${event}${occurrence ? `:${occurrence}` : ''}`,
      to: s.email, userId: s.ownerUserId, entityType: 'ORDER', entityId: k.order_id,
      message: layout({
        locale: l, subject: `${title} (${ref})`, preheader: line, title,
        body:
          p(`${t('Hola', 'Hi', 'Bonjour', 'Bonjou', 'Olá')} ${esc(s.name)}. ${esc(line)}`) +
          (event === 'EXPIRED'
            ? rows([
                [t('Tu código de devolución', 'Your return code', 'Votre code de retour', 'Kòd retou ou a', 'Seu código de devolução'), `<b>${esc(k.return_code)}</b>`],
                [t('Código de la caja', 'Box code', 'Code du colis', 'Kòd bwat la', 'Código da caixa'), esc(boxCodeText(k.box_code))],
                [t('Dirección', 'Address', 'Adresse', 'Adrès', 'Endereço'), esc(address)],
                [t('Teléfono', 'Phone', 'Téléphone', 'Telefòn', 'Telefone'), esc(k.phone)],
                [t('Horario', 'Opening hours', 'Horaires', 'Orè', 'Horário'), esc(this.hubHours(k.hours, l))],
              ])
            : ''),
        cta: { label: t('Ver el pedido', 'View the order', 'Voir la commande', 'Wè kòmand lan', 'Ver o pedido'), url: `${webUrl()}/vendedor/pedidos/${k.order_id}` },
        text: `${line}${event === 'EXPIRED' ? `\n${t('Código', 'Code', 'Code', 'Kòd', 'Código')}: ${k.return_code}\n${place.name}, ${address}, ${k.phone}` : ''}`,
      }),
    });
  }

  async productModerated(productId: string, decision: 'APPROVE' | 'REJECT' | 'REQUEST_CHANGES', note?: string) {
    const pr = await this.db.one(`select id, seller_id, coalesce(title, slug) as title from public.products where id = $1`, [productId]);
    if (!pr) return;
    const s = await this.sellerContact(pr.seller_id);
    if (!s) return;
    const t = tr(s.locale);
    const copy = {
      APPROVE: [t('Producto aprobado', 'Product approved', 'Produit approuvé', 'Pwodwi apwouve', 'Produto aprovado'), t(`«${pr.title}» fue aprobado y ya está publicado en el marketplace.`, `“${pr.title}” was approved and is now live on the marketplace.`, `« ${pr.title} » a été approuvé et est maintenant en ligne sur la marketplace.`, `«${pr.title}» apwouve epi li an liy sou maketplas la kounye a.`, `«${pr.title}» foi aprovado e já está publicado no marketplace.`)],
      REJECT: [t('Producto rechazado', 'Product rejected', 'Produit refusé', 'Pwodwi refize', 'Produto recusado'), t(`«${pr.title}» no cumple las políticas del marketplace y fue rechazado.`, `“${pr.title}” doesn’t meet the marketplace policies and was rejected.`, `« ${pr.title} » ne respecte pas les politiques de la marketplace et a été refusé.`, `«${pr.title}» pa respekte règ maketplas la epi li refize.`, `«${pr.title}» não cumpre as políticas do marketplace e foi recusado.`)],
      REQUEST_CHANGES: [t('Tu producto requiere cambios', 'Your product needs changes', 'Votre produit doit être modifié', 'Pwodwi ou bezwen chanjman', 'Seu produto precisa de alterações'), t(`«${pr.title}» necesita algunos ajustes antes de publicarse.`, `“${pr.title}” needs a few changes before it can be published.`, `« ${pr.title} » nécessite quelques modifications avant d’être publié.`, `«${pr.title}» bezwen kèk chanjman anvan li ka pibliye.`, `«${pr.title}» precisa de alguns ajustes antes de ser publicado.`)],
    }[decision];
    await this.send({
      template: `PRODUCT_${decision}`,
      dedupeKey: `product-moderated:${productId}:${decision}:${randomUUID()}`,
      to: s.email,
      userId: s.ownerUserId,
      entityType: 'PRODUCT',
      entityId: productId,
      message: layout({
        locale: s.locale,
        subject: `${copy[0]}: ${pr.title}`,
        preheader: copy[1],
        title: copy[0],
        body: p(esc(copy[1])) + (note?.trim() ? p(`<b>${t('Nota del moderador', 'Moderator note', 'Note du modérateur', 'Nòt moderatè a', 'Nota do moderador')}:</b> ${esc(note.trim())}`) : ''),
        cta: { label: t('Ver mis productos', 'View my products', 'Voir mes produits', 'Wè pwodwi mwen yo', 'Ver meus produtos'), url: `${webUrl()}/vendedor/productos` },
        text: `${copy[1]}${note?.trim() ? `\n${note.trim()}` : ''}`,
      }),
    });
  }

  /** A scheduled (automatic) payout was requested for the seller. */
  async payoutScheduled(payoutId: string) {
    const po = await this.db.one(`select seller_id, public_number, requested_amount::text as amount, currency_code, status from public.payouts where id = $1`, [payoutId]);
    if (!po) return;
    const s = await this.sellerContact(po.seller_id);
    if (!s) return;
    const t = tr(s.locale);
    const amount = money(po.amount, po.currency_code, s.locale);
    const line = po.status === 'APPROVAL_REQUIRED'
      ? t(`Solicitamos tu retiro programado de ${amount}. Finanzas lo revisará y te avisaremos cuando se transfiera.`, `We requested your scheduled payout of ${amount}. Finance will review it and we will let you know when it is sent.`, `Nous avons demandé votre versement programmé de ${amount}. La finance va l’examiner et nous vous préviendrons de son envoi.`, `Nou mande peman pwograme ou ${amount}. Finans ap revize l epi n ap fè w konnen lè l voye.`, `Solicitamos seu saque programado de ${amount}. O financeiro vai analisá-lo e avisaremos quando for transferido.`)
      : t(`Solicitamos tu retiro programado de ${amount}. Te avisaremos cuando se transfiera.`, `We requested your scheduled payout of ${amount}. We will let you know when it is sent.`, `Nous avons demandé votre versement programmé de ${amount}. Nous vous préviendrons de son envoi.`, `Nou mande peman pwograme ou ${amount}. N ap fè w konnen lè l voye.`, `Solicitamos seu saque programado de ${amount}. Avisaremos quando for transferido.`);
    await this.send({
      template: 'PAYOUT_SCHEDULED',
      dedupeKey: `payout:${payoutId}:SCHEDULED`,
      to: s.email,
      userId: s.ownerUserId,
      entityType: 'PAYOUT',
      entityId: payoutId,
      message: layout({
        locale: s.locale,
        subject: `${t('Retiro programado solicitado', 'Scheduled payout requested', 'Versement programmé demandé', 'Peman pwograme mande', 'Saque programado solicitado')} (${payoutRef(po.public_number)})`,
        preheader: line,
        title: t('Retiro programado solicitado', 'Scheduled payout requested', 'Versement programmé demandé', 'Peman pwograme mande', 'Saque programado solicitado'),
        body: p(`${t('Hola', 'Hi', 'Bonjour', 'Bonjou', 'Olá')} ${esc(s.name)}, ${esc(line.charAt(0).toLowerCase() + line.slice(1))}`),
        cta: { label: t('Ver mis finanzas', 'View my finances', 'Voir mes finances', 'Wè finans mwen', 'Ver minhas finanças'), url: `${webUrl()}/vendedor/finanzas` },
        text: line,
      }),
    });
  }

  /**
   * The money of a delivered sale became available ("Ya puedes solicitar tu dinero"): bell + e-mail.
   * `w` is what the store can withdraw right now (available − rolling reserve), computed by the caller
   * after the reserve hold of this release exists. One per released sale (dedupe funds-available:<record>).
   */
  async sellerFundsAvailable(recordId: string, w: { withdrawable: string; held: string; heldUntil: string | Date | null }) {
    const r = await this.db.one(
      `select per.seller_id, per.currency_code, per.available_release_amount::text as amount, per.order_id, o.public_number, ssp.timezone,
              (select ppd.minimum_payout_amount::text from public.payout_policy_definitions ppd
                where ppd.rule_version_id = public.resolve_payout_policy(per.seller_id, per.currency_code, now())) as minimum
         from public.payout_eligibility_records per join public.orders o on o.id = per.order_id
         left join public.seller_store_profiles ssp on ssp.seller_id = per.seller_id
        where per.id = $1 and per.status = 'RELEASED'`,
      [recordId],
    );
    if (!r) return;
    const s = await this.sellerContact(r.seller_id);
    if (!s) return;
    const l = s.locale;
    const t = tr(l);
    const cur = r.currency_code;
    const ref = orderRef(r.public_number);
    const amount = money(r.amount, cur, l);
    const now = money(w.withdrawable, cur, l);
    const min = r.minimum != null ? Number(r.minimum) : 0;
    const can = Number(w.withdrawable) > 0 && Number(w.withdrawable) >= min;
    // The store's own time zone (Configuración de la tienda); UTC when it has none or it is invalid.
    const day = (d: string | Date) => {
      const f = (timeZone: string) => mailDate(new Date(d), l, { day: 'numeric', month: 'long', year: 'numeric', timeZone });
      try { return f(r.timezone || 'UTC'); } catch { return f('UTC'); }
    };
    const title = can
      ? t('Ya puedes solicitar tu dinero', 'You can now request your money', 'Vous pouvez demander votre argent', 'Ou ka mande lajan ou kounye a', 'Você já pode solicitar seu dinheiro')
      : t('Los fondos de tu venta se liberaron', 'Your sale’s funds were released', 'Les fonds de votre vente ont été libérés', 'Lajan vant ou a libere', 'Os fundos da sua venda foram liberados');
    const released = t(`Los fondos del pedido ${ref} (${amount}) pasaron a tu saldo disponible.`, `The funds from order ${ref} (${amount}) moved to your available balance.`,
      `Les fonds de la commande ${ref} (${amount}) sont passés sur votre solde disponible.`, `Lajan kòmand ${ref} (${amount}) pase sou balans disponib ou.`,
      `Os fundos do pedido ${ref} (${amount}) passaram para o seu saldo disponível.`);
    const next = can
      ? t(`Puedes solicitar hasta ${now} desde Finanzas.`, `You can request up to ${now} from Finances.`, `Vous pouvez demander jusqu’à ${now} depuis Finances.`, `Ou ka mande jiska ${now} nan Finans.`, `Você pode solicitar até ${now} em Finanças.`)
      : Number(w.withdrawable) > 0
        ? t(`Tienes ${now} para retirar; el retiro mínimo es ${money(min, cur, l)}, así que podrás solicitarlo cuando llegues a ese monto.`,
            `You have ${now} to withdraw; the minimum payout is ${money(min, cur, l)}, so you can request it once you reach that amount.`,
            `Vous avez ${now} à retirer ; le versement minimum est de ${money(min, cur, l)}, vous pourrez donc le demander une fois ce montant atteint.`,
            `Ou gen ${now} pou retire; minimòm peman an se ${money(min, cur, l)}, kidonk w ap ka mande l lè w rive nan kantite sa a.`,
            `Você tem ${now} para sacar; o saque mínimo é ${money(min, cur, l)}, então poderá solicitá-lo quando atingir esse valor.`)
        : t('Por ahora no tienes saldo para retirar; en Finanzas ves el detalle.', 'You have nothing to withdraw yet; Finances shows the details.', 'Vous n’avez rien à retirer pour l’instant ; Finances affiche le détail.', 'Ou poko gen anyen pou retire; Finans montre detay yo.', 'Por enquanto você não tem saldo para sacar; em Finanças você vê o detalhe.');
    const held = Number(w.held) > 0 && w.heldUntil
      ? t(`${money(w.held, cur, l)} quedan en la reserva de seguridad hasta el ${day(w.heldUntil)}.`, `${money(w.held, cur, l)} stays in the safety reserve until ${day(w.heldUntil)}.`,
          `${money(w.held, cur, l)} reste dans la réserve de sécurité jusqu’au ${day(w.heldUntil)}.`, `${money(w.held, cur, l)} rete nan rezèv sekirite a jiska ${day(w.heldUntil)}.`,
          `${money(w.held, cur, l)} fica na reserva de segurança até ${day(w.heldUntil)}.`)
      : '';
    const line = `${released} ${next}`;
    await this.send({
      template: 'PAYOUT_FUNDS_AVAILABLE',
      dedupeKey: `funds-available:${recordId}`,
      to: s.email,
      userId: s.ownerUserId,
      entityType: 'ORDER',
      entityId: r.order_id,
      message: layout({
        locale: l,
        subject: `${title} (${ref})`,
        preheader: line,
        title,
        body: p(`${t('Hola', 'Hi', 'Bonjour', 'Bonjou', 'Olá')} ${esc(s.name)}, ${esc(released.charAt(0).toLowerCase() + released.slice(1))}`) + p(esc(next)) + (held ? p(esc(held)) : ''),
        cta: {
          label: can ? t('Solicitar retiro', 'Request payout', 'Demander un versement', 'Mande peman', 'Solicitar saque') : t('Ver mis finanzas', 'View my finances', 'Voir mes finances', 'Wè finans mwen', 'Ver minhas finanças'),
          url: `${webUrl()}/vendedor/finanzas`,
        },
        text: [line, held].filter(Boolean).join('\n'),
      }),
    });
  }

  /** The team credited or charged the store's balance, or recorded a debt payment (Admin → Vendedores). */
  async sellerBalanceAdjusted(batchId: string) {
    const b = await this.db.one(
      `select source_id as seller_id, public_number, debit_total::numeric(18,2)::text as amount, currency_code, metadata from public.ledger_batches where id = $1`,
      [batchId],
    );
    if (!b?.seller_id) return;
    const s = await this.sellerContact(b.seller_id);
    if (!s) return;
    const t = tr(s.locale);
    const amount = money(b.amount, b.currency_code, s.locale);
    const m = b.metadata ?? {};
    const copy = m.kind === 'CREDIT'
      ? [t('Abono a tu saldo', 'Credit to your balance', 'Crédit sur votre solde', 'Kredi sou balans ou', 'Crédito no seu saldo'),
         t(`El equipo de NEXOVAX abonó ${amount} a tu saldo.`, `The NEXOVAX team credited ${amount} to your balance.`, `L’équipe NEXOVAX a crédité ${amount} sur votre solde.`, `Ekip NEXOVAX la mete ${amount} sou balans ou.`, `A equipe NEXOVAX creditou ${amount} no seu saldo.`)]
      : m.kind === 'DEBIT'
        ? [t('Cargo a tu saldo', 'Charge to your balance', 'Débit sur votre solde', 'Chaj sou balans ou', 'Débito no seu saldo'),
           t(`El equipo de NEXOVAX cargó ${amount} a tu saldo. Si tu saldo disponible no alcanzaba, la diferencia queda como saldo a deber y se descuenta de tus próximas ventas.`,
             `The NEXOVAX team charged ${amount} to your balance. If your available balance wasn’t enough, the difference is owed and will be taken from your next sales.`,
             `L’équipe NEXOVAX a débité ${amount} de votre solde. Si votre solde disponible ne suffisait pas, la différence reste due et sera déduite de vos prochaines ventes.`,
             `Ekip NEXOVAX la retire ${amount} sou balans ou. Si balans disponib ou pa t ase, diferans lan rete kòm dèt epi l ap retire sou pwochen vant ou yo.`,
             `A equipe NEXOVAX debitou ${amount} do seu saldo. Se o saldo disponível não era suficiente, a diferença fica como saldo devedor e será descontada das suas próximas vendas.`)]
        : [t('Pago de tu saldo a deber recibido', 'Payment of your balance owed received', 'Paiement de votre solde dû reçu', 'Nou resevwa peman dèt ou', 'Pagamento do seu saldo devedor recebido'),
           t(`Registramos tu pago de ${amount} para cubrir tu saldo a deber.`, `We recorded your payment of ${amount} towards your balance owed.`, `Nous avons enregistré votre paiement de ${amount} sur votre solde dû.`, `Nou anrejistre peman ${amount} ou a pou dèt ou.`, `Registramos o seu pagamento de ${amount} para cobrir o seu saldo devedor.`)];
    const lines = [
      m.reason ? `<b>${t('Motivo', 'Reason', 'Motif', 'Rezon', 'Motivo')}:</b> ${esc(m.reason)}` : '',
      m.note ? `<b>${t('Detalle', 'Details', 'Détails', 'Detay', 'Detalhes')}:</b> ${esc(m.note)}` : '',
      m.reference ? `<b>${t('Referencia', 'Reference', 'Référence', 'Referans', 'Referência')}:</b> ${esc(m.reference)}` : '',
    ].filter(Boolean);
    await this.send({
      template: `PAYOUT_BALANCE_${m.kind ?? 'ADJUSTMENT'}`,
      dedupeKey: `seller-balance:${batchId}`,
      to: s.email,
      userId: s.ownerUserId,
      entityType: 'SELLER',
      entityId: b.seller_id,
      message: layout({
        locale: s.locale,
        subject: copy[0],
        preheader: copy[1],
        title: copy[0],
        body: p(`${t('Hola', 'Hi', 'Bonjour', 'Bonjou', 'Olá')} ${esc(s.name)}, ${esc(copy[1].charAt(0).toLowerCase() + copy[1].slice(1))}`) + lines.map((l) => p(l)).join(''),
        cta: { label: t('Ver mi estado de cuenta', 'View my account statement', 'Voir mon relevé de compte', 'Wè relve kont mwen', 'Ver meu extrato'), url: `${webUrl()}/vendedor/finanzas/estado-de-cuenta` },
        text: [copy[1], m.reason ? `${t('Motivo', 'Reason', 'Motif', 'Rezon', 'Motivo')}: ${m.reason}` : '', m.note ?? ''].filter(Boolean).join('\n'),
      }),
    });
  }

  /** A monthly commission invoice was issued to the store (Vendedor → Finanzas → Facturas de comisión). */
  async commissionInvoiceIssued(invoiceId: string, opts: { resend?: boolean } = {}): Promise<'SENT' | 'FAILED' | 'SUPPRESSED' | 'SKIPPED' | 'DUPLICATE' | 'NOT_ISSUED' | 'NO_CONTACT'> {
    const i = await this.db.one(
      `select seller_id, number, to_char(period_month, 'YYYY-MM') as month, total::text as total, currency_code, status from public.nx_commission_invoices where id = $1`,
      [invoiceId],
    );
    if (!i || i.status !== 'ISSUED') return 'NOT_ISSUED';
    const s = await this.sellerContact(i.seller_id);
    if (!s) return 'NO_CONTACT';
    const t = tr(s.locale);
    const amount = money(i.total, i.currency_code, s.locale);
    const [y, m] = i.month.split('-').map(Number);
    const period = mailDate(new Date(Date.UTC(y, m - 1, 15)), s.locale, { month: 'long', year: 'numeric', timeZone: 'UTC' });
    const subject = t(`Factura de comisiones ${i.number}`, `Commission invoice ${i.number}`, `Facture de commissions ${i.number}`, `Fakti komisyon ${i.number}`, `Fatura de comissões ${i.number}`);
    const line = t(
      `Ya está disponible tu factura de comisiones de ${period}, por ${amount}. Ese importe ya se descontó de tus ventas: no tienes que pagar nada aparte.`,
      `Your commission invoice for ${period}, for ${amount}, is ready. That amount was already deducted from your sales: there is nothing extra to pay.`,
      `Votre facture de commissions de ${period}, d’un montant de ${amount}, est disponible. Ce montant a déjà été déduit de vos ventes : vous n’avez rien à payer en plus.`,
      `Fakti komisyon ${period} ou a disponib, pou ${amount}. Montan sa a te deja retire sou vant ou yo: ou pa gen anyen pou peye apa.`,
      `A sua fatura de comissões de ${period}, no valor de ${amount}, já está disponível. Esse valor já foi descontado das suas vendas: não há nada a pagar à parte.`,
    );
    const r = await this.send({
      template: 'PAYOUT_COMMISSION_INVOICE',
      // A resend from Admin → Finanzas → Facturas de comisión is a new e-mail, not a duplicate of the first one.
      dedupeKey: opts.resend ? `commission-invoice:${invoiceId}:resend:${randomUUID()}` : `commission-invoice:${invoiceId}`,
      to: s.email,
      userId: s.ownerUserId,
      entityType: 'SELLER',
      entityId: i.seller_id,
      message: layout({
        locale: s.locale,
        subject,
        preheader: line,
        title: subject,
        body: p(`${t('Hola', 'Hi', 'Bonjour', 'Bonjou', 'Olá')} ${esc(s.name)}, ${esc(line.charAt(0).toLowerCase() + line.slice(1))}`),
        cta: { label: t('Ver la factura', 'View the invoice', 'Voir la facture', 'Wè fakti a', 'Ver a fatura'), url: `${webUrl()}/vendedor/finanzas/facturas/${invoiceId}` },
        text: line,
      }),
    });
    if (r === 'SENT') await this.db.exec(`update public.nx_commission_invoices set emailed_at = now() where id = $1`, [invoiceId]);
    return r;
  }

  /**
   * Admin → Pedidos → pedido → Factura → «Enviar al vendedor»: the order's invoice with the commission breakdown in the
   * e-mail itself. Each send is a new e-mail (the figures may have changed after a refund).
   */
  async orderInvoiceSent(i: OrderInvoice): Promise<'SENT' | 'FAILED' | 'SUPPRESSED' | 'SKIPPED' | 'DUPLICATE' | 'NO_CONTACT'> {
    const s = await this.sellerContact(i.sellerId);
    if (!s) return 'NO_CONTACT';
    const l = s.locale;
    const t = tr(l);
    const m = (v: string) => money(v, i.currency, l);
    const minus = (v: string) => `− ${m(v)}`;
    const subject = t(`Factura del pedido ${i.number}`, `Invoice for order ${i.number}`, `Facture de la commande ${i.number}`, `Fakti kòmand ${i.number}`, `Fatura do pedido ${i.number}`);
    const line = t(
      `Aquí tienes el detalle de tu venta ${i.number} (pedido ${i.order}). La comisión ya se descontó de esta venta: no tienes que pagar nada aparte.`,
      `Here is the breakdown of your sale ${i.number} (order ${i.order}). The commission was already deducted from this sale: there is nothing extra to pay.`,
      `Voici le détail de votre vente ${i.number} (commande ${i.order}). La commission a déjà été déduite de cette vente : vous n’avez rien à payer en plus.`,
      `Men detay vant ou ${i.number} (kòmand ${i.order}). Komisyon an te deja retire sou vant sa a: ou pa gen anyen pou peye apa.`,
      `Aqui está o detalhamento da sua venda ${i.number} (pedido ${i.order}). A comissão já foi descontada desta venda: não há nada a pagar à parte.`,
    );
    const items: ItemLine[] = i.items.map((x) => ({ title: x.title, variant: x.variant, quantity: x.quantity, total: x.net }));
    const refunded = Number(i.final.refunded) > 0;
    const lines: [string, string][] = [
      [t('Venta de productos', 'Product sales', 'Ventes de produits', 'Vant pwodwi', 'Venda de produtos'), m(i.totals.products)],
      [t('Comisión de la plataforma', 'Platform commission', 'Commission de la plateforme', 'Komisyon platfòm lan', 'Comissão da plataforma'), minus(i.totals.commission)],
      ...(Number(i.totals.affiliate) > 0 ? [[t('Comisión de afiliado', 'Affiliate commission', 'Commission d’affiliation', 'Komisyon afilye', 'Comissão de afiliado'), minus(i.totals.affiliate)] as [string, string]] : []),
      ...(refunded ? [[t('Devuelto por reembolsos', 'Returned for refunds', 'Restitué pour remboursements', 'Remèt pou ranbousman', 'Devolvido por reembolsos'), minus(i.final.storeReturned)] as [string, string]] : []),
      [t('Tu ganancia', 'Your earnings', 'Vos gains', 'Benefis ou', 'Seu ganho'), m(i.final.earnings)],
    ];
    return this.send({
      template: 'PAYOUT_ORDER_INVOICE',
      dedupeKey: `order-invoice:${i.id}:${randomUUID()}`,
      to: s.email,
      userId: s.ownerUserId,
      entityType: 'SELLER_ORDER',
      entityId: i.id,
      message: layout({
        locale: l,
        subject,
        preheader: line,
        title: subject,
        body: p(`${t('Hola', 'Hi', 'Bonjour', 'Bonjou', 'Olá')} ${esc(s.name)}, ${esc(line.charAt(0).toLowerCase() + line.slice(1))}`) + itemsTable(items, i.currency, l) + rows(lines.map(([k, v]) => [k, esc(v)]), { boldLast: true }),
        cta: { label: t('Ver la factura', 'View the invoice', 'Voir la facture', 'Wè fakti a', 'Ver a fatura'), url: `${webUrl()}/vendedor/finanzas/facturas/pedido/${i.id}` },
        text: `${line}\n\n${itemsText(items, i.currency, l)}\n\n${lines.map(([k, v]) => `${k}: ${v}`).join('\n')}`,
      }),
    });
  }

  /** The team approved or rejected the store's tax form (W-9 / W-8BEN). */
  async taxFormReviewed(formId: string) {
    const f = await this.db.one(`select seller_id, form_type, status, review_note from public.nx_seller_tax_forms where id = $1`, [formId]);
    if (!f || (f.status !== 'APPROVED' && f.status !== 'REJECTED')) return;
    const s = await this.sellerContact(f.seller_id);
    if (!s) return;
    const t = tr(s.locale);
    const form = f.form_type === 'W9' ? 'W-9' : f.form_type === 'W8BEN' ? 'W-8BEN' : 'W-8BEN-E';
    const ok = f.status === 'APPROVED';
    const copy = ok
      ? [t('Datos fiscales aprobados', 'Tax information approved', 'Informations fiscales approuvées', 'Enfòmasyon fiskal apwouve', 'Dados fiscais aprovados'),
         t(`Aprobamos tu formulario ${form}.`, `We approved your ${form} form.`, `Nous avons approuvé votre formulaire ${form}.`, `Nou apwouve fòm ${form} ou a.`, `Aprovamos o seu formulário ${form}.`)]
      : [t('Corrige tus datos fiscales', 'Please correct your tax information', 'Corrigez vos informations fiscales', 'Korije enfòmasyon fiskal ou', 'Corrija os seus dados fiscais'),
         t(`No pudimos aprobar tu formulario ${form}. Revisa el motivo y fírmalo de nuevo.`, `We couldn’t approve your ${form} form. Check the reason and sign it again.`, `Nous n’avons pas pu approuver votre formulaire ${form}. Consultez le motif et signez-le de nouveau.`, `Nou pa t ka apwouve fòm ${form} ou a. Gade rezon an epi siyen l ankò.`, `Não conseguimos aprovar o seu formulário ${form}. Veja o motivo e assine-o novamente.`)];
    const reason = !ok && f.review_note ? `<b>${t('Motivo', 'Reason', 'Motif', 'Rezon', 'Motivo')}:</b> ${esc(f.review_note)}` : '';
    await this.send({
      template: `PAYOUT_TAX_FORM_${f.status}`,
      dedupeKey: `tax-form-review:${formId}`,
      to: s.email,
      userId: s.ownerUserId,
      entityType: 'SELLER',
      entityId: f.seller_id,
      message: layout({
        locale: s.locale,
        subject: copy[0],
        preheader: copy[1],
        title: copy[0],
        body: p(`${t('Hola', 'Hi', 'Bonjour', 'Bonjou', 'Olá')} ${esc(s.name)}, ${esc(copy[1].charAt(0).toLowerCase() + copy[1].slice(1))}`) + (reason ? p(reason) : ''),
        cta: { label: t('Ver mis datos fiscales', 'View my tax information', 'Voir mes informations fiscales', 'Wè enfòmasyon fiskal mwen', 'Ver meus dados fiscais'), url: `${webUrl()}/vendedor/finanzas/datos-fiscales` },
        text: [copy[1], !ok && f.review_note ? `${t('Motivo', 'Reason', 'Motif', 'Rezon', 'Motivo')}: ${f.review_note}` : ''].filter(Boolean).join('\n'),
      }),
    });
  }

  /** Reminder to sign (or renew) the tax form: close to the 1099-K without one, or a W-8 about to expire / expired. */
  async taxFormReminder(sellerId: string, kind: 'THRESHOLD' | 'EXPIRING' | 'EXPIRED', dedupeKey: string) {
    const s = await this.sellerContact(sellerId);
    if (!s) return;
    const t = tr(s.locale);
    const copy = {
      THRESHOLD: [t('Completa tus datos fiscales', 'Complete your tax information', 'Complétez vos informations fiscales', 'Ranpli enfòmasyon fiskal ou', 'Complete os seus dados fiscais'),
        t('Tus ventas de este año se acercan al límite en que debemos informarlas al IRS (formulario 1099-K). Firma tu formulario W-9 (EE. UU.) o W-8BEN (fuera de EE. UU.) para seguir cobrando sin interrupciones.',
          'Your sales this year are getting close to the level at which we must report them to the IRS (Form 1099-K). Sign your W-9 (US) or W-8BEN (outside the US) form to keep getting paid without interruptions.',
          'Vos ventes de cette année approchent du seuil à partir duquel nous devons les déclarer à l’IRS (formulaire 1099-K). Signez votre formulaire W-9 (États-Unis) ou W-8BEN (hors États-Unis) pour continuer à être payé sans interruption.',
          'Vant ou yo ane sa a ap pwoche limit kote nou dwe deklare yo bay IRS (fòm 1099-K). Siyen fòm W-9 (Etazini) oswa W-8BEN (andeyò Etazini) ou a pou w kontinye touche san entèripsyon.',
          'As suas vendas deste ano estão se aproximando do limite em que devemos informá-las ao IRS (formulário 1099-K). Assine o seu formulário W-9 (EUA) ou W-8BEN (fora dos EUA) para continuar recebendo sem interrupções.')],
      EXPIRING: [t('Tu formulario W-8 está por vencer', 'Your W-8 form is about to expire', 'Votre formulaire W-8 va bientôt expirer', 'Fòm W-8 ou a pral ekspire', 'O seu formulário W-8 está para vencer'),
        t('Tu formulario W-8 vence el 31 de diciembre. Fírmalo de nuevo para que tus retiros no se detengan.', 'Your W-8 form expires on December 31. Sign it again so your payouts don’t stop.', 'Votre formulaire W-8 expire le 31 décembre. Signez-le de nouveau pour que vos versements ne s’arrêtent pas.', 'Fòm W-8 ou a ekspire 31 desanm. Siyen l ankò pou retrè ou yo pa kanpe.', 'O seu formulário W-8 vence em 31 de dezembro. Assine-o novamente para que os seus saques não parem.')],
      EXPIRED: [t('Tu formulario W-8 venció', 'Your W-8 form has expired', 'Votre formulaire W-8 a expiré', 'Fòm W-8 ou a ekspire', 'O seu formulário W-8 venceu'),
        t('Tu formulario W-8 venció. Fírmalo de nuevo para volver a retirar tu dinero.', 'Your W-8 form has expired. Sign it again to withdraw your money.', 'Votre formulaire W-8 a expiré. Signez-le de nouveau pour retirer votre argent.', 'Fòm W-8 ou a ekspire. Siyen l ankò pou w ka retire lajan ou.', 'O seu formulário W-8 venceu. Assine-o novamente para voltar a sacar o seu dinheiro.')],
    }[kind];
    await this.send({
      template: `PAYOUT_TAX_FORM_${kind}`,
      dedupeKey,
      to: s.email,
      userId: s.ownerUserId,
      entityType: 'SELLER',
      entityId: sellerId,
      message: layout({
        locale: s.locale,
        subject: copy[0],
        preheader: copy[1],
        title: copy[0],
        body: p(`${t('Hola', 'Hi', 'Bonjour', 'Bonjou', 'Olá')} ${esc(s.name)}, ${esc(copy[1].charAt(0).toLowerCase() + copy[1].slice(1))}`),
        cta: { label: t('Firmar mis datos fiscales', 'Sign my tax information', 'Signer mes informations fiscales', 'Siyen enfòmasyon fiskal mwen', 'Assinar meus dados fiscais'), url: `${webUrl()}/vendedor/finanzas/datos-fiscales` },
        text: copy[1],
      }),
    });
  }

  async payoutUpdated(payoutId: string, action: 'MARK_PAID' | 'FAIL' | 'CANCEL', detail?: string) {
    const po = await this.db.one(`select seller_id, public_number, requested_amount::text as amount, currency_code from public.payouts where id = $1`, [payoutId]);
    if (!po) return;
    const s = await this.sellerContact(po.seller_id);
    if (!s) return;
    const t = tr(s.locale);
    const amount = money(po.amount, po.currency_code, s.locale);
    const copy = {
      MARK_PAID: [t('Retiro pagado', 'Payout sent', 'Versement envoyé', 'Peman voye', 'Saque pago'), t(`Transferimos ${amount} a tu cuenta de cobro.`, `We transferred ${amount} to your payout account.`, `Nous avons viré ${amount} sur votre compte de versement.`, `Nou transfere ${amount} sou kont peman ou.`, `Transferimos ${amount} para a sua conta de recebimento.`)],
      FAIL: [t('Retiro no completado', 'Payout failed', 'Échec du versement', 'Peman echwe', 'Saque não concluído'), t(`No pudimos completar la transferencia de ${amount}. El monto volvió a tu balance disponible.`, `We couldn’t complete the transfer of ${amount}. The amount is back in your available balance.`, `Nous n’avons pas pu effectuer le virement de ${amount}. Le montant est de retour sur votre solde disponible.`, `Nou pa t ka fini transfè ${amount} an. Montan an retounen sou balans disponib ou.`, `Não conseguimos concluir a transferência de ${amount}. O valor voltou para o seu saldo disponível.`)],
      CANCEL: [t('Retiro cancelado', 'Payout cancelled', 'Versement annulé', 'Peman anile', 'Saque cancelado'), t(`El retiro de ${amount} fue cancelado y el monto volvió a tu balance disponible.`, `The payout of ${amount} was cancelled and the amount is back in your available balance.`, `Le versement de ${amount} a été annulé et le montant est de retour sur votre solde disponible.`, `Peman ${amount} an anile epi montan an retounen sou balans disponib ou.`, `O saque de ${amount} foi cancelado e o valor voltou para o seu saldo disponível.`)],
    }[action];
    const label = action === 'MARK_PAID' ? t('Referencia', 'Reference', 'Référence', 'Referans', 'Referência') : t('Motivo', 'Reason', 'Motif', 'Rezon', 'Motivo');
    await this.send({
      template: `PAYOUT_${action}`,
      dedupeKey: `payout:${payoutId}:${action}`,
      to: s.email,
      userId: s.ownerUserId,
      entityType: 'PAYOUT',
      entityId: payoutId,
      message: layout({
        locale: s.locale,
        subject: `${copy[0]} (${payoutRef(po.public_number)})`,
        preheader: copy[1],
        title: copy[0],
        body: p(`${t('Hola', 'Hi', 'Bonjour', 'Bonjou', 'Olá')} ${esc(s.name)}, ${esc(copy[1].charAt(0).toLowerCase() + copy[1].slice(1))}`) + (detail?.trim() ? p(`<b>${label}:</b> ${esc(detail.trim())}`) : ''),
        cta: { label: t('Ver mis finanzas', 'View my finances', 'Voir mes finances', 'Wè finans mwen', 'Ver minhas finanças'), url: `${webUrl()}/vendedor/finanzas` },
        text: `${copy[1]}${detail?.trim() ? `\n${label}: ${detail.trim()}` : ''}`,
      }),
    });
  }

  // ------------------------------------------------------------------ returns & refunds

  /** Return lifecycle e-mails: the store hears about requests and shipments, the buyer about every decision. */
  /** Buyer product alerts: back in stock (asked for) and price drops (favorites / cart). */
  async productAlert(userId: string, kind: 'STOCK' | 'PRICE', prod: { id: string; slug: string; title: string; price: string; previous?: string; currency: string; store: string }, dedupeKey: string) {
    const u = await this.userContact(userId);
    if (!u) return;
    const t = tr(u.locale);
    const now = money(prod.price, prod.currency, u.locale);
    const before = prod.previous ? money(prod.previous, prod.currency, u.locale) : '';
    const [title, line] = kind === 'STOCK'
      ? [t('Volvió a estar disponible', 'Back in stock', 'De retour en stock', 'Tounen an stòk', 'Disponível novamente'), t(`«${prod.title}» de ${prod.store} ya está disponible de nuevo a ${now}. Las unidades pueden agotarse pronto.`, `“${prod.title}” from ${prod.store} is available again at ${now}. Units may sell out soon.`, `« ${prod.title} » de ${prod.store} est de nouveau disponible à ${now}. Les unités pourraient vite s’épuiser.`, `«${prod.title}» nan ${prod.store} disponib ankò a ${now}. Inite yo ka fini vit.`, `«${prod.title}» de ${prod.store} está disponível novamente por ${now}. As unidades podem esgotar logo.`)]
      : [t('Bajó de precio', 'Price drop', 'Baisse de prix', 'Pri a bese', 'O preço baixou'), t(`«${prod.title}» de ${prod.store} bajó de ${before} a ${now}.`, `“${prod.title}” from ${prod.store} dropped from ${before} to ${now}.`, `« ${prod.title} » de ${prod.store} est passé de ${before} à ${now}.`, `«${prod.title}» nan ${prod.store} soti ${before} desann ${now}.`, `«${prod.title}» de ${prod.store} baixou de ${before} para ${now}.`)];
    await this.send({
      template: kind === 'STOCK' ? 'PRODUCT_ALERT_STOCK' : 'PRODUCT_ALERT_PRICE',
      dedupeKey, to: u.email, userId, entityType: 'PRODUCT', entityId: prod.id,
      message: layout({ locale: u.locale, subject: `${title}: ${prod.title}`, preheader: line, title,
        body: p(`${t('Hola', 'Hi', 'Bonjour', 'Bonjou', 'Olá')} ${esc(u.name)}, ${esc(line.charAt(0).toLowerCase() + line.slice(1))}`),
        cta: { label: t('Ver producto', 'View product', 'Voir le produit', 'Wè pwodwi a', 'Ver produto'), url: `${webUrl()}/producto/${prod.slug}` }, text: line }),
    });
  }

  /** Daily: the store's variants at or below their «Stock mínimo» (Vendedor → Inventario). */
  async sellerLowStock(sellerId: string, items: { title: string; variant: string | null; available: number }[], total: number, dedupeKey: string) {
    const s = await this.sellerContact(sellerId);
    if (!s || !items.length) return;
    const t = tr(s.locale);
    const list = items.map((x) => `«${x.variant ? `${x.title} (${x.variant})` : x.title}»: ${x.available}`).join(', ');
    const more = total - items.length;
    const title = t('Productos con stock bajo', 'Products running low', 'Produits en stock faible', 'Pwodwi ki prèske fini', 'Produtos com estoque baixo');
    const line = t(
      `${total} variante(s) de ${s.store} están en su stock mínimo o por debajo: ${list}${more > 0 ? ` y ${more} más` : ''}. Repón el inventario para no perder ventas.`,
      `${total} variant(s) of ${s.store} are at or below their minimum stock: ${list}${more > 0 ? ` and ${more} more` : ''}. Restock to keep selling.`,
      `${total} variante(s) de ${s.store} sont à leur stock minimum ou en dessous : ${list}${more > 0 ? ` et ${more} de plus` : ''}. Réapprovisionnez pour ne pas perdre de ventes.`,
      `${total} varyant nan ${s.store} rive nan stòk minimòm yo oswa pi ba: ${list}${more > 0 ? ` ak ${more} lòt` : ''}. Mete plis stòk pou w pa pèdi vant.`, `${total} variante(s) de ${s.store} estão no estoque mínimo ou abaixo dele: ${list}${more > 0 ? ` e mais ${more}` : ''}. Reponha o estoque para não perder vendas.`,
    );
    await this.send({
      template: 'PRODUCT_LOW_STOCK',
      dedupeKey, to: s.email, userId: s.ownerUserId, entityType: 'SELLER', entityId: sellerId,
      message: layout({ locale: s.locale, subject: title, preheader: line, title,
        body: p(`${t('Hola', 'Hi', 'Bonjour', 'Bonjou', 'Olá')} ${esc(s.name)}, ${esc(line.charAt(0).toLowerCase() + line.slice(1))}`),
        cta: { label: t('Ver inventario', 'View inventory', 'Voir l’inventaire', 'Wè envantè a', 'Ver estoque'), url: `${webUrl()}/vendedor/inventario` }, text: line }),
    });
  }

  /**
   * Products sold in several colors with photos that have no color (see AlertsService.photosWithoutColorNotices).
   * Returns the delivery result so the job can tell a repeated notice (same products and photos) from a new one.
   */
  async sellerPhotosWithoutColor(sellerId: string, items: { id: string; title: string; photos: number }[], total: number, dedupeKey: string) {
    const s = await this.sellerContact(sellerId);
    if (!s || !items.length) return 'SKIPPED' as const;
    const t = tr(s.locale);
    const list = items.map((x) => `«${x.title}» (${x.photos})`).join(', ');
    const more = total - items.length;
    const title = t('Fotos sin color asignado', 'Photos without a color', 'Photos sans couleur', 'Foto ki pa gen koulè', 'Fotos sem cor definida');
    const line = t(
      `${total} producto(s) de ${s.store} tienen fotos sin color asignado: ${list}${more > 0 ? ` y ${more} más` : ''}. Elige en «Color de la foto» el color que muestra cada una: así, cuando el comprador pase las fotos, verá si ese color está disponible.`,
      `${total} product(s) of ${s.store} have photos without a color: ${list}${more > 0 ? ` and ${more} more` : ''}. Choose the color each photo shows in “Photo color”, so shoppers browsing the photos see whether that color is available.`,
      `${total} produit(s) de ${s.store} ont des photos sans couleur : ${list}${more > 0 ? ` et ${more} de plus` : ''}. Choisissez dans « Couleur de la photo » la couleur que montre chacune : ainsi, en faisant défiler les photos, l’acheteur verra si cette couleur est disponible.`,
      `${total} pwodwi nan ${s.store} gen foto ki pa gen koulè: ${list}${more > 0 ? ` ak ${more} lòt` : ''}. Chwazi nan «Koulè foto a» koulè chak foto montre: konsa, lè achtè a ap pase foto yo, l ap wè si koulè sa a disponib.`,
      `${total} produto(s) de ${s.store} têm fotos sem cor definida: ${list}${more > 0 ? ` e mais ${more}` : ''}. Escolha em «Cor da foto» a cor que cada uma mostra: assim, ao passar as fotos, o comprador verá se essa cor está disponível.`,
    );
    const url = items.length === 1 && total === 1 ? `${webUrl()}/vendedor/productos/${items[0].id}/editar` : `${webUrl()}/vendedor/productos`;
    return this.send({
      template: 'PRODUCT_PHOTOS_NO_COLOR',
      dedupeKey, to: s.email, userId: s.ownerUserId, entityType: 'SELLER', entityId: sellerId,
      message: layout({ locale: s.locale, subject: title, preheader: line, title,
        body: p(`${t('Hola', 'Hi', 'Bonjour', 'Bonjou', 'Olá')} ${esc(s.name)}, ${esc(line.charAt(0).toLowerCase() + line.slice(1))}`),
        cta: { label: t('Asignar colores', 'Assign colors', 'Attribuer les couleurs', 'Bay koulè yo', 'Definir cores'), url }, text: line }),
    });
  }

  /** A store the buyer follows published something new (one notice per store and day). */
  async followedStoreNewProduct(userId: string, n: { sellerId: string; store: string; storeSlug: string; productSlug: string; productTitle: string; count: number }, dedupeKey: string) {
    const u = await this.userContact(userId);
    if (!u) return;
    const t = tr(u.locale);
    const more = n.count - 1;
    const title = t(`Novedad en ${n.store}`, `New at ${n.store}`, `Nouveauté chez ${n.store}`, `Nouvo bagay nan ${n.store}`, `Novidade em ${n.store}`);
    const line = t(
      `${n.store}, una tienda que sigues, publicó «${n.productTitle}»${more > 0 ? ` y ${more} producto(s) más` : ''}.`,
      `${n.store}, a store you follow, listed “${n.productTitle}”${more > 0 ? ` and ${more} more product(s)` : ''}.`,
      `${n.store}, une boutique que vous suivez, a publié « ${n.productTitle} »${more > 0 ? ` et ${more} autre(s) produit(s)` : ''}.`,
      `${n.store}, yon boutik ou swiv, pibliye «${n.productTitle}»${more > 0 ? ` ak ${more} lòt pwodwi` : ''}.`, `${n.store}, uma loja que você segue, publicou «${n.productTitle}»${more > 0 ? ` e mais ${more} produto(s)` : ''}.`,
    );
    const url = more > 0 ? `${webUrl()}/tienda/${n.storeSlug}` : `${webUrl()}/producto/${n.productSlug}`;
    await this.send({
      template: 'PRODUCT_ALERT_FOLLOWED_STORE',
      dedupeKey, to: u.email, userId, entityType: 'SELLER', entityId: n.sellerId,
      message: layout({ locale: u.locale, subject: title, preheader: line, title,
        body: p(`${t('Hola', 'Hi', 'Bonjour', 'Bonjou', 'Olá')} ${esc(u.name)}, ${esc(line.charAt(0).toLowerCase() + line.slice(1))}`),
        cta: { label: more > 0 ? t('Ver tienda', 'View store', 'Voir la boutique', 'Wè boutik la', 'Ver loja') : t('Ver producto', 'View product', 'Voir le produit', 'Wè pwodwi a', 'Ver produto'), url }, text: line }),
    });
  }

  /** Weekly: the most searched terms in the store's categories (aggregated; never who searched). */
  async sellerSearchInsights(userId: string, sellerId: string, terms: { term: string; searches: number }[], dedupeKey: string) {
    const u = await this.userContact(userId);
    if (!u || !terms.length) return;
    const t = tr(u.locale);
    const list = terms.map((x) => `«${x.term}» (${x.searches})`).join(', ');
    const title = t('Lo que buscan en tu categoría', 'What buyers search for in your category', 'Ce que l’on recherche dans votre catégorie', 'Sa moun ap chèche nan kategori ou', 'O que procuram na sua categoria');
    const line = t(
      `Esta semana los compradores buscaron ${list} en las categorías donde vendes. Publica o destaca productos que respondan a esas búsquedas.`,
      `This week buyers searched for ${list} in the categories you sell in. List or promote products that match those searches.`,
      `Cette semaine, les acheteurs ont recherché ${list} dans les catégories où vous vendez. Publiez ou mettez en avant des produits qui répondent à ces recherches.`,
      `Semèn sa a achtè yo chèche ${list} nan kategori kote w ap vann yo. Pibliye oswa mete an avan pwodwi ki reponn rechèch sa yo.`, `Esta semana os compradores procuraram ${list} nas categorias em que você vende. Publique ou destaque produtos que respondam a essas buscas.`,
    );
    await this.send({
      template: 'PRODUCT_SEARCH_INSIGHTS',
      dedupeKey, to: u.email, userId, entityType: 'SELLER', entityId: sellerId,
      message: layout({ locale: u.locale, subject: title, preheader: line, title,
        body: p(`${t('Hola', 'Hi', 'Bonjour', 'Bonjou', 'Olá')} ${esc(u.name)}, ${esc(line.charAt(0).toLowerCase() + line.slice(1))}`),
        cta: { label: t('Ver estadísticas', 'View statistics', 'Voir les statistiques', 'Wè estatistik yo', 'Ver estatísticas'), url: `${webUrl()}/vendedor/estadisticas` }, text: line }),
    });
  }

  /** The store hears about every free preorder reservation (the buyer's identity is not shared). */
  async preorderReserved(reservationId: string, dedupeKey: string) {
    const r = await this.db.one(
      `select r.quantity, r.product_title, r.variant_title, o.arrival_at, o.capacity, p.id as product_id, p.seller_id, ssp.timezone,
              (select coalesce(sum(x.quantity),0)::int from public.nx_preorder_reservations x
                where x.offer_id = o.id and x.cancelled_at is null) as reserved
         from public.nx_preorder_reservations r join public.nx_preorder_offers o on o.id = r.offer_id
         join public.product_variants v on v.id = o.variant_id join public.products p on p.id = v.product_id
         left join public.seller_store_profiles ssp on ssp.seller_id = p.seller_id
        where r.id = $1 and r.cancelled_at is null`,
      [reservationId],
    );
    if (!r) return;
    const s = await this.sellerContact(r.seller_id);
    if (!s) return;
    const l = s.locale;
    const t = tr(l);
    const product = r.variant_title ? `${r.product_title} (${r.variant_title})` : r.product_title;
    // The store's own time zone (Configuración de la tienda); UTC when it has none or it is invalid.
    const fmt = (timeZone: string) => mailDate(new Date(r.arrival_at), l, { day: 'numeric', month: 'long', year: 'numeric', hour: 'numeric', minute: '2-digit', timeZone, timeZoneName: 'short' });
    let arrival: string;
    try { arrival = fmt(r.timezone || 'UTC'); } catch { arrival = fmt('UTC'); }
    const title = t('Nueva reserva de preorden', 'New preorder reservation', 'Nouvelle réservation en précommande', 'Nouvo rezèvasyon prekòmand', 'Nova reserva de pré-venda');
    const line = t(`Un cliente reservó ${r.quantity} u. de «${product}». Llevas ${r.reserved} de ${r.capacity} cupos reservados.`,
      `A customer reserved ${r.quantity} unit(s) of “${product}”. ${r.reserved} of ${r.capacity} slots are now reserved.`,
      `Un client a réservé ${r.quantity} unité(s) de « ${product} ». ${r.reserved} places sur ${r.capacity} sont réservées.`,
      `Yon kliyan rezève ${r.quantity} inite «${product}». ${r.reserved} sou ${r.capacity} plas rezève.`, `Um cliente reservou ${r.quantity} un. de «${product}». Você tem ${r.reserved} de ${r.capacity} vagas reservadas.`);
    await this.send({
      template: 'SELLER_PREORDER_RESERVED', dedupeKey, to: s.email, userId: s.ownerUserId, entityType: 'PRODUCT', entityId: r.product_id,
      message: layout({ locale: l, subject: `${title}: ${r.product_title}`, preheader: line, title,
        body: p(esc(line))
          + rows([[t('Producto', 'Product', 'Produit', 'Pwodwi', 'Produto'), esc(product)], [t('Cantidad reservada', 'Reserved quantity', 'Quantité réservée', 'Kantite rezève', 'Quantidade reservada'), String(r.quantity)],
            [t('Cupos reservados', 'Reserved slots', 'Places réservées', 'Plas rezève', 'Vagas reservadas'), `${r.reserved} / ${r.capacity}`], [t('Llegada estimada', 'Estimated arrival', 'Arrivée estimée', 'Arive estime', 'Chegada prevista'), esc(arrival)]])
          + p(t('La reserva es gratuita: cuando registres el inventario avisaremos al cliente para que compre mientras haya stock disponible.',
            'The reservation is free: once you add the inventory we will tell the customer so they can buy while stock lasts.',
            'La réservation est gratuite : dès que vous ajoutez le stock, nous prévenons le client pour qu’il achète tant qu’il y a du stock.',
            'Rezèvasyon an gratis: lè w ajoute envantè a n ap avèti kliyan an pou l achte pandan gen stòk.', 'A reserva é gratuita: quando você registrar o estoque, avisaremos o cliente para comprar enquanto houver estoque disponível.')),
        cta: { label: t('Ver el producto', 'View the product', 'Voir le produit', 'Wè pwodwi a', 'Ver o produto'), url: `${webUrl()}/vendedor/productos/${r.product_id}/editar` }, text: line }),
    });
  }

  /** The buyer who reserved a preorder: the inventory arrived and there is stock to buy now. */
  async preorderAvailable(userId: string, prod: { id: string; slug: string; title: string; price: string; currency: string; store: string }, dedupeKey: string) {
    const u = await this.userContact(userId);
    if (!u) return;
    const t = tr(u.locale);
    const price = money(prod.price, prod.currency, u.locale);
    const title = t('Tu reserva ya está disponible', 'Your reservation is now available', 'Votre réservation est disponible', 'Rezèvasyon ou disponib kounye a', 'Sua reserva já está disponível');
    const line = t(`Llegó el inventario de «${prod.title}» de ${prod.store} y ya puedes comprarlo a ${price}. La reserva no aparta unidades: cómpralo mientras haya stock disponible.`,
      `The inventory for “${prod.title}” from ${prod.store} has arrived and you can buy it now at ${price}. The reservation does not hold units: buy it while stock lasts.`,
      `Le stock de « ${prod.title} » de ${prod.store} est arrivé ; vous pouvez l’acheter à ${price}. La réservation ne bloque pas d’unités : achetez-le tant qu’il y a du stock.`,
      `Envantè «${prod.title}» nan ${prod.store} rive, ou ka achte l kounye a a ${price}. Rezèvasyon an pa kenbe inite: achte l pandan gen stòk.`, `O estoque de «${prod.title}» de ${prod.store} chegou e você já pode comprá-lo por ${price}. A reserva não separa unidades: compre enquanto houver estoque disponível.`);
    await this.send({
      template: 'ORDER_PREORDER_AVAILABLE', dedupeKey, to: u.email, userId, entityType: 'PRODUCT', entityId: prod.id,
      message: layout({ locale: u.locale, subject: `${title}: ${prod.title}`, preheader: line, title,
        body: p(`${t('Hola', 'Hi', 'Bonjour', 'Bonjou', 'Olá')} ${esc(u.name)}, ${esc(line.charAt(0).toLowerCase() + line.slice(1))}`),
        cta: { label: t('Comprar ahora', 'Buy now', 'Acheter maintenant', 'Achte kounye a', 'Comprar agora'), url: `${webUrl()}/producto/${prod.slug}` }, text: line }),
    });
  }

  /** A store's coupon offer to someone who has the product in favorites / cart (store never sees who). */
  async productOffer(userId: string, o: { productId: string; slug: string; title: string; store: string; code: string; type: string; value: number; currency: string; endsAt?: string | null; message?: string | null }, dedupeKey: string) {
    const u = await this.userContact(userId);
    if (!u) return;
    const t = tr(u.locale);
    const discount = o.type === 'PERCENT' ? `${o.value} %` : money(String(o.value), o.currency, u.locale);
    const until = o.endsAt ? mailDate(new Date(o.endsAt), u.locale, { day: 'numeric', month: 'long' }) : null;
    const title = t(`${discount} de descuento en algo que te gustó`, `${discount} off something you liked`, `${discount} de remise sur un article qui vous plaît`, `${discount} rabè sou yon bagay ou renmen`, `${discount} de desconto em algo que você gostou`);
    const line = t(`${o.store} te ofrece ${discount} de descuento en «${o.title}» con el cupón ${o.code}${until ? ` hasta el ${until}` : ''}.`,
      `${o.store} offers you ${discount} off “${o.title}” with coupon ${o.code}${until ? ` until ${until}` : ''}.`, `${o.store} vous offre ${discount} de remise sur « ${o.title} » avec le coupon ${o.code}${until ? ` jusqu’au ${until}` : ''}.`, `${o.store} ofri w ${discount} rabè sou «${o.title}» ak koupon ${o.code}${until ? ` jiska ${until}` : ''}.`, `${o.store} oferece ${discount} de desconto em «${o.title}» com o cupom ${o.code}${until ? ` até ${until}` : ''}.`);
    await this.send({
      template: 'PRODUCT_ALERT_OFFER', dedupeKey, to: u.email, userId, entityType: 'PRODUCT', entityId: o.productId,
      message: layout({ locale: u.locale, subject: `${title}: ${o.title}`, preheader: line, title,
        body: p(`${t('Hola', 'Hi', 'Bonjour', 'Bonjou', 'Olá')} ${esc(u.name)}, ${esc(line.charAt(0).toLowerCase() + line.slice(1))}`)
          + (o.message ? p(`<b>${t('Mensaje de la tienda', 'Message from the store', 'Message de la boutique', 'Mesaj boutik la', 'Mensagem da loja')}:</b> ${esc(o.message)}`) : '')
          + rows([[t('Cupón', 'Coupon', 'Coupon', 'Koupon', 'Cupom'), `<b>${esc(o.code)}</b>`], [t('Descuento', 'Discount', 'Remise', 'Rabè', 'Desconto'), esc(discount)]])
          + p(t('Escribe el código al pagar. Recibes esta oferta porque tienes el producto en tus favoritos o en tu carrito; puedes desactivar estos avisos en tus preferencias de notificación.',
                'Enter the code at checkout. You get this offer because the product is in your favorites or cart; you can turn these alerts off in your notification preferences.', 'Saisissez le code au paiement. Vous recevez cette offre car le produit est dans vos favoris ou votre panier ; vous pouvez désactiver ces alertes dans vos préférences de notification.', 'Antre kòd la lè w ap peye. Ou resevwa òf sa a paske pwodwi a nan favori oswa panye ou; ou ka dezaktive alèt sa yo nan preferans notifikasyon ou.', 'Digite o código ao pagar. Você recebe esta oferta porque tem o produto nos favoritos ou no carrinho; pode desativar estes avisos nas suas preferências de notificação.')),
        cta: { label: t('Ver producto', 'View product', 'Voir le produit', 'Wè pwodwi a', 'Ver produto'), url: `${webUrl()}/producto/${o.slug}` }, text: line }),
    });
  }

  /** Order cancellation (before shipping): request, approval, rejection and refund notices. */
  /** Admin: a dispute or a refund made outside NEXOVAX needs attention (admins see Spanish/English per their locale). */
  async paymentIncidentAdmin(userId: string, n: { title: string; body: string; dedupeKey: string }) {
    const u = await this.userContact(userId);
    if (!u) return;
    const t = tr(u.locale);
    await this.send({
      template: 'PAYMENT_INCIDENT_ADMIN', dedupeKey: n.dedupeKey, to: u.email, userId, entityType: 'PAYMENT_INCIDENT', entityId: null,
      message: layout({ locale: u.locale, subject: n.title, preheader: n.body, title: n.title, body: p(esc(n.body)),
        cta: { label: t('Ver incidencias de pago', 'View payment incidents', 'Voir les incidents de paiement', 'Wè ensidan peman yo', 'Ver ocorrências de pagamento'), url: `${webUrl()}/admin/incidencias-pago` }, text: n.body }),
    });
  }

  /**
   * Admin: a store saved a payout method and it waits for verification (bell and e-mail to every administrator).
   * Only the store and the kind of method are written: the account itself is seen in the panel.
   */
  async payoutAccountSubmitted(accountId: string) {
    const a = await this.db.one<{ seller_id: string; method_code: string; store: string }>(
      `select pa.seller_id, pa.method_code, coalesce(ssp.display_name, s.slug) as store
         from public.seller_payout_accounts pa join public.sellers s on s.id = pa.seller_id left join public.seller_store_profiles ssp on ssp.seller_id = s.id
        where pa.id = $1 and pa.status <> 'DISABLED' and pa.verification_status = 'PENDING'`,
      [accountId],
    );
    if (!a) return;
    const admins = await this.db.many<{ id: string }>(
      `select distinct u.id from public.users u join public.user_roles ur on ur.user_id = u.id and ur.revoked_at is null and (ur.expires_at is null or ur.expires_at > now())
         join public.roles r on r.id = ur.role_id where r.code in ('ADMIN','SUPER_ADMIN') and u.status = 'ACTIVE'`,
    );
    for (const { id } of admins) {
      const u = await this.userContact(id);
      if (!u) continue;
      const t = tr(u.locale);
      const m = PAYOUT_METHOD_NAMES[a.method_code] ?? [a.method_code, a.method_code, a.method_code, a.method_code, a.method_code];
      const title = t('Método de cobro por verificar', 'Payout method to verify', 'Moyen de versement à vérifier', 'Metòd peman pou verifye', 'Método de recebimento para verificar');
      const line = t(
        `${a.store} agregó un método de cobro (${m[0]}). No podrá retirar dinero a él hasta que lo verifiques.`,
        `${a.store} added a payout method (${m[1]}). It can’t withdraw money to it until you verify it.`,
        `${a.store} a ajouté un moyen de versement (${m[2]}). La boutique ne pourra pas y retirer d’argent tant que vous ne l’aurez pas vérifié.`,
        `${a.store} ajoute yon metòd peman (${m[3]}). Li p ap ka retire lajan sou li toutotan ou pa verifye l.`,
        `${a.store} adicionou um método de recebimento (${m[4]}). Não poderá sacar dinheiro para ele até que você o verifique.`,
      );
      await this.send({
        template: 'PAYOUT_METHOD_PENDING_ADMIN', dedupeKey: `payout-method:${accountId}:${id}`, to: u.email, userId: id, entityType: 'SELLER_PAYOUT_ACCOUNT', entityId: accountId,
        message: layout({ locale: u.locale, subject: `${title}: ${a.store}`, preheader: line, title, body: p(esc(line)),
          cta: { label: t('Revisar método', 'Review method', 'Vérifier le moyen', 'Revize metòd la', 'Revisar método'), url: `${webUrl()}/admin/metodos-cobro` }, text: line }),
      }).catch((e) => this.logger.warn(`payout method notice: ${e?.message ?? e}`));
    }
  }

  /**
   * The store's payout method was verified or rejected (e-mail only: the bell notice is written with the review).
   * Names the kind of method and its last 4 characters, never the account; the subject and preview carry neither.
   */
  async payoutAccountReviewed(accountId: string, approved: boolean, reasons: RejectionText[], dedupeKey: string) {
    const a = await this.db.one<{ seller_id: string; method_code: string; last4: string | null }>(
      `select seller_id, method_code, display_last4 as last4 from public.seller_payout_accounts where id = $1`, [accountId]);
    const s = a && (await this.sellerContact(a.seller_id));
    if (!a || !s) return;
    const t = tr(s.locale);
    const m = PAYOUT_METHOD_NAMES[a.method_code] ?? [a.method_code, a.method_code, a.method_code, a.method_code, a.method_code];
    const name = `${t(...m)}${a.last4 ? ` ****${a.last4}` : ''}`;
    const [title, line, next] = approved
      ? [t('Método de cobro verificado', 'Payout method verified', 'Moyen de versement vérifié', 'Metòd peman verifye', 'Método de recebimento verificado'),
         t(`Verificamos el método de cobro de ${s.store}.`, `We verified the payout method of ${s.store}.`, `Nous avons vérifié le moyen de versement de ${s.store}.`, `Nou verifye metòd peman ${s.store}.`, `Verificamos o método de recebimento de ${s.store}.`),
         t('Ya puedes solicitar retiros a este método.', 'You can now request payouts to this method.', 'Vous pouvez maintenant demander des versements vers ce moyen.', 'Kounye a ou ka mande retrè sou metòd sa a.', 'Você já pode solicitar saques para este método.')]
      : [t('Método de cobro rechazado', 'Payout method rejected', 'Moyen de versement refusé', 'Metòd peman refize', 'Método de recebimento recusado'),
         t(`No pudimos verificar el método de cobro de ${s.store}.`, `We couldn’t verify the payout method of ${s.store}.`, `Nous n’avons pas pu vérifier le moyen de versement de ${s.store}.`, `Nou pa t ka verifye metòd peman ${s.store}.`, `Não conseguimos verificar o método de recebimento de ${s.store}.`),
         t('Corrígelo y agrega el método de nuevo. Mientras tanto no podrás retirar dinero a él.', 'Fix it and add the method again. Until then you can’t withdraw money to it.', 'Corrigez cela et ajoutez à nouveau le moyen. D’ici là, vous ne pourrez pas y retirer d’argent.', 'Korije sa epi ajoute metòd la ankò. Pandan tan sa a ou p ap ka retire lajan sou li.', 'Corrija isso e adicione o método novamente. Até lá, você não poderá sacar dinheiro para ele.')];
    const method = t('Método', 'Method', 'Moyen', 'Metòd', 'Método');
    const fix = t('Qué debes corregir', 'What you need to fix', 'Ce que vous devez corriger', 'Sa ou dwe korije', 'O que você precisa corrigir');
    const causes = approved ? [] : reasons.map((r) => rejectionText(r, s.locale));
    await this.send({
      template: approved ? 'PAYOUT_METHOD_VERIFIED' : 'PAYOUT_METHOD_REJECTED', dedupeKey, to: s.email, userId: s.ownerUserId, entityType: 'SELLER_PAYOUT_ACCOUNT', entityId: accountId,
      message: layout({
        locale: s.locale, subject: title, preheader: line, title,
        body: p(`${t('Hola', 'Hi', 'Bonjour', 'Bonjou', 'Olá')} ${esc(s.name)}, ${esc(line.charAt(0).toLowerCase() + line.slice(1))}`)
          + p(`<b>${esc(method)}:</b> ${esc(name)}`)
          + (causes.length ? p(`<b>${esc(fix)}:</b>`) + `<ul style="margin:0 0 14px;padding-left:20px">${causes.map((c) => `<li>${esc(c)}</li>`).join('')}</ul>` : '') + p(esc(next)),
        cta: { label: t('Ver mis métodos de cobro', 'View my payout methods', 'Voir mes moyens de versement', 'Wè metòd peman mwen yo', 'Ver meus métodos de recebimento'), url: `${webUrl()}/vendedor/metodos-cobro` },
        text: [line, `${method}: ${name}`, ...(causes.length ? [`${fix}:`, ...causes.map((c) => `- ${c}`)] : []), next].join('\n'),
      }),
    });
  }

  /** Admin: something in Admin → Capacidad failed, came back or needs an increase. `note` is added to the e-mail only. */
  async capacityAdmin(userId: string, n: LocalizedNotice, dedupeKey: string, note?: Five) {
    const u = await this.userContact(userId);
    if (!u) return;
    const t = tr(u.locale);
    const { title, body, why, todo } = n[u.locale] ?? n.es;
    const [reason, what] = [t(...WHY), t(...TODO)];
    const extra = note ? t(...note) : '';
    await this.send({
      template: 'PLATFORM_CAPACITY_ADMIN', dedupeKey, to: u.email, userId, entityType: 'PLATFORM', entityId: null,
      message: layout({ locale: u.locale, subject: title, preheader: [body, why, todo].filter(Boolean).join(' '), title,
        body: p(esc(body)) + (why ? p(`<strong>${esc(reason)}</strong> ${esc(why)}`) : '') + (todo ? p(`<strong>${esc(what)}</strong> ${esc(todo)}`) : '') + (extra ? p(esc(extra)) : ''),
        cta: { label: t('Ver Capacidad', 'Open Capacity', 'Voir Capacité', 'Wè Kapasite', 'Ver Capacidade'), url: `${webUrl()}/admin/capacidad` }, text: [body, why && `${reason} ${why}`, todo && `${what} ${todo}`, extra].filter(Boolean).join('\n\n') }),
    });
  }

  /** Admin: weekly summary of Admin → Capacidad. */
  async capacityWeekly(userId: string, summary: (l: Locale) => WeeklySummary, dedupeKey: string) {
    const u = await this.userContact(userId);
    if (!u) return;
    const t = tr(u.locale);
    const { title, intro, sections } = summary(u.locale);
    const html = sections.map((s) => `<p style="margin:18px 0 0;font-weight:700">${esc(s.heading)}</p>${rows(s.rows.map(([k, v]) => [k, esc(v)]))}${s.notes.map((x) => p(esc(x))).join('')}`).join('');
    const text = [intro, ...sections.map((s) => [s.heading, ...s.rows.map(([k, v]) => `- ${k}${v ? `: ${v}` : ''}`), ...s.notes].join('\n'))].join('\n\n');
    await this.send({
      template: 'PLATFORM_CAPACITY_WEEKLY', dedupeKey, to: u.email, userId, entityType: 'PLATFORM', entityId: null,
      message: layout({ locale: u.locale, subject: title, preheader: intro, title, body: p(esc(intro)) + html,
        cta: { label: t('Ver Capacidad', 'Open Capacity', 'Voir Capacité', 'Wè Kapasite', 'Ver Capacidade'), url: `${webUrl()}/admin/capacidad` }, text }),
    });
  }

  async orderCancellationEvent(cancellationId: string, event: 'REQUESTED' | 'APPROVED' | 'REJECTED' | 'REFUNDED') {
    const c = await this.db.one(
      `select c.id, c.public_number, c.customer_id, c.seller_id, c.order_id, c.requested_by_role, c.reason_code, c.decision_note, c.note,
              o.public_number as order_number, o.currency_code, coalesce(ssp.display_name, s.slug) as store,
              f.refund_amount::text as refunded, f.public_number as refund_number,
              exists (select 1 from public.shipments sh where sh.seller_order_id = c.seller_order_id and sh.status <> 'CANCELLED' and sh.actual_carrier_code = 'PICKUP' and sh.shipped_at is not null) as at_store
         from public.nx_order_cancellations c join public.orders o on o.id = c.order_id
         join public.sellers s on s.id = c.seller_id left join public.seller_store_profiles ssp on ssp.seller_id = s.id
         left join public.refunds f on f.id = c.refund_id and f.status = 'COMPLETED'
        where c.id = $1`,
      [cancellationId],
    );
    if (!c) return;
    const oref = orderRef(c.order_number);
    const sellerUrl = `${webUrl()}/vendedor/pedidos/${c.order_id}`;
    const customerUrl = `${webUrl()}/cuenta/pedidos/${c.order_id}`;
    const toSeller = async (title: [string, string, string, string, string], line: [string, string, string, string, string], key: string) => {
      const s = await this.sellerContact(c.seller_id);
      if (!s) return;
      const t = tr(s.locale);
      const l = t(...line);
      await this.send({
        template: `ORDER_CANCEL_${key}_SELLER`, dedupeKey: `cancel:${cancellationId}:${key}:seller`, to: s.email, userId: s.ownerUserId,
        entityType: 'ORDER', entityId: c.order_id,
        message: layout({ locale: s.locale, subject: `${t(...title)} (${oref})`, preheader: l, title: t(...title),
          body: p(`${t('Hola', 'Hi', 'Bonjour', 'Bonjou', 'Olá')} ${esc(s.name)}, ${esc(l.charAt(0).toLowerCase() + l.slice(1))}`),
          cta: { label: t('Ver pedido', 'View order', 'Voir la commande', 'Wè kòmand lan', 'Ver pedido'), url: sellerUrl }, text: l }),
      });
    };
    const toCustomer = async (title: [string, string, string, string, string], line: [string, string, string, string, string], key: string, extra?: (t: (es: string, en: string, fr?: string, ht?: string, pt?: string) => string, l: Locale) => string) => {
      const u = await this.userContact(c.customer_id);
      if (!u) return;
      const t = tr(u.locale);
      const l = t(...line);
      await this.send({
        template: key === 'REFUNDED' ? 'REFUND_COMPLETED' : `ORDER_CANCEL_${key}`, dedupeKey: `cancel:${cancellationId}:${key}`, to: u.email, userId: c.customer_id,
        entityType: 'ORDER', entityId: c.order_id,
        message: layout({ locale: u.locale, subject: `${t(...title)} (${oref})`, preheader: l, title: t(...title),
          body: p(`${t('Hola', 'Hi', 'Bonjour', 'Bonjou', 'Olá')} ${esc(u.name)}, ${esc(l.charAt(0).toLowerCase() + l.slice(1))}`) + (extra ? extra(t, u.locale) : ''),
          cta: { label: t('Ver mi pedido', 'View my order', 'Voir ma commande', 'Wè kòmand mwen', 'Ver meu pedido'), url: customerUrl }, text: l }),
      });
    };
    if (event === 'REQUESTED' && c.at_store) {
      await toSeller(['Solicitud de cancelación', 'Cancellation request', 'Demande d’annulation', 'Demann anilasyon', 'Solicitação de cancelamento'],
        [`El cliente pidió cancelar el pedido ${oref}, que está listo para retirar en tu tienda. Acepta o rechaza la solicitud desde el pedido.`,
         `The customer asked to cancel order ${oref}, which is ready to collect at your store. Accept or reject the request from the order.`,
         `Le client a demandé l’annulation de la commande ${oref}, qui est prête à être retirée à votre boutique. Acceptez ou refusez la demande depuis la commande.`,
         `Kliyan an mande anile kòmand ${oref}, ki pare pou yo pran l nan boutik ou. Aksepte oswa refize demann lan nan kòmand lan.`,
         `O cliente pediu para cancelar o pedido ${oref}, que está pronto para retirada na sua loja. Aceite ou recuse a solicitação no pedido.`], 'REQUESTED');
      return;
    }
    if (event === 'APPROVED' && c.at_store) {
      const late = c.reason_code === 'NOT_COLLECTED';
      await toCustomer(['Pedido cancelado', 'Order cancelled', 'Commande annulée', 'Kòmand anile', 'Pedido cancelado'],
        [`Cancelamos tu pedido ${oref} de ${c.store}${late ? ' porque no se retiró en la tienda' : ''}. Ya no puedes retirarlo. Estamos procesando el reembolso completo al mismo medio de pago; te avisaremos cuando se emita.`,
         `We cancelled your order ${oref} from ${c.store}${late ? ' because it was not collected at the store' : ''}. You can no longer collect it. We’re processing the full refund to your original payment method and will let you know when it’s issued.`,
         `Nous avons annulé votre commande ${oref} chez ${c.store}${late ? ' car elle n’a pas été retirée à la boutique' : ''}. Vous ne pouvez plus la retirer. Nous traitons le remboursement complet sur votre moyen de paiement d’origine et vous préviendrons quand il sera effectué.`,
         `Nou anile kòmand ou ${oref} nan ${c.store}${late ? ' paske yo pa t pran l nan boutik la' : ''}. Ou pa ka pran l ankò. N ap trete ranbousman konplè a sou metòd peman orijinal ou epi n ap fè w konnen lè l fèt.`,
         `Cancelamos seu pedido ${oref} de ${c.store}${late ? ' porque ele não foi retirado na loja' : ''}. Você não pode mais retirá-lo. Estamos processando o reembolso total no mesmo meio de pagamento; avisaremos quando for emitido.`], 'APPROVED');
      if (c.requested_by_role !== 'SELLER')
        await toSeller(['Pedido cancelado', 'Order cancelled', 'Commande annulée', 'Kòmand anile', 'Pedido cancelado'],
          [`El pedido ${oref} que esperaba en tu tienda fue cancelado. No lo entregues; el stock volvió a tu inventario.`,
           `Order ${oref}, which was waiting at your store, was cancelled. Don’t hand it over; the stock is back in your inventory.`,
           `La commande ${oref}, qui attendait à votre boutique, a été annulée. Ne la remettez pas ; le stock est de retour dans votre inventaire.`,
           `Kòmand ${oref} ki t ap tann nan boutik ou a anile. Pa bay li; stòk la retounen nan envantè ou.`,
           `O pedido ${oref}, que esperava na sua loja, foi cancelado. Não o entregue; o estoque voltou para o seu inventário.`], 'APPROVED');
      return;
    }
    if (event === 'REQUESTED') {
      await toSeller(['Solicitud de cancelación', 'Cancellation request', 'Demande d’annulation', 'Demann anilasyon', 'Solicitação de cancelamento'],
        [`El cliente pidió cancelar su compra del pedido ${oref} antes del envío. No lo prepares ni lo envíes: acéptala o recházala desde el pedido.`,
         `The customer asked to cancel their purchase in order ${oref} before shipping. Don’t prepare or ship it: accept or reject the request from the order.`, `Le client a demandé l’annulation de son achat de la commande ${oref} avant l’expédition. Ne le préparez pas et ne l’expédiez pas : acceptez ou refusez la demande depuis la commande.`, `Kliyan an mande anile acha li nan kòmand ${oref} anvan li pati. Pa prepare l ni voye l: aksepte oswa refize demann lan nan kòmand lan.`, `O cliente pediu para cancelar a compra do pedido ${oref} antes do envio. Não prepare nem envie: aceite ou recuse a solicitação no pedido.`], 'REQUESTED');
      return;
    }
    if (event === 'REJECTED') {
      await toCustomer(['Cancelación rechazada', 'Cancellation rejected', 'Annulation refusée', 'Anilasyon refize', 'Cancelamento recusado'],
        [`${c.store} no pudo cancelar tu compra del pedido ${oref}${c.decision_note ? `. Motivo: ${c.decision_note}` : ''}. Si ya lo recibes y no lo quieres, puedes pedir una devolución.`,
         `${c.store} couldn’t cancel your purchase in order ${oref}${c.decision_note ? `. Reason: ${c.decision_note}` : ''}. If you receive it and don’t want it, you can request a return.`, `${c.store} n’a pas pu annuler votre achat de la commande ${oref}${c.decision_note ? `. Motif : ${c.decision_note}` : ''}. Si vous le recevez et n’en voulez pas, vous pouvez demander un retour.`, `${c.store} pa t ka anile acha ou nan kòmand ${oref}${c.decision_note ? `. Rezon: ${c.decision_note}` : ''}. Si w resevwa l epi ou pa vle l, ou ka mande yon retou.`, `${c.store} não pôde cancelar sua compra do pedido ${oref}${c.decision_note ? `. Motivo: ${c.decision_note}` : ''}. Se você já recebeu e não quer o produto, pode pedir uma devolução.`], 'REJECTED');
      return;
    }
    if (event === 'APPROVED') {
      await toCustomer(['Pedido cancelado', 'Order cancelled', 'Commande annulée', 'Kòmand anile', 'Pedido cancelado'],
        [`Cancelamos tu compra de ${c.store} en el pedido ${oref}. Estamos procesando el reembolso completo al mismo medio de pago; te avisaremos cuando se emita.`,
         `We cancelled your purchase from ${c.store} in order ${oref}. We’re processing the full refund to your original payment method and will let you know when it’s issued.`, `Nous avons annulé votre achat chez ${c.store} dans la commande ${oref}. Nous traitons le remboursement complet sur votre moyen de paiement d’origine et vous préviendrons quand il sera effectué.`, `Nou anile acha ou nan ${c.store} nan kòmand ${oref}. N ap trete ranbousman konplè a sou metòd peman orijinal ou epi n ap fè w konnen lè l fèt.`, `Cancelamos sua compra de ${c.store} no pedido ${oref}. Estamos processando o reembolso total no mesmo meio de pagamento; avisaremos quando for emitido.`], 'APPROVED');
      if (c.requested_by_role !== 'SELLER')
        await toSeller(['Pedido cancelado', 'Order cancelled', 'Commande annulée', 'Kòmand anile', 'Pedido cancelado'],
          [`La compra del pedido ${oref} fue cancelada antes del envío. No la prepares ni la envíes; el stock volvió a tu inventario.`,
           `The purchase in order ${oref} was cancelled before shipping. Don’t prepare or ship it; the stock is back in your inventory.`, `L’achat de la commande ${oref} a été annulé avant l’expédition. Ne le préparez pas et ne l’expédiez pas ; le stock est de retour dans votre inventaire.`, `Acha nan kòmand ${oref} anile anvan li pati. Pa prepare l ni voye l; stòk la retounen nan envantè ou.`, `A compra do pedido ${oref} foi cancelada antes do envio. Não prepare nem envie; o estoque voltou para o seu inventário.`], 'APPROVED');
      return;
    }
    // The package went through a pickup point (Hub) and never reached the buyer: nothing was cancelled before shipping.
    const hub = { HUB_PACKAGE_LOST: 'LOST', HUB_PACKAGE_RETURNED: 'RETURNED' }[c.reason_code as string];
    const rowsOf = (t: (es: string, en: string, fr?: string, ht?: string, pt?: string) => string, l: Locale) => (c.refund_number ? rows([[t('Reembolso', 'Refund', 'Remboursement', 'Ranbousman', 'Reembolso'), esc(refundRef(c.refund_number))], [t('Monto', 'Amount', 'Montant', 'Montan', 'Valor'), esc(money(c.refunded ?? '0', c.currency_code, l))], [t('Pedido', 'Order', 'Commande', 'Kòmand', 'Pedido'), esc(oref)]]) : '');
    if (hub) {
      const m = (l: Locale) => money(c.refunded ?? '0', c.currency_code, l);
      const lost = hub === 'LOST';
      await toCustomer(['Reembolso realizado', 'Refund issued', 'Remboursement effectué', 'Ranbousman fèt', 'Reembolso realizado'],
        [`Te devolvimos ${m('es')} del pedido ${oref}, al mismo medio de pago, porque ${lost ? 'tu paquete se perdió' : 'tu paquete volvió a la tienda'}. Según tu banco puede tardar de 5 a 10 días hábiles en verse.`,
         `We refunded ${m('en')} of order ${oref} to your original payment method because ${lost ? 'your package was lost' : 'your package went back to the store'}. Depending on your bank it can take 5–10 business days to show.`,
         `Nous vous avons remboursé ${m('fr')} pour la commande ${oref}, sur votre moyen de paiement d’origine, car ${lost ? 'votre colis a été perdu' : 'votre colis est retourné à la boutique'}. Selon votre banque, cela peut prendre 5 à 10 jours ouvrés pour apparaître.`,
         `Nou ranbouse w ${m('ht')} pou kòmand ${oref}, sou metòd peman orijinal ou, paske ${lost ? 'pakè ou a pèdi' : 'pakè ou a tounen nan boutik la'}. Selon bank ou, li ka pran 5 a 10 jou travay pou parèt.`,
         `Devolvemos ${m('pt')} do pedido ${oref}, no mesmo meio de pagamento, porque ${lost ? 'seu pacote foi perdido' : 'seu pacote voltou para a loja'}. Dependendo do seu banco, pode levar de 5 a 10 dias úteis para aparecer.`], 'REFUNDED', rowsOf);
      await toSeller(['Pedido reembolsado al comprador', 'Order refunded to the buyer', 'Commande remboursée à l’acheteur', 'Kòmand ranbouse bay achtè a', 'Pedido reembolsado ao comprador'],
        [`Le devolvimos el dinero al comprador del pedido ${oref} porque ${lost ? 'el paquete se perdió' : 'el paquete volvió a tu tienda'}; tu ingreso de esa venta se anuló. Si te corresponde un abono, lo verás en tu saldo.`,
         `We refunded the buyer of order ${oref} because ${lost ? 'the package was lost' : 'the package went back to your store'}; your earnings from that sale were voided. If a credit is due to you, you will see it in your balance.`,
         `Nous avons remboursé l’acheteur de la commande ${oref} car ${lost ? 'le colis a été perdu' : 'le colis est retourné à votre boutique'} ; vos gains de cette vente ont été annulés. Si un crédit vous est dû, vous le verrez dans votre solde.`,
         `Nou ranbouse achtè kòmand ${oref} la paske ${lost ? 'pakè a pèdi' : 'pakè a tounen nan boutik ou'}; benefis ou sou vant sa a anile. Si nou dwe w yon kredi, w ap wè l nan balans ou.`,
         `Devolvemos o dinheiro ao comprador do pedido ${oref} porque ${lost ? 'o pacote foi perdido' : 'o pacote voltou para a sua loja'}; sua receita dessa venda foi anulada. Se houver um crédito a seu favor, ele aparecerá no seu saldo.`], 'REFUNDED');
      return;
    }
    const s = await this.sellerContact(c.seller_id);
    await toCustomer(['Reembolso realizado', 'Refund issued', 'Remboursement effectué', 'Ranbousman fèt', 'Reembolso realizado'],
      [`Te devolvimos ${money(c.refunded ?? '0', c.currency_code, 'es')} por la cancelación de tu compra del pedido ${oref}, al mismo medio de pago. Según tu banco puede tardar de 5 a 10 días hábiles en verse.`,
       `We refunded ${money(c.refunded ?? '0', c.currency_code, 'en')} for the cancelled purchase in order ${oref} to your original payment method. Depending on your bank it can take 5–10 business days to show.`, `Nous vous avons remboursé ${money(c.refunded ?? '0', c.currency_code, 'fr')} pour l’achat annulé de la commande ${oref}, sur votre moyen de paiement d’origine. Selon votre banque, cela peut prendre 5 à 10 jours ouvrés pour apparaître.`, `Nou ranbouse w ${money(c.refunded ?? '0', c.currency_code, 'ht')} pou acha anile nan kòmand ${oref}, sou metòd peman orijinal ou. Selon bank ou, li ka pran 5 a 10 jou travay pou parèt.`, `Devolvemos ${money(c.refunded ?? '0', c.currency_code, 'pt')} pelo cancelamento da sua compra do pedido ${oref}, no mesmo meio de pagamento. Dependendo do seu banco, pode levar de 5 a 10 dias úteis para aparecer.`], 'REFUNDED',
      rowsOf);
    if (s) await toSeller(['Cancelación reembolsada', 'Cancellation refunded', 'Annulation remboursée', 'Anilasyon ranbouse', 'Cancelamento reembolsado'],
      [`Se reembolsó al cliente la compra cancelada del pedido ${oref}; tu ingreso pendiente de ese pedido se anuló.`,
       `The cancelled purchase in order ${oref} was refunded to the customer; your pending earnings from that order were voided.`, `L’achat annulé de la commande ${oref} a été remboursé au client ; vos gains en attente de cette commande ont été annulés.`, `Acha anile nan kòmand ${oref} ranbouse bay kliyan an; benefis an atant ou pou kòmand sa a anile.`, `A compra cancelada do pedido ${oref} foi reembolsada ao cliente; sua receita pendente desse pedido foi anulada.`], 'REFUNDED');
  }

  async returnEvent(returnId: string, event: 'REQUESTED' | 'IN_TRANSIT' | 'APPROVED' | 'REJECTED' | 'RECEIVED' | 'INSPECTED' | 'REFUNDED' | 'CLOSED_NO_REFUND' | 'LABEL_READY') {
    const r = await this.db.one(
      `select rr.id, rr.public_number, rr.customer_id, rr.seller_id, rr.order_id, rr.currency_code, rr.rejection_detail, rr.seller_comment,
              o.public_number as order_number, coalesce(ssp.display_name, s.slug) as store,
              (select coalesce(sum(f.refund_amount),0)::text from public.refunds f where f.return_request_id = rr.id and f.status = 'COMPLETED') as refunded,
              (select f.public_number from public.refunds f where f.return_request_id = rr.id and f.status = 'COMPLETED' order by f.completed_at desc limit 1) as refund_number,
              (select string_agg(coalesce(ois.product_title,'Producto') || ' ×' || ri.requested_quantity, ', ') from public.return_items ri
                 left join public.order_item_snapshots ois on ois.order_item_id = ri.order_item_id where ri.return_request_id = rr.id) as products,
              sh.carrier, sh.tracking_number
         from public.return_requests rr join public.orders o on o.id = rr.order_id
         join public.sellers s on s.id = rr.seller_id left join public.seller_store_profiles ssp on ssp.seller_id = s.id
         left join public.nx_return_request_shipping sh on sh.return_request_id = rr.id
        where rr.id = $1`,
      [returnId],
    );
    if (!r) return;
    const ref = returnRef(r.public_number);
    const oref = orderRef(r.order_number);
    if (event === 'REQUESTED' || event === 'IN_TRANSIT') {
      const s = await this.sellerContact(r.seller_id);
      if (!s) return;
      const t = tr(s.locale);
      const [title, line] =
        event === 'REQUESTED'
          ? [t('Nueva solicitud de devolución', 'New return request', 'Nouvelle demande de retour', 'Nouvo demann retou', 'Nova solicitação de devolução'), t(`Un cliente pidió devolver productos del pedido ${oref}: ${r.products}. Revísala y apruébala o recházala.`, `A customer asked to return items from order ${oref}: ${r.products}. Review it and approve or reject it.`, `Un client a demandé à retourner des articles de la commande ${oref} : ${r.products}. Examinez-la puis approuvez-la ou refusez-la.`, `Yon kliyan mande retounen atik nan kòmand ${oref}: ${r.products}. Revize l epi apwouve oswa refize l.`, `Um cliente pediu para devolver produtos do pedido ${oref}: ${r.products}. Analise e aprove ou recuse.`)]
          : [t('El cliente envió la devolución', 'The customer shipped the return', 'Le client a expédié le retour', 'Kliyan an voye retou a', 'O cliente enviou a devolução'), t(`El cliente despachó la devolución ${ref} con ${r.carrier}${r.tracking_number ? ` (guía ${r.tracking_number})` : ''}. Márcala como recibida cuando llegue.`, `The customer shipped return ${ref} with ${r.carrier}${r.tracking_number ? ` (tracking ${r.tracking_number})` : ''}. Mark it as received when it arrives.`, `Le client a expédié le retour ${ref} avec ${r.carrier}${r.tracking_number ? ` (suivi ${r.tracking_number})` : ''}. Marquez-le comme reçu à son arrivée.`, `Kliyan an voye retou ${ref} ak ${r.carrier}${r.tracking_number ? ` (swivi ${r.tracking_number})` : ''}. Make l resevwa lè l rive.`, `O cliente despachou a devolução ${ref} com ${r.carrier}${r.tracking_number ? ` (rastreio ${r.tracking_number})` : ''}. Marque como recebida quando chegar.`)];
      await this.send({
        template: `RETURN_${event}_SELLER`,
        dedupeKey: `return:${returnId}:${event}:seller`,
        to: s.email,
        userId: s.ownerUserId,
        entityType: 'RETURN_REQUEST',
        entityId: returnId,
        message: layout({
          locale: s.locale,
          subject: `${title} (${ref})`,
          preheader: line,
          title,
          body: p(`${t('Hola', 'Hi', 'Bonjour', 'Bonjou', 'Olá')} ${esc(s.name)}, ${esc(line.charAt(0).toLowerCase() + line.slice(1))}`),
          cta: { label: t('Ver devolución', 'View return', 'Voir le retour', 'Wè retou a', 'Ver devolução'), url: `${webUrl()}/vendedor/devoluciones/${returnId}` },
          text: line,
        }),
      });
      return;
    }
    const u = await this.userContact(r.customer_id);
    if (!u) return;
    const t = tr(u.locale);
    const amount = money(r.refunded, r.currency_code, u.locale);
    const copy: Record<string, [string, string]> = {
      APPROVED: [t('Devolución aprobada', 'Return approved', 'Retour approuvé', 'Retou apwouve', 'Devolução aprovada'), t(`${r.store} aprobó tu devolución ${ref}. Envía el paquete a la dirección que verás en la solicitud y registra la guía.`, `${r.store} approved your return ${ref}. Ship the package to the address shown in the request and add the tracking number.`, `${r.store} a approuvé votre retour ${ref}. Expédiez le colis à l’adresse indiquée dans la demande et ajoutez le numéro de suivi.`, `${r.store} apwouve retou ${ref} ou. Voye koli a nan adrès ki nan demann lan epi ajoute nimewo swivi a.`, `${r.store} aprovou sua devolução ${ref}. Envie o pacote para o endereço que aparece na solicitação e registre o código de rastreio.`)],
      REJECTED: [t('Devolución rechazada', 'Return rejected', 'Retour refusé', 'Retou refize', 'Devolução recusada'), t(`${r.store} rechazó tu devolución ${ref}.${r.rejection_detail ? ` Motivo: ${r.rejection_detail}` : ''} Si no estás de acuerdo, abre un reporte en el centro de ayuda.`, `${r.store} rejected your return ${ref}.${r.rejection_detail ? ` Reason: ${r.rejection_detail}` : ''} If you disagree, open a report in the help center.`, `${r.store} a refusé votre retour ${ref}.${r.rejection_detail ? ` Motif : ${r.rejection_detail}` : ''} Si vous n’êtes pas d’accord, ouvrez un signalement dans le centre d’aide.`, `${r.store} refize retou ${ref} ou.${r.rejection_detail ? ` Rezon: ${r.rejection_detail}` : ''} Si w pa dakò, louvri yon rapò nan sant èd la.`, `${r.store} recusou sua devolução ${ref}.${r.rejection_detail ? ` Motivo: ${r.rejection_detail}` : ''} Se não concordar, abra um chamado na central de ajuda.`)],
      RECEIVED: [t('La tienda recibió tu devolución', 'The store received your return', 'La boutique a reçu votre retour', 'Boutik la resevwa retou ou', 'A loja recebeu sua devolução'), t(`${r.store} recibió el paquete de la devolución ${ref} y lo está revisando.`, `${r.store} received the package for return ${ref} and is checking it.`, `${r.store} a reçu le colis du retour ${ref} et le vérifie.`, `${r.store} resevwa koli retou ${ref} a epi l ap verifye l.`, `${r.store} recebeu o pacote da devolução ${ref} e está conferindo.`)],
      INSPECTED: [t('Devolución revisada', 'Return checked', 'Retour vérifié', 'Retou verifye', 'Devolução conferida'), t(`${r.store} revisó los productos de la devolución ${ref}. Procesaremos tu reembolso en breve.`, `${r.store} checked the items of return ${ref}. We will process your refund shortly.`, `${r.store} a vérifié les articles du retour ${ref}. Nous allons traiter votre remboursement sous peu.`, `${r.store} verifye atik retou ${ref} yo. N ap trete ranbousman ou talè.`, `${r.store} conferiu os produtos da devolução ${ref}. Processaremos seu reembolso em breve.`)],
      REFUNDED: [t('Reembolso realizado', 'Refund issued', 'Remboursement effectué', 'Ranbousman fèt', 'Reembolso realizado'), t(`Te devolvimos ${amount} por la devolución ${ref} al mismo medio de pago. Según tu banco puede tardar de 5 a 10 días hábiles en verse.`, `We refunded ${amount} for return ${ref} to your original payment method. Depending on your bank it can take 5–10 business days to show.`, `Nous vous avons remboursé ${amount} pour le retour ${ref}, sur votre moyen de paiement d’origine. Selon votre banque, cela peut prendre 5 à 10 jours ouvrés pour apparaître.`, `Nou ranbouse w ${amount} pou retou ${ref}, sou metòd peman orijinal ou. Selon bank ou, li ka pran 5 a 10 jou travay pou parèt.`, `Devolvemos ${amount} pela devolução ${ref} no mesmo meio de pagamento. Dependendo do seu banco, pode levar de 5 a 10 dias úteis para aparecer.`)],
      LABEL_READY: [t('Tu etiqueta de devolución está lista', 'Your return label is ready', 'Votre étiquette de retour est prête', 'Etikèt retou ou pare', 'Sua etiqueta de devolução está pronta'), t(`Descarga la etiqueta prepagada de la devolución ${ref}, pégala en el paquete y entrégalo a la transportadora. No tienes que pagar el envío.`, `Download the prepaid label for return ${ref}, stick it on the package and hand it to the carrier. You don’t pay for shipping.`, `Téléchargez l’étiquette prépayée du retour ${ref}, collez-la sur le colis et remettez-le au transporteur. Vous ne payez pas l’envoi.`, `Telechaje etikèt prepeye retou ${ref} a, kole l sou koli a epi remèt li bay transpòtè a. Ou pa peye livrezon an.`, `Baixe a etiqueta pré-paga da devolução ${ref}, cole no pacote e entregue à transportadora. Você não precisa pagar o frete.`)],
      CLOSED_NO_REFUND: [t('Devolución cerrada', 'Return closed', 'Retour clôturé', 'Retou fèmen', 'Devolução encerrada'), t(`La revisión de la devolución ${ref} no aceptó unidades para reembolso. Si tienes dudas, abre un reporte en el centro de ayuda.`, `The inspection of return ${ref} accepted no units for a refund. If you have questions, open a report in the help center.`, `L’inspection du retour ${ref} n’a accepté aucune unité pour remboursement. Pour toute question, ouvrez un signalement dans le centre d’aide.`, `Enspeksyon retou ${ref} a pa aksepte okenn inite pou ranbouse. Si w gen kesyon, louvri yon rapò nan sant èd la.`, `A conferência da devolução ${ref} não aceitou unidades para reembolso. Se tiver dúvidas, abra um chamado na central de ajuda.`)],
    };
    const [title, line] = copy[event];
    await this.send({
      template: event === 'REFUNDED' ? 'REFUND_COMPLETED' : `RETURN_${event}`,
      dedupeKey: `return:${returnId}:${event}`,
      to: u.email,
      userId: r.customer_id,
      entityType: 'RETURN_REQUEST',
      entityId: returnId,
      message: layout({
        locale: u.locale,
        subject: `${title} (${ref})`,
        preheader: line,
        title,
        body: p(`${t('Hola', 'Hi', 'Bonjour', 'Bonjou', 'Olá')} ${esc(u.name)}, ${esc(line.charAt(0).toLowerCase() + line.slice(1))}`) +
          (event === 'REFUNDED' && r.refund_number ? rows([[t('Reembolso', 'Refund', 'Remboursement', 'Ranbousman', 'Reembolso'), esc(refundRef(r.refund_number))], [t('Monto', 'Amount', 'Montant', 'Montan', 'Valor'), esc(amount)], [t('Pedido', 'Order', 'Commande', 'Kòmand', 'Pedido'), esc(oref)]]) : ''),
        cta: { label: event === 'LABEL_READY' ? t('Descargar etiqueta', 'Download label', 'Télécharger l’étiquette', 'Telechaje etikèt', 'Baixar etiqueta') : t('Ver mi devolución', 'View my return', 'Voir mon retour', 'Wè retou mwen', 'Ver minha devolução'), url: `${webUrl()}/cuenta/devoluciones/${returnId}` },
        text: line,
      }),
    });
    if (event === 'REFUNDED') {
      const s = await this.sellerContact(r.seller_id);
      if (s) {
        const ts = tr(s.locale);
        const line2 = ts(`Se reembolsaron ${money(r.refunded, r.currency_code, s.locale)} al cliente por la devolución ${ref}; el monto correspondiente se descontó de tu balance.`, `${money(r.refunded, r.currency_code, s.locale)} was refunded to the customer for return ${ref}; your share was deducted from your balance.`, `${money(r.refunded, r.currency_code, s.locale)} ont été remboursés au client pour le retour ${ref} ; votre part a été déduite de votre solde.`, `${money(r.refunded, r.currency_code, s.locale)} ranbouse bay kliyan an pou retou ${ref}; pati pa w la retire sou balans ou.`);
        await this.send({
          template: 'REFUND_COMPLETED_SELLER',
          dedupeKey: `return:${returnId}:REFUNDED:seller`,
          to: s.email,
          userId: s.ownerUserId,
          entityType: 'RETURN_REQUEST',
          entityId: returnId,
          message: layout({
            locale: s.locale,
            subject: `${ts('Reembolso de devolución', 'Return refund', 'Remboursement de retour', 'Ranbousman retou')} (${ref})`,
            preheader: line2,
            title: ts('Reembolso de devolución', 'Return refund', 'Remboursement de retour', 'Ranbousman retou'),
            body: p(`${ts('Hola', 'Hi', 'Bonjour', 'Bonjou')} ${esc(s.name)}, ${esc(line2.charAt(0).toLowerCase() + line2.slice(1))}`),
            cta: { label: ts('Ver devolución', 'View return', 'Voir le retour', 'Wè retou a'), url: `${webUrl()}/vendedor/devoluciones/${returnId}` },
            text: line2,
          }),
        });
      }
    }
  }

  // ------------------------------------------------------------------ account deletion

  async accountDeletionEvent(requestId: string, event: 'REQUESTED' | 'REJECTED') {
    const r = await this.db.one(`select user_id, email_snapshot, decision_note from public.nx_account_deletion_requests where id = $1`, [requestId]);
    if (!r?.user_id) return;
    const u = await this.userContact(r.user_id);
    if (!u) return;
    const t = tr(u.locale);
    const [title, line] =
      event === 'REQUESTED'
        ? [t('Recibimos tu solicitud para eliminar la cuenta', 'We received your account deletion request', 'Nous avons reçu votre demande de suppression de compte', 'Nou resevwa demann ou pou efase kont ou', 'Recebemos sua solicitação para excluir a conta'),
           t('Nuestro equipo la revisará en un máximo de 3 días hábiles. Mientras tanto puedes cancelarla desde Seguridad.', 'Our team will review it within 3 business days. Meanwhile you can cancel it from Security.', 'Notre équipe l’examinera sous 3 jours ouvrés. En attendant, vous pouvez l’annuler depuis Sécurité.', 'Ekip nou an ap revize l nan 3 jou travay. Pandan tan sa a ou ka anile l nan Sekirite.', 'Nossa equipe vai analisá-la em até 3 dias úteis. Enquanto isso, você pode cancelá-la em Segurança.')]
        : [t('No pudimos eliminar tu cuenta', 'We could not delete your account', 'Nous n’avons pas pu supprimer votre compte', 'Nou pa t ka efase kont ou', 'Não conseguimos excluir sua conta'),
           t(`Tu solicitud de eliminación fue rechazada.${r.decision_note ? ` Motivo: ${r.decision_note}` : ''}`, `Your deletion request was rejected.${r.decision_note ? ` Reason: ${r.decision_note}` : ''}`, `Votre demande de suppression a été refusée.${r.decision_note ? ` Motif : ${r.decision_note}` : ''}`, `Demann efasman ou refize.${r.decision_note ? ` Rezon: ${r.decision_note}` : ''}`, `Sua solicitação de exclusão foi recusada.${r.decision_note ? ` Motivo: ${r.decision_note}` : ''}`)];
    await this.send({
      template: `ACCOUNT_DELETION_${event}`,
      dedupeKey: `account-deletion:${requestId}:${event}`,
      to: u.email,
      userId: r.user_id,
      entityType: 'ACCOUNT_DELETION',
      entityId: requestId,
      message: layout({
        locale: u.locale,
        subject: title,
        preheader: line,
        title,
        body: p(`${t('Hola', 'Hi', 'Bonjour', 'Bonjou', 'Olá')} ${esc(u.name)}, ${esc(line.charAt(0).toLowerCase() + line.slice(1))}`),
        cta: { label: t('Ir a Seguridad', 'Go to Security', 'Aller à Sécurité', 'Ale nan Sekirite', 'Ir para Segurança'), url: `${webUrl()}/cuenta/seguridad` },
        text: line,
      }),
    });
  }

  /** Last e-mail to the address the account had (the account itself no longer exists). */
  async accountDeleted(email: string, name: string | null, locale: Locale, requestId: string) {
    const t = tr(locale);
    const line = t(`Eliminamos tu cuenta de ${brand()} y tus datos personales. Los registros de compras que la ley nos obliga a conservar quedaron anónimos.`,
                   `We deleted your ${brand()} account and your personal data. Purchase records we are legally required to keep are now anonymous.`, `Nous avons supprimé votre compte ${brand()} et vos données personnelles. Les traces d’achat que la loi nous oblige à conserver sont désormais anonymes.`, `Nou efase kont ${brand()} ou ak done pèsonèl ou. Dosye acha lalwa oblije nou kenbe yo vin san non kounye a.`, `Excluímos sua conta da ${brand()} e seus dados pessoais. Os registros de compras que a lei nos obriga a manter ficaram anônimos.`);
    await this.send({
      template: 'ACCOUNT_DELETED',
      dedupeKey: `account-deletion:${requestId}:DELETED`,
      to: email,
      userId: null,
      entityType: 'ACCOUNT_DELETION',
      entityId: requestId,
      message: layout({
        locale,
        subject: t('Tu cuenta fue eliminada', 'Your account was deleted', 'Votre compte a été supprimé', 'Kont ou efase', 'Sua conta foi excluída'),
        preheader: line,
        title: t('Cuenta eliminada', 'Account deleted', 'Compte supprimé', 'Kont efase', 'Conta excluída'),
        body: p(`${t('Hola', 'Hi', 'Bonjour', 'Bonjou', 'Olá')}${name ? ` ${esc(name)}` : ''}, ${esc(line.charAt(0).toLowerCase() + line.slice(1))}`) +
          p(t(`Gracias por haber sido parte de ${brandHtml()}. Si cambias de opinión, puedes crear una cuenta nueva cuando quieras.`, `Thank you for being part of ${brandHtml()}. If you change your mind, you can create a new account at any time.`, `Merci d’avoir fait partie de ${brandHtml()}. Si vous changez d’avis, vous pouvez créer un nouveau compte à tout moment.`, `Mèsi paske w te fè pati ${brandHtml()}. Si w chanje lide, ou ka kreye yon nouvo kont nenpòt lè.`, `Obrigado por ter feito parte da ${brandHtml()}. Se mudar de ideia, pode criar uma nova conta quando quiser.`)),
        text: line,
      }),
    });
  }

  // ------------------------------------------------------------------ support

  private async ticket(ticketId: string) {
    const tk = await this.db.one(`select requester_user_id, public_number, subject from public.support_tickets where id = $1`, [ticketId]);
    if (!tk?.requester_user_id) return null;
    const u = await this.userContact(tk.requester_user_id);
    return u ? { tk, u, code: ticketRef(tk.public_number) } : null;
  }

  /**
   * Support request from a visitor without an account (or who can't sign in): it goes to the
   * support inbox with Reply-To set to the visitor, so the team answers by e-mail. Nothing is sent
   * to the visitor's address, so the public form can't be used to e-mail third parties.
   */
  async guestSupportRequest(i: { id: string; name: string; email: string; category: string; priority: string; subject: string; description: string; url?: string; orderNumber?: string; storeName?: string; platform?: string; locale: string }) {
    const to = mailRuntime.supportEmail || config.mailReplyTo;
    if (!to) return 'SKIPPED';
    const html = [
      p(`<b>${esc(i.subject)}</b>`),
      rows([
        ['Nombre', esc(i.name)], ['Correo', esc(i.email)], ['Tipo', esc(i.category)], ['Prioridad', esc(i.priority)], ['Idioma', esc(i.locale)],
        ...(i.orderNumber ? [['Pedido', esc(i.orderNumber)] as [string, string]] : []),
        ...(i.storeName ? [['Tienda', esc(i.storeName)] as [string, string]] : []),
        ...(i.url ? [['URL', esc(i.url)] as [string, string]] : []),
        ...(i.platform ? [['Plataforma', esc(i.platform)] as [string, string]] : []),
      ]),
      p(esc(i.description).replace(/\n/g, '<br>')),
      p('Responde a este correo para contestar directamente a la persona (sin cuenta en el marketplace).'),
    ].join('');
    return this.send({
      template: 'SUPPORT_GUEST_REQUEST',
      dedupeKey: `guest-support:${i.id}`,
      to,
      replyTo: i.email,
      entityType: 'SUPPORT_GUEST_REQUEST',
      message: layout({
        locale: 'es',
        subject: `[Soporte · sin cuenta] ${i.subject}`.slice(0, 180),
        preheader: `${i.name} <${i.email}>`,
        title: 'Consulta de soporte sin cuenta',
        body: html,
        text: `${i.name} <${i.email}>\n${i.category} · ${i.priority}\n${i.subject}\n\n${i.description}${i.orderNumber ? `\nPedido: ${i.orderNumber}` : ''}${i.storeName ? `\nTienda: ${i.storeName}` : ''}${i.url ? `\nURL: ${i.url}` : ''}`,
      }),
    });
  }

  async supportTicketCreated(ticketId: string) {
    const x = await this.ticket(ticketId);
    if (!x) return;
    const t = tr(x.u.locale);
    await this.send({
      template: 'SUPPORT_TICKET_CREATED',
      dedupeKey: `ticket-created:${ticketId}`,
      to: x.u.email,
      userId: x.tk.requester_user_id,
      entityType: 'SUPPORT_TICKET',
      entityId: ticketId,
      message: layout({
        locale: x.u.locale,
        subject: t(`Recibimos tu reporte ${x.code}`, `We received your report ${x.code}`, `Nous avons reçu votre signalement ${x.code}`, `Nou resevwa rapò ou ${x.code}`, `Recebemos seu chamado ${x.code}`),
        preheader: t('Nuestro equipo lo revisará pronto.', 'Our team will review it shortly.', 'Notre équipe l’examinera sous peu.', 'Ekip nou an ap revize l talè.', 'Nossa equipe vai analisá-lo em breve.'),
        title: t('Reporte recibido', 'Report received', 'Signalement reçu', 'Rapò resevwa', 'Chamado recebido'),
        body: p(t(`Hola ${esc(x.u.name)}, recibimos tu reporte <b>«${esc(x.tk.subject)}»</b>. Tu código de seguimiento es <b>${x.code}</b>. Te escribiremos cuando tengamos novedades.`,
                  `Hi ${esc(x.u.name)}, we received your report <b>“${esc(x.tk.subject)}”</b>. Your tracking code is <b>${x.code}</b>. We’ll write back when we have news.`, `Bonjour ${esc(x.u.name)}, nous avons reçu votre signalement <b>« ${esc(x.tk.subject)} »</b>. Votre code de suivi est <b>${x.code}</b>. Nous vous écrirons dès que nous aurons du nouveau.`, `Bonjou ${esc(x.u.name)}, nou resevwa rapò ou <b>«${esc(x.tk.subject)}»</b>. Kòd swivi ou se <b>${x.code}</b>. N ap ekri w lè nou gen nouvèl.`, `Olá ${esc(x.u.name)}, recebemos seu chamado <b>«${esc(x.tk.subject)}»</b>. Seu código de acompanhamento é <b>${x.code}</b>. Escreveremos quando houver novidades.`)),
        cta: { label: t('Ver mis reportes', 'View my reports', 'Voir mes signalements', 'Wè rapò mwen yo', 'Ver meus chamados'), url: `${webUrl()}/cuenta/reportes` },
        text: `${x.code}: ${x.tk.subject}`,
      }),
    });
  }

  async supportReply(ticketId: string, body: string) {
    const x = await this.ticket(ticketId);
    if (!x) return;
    const t = tr(x.u.locale);
    await this.send({
      template: 'SUPPORT_REPLY',
      dedupeKey: `ticket-reply:${ticketId}:${randomUUID()}`,
      to: x.u.email,
      userId: x.tk.requester_user_id,
      entityType: 'SUPPORT_TICKET',
      entityId: ticketId,
      message: layout({
        locale: x.u.locale,
        subject: t(`Respuesta a tu reporte ${x.code}`, `Reply to your report ${x.code}`, `Réponse à votre signalement ${x.code}`, `Repons pou rapò ou ${x.code}`, `Resposta ao seu chamado ${x.code}`),
        preheader: body.slice(0, 120),
        title: t('Tienes una respuesta de soporte', 'You have a reply from support', 'Vous avez une réponse du support', 'Ou gen yon repons sipò', 'Você tem uma resposta do suporte'),
        body:
          p(t(`Hola ${esc(x.u.name)}, nuestro equipo respondió tu reporte <b>«${esc(x.tk.subject)}»</b>:`, `Hi ${esc(x.u.name)}, our team replied to your report <b>“${esc(x.tk.subject)}”</b>:`, `Bonjour ${esc(x.u.name)}, notre équipe a répondu à votre signalement <b>« ${esc(x.tk.subject)} »</b> :`, `Bonjou ${esc(x.u.name)}, ekip nou an reponn rapò ou <b>«${esc(x.tk.subject)}»</b>:`, `Olá ${esc(x.u.name)}, nossa equipe respondeu seu chamado <b>«${esc(x.tk.subject)}»</b>:`)) +
          `<div style="margin:0 0 16px;padding:14px 16px;background:#f1f6ff;border-left:4px solid #0a6cf5;border-radius:8px;white-space:pre-wrap">${esc(body.trim())}</div>`,
        cta: { label: t('Responder', 'Reply', 'Réponse', 'Repons', 'Responder'), url: `${webUrl()}/cuenta/reportes` },
        text: `${x.code}:\n\n${body.trim()}`,
      }),
    });
  }

  async supportStatusChanged(ticketId: string, status: string) {
    if (!['RESOLVED', 'CLOSED'].includes(status)) return;
    const x = await this.ticket(ticketId);
    if (!x) return;
    const t = tr(x.u.locale);
    const resolved = status === 'RESOLVED';
    const word = resolved ? t('resuelto', 'resolved', 'résolu', 'rezoud', 'resolvido') : t('cerrado', 'closed', 'clôturé', 'fèmen', 'encerrado');
    await this.send({
      template: `SUPPORT_${status}`,
      dedupeKey: `ticket-status:${ticketId}:${status}`,
      to: x.u.email,
      userId: x.tk.requester_user_id,
      entityType: 'SUPPORT_TICKET',
      entityId: ticketId,
      message: layout({
        locale: x.u.locale,
        subject: t(`Tu reporte ${x.code} fue ${word}`, `Your report ${x.code} was ${word}`, `Votre signalement ${x.code} a été ${word}`, `Rapò ou ${x.code} ${word}`, `Seu chamado ${x.code} foi ${word}`),
        preheader: t('Gracias por ayudarnos a mejorar.', 'Thanks for helping us improve.', 'Merci de nous aider à nous améliorer.', 'Mèsi paske w ede nou amelyore.', 'Obrigado por nos ajudar a melhorar.'),
        title: resolved ? t('Reporte resuelto', 'Report resolved', 'Signalement résolu', 'Rapò rezoud', 'Chamado resolvido') : t('Reporte cerrado', 'Report closed', 'Signalement clôturé', 'Rapò fèmen', 'Chamado encerrado'),
        body: p(t(`Hola ${esc(x.u.name)}, marcamos tu reporte <b>«${esc(x.tk.subject)}»</b> (${x.code}) como ${word}. Si el problema continúa, puedes responder desde tus reportes.${resolved ? ' Cuéntanos cómo te atendimos: puedes calificar la atención en el reporte.' : ''}`,
                  `Hi ${esc(x.u.name)}, we marked your report <b>“${esc(x.tk.subject)}”</b> (${x.code}) as ${word}. If the problem continues, you can reply from your reports.${resolved ? ' Tell us how we did: you can rate the help on the report.' : ''}`, `Bonjour ${esc(x.u.name)}, nous avons marqué votre signalement <b>« ${esc(x.tk.subject)} »</b> (${x.code}) comme ${word}. Si le problème persiste, vous pouvez répondre depuis vos signalements.${resolved ? ' Dites-nous comment nous vous avons aidé : vous pouvez noter l’assistance dans le signalement.' : ''}`, `Bonjou ${esc(x.u.name)}, nou make rapò ou <b>«${esc(x.tk.subject)}»</b> (${x.code}) kòm ${word}. Si pwoblèm nan kontinye, ou ka reponn nan rapò ou yo.${resolved ? ' Di nou kijan nou te ede w: ou ka bay nòt sèvis la nan rapò a.' : ''}`, `Olá ${esc(x.u.name)}, marcamos seu chamado <b>«${esc(x.tk.subject)}»</b> (${x.code}) como ${word}. Se o problema continuar, você pode responder em seus chamados.${resolved ? ' Conte como foi o atendimento: você pode avaliá-lo no chamado.' : ''}`)),
        cta: resolved
          ? { label: t('Calificar la atención', 'Rate the help', 'Noter l’assistance', 'Bay nòt sèvis la', 'Avaliar o atendimento'), url: `${webUrl()}/cuenta/reportes?r=${ticketId}` }
          : { label: t('Ver mis reportes', 'View my reports', 'Voir mes signalements', 'Wè rapò mwen yo', 'Ver meus chamados'), url: `${webUrl()}/cuenta/reportes` },
        text: `${x.code}: ${word}`,
      }),
    });
  }
}

function countryName(code: string | null | undefined, l: Locale) {
  if (!code) return null;
  if (l === 'ht' && HT_COUNTRIES[code]) return HT_COUNTRIES[code];
  try {
    return new Intl.DisplayNames([intlLocale(l)], { type: 'region' }).of(code) ?? code;
  } catch {
    return code;
  }
}
