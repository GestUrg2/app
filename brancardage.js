/* brancardage.js — moteur de brancardage GestUrg2
   Partagé par fiche.html (demande), fichemobile.html (brancardier) et affectations.html (poste « brancardage »).
   Aucune dépendance Firebase : chaque page injecte ses propres fonctions Firestore (évite les conflits de version du SDK).
   Collections : brancardages (missions), brancardiers (statut + verrou de mission), rdv-config/brancardage (lieux et paramètres, facultatif). */

const ACTIVES = ["en_attente", "affecte", "depart", "transfert"];
export const POSITIONS = { debout: "Debout", chaise: "Fauteuil / chaise", allonge: "Allongé (brancard)" };
export const STATUTS = { disponible: "Disponible", depart: "En départ", transfert: "En transfert", indispo: "Indisponible" };
export const ETAPES = { en_attente: "En attente d’un brancardier", affecte: "Brancardier affecté", depart: "En départ", transfert: "En transfert", termine: "Terminé", annule: "Annulé" };

/* À adapter à l’hôpital : e = étage, b = bâtiment. Peut être remplacé sans toucher au code via le document Firestore rdv-config/brancardage ({lieux:[…], params:{…}}). */
export const CFG_DEFAUT = {
  params: { base: 2, parEtage: 1, interBatiment: 4, approche: 3, coef: { debout: 1, chaise: 1.3, allonge: 1.6 } },
  lieux: [
    { nom: "Urgences", b: "Principal", e: 0 }, { nom: "Déchocage", b: "Principal", e: 0 }, { nom: "UHCD", b: "Principal", e: 0 },
    { nom: "Imagerie / Radiologie", b: "Principal", e: -1 }, { nom: "Scanner", b: "Principal", e: -1 }, { nom: "IRM", b: "Principal", e: -1 },
    { nom: "Bloc opératoire", b: "Principal", e: 1 }, { nom: "Réanimation", b: "Principal", e: 2 }, { nom: "Cardiologie", b: "Principal", e: 3 },
    { nom: "Pédiatrie", b: "Bâtiment B", e: 1 }, { nom: "Médecine", b: "Bâtiment B", e: 2 }, { nom: "Chirurgie", b: "Bâtiment B", e: 3 }
  ]
};

const norm = s => String(s ?? "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().trim();
const iso = d => new Date(d - d.getTimezoneOffset() * 6e4).toISOString().slice(0, 10);
const tmin = t => { const [a, b] = String(t).split(":"); return +a * 60 + +b; };
const applique = (a, d) => {
  if (a.date && a.dateFin) return a.date <= d && d <= a.dateFin;
  if (a.date) return a.date === d;
  return (a.jours || []).includes(new Date(d + "T00:00").getDay()) && (!a.depuis || d >= a.depuis) && (!a.jusqu || d <= a.jusqu);
};
export const ms = t => { if (!t) return 0; const n = (t.toDate ? t.toDate() : new Date(t)).getTime(); return isNaN(n) ? 0 : n; };

export const trouverLieu = (cfg, nom) => { const n = norm(nom); return cfg.lieux.find(l => norm(l.nom) === n) || null; };
/* true / false si les deux lieux sont connus, sinon null (à saisir à la main) */
export const batimentChange = (cfg, dep, arr) => { const a = trouverLieu(cfg, dep), b = trouverLieu(cfg, arr); return a && b ? a.b !== b.b : null; };

/* Délai = approche du brancardier jusqu’au patient + trajet (base + étages + bâtiment) × coefficient de position */
export function calculerDelai(cfg, { depart, arrivee, position, changeBat, approche = null }) {
  const p = cfg.params, a = trouverLieu(cfg, depart), b = trouverLieu(cfg, arrivee);
  const etages = a && b ? Math.abs(a.e - b.e) : 1;
  const trajet = Math.ceil((p.base + etages * p.parEtage + (changeBat ? p.interBatiment : 0)) * (p.coef[position] || 1));
  const ap = approche == null ? p.approche : approche;
  return { trajet, approche: ap, total: trajet + ap };
}

export const texteMission = c =>
  `Patient : ${c.patientNom || "—"}\nPosition : ${POSITIONS[c.position] || "—"}\nDe : ${c.depart} → ${c.arrivee}${c.changeBat ? "\nChangement de bâtiment" : ""}\nDélai estimé : ${c.delaiMin ?? "—"} min${c.commentaire ? "\nNote : " + c.commentaire : ""}`;

/* Brancardiers affectés « brancardage » à l’instant T, avec leur état */
export function libres({ affs, statuts, courses, users, now = new Date() }) {
  const k = iso(now), m = now.getHours() * 60 + now.getMinutes();
  const uids = [...new Set(affs.filter(a => a.poste === "brancardage" && applique(a, k) && tmin(a.start) <= m && m < tmin(a.end)).map(a => a.uid))];
  const tous = uids.map(uid => {
    const s = statuts[uid] || {}, c = courses.find(x => x.uid === uid && ["affecte", "depart", "transfert"].includes(x.statut));
    return { uid, nom: users[uid] || s.nom || uid, statut: s.statut || "disponible", courseId: c?.id || s.courseId || null, depuis: ms(s.majLe), lieu: s.lieu || null };
  });
  return { tous, libres: tous.filter(x => x.statut === "disponible" && !x.courseId).sort((a, b) => a.depuis - b.depuis) };
}

export function creerMoteur(db, fb, { notifier } = {}) {
  const { collection, doc, addDoc, getDoc, getDocs, setDoc, onSnapshot, query, where, runTransaction, serverTimestamp, writeBatch, deleteField } = fb;
  const C = () => collection(db, "brancardages"), B = id => doc(db, "brancardiers", id);
  const notif = (u, t, c) => { try { notifier && u && notifier(u, t, c); } catch (e) { console.warn(e); } };

  async function config() {
    try {
      const s = await getDoc(doc(db, "rdv-config", "brancardage"));
      if (s.exists()) {
        const d = s.data(), p = d.params || {};
        return { params: { ...CFG_DEFAUT.params, ...p, coef: { ...CFG_DEFAUT.params.coef, ...(p.coef || {}) } }, lieux: d.lieux && d.lieux.length ? d.lieux : CFG_DEFAUT.lieux };
      }
    } catch (e) { console.warn("brancardage : config par défaut", e); }
    return CFG_DEFAUT;
  }

  /* Écoute en direct : brancardiers disponibles + nombre de demandes en attente */
  function ecouterDispo(cb) {
    const st = { affs: [], statuts: {}, courses: [], users: {} };
    let tm = null;
    const go = () => {
      const r = { ...libres(st), attente: st.courses.filter(c => c.statut === "en_attente").length };
      cb(r);
      /* demande en attente + brancardier libre (il vient de se libérer, ou sa prise de service commence) : on affecte, sans action de sa part */
      if (r.attente && r.libres.length) { clearTimeout(tm); tm = setTimeout(dispatcher, 400 + Math.random() * 1200); }
    };
    const err = e => console.warn("brancardage", e);
    getDocs(collection(db, "medecins")).then(s => { s.docs.forEach(d => st.users[d.id] = d.data().nom || d.id); go(); }).catch(err);
    const off = [
      onSnapshot(collection(db, "affectations"), s => { st.affs = s.docs.map(d => d.data()); go(); }, err),
      onSnapshot(collection(db, "brancardiers"), s => { st.statuts = {}; s.docs.forEach(d => st.statuts[d.id] = d.data()); go(); }, err),
      onSnapshot(query(C(), where("statut", "in", ACTIVES)), s => { st.courses = s.docs.map(d => ({ id: d.id, ...d.data() })); go(); }, err)
    ];
    const t = setInterval(go, 30000);
    return () => { off.forEach(f => f()); clearInterval(t); };
  }

  const approcheDe = (cfg, x, dem) => {
    const a = trouverLieu(cfg, x.lieu), b = trouverLieu(cfg, dem.depart), p = cfg.params;
    if (!a || !b) return p.approche;
    if (a.nom === b.nom) return 1;
    return a.b === b.b ? p.approche : p.approche + p.interBatiment;
  };

  async function reserver(dem, x, d) {
    const cR = doc(db, "brancardages", dem.id), bR = B(x.uid);
    try {
      await runTransaction(db, async tx => {
        const cs = await tx.get(cR);
        if (!cs.exists() || cs.data().statut !== "en_attente") throw new Error("deja");
        const bs = await tx.get(bR), b = bs.exists() ? bs.data() : {};
        if ((b.statut && b.statut !== "disponible") || b.courseId) throw new Error("occupe");
        tx.update(cR, { statut: "affecte", uid: x.uid, nomAmbulancier: x.nom, delaiMin: d.total, trajetMin: d.trajet, approcheMin: d.approche, etaArrivee: new Date(Date.now() + d.total * 6e4), "heures.affecte": serverTimestamp() });
        tx.set(bR, { statut: "disponible", courseId: dem.id, nom: x.nom }, { merge: true });
      });
    } catch (e) { return false; }
    notif(x.uid, "🛏 Nouveau brancardage", texteMission({ ...dem, delaiMin: d.total }));
    notif(dem.demandeurUid, "🛏 Brancardage affecté", `${x.nom} prend en charge ${dem.patientNom || "le patient"} (≈ ${d.total} min).`);
    return true;
  }

  /* Affecte les demandes en attente (la plus ancienne d’abord) au brancardier libre le plus proche.
     Appelé à chaque nouvelle demande et chaque fois qu’un brancardier redevient disponible. */
  let enCours = false;
  async function dispatcher() {
    if (enCours) return; enCours = true;
    try {
      const cfg = await config();
      const [a, b, c, u] = await Promise.all([getDocs(collection(db, "affectations")), getDocs(collection(db, "brancardiers")), getDocs(query(C(), where("statut", "in", ACTIVES))), getDocs(collection(db, "medecins"))]);
      const st = { affs: a.docs.map(d => d.data()), statuts: {}, courses: c.docs.map(d => ({ id: d.id, ...d.data() })), users: {} };
      b.docs.forEach(d => st.statuts[d.id] = d.data()); u.docs.forEach(d => st.users[d.id] = d.data().nom || d.id);
      const attente = st.courses.filter(x => x.statut === "en_attente").sort((x, y) => ms(x.heures?.demande) - ms(y.heures?.demande));
      const pris = new Set();
      for (const dem of attente) {
        const cand = libres(st).libres.filter(x => !pris.has(x.uid));
        if (!cand.length) break;
        const best = cand.map(x => ({ x, d: calculerDelai(cfg, { ...dem, approche: approcheDe(cfg, x, dem) }) })).sort((p, q) => p.d.total - q.d.total || p.x.depuis - q.x.depuis)[0];
        if (await reserver(dem, best.x, best.d)) pris.add(best.x.uid);
      }
    } catch (e) { console.error("brancardage : dispatch", e); }
    finally { enCours = false; }
  }

  async function creer(d) {
    const r = await addDoc(C(), { ...d, statut: "en_attente", heures: { demande: serverTimestamp() }, creeLe: serverTimestamp() });
    await dispatcher();
    return r.id;
  }

  /* statut : "depart" | "transfert" | "termine" (arrivee = lieu d’arrivée, mémorisé pour calculer l’approche suivante) */
  async function avancer(id, uid, statut, arrivee = null) {
    const b = writeBatch(db), t = serverTimestamp();
    if (statut === "termine") {
      b.update(doc(db, "brancardages", id), { statut, "heures.termine": t });
      b.set(B(uid), { statut: "disponible", courseId: deleteField(), majLe: t, lieu: arrivee }, { merge: true });
    } else {
      b.update(doc(db, "brancardages", id), { statut, ["heures." + statut]: t });
      b.set(B(uid), { statut, majLe: t }, { merge: true });
    }
    await b.commit();
    if (statut === "termine") await dispatcher();
  }

  /* Hors mission : "disponible" ou "indispo" */
  async function setStatut(uid, nom, statut) {
    await setDoc(B(uid), { statut, nom, majLe: serverTimestamp() }, { merge: true });
    if (statut === "disponible") await dispatcher();
  }

  async function annuler(c) {
    const b = writeBatch(db);
    b.update(doc(db, "brancardages", c.id), { statut: "annule", "heures.annule": serverTimestamp() });
    if (c.uid) b.set(B(c.uid), { statut: "disponible", courseId: deleteField(), majLe: serverTimestamp() }, { merge: true });
    await b.commit();
    notif(c.uid, "❌ Brancardage annulé", "Patient : " + (c.patientNom || "—"));
    await dispatcher();
  }

  return { config, ecouterDispo, creer, avancer, setStatut, annuler, dispatcher };
}