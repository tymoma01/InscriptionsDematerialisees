import { useCallback, useEffect, useState } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom';
import PageBackOffice from '../../core/backOffice/PageBackOffice';
import EnTeteBackOffice from '../../core/auth/EnTeteBackOffice';
import StatutBadge from '../../core/workflow/StatutBadge';
import ModaleConfirmationDpae from './ModaleConfirmationDpae';
import ModaleChoixPegase from './ModaleChoixPegase';
import NotesDossier from '../../core/dossier/NotesDossier';
import {
  ACTION_METTRE_EN_ATTENTE,
  ACTION_MODIFIER,
  ACTION_REJETER,
  ACTION_CLASSER_SANS_SUITE,
  ACTION_ENVOYER_AU_PLANNING,
  ACTION_REACTIVER,
  ACTION_REPASSER_VALIDEE,
  ACTION_TRAITER,
  ACTION_RETRANSMETTRE_RH,
  ACTION_RENVOYER_INSPECTEUR,
  ACTION_TRANSMETTRE_RH,
  ACTION_VALIDER,
  estDemandeTertiaire,
  libelleStatutDpae,
  transitionPossible,
  varianteStatutDpae,
} from '../../core/dpae/statutsDpae';
import { BoutonTelechargerPdfDemande } from '../../core/dpae/TelechargementPdfDpae';
import { libelleSite } from '../../core/dpae/affichageDpae';
import { formaterHeure, formaterHeuresParMois, libelleTypeContrat, libelleDivision } from '../../core/dpae/formatsDpae';
import { libelleNombreJours, nombreJoursCalendaires } from '../../core/dpae/joursCalendaires';
import TableauSemaineType from '../../core/dpae/TableauSemaineType';
import PastilleUrgenceDpae from '../../core/dpae/PastilleUrgenceDpae';
import SuiviPegase from '../../core/dpae/SuiviPegase';
import {
  obtenirDemande,
  validerDemande,
  rejeterDemande,
  mettreEnAttenteDemande,
  transmettreDemandeALaRh,
  renvoyerDemandeAInspecteur,
  classerSansSuiteDemande,
  envoyerAuPlanningDemande,
  retransmettreDemandeALaRh,
  reactiverDemande,
  repasserDemandeEnValidee,
  traiterDemande,
  listerNotesDemande,
  ajouterNoteDemande,
} from '../../services/dpaeService';
import { useSession } from '../../core/auth/useSession';
import { peut, rolesDe } from '../../core/auth/permissions';
import BoutonBlacklister from '../../core/dossier/BoutonBlacklister';
import './DetailDemandeDpae.css';

const FORMAT_DATE = new Intl.DateTimeFormat('fr-FR', { day: '2-digit', month: '2-digit', year: 'numeric' });
const FORMAT_DATE_HEURE = new Intl.DateTimeFormat('fr-FR', {
  day: '2-digit',
  month: '2-digit',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
});

const LIBELLE_PAR_TYPE = {
  nouvelle_embauche: 'Nouvelle embauche',
  prolongation: 'Prolongation',
  ajout_retrait_jours: 'Ajout/retrait de jours',
  passage_cdi: 'Passage CDI',
  changement_horaires_affectation: 'Avenant',
};
const LIBELLE_PAR_POSTE = {
  femme_valet_chambre: 'Femme/Valet de chambre',
  cafetier: 'Cafetier',
  equipier: 'Équipier',
  gouvernant: 'Gouvernant(e)',
  autre: 'Autre',
};

function ligne(libelle, valeur) {
  if (valeur === null || valeur === undefined || valeur === '') return null;
  return (
    <p className="page-detail-dpae__ligne">
      <span className="page-detail-dpae__libelle">{libelle}</span>
      <span>{valeur}</span>
    </p>
  );
}

// Ligne de la fiche du Tertiaire : « – » quand la valeur est absente (ancienne demande sans ces champs).
const ligneTiret = (libelle, valeur) => ligne(libelle, valeur === null || valeur === undefined || valeur === '' ? '–' : valeur);

// Détail d'une demande DPAE (module Demandes DPAE, 2026-09-28). Depuis le 2026-09-30, fiche commune
// à tous les rôles de consultation (Admin, RH, Planning — voir App.jsx, dpaeConsultation),
// ouverte d'un clic depuis « Suivi des demandes DPAE » ; le serveur décide quelles fiches chacun
// peut ouvrir (dpae.routes.js, GET /:id). Les actions Valider/Rejeter ne sont affichées qu'aux
// rôles de traitement RH (RH, Admin), comme côté serveur ; « Transmettre à la RH » et « Renvoyer à
// l'inspecteur » (demande « À valider par le Planning ») au Planning et à l'Admin. « Mettre en attente » : même
// rôles, uniquement sur une demande « À traiter ». Toutes ces actions passent par la même fenêtre de
// confirmation, sans motif : la raison se consigne dans les notes de la demande. Notes propres à la demande
// en bas de fiche, juste avant les actions : lecture et ajout pour tous les rôles de
// consultation (Admin, RH, Planning), même composant et mêmes règles que les notes d'un dossier.
// Titre et couleur de la fenêtre de confirmation, par action.
// Où repart une demande réactivée, d'après le statut de retour calculé par le serveur.
const DESTINATION_REACTIVATION = {
  renvoyee_inspecteur: 'chez l’inspecteur',
  a_valider_planning: 'au Planning',
  envoyee: 'à la RH',
  en_attente: 'à la RH',
};

// Codes de la réponse 409 de la validation qui demandent un choix à la RH (vérification Pégase).
const CODES_CHOIX_PEGASE = ['pegase_correspondance', 'pegase_indisponible'];

const ACTIONS_CONFIRMATION = {
  validation: { titre: 'Valider la demande ?', variante: 'validation' },
  rejet: { titre: 'Rejeter la demande ?', variante: 'rejet' },
  attente: { titre: 'Mettre la demande en attente ?', variante: 'attente' },
  renvoi: { titre: 'Renvoyer la demande à l’inspecteur ?', variante: 'attente' },
  transmission: { titre: 'Transmettre la demande à la RH ?', variante: 'validation' },
  reactivation: { titre: 'Réactiver la demande ?', variante: 'reactivation' },
  traitement: { titre: 'DPAE_TRAITEE', variante: 'traitement' },
  retourValidee: { titre: 'Repasser la demande en « Validée » ?', variante: 'reactivation' },
  retransmission: { titre: 'Transmettre la demande à la RH ?', variante: 'validation' },
  envoiPlanning: { titre: 'Envoyer la demande au Planning ?', variante: 'validation' },
  renvoiFormateur: { titre: 'Renvoyer la demande au formateur ?', variante: 'attente' },
  classement: { titre: 'Classer la demande sans suite ?', variante: 'classement' },
};

// Titre de la fenêtre de confirmation ; une demande du Tertiaire est renvoyée au Planning Tertiaire.
function titreModale(action, tertiaire, numeroDemande) {
  if (tertiaire && action === 'envoiPlanning') return 'Renvoyer la demande au Planning Tertiaire ?';
  if (action === 'traitement') return `Marquer la DPAE n° ${numeroDemande} comme traitée ?`;
  return ACTIONS_CONFIRMATION[action].titre;
}

export default function DetailDemandeDpae() {
  const { demandeId } = useParams();
  const { utilisateur } = useSession();
  const peutTraiter = peut(utilisateur, 'dpaeTraitementRh');
  const peutValiderPlanning = peut(utilisateur, 'dpaeValidationPlanning');
  // Retour vers la liste d'où l'on vient selon le rôle : file RH pour la RH, suivi pour les autres.
  const cheminListe = utilisateur?.roleCode === 'rh' && rolesDe(utilisateur).length === 1 ? '/rh/dpae' : '/coordination/dpae/suivi';
  const navigate = useNavigate();
  // Message de confirmation transmis par le formulaire de modification après l'enregistrement.
  const confirmation = useLocation().state?.confirmation;

  const [demande, setDemande] = useState(null);
  const [chargement, setChargement] = useState(true);
  const [erreur, setErreur] = useState(null);
  const [actionEnCours, setActionEnCours] = useState(false);
  const [erreurAction, setErreurAction] = useState(null);
  // Vrai quand le serveur a refusé la décision (409) : la demande a changé depuis son chargement.
  const [conflit, setConflit] = useState(false);
  // null | 'validation' | 'rejet' | 'attente' | 'renvoi' | 'transmission' | 'retransmission' | 'reactivation' | 'envoiPlanning' | 'classement' — la même fenêtre de
  // confirmation (ModaleConfirmationDpae) pour toutes les actions.
  const [modaleOuverte, setModaleOuverte] = useState(null);
  const [motifRenvoi, setMotifRenvoi] = useState('');
  // Réponse 409 du serveur à la validation : fiche(s) identique(s) dans Pégase ou vérification impossible.
  const [choixPegase, setChoixPegase] = useState(null);

  const charger = () => {
    setChargement(true);
    return obtenirDemande(demandeId)
      .then(setDemande)
      // Refus du serveur (ex. demande d'une autre entité, 403) : son message est affiché tel quel.
      .catch((erreurRequete) => setErreur(erreurRequete.response?.data?.erreur ?? 'Impossible de récupérer cette demande.'))
      .finally(() => setChargement(false));
  };

  // Suivi de l'envoi vers Pégase : la fiche est relue sans afficher l'écran de chargement.
  const rechargerSansAttente = useCallback(
    () =>
      obtenirDemande(demandeId)
        .then(setDemande)
        .catch(() => {}),
    [demandeId],
  );

  useEffect(() => {
    charger();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [demandeId]);

  // Décision (valider, rejeter, mettre en attente) envoyée avec la version de la demande lue : si
  // quelqu'un l'a modifiée entre-temps, le serveur répond 409 et n'enregistre rien — le message est
  // alors affiché avec un bouton pour recharger la demande.
  const decider = async (appel, messageParDefaut) => {
    setActionEnCours(true);
    setErreurAction(null);
    setConflit(false);
    try {
      await appel();
      setModaleOuverte(null);
      await charger();
    } catch (erreurRequete) {
      const reponse = erreurRequete.response;
      if (reponse?.status === 409 && CODES_CHOIX_PEGASE.includes(reponse.data?.code)) {
        setModaleOuverte(null);
        setChoixPegase(reponse.data);
        return;
      }
      if (reponse?.status === 409) {
        setModaleOuverte(null);
        setConflit(true);
      }
      setErreurAction(erreurRequete.response?.data?.erreur ?? messageParDefaut);
    } finally {
      setActionEnCours(false);
    }
  };

  const valider = () => decider(() => validerDemande(demandeId, demande.version), 'Impossible de valider cette demande.');

  // Validation avec le choix de la RH face à Pégase (« Utiliser cette fiche », « Créer quand même », valider
  // sans vérification). « Annuler » ferme la fenêtre : la demande n'est pas validée.
  const validerAvecChoixPegase = (choix) =>
    decider(async () => {
      await validerDemande(demandeId, demande.version, choix);
      setChoixPegase(null);
    }, 'Impossible de valider cette demande.');
  const annulerChoixPegase = () => {
    setChoixPegase(null);
    setErreurAction(null);
  };

  const rejeter = () => decider(() => rejeterDemande(demandeId, demande.version), 'Impossible de rejeter cette demande.');

  const mettreEnAttente = () => decider(() => mettreEnAttenteDemande(demandeId, demande.version), 'Impossible de mettre cette demande en attente.');

  // Passage par le Planning : mêmes garanties de version que les décisions RH.
  const transmettre = () => decider(() => transmettreDemandeALaRh(demandeId, demande.version), 'Impossible de transmettre cette demande à la RH.');

  const traiter = () => decider(() => traiterDemande(demandeId, demande.version), 'Impossible de marquer cette DPAE comme traitée.');

  const repasserEnValidee = () => decider(() => repasserDemandeEnValidee(demandeId, demande.version), 'Impossible de repasser cette demande en « Validée ».');

  const reactiver = () => decider(() => reactiverDemande(demandeId, demande.version), 'Impossible de réactiver cette demande.');

  const retransmettre = () => decider(() => retransmettreDemandeALaRh(demandeId, demande.version), 'Impossible de transmettre cette demande à la RH.');

  const envoyerAuPlanning = () => decider(() => envoyerAuPlanningDemande(demandeId, demande.version), "Impossible d'envoyer cette demande au Planning.");

  const classerSansSuite = () => decider(() => classerSansSuiteDemande(demandeId, demande.version), 'Impossible de classer cette demande sans suite.');

  const renvoyer = () => decider(() => renvoyerDemandeAInspecteur(demandeId, demande.version), "Impossible de renvoyer cette demande à l'inspecteur.");

  // Renvoi au formateur (Tertiaire) : même action, avec le motif saisi dans la fenêtre de confirmation.
  const renvoyerAuFormateur = () =>
    decider(() => renvoyerDemandeAInspecteur(demandeId, demande.version, motifRenvoi), "Impossible de renvoyer cette demande au formateur.");

  const recharger = () => {
    setErreurAction(null);
    setConflit(false);
    charger();
  };

  const fermerModale = () => {
    setMotifRenvoi('');
    setModaleOuverte(null);
    setErreurAction(null);
  };

  if (chargement) {
    return (
      <PageBackOffice>
        <p>Chargement…</p>
      </PageBackOffice>
    );
  }

  if (erreur || !demande) {
    return (
      <PageBackOffice>
        <p role="alert">{erreur ?? 'Demande introuvable.'}</p>
      </PageBackOffice>
    );
  }

  const peutClasser =
    peut(utilisateur, 'dpaeClassementSansSuite') &&
    (peut(utilisateur, 'dpaeClassementSansSuiteToutes') || demande.demandeur_id === utilisateur?.id) &&
    transitionPossible(ACTION_CLASSER_SANS_SUITE, demande.statut);

  // Notes : tous les rôles de consultation, quel que soit le statut (statuts finaux compris) ; l'Inspecteur
  // Hôtellerie seulement sur ses propres demandes (le serveur revérifie).
  const peutAjouterNote = peut(utilisateur, 'dpaeNotes') && (peut(utilisateur, 'dpaeNotesToutes') || demande.demandeur_id === utilisateur?.id);
  const actionsPlanning = peutValiderPlanning && transitionPossible(ACTION_TRANSMETTRE_RH, demande.statut);
  const tertiaire = estDemandeTertiaire(demande);
  // « Envoyer au Planning » : l'auteur Inspecteur Hôtellerie (ou l'Admin) renvoie sa demande corrigée.
  const actionsEnvoiPlanning =
    peut(utilisateur, 'dpaeEnvoiPlanning') &&
    (peut(utilisateur, 'dpaeEnvoiPlanningToutes') || demande.demandeur_id === utilisateur?.id) &&
    transitionPossible(ACTION_ENVOYER_AU_PLANNING, demande.statut);
  // « Transmettre à la RH » d'une demande « En attente » : l'auteur, le Planning et l'Admin ; le serveur revérifie.
  const actionsRetransmission =
    peut(utilisateur, 'dpaeRetransmissionRh') &&
    (peut(utilisateur, 'dpaeRetransmissionRhToutes') || demande.demandeur_id === utilisateur?.id) &&
    transitionPossible(ACTION_RETRANSMETTRE_RH, demande.statut);
  // « Réactiver la demande » : Admin seulement, depuis « Classée sans suite » ; le serveur revérifie.
  const peutReactiver = peut(utilisateur, 'dpaeReactivation') && transitionPossible(ACTION_REACTIVER, demande.statut);
  // « DPAE traitée » : RH et Admin, sur une demande « Validée » seulement ; le serveur revérifie.
  const peutMarquerTraitee = peutTraiter && transitionPossible(ACTION_TRAITER, demande.statut);
  // « Repasser en Validée » : Admin seulement, sur une demande « Traitée ».
  const peutRepasserEnValidee = peut(utilisateur, 'dpaeRetourValidee') && transitionPossible(ACTION_REPASSER_VALIDEE, demande.statut);
  const actionsRh = peutTraiter && (transitionPossible(ACTION_VALIDER, demande.statut) || transitionPossible(ACTION_REJETER, demande.statut));

  // « Modifier la demande » : droit de modification (l'auteur, ou Planning/Admin pour toute demande —
  // le serveur revérifie) ET statut qui l'autorise (« À traiter », « En attente »).
  const peutModifier =
    peut(utilisateur, 'dpaeModification') &&
    (peut(utilisateur, 'dpaeModificationToutes') || demande.demandeur_id === utilisateur?.id) &&
    transitionPossible(ACTION_MODIFIER, demande.statut);

  const nombreJours = nombreJoursCalendaires(demande.date_debut, demande.date_fin);
  const joursConcernes = demande.jours_concernes ?? [];

  return (
    <PageBackOffice>
      <div className="page-detail-dpae">
        <header className="page-detail-dpae__entete">
          <div className="page-detail-dpae__entete-gauche">
            <button type="button" className="page-detail-dpae__retour" onClick={() => navigate(cheminListe)}>
              ← Retour à la liste
            </button>
            <h1>
              {demande.salarie_prenom} {demande.salarie_nom}
            </h1>
            <div className="page-detail-dpae__badges">
              <StatutBadge
                libelle={libelleStatutDpae(demande.statut, demande.division)}
                variante={varianteStatutDpae(demande.statut)}
              />
              {/* Pastille d'urgence, à côté du statut — « À traiter »/« En attente » seulement
                  (core/dpae/PastilleUrgenceDpae.jsx). */}
              <PastilleUrgenceDpae demande={demande} />
              {/* PDF de la fiche, généré côté serveur — rôles de consultation seulement
                  (voir core/dpae/TelechargementPdfDpae.jsx). */}
              <BoutonTelechargerPdfDemande demandeId={demande.id} />
              {peutModifier && (
                <Link to={`/coordination/dpae/${demande.id}/modifier`} className="page-detail-dpae__modifier">
                  Modifier la demande
                </Link>
              )}
              {/* "En un clic accéder à la fiche du candidat" (demande utilisateur, module Demandes
                  DPAE) — dossier_id résolu côté back via candidat_id (voir demandeDpaeRepository.js,
                  requeteDemandesAvecJointures) : absent si le salarié n'est pas un candidat connu
                  du système (saisie libre, voir RechercheCandidatSalarie.jsx), auquel cas ce lien
                  n'a simplement rien à cibler. Même destination que "Étudier le dossier"
                  (TableauDeBordAccueil.jsx) — Validation.jsx reste en lecture seule pour RH (masque
                  déjà "Forcer le statut"/"Embauche" hors forcerStatut/Accueil/Coordination et Planning+admin, voir son
                  commentaire d'en-tête), donc pas de risque d'action involontaire depuis ce lien. */}
              {demande.dossier_id && (
                <Link to={`/recruteur/dossiers/${demande.dossier_id}/validation`} className="page-detail-dpae__lien-candidat">
                  Voir la fiche candidat
                </Link>
              )}
              {/* Même composant que sur tout détail de candidat : seulement si le salarié est un candidat connu. */}
              {demande.dossier_id && <BoutonBlacklister dossierId={demande.dossier_id} />}
              {/* « DPAE traitée » : sur une demande « Validée » seulement, RH et Admin ; même ligne que le PDF,
                  alignée à droite. Le serveur revérifie le droit et le statut. */}
              {peutMarquerTraitee && (
                <button type="button" className="page-detail-dpae__traitee" onClick={() => setModaleOuverte('traitement')} disabled={actionEnCours}>
                  DPAE traitée
                </button>
              )}
            </div>
          </div>
          <EnTeteBackOffice />
        </header>

        {confirmation && (
          <p role="status" className="page-detail-dpae__confirmation">
            {confirmation}
          </p>
        )}

        <section className="page-detail-dpae__bloc">
          <h2>Demande</h2>
          {ligne('Type', LIBELLE_PAR_TYPE[demande.type_demande] ?? demande.type_demande)}
          {ligne('Reçue le', FORMAT_DATE_HEURE.format(new Date(demande.date_creation)))}
          {ligne('Demandée par', `${demande.demandeur_prenom} ${demande.demandeur_nom}`)}
          {demande.date_traitement &&
            ligne(
              'Décidée le',
              `${FORMAT_DATE_HEURE.format(new Date(demande.date_traitement))} par ${demande.traitant_prenom} ${demande.traitant_nom}`,
            )}
          {demande.date_traitee &&
            ligne(
              'Traitée le',
              `${FORMAT_DATE_HEURE.format(new Date(demande.date_traitee))} par ${demande.traitee_par_prenom} ${demande.traitee_par_nom}`,
            )}
          {demande.date_envoi_rh && ligne('Envoyée à la RH le', FORMAT_DATE_HEURE.format(new Date(demande.date_envoi_rh)))}
          {/* Dernière mise en attente : affichée tant que la demande reste « En attente ». */}
          {demande.statut === 'en_attente' &&
            demande.date_mise_en_attente &&
            ligne('Mise en attente le', FORMAT_DATE_HEURE.format(new Date(demande.date_mise_en_attente)))}
        </section>

        {!tertiaire && (
        <>
        <section className="page-detail-dpae__bloc">
          <h2>Salarié</h2>
          {ligne('Téléphone', demande.salarie_telephone)}
          {ligne('A déjà travaillé chez nous', demande.salarie_deja_employe ? 'Oui' : 'Non')}
          {/* Sites d'affectation (référentiel, 2026-09-29) : liste complète NOM (INITIALES) des sites
              liés à la demande ; une demande antérieure au référentiel n'a aucun site lié et
              retombe sur son ancien texte libre (colonne `hotel`, conservée). */}
          {(demande.sites_affectation ?? []).length > 0
            ? ligne(
                "Sites d'affectation",
                demande.sites_affectation.map(libelleSite).join(', '),
              )
            : ligne("Site d'affectation", demande.hotel)}
        </section>

        <section className="page-detail-dpae__bloc">
          <h2>Contrat</h2>
          {ligne('Type de contrat', libelleTypeContrat(demande.type_contrat))}
          {ligne('Motif CDD', demande.motif_cdd === 'remplacement_absent' ? 'Remplacer salarié absent' : demande.motif_cdd === 'surcroit_activite' ? "Surcroît d'activité" : null)}
          {ligne('Salarié remplacé', demande.salarie_remplace_nom)}
          {ligne('Date de fin d’absence', demande.date_fin_absence && FORMAT_DATE.format(new Date(demande.date_fin_absence)))}
          {ligne('Raison du surcroît', demande.raison_surcroit)}
          {ligne('Entité', libelleDivision(demande.division, demande.division_autre))}
          {ligne('Poste', demande.poste === 'autre' ? demande.poste_autre : LIBELLE_PAR_POSTE[demande.poste])}
          {ligne('Échelon', demande.echelon ?? '–')}
          {ligne('Premier jour', demande.date_debut && FORMAT_DATE.format(new Date(demande.date_debut)))}
          {ligne('Dernier jour', demande.date_fin && FORMAT_DATE.format(new Date(demande.date_fin)))}
          {/* Calculé, jamais stocké : premier et dernier jour inclus, sauf CDI (sans dernier jour). */}
          {demande.type_contrat !== 'cdi' && nombreJours !== null && ligne('Nombre total de jours calendaires', libelleNombreJours(nombreJours))}
          {ligne('Heure d’arrivée jour 1', formaterHeure(demande.heure_arrivee_j1))}
          {/* « 08h00 », « 120 h » / « 120,5 h » (2026-10-02) : mêmes formats que le PDF, voir core/dpae/formatsDpae.js. */}
          {ligne('Heures/mois', formaterHeuresParMois(demande.heures_par_mois))}
        </section>

        {demande.modifications_demandees && (
          <section className="page-detail-dpae__bloc">
            <h2>Modifications demandées</h2>
            {ligne('Horaires', demande.modification_horaires ? 'Oui' : null)}
            {ligne('Jours de repos', demande.modification_jours_repos ? 'Oui' : null)}
            {ligne('Hôtel ou poste', demande.modification_affectation ? 'Oui' : null)}
            {ligne('Nouvelle affectation', demande.nouvelle_affectation)}
          </section>
        )}

        {demande.type_demande === 'ajout_retrait_jours' && (
          <section className="page-detail-dpae__bloc">
            <h2>Gestion des jours</h2>
            {ligne('Type', demande.type_changement_jours === 'ajouter' ? 'Ajouter des jours' : 'Retirer des jours')}
            {joursConcernes.length > 0 &&
              ligne(
                'Jours concernés',
                joursConcernes
                  .map((jour) => (jour.date ? FORMAT_DATE.format(new Date(jour.date)) : null))
                  .filter(Boolean)
                  .join(', '),
              )}
            {ligne('Raison', demande.raison_changement_jours)}
          </section>
        )}

        </>
        )}

        {/* Demande du Tertiaire : mêmes sections, dans l'ordre de son formulaire (« – » quand une ancienne demande n'a pas le champ). */}
        {tertiaire && (
          <section className="page-detail-dpae__bloc">
            <h2>Salarié et contrat</h2>
            {ligneTiret('Nom', demande.salarie_nom)}
            {ligneTiret('Prénom', demande.salarie_prenom)}
            {ligneTiret(demande.libelle_date_debut ?? 'Date d’embauche', demande.date_debut && FORMAT_DATE.format(new Date(demande.date_debut)))}
            {ligneTiret('Date de fin', demande.type_contrat === 'cdi' ? null : demande.date_fin && FORMAT_DATE.format(new Date(demande.date_fin)))}
            {ligneTiret('Type de contrat', libelleTypeContrat(demande.type_contrat))}
            {demande.type_contrat === 'cdd' &&
              ligneTiret(
                'Motif du CDD',
                demande.motif_cdd === 'remplacement_absent'
                  ? `Remplacement de ${demande.salarie_remplace_nom || '–'} - ${demande.motif_absence || '–'}`
                  : demande.motif_cdd_libelle,
              )}
            {ligneTiret('Catégorie - Échelon', demande.qualification_libelle)}
            {ligneTiret(
              'Site(s) d’affectation',
              (demande.sites_affectation ?? []).length > 0 ? demande.sites_affectation.map(libelleSite).join(', ') : demande.hotel,
            )}
          </section>
        )}

        <section className="page-detail-dpae__bloc">
          <h2>{tertiaire ? 'Répartition des jours, horaires et temps de pause' : 'Semaine type'}</h2>
          <TableauSemaineType semaineType={demande.semaine_type} sitesAffectation={demande.sites_affectation} />
        </section>


        {demande.autre_chose_signaler && (
          <section className="page-detail-dpae__bloc">
            <h2>Autre chose à signaler</h2>
            <p>{demande.autre_chose_signaler}</p>
          </section>
        )}

        <SuiviPegase pegase={demande.pegase} demandeId={demande.id} utilisateur={utilisateur} onRecharger={rechargerSansAttente} />

        <NotesDossier
          cibleId={demande.id}
          lister={listerNotesDemande}
          ajouter={ajouterNoteDemande}
          texteAucuneNote="Aucune note enregistrée pour cette demande."
          texteErreurChargement="Impossible de récupérer les notes de cette demande."
          // Ajout selon le droit de la demande (peutAjouterNote), jamais selon son statut.
          lectureSeule={!peutAjouterNote}
        />

        {/* Une seule rangée d'actions : « Classer sans suite » seul à gauche (l'auteur Inspecteur Hôtellerie, ou
            Planning et Admin pour toute demande ; le serveur revérifie), les autres actions à droite. */}
        {(peutClasser || peutReactiver || peutRepasserEnValidee || actionsEnvoiPlanning || actionsRetransmission || actionsPlanning || actionsRh) && (
          <section className="page-detail-dpae__actions">
            <div className="page-detail-dpae__actions-gauche">
              {peutClasser && (
                <button type="button" className="page-detail-dpae__classer" onClick={() => setModaleOuverte('classement')} disabled={actionEnCours}>
                  Classer sans suite
                </button>
              )}
              {erreurAction && !modaleOuverte && <p role="alert">{erreurAction}</p>}
              {conflit && (
                <button type="button" onClick={recharger}>
                  Recharger la demande
                </button>
              )}
            </div>
            {peutRepasserEnValidee && (
              <button type="button" className="page-detail-dpae__reactiver" onClick={() => setModaleOuverte('retourValidee')} disabled={actionEnCours}>
                Repasser en Validée
              </button>
            )}
            {peutReactiver && (
              <button type="button" className="page-detail-dpae__reactiver" onClick={() => setModaleOuverte('reactivation')} disabled={actionEnCours}>
                Réactiver la demande
              </button>
            )}
            {actionsEnvoiPlanning && (
              <button type="button" className="page-detail-dpae__valider" onClick={() => setModaleOuverte('envoiPlanning')} disabled={actionEnCours}>
                {tertiaire ? 'Renvoyer au Planning Tertiaire' : 'Envoyer au Planning'}
              </button>
            )}
            {actionsRetransmission && (
              <button type="button" className="page-detail-dpae__valider" onClick={() => setModaleOuverte('retransmission')} disabled={actionEnCours}>
                Transmettre à la RH
              </button>
            )}
            {actionsPlanning && (
              <>
                {transitionPossible(ACTION_RENVOYER_INSPECTEUR, demande.statut) &&
                  (tertiaire ? (
                    // Tertiaire : renvoi au Formateur Tertiaire auteur, avec un motif obligatoire (le serveur revérifie).
                    demande.demandeur_role_code === 'inspecteur' && (
                      <button type="button" className="page-detail-dpae__mettre-en-attente" onClick={() => setModaleOuverte('renvoiFormateur')} disabled={actionEnCours}>
                        Renvoyer au formateur
                      </button>
                    )
                  ) : (
                    <button type="button" className="page-detail-dpae__mettre-en-attente" onClick={() => setModaleOuverte('renvoi')} disabled={actionEnCours}>
                      Renvoyer à l’inspecteur
                    </button>
                  ))}
                <button type="button" className="page-detail-dpae__valider" onClick={() => setModaleOuverte('transmission')} disabled={actionEnCours}>
                  Transmettre à la RH
                </button>
              </>
            )}
            {actionsRh && (
              <>
                <button type="button" className="page-detail-dpae__rejeter" onClick={() => setModaleOuverte('rejet')} disabled={actionEnCours}>
                  Rejeter
                </button>
                {transitionPossible(ACTION_METTRE_EN_ATTENTE, demande.statut) && (
                  <button
                    type="button"
                    className="page-detail-dpae__mettre-en-attente"
                    onClick={() => setModaleOuverte('attente')}
                    disabled={actionEnCours}
                  >
                    Mettre en attente
                  </button>
                )}
                <button type="button" className="page-detail-dpae__valider" onClick={() => setModaleOuverte('validation')} disabled={actionEnCours}>
                  Valider
                </button>
              </>
            )}
          </section>
        )}

        {/* Une seule fenêtre de confirmation pour toutes les actions (titre et couleur selon l'action). */}
        {modaleOuverte && (
          <ModaleConfirmationDpae
            titre={titreModale(modaleOuverte, tertiaire, demande.id)}
            champMotif={modaleOuverte === 'renvoiFormateur' ? { libelle: 'Motif du renvoi (obligatoire)', valeur: motifRenvoi, onChanger: setMotifRenvoi } : null}
            description={modaleOuverte === 'reactivation' ? `Elle repartira ${DESTINATION_REACTIVATION[demande.statut_retour_reactivation] ?? 'au Planning'}.` : undefined}
            variante={ACTIONS_CONFIRMATION[modaleOuverte].variante}
            onConfirmer={{ validation: valider, rejet: rejeter, attente: mettreEnAttente, renvoi: renvoyer, renvoiFormateur: renvoyerAuFormateur, transmission: transmettre, envoiPlanning: envoyerAuPlanning, retransmission: retransmettre, reactivation: reactiver, traitement: traiter, retourValidee: repasserEnValidee, classement: classerSansSuite }[modaleOuverte]}
            onAnnuler={fermerModale}
            enCours={actionEnCours}
            erreur={erreurAction}
          />
        )}
        {choixPegase && (
          <ModaleChoixPegase
            choix={choixPegase}
            onUtiliser={(pegasePersonnelId) => validerAvecChoixPegase({ action: 'utiliser', pegasePersonnelId })}
            onCreer={() => validerAvecChoixPegase({ action: 'creer' })}
            onValiderSansVerification={() => validerAvecChoixPegase({ action: 'valider_sans_verification' })}
            onAnnuler={annulerChoixPegase}
            enCours={actionEnCours}
            erreur={erreurAction}
          />
        )}
      </div>
    </PageBackOffice>
  );
}
