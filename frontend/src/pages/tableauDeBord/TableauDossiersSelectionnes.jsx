import { useState } from 'react';
import { Link } from 'react-router-dom';
import StatutBadge from '../../core/workflow/StatutBadge';
import FiltreEntite from '../../core/dossier/FiltreEntite';
import { useSession } from '../../core/auth/useSession';
import { ROLE_INSPECTEUR_HOTELLERIE, STATUTS_PERIMETRE_INSPECTEUR_HOTELLERIE } from '../../core/auth/permissions';
import { CODE_STATUT_BLACKLISTE } from '../../core/referentiels/statutsDossier';
import './TableauDossiersSelectionnes.css';

// Colonnes triables — même patron que DossierList.jsx/
// Planification.jsx (`cle`/`libelle`/`extraire`, bouton d'en-tête + flèche ▲/▼, voir `trierPar`
// plus bas) : pas de composant/utilitaire commun, dupliqué comme les autres exemples de ce même
// patron dans l'app (voir CLAUDE.md, conventions du projet).
// "Indicateurs" et "Dates clés" volontairement ABSENTES de cette liste : deux colonnes COMPOSITES
// (plusieurs badges/lignes de date par dossier, dont l'ordre relatif porte lui-même du sens — voir
// construireColonnesAlignees plus bas), sans valeur unique qui donnerait un tri à la fois simple et
// utile. "Poste" reste malgré tout triable : même composite en apparence (plusieurs postes
// possibles par dossier), mais DossierList.jsx a déjà tranché ce cas précis — tri sur la liste
// brute jointe (postesBureau + postesHotel), reprise ici à l'identique pour rester cohérente avec
// cet autre écran.
// "Candidat" trie sur candidat_nom (nom de famille) seul, pas la chaîne "prénom nom" affichée —
// même choix, même raison (seul champ stable pour classer un annuaire) que DossierList.jsx/
// Planification.jsx. "N° dossier" trie sur dossier.id (numérique), jamais la colonne "N°" elle-même
// (simple rang d'affichage recalculé à CHAQUE tri, non triable par nature — voir son commentaire de
// rendu plus bas, même principe que DossierList.jsx/Planification.jsx).
const COLONNES_TRIABLES = [
  { cle: 'id', libelle: 'N° dossier', extraire: (dossier) => dossier.id },
  { cle: 'candidat_nom', libelle: 'Candidat', extraire: (dossier) => (dossier.candidat_nom ?? '').toLowerCase() },
  {
    cle: 'postes',
    libelle: 'Poste',
    extraire: (dossier) => [...dossier.postesBureau, ...dossier.postesHotel].join(', '),
  },
  { cle: 'statut_libelle', libelle: 'Statut', extraire: (dossier) => (dossier.statut_libelle ?? '').toLowerCase() },
];

const FORMAT_DATE = new Intl.DateTimeFormat('fr-FR', { day: '2-digit', month: '2-digit', year: 'numeric' });

const UN_JOUR_MS = 24 * 60 * 60 * 1000;

function trouverDateCle(dossier, code) {
  return dossier.datesCles.find((d) => d.code === code)?.date ?? null;
}

// Différence en jours CALENDAIRES (pas en temps écoulé) entre deux dates ISO — 0 si même jour
// civil, même si moins de 24h séparent les deux horodatages (ex. inscription 23h50 -> test
// planifié 00h10 le lendemain = 1 jour calendaire, pas 0 malgré 20 minutes d'écart réelles).
// Bornes ramenées à minuit (fuseau du navigateur, cohérent avec FORMAT_DATE ci-dessus) avant de
// différencier, plutôt qu'un simple `Math.round(ms / UN_JOUR_MS)` sur les horodatages bruts.
function joursCalendairesEntre(dateDebut, dateFin) {
  const debut = new Date(dateDebut);
  const fin = new Date(dateFin);
  const debutMinuit = new Date(debut.getFullYear(), debut.getMonth(), debut.getDate());
  const finMinuit = new Date(fin.getFullYear(), fin.getMonth(), fin.getDate());
  return Math.round((finMinuit - debutMinuit) / UN_JOUR_MS);
}

const [CODE_DELAI_INSCRIPTION_TEST, CODE_DELAI_TEST_VERDICT, CODE_DELAI_FORMATION] = [
  'delai_inscription_test',
  'delai_test_verdict',
  'delai_formation',
];

// Cartes "Volumétrie sur la période" (audit dashboard 2026-09-02, rendues cliquables/filtrantes le
// même jour, 2e passe) — même préfixe que statistiquesService.PREFIXE_VOLUMETRIE/Indicateurs.jsx,
// dupliqué plutôt que partagé (voir CLAUDE.md conventions du projet).
const PREFIXE_VOLUMETRIE = 'volumetrie:';

// Codes de "Dates clés" (dossier.datesCles, toujours inscription/test_planifie?/orientation_*? —
// plus de "verdict_*", retiré le 2026-08-11 car redondant avec la colonne "Statut") dont le badge
// "Indicateurs" correspondant porte EXACTEMENT le même sens (même événement, juste vu depuis deux
// colonnes différentes) — sert à aligner ces lignes de date sur leur badge, au même titre que les
// deux délais ci-dessous : chaque ligne de "Dates clés" garde son libellé texte visible (retour en
// arrière du 2026-08-11 — un retrait tenté juste avant, en s'appuyant uniquement sur cet
// alignement, a été jugé moins lisible), mais l'alignement lui-même reste utile en soi : la même
// information lue à la même hauteur dans les deux colonnes, plutôt qu'à des hauteurs disjointes
// selon l'ordre de clic des tuiles. `orientation_envoi_formation`/`orientation_pret_embauche` ont
// déjà le même code des deux côtés (voir statistiquesService.listerDossiersParIndicateurs) —
// inutile de les lister ici en plus, CODE_DATE === CODE_BADGE pour ces deux-là, gérés par le filet
// `codeBadge ?? d.code` plus bas.
const CODE_BADGE_PAR_CODE_DATE = {
  inscription: 'inscrits',
  test_planifie: 'envoyes_en_test',
};

// Construit, pour UN dossier, les deux colonnes ("Indicateurs" hors postes / "Dates clés") déjà
// alignées ligne à ligne — structure de données commune lue par les DEUX colonnes au même index
//, pour ne plus dépendre d'un calcul indépendant de chaque
// côté : "Indicateurs" est construite dans un ordre canonique (voir le correctif du 2026-08-13
// plus bas — plus l'ordre de clic des tuiles, imprévisible, source du bug corrigé), alors que
// "Dates clés" a un ordre chronologique fixe (inscription → test planifié → orientation) — les
// deux ne coïncident pas naturellement (un badge tardif chronologiquement peut être canonique-
// ment avant un badge précoce, ex. "Retenu" avant "Test réussi") sans cette reconciliation.
//
// Deux natures d'"ancre", unifiées dans une seule liste triée par position chronologique
// (`positionDate`) puis traitées par la même boucle :
// - "existante" (Inscrit↔Inscription, Envoyé en test↔Test planifié, Test réussi/échoué↔Validé/
//   Invalidé, Envoyé en formation/Prêt à l'embauche↔Orienté-formation/Orienté-embauche) : la
//   ligne de date existe déjà dans `dates`, on se contente de CONTRÔLER QUAND elle est consommée
//   pour qu'elle tombe à la hauteur de son badge — rien n'est inséré. `verdict_valide`/
//   `verdict_invalide` (remis en place le 2026-08-12, clic sur
//   le camembert "Tests réussis vs ratés" — même `basculerIndicateur` que les tuiles) : même code
//   des deux côtés, comme `orientation_*`, géré par le filet `codeBadge ?? d.code` plus bas, pas
//   besoin d'entrée dans CODE_BADGE_PAR_CODE_DATE.
// - "délai" (les deux indicateurs de délai) : aucune ligne de date n'existe pour ce badge, une
//   valeur ("X J") est INSÉRÉE À la position choisie, sans consommer d'entrée de `dates`.
// Un badge dont le code n'a pas d'ancre (Retenu, segments "Répartition par poste") reste affiché
// tel quel, sans ligne "Dates clés" dédiée ni tentative d'alignement (pas concerné par cette
// fonction) — pas de date unique associable à un simple statut courant.
// Devant chaque ancre, on recopie tel quel tout ce qui la précède dans chaque colonne, puis on
// COMBLE l'écart de hauteur (nombre de lignes déjà posées) avec des lignes vides du côté le plus
// court, avant de poser l'ancre elle-même — qui tombe donc forcément à la même hauteur des deux
// côtés. Après la dernière ancre, le reste de chaque colonne est recopié tel quel.
//
// "Dates clés" strictement calée sur la sélection des tuiles (décision utilisateur, 2026-08-12 —
// revient sur le "toujours tout l'historique" du 2026-08-11) : une ligne de `dates` dont le badge
// correspondant n'est PAS actuellement sélectionné n'est PLUS émise du tout (ni comme ancre, ni en
// repli) — seulement "consommée" silencieusement par le curseur pour ne pas décaler les ancres
// suivantes. `dates` (positions/dates brutes) reste néanmoins lu SANS filtrage préalable : les deux
// délais continuent de se positionner/calculer sur l'historique COMPLET du dossier (première
// planification, dernière planification avant verdict...), indépendamment de la sélection des
// tuiles "Inscrit"/"Envoyé en test"/"Orienté ..." — comportement déjà validé, à ne pas coupler à ce
// changement (voir estDateBadgeSelectionne, utilisée uniquement au moment d'ÉMETTRE une ligne, pas
// pour le calcul des positions/valeurs de délai).
// Bug corrigé le 2026-08-13 (voir audit) : `badges` venait jusqu'ici de `dossier.indicateurs`
// TEL QUEL, dont l'ordre reflète l'ordre de SÉLECTION (Set `selectionIndicateurs`,
// Indicateurs.jsx, puis `indicateurs.filter(...).map(...)` côté backend qui « respecte l'ordre
// demandé par l'appelant » — statistiquesService.js) — donc l'ordre de CLIC, imprévisible.
// `indexBadge` (position dans `badges`) pilotait pourtant tout le calcul d'alignement ci-dessous
// (boucle de rattrapage, unicité `indexBadgesEmis`...), en supposant implicitement qu'il croît de
// concert avec `positionDate` (l'ordre chronologique des ancres, lui STABLE). Cliquer d'abord une
// part de camembert (ex. "Test réussi", chronologiquement TARDIF) puis une tuile (ex. "Inscrit",
// chronologiquement PRÉCOCE) inversait cette relation : la boucle de rattrapage de la tuile
// "Inscrit" balayait alors "Test réussi" comme un badge SANS ancre (repli générique), avant même
// que son ancre à lui n'ait été traitée — quand son tour arrivait, `indexBadgesEmis` la
// court-circuitait silencieusement, perdant sa ligne de date sans jamais toucher au badge
// lui-même (déjà émis) : exactement le symptôme observé (badge visible, date disparue).
// Correctif : ne plus jamais dériver `indexBadge` de l'ordre de sélection. `badges` est
// désormais reconstruit dans un ordre CANONIQUE, indépendant du clic : les badges ANCRÉS
// (correspondant à une ligne de `dates`, ou à un délai valide) suivent strictement l'ordre
// chronologique de leurs ancres (`positionDate`) — la même relation croissante qu'exploite déjà
// la boucle plus bas, mais garantie PAR CONSTRUCTION plutôt que rattrapée au cas par cas. Les
// badges NON ancrés (ex. "Retenu", sans ligne de date associée) s'intercalent selon
// `ordreCanoniqueIndicateurs` (ordre de lecture fixe du dashboard — Indicateurs.jsx,
// LIBELLES_INDICATEURS), jamais leur ordre de clic. Résultat : pour un même ENSEMBLE
// d'indicateurs sélectionnés, badges et dates sont désormais TOUJOURS construits dans le même
// ordre, quel que soit l'ordre des clics.
function construireColonnesAlignees(dossier, estIndicateurPoste, ordreCanoniqueIndicateurs) {
  const badgesParCode = new Map(
    dossier.indicateurs.filter(({ code }) => !estIndicateurPoste(code)).map((badge) => [badge.code, badge]),
  );
  const dates = dossier.datesCles; // historique complet, non filtré (voir commentaire ci-dessus)

  function estDateBadgeSelectionne(d) {
    const codeBadge = CODE_BADGE_PAR_CODE_DATE[d.code] ?? d.code;
    return badgesParCode.has(codeBadge);
  }

  // Ancres construites SANS indexBadge à ce stade (l'ordre canonique des badges n'est pas encore
  // connu — voir plus bas) : uniquement codeBadge/codeDate/type/positionDate/jours.
  const ancres = [];

  // Ancres "existante" : une par ligne de `dates`, si son badge correspondant est affiché.
  // `codeBadge` (rendu dans "Indicateurs") et `codeDate` (rendu/consommé dans "Dates clés")
  // gardés DISTINCTS : ce sont deux codes différents pour inscrits/inscription et envoyes_en_test/
  // test_planifie (seuls orientation_* partagent le même code des deux côtés).
  dates.forEach((d, indexDate) => {
    const codeBadge = CODE_BADGE_PAR_CODE_DATE[d.code] ?? d.code; // orientation_* : même code des 2 côtés
    if (badgesParCode.has(codeBadge)) {
      ancres.push({ codeBadge, codeDate: d.code, type: 'existante', positionDate: indexDate });
    }
  });

  // Ancre "Délai Inscription → Envoi en test" : insérée juste après "Test planifié" (comme avant).
  // dateDebut/dateFin : les deux dates brutes du segment, affichées EN PLUS du
  // nombre de jours dans "Dates clés" (voir le rendu de 'delai-valeur' plus bas) — jusqu'ici seul
  // le delta était visible ("8 J"), sans les dates elles-mêmes.
  // dateFin = dossier.dateTestPlanifie, PAS dates[indexTestPlanifie].date : ces
  // deux dates ont divergé depuis ce correctif — la ligne "Test planifié" affiche désormais la
  // date/heure RÉELLEMENT prévue pour le test (rendez-vous), alors que ce délai continue
  // volontairement de mesurer jusqu'au basculement de statut (demande utilisateur, voir
  // dossier.dateTestPlanifie/statistiquesService.listerDossiersParIndicateurs). indexTestPlanifie
  // reste néanmoins la bonne position d'insertion (juste après la ligne "Test planifié" si elle est
  // affichée) : seule la VALEUR change, pas le positionnement.
  const indexTestPlanifie = dates.findIndex((d) => d.code === 'test_planifie');
  if (badgesParCode.has(CODE_DELAI_INSCRIPTION_TEST) && indexTestPlanifie !== -1 && dossier.dateTestPlanifie) {
    const dateDebut = trouverDateCle(dossier, 'inscription');
    const dateFin = dossier.dateTestPlanifie;
    ancres.push({
      codeBadge: CODE_DELAI_INSCRIPTION_TEST,
      codeDate: CODE_DELAI_INSCRIPTION_TEST,
      type: 'delai',
      positionDate: indexTestPlanifie + 1,
      jours: joursCalendairesEntre(dateDebut, dateFin),
      dateDebut,
      dateFin,
    });
  }

  // Ancre "délai test → verdict" : plus de ligne "Verdict" à laquelle s'accrocher (retirée) — en
  // fin de liste (`dates.length`, après "Orientation" si présente, sinon juste après "Test
  // planifié") : c'est de toute façon la dernière étape connue de "Dates clés" à ce stade du
  // parcours. Dates de calcul via les champs dédiés `dossier.dateDernierTestPlanifieAvantVerdict`/
  // `dossier.dateVerdict` (pas `dates[...]`, qui ne porte plus l'info verdict) — correctif audit
  // 2026-08-11 : la planification retenue est la PLUS RÉCENTE avant le verdict (définition
  // validée de statistiquesRepository.delaiTestVersVerdict), pas la première.
  if (badgesParCode.has(CODE_DELAI_TEST_VERDICT) && dossier.dateDernierTestPlanifieAvantVerdict && dossier.dateVerdict) {
    ancres.push({
      codeBadge: CODE_DELAI_TEST_VERDICT,
      codeDate: CODE_DELAI_TEST_VERDICT,
      type: 'delai',
      positionDate: dates.length,
      jours: joursCalendairesEntre(dossier.dateDernierTestPlanifieAvantVerdict, dossier.dateVerdict),
      dateDebut: dossier.dateDernierTestPlanifieAvantVerdict,
      dateFin: dossier.dateVerdict,
    });
  }

  // Ancre "délai formation" (audit tableau de bord 2026-08-31, point #5, corrigé le 2026-09-01) —
  // même principe que "délai test → verdict" ci-dessus : pas de ligne "Dates clés" existante à
  // laquelle s'accrocher, calcul via les champs dédiés dossier.dateEntreeFormation/
  // dossier.dateSortieFormation (voir statistiquesService.listerDossiersParIndicateurs). Placée
  // elle aussi en fin de liste (`dates.length`, même positionDate que CODE_DELAI_TEST_VERDICT
  // ci-dessus) : à égalité, l'ordre de construction fait foi (voir commentaire de fonction), donc
  // "délai formation" suit toujours "délai test → verdict" quand les deux sont sélectionnés — ordre
  // chronologique cohérent, la formation se déroulant après le verdict.
  if (badgesParCode.has(CODE_DELAI_FORMATION) && dossier.dateEntreeFormation && dossier.dateSortieFormation) {
    ancres.push({
      codeBadge: CODE_DELAI_FORMATION,
      codeDate: CODE_DELAI_FORMATION,
      type: 'delai',
      positionDate: dates.length,
      jours: joursCalendairesEntre(dossier.dateEntreeFormation, dossier.dateSortieFormation),
      dateDebut: dossier.dateEntreeFormation,
      dateFin: dossier.dateSortieFormation,
    });
  }

  // Ancres "volumétrie" (audit dashboard 2026-09-02, cartes "Volumétrie sur la période" rendues
  // cliquables/filtrantes, 2e passe) — une par code 'volumetrie:<code>' sélectionné, à condition
  // que le dossier ait au moins une occurrence sur la période (voir dossier.occurrencesVolumetrie,
  // statistiquesService.listerDossiersParIndicateurs). Même principe que les ancres "délai"
  // ci-dessus (aucune ligne `dates` existante à laquelle s'accrocher, une valeur CALCULÉE est
  // insérée en fin de liste) mais type dédié 'volumetrie' : la valeur affichée n'est pas un delta
  // en jours entre deux dates, mais TOUTES les dates d'occurrence de la période (consigne
  // utilisateur : "(2) 27/08/2026, 28/08/2026", pas une seule date qui laisserait croire à un seul
  // passage). Triée sur toutes les clés sélectionnées plutôt qu'une seule connue à l'avance
  // (contrairement aux 2 délais ci-dessus, fixes) : n'importe laquelle des 3 cartes peut être
  // sélectionnée, indépendamment des autres.
  [...badgesParCode.keys()]
    .filter((code) => code.startsWith(PREFIXE_VOLUMETRIE))
    .forEach((code) => {
      const occurrences = dossier.occurrencesVolumetrie?.[code];
      if (!occurrences || occurrences.length === 0) return;
      ancres.push({
        codeBadge: code,
        codeDate: code,
        type: 'volumetrie',
        positionDate: dates.length,
        dates: occurrences,
      });
    });

  // Tri stable par position chronologique — à égalité (délai test→verdict sans orientation,
  // positionDate = dates.length pour lui ET pour un éventuel dernier élément "existante"), l'ordre
  // de construction ci-dessus (délai1 avant délai2, "existante" avant "délai") fait déjà foi.
  ancres.sort((a, b) => a.positionDate - b.positionDate);

  // Ordre canonique des badges (voir commentaire de fonction) : fusion à deux curseurs entre
  // - les codes ANCRÉS, dans l'ordre chronologique déjà obtenu ci-dessus (`ancres`, trié par
  //   positionDate) — jamais réordonnés : c'est cet ordre, garanti croissant, qui rend la
  //   divergence à l'origine du bug impossible ;
  // - les codes NON ancrés (aucune ligne de date associée, ex. "Retenu"), placés selon leur rang
  //   dans `ordreCanoniqueIndicateurs` (ordre de lecture fixe du dashboard) — un code non ancré
  //   s'intercale juste avant le premier code ancré qui le suit dans cet ordre de référence (ou en
  //   fin de liste, s'il n'y en a aucun), pour rester lisible (ex. "Retenu" reste visuellement
  //   proche d'"Envoyé en test") sans jamais influencer l'ordre relatif des codes ancrés entre eux.
  const codesAncres = new Set(ancres.map((a) => a.codeBadge));
  const codesNonAncresTries = [...badgesParCode.keys()]
    .filter((code) => !codesAncres.has(code))
    .sort((a, b) => ordreCanoniqueIndicateurs.indexOf(a) - ordreCanoniqueIndicateurs.indexOf(b));

  const ordreBadges = [];
  let curseurNonAncre = 0;
  for (const ancre of ancres) {
    const rangAncre = ordreCanoniqueIndicateurs.indexOf(ancre.codeBadge);
    while (
      curseurNonAncre < codesNonAncresTries.length &&
      ordreCanoniqueIndicateurs.indexOf(codesNonAncresTries[curseurNonAncre]) < rangAncre
    ) {
      ordreBadges.push(codesNonAncresTries[curseurNonAncre]);
      curseurNonAncre += 1;
    }
    ordreBadges.push(ancre.codeBadge);
  }
  while (curseurNonAncre < codesNonAncresTries.length) {
    ordreBadges.push(codesNonAncresTries[curseurNonAncre]);
    curseurNonAncre += 1;
  }

  const badges = ordreBadges.map((code) => badgesParCode.get(code));
  const indexBadgeParCode = new Map(ordreBadges.map((code, index) => [code, index]));
  for (const ancre of ancres) ancre.indexBadge = indexBadgeParCode.get(ancre.codeBadge);

  const indicateurRows = [];
  const dateRows = [];
  let curseurBadge = 0;
  let curseurDate = 0;

  // `indexBadgesEmis` : garde défensive héritée du correctif du 2026-08-12 (avant que `badges` ne
  // soit reconstruit dans un ordre canonique ci-dessus, l'ordre de clic pouvait faire diverger
  // `indexBadge` de `positionDate`). Cette divergence ne devrait plus se produire — `indexBadge`
  // croît désormais avec `positionDate` par construction pour toute ancre — mais la garde reste en
  // place : coût nul, et elle empêche silencieusement toute régression future de dupliquer un
  // badge plutôt que de casser bruyamment.
  const indexBadgesEmis = new Set();
  function emettreBadge(indexBadge) {
    if (indexBadgesEmis.has(indexBadge)) return false;
    indexBadgesEmis.add(indexBadge);
    indicateurRows.push({ type: 'badge', code: badges[indexBadge].code });
    return true;
  }

  for (const ancre of ancres) {
    while (curseurBadge < ancre.indexBadge) {
      emettreBadge(curseurBadge);
      curseurBadge += 1;
    }
    while (curseurDate < ancre.positionDate) {
      // Ne pousse une ligne QUE si son badge est sélectionné (voir commentaire de la fonction) —
      // ne devrait normalement jamais se produire ici : toute date dont le badge est sélectionné a
      // déjà sa propre ancre, traitée à son tour par ce même for. Garde défensive plutôt qu'une
      // hypothèse silencieuse.
      if (estDateBadgeSelectionne(dates[curseurDate])) {
        dateRows.push({ type: 'date', code: dates[curseurDate].code, date: dates[curseurDate].date });
      }
      curseurDate += 1;
    }
    const ecart = indicateurRows.length - dateRows.length;
    if (ecart > 0) {
      for (let k = 0; k < ecart; k += 1) dateRows.push({ type: 'blank', code: `blank-date-${ancre.codeBadge}-${k}` });
    } else if (ecart < 0) {
      for (let k = 0; k < -ecart; k += 1) indicateurRows.push({ type: 'blank', code: `blank-badge-${ancre.codeBadge}-${k}` });
    }
    const badgeEmis = emettreBadge(ancre.indexBadge);
    if (ancre.type === 'delai') {
      dateRows.push({
        type: 'delai-valeur',
        code: ancre.codeDate,
        jours: ancre.jours,
        dateDebut: ancre.dateDebut,
        dateFin: ancre.dateFin,
      });
      // curseurDate ne bouge pas : l'ancre s'insère AVANT dates[ancre.positionDate] (ou en fin de
      // liste), qui reste à consommer par le segment suivant (ou la boucle de fin ci-dessous).
    } else if (ancre.type === 'volumetrie') {
      // Même principe que 'delai' ci-dessus (valeur CALCULÉE, pas une ligne `dates` existante) —
      // curseurDate ne bouge pas non plus ici, même raison.
      dateRows.push({ type: 'volumetrie-valeur', code: ancre.codeDate, dates: ancre.dates });
    } else if (badgeEmis) {
      dateRows.push({ type: 'date', code: dates[ancre.positionDate].code, date: dates[ancre.positionDate].date });
      curseurDate = ancre.positionDate + 1; // celle-ci est bien consommée (ligne existante posée).
    } else {
      // Badge déjà émis par un rattrapage antérieur (voir commentaire au-dessus de la boucle) :
      // sa ligne de date n'est pas non plus émise, mais l'entrée `dates` reste consommée pour ne
      // pas décaler la suite.
      curseurDate = ancre.positionDate + 1;
    }
    curseurBadge = Math.max(curseurBadge, ancre.indexBadge + 1);
  }
  while (curseurBadge < badges.length) {
    emettreBadge(curseurBadge);
    curseurBadge += 1;
  }
  while (curseurDate < dates.length) {
    if (estDateBadgeSelectionne(dates[curseurDate])) {
      dateRows.push({ type: 'date', code: dates[curseurDate].code, date: dates[curseurDate].date });
    }
    curseurDate += 1;
  }

  return { indicateurRows, dateRows };
}

// Tableau consolidé du dashboard KPI (Indicateurs.jsx) : une ligne par dossier satisfaisant TOUS
// les indicateurs sélectionnés à la fois (ET strict, voir
// statistiquesService.listerDossiersParIndicateurs — deux indicateurs mutuellement exclusifs, ex.
// "Test réussi" + "Test raté", donnent donc légitimement un tableau vide). Ce composant se
// contente d'afficher ce qu'il reçoit — la logique de filtrage vit entièrement côté back, aucune
// règle métier propre ici, même esprit que DossierList.jsx.
//
// Composant dédié plutôt qu'extension de DossierList (core/dossier/DossierList.jsx) : les
// colonnes diffèrent trop pour justifier d'alourdir un composant déjà utilisé tel quel par
// TableauDeBordAccueil.jsx/Backoffice.jsx (n° de dossier cliquable — absent de DossierList,
// qui n'affiche qu'un rang d'affichage —, badges d'indicateurs, dates clés du parcours plutôt
// qu'une seule "dernière mise à jour").
//
// `libelleIndicateur`/`varianteIndicateur`/`varianteStatut`/`estIndicateurPoste` : mêmes
// principes que `libellePoste`/`varianteStatut` dans DossierList.jsx — ce composant ne connaît
// aucun code métier propre à ACCECIT, uniquement des fonctions de traduction fournies par
// l'appelant.
//
// Pas de filtrage des badges "redondants" avec le statut de la ligne (essayé puis retiré,
// 2026-08-10) : la colonne affiche systématiquement tous les indicateurs sélectionnés qui
// s'appliquent au dossier — y compris quand un seul indicateur reste pertinent et qu'il est
// redondant avec le statut affiché à côté (voir décision Option A). Pas de risque de doublon
// visuel : `dossier.indicateurs` vient de `selectionIndicateurs`, un Set côté Indicateurs.jsx,
// donc déjà sans code dupliqué par construction.
// Filtre "Entité" (Hôtellerie/Tertiaire, demande utilisateur) — même composant/modèle
// bouton+compteur que Dossiers candidats/Suivi des tests/Suivi des formations (voir
// FiltreEntite.jsx), mais state LOCAL (useState, pas useParametreURL/useEnsembleURL) : même
// convention que le sélecteur "Entité" (typePoste) d'Indicateurs.jsx sur cette même page
// (tableau de bord KPI), qui n'est lui non plus jamais persisté dans l'URL. Combiné en ET avec
// les filtres déjà appliqués en amont par Indicateurs.jsx (période, indicateurs sélectionnés,
// "Entité"/typePoste) : `dossiers` arrive déjà réduit par ces filtres serveur, ce composant ne
// fait qu'ajouter une restriction CLIENT supplémentaire sur ce qu'il reçoit, sans rien connaître
// des filtres d'Indicateurs.jsx lui-même (composant dédié, voir commentaire d'en-tête plus haut).
export default function TableauDossiersSelectionnes({
  dossiers,
  libellePoste,
  libelleIndicateur,
  varianteIndicateur,
  varianteStatut,
  estIndicateurPoste,
  libelleDateCle,
  varianteDateCle,
  ordreCanoniqueIndicateurs,
}) {
  // Inspecteur Hôtellerie : tout est déjà Hôtellerie (pastilles de secteur masquées) ;
  // lien vers la fiche seulement pour un dossier de son périmètre, sinon numéro sans lien.
  const { utilisateur } = useSession();
  // Périmètre de l'Inspecteur appliqué seul (un autre rôle du compte l'élargit, voir rolePerimetre).
  const estInspecteurHotellerie = utilisateur?.rolePerimetre === ROLE_INSPECTEUR_HOTELLERIE;
  const ficheAccessible = (dossier) =>
    !estInspecteurHotellerie ||
    STATUTS_PERIMETRE_INSPECTEUR_HOTELLERIE.includes(dossier.statut_code) ||
    dossier.statut_code === CODE_STATUT_BLACKLISTE;
  const [entitesFiltre, setEntitesFiltre] = useState(new Set());
  const basculerEntiteFiltre = (valeur) => {
    setEntitesFiltre((precedent) => {
      const suivant = new Set(precedent);
      if (suivant.has(valeur)) suivant.delete(valeur);
      else suivant.add(valeur);
      return suivant;
    });
  };

  // Tri des colonnes — voir COLONNES_TRIABLES ci-dessus.
  // colonne: null par défaut (pas de tri actif, ordre de réception tel quel) plutôt qu'une colonne
  // par défaut arbitraire : contrairement à "Dernière mise à jour" (DossierList.jsx) ou "Date et
  // heure du test" (Planification.jsx), aucune colonne de ce tableau n'a de repère chronologique
  // "le plus utile en premier" évident qui justifierait un tri par défaut — état INDÉPENDANT
  // d'entitesFiltre ci-dessus (deux useState distincts) : basculer Hôtellerie/Tertiaire ne
  // réinitialise jamais un tri déjà choisi, et inversement.
  const [tri, setTri] = useState({ colonne: null, ordre: 'asc' });
  const trierPar = (colonne) => {
    setTri((precedent) => {
      if (precedent.colonne === colonne) {
        return { colonne, ordre: precedent.ordre === 'asc' ? 'desc' : 'asc' };
      }
      return { colonne, ordre: 'asc' };
    });
  };

  // Compteurs des boutons — calculés sur `dossiers` TEL QUE REÇU (déjà réduit par les filtres
  // d'Indicateurs.jsx), AVANT le filtre entité lui-même : chaque bouton répond à "combien de
  // dossiers si je clique CE bouton", même principe que compteurHotel/compteurBureau sur
  // TableauDeBordAccueil.jsx/Planification.jsx/SuiviFormation.jsx. postesHotel/postesBureau lus
  // directement (sans `?? []`) : déjà le cas partout ailleurs dans ce fichier (voir le rendu de la
  // colonne "Poste" plus bas), ce composant suppose ces deux tableaux toujours présents sur chaque
  // dossier reçu.
  const compteurHotel = dossiers.filter((dossier) => dossier.postesHotel.length > 0).length;
  const compteurBureau = dossiers.filter((dossier) => dossier.postesBureau.length > 0).length;

  // Un candidat avec les deux familles de postes renseignées n'est pas exclu au double titre
  // (même principe que filtrerDossiers.js/Planification.jsx/SuiviFormation.jsx) : Set vide =
  // aucune restriction.
  const dossiersFiltres =
    entitesFiltre.size === 0
      ? dossiers
      : dossiers.filter(
          (dossier) =>
            (entitesFiltre.has('hotel') && dossier.postesHotel.length > 0) ||
            (entitesFiltre.has('bureau') && dossier.postesBureau.length > 0),
        );

  // Tri appliqué APRÈS le filtre entité ci-dessus (sur ce qui est réellement affiché, pas sur
  // `dossiers` tel que reçu) — sans copie inutile quand aucun tri n'est actif (tri.colonne null,
  // voir son commentaire de déclaration), même check que DossierList.jsx/Planification.jsx
  // n'ont pas besoin de faire (elles ont toujours une colonne de tri active par défaut).
  const dossiersTries = (() => {
    if (!tri.colonne) return dossiersFiltres;
    const colonneTri = COLONNES_TRIABLES.find((colonne) => colonne.cle === tri.colonne);
    const copie = [...dossiersFiltres];
    copie.sort((a, b) => {
      const valeurA = colonneTri.extraire(a);
      const valeurB = colonneTri.extraire(b);
      if (valeurA < valeurB) return tri.ordre === 'asc' ? -1 : 1;
      if (valeurA > valeurB) return tri.ordre === 'asc' ? 1 : -1;
      return 0;
    });
    return copie;
  })();

  if (dossiers.length === 0) {
    return <p className="tableau-dossiers-selectionnes__vide">Aucun dossier pour cette sélection.</p>;
  }

  return (
    <div>
      {/* Largeur contrainte (voir TableauDossiersSelectionnes.css) : FiltreEntite.jsx pose
          width: 100% sur lui-même (pensé pour la colonne de gauche de FiltresStatut.jsx sur les 3
          autres écrans) — ici, sans "Tous" ni boîte de statuts à côté, rien ne le contraint sans
          ce conteneur dédié ; les deux boutons s'étireraient sinon sur toute la largeur du
          tableau. */}
      {!estInspecteurHotellerie && !utilisateur?.secteurImpose && (
      <div className="tableau-dossiers-selectionnes__filtre-entite">
        <FiltreEntite
          entitesFiltre={entitesFiltre}
          onBasculerEntite={basculerEntiteFiltre}
          compteurHotel={compteurHotel}
          compteurBureau={compteurBureau}
        />
      </div>
      )}
      {dossiersTries.length === 0 ? (
        <p className="tableau-dossiers-selectionnes__vide">Aucun dossier ne correspond à ce filtre.</p>
      ) : (
        <div className="tableau-dossiers-selectionnes__scroll">
          <table className="tableau-dossiers-selectionnes">
            <thead>
              <tr>
                {/* Rang d'affichage (1, 2, 3...), pas dossier.id (déjà affiché juste après, voir
                    "N° dossier") — même distinction et même patron que DossierList.jsx
                    (.dossier-list__colonne-numero), sans la variante figée au défilement horizontal :
                    ce tableau n'a pas de colonne figée (voir TableauDossiersSelectionnes.css). */}
                <th scope="col" className="tableau-dossiers-selectionnes__colonne-numero">
                  N°
                </th>
                {/* En-têtes triables (voir COLONNES_TRIABLES/trierPar) : bouton + flèche ▲/▼, même
                    patron que DossierList.jsx/Planification.jsx. className conditionnelle
                    (colonne-dossier) : seule "N° dossier" porte encore une largeur dédiée, les
                    3 autres restent à leur largeur naturelle (inchangé par ce correctif). */}
                {COLONNES_TRIABLES.map((colonne) => {
                  const actif = tri.colonne === colonne.cle;
                  return (
                    <th
                      key={colonne.cle}
                      scope="col"
                      className={colonne.cle === 'id' ? 'tableau-dossiers-selectionnes__colonne-dossier' : undefined}
                      aria-sort={actif ? (tri.ordre === 'asc' ? 'ascending' : 'descending') : 'none'}
                    >
                      <button
                        type="button"
                        className="tableau-dossiers-selectionnes__entete-tri"
                        onClick={() => trierPar(colonne.cle)}
                      >
                        {colonne.libelle}
                        <span className="tableau-dossiers-selectionnes__indicateur-tri" aria-hidden="true">
                          {actif ? (tri.ordre === 'asc' ? '▲' : '▼') : ''}
                        </span>
                      </button>
                    </th>
                  );
                })}
                {/* "Indicateurs"/"Dates clés" volontairement NON triables (voir le commentaire de
                    COLONNES_TRIABLES) : <th> simple, sans bouton. */}
                <th scope="col">Indicateurs</th>
                <th scope="col">Dates clés</th>
              </tr>
            </thead>
            <tbody>
              {dossiersTries.map((dossier, index) => {
                // Calculée UNE fois par dossier, lue par les deux colonnes ci-dessous (Indicateurs
                // hors postes / Dates clés) au même index — voir construireColonnesAlignees plus haut.
                const { indicateurRows, dateRows } = construireColonnesAlignees(dossier, estIndicateurPoste, ordreCanoniqueIndicateurs);
                return (
                  <tr key={dossier.id}>
                    <td className="tableau-dossiers-selectionnes__colonne-numero">{index + 1}</td>
                    <td className="tableau-dossiers-selectionnes__colonne-dossier">
                      {ficheAccessible(dossier) ? (
                        <Link to={`/recruteur/dossiers/${dossier.id}/validation`}>#{dossier.id}</Link>
                      ) : (
                        <span>#{dossier.id}</span>
                      )}
                    </td>
                    <td>
                      {dossier.candidat_prenom} {dossier.candidat_nom}
                    </td>
                    <td>
                      <div className="tableau-dossiers-selectionnes__postes">
                        {[...dossier.postesBureau, ...dossier.postesHotel].map((code) => (
                          <span key={code} className="tableau-dossiers-selectionnes__badge-poste">
                            {libellePoste(code)}
                          </span>
                        ))}
                      </div>
                    </td>
                    <td>
                      <StatutBadge libelle={dossier.statut_libelle} variante={varianteStatut(dossier.statut_code)} />
                    </td>
                    <td>
                      {/* Deux groupes visuellement distincts plutôt qu'une liste unique : un poste
                          ('poste:<code>'/'poste_non_specifie', issu du graphique de répartition) n'est
                          pas un indicateur de pilotage au même titre que "Inscrits"/"Test réussi"/... —
                          même style de puce grise que la colonne "Poste" (badge-poste, pas StatutBadge)
                          pour que le rapprochement visuel entre les deux colonnes soit immédiat.
                          `indicateurRows` (pas dossier.indicateurs directement) : mêmes badges dans le
                          même ordre, ENTRECOUPÉS de lignes vides là où construireColonnesAlignees a dû
                          compenser pour que "Délai Inscription → Envoi en test"/"Délai Test → Formation" tombent à
                          la même hauteur que leur valeur dans "Dates clés" (voir la colonne suivante) —
                          aucun autre badge n'est concerné (item 4, décision utilisateur 2026-08-11). */}
                      <div className="tableau-dossiers-selectionnes__indicateurs">
                        {indicateurRows.map((ligne) =>
                          ligne.type === 'blank' ? (
                            <span
                              key={ligne.code}
                              className="tableau-dossiers-selectionnes__indicateur-ligne tableau-dossiers-selectionnes__indicateur-ligne--vide"
                              aria-hidden="true"
                            />
                          ) : (
                            <span key={ligne.code} className="tableau-dossiers-selectionnes__indicateur-ligne">
                              <StatutBadge libelle={libelleIndicateur(ligne.code)} variante={varianteIndicateur(ligne.code)} />
                            </span>
                          ),
                        )}
                      </div>
                      {dossier.indicateurs.some(({ code }) => estIndicateurPoste(code)) && (
                        <div className="tableau-dossiers-selectionnes__postes tableau-dossiers-selectionnes__postes--indicateurs">
                          {dossier.indicateurs
                            .filter(({ code }) => estIndicateurPoste(code))
                            .map(({ code }) => (
                              <span key={code} className="tableau-dossiers-selectionnes__badge-poste">
                                {libelleIndicateur(code)}
                              </span>
                            ))}
                        </div>
                      )}
                    </td>
                    <td>
                      {/* Dates simples (inscription/test planifié/orientation — plus de "verdict_*",
                          redondant avec la colonne "Statut", retiré le 2026-08-11) : depuis le
                          2026-08-12, affichées SEULEMENT si leur tuile est sélectionnée, exactement
                          comme les badges de la colonne "Indicateurs" — revient sur le "toujours tout
                          l'historique" du 2026-08-11 (voir construireColonnesAlignees,
                          estDateBadgeSelectionne, ci-dessus). AVEC leur libellé texte (revenu le
                          2026-08-11, inchangé par ce nouveau changement). Valeurs de délai (audit
                          2026-09-01 : "(X j) DD/MM/AAAA → DD/MM/AAAA", plus seulement "X J" — format
                          revu le 2026-09-02, jours entre parenthèses en tête — les deux dates du
                          segment sont désormais affichées EN PLUS du delta, sans libellé texte propre
                          — déjà porté par le badge "Indicateurs" à la même hauteur) : déjà
                          conditionnées à la sélection de leur propre tuile depuis un précédent
                          changement, non affectées ici — toujours à la même position verticale que
                          leur badge, voir `dateRows`/construireColonnesAlignees plus haut, qui insère
                          aussi les lignes vides nécessaires à cet alignement. */}
                      <ul className="tableau-dossiers-selectionnes__dates">
                        {dateRows.map((ligne) =>
                          ligne.type === 'blank' ? (
                            <li
                              key={ligne.code}
                              className="tableau-dossiers-selectionnes__date-ligne tableau-dossiers-selectionnes__date-ligne--vide"
                              aria-hidden="true"
                            />
                          ) : ligne.type === 'delai-valeur' ? (
                            <li
                              key={ligne.code}
                              className="tableau-dossiers-selectionnes__date-ligne tableau-dossiers-selectionnes__date-ligne--delai"
                              aria-label={libelleIndicateur(ligne.code)}
                            >
                              <span className="tableau-dossiers-selectionnes__date-valeur">
                                <span className="tableau-dossiers-selectionnes__date-valeur-jours">({ligne.jours} j)</span>{' '}
                                {FORMAT_DATE.format(new Date(ligne.dateDebut))} → {FORMAT_DATE.format(new Date(ligne.dateFin))}
                              </span>
                            </li>
                          ) : ligne.type === 'volumetrie-valeur' ? (
                            // Cartes "Volumétrie sur la période" rendues cliquables/filtrantes (audit
                            // dashboard 2026-09-02, 2e passe) — consigne utilisateur : lister TOUTES
                            // les occurrences du dossier sur la période ("(2) 27/08/2026, 28/08/2026"),
                            // pas une seule date qui laisserait croire à un seul passage alors que la
                            // carte compte des occurrences, pas des dossiers distincts.
                            // Libellé + fond coloré (audit 2026-09-19, demande utilisateur — corrige
                            // l'asymétrie visuelle avec les lignes 'date' ci-dessous, qui portent déjà
                            // ce traitement) : même classe `--${varianteDateCle(...)}` que les lignes
                            // 'date', plus la classe dédiée `--volumetrie` (désormais retirée du CSS,
                            // plus aucun appelant) qui laissait ces lignes sans fond ni libellé visible
                            // — varianteDateCle résout déjà correctement 'volumetrie:<code>' via
                            // varianteIndicateur (voir Indicateurs.jsx), rien à changer côté résolution
                            // de couleur. Libellé via libelleIndicateur (déjà utilisé pour l'aria-label
                            // ci-dessous jusqu'ici, gère 'volumetrie:<code>' contrairement à
                            // libelleDateCle) désormais aussi affiché, pas seulement porté par
                            // l'aria-label — devenu inutile une fois le libellé visible, retiré.
                            <li
                              key={ligne.code}
                              className={`tableau-dossiers-selectionnes__date-ligne tableau-dossiers-selectionnes__date-ligne--${varianteDateCle(ligne.code)}`}
                            >
                              <span className="tableau-dossiers-selectionnes__date-libelle">{libelleIndicateur(ligne.code)}</span>
                              <span className="tableau-dossiers-selectionnes__date-valeur">
                                <span className="tableau-dossiers-selectionnes__date-valeur-jours">({ligne.dates.length})</span>{' '}
                                {ligne.dates.map((date) => FORMAT_DATE.format(new Date(date))).join(', ')}
                              </span>
                            </li>
                          ) : (
                            <li
                              key={ligne.code}
                              className={`tableau-dossiers-selectionnes__date-ligne tableau-dossiers-selectionnes__date-ligne--${varianteDateCle(ligne.code)}`}
                            >
                              <span className="tableau-dossiers-selectionnes__date-libelle">{libelleDateCle(ligne.code)}</span>
                              <span className="tableau-dossiers-selectionnes__date-valeur">
                                {FORMAT_DATE.format(new Date(ligne.date))}
                              </span>
                            </li>
                          ),
                        )}
                      </ul>
                      {/* Pendant du bloc "puces poste" de la colonne "Indicateurs" ci-dessus (même
                          condition `estIndicateurPoste`, même séparateur pointillé) — audit 2026-09-02,
                          décision utilisateur : un poste n'a pas d'ancre dans construireColonnesAlignees
                          (attribut du dossier, pas un événement daté, voir son commentaire d'en-tête),
                          donc aucune ligne de `dateRows` ne lui correspond. Repli sur la date d'ENTRÉE
                          dans le statut COURANT (dossier.dateEntreeStatutCourant, dossierRepository.js —
                          même calcul que les cartes "Effectifs par statut", généralisé à un statut
                          arbitraire) : juste une date ponctuelle, sans les parenthèses "(X j)" des
                          lignes de délai ci-dessus (pas de segment à mesurer ici). Libellé + `title`
                          explicites (pas seulement un badge "Indicateurs" comme pour verdict/orientation)
                          : contrairement à ceux-là, rien côté "Indicateurs" ne porte déjà cette
                          information. Style délibérément discret (voir CSS, même famille visuelle que
                          --delai) pour ne pas laisser croire à une étape du parcours au même titre que
                          les lignes colorées au-dessus. */}
                      {dossier.indicateurs.some(({ code }) => estIndicateurPoste(code)) && dossier.dateEntreeStatutCourant && (
                        <div
                          className="tableau-dossiers-selectionnes__date-ligne tableau-dossiers-selectionnes__date-ligne--poste-courant"
                          title="Date d'entrée dans le statut actuel du dossier"
                        >
                          <span className="tableau-dossiers-selectionnes__date-libelle">Statut actuel depuis</span>
                          <span className="tableau-dossiers-selectionnes__date-valeur">
                            {FORMAT_DATE.format(new Date(dossier.dateEntreeStatutCourant))}
                          </span>
                        </div>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
