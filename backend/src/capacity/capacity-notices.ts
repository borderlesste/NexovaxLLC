import type { Subject } from './capacity-state';

type Lang = 'es' | 'en' | 'fr' | 'ht' | 'pt';
export type LocalizedNotice = Record<Lang, { title: string; body: string }>;
const LANGS: Lang[] = ['es', 'en', 'fr', 'ht', 'pt'];

/** Names of what is watched, as the page calls them: es, en, fr, ht, pt. */
const NAMES: Record<Subject, [string, string, string, string, string]> = {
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

const build = (title: [string, string, string, string, string], body: [string, string, string, string, string]): LocalizedNotice =>
  Object.fromEntries(LANGS.map((l, i) => [l, { title: title[i], body: body[i] }])) as LocalizedNotice;

export function failingNotice(subject: Subject): LocalizedNotice {
  const n = NAMES[subject];
  return build(
    [`Fallando: ${n[0]}`, `Failing: ${n[1]}`, `En panne : ${n[2]}`, `Pa mache: ${n[3]}`, `Com falha: ${n[4]}`],
    ['Algo de la plataforma dejó de funcionar. Abre Capacidad para ver qué pasa y qué hacer.', 'Part of the platform stopped working. Open Capacity to see what is happening and what to do.',
      'Une partie de la plateforme ne fonctionne plus. Ouvrez Capacité pour voir ce qui se passe et quoi faire.', 'Yon pati nan platfòm nan sispann mache. Louvri Kapasite pou wè sa k ap pase ak sa pou fè.',
      'Uma parte da plataforma parou de funcionar. Abra Capacidade para ver o que está acontecendo e o que fazer.'],
  );
}

export function increaseNotice(subject: Subject, percent: number): LocalizedNotice {
  const n = NAMES[subject];
  return build(
    [`Necesita aumento: ${n[0]}`, `Needs an increase: ${n[1]}`, `À augmenter : ${n[2]}`, `Bezwen ogmante: ${n[3]}`, `Precisa de aumento: ${n[4]}`],
    [`Llegó al ${percent} % de su límite. Abre Capacidad para ver qué hacer.`, `It reached ${percent}% of its limit. Open Capacity to see what to do.`, `${percent} % de la limite atteints. Ouvrez Capacité pour voir quoi faire.`,
      `Li rive nan ${percent} % limit li. Louvri Kapasite pou wè sa pou fè.`, `Chegou a ${percent} % do limite. Abra Capacidade para ver o que fazer.`],
  );
}

export function recoveredNotice(subject: Subject): LocalizedNotice {
  const n = NAMES[subject];
  return build(
    [`Ya funciona: ${n[0]}`, `Working again: ${n[1]}`, `De nouveau en service : ${n[2]}`, `Li mache ankò: ${n[3]}`, `Voltou a funcionar: ${n[4]}`],
    ['El fallo terminó. No tienes que hacer nada.', 'The failure is over. You don’t have to do anything.', 'La panne est terminée. Vous n’avez rien à faire.', 'Pàn nan fini. Ou pa bezwen fè anyen.', 'A falha terminou. Você não precisa fazer nada.'],
  );
}

export function restartNotice(memoryPercent: number | null): LocalizedNotice {
  const p = memoryPercent === null ? null : Math.round(memoryPercent);
  const memory = p === null ? ['', '', '', '', ''] : [`La memoria estaba al ${p} %. `, `Memory was at ${p}%. `, `La mémoire était à ${p} %. `, `Memwa a te nan ${p} %. `, `A memória estava em ${p} %. `];
  return build(
    ['El servidor se reinició solo', 'The server restarted by itself', 'Le serveur a redémarré tout seul', 'Sèvè a rekòmanse poukont li', 'O servidor reiniciou sozinho'],
    [`${memory[0]}La tienda pudo fallar unos segundos. Abre Capacidad para ver qué hacer.`, `${memory[1]}The store may have failed for a few seconds. Open Capacity to see what to do.`,
      `${memory[2]}La boutique a pu être indisponible quelques secondes. Ouvrez Capacité pour voir quoi faire.`, `${memory[3]}Boutik la ka pa t mache pandan kèk segond. Louvri Kapasite pou wè sa pou fè.`,
      `${memory[4]}A loja pode ter falhado por alguns segundos. Abra Capacidade para ver o que fazer.`],
  );
}
