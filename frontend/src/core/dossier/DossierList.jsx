import { useMemo, useState } from 'react';
import StatutBadge from '../workflow/StatutBadge';
import IndicateurDefilementHorizontal from '../backOffice/IndicateurDefilementHorizontal';
import { nomAvecRangHomonyme } from './nomHomonyme';
import './DossierList.css';

// Bascule dynamique de l'infobulle "Statut" au-dessus/en dessous du badge (audit 2026-09-14,
// demande utilisateur : la bulle, positionnée au-dessus par défaut — voir
// .dossier-list__statut-infobulle, DossierList.css —, se faisait couper par le bord de la fenêtre
// sur la toute première ligne du tableau). Mesure au survol (onMouseEnter), pas au montage : la
// position d'une ligne dans le viewport dépend du défilement de la page, inconnu tant qu'on ne
// survole pas — measure-on-hover reste la seule option fiable sans écouter un scroll global pour
// chaque ligne du tableau. `getBoundingClientRect()` sur la bulle ELLE-MÊME (pas une estimation
// de sa hauteur) : elle reste dans le flux du DOM même invisible (opacity: 0 dans son état par
// défaut, jamais display: none — voir DossierList.css), sa boîte est donc déjà mesurable avant le
// premier survol réel. Toggle direct d'une classe sur le DOM (classList.toggle sur
// evenement.currentTarget) plutôt qu'un état React : cette bascule est purement visuelle, par
// ligne, potentiellement des dizaines de lignes dans le tableau — un état React par ligne (ou un
// seul état partagé recalculé à chaque survol) déclencherait un re-render à chaque passage de
// souris pour un résultat que le DOM peut porter lui-même, jamais lu ni utilisé ailleurs dans
// l'app. Compare aussi l'espace disponible EN DESSOUS (pas seulement "au-dessus insuffisant ->
// bascule", point 2 de la demande, "cas symétrique") : sur une fenêtre exceptionnellement basse où
// NI l'un ni l'autre ne suffit pleinement, préfère malgré tout le côté qui offre le PLUS d'espace
// plutôt qu'un choix arbitraire.
function positionnerInfobulleStatut(evenement) {
  const conteneur = evenement.currentTarget;
  const bulle = conteneur.querySelector('.dossier-list__statut-infobulle');
  if (!bulle) return;
  // 6px : même décalage que le `calc(100% + 6px)` de .dossier-list__statut-infobulle
  // (DossierList.css) — la bulle a besoin de sa propre hauteur PLUS cette marge pour tenir sans
  // être rognée.
  const MARGE_BULLE = 6;
  const rectConteneur = conteneur.getBoundingClientRect();
  const hauteurBulle = bulle.getBoundingClientRect().height;
  const espaceAuDessus = rectConteneur.top;
  const espaceEnDessous = window.innerHeight - rectConteneur.bottom;
  const basculerEnDessous = espaceAuDessus < hauteurBulle + MARGE_BULLE && espaceEnDessous > espaceAuDessus;
  conteneur.classList.toggle('dossier-list__statut-conteneur--infobulle-en-dessous', basculerEnDessous);
}

// Colonnes retirées du VISUEL (ni <th> ni <td>, demande utilisateur 2026-09-10 : "toute les
// informations ... sans scroller sur les côtés") mais gardées dans COLONNES ci-dessous : le tri
// par défaut ('date_maj' décroissant, voir `tri` plus bas) doit continuer à fonctionner même sans
// en-tête cliquable pour cette colonne — enlever l'entrée de COLONNES casserait
// `COLONNES.find((colonne) => colonne.cle === tri.colonne)` dans dossiersTries.
const COLONNES_MASQUEES = new Set(['date_maj']);

// Une entrée par colonne triable, dans l'ordre d'affichage des <th> — `cle` sert à la fois
// d'identifiant de tri et de clé de comparaison. "Candidat" trie sur candidats.nom (nom de
// famille), pas sur la chaîne "prénom nom" affichée : la colonne affiche les deux mais le tri ne
// doit dépendre que du nom de famille, seul champ stable pour classer un annuaire.
// "Poste" trie sur la liste brute des codes (postesBureau + postesHotel concaténés, voir
// dossierService.listerDossiers) plutôt que sur les libellés traduits par libellePoste : un tri
// stable ne doit pas dépendre d'un prop optionnel qui pourrait être absent.
// Adresse e-mail avec des points de coupure (<wbr>) après « @ » et avant chaque « . » : une adresse
// trop longue pour la colonne passe à la ligne entre ses parties, jamais au milieu d'un mot (2026-10-02).
function emailCoupable(email) {
  if (!email) return email;
  return email.split(/(?=\.)|(?<=@)/).flatMap((partie, index) => (index === 0 ? [partie] : [<wbr key={index} />, partie]));
}

// Date d'inscription = dossiers.date_creation (déjà renvoyée par GET /api/dossiers). Date et heure
// affichées à l'heure de Paris, quel que soit le fuseau de la tablette.
const FORMAT_DATE_INSCRIPTION = new Intl.DateTimeFormat('fr-FR', {
  timeZone: 'Europe/Paris',
  day: '2-digit',
  month: '2-digit',
  year: 'numeric',
});
const FORMAT_HEURE_INSCRIPTION = new Intl.DateTimeFormat('fr-FR', {
  timeZone: 'Europe/Paris',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

// { date: '15/10/2026', heure: '14h32' }, ou null si la date est absente ou invalide.
export function formaterDateInscription(valeur) {
  if (!valeur) return null;
  const date = new Date(valeur);
  if (Number.isNaN(date.getTime())) return null;
  const parties = FORMAT_HEURE_INSCRIPTION.formatToParts(date);
  const heure = parties.find((partie) => partie.type === 'hour').value;
  const minute = parties.find((partie) => partie.type === 'minute').value;
  return { date: FORMAT_DATE_INSCRIPTION.format(date), heure: `${heure}h${minute}` };
}

const COLONNES = [
  {
    cle: 'date_creation',
    libelle: "Date d'inscription",
    // Dossiers sans date : regroupés en fin de tri croissant / début de tri décroissant.
    extraire: (dossier) => {
      const horodatage = new Date(dossier.date_creation).getTime();
      return Number.isNaN(horodatage) ? 0 : horodatage;
    },
  },
  { cle: 'candidat_nom', libelle: 'Candidat', extraire: (dossier) => (dossier.candidat_nom ?? '').toLowerCase() },
  // Colonne « Étudiant » RETIRÉE le 2026-10-02 (décision de Florence) : remplacée par le filtre
  // « Étudiant » / « Non étudiant » sous Hôtellerie/Tertiaire (FiltreEtudiant.jsx).
  // Colonne "Code postal" — même patron que "Téléphone"/"Email" juste
  // au-dessous (extrait du bloc 'coordonnees', voir dossierService.listerDossiers), positionnée
  // juste après "Candidat" (avant "Téléphone", décision utilisateur).
  {
    cle: 'candidat_code_postal',
    libelle: 'Code postal',
    extraire: (dossier) => dossier.candidat_code_postal ?? '',
  },
  {
    cle: 'candidat_telephone',
    libelle: 'Téléphone',
    extraire: (dossier) => dossier.candidat_telephone ?? '',
  },
  {
    cle: 'candidat_email',
    libelle: 'Email',
    extraire: (dossier) => (dossier.candidat_email ?? '').toLowerCase(),
  },
  {
    cle: 'postes',
    libelle: 'Poste',
    extraire: (dossier) => [...(dossier.postesBureau ?? []), ...(dossier.postesHotel ?? [])].join(', '),
  },
  // Colonne "Expérience" — même patron que "Poste" juste au-dessus : trie sur
  // le code brut (dossier.experience), pas le libellé traduit par `libelleExperience` (prop
  // optionnelle, voir plus bas), pour un tri stable indépendant de ce traducteur.
  { cle: 'experience', libelle: 'Expérience', extraire: (dossier) => dossier.experience ?? '' },
  { cle: 'statut_libelle', libelle: 'Statut', extraire: (dossier) => (dossier.statut_libelle ?? '').toLowerCase() },
  { cle: 'date_maj', libelle: 'Dernière mise à jour', extraire: (dossier) => new Date(dossier.date_maj).getTime() },
];

// Liste générique de dossiers : ne connaît aucun statut ni règle métier propre à une entité
// (voir Modularité, CLAUDE.md) — reçoit les dossiers déjà chargés (champs bruts renvoyés par
// GET /api/dossiers, voir services/dossierService.js), une fonction de variante de statut et une
// liste d'actions par ligne, comme FormulaireInscription reçoit ses blocs actifs plutôt que de
// les connaître.
// `varianteStatut` et `actions` restent optionnels : sans eux, la liste reste utilisable en
// lecture seule avec des badges neutres. `actions` : [{ libelle, onSelectionner(dossier),
// visible?(dossier), alignerADroite?, accent? }] — `visible` optionnel (défaut : toujours
// affichée), pour des actions qui ne concernent que certains statuts (ex. "Replanifier" sur
// TableauDeBordAccueil.jsx, réservé aux dossiers en test_non_realise/invalide) sans que ce
// composant générique ait besoin de connaître ces codes de statut lui-même. `alignerADroite` /
// `accent` : mêmes principes, deux leviers purement visuels/génériques (poussée à droite via
// margin-left: auto sur le flex ; couleur d'accent back-office) qu'une page peut activer sur UNE
// action (ex. "Étudier le dossier", TableauDeBordAccueil.jsx) sans que ce composant sache pourquoi
// — voir DossierList.css.
//
// `libellePoste` : même principe que `varianteStatut`, pour la colonne "Poste" — les codes bruts
// (dossier.postesBureau/postesHotel, voir dossierService.listerDossiers) sont un vocabulaire
// propre à ACCECIT (voir BlocDisponibilites.jsx), ce composant générique ne les traduit pas
// lui-même. Sans `libellePoste` fourni, affiche le code brut plutôt que d'échouer. Reçoit
// (code, dossier), pour un affichage qui dépend du candidat (ex. FDC/VDC selon la civilité).
// `libelleCompletPoste` (optionnel) : texte de l'infobulle de chaque puce.
//
// `libelleExperience` : même principe pour la colonne "Expérience"
// (dossier.experience, un seul code — pas un tableau comme postesBureau/postesHotel).
// `varianteExperience` (audit 2026-09-02, badge coloré) : même principe que `varianteStatut`
// ci-dessus, appliqué à cette même colonne — sans lui, retombe sur la variante 'neutre' de
// StatutBadge plutôt que d'échouer.
//
// `infoBulleStatut(dossier)` : fonction optionnelle renvoyant le contenu d'une
// infobulle à afficher au survol/focus du badge "Statut" (tableau de lignes de texte), ou une
// valeur falsy pour n'en afficher AUCUNE — ce composant générique ne sait PAS ce qui justifie une
// infobulle (aujourd'hui : rendez-vous de test planifié, propre à ACCECIT, voir
// TableauDeBordAccueil.jsx), il se contente de la rendre si l'appelant lui en fournit une, même
// principe d'externalisation que `varianteStatut`/`actions` ci-dessus. Sans `infoBulleStatut`
// fourni (undefined), la colonne "Statut" se rend à l'identique d'avant, aucune régression pour un
// futur appelant qui n'en aurait pas besoin.
//
// `sousBadgeStatut(dossier)` : même principe d'externalisation, mais un
// ReactNode CLIQUABLE affiché SOUS le badge (pas une infobulle au survol) — aujourd'hui, le bouton
// "Dispo : ..." du filtre "Disponibilité des candidats prêts à l'embauche"
// (TableauDeBordAccueil.jsx), propre à ACCECIT, ce composant générique ne sait pas non plus ce
// qui le justifie. `null`/`undefined` (valeur falsy) pour ne rien rendre sous ce badge précis —
// l'appelant décide ligne par ligne (typiquement, seulement les dossiers "Validé - prêt à
// l'embauche" quand ce filtre est actif), pas ce composant.
//
// Tri entièrement client, sur la liste déjà reçue (déjà filtrée par statut/recherche/date par
// l'appelant, voir TableauDeBordAccueil.jsx/Backoffice.jsx) : ni l'une ni l'autre des deux pages
// qui utilisent ce composant ne pagine côté serveur, un paramètre de tri sur GET /api/dossiers
// ferait un aller-retour réseau pour un travail que le navigateur fait déjà instantanément sur
// quelques dizaines/centaines de lignes. Défaut = dernière mise à jour décroissante (comportement
// historique du composant), préservé tant qu'aucun en-tête n'a été cliqué.
// `dossiersSelectionnes`/`onTogglerSelectionDossier`/`toutSelectionne`/`onTogglerSelectionnerTout`
// (sélection multiple + actions groupées, audit 2026-08-24) : optionnels comme `actions` ci-dessus
// — sans `dossiersSelectionnes` fourni (undefined), aucune colonne de case à cocher ne se rend,
// comportement inchangé pour un futur appelant qui n'en aurait pas besoin. Calculs (quels ids sont
// "visibles" pour la case "tout sélectionner", quel Set contient quoi) laissés à l'appelant
// (TableauDeBordAccueil.jsx) plutôt que recalculés ici : ce composant trie déjà `dossiers` en
// interne (dossiersTries) mais ne le FILTRE jamais lui-même, donc "tout ce qui est affiché" reste
// littéralement le tableau `dossiers` reçu — pas de logique de filtrage supplémentaire à dupliquer
// ici, même principe que `actions`/`varianteStatut` déjà externalisés.
export default function DossierList({
  dossiers,
  varianteStatut,
  libellePoste,
  libelleCompletPoste,
  libelleExperience,
  varianteExperience,
  infoBulleStatut,
  sousBadgeStatut,
  actions = [],
  dossiersSelectionnes,
  onTogglerSelectionDossier,
  toutSelectionne = false,
  onTogglerSelectionnerTout,
}) {
  const selectionActive = dossiersSelectionnes != null;
  const [tri, setTri] = useState({ colonne: 'date_maj', ordre: 'desc' });

  const dossiersTries = useMemo(() => {
    const colonneTri = COLONNES.find((colonne) => colonne.cle === tri.colonne);
    const copie = [...dossiers];
    copie.sort((a, b) => {
      const valeurA = colonneTri.extraire(a);
      const valeurB = colonneTri.extraire(b);
      if (valeurA < valeurB) return tri.ordre === 'asc' ? -1 : 1;
      if (valeurA > valeurB) return tri.ordre === 'asc' ? 1 : -1;
      return 0;
    });
    return copie;
  }, [dossiers, tri]);

  // Reclique sur la colonne déjà active : inverse l'ordre. Nouvelle colonne : "Dernière mise à
  // jour" repart décroissant (le plus récent en premier reste le repère le plus utile), les
  // colonnes textuelles repartent croissant (ordre alphabétique naturel).
  const trierPar = (colonne) => {
    setTri((precedent) => {
      if (precedent.colonne === colonne) {
        return { colonne, ordre: precedent.ordre === 'asc' ? 'desc' : 'asc' };
      }
      return { colonne, ordre: colonne === 'date_maj' || colonne === 'date_creation' ? 'desc' : 'asc' };
    });
  };

  if (dossiers.length === 0) {
    return <p className="dossier-list__vide">Aucun dossier.</p>;
  }

  return (
    // Conteneur dédié au défilement horizontal : un <table> ne rétrécit jamais sous la largeur
    // naturelle de son contenu (ici, quatre colonnes dont deux boutons d'action) — sans ce
    // conteneur, dépasser cette largeur pousserait toute la page en scroll horizontal sur un
    // écran étroit (tablette en portrait), pas seulement le tableau. IndicateurDefilementHorizontal
    // (audit tablette 2026-09-04) ajoute les dégradés de bord qui signalent qu'il reste du contenu
    // à défiler — voir son commentaire d'en-tête.
    <IndicateurDefilementHorizontal className="dossier-list__scroll">
      {/* --dossier-list-largeur-colonne-case ramenée à 0 quand la sélection ne se rend pas
          (selectionActive false) : cette variable pilote aussi le décalage (`left`) en cascade de
          "Date d'inscription"/"Candidat" (voir DossierList.css) — sans ce recalage, ces deux colonnes figées
          garderaient un vide à gauche correspondant à la largeur de la case à cocher absente,
          même mécanisme exact que Planification.css/--planification-largeur-colonne-case. */}
      <table className="dossier-list" style={selectionActive ? undefined : { '--dossier-list-largeur-colonne-case': '0rem' }}>
        <thead>
          <tr>
            {/* Sélection multiple (barre d'actions groupées, TableauDeBordAccueil.jsx) — même
                pattern que Planification.jsx (Suivi des tests) : case "tout sélectionner" dans
                l'en-tête, première colonne figée au défilement horizontal (voir DossierList.css,
                --dossier-list-largeur-colonne-case décale désormais "Date d'inscription"/"Candidat"). */}
            {selectionActive && (
              <th scope="col" className="dossier-list__colonne-case">
                <input
                  type="checkbox"
                  checked={toutSelectionne}
                  onChange={onTogglerSelectionnerTout}
                  aria-label="Tout sélectionner"
                />
              </th>
            )}
            {COLONNES.filter((colonne) => !COLONNES_MASQUEES.has(colonne.cle)).map((colonne) => {
              const actif = tri.colonne === colonne.cle;
              // Email/Poste resserrées avec retour à la ligne plutôt que de pousser le tableau en
              // largeur (voir DossierList.css, .dossier-list__colonne-email/-poste) — même demande
              // que la colonne figée "Candidat" ci-dessous, généralisée via une petite table plutôt
              // qu'un enchaînement de ternaires.
              const classeColonne = {
                date_creation: 'dossier-list__colonne-date',
                candidat_nom: 'dossier-list__colonne-figee',
                candidat_email: 'dossier-list__colonne-email',
                postes: 'dossier-list__colonne-poste',
                statut_libelle: 'dossier-list__colonne-statut',
              }[colonne.cle];
              return (
                <th
                  key={colonne.cle}
                  scope="col"
                  // Colonne "Candidat" figée au défilement horizontal (voir
                  // .dossier-list__colonne-figee, DossierList.css) — repère constant pour savoir à
                  // quel dossier se rapportent les colonnes suivantes une fois défilées hors champ,
                  // même patron que .table-utilisateurs__colonne-figee (Utilisateurs.jsx).
                  className={classeColonne}
                  aria-sort={actif ? (tri.ordre === 'asc' ? 'ascending' : 'descending') : 'none'}
                >
                  <button type="button" className="dossier-list__entete-tri" onClick={() => trierPar(colonne.cle)}>
                    {colonne.libelle}
                    <span className="dossier-list__indicateur-tri" aria-hidden="true">
                      {actif ? (tri.ordre === 'asc' ? '▲' : '▼') : ''}
                    </span>
                  </button>
                </th>
              );
            })}
            {actions.length > 0 && (
              <th scope="col" className="dossier-list__colonne-actions">
                Actions
              </th>
            )}
          </tr>
        </thead>
        <tbody>
          {dossiersTries.map((dossier) => {
            // Calculé une seule fois par ligne (pas une fois pour le test de présence, une autre
            // pour le contenu) — voir le rendu de la colonne "Statut" plus bas.
            const infoBulle = infoBulleStatut?.(dossier);
            const sousBadge = sousBadgeStatut?.(dossier);
            return (
            <tr key={dossier.id}>
              {selectionActive && (
                <td className="dossier-list__colonne-case">
                  <input
                    type="checkbox"
                    checked={dossiersSelectionnes.has(dossier.id)}
                    onChange={() => onTogglerSelectionDossier(dossier.id)}
                    aria-label={`Sélectionner ${dossier.candidat_prenom} ${dossier.candidat_nom}`}
                  />
                </td>
              )}
              <td className="dossier-list__colonne-date">
                {(() => {
                  const inscription = formaterDateInscription(dossier.date_creation);
                  if (!inscription) return '–';
                  return (
                    <>
                      <span className="dossier-list__date-inscription">{inscription.date}</span>
                      <span className="dossier-list__heure-inscription">{inscription.heure}</span>
                    </>
                  );
                })()}
              </td>
              <td className="dossier-list__colonne-figee">
                {dossier.candidat_prenom} {nomAvecRangHomonyme(dossier.candidat_nom, dossier.rang_homonyme)}
              </td>
              <td>{dossier.candidat_code_postal || '-'}</td>
              <td>{dossier.candidat_telephone}</td>
              <td className="dossier-list__colonne-email">{emailCoupable(dossier.candidat_email)}</td>
              <td className="dossier-list__colonne-poste">
                {/* Une puce par poste, empilées verticalement plutôt qu'une seule chaîne
                    "poste1, poste2" : reste lisible même quand un candidat coche plusieurs postes
                    bureau ET hôtel (voir BlocDisponibilites.jsx, cases indépendantes). */}
                <div className="dossier-list__postes">
                  {[...(dossier.postesBureau ?? []), ...(dossier.postesHotel ?? [])].map((code) => (
                    <span
                      key={code}
                      className="dossier-list__badge-poste"
                      title={libelleCompletPoste ? libelleCompletPoste(code) : undefined}
                    >
                      {libellePoste ? libellePoste(code, dossier) : code}
                    </span>
                  ))}
                </div>
              </td>
              <td>
                {dossier.experience ? (
                  <StatutBadge
                    libelle={libelleExperience ? libelleExperience(dossier.experience) : dossier.experience}
                    variante={varianteExperience ? varianteExperience(dossier.experience) : 'neutre'}
                  />
                ) : (
                  '-'
                )}
              </td>
              <td className="dossier-list__colonne-statut">
                {/* Infobulle maison au survol/focus (voir infoBulleStatut, commentaire d'en-tête) —
                    même patron CSS pur (opacity 0->1, aucun état React) que
                    .calendrier-hebdo__creneau__infobulle (CalendrierHebdomadaireDisponibilite.css)/
                    .bouton-nouvelle-inscription__infobulle (BoutonNouvelleInscription.css), seuls
                    autres endroits du projet avec une infobulle maison — jamais de librairie de
                    tooltip, absente de ce projet (voir DossierList.css). Wrapper `position:
                    relative` DÉDIÉ (pas le badge lui-même, générique/partagé — voir StatutBadge.jsx)
                    : ne change rien au badge, seulement à sa cellule. `infoBulle` calculé une seule
                    fois par ligne, juste avant ce `return` (voir plus haut) — jamais si
                    `infoBulleStatut` n'est pas fourni (undefined?.() = undefined, falsy).
                    onMouseEnter={infoBulle && positionnerInfobulleStatut} (voir son commentaire
                    d'en-tête) : bascule la bulle en dessous du badge si l'espace au-dessus est
                    insuffisant (audit 2026-09-14, demande utilisateur — 1re ligne du tableau,
                    jusqu'ici coupée par le bord de la fenêtre) — `undefined` sans infobulle sur
                    cette ligne, jamais de handler posé pour rien. */}
                <span
                  className="dossier-list__statut-conteneur"
                  onMouseEnter={infoBulle ? positionnerInfobulleStatut : undefined}
                >
                  <StatutBadge
                    libelle={dossier.statut_libelle}
                    variante={varianteStatut ? varianteStatut(dossier.statut_code) : 'neutre'}
                  />
                  {infoBulle && (
                    <span className="dossier-list__statut-infobulle" aria-hidden="true">
                      {infoBulle.map((ligne, index) => (
                        <span key={index} className="dossier-list__statut-infobulle-ligne">
                          {ligne}
                        </span>
                      ))}
                    </span>
                  )}
                </span>
                {dossier.statut_code === 'valide_pret_embauche' && dossier.piecesACompleter && (
                  <div className="dossier-list__sous-badge-statut">
                    <StatutBadge libelle="Pièces à compléter" variante="alerte" />
                  </div>
                )}
                {sousBadge && <div className="dossier-list__sous-badge-statut">{sousBadge}</div>}
              </td>
              {/* Colonne "Dernière mise à jour" retirée du visuel (demande utilisateur
                  2026-09-10) — dossier.date_maj reste utilisé pour le tri par défaut (voir COLONNES_MASQUEES
                  plus haut), simplement plus affiché en cellule. */}
              {actions.length > 0 && (
                <td className="dossier-list__colonne-actions">
                  {/* display: flex sur un <div> interne plutôt que directement sur le <td> :
                      posé sur la cellule elle-même, ça lui ferait perdre son display: table-cell
                      (donc son étirement/centrage vertical automatique sur la hauteur de la
                      ligne) — décalage visible dès qu'une autre cellule de la même ligne est plus
                      haute (ex. nom de candidat sur deux lignes). */}
                  <div className="dossier-list__actions">
                    {actions
                      .filter((action) => !action.visible || action.visible(dossier))
                      .map((action) => (
                        <button
                          key={action.libelle}
                          type="button"
                          className={
                            [action.alignerADroite && 'dossier-list__action--droite', action.accent && 'dossier-list__action--accent']
                              .filter(Boolean)
                              .join(' ') || undefined
                          }
                          onClick={() => action.onSelectionner(dossier)}
                        >
                          {action.libelle}
                        </button>
                      ))}
                  </div>
                </td>
              )}
            </tr>
            );
          })}
        </tbody>
      </table>
    </IndicateurDefilementHorizontal>
  );
}
