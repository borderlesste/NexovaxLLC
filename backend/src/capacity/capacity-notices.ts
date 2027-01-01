import { intlLocale, mailDate, money, type Locale } from '../mail/mail.templates';
import type { CapacitySettings } from './capacity-settings';
import { RESOURCES, type CapacityState, type Subject } from './capacity-state';

/** `why`: what caused it, when it is known. `todo`: what to do and what it costs, when there is something to do. */
export type Notice = { title: string; body: string; why?: string; todo?: string };
export type LocalizedNotice = Record<Locale, Notice>;
/** A text in es, en, fr, ht and pt, in this order. */
export type Five = [string, string, string, string, string];
const LANGS: Locale[] = ['es', 'en', 'fr', 'ht', 'pt'];
export const each = (f: (l: Locale) => string) => LANGS.map(f) as Five;
export const pick = (t: Five, l: Locale) => t[LANGS.indexOf(l)];

/** Why something is busy and what to do about it (capacity-causes.ts). `more`: it is real use, so a bigger plan is the answer. */
export type Explained = { why: Five; todo: Five; more: boolean };
export const WHY: Five = ['Por qué:', 'Why:', 'Pourquoi :', 'Poukisa:', 'Por quê:'];
export const TODO: Five = ['Qué hacer:', 'What to do:', 'Que faire :', 'Sa pou fè:', 'O que fazer:'];

/** Names of what is watched, as the page calls them: es, en, fr, ht, pt. */
const NAMES: Record<Subject, Five> = {
  MEMORY: ['Memoria del servidor', 'Server memory', 'Mémoire du serveur', 'Memwa sèvè a', 'Memória do servidor'],
  CPU: ['Procesador', 'Processor', 'Processeur', 'Pwosesè', 'Processador'],
  DB_CONNECTIONS: ['Conexiones a la base de datos', 'Database connections', 'Connexions à la base de données', 'Koneksyon ak baz done a', 'Conexões com o banco de dados'],
  EMAILS_DAY: ['Correos por día', 'E-mails per day', 'E-mails par jour', 'Imèl pa jou', 'E-mails por dia'],
  EMAILS_MONTH: ['Correos por mes', 'E-mails per month', 'E-mails par mois', 'Imèl pa mwa', 'E-mails por mês'],
  DB_SIZE: ['Espacio de la base de datos', 'Database space', 'Espace de la base de données', 'Espas baz done a', 'Espaço do banco de dados'],
  STORAGE: ['Fotos, videos y archivos', 'Photos, videos and files', 'Photos, vidéos et fichiers', 'Foto, videyo ak fichye', 'Fotos, vídeos e arquivos'],
  WEB: ['Página web', 'Website', 'Site web', 'Sit entènèt', 'Página web'],
  PAYMENTS: ['Pagos', 'Payments', 'Paiements', 'Peman', 'Pagamentos'],
  DATABASE: ['Base de datos', 'Database', 'Base de données', 'Baz done', 'Banco de dados'],
  EMAIL: ['Correos', 'E-mails', 'E-mails', 'Imèl', 'E-mails'],
  MESSAGING: ['Mensajes', 'Messages', 'Messages', 'Mesaj', 'Mensagens'],
  SHIPPING: ['Envíos y guías', 'Shipping and labels', 'Envois et étiquettes', 'Livrezon ak etikèt', 'Envios e etiquetas'],
  JOBS: ['Tareas automáticas', 'Automatic tasks', 'Tâches automatiques', 'Travay otomatik', 'Tarefas automáticas'],
};

const build = (title: Five, body: Five, todo?: Five, why?: Five): LocalizedNotice =>
  Object.fromEntries(LANGS.map((l, i) => [l, { title: title[i], body: body[i], ...(why ? { why: why[i] } : {}), ...(todo ? { todo: todo[i] } : {}) }])) as LocalizedNotice;

export const number = (v: number, l: Locale) => new Intl.NumberFormat(intlLocale(l), { maximumFractionDigits: 1 }).format(v);
/** 512 MB, 2 GB, 1.5 GB. */
export const size = (mb: number, l: Locale) => (mb >= 1024 ? `${number(mb / 1024, l)} GB` : `${number(mb, l)} MB`);

/** «35 min», «3 h 20 min», «2 días». */
export function duration(minutes: number, l: Locale): string {
  const m = Math.max(1, Math.round(minutes));
  if (m < 60) return `${m} min`;
  if (m < 48 * 60) return m % 60 ? `${Math.floor(m / 60)} h ${m % 60} min` : `${m / 60} h`;
  return `${Math.round(m / 1440)} ${pick(['días', 'days', 'jours', 'jou', 'dias'], l)}`;
}

/** `serverMb`: memory of the server of now, to know whether the next one in the settings is really bigger. */
export type Plan = Pick<CapacitySettings, 'next'> & { serverMb: number | null };

/** Added where the settings do not hold the price. */
const SEE_PRICE: Five = ['Mira allí el precio antes de cambiar.', 'Check the price there before changing.', 'Vérifiez-y le prix avant de changer.', 'Gade pri a la anvan ou chanje.', 'Veja o preço lá antes de mudar.'];
const seePrice = (t: Five) => t.map((x, i) => `${x} ${SEE_PRICE[i]}`) as Five;

/** What to do about a resource that is close to its limit, with the price of the next plan or where to see it (the same advice as the page). */
export function advice(subject: Subject, { next, serverMb }: Plan): Five {
  const bigger = serverMb !== null && next.serverMemoryMb > serverMb;
  switch (subject) {
    case 'MEMORY':
      if (!bigger)
        return seePrice(['Pasar al siguiente tamaño del servidor en Render.', 'Move to the next server size in Render.', 'Passer à la taille de serveur supérieure dans Render.', 'Pase nan pwochen gwosè sèvè a nan Render.', 'Passar para o próximo tamanho de servidor no Render.']);
      return each((l) => {
        const [a, b, c] = [size(serverMb, l), size(next.serverMemoryMb, l), money(next.serverMonthlyUsd, 'USD', l)];
        return pick([`Pasar el servidor de ${a} a ${b} en Render. Cuesta ${c} al mes.`, `Move the server from ${a} to ${b} in Render. It costs ${c} a month.`, `Passer le serveur de ${a} à ${b} dans Render. Coût : ${c} par mois.`,
          `Fè sèvè a pase de ${a} a ${b} nan Render. Li koute ${c} pa mwa.`, `Passar o servidor de ${a} para ${b} no Render. Custa ${c} por mês.`], l);
      });
    case 'CPU': {
      const todo: Five = ['Pasar a un servidor con más procesador en Render.', 'Move to a server with more processor in Render.', 'Passer à un serveur avec plus de processeur dans Render.', 'Pase nan yon sèvè ki gen plis pwosesè nan Render.', 'Passar para um servidor com mais processador no Render.'];
      if (!bigger) return seePrice(todo);
      return each((l) => {
        const [b, c] = [size(next.serverMemoryMb, l), money(next.serverMonthlyUsd, 'USD', l)];
        return `${pick(todo, l)} ${pick([`El siguiente, con ${b} de memoria, cuesta ${c} al mes.`, `The next one, with ${b} of memory, costs ${c} a month.`, `Le suivant, avec ${b} de mémoire, coûte ${c} par mois.`,
          `Pwochen an, ak ${b} memwa, koute ${c} pa mwa.`, `O próximo, com ${b} de memória, custa ${c} por mês.`], l)}`;
      });
    }
    case 'DB_CONNECTIONS':
      return seePrice(['Pasar a un plan de Supabase con más conexiones.', 'Move to a Supabase plan with more connections.', 'Passer à un forfait Supabase avec plus de connexions.', 'Pase nan yon plan Supabase ki gen plis koneksyon.', 'Passar para um plano do Supabase com mais conexões.']);
    case 'EMAILS_DAY':
    case 'EMAILS_MONTH':
      return each((l) => {
        const [a, c] = [number(next.emailsPerMonth, l), money(next.emailsMonthlyUsd, 'USD', l)];
        return pick([`Pasar al plan de ${a} correos al mes en Resend. Cuesta ${c} al mes.`, `Move to the plan with ${a} e-mails a month in Resend. It costs ${c} a month.`, `Passer au forfait de ${a} e-mails par mois dans Resend. Coût : ${c} par mois.`,
          `Pase nan plan ${a} imèl pa mwa nan Resend. Li koute ${c} pa mwa.`, `Passar para o plano de ${a} e-mails por mês no Resend. Custa ${c} por mês.`], l);
      });
    default:
      return ['Revisar el plan y el precio en Supabase: lo que pase de lo incluido se cobra aparte.', 'Check the plan and the price in Supabase: anything over what is included is charged separately.', 'Vérifier le forfait et le prix dans Supabase : ce qui dépasse l’inclus est facturé à part.', 'Gade plan an ak pri a nan Supabase: sa ki depase sa ki ladan l yo peye apa.',
        'Verificar o plano e o preço no Supabase: o que passar do incluído é cobrado à parte.'];
  }
}

/** What a check of a service found, in the e-mail that says it fails. Undefined: nothing else is known. */
export function failureReason(reason?: string, names?: string[]): Five | undefined {
  const who = names?.length ? ` (${names.join(', ')})` : '';
  switch (reason) {
    case 'NO_ANSWER':
      return [`El servicio no responde${who}.`, `The service does not answer${who}.`, `Le service ne répond pas${who}.`, `Sèvis la pa reponn${who}.`, `O serviço não responde${who}.`];
    case 'ERROR':
      return ['La página de la tienda da error al abrirse.', 'The store’s page gives an error when it opens.', 'La page de la boutique affiche une erreur à l’ouverture.', 'Paj boutik la bay erè lè l ap louvri.', 'A página da loja dá erro ao abrir.'];
    case 'REFUSED':
      return ['Los últimos tres correos no salieron. Puede ser el límite del plan o el dominio.', 'The last three e-mails did not go out. It may be the plan’s limit or the domain.', 'Les trois derniers e-mails ne sont pas partis. Cela peut venir de la limite du forfait ou du domaine.', 'Dènye twa imèl yo pa t soti. Sa ka limit plan an oswa domèn nan.', 'Os três últimos e-mails não saíram. Pode ser o limite do plano ou o domínio.'];
    case 'STALLED':
      return ['Las tareas automáticas dejaron de ejecutarse.', 'The automatic tasks stopped running.', 'Les tâches automatiques ne s’exécutent plus.', 'Travay otomatik yo sispann fèt.', 'As tarefas automáticas pararam de ser executadas.'];
    default:
      return undefined;
  }
}

export function failingNotice(subject: Subject, why?: Five): LocalizedNotice {
  const n = NAMES[subject];
  return build(
    [`Fallando: ${n[0]}`, `Failing: ${n[1]}`, `En panne : ${n[2]}`, `Pa mache: ${n[3]}`, `Com falha: ${n[4]}`],
    ['Algo de la plataforma dejó de funcionar. Abre Capacidad para ver qué pasa y qué hacer.', 'Part of the platform stopped working. Open Capacity to see what is happening and what to do.',
      'Une partie de la plateforme ne fonctionne plus. Ouvrez Capacité pour voir ce qui se passe et quoi faire.', 'Yon pati nan platfòm nan sispann mache. Louvri Kapasite pou wè sa k ap pase ak sa pou fè.',
      'Uma parte da plataforma parou de funcionar. Abra Capacidade para ver o que está acontecendo e o que fazer.'],
    undefined, why,
  );
}

/** «Necesita aumento» only when it is real use; otherwise «Al límite», because paying for more is not the answer. */
export function increaseNotice(subject: Subject, percent: number, s: Plan, x?: Explained | null): LocalizedNotice {
  const n = NAMES[subject];
  const title: Five = !x || x.more
    ? [`Necesita aumento: ${n[0]}`, `Needs an upgrade: ${n[1]}`, `À augmenter : ${n[2]}`, `Bezwen ogmante: ${n[3]}`, `Precisa de aumento: ${n[4]}`]
    : [`Al límite: ${n[0]}`, `At its limit: ${n[1]}`, `À la limite : ${n[2]}`, `Nan limit li: ${n[3]}`, `No limite: ${n[4]}`];
  return build(
    title,
    [`Llegó al ${percent} % de su límite.`, `It reached ${percent}% of its limit.`, `${percent} % de la limite atteints.`, `Li rive nan ${percent} % limit li.`, `Chegou a ${percent} % do limite.`],
    x?.todo ?? advice(subject, s), x?.why,
  );
}

/** The day's e-mails are running out: said while the ones of the orders, and this one, can still go out. */
export function quotaNotice(sent: number, limit: number, s: Plan, x?: Explained | null): LocalizedNotice {
  return build(
    ['Quedan pocos correos por hoy', 'Few e-mails left for today', 'Il reste peu d’e-mails pour aujourd’hui', 'Pa rete anpil imèl pou jodi a', 'Restam poucos e-mails por hoje'],
    [`Hoy salieron ${sent} de los ${limit} correos que permite el plan. Si se llega al límite, los correos nuevos (pedidos, avisos) no salen hasta mañana.`,
      `${sent} of the ${limit} e-mails the plan allows went out today. If the limit is reached, new e-mails (orders, alerts) will not go out until tomorrow.`,
      `${sent} des ${limit} e-mails autorisés par le forfait sont partis aujourd’hui. Si la limite est atteinte, les nouveaux e-mails (commandes, alertes) ne partiront que demain.`,
      `Jodi a ${sent} imèl soti sou ${limit} plan an pèmèt. Si limit la rive, nouvo imèl yo (kòmand, avètisman) p ap soti anvan demen.`,
      `Hoje saíram ${sent} dos ${limit} e-mails que o plano permite. Se o limite for atingido, os novos e-mails (pedidos, avisos) só saem amanhã.`],
    x?.todo ?? advice('EMAILS_DAY', s), x?.why,
  );
}

/** `to`: how it is now that it no longer fails. It can still need an increase or work badly, and then the e-mail says so. */
export function recoveredNotice(subject: Subject, minutes: number, to: CapacityState, percent: number | null, s: Plan, x?: Explained | null): LocalizedNotice {
  const n = NAMES[subject];
  const now: Five = to === 'INCREASE'
    ? each((l) => {
        const p = l === 'en' ? `${percent}%` : `${percent} %`;
        return pick([`Pero llegó al ${p} de su límite y puede volver a pasar.`, `But it reached ${p} of its limit and it can happen again.`, `Mais ${p} de la limite ont été atteints et cela peut se reproduire.`, `Men li te rive nan ${p} limit li epi sa ka rive ankò.`, `Mas chegou a ${p} do limite e pode acontecer de novo.`], l);
      })
    : to === 'WATCH' && !(RESOURCES as readonly string[]).includes(subject)
      ? ['Todavía tiene algún problema: míralo en Capacidad.', 'It still has some problem: see it in Capacity.', 'Il reste un problème : voyez-le dans Capacité.', 'Li toujou gen yon pwoblèm: gade l nan Kapasite.', 'Ainda há algum problema: veja em Capacidade.']
      : ['No tienes que hacer nada.', 'You don’t have to do anything.', 'Vous n’avez rien à faire.', 'Ou pa bezwen fè anyen.', 'Você não precisa fazer nada.'];
  return build(
    [`Ya funciona: ${n[0]}`, `Working again: ${n[1]}`, `De nouveau en service : ${n[2]}`, `Li mache ankò: ${n[3]}`, `Voltou a funcionar: ${n[4]}`],
    each((l) => {
      const d = duration(minutes, l);
      return `${pick([`El fallo terminó. Duró ${d}.`, `The failure is over. It lasted ${d}.`, `La panne est terminée. Elle a duré ${d}.`, `Pàn nan fini. Li dire ${d}.`, `A falha terminou. Durou ${d}.`], l)} ${pick(now, l)}`;
    }),
    to === 'INCREASE' ? x?.todo ?? advice(subject, s) : undefined,
    to === 'INCREASE' ? x?.why : undefined,
  );
}

/** Added to the last e-mail of the day about something that comes and goes: the bell goes on, the e-mails stop. */
export const LAST_MAIL_NOTE: Five = [
  'Por ahora este es el último correo sobre esto, para no gastar los correos del día. Lo que pase después, también si se arregla, lo verás en Capacidad.',
  'For now this is the last e-mail about this, to save the day’s e-mails. Whatever happens next, also if it is fixed, you will see in Capacity.',
  'Pour l’instant, c’est le dernier e-mail à ce sujet, pour économiser les e-mails du jour. La suite, y compris le retour à la normale, sera visible dans Capacité.',
  'Pou kounye a se dènye imèl sou sa, pou pa gaspiye imèl jounen an. Sa k ap pase apre, menm si li ranje, w ap wè l nan Kapasite.',
  'Por enquanto este é o último e-mail sobre isso, para não gastar os e-mails do dia. O que acontecer depois, também se for resolvido, você verá em Capacidade.',
];

export function restartNotice(memoryPercent: number | null, x?: Explained | null): LocalizedNotice {
  const p = memoryPercent === null ? null : Math.round(memoryPercent);
  const memory = p === null ? ['', '', '', '', ''] : [`La memoria estaba al ${p} %. `, `Memory was at ${p}%. `, `La mémoire était à ${p} %. `, `Memwa a te nan ${p} %. `, `A memória estava em ${p} %. `];
  return build(
    ['El servidor se reinició solo', 'The server restarted by itself', 'Le serveur a redémarré tout seul', 'Sèvè a rekòmanse poukont li', 'O servidor reiniciou sozinho'],
    [`${memory[0]}La tienda pudo fallar unos segundos. Abre Capacidad para ver qué hacer.`, `${memory[1]}The store may have failed for a few seconds. Open Capacity to see what to do.`,
      `${memory[2]}La boutique a pu être indisponible quelques secondes. Ouvrez Capacité pour voir quoi faire.`, `${memory[3]}Boutik la ka pa t mache pandan kèk segond. Louvri Kapasite pou wè sa pou fè.`,
      `${memory[4]}A loja pode ter falhado por alguns segundos. Abra Capacidade para ver o que fazer.`],
    x?.todo, x?.why,
  );
}

// ---- weekly summary ------------------------------------------------------------------------------------------------

export interface WeeklyData extends Plan {
  from: Date;
  to: Date;
  timeZone: string;
  increasePercent: number;
  /** What is failing, needs an increase or is to be watched when the summary is written. */
  attention: { subject: Subject; service: boolean; state: CapacityState; percent: number | null; explained?: Explained | null }[];
  /** minutes null: it is still failing. */
  failures: { subject: Subject; at: Date; minutes: number | null }[];
  restarts: { at: Date; percent: number | null }[];
  /** Times without measurements: the server or the database did not answer. */
  outages: { at: Date; minutes: number }[];
}
export type WeeklySection = { heading: string; rows: [string, string][]; notes: string[] };
export type WeeklySummary = { title: string; intro: string; sections: WeeklySection[] };

/** Lines shown of each list; the rest are in the page's history. */
const WEEKLY_ROWS = 10;

/** One e-mail a week with everything that is not urgent, instead of one for each thing. */
export function weeklySummary(d: WeeklyData, l: Locale): WeeklySummary {
  const t = (...v: Five) => pick(v, l);
  const day = (x: Date) => mailDate(x, l, { day: 'numeric', month: 'long', timeZone: d.timeZone }); // short months end in a dot
  const when = (x: Date) => mailDate(x, l, { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', timeZone: d.timeZone });
  const name = (s: Subject) => pick(NAMES[s], l);
  const percent = (p: number | null) => (p === null ? '' : l === 'en' ? `${Math.round(p)}%` : `${Math.round(p)} %`);
  const sections: WeeklySection[] = [];
  const add = <T>(heading: string, items: T[], row: (x: T) => [string, string], notes: string[] = []) => {
    if (!items.length) return;
    const more = items.length - WEEKLY_ROWS;
    sections.push({ heading, rows: items.slice(0, WEEKLY_ROWS).map(row), notes: more > 0 ? [t(`Y ${more} más, en el historial de Capacidad.`, `And ${more} more, in the history of Capacity.`, `Et ${more} de plus, dans l’historique de Capacité.`, `Ak ${more} anplis, nan istorik Kapasite a.`, `E mais ${more}, no histórico de Capacidade.`), ...notes] : notes });
  };

  const act = d.attention.filter((x) => x.state === 'FAILING' || x.state === 'INCREASE');
  const watch = d.attention.filter((x) => x.state === 'WATCH');
  const failing = t('Fallando', 'Failing', 'En panne', 'Pa mache', 'Falhando');
  add(t('Hay que hacer algo', 'Something to do', 'À faire', 'Gen yon bagay pou fè', 'É preciso fazer algo'), act,
    (x) => [name(x.subject), x.state === 'FAILING' ? failing : [!x.explained || x.explained.more ? t('Necesita aumento', 'Needs an upgrade', 'À augmenter', 'Bezwen ogmante', 'Precisa de aumento') : t('Al límite', 'At its limit', 'À la limite', 'Nan limit li', 'No limite'), percent(x.percent)].filter(Boolean).join(' · ')],
    [...new Set(act.filter((x) => x.state === 'INCREASE').map((x) => (x.explained ? `${name(x.subject)}. ${pick(WHY, l)} ${pick(x.explained.why, l)} ${pick(TODO, l)} ${pick(x.explained.todo, l)}` : pick(advice(x.subject, d), l))))]);
  add(t('Para vigilar', 'To watch', 'À surveiller', 'Pou siveye', 'Para observar'), watch,
    (x) => [name(x.subject), x.service ? t('Con problemas', 'With problems', 'Dégradé', 'Gen pwoblèm', 'Com problemas') : percent(x.percent)],
    watch.some((x) => !x.service) ? [t(`Nada que hacer por ahora. Te avisaremos si algo llega al ${d.increasePercent} % de su límite.`, `Nothing to do for now. We will let you know if anything reaches ${d.increasePercent}% of its limit.`, `Rien à faire pour l’instant. Nous vous préviendrons si quelque chose atteint ${d.increasePercent} % de sa limite.`,
      `Pa gen anyen pou fè pou kounye a. N ap avèti w si yon bagay rive nan ${d.increasePercent} % limit li.`, `Nada a fazer por enquanto. Avisaremos se algo chegar a ${d.increasePercent} % do limite.`)] : []);
  add(t('Fallos de la semana', 'Failures this week', 'Pannes de la semaine', 'Pàn semèn nan', 'Falhas da semana'), d.failures,
    (x) => [`${name(x.subject)} · ${when(x.at)}`, x.minutes === null ? t('Sigue fallando', 'Still failing', 'Toujours en panne', 'Li toujou pa mache', 'Continua falhando') : duration(x.minutes, l)]);
  add(t('El servidor se reinició solo', 'The server restarted by itself', 'Le serveur a redémarré tout seul', 'Sèvè a rekòmanse poukont li', 'O servidor reiniciou sozinho'), d.restarts,
    (x) => [when(x.at), x.percent === null ? '' : t(`Memoria al ${x.percent} %`, `Memory at ${x.percent}%`, `Mémoire à ${x.percent} %`, `Memwa nan ${x.percent} %`, `Memória em ${x.percent} %`)]);
  add(t('Cortes', 'Outages', 'Coupures', 'Koupi', 'Interrupções'), d.outages,
    (x) => [when(x.at), t(`Hasta ${duration(x.minutes, l)}`, `Up to ${duration(x.minutes, l)}`, `Jusqu’à ${duration(x.minutes, l)}`, `Jiska ${duration(x.minutes, l)}`, `Até ${duration(x.minutes, l)}`)],
    [t('En esos ratos el servidor o la base de datos no respondieron: la tienda pudo no abrir.', 'During those times the server or the database did not answer: the store may not have opened.', 'Pendant ces moments, le serveur ou la base de données ne répondait pas : la boutique a pu être inaccessible.',
      'Pandan moman sa yo sèvè a oswa baz done a pa t reponn: boutik la ka pa t louvri.', 'Nesses momentos o servidor ou o banco de dados não respondeu: a loja pode não ter aberto.')]);

  // A crash that left the store closed for a while is one incident: its outage. The start is noted a little after the outage ends.
  const alone = d.restarts.filter((r) => !d.outages.some((o) => r.at >= o.at && r.at.getTime() <= o.at.getTime() + (o.minutes + 2) * 60_000));
  const incidents = d.failures.length + alone.length + d.outages.length;
  const parts = [
    act.length ? t(`${act.length} por resolver`, `${act.length} to fix`, `${act.length} à résoudre`, `${act.length} pou rezoud`, `${act.length} para resolver`) : '',
    watch.length ? t(`${watch.length} por vigilar`, `${watch.length} to watch`, `${watch.length} à surveiller`, `${watch.length} pou siveye`, `${watch.length} para observar`) : '',
    incidents === 1 ? t('1 fallo o corte', '1 failure or outage', '1 panne ou coupure', '1 pàn oswa koupi', '1 falha ou interrupção')
      : incidents ? t(`${incidents} fallos o cortes`, `${incidents} failures or outages`, `${incidents} pannes ou coupures`, `${incidents} pàn oswa koupi`, `${incidents} falhas ou interrupções`) : '',
  ].filter(Boolean);
  const range = t(`Del ${day(d.from)} al ${day(d.to)}.`, `From ${day(d.from)} to ${day(d.to)}.`, `Du ${day(d.from)} au ${day(d.to)}.`, `Soti ${day(d.from)} rive ${day(d.to)}.`, `De ${day(d.from)} a ${day(d.to)}.`);
  return {
    title: `${t('Resumen semanal', 'Weekly summary', 'Résumé hebdomadaire', 'Rezime semèn nan', 'Resumo semanal')}${l === 'fr' ? ' ' : ''}: ${parts.join(', ') || t('todo bien', 'all good', 'tout va bien', 'tout bagay byen', 'tudo certo')}`,
    intro: parts.length ? range : `${range} ${t('Todo funciona y nada se acerca a su límite. No tienes que hacer nada.', 'Everything works and nothing is close to its limit. You don’t have to do anything.', 'Tout fonctionne et rien n’approche de sa limite. Vous n’avez rien à faire.', 'Tout bagay ap mache epi anyen pa pre limit li. Ou pa bezwen fè anyen.', 'Tudo funciona e nada está perto do limite. Você não precisa fazer nada.')}`,
    sections,
  };
}
