/* routageExamens.js
 * Détermine automatiquement le service destinataire d'un examen demandé.
 * Pur JavaScript, sans dépendance : utilisable dans fiche.html ET dans
 * gestionnaireradiologie.html (filtre « service === imagerie »).
 */

export const SERVICES = {
  imagerie:    { label: "Imagerie",              icone: "📸", couleur: "#0b6fa4" },
  laboratoire: { label: "Laboratoire",           icone: "🩸", couleur: "#b3261e" },
  chevet:      { label: "Au lit du patient",     icone: "🩺", couleur: "#1b7f4b" },
  exploration: { label: "Explorations",          icone: "🫀", couleur: "#7a4f00" },
  avis:        { label: "Avis spécialisé",       icone: "👨‍⚕️", couleur: "#5b3fa0" },
  autre:       { label: "À préciser",            icone: "❓", couleur: "#6b7785" }
};

// 1) Correspondance directe avec les catégories de examens.js
const PAR_CATEGORIE = {
  "Radiologie":  "imagerie",
  "IRM":         "imagerie",
  "Scanner":     "imagerie",
  "Échographie": "imagerie",
  "EOS":         "imagerie",
  "Biologie":    "laboratoire",
  "Urines":      "laboratoire"
};

// 2) Règles sur le libellé, testées dans l'ordre (la 1re qui correspond gagne).
//    Les examens « au lit du patient » passent AVANT les catégories : une
//    bandelette urinaire est dans « Urines » mais n'est pas envoyée au labo.
const REGLES = [
  { service: "chevet", re: /\becg\b|électrocardio|electrocardio|glyc[ée]mie capillaire|dextro|bandelette|\bbu\b|test de grossesse|spo2|saturation|pr[ée]l[èe]vement nasal|test rapide|trod|\bpeak.?flow\b/i },
  { service: "avis",   re: /\bavis\b|consultation sp[ée]cialis|t[ée]l[ée]expertise/i },
  { service: "exploration", re: /\beeg\b|\bemg\b|\befr\b|spirom|endoscop|fibroscop|coloscop|gastroscop|cystoscop|bronchoscop|holter|\bmapa\b|[ée]preuve d.effort|[ée]chocardio|doppler (art|vein)/i },
  { service: "imagerie",    re: /radio|scanner|\btdm\b|\birm\b|[ée]cho(graphie)?\b|doppler|angio|mammo|panoramique|arthro|\beos\b|thorax|abdomen sans pr[ée]p|\basp\b|cliché|cliche|uro.?scanner|cystographie|opacification/i },
  { service: "laboratoire", re: /\bnfs\b|\bcrp\b|ionogramme|troponine|lipase|d.?dim[èe]res|hcg|\binr\b|\btp\b|\btca\b|bilan|h[ée]moc|ecbu|gaz du sang|\bgds\b|lactat|cr[ée]atinine|ur[ée]e|\bpct\b|procalcitonine|groupe sanguin|rhésus|rhesus|\brai\b|[ée]thanol|toxique|glyc[ée]mie|biologie|sang|urines?|cytolyse|transaminases|bilirubine|fibrinog[èe]ne|h[ée]moglobine|k[ée]talmie|natr[ée]mie/i }
];

/**
 * @param {string} type       libellé de l'examen (ex. « Radio poignet »)
 * @param {string} [categorie] catégorie issue de examens.js (ex. « Radiologie »)
 * @returns {{service:string, source:"regle-chevet"|"regle"|"categorie"|"defaut"}}
 */
export function routerExamen(type = "", categorie = "") {
  const texte = String(type || "");

  // Les examens au lit du patient et les avis priment sur la catégorie.
  for (const r of REGLES.slice(0, 2)) {
    if (r.re.test(texte)) return { service: r.service, source: "regle-chevet" };
  }
  if (categorie && PAR_CATEGORIE[categorie]) {
    return { service: PAR_CATEGORIE[categorie], source: "categorie" };
  }
  for (const r of REGLES.slice(2)) {
    if (r.re.test(texte)) return { service: r.service, source: "regle" };
  }
  // Jamais de destination « imagerie » par défaut : on demande au soignant.
  return { service: "autre", source: "defaut" };
}

/** Service d'un examen déjà enregistré (anciens examens sans champ `service` compris). */
export function serviceDe(ex, categorieParType = () => "") {
  if (ex && SERVICES[ex.service]) return ex.service;
  return routerExamen(ex?.type, categorieParType(ex?.type)).service;
}

/** Utilisable côté gestionnaire d'imagerie : ne garde que les examens d'imagerie. */
export function filtrerParService(examens = [], service, categorieParType) {
  return examens.filter(ex => serviceDe(ex, categorieParType) === service);
}