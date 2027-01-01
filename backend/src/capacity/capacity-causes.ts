import type { Locale } from '../mail/mail.templates';
import { advice, duration, each, type Explained, type Five, number, pick, type Plan, size } from './capacity-notices';
import type { CapacitySettings } from './capacity-settings';
import type { ResourceCode } from './capacity-state';

/**
 * Why a resource got so high. Only what the measurements show: when they do not point at anything, the answer is
 * UNKNOWN and it says so, instead of guessing.
 */
export type CauseCode = 'ATTACK' | 'ROBOT' | 'VISITS' | 'TASK' | 'STARTUP' | 'FILLING' | 'MAILS' | 'GROWTH' | 'UNKNOWN';
export type MailGroup = 'ORDERS' | 'ACCOUNTS' | 'ALERTS' | 'ADMIN' | 'OTHER';

/** The busiest 5 minutes around the peak. `usual`: requests a minute on a normal moment; null = not enough history yet. */
export type PeakTraffic = { perMinute: number; usual: number | null; robotPercent: number; robot: string | null; refused: number; visitors: number };
/** The life of the server up to the peak. `beforeMb`: memory about an hour before. `cpuPercent`: average of all that time. */
export type Run = { minutes: number; startMb: number | null; beforeMb: number | null; peakMb: number; cpuPercent: number | null };
export type PeakFacts = {
  /** null: nothing was counted at that moment. */
  traffic: PeakTraffic | null;
  /** The longest scheduled task around the peak. */
  task: { name: string; seconds: number } | null;
  run: Run | null;
};

export type Cause =
  | { code: 'ATTACK' | 'ROBOT' | 'VISITS'; traffic: PeakTraffic }
  | { code: 'TASK'; task: { name: string; seconds: number }; normal: boolean }
  | { code: 'STARTUP' }
  | { code: 'FILLING'; run: Run; push: 'ATTACK' | 'ROBOT' | 'VISITS' | null; traffic: PeakTraffic | null }
  | { code: 'MAILS'; group: MailGroup; count: number; total: number }
  | { code: 'GROWTH'; fromGb: number | null; toGb: number; days: number }
  | { code: 'UNKNOWN'; traffic: PeakTraffic | null; normal: boolean };

/** A new server works hard for a while: it is normal and it passes. */
const STARTUP_MINUTES = 10;
/** It fills by itself: most of the climb was already there an hour before the peak, with the processor almost idle. */
const FILLING = { minutes: 120, share: 0.75, cpuPercent: 30 };

const traffic = (t: PeakTraffic | null, c: CapacitySettings['causes']): 'ATTACK' | 'ROBOT' | 'VISITS' | null => {
  if (!t) return null;
  if (t.refused >= c.attackRefused) return 'ATTACK';
  if (t.perMinute < c.busyPerMinute) return null;
  if (t.robotPercent >= c.robotPercent) return 'ROBOT';
  return t.usual !== null && t.perMinute >= t.usual * c.busyTimes ? 'VISITS' : null;
};

const fillsItself = (r: Run | null): r is Run => {
  if (!r || r.startMb === null || r.beforeMb === null || r.cpuPercent === null) return false;
  const climb = r.peakMb - r.startMb;
  return r.minutes >= FILLING.minutes && climb > 0 && (r.beforeMb - r.startMb) / climb >= FILLING.share && r.cpuPercent < FILLING.cpuPercent;
};

export function findCause(subject: ResourceCode, f: PeakFacts, c: CapacitySettings['causes']): Cause {
  const push = traffic(f.traffic, c);
  if (subject === 'MEMORY' && fillsItself(f.run)) return { code: 'FILLING', run: f.run, push, traffic: f.traffic };
  if (push) return { code: push, traffic: f.traffic! };
  if (subject === 'CPU' && f.run && f.run.minutes <= STARTUP_MINUTES) return { code: 'STARTUP' };
  // Few requests are few with or without history to compare them with.
  const normal = !!f.traffic && (f.traffic.usual !== null || f.traffic.perMinute < c.busyPerMinute);
  return f.task ? { code: 'TASK', task: f.task, normal } : { code: 'UNKNOWN', traffic: f.traffic, normal };
}

/** What goes in the history next to the change (`name`: the robot or the task). */
export function causeRecord(c: Cause): { code: CauseCode; name?: string } {
  const name = c.code === 'ROBOT' ? c.traffic.robot : c.code === 'TASK' ? c.task.name : c.code === 'MAILS' ? c.group : null;
  return name ? { code: c.code, name } : { code: c.code };
}

const MAIL_GROUPS: [MailGroup, RegExp][] = [
  ['ADMIN', /^PLATFORM_|_ADMIN$/],
  ['ACCOUNTS', /^(EMAIL_|PASSWORD_|WELCOME|ACCOUNT_|LOGIN_|MFA_|SECURITY_)/],
  ['ALERTS', /^PRODUCT_/],
  ['ORDERS', /ORDER|REFUND|RETURN|PAYMENT|PAYOUT|BANK_TRANSFER|SHIPMENT|CANCELLATION|PICKUP/],
];
export const mailGroup = (template: string): MailGroup => MAIL_GROUPS.find(([, r]) => r.test(template))?.[0] ?? 'OTHER';
const MAILS: Record<MailGroup, Five> = {
  ORDERS: ['de pedidos, pagos y devoluciones', 'about orders, payments and returns', 'sur des commandes, paiements et retours', 'sou kòmand, peman ak retou', 'de pedidos, pagamentos e devoluções'],
  ACCOUNTS: ['de cuentas nuevas y contraseñas', 'about new accounts and passwords', 'sur de nouveaux comptes et des mots de passe', 'sou nouvo kont ak modpas', 'de contas novas e senhas'],
  ALERTS: ['de alertas de productos', 'with product alerts', 'd’alertes de produits', 'avètisman sou pwodui', 'de alertas de produtos'],
  ADMIN: ['de avisos para los administradores', 'with alerts for the administrators', 'd’alertes pour les administrateurs', 'avètisman pou administratè yo', 'de avisos para os administradores'],
  OTHER: ['de varios tipos', 'of several kinds', 'de plusieurs types', 'plizyè kalite', 'de vários tipos'],
};

// ---- in words ------------------------------------------------------------------------------------------------------

const text = (f: (l: Locale) => Five): Five => each((l) => pick(f(l), l));
const join = (...parts: (Five | null)[]): Five => each((l) => parts.filter((x): x is Five => !!x).map((x) => pick(x, l)).join(' '));
const int = (v: number, l: Locale) => number(Math.round(v), l);

const nobody: Five = ['un robot', 'a robot', 'un robot', 'yon wobo', 'um robô'];
const robot = (t: PeakTraffic, l: Locale) => (t.robot ? `«${t.robot}»` : pick(nobody, l));

function trafficWhy(code: 'ATTACK' | 'ROBOT' | 'VISITS', t: PeakTraffic): Five {
  if (code === 'ATTACK')
    return text((l) => {
      const n = int(t.refused, l);
      return [`Puede ser un ataque: alguien pidió tantas cosas seguidas que se le frenaron ${n} peticiones en 5 minutos.`, `It may be an attack: someone asked for so much in a row that ${n} requests were refused in 5 minutes.`,
        `Il peut s’agir d’une attaque : quelqu’un a insisté au point que ${n} requêtes ont été refusées en 5 minutes.`, `Sa ka yon atak: yon moun mande twòp bagay youn dèyè lòt, yo bloke ${n} demann nan 5 minit.`, `Pode ser um ataque: alguém pediu tantas coisas seguidas que ${n} requisições foram barradas em 5 minutos.`];
    });
  if (code === 'ROBOT')
    return text((l) => {
      const [r, p, n] = [robot(t, l), Math.round(t.robotPercent), int(t.perMinute, l)];
      return [`No eran compradores, era un robot recorriendo la tienda: ${r}. El ${p} % de las ${n} peticiones por minuto venía de robots.`, `It was not buyers but a robot going through the store: ${r}. ${p}% of the ${n} requests a minute came from robots.`,
        `Ce n’étaient pas des acheteurs mais un robot qui parcourait la boutique : ${r}. ${p} % des ${n} requêtes par minute venaient de robots.`, `Se pa t achtè, se te yon wobo k ap pase nan boutik la: ${r}. ${p} % nan ${n} demann pa minit yo te soti nan wobo.`,
        `Não eram compradores, era um robô percorrendo a loja: ${r}. ${p} % das ${n} requisições por minuto vinham de robôs.`];
    });
  return text((l) => {
    const [n, u, v] = [int(t.perMinute, l), int(t.usual ?? 0, l), int(t.visitors, l)];
    const people: Five = t.visitors > 1 ? [`, de ${v} visitantes distintos`, `, from ${v} different visitors`, `, de ${v} visiteurs différents`, `, ki soti nan ${v} vizitè diferan`, `, de ${v} visitantes diferentes`] : ['', '', '', '', ''];
    return [`Hay mucha demanda: ${n} peticiones por minuto${people[0]}. Lo normal son ${u}.`, `There is a lot of demand: ${n} requests a minute${people[1]}. The usual is ${u}.`, `Il y a beaucoup de demande : ${n} requêtes par minute${people[2]}. D’habitude, c’est ${u}.`,
      `Gen anpil demann: ${n} demann pa minit${people[3]}. Nòmalman se ${u}.`, `Há muita demanda: ${n} requisições por minuto${people[4]}. O normal são ${u}.`];
  });
}

/** What is known about the visits when they are not the cause. */
function calm(t: PeakTraffic | null, normal: boolean): Five {
  if (!t) return ['De ese momento no hay datos de visitas.', 'There is no data about visits at that moment.', 'Il n’y a pas de données de visites à ce moment-là.', 'Pa gen done sou vizit nan moman sa a.', 'Não há dados de visitas desse momento.'];
  return text((l) => {
    const n = int(t.perMinute, l);
    return !normal
      ? [`En ese momento había ${n} peticiones por minuto y todavía no hay historial para saber si es mucho.`, `There were ${n} requests a minute at that moment, and there is no history yet to tell whether that is a lot.`, `Il y avait ${n} requêtes par minute à ce moment-là, et pas encore d’historique pour savoir si c’est beaucoup.`, `Nan moman sa a te gen ${n} demann pa minit, epi poko gen istorik pou konnen si se anpil.`, `Nesse momento havia ${n} requisições por minuto e ainda não há histórico para saber se é muito.`]
      : [`No fueron las visitas ni un ataque: en ese momento había ${n} peticiones por minuto, sin nada raro.`, `It was neither the visits nor an attack: there were ${n} requests a minute at that moment, nothing unusual.`, `Ce n’étaient ni les visites ni une attaque : ${n} requêtes par minute à ce moment-là, rien d’anormal.`, `Se pa t vizit yo ni yon atak: te gen ${n} demann pa minit nan moman sa a, anyen ki pa nòmal.`, `Não foram as visitas nem um ataque: nesse momento havia ${n} requisições por minuto, nada de estranho.`];
  });
}

const ATTACK_TODO: Five = [
  'En Vercel, abre Firewall, toca el menú ⋯ y activa «Enable Attack Mode» hasta que pase. Es gratis. Pagar un servidor más grande no lo arregla.',
  'In Vercel, open Firewall, tap the ⋯ menu and turn on “Enable Attack Mode” until it is over. It is free. Paying for a bigger server does not fix it.',
  'Dans Vercel, ouvrez Firewall, le menu ⋯ et activez « Enable Attack Mode » le temps que cela passe. C’est gratuit. Payer un serveur plus grand ne règle rien.',
  'Nan Vercel, louvri Firewall, peze meni ⋯ epi aktive «Enable Attack Mode» jiskaske sa pase. Li gratis. Peye yon pi gwo sèvè pa regle sa.',
  'No Vercel, abra Firewall, toque no menu ⋯ e ative «Enable Attack Mode» até passar. É grátis. Pagar um servidor maior não resolve.',
];
const OVER: Five = ['Ya pasó. Si vuelve a ocurrir:', 'It is over. If it happens again:', 'C’est terminé. Si cela se reproduit :', 'Sa pase deja. Si sa rive ankò:', 'Já passou. Se acontecer de novo:'];
const ROBOT_TODO: Five = [
  'No hace falta pagar más. Si no quieres ese robot, bloquéalo en Vercel, en Firewall, con una regla por su nombre (User Agent). No bloquees a Google ni a Bing: te traen compradores.',
  'There is no need to pay more. If you do not want that robot, block it in Vercel, in Firewall, with a rule by its name (User Agent). Do not block Google or Bing: they bring you buyers.',
  'Pas besoin de payer plus. Si vous ne voulez pas de ce robot, bloquez-le dans Vercel, dans Firewall, avec une règle sur son nom (User Agent). Ne bloquez ni Google ni Bing : ils vous amènent des acheteurs.',
  'Pa bezwen peye plis. Si ou pa vle wobo sa a, bloke l nan Vercel, nan Firewall, ak yon règ sou non li (User Agent). Pa bloke Google ni Bing: yo mennen achtè ba ou.',
  'Não é preciso pagar mais. Se não quiser esse robô, bloqueie-o no Vercel, em Firewall, com uma regra pelo nome dele (User Agent). Não bloqueie o Google nem o Bing: eles trazem compradores.',
];
const NOTHING: Five = ['No tienes que hacer nada.', 'You don’t have to do anything.', 'Vous n’avez rien à faire.', 'Ou pa bezwen fè anyen.', 'Você não precisa fazer nada.'];
const IF_SLOW: Five = ['Esperar a ver si se repite. Solo si la tienda va lenta o falla:', 'Wait and see whether it happens again. Only if the store is slow or fails:', 'Attendre de voir si cela se reproduit. Seulement si la boutique est lente ou en panne :', 'Tann pou wè si sa rive ankò. Sèlman si boutik la lan oswa li pa mache:', 'Esperar para ver se acontece de novo. Só se a loja estiver lenta ou falhar:'];

/**
 * `arenas`: the server already gives back the memory it no longer uses (MALLOC_ARENA_MAX). `since`: how it has been
 * doing since it last started, when the peak is from before. `crashed`: it has just stopped because of this. `over`: the peak
 * was a while ago.
 */
export type Now = { arenas: boolean; since: { minutes: number; percent: number } | null; crashed?: boolean; over?: boolean };

export function explain(subject: ResourceCode, c: Cause, plan: Plan, now: Now): Explained {
  const buy = advice(subject, plan);
  const orBuy = buy.map((x) => x[0].toLowerCase() + x.slice(1)) as Five; // after a colon
  switch (c.code) {
    case 'ATTACK':
      return { why: trafficWhy('ATTACK', c.traffic), todo: join(now.over ? OVER : null, ATTACK_TODO), more: false };
    case 'ROBOT':
      return { why: trafficWhy('ROBOT', c.traffic), todo: ROBOT_TODO, more: false };
    case 'VISITS':
      return { why: trafficWhy('VISITS', c.traffic), todo: buy, more: true };
    case 'STARTUP':
      return { why: ['El servidor acababa de arrancar. Los primeros minutos trabaja más y es normal.', 'The server had just started. It works harder for the first minutes and that is normal.', 'Le serveur venait de démarrer. Il travaille plus les premières minutes et c’est normal.', 'Sèvè a te fèk demare. Premye minit yo li travay plis epi sa nòmal.', 'O servidor tinha acabado de iniciar. Nos primeiros minutos ele trabalha mais e isso é normal.'], todo: NOTHING, more: false };
    case 'TASK':
      return {
        why: join(text((l) => {
          const [n, s] = [c.task.name, int(c.task.seconds, l)];
          return [`Coincidió con una tarea automática del propio servidor («${n}»), que tardó ${s} segundos.`, `It happened during an automatic task of the server itself (“${n}”), which took ${s} seconds.`, `Cela a coïncidé avec une tâche automatique du serveur (« ${n} »), qui a duré ${s} secondes.`, `Sa te rive pandan yon travay otomatik sèvè a menm («${n}»), ki te pran ${s} segond.`, `Coincidiu com uma tarefa automática do próprio servidor («${n}»), que levou ${s} segundos.`];
        }), c.normal ? ['Las visitas eran las normales.', 'The visits were the usual ones.', 'Les visites étaient normales.', 'Vizit yo te nòmal.', 'As visitas eram as normais.'] : null),
        todo: ['Nada si pasó una vez. Si se repite, pide ayuda técnica con ese nombre antes de pagar más.', 'Nothing if it happened once. If it happens again, ask for technical help with that name before paying more.', 'Rien si c’est arrivé une fois. Si cela se reproduit, demandez une aide technique avec ce nom avant de payer plus.', 'Anyen si sa rive yon sèl fwa. Si sa rive ankò, mande èd teknik ak non sa a anvan ou peye plis.', 'Nada se aconteceu uma vez. Se se repetir, peça ajuda técnica com esse nome antes de pagar mais.'],
        more: false,
      };
    case 'FILLING': {
      const r = c.run;
      const own = text((l) => {
        const [a, b, d, p] = [size(Math.round(r.startMb!), l), size(Math.round(r.beforeMb!), l), duration(r.minutes, l), Math.round(r.cpuPercent!)];
        // Days of slow climb with the processor idle is neither; only signs of an attack at the end leave it out.
        const no: Five = c.push === 'ATTACK' ? ['', '', '', '', ''] : [' ni un ataque', ' or an attack', ' ni une attaque', ' ni yon atak', ' nem um ataque'];
        return [`Es el propio servidor, no mucha demanda${no[0]}: guarda memoria que ya no usa. Arrancó con ${a} y en ${d} subió poco a poco hasta ${b}, con el procesador casi libre (${p} % de media).`,
          `It is the server itself, not a lot of demand${no[1]}: it keeps memory it no longer uses. It started with ${a} and in ${d} it slowly climbed to ${b}, with the processor almost free (${p}% on average).`,
          `C’est le serveur lui-même, pas une forte demande${no[2]} : il garde de la mémoire qu’il n’utilise plus. Il a démarré avec ${a} et, en ${d}, il est monté peu à peu à ${b}, avec le processeur presque libre (${p} % en moyenne).`,
          `Se sèvè a menm, se pa anpil demann${no[3]}: li kenbe memwa li pa itilize ankò. Li te demare ak ${a} epi nan ${d} li monte tikras pa tikras jiska ${b}, ak pwosesè a prèske lib (${p} % an mwayèn).`,
          `É o próprio servidor, não muita demanda${no[4]}: guarda memória que já não usa. Iniciou com ${a} e em ${d} subiu aos poucos até ${b}, com o processador quase livre (${p} % em média).`];
      });
      const last: Five | null = !c.push ? null : c.push === 'ROBOT'
        ? text((l) => {
            const x = robot(c.traffic!, l);
            return [`El último empujón lo dio un robot: ${x}.`, `The last push came from a robot: ${x}.`, `La dernière poussée est venue d’un robot : ${x}.`, `Dènye pouse a te soti nan yon wobo: ${x}.`, `O último empurrão veio de um robô: ${x}.`];
          })
        : c.push === 'ATTACK'
          ? ['En ese momento, además, hubo señales de un ataque.', 'There were also signs of an attack at that moment.', 'À ce moment-là, il y avait aussi des signes d’attaque.', 'Nan moman sa a te gen siy yon atak tou.', 'Nesse momento, além disso, houve sinais de um ataque.']
          : ['En ese momento, además, había más visitas de lo normal.', 'There were also more visits than usual at that moment.', 'À ce moment-là, il y avait aussi plus de visites que d’habitude.', 'Nan moman sa a te gen plis vizit pase nòmal tou.', 'Nesse momento, além disso, havia mais visitas do que o normal.'];
      // The setting first: it is free and goes to the root. A bigger server only gives more room. An attack still going on comes before both.
      const todo: Five = !now.arenas
        ? ['En Render, abre Environment, agrega la variable MALLOC_ARENA_MAX con el valor 2 y guarda con «Save, rebuild, and deploy». Es gratis y hace que el servidor devuelva la memoria. No pagues más memoria todavía.',
            'In Render, open Environment, add the variable MALLOC_ARENA_MAX with the value 2 and save with “Save, rebuild, and deploy”. It is free and makes the server give the memory back. Do not pay for more memory yet.',
            'Dans Render, ouvrez Environment, ajoutez la variable MALLOC_ARENA_MAX avec la valeur 2 et enregistrez avec « Save, rebuild, and deploy ». C’est gratuit et le serveur rend la mémoire. Ne payez pas encore plus de mémoire.',
            'Nan Render, louvri Environment, ajoute varyab MALLOC_ARENA_MAX ak valè 2 epi sove ak «Save, rebuild, and deploy». Li gratis epi l ap fè sèvè a remèt memwa a. Poko peye plis memwa.',
            'No Render, abra Environment, adicione a variável MALLOC_ARENA_MAX com o valor 2 e salve com «Save, rebuild, and deploy». É grátis e faz o servidor devolver a memória. Não pague mais memória ainda.']
        : now.crashed
          ? join(['El servidor ya arrancó de nuevo, con poca memoria. Si vuelve a pasar en pocos días:', 'The server has already started again, with little memory. If it happens again within a few days:', 'Le serveur a déjà redémarré, avec peu de mémoire. Si cela se reproduit en quelques jours :', 'Sèvè a gentan rekòmanse, ak ti memwa. Si sa rive ankò nan kèk jou:', 'O servidor já iniciou de novo, com pouca memória. Se acontecer de novo em poucos dias:'], orBuy)
        : now.since
          ? text((l) => {
              const [d, p] = [duration(now.since!.minutes, l), Math.round(now.since!.percent)];
              return [`Nada por ahora: el servidor arrancó de nuevo hace ${d} y desde entonces no pasó del ${p} %.`, `Nothing for now: the server started again ${d} ago and has not gone over ${p}% since.`, `Rien pour l’instant : le serveur a redémarré il y a ${d} et n’a pas dépassé ${p} % depuis.`, `Anyen pou kounye a: sèvè a te rekòmanse sa gen ${d} epi depi lè sa a li pa depase ${p} %.`, `Nada por enquanto: o servidor iniciou de novo há ${d} e desde então não passou de ${p} %.`];
            })
          : join(['Reiniciar el servidor en Render a una hora tranquila: vuelve a empezar con poca memoria. Si se llena otra vez en pocos días:', 'Restart the server in Render at a quiet time: it starts again with little memory. If it fills up again within a few days:', 'Redémarrer le serveur dans Render à une heure calme : il repart avec peu de mémoire. S’il se remplit de nouveau en quelques jours :', 'Rekòmanse sèvè a nan Render nan yon lè trankil: li rekòmanse ak ti memwa. Si li plen ankò nan kèk jou:', 'Reiniciar o servidor no Render em um horário tranquilo: ele recomeça com pouca memória. Se encher de novo em poucos dias:'], orBuy);
      return { why: join(own, last), todo: c.push === 'ATTACK' && !now.over ? ATTACK_TODO : todo, more: false };
    }
    case 'MAILS':
      return {
        why: join(text((l) => {
          const [a, b, g] = [int(c.count, l), int(c.total, l), pick(MAILS[c.group], l)];
          return [`Lo que más se envió fueron correos ${g}: ${a} de ${b}.`, `Most of what went out were e-mails ${g}: ${a} of ${b}.`, `Surtout des e-mails ${g} : ${a} sur ${b}.`, `Sa ki soti plis se imèl ${g}: ${a} sou ${b}.`, `O que mais saiu foram e-mails ${g}: ${a} de ${b}.`];
        }), c.group === 'ACCOUNTS' ? ['Si no esperabas tantas cuentas nuevas, puede ser un robot creándolas.', 'If you did not expect so many new accounts, a robot may be creating them.', 'Si vous n’attendiez pas autant de nouveaux comptes, un robot les crée peut-être.', 'Si ou pa t ap tann tout nouvo kont sa yo, se ka yon wobo k ap kreye yo.', 'Se você não esperava tantas contas novas, pode ser um robô criando-as.'] : null),
        todo: buy, more: true,
      };
    case 'GROWTH':
      return {
        why: join(subject === 'STORAGE'
          ? ['Son las fotos, videos y archivos que se van subiendo: crece con el uso, no por un ataque.', 'It is the photos, videos and files that keep being uploaded: it grows with use, not because of an attack.', 'Ce sont les photos, vidéos et fichiers ajoutés au fil du temps : cela augmente avec l’usage, pas à cause d’une attaque.', 'Se foto, videyo ak dosye moun ap mete: li grandi ak itilizasyon, se pa yon atak.', 'São as fotos, vídeos e arquivos que vão sendo enviados: cresce com o uso, não por um ataque.']
          : ['Son los datos que se van guardando (productos, pedidos, mensajes, historial): crece con el uso, no por un ataque.', 'It is the data that keeps being stored (products, orders, messages, history): it grows with use, not because of an attack.', 'Ce sont les données enregistrées au fil du temps (produits, commandes, messages, historique) : cela augmente avec l’usage, pas à cause d’une attaque.', 'Se done k ap anrejistre (pwodui, kòmand, mesaj, istorik): li grandi ak itilizasyon, se pa yon atak.', 'São os dados que vão sendo guardados (produtos, pedidos, mensagens, histórico): cresce com o uso, não por um ataque.'],
        c.fromGb === null ? null : text((l) => {
          const [a, b, d] = [size(Math.round(c.fromGb! * 1024), l), size(Math.round(c.toGb * 1024), l), c.days];
          return [`En los últimos ${d} días pasó de ${a} a ${b}.`, `In the last ${d} days it went from ${a} to ${b}.`, `Ces ${d} derniers jours, on est passé de ${a} à ${b}.`, `Nan dènye ${d} jou yo li pase de ${a} a ${b}.`, `Nos últimos ${d} dias passou de ${a} para ${b}.`];
        })),
        todo: buy, more: true,
      };
    default:
      return {
        why: join(calm(c.traffic, c.normal), ['Los datos no muestran el motivo.', 'The data does not show the reason.', 'Les données ne montrent pas la raison.', 'Done yo pa montre rezon an.', 'Os dados não mostram o motivo.']),
        todo: join(IF_SLOW, orBuy), more: false,
      };
  }
}
