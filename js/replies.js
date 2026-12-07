/**
 * Quick-reply templates for buyer messages. Defaults are in French; she can edit,
 * add and delete. Stored separately from stock so a reset of one does not touch the other.
 */

export const REPLIES_KEY = 'vh_replies_v1';

export const DEFAULT_REPLIES = [
  { id: 'dispo', label: 'Toujours disponible', text: 'Bonjour ! Oui, l’article est toujours disponible. N’hésitez pas si vous avez des questions 😊' },
  { id: 'offre-basse', label: 'Offre trop basse', text: 'Bonjour, merci pour votre offre ! Je ne peux pas descendre aussi bas, mais je peux vous le faire à {prix} €. Ça vous va ?' },
  { id: 'mesures', label: 'Mesures', text: 'Bonjour ! Voici les mesures à plat : longueur {x} cm, largeur aisselle à aisselle {x} cm. Je reste disponible si besoin.' },
  { id: 'lot', label: 'Remise lot', text: 'Bonjour ! Je fais -15 % dès 2 articles et -20 % dès 3. Ajoutez-les dans un lot et je vous envoie l’offre 😊' },
  { id: 'envoi', label: 'Délai d’envoi', text: 'Bonjour ! J’envoie sous 1 à 2 jours ouvrés après l’achat, colis soigné.' },
  { id: 'merci', label: 'Merci après vente', text: 'Merci pour votre achat ! Le colis part très vite. Bonne journée 😊' },
  { id: 'reserve', label: 'Pas de réservation', text: 'Bonjour ! Je ne réserve pas les articles, mais il est disponible : premier achat, premier servi 😊' },
];

/** Load saved replies, or the defaults if none / corrupt. */
export function loadReplies(storage) {
  try {
    const list = JSON.parse(storage.getItem(REPLIES_KEY) || 'null');
    if (Array.isArray(list) && list.every((r) => r && typeof r.text === 'string' && typeof r.label === 'string')) return list;
  } catch { /* use defaults */ }
  return DEFAULT_REPLIES.map((r) => ({ ...r }));
}

export function saveReplies(storage, list) {
  storage.setItem(REPLIES_KEY, JSON.stringify(list));
}

/** Insert or update a reply. Returns a new list. */
export function upsertReply(list, { id, label, text }) {
  const l = String(label || '').trim();
  const t = String(text || '').trim();
  if (!l || !t) throw new Error('Nom et texte obligatoires.');
  if (id && list.some((r) => r.id === id)) return list.map((r) => (r.id === id ? { ...r, label: l, text: t } : r));
  return [...list, { id: id || 'r' + Date.now().toString(36), label: l, text: t }];
}

export function deleteReply(list, id) {
  return list.filter((r) => r.id !== id);
}
