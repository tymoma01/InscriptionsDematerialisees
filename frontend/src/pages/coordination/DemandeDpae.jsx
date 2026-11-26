import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import PageBackOffice from '../../core/backOffice/PageBackOffice';
import EnTeteBackOffice from '../../core/auth/EnTeteBackOffice';
import RechercheCandidatSalarie from '../../core/dossier/RechercheCandidatSalarie';
import { useSession } from '../../core/auth/useSession';
import { peut } from '../../core/auth/permissions';
import { creerDemande, listerNotesDemande, modifierDemande, obtenirConfigurationDpae, obtenirDemande } from '../../services/dpaeService';
import {
  JOURS_SEMAINE,
  affecterSitesSemaine,
  analyserHeuresParMois,
  donneesApresChangementPoste,
  donneesFormulaireDepuisDemande,
  divisionDuCandidat,
  donneesInitiales,
  echelonsDeLaDivision,
  champsPropresRenseignes,
  donneesApresChangementEntite,
  echelonsDuPoste,
  joursPrivesDeSite,
  postesProposes,
  qualificationsTertiaire,
  validerFormulaire,
} from '../../core/dpae/formulaireDemandeDpae';
import { libelleNombreJours, nombreJoursCalendaires } from '../../core/dpae/joursCalendaires';
import SelecteurPause from './SelecteurPause';
import SelecteurSitesJour from './SelecteurSitesJour';
import SelecteurSitesAffectation from './SelecteurSitesAffectation';
import ModaleConfirmationDpae from '../rh/ModaleConfirmationDpae';
import VerificationPegase from '../../core/dpae/VerificationPegase';
import './DemandeDpae.css';

// Types de demande — mêmes valeurs que demandeBodySchema (backend/src/api/routes/dpae.routes.js,
// z.enum), dupliquées ici plutôt que partagées (convention du projet, voir CLAUDE.md).
const TYPES_DEMANDE = [
  { code: 'nouvelle_embauche', libelle: 'Nouvelle embauche' },
  { code: 'prolongation', libelle: 'Prolongation' },
  { code: 'ajout_retrait_jours', libelle: 'Ajout/retrait de jours' },
  { code: 'passage_cdi', libelle: 'Passage CDI' },
  { code: 'changement_horaires_affectation', libelle: 'Avenant' },
];


// Formulaire "Nouvelle demande DPAE" (module Demandes DPAE, 2026-09-28) — reprend les sections de
// la maquette d'origine (voir le plan) avec le style de l'outil (PageBackOffice/EnTeteBackOffice,
// mêmes classes .bloc-formulaire que le formulaire d'inscription candidat, voir
// styles/blocFormulaire.css). Pas de brouillon : un seul bouton, « Envoyer au Planning » pour un rôle
// dont les demandes passent d'abord par le Planning (dpaeCreationSoumiseAuPlanning), « Envoyer à la
// RH » pour les autres, désactivé tant que le formulaire n'est pas complet — même esprit que la maquette (voir demandeDpaeService.js,
// pas de statut brouillon côté back).
//
// "Jours concernés" (ajout/retrait de jours) : simple liste de dates ajoutées/retirées une à une,
// plutôt que la grille tactile de la maquette — même donnée finale (un tableau de dates), pour un
// premier jet plus simple à développer/tester (voir le plan, section Simplifications).
//
// Note sur la modification (mode modification) : TOUJOURS obligatoire ; les 3 dernières notes de la
// demande s'affichent en lecture seule au-dessus du champ. Elle est enregistrée avec la modification,
// dans la même transaction côté serveur. Enregistrer ne change jamais le statut de la demande.
//
// Mode modification (route /coordination/dpae/:demandeId/modifier) : le MÊME formulaire, prérempli
// avec la demande existante (donneesFormulaireDepuisDemande) ; « Enregistrer les modifications »
// envoie la demande complète et la version lue (PUT /api/dpae/:id), « Annuler » revient à la fiche.
const LONGUEUR_MAX_NOTE = 1000;
const NOMBRE_NOTES_AFFICHEES = 3;
const FORMAT_DATE_NOTE = new Intl.DateTimeFormat('fr-FR', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });

function FormulaireDemandeDpae({ demande, onRecharger }) {
  const modification = Boolean(demande);
  const [noteModification, setNoteModification] = useState('');
  // Dernières notes de la demande (plus récentes d'abord), affichées au-dessus du champ de note.
  const [dernieresNotes, setDernieresNotes] = useState([]);
  const [erreurNotes, setErreurNotes] = useState(false);
  useEffect(() => {
    if (!modification) return;
    listerNotesDemande(demande.id)
      .then((notes) => setDernieresNotes(notes.slice(0, NOMBRE_NOTES_AFFICHEES)))
      .catch(() => setErreurNotes(true));
  }, [modification, demande?.id]);
  const navigate = useNavigate();
  const { utilisateur } = useSession();
  const [donnees, setDonnees] = useState(() => (demande ? donneesFormulaireDepuisDemande(demande) : donneesInitiales()));
  // Vérification Pégase (facultative) : dernière vérification, et fiche retenue par « C'est cette personne »
  // (`pegaseChoisiModifie` : le choix a changé dans cette session, il est alors envoyé avec la demande).
  const [verificationPegase, setVerificationPegase] = useState(() => demande?.verificationPegase ?? null);
  const [pegaseChoisi, setPegaseChoisi] = useState(() => (demande?.verificationPegase?.choix === 'c_est_cette_personne' ? demande.verificationPegase.pegasePersonnelIdChoisi : null));
  const [pegaseChoisiModifie, setPegaseChoisiModifie] = useState(false);
  const retenirFichePegase = (idPegase) => {
    setPegaseChoisi(idPegase);
    setPegaseChoisiModifie(true);
  };
  const apresVerificationPegase = (verification) => {
    setVerificationPegase(verification);
    if (pegaseChoisi && !verification.correspondances?.some((fiche) => fiche.id === pegaseChoisi)) retenirFichePegase(null);
  };
  const choisirFichePegase = (fiche) => {
    retenirFichePegase(fiche.id);
    definir('salarieDejaEmploye', true);
  };
  // Vrai quand le serveur a refusé l'enregistrement (409) : la demande a changé depuis son
  // chargement. La saisie reste à l'écran ; recharger la remplace par la version à jour.
  const [conflit, setConflit] = useState(false);
  const [envoiEnCours, setEnvoiEnCours] = useState(false);
  const [erreur, setErreur] = useState(null);
  // Bloc « Site(s) d'affectation » : replié à l'ouverture du formulaire, déplié automatiquement si
  // l'on tente d'envoyer sans site (voir envoyer) — d'où un état tenu ici, pas dans le sélecteur.
  const [sitesOuverts, setSitesOuverts] = useState(false);
  // Champs obligatoires : pas de `required` HTML (il empêcherait d'afficher le message dédié sous le
  // champ). À la première tentative d'envoi, tous les champs en erreur sont signalés (validerFormulaire,
  // mêmes messages que le serveur), le formulaire défile vers le premier, et les erreurs suivent ensuite
  // la saisie. `semaineSignalee` : après le retrait d'un site, les jours privés de site sont signalés
  // tout de suite, sans attendre l'envoi.
  const [tentativeEnvoi, setTentativeEnvoi] = useState(false);
  const [semaineSignalee, setSemaineSignalee] = useState(false);
  const refsChamps = useRef({});
  // Sites connus (nom et initiales) pour la liste « site par jour » : sites actifs chargés par le
  // sélecteur, plus ceux déjà liés à la demande modifiée (un site désactivé depuis reste affiché).
  const [sitesChargees, setSitesChargees] = useState([]);

  // Correspondance poste -> échelons (configuration de l'entité). Tant qu'elle n'est pas chargée,
  // aucun échelon n'est demandé ; le serveur reste seul juge.
  const [configuration, setConfiguration] = useState({});
  useEffect(() => {
    obtenirConfigurationDpae()
      .then(setConfiguration)
      .catch(() => setConfiguration({}));
  }, []);
  // Entité imposée au rôle (Formateur Tertiaire, Planning Tertiaire : Tertiaire, non modifiable ; rôles de
  // l'Hôtellerie : pas de Tertiaire) ; libre pour l'Admin.
  const entiteImposee = configuration.entiteImposee ?? null;
  // Tant que la configuration n'est pas lue, l'entité du rôle est inconnue : rien n'est proposé.
  const configurationChargee = 'entiteImposee' in configuration;
  // Formulaire du Tertiaire (modèle papier) : tout vient de la configuration de l'entité.
  const tertiaire = donnees.division === 'tertiaire';
  const configTertiaire = configuration.tertiaire ?? {};
  const qualifications = qualificationsTertiaire(configuration);
  const typesDemandeTertiaire = configTertiaire.typesDemande ?? [];
  const typeUniqueTertiaire = tertiaire && typesDemandeTertiaire.length === 1 ? typesDemandeTertiaire[0] : null;
  useEffect(() => {
    if (typeUniqueTertiaire && donnees.typeDemande !== typeUniqueTertiaire.code) setDonnees((precedent) => ({ ...precedent, typeDemande: typeUniqueTertiaire.code }));
  }, [typeUniqueTertiaire, donnees.typeDemande]);
  const echelonsParPoste = echelonsDeLaDivision(configuration, donnees.division);
  const postes = postesProposes(donnees.division);
  const libelleEnvoi =
    peut(utilisateur, 'dpaeCreationSoumiseAuPlanning') ? (tertiaire ? 'Envoyer au Planning Tertiaire' : 'Envoyer au Planning') : 'Envoyer à la RH';

  // Entité imposée : appliquée au formulaire dès que la configuration est connue (candidat choisi compris).
  useEffect(() => {
    if (entiteImposee === 'tertiaire' && donnees.division !== 'tertiaire') {
      setDonnees((precedent) => ({ ...precedent, division: 'tertiaire', divisionAutre: '' }));
    }
  }, [entiteImposee, donnees.division]);

  // Un poste (ou une catégorie de qualification) qui n'existe pas dans l'entité choisie est effacé, avec son échelon.
  const codesPostes = tertiaire ? qualifications.map((qualification) => qualification.code) : postes.map((poste) => poste.code);
  const qualificationsChargees = !tertiaire || qualifications.length > 0;
  useEffect(() => {
    if (qualificationsChargees && donnees.poste && !codesPostes.includes(donnees.poste)) {
      setDonnees((precedent) => ({ ...precedent, poste: '', posteAutre: '', echelon: '' }));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [donnees.poste, tertiaire, qualificationsChargees]);

  // Le formulaire du Tertiaire ne pose pas ces questions : valeurs neutres, jamais cochées à la place du demandeur.
  useEffect(() => {
    if (tertiaire && donnees.salarieDejaEmploye !== false) setDonnees((precedent) => ({ ...precedent, salarieDejaEmploye: false }));
  }, [tertiaire, donnees.salarieDejaEmploye]);

  // Changement d'entité (Admin) : appliqué tout de suite si rien de propre à l'entité n'est renseigné, sinon après
  // confirmation (les champs propres à l'entité sont réinitialisés).
  const [entiteEnAttente, setEntiteEnAttente] = useState(null);
  const demanderChangementEntite = (nouvelle) => {
    if (nouvelle === (tertiaire ? 'tertiaire' : 'hotellerie')) return;
    if (champsPropresRenseignes(donnees, Boolean(typeUniqueTertiaire))) setEntiteEnAttente(nouvelle);
    else setDonnees((precedent) => donneesApresChangementEntite(precedent, nouvelle));
  };

  const definir = (champ, valeur) => setDonnees((precedent) => ({ ...precedent, [champ]: valeur }));

  // `candidat` nul : soit une nouvelle saisie libre efface la sélection au fil de la frappe (voir
  // onChanger ci-dessous), soit l'agent clique "Retirer" (RechercheCandidatSalarie.jsx) — dans les
  // deux cas, nom ET prénom doivent repartir vides pour une ressaisie propre, pas seulement
  // candidatId (bug signalé : "Retirer" ne vidait pas les champs, donnant l'impression de ne rien
  // faire alors que seule la mention "Candidat existant sélectionné" disparaissait).
  const selectionnerCandidat = (candidat) => {
    if (!candidat) {
      setDonnees((precedent) => ({ ...precedent, candidatId: null, salarieNom: '', salariePrenom: '' }));
      return;
    }
    setDonnees((precedent) => ({
      ...precedent,
      candidatId: candidat.id,
      salarieNom: candidat.nom,
      salariePrenom: candidat.prenom,
      division: divisionDuCandidat(candidat, precedent.division),
    }));
  };

  const definirJourSemaine = (index, champs) => {
    setDonnees((precedent) => ({
      ...precedent,
      semaineType: precedent.semaineType.map((jour, indexJour) => (indexJour === index ? { ...jour, ...champs } : jour)),
    }));
  };

  // Bascule Travail/Repos : un jour de repos n'a pas de site ; avec un seul site, un jour travaillé le
  // reçoit aussitôt.
  const basculerJour = (index, statut) => {
    setDonnees((precedent) => ({
      ...precedent,
      semaineType: affecterSitesSemaine(
        precedent.semaineType.map((jour, indexJour) => (indexJour === index ? { ...jour, statut } : jour)),
        precedent.sitesAffectationIds,
      ),
    }));
  };

  const ajouterJourConcerne = () => definir('joursConcernes', [...donnees.joursConcernes, { date: '' }]);
  const definirJourConcerne = (index, date) =>
    definir(
      'joursConcernes',
      donnees.joursConcernes.map((jour, indexJour) => (indexJour === index ? { date } : jour)),
    );
  const retirerJourConcerne = (index) =>
    definir(
      'joursConcernes',
      donnees.joursConcernes.filter((_, indexJour) => indexJour !== index),
    );

  // Sélection de sites : les jours de la semaine type sont réaffectés (un seul site : attribué à tous les
  // jours travaillés ; un site retiré : les jours qui l'utilisaient sont vidés et signalés).
  const changerSites = (ids) => {
    const ancienne = donnees.semaineType;
    const nouvelle = affecterSitesSemaine(ancienne, ids);
    if (joursPrivesDeSite(ancienne, nouvelle, ids).length > 0) setSemaineSignalee(true);
    setDonnees((precedent) => ({ ...precedent, sitesAffectationIds: ids, semaineType: nouvelle }));
  };

  const sitesConnus = useMemo(() => {
    const parId = new Map((demande?.sites_affectation ?? []).map((site) => [site.id, site]));
    for (const site of sitesChargees) parId.set(site.id, site);
    return parId;
  }, [demande, sitesChargees]);
  const sitesSelectionnes = donnees.sitesAffectationIds.map((id) => sitesConnus.get(id)).filter(Boolean);
  const plusieursSites = donnees.sitesAffectationIds.length > 1;

  const erreurs = useMemo(
    () => validerFormulaire(donnees, echelonsParPoste, tertiaire ? { tertiaire: true, limiteTexte: configTertiaire.limiteTexte } : {}),
    [donnees, echelonsParPoste, tertiaire, configTertiaire.limiteTexte],
  );
  const echelonsPoste = echelonsDuPoste(echelonsParPoste, donnees.poste);
  const messageErreur = (champ) => {
    const visible = tentativeEnvoi || (semaineSignalee && champ.startsWith('semaine:'));
    return visible ? erreurs.find((erreur) => erreur.champ === champ)?.message : undefined;
  };
  const refChamp = (champ) => (element) => {
    refsChamps.current[champ] = element;
  };
  const erreurChamp = (champ) => {
    const message = messageErreur(champ);
    return (
      message && (
        <p role="alert" className="page-demande-dpae__erreur-champ">
          {message}
        </p>
      )
    );
  };

  const nombreJours = nombreJoursCalendaires(donnees.dateDebut, donnees.dateFin);
  const estAjoutRetraitJours = donnees.typeDemande === 'ajout_retrait_jours';
  // CDD de remplacement : seul cas où "Nom du salarié remplacé" est obligatoire
  // — même règle côté serveur (dpae.routes.js, demandeBodySchema). Dans tous les autres cas (CDI,
  // CDD de surcroît d'activité), la valeur éventuellement saisie n'est pas envoyée (voir envoyer).
  const estCddRemplacement = donnees.typeContrat === 'cdd' && donnees.motifCdd === 'remplacement_absent';

  // Les champs contrôlés par validerFormulaire (sites, contrat, poste, dates, site par jour…) sont
  // traités à part : pour que l'agent puisse TENTER d'envoyer sans les avoir renseignés et voir le
  // message dédié (voir envoyer), le bouton « Envoyer » ne dépend que des AUTRES champs obligatoires.
  // L'envoi lui-même reste bloqué tant que l'un d'eux manque (et refusé côté serveur de toute façon).
  const formulaireCompletHorsSites =
    donnees.typeDemande &&
    donnees.salarieNom.trim() &&
    donnees.salariePrenom.trim() &&
    (!estCddRemplacement || tertiaire || donnees.salarieRemplaceNom.trim()) &&
    (tertiaire || (donnees.verifBesoinHotel && donnees.verifTousJoursInclus && donnees.verifNonPlanification)) &&
    (!modification || noteModification.trim());

  const envoyer = async (evenement) => {
    evenement.preventDefault();
    if (!formulaireCompletHorsSites || envoiEnCours) return;
    setTentativeEnvoi(true);
    if (erreurs.length > 0) {
      // Bloc Sites déplié et défilement vers le premier champ en erreur (ordre du formulaire) — aucune
      // requête n'est envoyée.
      if (erreurs.some((erreur) => erreur.champ === 'sites')) setSitesOuverts(true);
      refsChamps.current[erreurs[0].champ]?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      return;
    }

    setEnvoiEnCours(true);
    setErreur(null);
    setConflit(false);
    try {
      const { candidatId, heuresParMois, heureDebutCommune, heureFinCommune, pauseCommuneMinutes, ...reste } = donnees;

      // Semaine type envoyée telle quelle si horaires différents par jour, sinon les heures
      // communes sont recopiées sur chaque jour "travail" — le back reçoit toujours la même forme
      // (un tableau de 7 entrées), sans avoir à connaître cette bascule d'interface.
      const semaineHoraires = donnees.horairesDifferentsParJour
        ? donnees.semaineType
        : donnees.semaineType.map((jour) =>
            jour.statut === 'travail'
              ? { ...jour, heureDebut: heureDebutCommune, heureFin: heureFinCommune, pauseMinutes: pauseCommuneMinutes }
              : jour,
          );
      // Site par jour : un jour de repos n'en a pas, un seul site est attribué à tous les jours travaillés.
      const semaineType = affecterSitesSemaine(semaineHoraires, donnees.sitesAffectationIds);
      // CDI : motif, dernier jour et champs du CDD ne sont pas envoyés (champs masqués). Avenant : ni
      // motif ni remplacement, dernier jour facultatif.
      const estCdd = donnees.typeContrat === 'cdd';
      const aDernierJour = estCdd || (!tertiaire && donnees.typeContrat === 'avenant');
      const corps = {
        ...reste,
        candidatId: candidatId || undefined,
        motifCdd: estCdd ? reste.motifCdd : undefined,
        dateFin: aDernierJour ? reste.dateFin || undefined : undefined,
        dateFinAbsence: estCdd ? reste.dateFinAbsence : undefined,
        raisonSurcroit: estCdd ? reste.raisonSurcroit : undefined,
        salarieRemplaceNom: estCddRemplacement ? reste.salarieRemplaceNom : undefined,
        motifAbsence: tertiaire && estCddRemplacement ? reste.motifAbsence : undefined,
        heuresParMois: analyserHeuresParMois(heuresParMois) ?? undefined,
        semaineType,
        joursConcernes: donnees.joursConcernes.filter((jour) => jour.date),
        verificationPegaseId: verificationPegase?.verificationId || undefined,
        pegasePersonnelIdChoisi: pegaseChoisiModifie ? pegaseChoisi : undefined,
      };
      if (modification) {
        const resultat = await modifierDemande(demande.id, { ...corps, version: demande.version, noteModification: noteModification.trim() });
        // Version inchangée : seule la note a été enregistrée (aucun changement de la demande).
        const confirmation = resultat.version === demande.version ? 'La note a été enregistrée.' : 'Les modifications de la demande ont été enregistrées.';
        navigate(`/rh/dpae/${demande.id}`, { state: { confirmation } });
      } else {
        await creerDemande(corps);
        navigate('/coordination/dpae/suivi');
      }
    } catch (erreurRequete) {
      setConflit(erreurRequete.response?.status === 409);
      setErreur(erreurRequete.response?.data?.erreur ?? (modification ? "Impossible d'enregistrer les modifications." : "Impossible d'envoyer la demande."));
    } finally {
      setEnvoiEnCours(false);
    }
  };

  return (
    <PageBackOffice>
      <div className="page-demande-dpae">
        <header className="page-demande-dpae__entete">
          <h1>{modification ? `Modifier la demande DPAE n° ${demande.id}` : 'Nouvelle demande DPAE'}</h1>
          <EnTeteBackOffice />
        </header>

        <form onSubmit={envoyer}>
          {/* Premier choix de la page : le reste du formulaire s'adapte à l'entité. Rôle à entité fixe : simple
              mention en lecture seule ; Admin : choix Hôtellerie / Tertiaire (confirmation si le formulaire est
              déjà commencé, car les champs propres à l'entité sont réinitialisés). */}
          {configurationChargee && entiteImposee !== null && (
            // Même mise en forme que les titres de secteur du menu « Vues » (classe de BarreNavigation.css).
            <p className="barre-navigation__vues-secteur" data-secteur={entiteImposee} data-actif="true">
              Entité : {entiteImposee === 'tertiaire' ? 'Tertiaire' : 'Hôtellerie'}
            </p>
          )}
          {configurationChargee && entiteImposee === null && (
            <fieldset className="bloc-formulaire page-demande-dpae__choix-entite">
              <legend>Entité de la demande</legend>
              {/* Mêmes pastilles de secteur que les titres du menu « Vues » ; l'option choisie est mise en évidence. */}
              <label className="champ-inline barre-navigation__vues-secteur" data-secteur="hotellerie" data-actif={String(!tertiaire)}>
                <input type="radio" name="entiteDemande" checked={!tertiaire} onChange={() => demanderChangementEntite('hotellerie')} />
                Hôtellerie
              </label>
              <label className="champ-inline barre-navigation__vues-secteur" data-secteur="tertiaire" data-actif={String(tertiaire)}>
                <input type="radio" name="entiteDemande" checked={tertiaire} onChange={() => demanderChangementEntite('tertiaire')} />
                Tertiaire
              </label>
            </fieldset>
          )}

          <fieldset className="bloc-formulaire">
            <legend>Informations de saisie</legend>
            <label>
              <span>
                Il s&rsquo;agit de… <span className="champ-obligatoire">*</span>
              </span>
              {typeUniqueTertiaire ? (
                // Tertiaire : un seul type de demande (configuration de l'entité), prérempli et en lecture seule.
                <input type="text" value={typeUniqueTertiaire.libelle} readOnly />
              ) : (
                <select value={donnees.typeDemande} onChange={(e) => definir('typeDemande', e.target.value)} required>
                  <option value="">Choisir…</option>
                  {TYPES_DEMANDE.map((type) => (
                    <option key={type.code} value={type.code}>
                      {type.libelle}
                    </option>
                  ))}
                </select>
              )}
            </label>
          </fieldset>

          {!tertiaire && (
          <>
          <fieldset className="bloc-formulaire">
            <legend>Données du salarié</legend>
            <label>
              <span>
                Nom <span className="champ-obligatoire">*</span>
              </span>
              <RechercheCandidatSalarie
                valeur={donnees.salarieNom}
                onChanger={(valeur) => {
                  definir('salarieNom', valeur);
                  if (donnees.candidatId) definir('candidatId', null);
                }}
                onSelectionnerCandidat={selectionnerCandidat}
                candidatId={donnees.candidatId}
              />
            </label>
            <label>
              <span>
                Prénom <span className="champ-obligatoire">*</span>
              </span>
              <input
                type="text"
                value={donnees.salariePrenom}
                onChange={(e) => definir('salariePrenom', e.target.value)}
                required
              />
            </label>
            <label>
              <span>Téléphone</span>
              <input type="tel" value={donnees.salarieTelephone} onChange={(e) => definir('salarieTelephone', e.target.value)} />
            </label>

            <div ref={refChamp('salarieDejaEmploye')}>
              <fieldset>
                <legend>
                  A déjà travaillé chez nous ? <span className="champ-obligatoire">*</span>
                </legend>
                <label className="champ-inline">
                  <input
                    type="radio"
                    name="salarieDejaEmploye"
                    checked={donnees.salarieDejaEmploye === true}
                    onChange={() => definir('salarieDejaEmploye', true)}
                  />
                  Oui
                </label>
                <label className="champ-inline">
                  <input
                    type="radio"
                    name="salarieDejaEmploye"
                    checked={donnees.salarieDejaEmploye === false}
                    onChange={() => {
                      definir('salarieDejaEmploye', false);
                      if (pegaseChoisi) retenirFichePegase(null);
                    }}
                  />
                  Non
                </label>
              </fieldset>
              {erreurChamp('salarieDejaEmploye')}
            </div>

            {peut(utilisateur, 'dpaePegaseVerification') && (
              <VerificationPegase
                nom={donnees.salarieNom}
                prenom={donnees.salariePrenom}
                candidatId={donnees.candidatId}
                division={donnees.division}
                demandeId={demande?.id}
                verification={verificationPegase}
                onVerifie={apresVerificationPegase}
                onChoisir={choisirFichePegase}
                pegasePersonnelIdChoisi={pegaseChoisi}
              />
            )}

            {/* Site(s) d'affectation : sélection d'un ou plusieurs sites du référentiel,
                au moins un obligatoire (envoi bloqué sinon, voir envoyer) — contrôlé aussi côté
                serveur (dpae.routes.js, sitesAffectationIds). Remplace le champ texte libre. Bloc
                replié par défaut, déplié automatiquement sur une tentative d'envoi sans site. */}
            <div ref={refChamp('sites')}>
              <SelecteurSitesAffectation
                selection={donnees.sitesAffectationIds}
                onChangerSelection={changerSites}
                ouvert={sitesOuverts}
                onChangerOuvert={setSitesOuverts}
                onSitesCharges={setSitesChargees}
              />
              {erreurChamp('sites')}
            </div>
          </fieldset>

          <fieldset className="bloc-formulaire">
            <legend>Paramètres du contrat</legend>
            <div ref={refChamp('typeContrat')}>
            <fieldset>
              <legend>
                Type de contrat <span className="champ-obligatoire">*</span>
              </legend>
              <label className="champ-inline">
                <input
                  type="radio"
                  name="typeContrat"
                  checked={donnees.typeContrat === 'cdd'}
                  onChange={() => definir('typeContrat', 'cdd')}
                />
                CDD
              </label>
              <label className="champ-inline">
                <input
                  type="radio"
                  name="typeContrat"
                  checked={donnees.typeContrat === 'cdi'}
                  onChange={() => definir('typeContrat', 'cdi')}
                />
                CDI
              </label>
              <label className="champ-inline">
                <input
                  type="radio"
                  name="typeContrat"
                  checked={donnees.typeContrat === 'avenant'}
                  onChange={() => definir('typeContrat', 'avenant')}
                />
                AVENANT
              </label>
            </fieldset>
            {erreurChamp('typeContrat')}
            </div>

            {donnees.typeContrat === 'cdd' && (
              <>
                <div ref={refChamp('motifCdd')}>
                <fieldset>
                  <legend>
                    Raison du CDD <span className="champ-obligatoire">*</span>
                  </legend>
                  <label className="champ-inline">
                    <input
                      type="radio"
                      name="motifCdd"
                      checked={donnees.motifCdd === 'remplacement_absent'}
                      onChange={() => definir('motifCdd', 'remplacement_absent')}
                    />
                    Remplacer salarié absent
                  </label>
                  <label className="champ-inline">
                    <input
                      type="radio"
                      name="motifCdd"
                      checked={donnees.motifCdd === 'surcroit_activite'}
                      onChange={() => definir('motifCdd', 'surcroit_activite')}
                    />
                    Surcroît d&rsquo;activité
                  </label>
                </fieldset>
                {erreurChamp('motifCdd')}
                </div>

                {donnees.motifCdd === 'remplacement_absent' && (
                  <>
                    {/* Obligatoire dans ce cas précis (CDD de remplacement, voir estCddRemplacement) —
                        ce champ n'est d'ailleurs affiché que dans ce cas. */}
                    <label>
                      <span>
                        Nom du salarié remplacé <span className="champ-obligatoire">*</span>
                      </span>
                      <input
                        type="text"
                        value={donnees.salarieRemplaceNom}
                        onChange={(e) => definir('salarieRemplaceNom', e.target.value)}
                        required
                      />
                    </label>
                    <label>
                      <span>Date de fin d&rsquo;absence</span>
                      <input
                        type="date"
                        value={donnees.dateFinAbsence}
                        onChange={(e) => definir('dateFinAbsence', e.target.value)}
                      />
                    </label>
                  </>
                )}

                {donnees.motifCdd === 'surcroit_activite' && (
                  <label>
                    <span>Raison du surcroît</span>
                    <textarea
                      rows={2}
                      value={donnees.raisonSurcroit}
                      onChange={(e) => definir('raisonSurcroit', e.target.value)}
                    />
                  </label>
                )}
              </>
            )}

            <label>
              <span>Entité</span>
              <select value={donnees.division} onChange={(e) => definir('division', e.target.value)}>
                <option value="">Choisir…</option>
                <option value="hotellerie">Hôtellerie</option>
                <option value="autre">Autre</option>
              </select>
            </label>
            {donnees.division === 'autre' && (
              <label>
                <span>Préciser l&rsquo;entité</span>
                <input type="text" value={donnees.divisionAutre} onChange={(e) => definir('divisionAutre', e.target.value)} />
              </label>
            )}

            <div ref={refChamp('poste')}>
              <label>
                <span>
                  Poste <span className="champ-obligatoire">*</span>
                </span>
                <select value={donnees.poste} onChange={(e) => setDonnees((precedent) => donneesApresChangementPoste(precedent, e.target.value, echelonsParPoste))}>
                  <option value="">Choisir…</option>
                  {postes.map((poste) => (
                    <option key={poste.code} value={poste.code}>
                      {poste.libelle}
                    </option>
                  ))}
                </select>
              </label>
              {erreurChamp('poste')}
            </div>
            {donnees.poste === 'autre' && (
              <label>
                <span>Préciser le poste</span>
                <input type="text" value={donnees.posteAutre} onChange={(e) => definir('posteAutre', e.target.value)} />
              </label>
            )}

            {echelonsPoste.length > 0 && (
              <div ref={refChamp('echelon')}>
                <fieldset>
                  <legend>
                    Échelon <span className="champ-obligatoire">*</span>
                  </legend>
                  {echelonsPoste.map((echelon) => (
                    <label key={echelon} className="champ-inline">
                      <input type="radio" name="echelon" checked={donnees.echelon === echelon} onChange={() => definir('echelon', echelon)} />
                      {echelon}
                    </label>
                  ))}
                </fieldset>
                {erreurChamp('echelon')}
              </div>
            )}

            <div ref={refChamp('dateDebut')}>
              <label>
                <span>
                  Premier jour <span className="champ-obligatoire">*</span>
                </span>
                <input type="date" value={donnees.dateDebut} onChange={(e) => definir('dateDebut', e.target.value)} />
              </label>
              {erreurChamp('dateDebut')}
            </div>
            {/* Dernier jour : CDD (obligatoire) et avenant (facultatif) ; masqué, et non envoyé, pour un CDI. */}
            {(donnees.typeContrat === 'cdd' || donnees.typeContrat === 'avenant') && (
              <>
                <div ref={refChamp('dateFin')}>
                  <label>
                    <span>
                      Dernier jour {donnees.typeContrat === 'cdd' && <span className="champ-obligatoire">*</span>}
                    </span>
                    <input type="date" value={donnees.dateFin} onChange={(e) => definir('dateFin', e.target.value)} />
                  </label>
                  {erreurChamp('dateFin')}
                </div>
                {/* Calculé, jamais saisi ni stocké : jours calendaires, premier et dernier jour inclus
                    (pour un avenant, seulement si le dernier jour est renseigné). */}
                <label>
                  <span>Nombre total de jours calendaires</span>
                  <input type="text" readOnly value={nombreJours === null ? '' : libelleNombreJours(nombreJours)} />
                </label>
              </>
            )}
            <label>
              <span>Heure d&rsquo;arrivée jour 1</span>
              <input type="time" value={donnees.heureArriveeJ1} onChange={(e) => definir('heureArriveeJ1', e.target.value)} />
            </label>
            <div ref={refChamp('heuresParMois')}>
              <label>
                <span>Heures/mois</span>
                {/* Texte plutôt que number : la virgule française est acceptée comme le point. */}
                <input
                  type="text"
                  inputMode="decimal"
                  value={donnees.heuresParMois}
                  onChange={(e) => definir('heuresParMois', e.target.value)}
                />
              </label>
              {erreurChamp('heuresParMois')}
            </div>

            <fieldset>
              <legend>Les jours ou horaires changent-ils ?</legend>
              <label className="champ-inline">
                <input
                  type="radio"
                  name="modificationsDemandees"
                  checked={donnees.modificationsDemandees === false}
                  onChange={() => definir('modificationsDemandees', false)}
                />
                Non
              </label>
              <label className="champ-inline">
                <input
                  type="radio"
                  name="modificationsDemandees"
                  checked={donnees.modificationsDemandees === true}
                  onChange={() => definir('modificationsDemandees', true)}
                />
                Oui
              </label>
            </fieldset>
          </fieldset>

          {donnees.modificationsDemandees && (
            <fieldset className="bloc-formulaire">
              <legend>Modifications</legend>
              <label className="champ-inline">
                <input
                  type="checkbox"
                  checked={donnees.modificationHoraires}
                  onChange={(e) => definir('modificationHoraires', e.target.checked)}
                />
                Horaires
              </label>
              <label className="champ-inline">
                <input
                  type="checkbox"
                  checked={donnees.modificationJoursRepos}
                  onChange={(e) => definir('modificationJoursRepos', e.target.checked)}
                />
                Jours de repos
              </label>
              <label className="champ-inline">
                <input
                  type="checkbox"
                  checked={donnees.modificationAffectation}
                  onChange={(e) => definir('modificationAffectation', e.target.checked)}
                />
                Hôtel ou poste
              </label>
              {donnees.modificationAffectation && (
                <label>
                  <span>Nouvelle affectation</span>
                  <input
                    type="text"
                    value={donnees.nouvelleAffectation}
                    onChange={(e) => definir('nouvelleAffectation', e.target.value)}
                  />
                </label>
              )}
            </fieldset>
          )}

          {estAjoutRetraitJours && (
            <fieldset className="bloc-formulaire">
              <legend>Gestion des jours</legend>
              <fieldset>
                <legend>Ajouter ou retirer des jours ?</legend>
                <label className="champ-inline">
                  <input
                    type="radio"
                    name="typeChangementJours"
                    checked={donnees.typeChangementJours === 'ajouter'}
                    onChange={() => definir('typeChangementJours', 'ajouter')}
                  />
                  Ajouter des jours
                </label>
                <label className="champ-inline">
                  <input
                    type="radio"
                    name="typeChangementJours"
                    checked={donnees.typeChangementJours === 'retirer'}
                    onChange={() => definir('typeChangementJours', 'retirer')}
                  />
                  Retirer des jours
                </label>
              </fieldset>

              <div className="page-demande-dpae__jours-concernes">
                <span>Jours concernés</span>
                {donnees.joursConcernes.map((jour, index) => (
                  <div key={index} className="page-demande-dpae__jour-ligne">
                    <input type="date" value={jour.date} onChange={(e) => definirJourConcerne(index, e.target.value)} />
                    <button type="button" onClick={() => retirerJourConcerne(index)}>
                      Retirer
                    </button>
                  </div>
                ))}
                <button type="button" onClick={ajouterJourConcerne}>
                  + Ajouter un jour
                </button>
              </div>

              <label>
                <span>Raison du changement</span>
                <textarea
                  rows={2}
                  value={donnees.raisonChangementJours}
                  onChange={(e) => definir('raisonChangementJours', e.target.value)}
                />
              </label>

              <fieldset>
                <legend>Même raison que le contrat ?</legend>
                {[
                  ['oui', 'Oui'],
                  ['non', 'Non'],
                  ['ne_sais_pas', 'Je ne sais pas'],
                ].map(([code, libelle]) => (
                  <label key={code} className="champ-inline">
                    <input
                      type="radio"
                      name="raisonIdentiqueContrat"
                      checked={donnees.raisonIdentiqueContrat === code}
                      onChange={() => definir('raisonIdentiqueContrat', code)}
                    />
                    {libelle}
                  </label>
                ))}
              </fieldset>
            </fieldset>
          )}

          </>
          )}

          {tertiaire && (
            <fieldset className="bloc-formulaire">
              <legend>Salarié et contrat</legend>
              <label>
                <span>
                  Nom <span className="champ-obligatoire">*</span>
                </span>
                <RechercheCandidatSalarie
                  valeur={donnees.salarieNom}
                  onChanger={(valeur) => {
                    definir('salarieNom', valeur);
                    if (donnees.candidatId) definir('candidatId', null);
                  }}
                  onSelectionnerCandidat={selectionnerCandidat}
                  candidatId={donnees.candidatId}
                />
              </label>
              <label>
                <span>
                  Prénom <span className="champ-obligatoire">*</span>
                </span>
                <input type="text" value={donnees.salariePrenom} onChange={(e) => definir('salariePrenom', e.target.value)} required />
              </label>

              {/* Tertiaire : vérification seulement. « Déjà employé » reste à Non, le rattachement à une fiche existante se fait à la validation par la RH. */}
              {peut(utilisateur, 'dpaePegaseVerification') && (
                <VerificationPegase
                  nom={donnees.salarieNom}
                  prenom={donnees.salariePrenom}
                  candidatId={donnees.candidatId}
                  division={donnees.division}
                  demandeId={demande?.id}
                  verification={verificationPegase}
                  onVerifie={apresVerificationPegase}
                  onChoisir={null}
                  pegasePersonnelIdChoisi={null}
                />
              )}

              <div ref={refChamp('dateDebut')}>
                <label>
                  <span>
                    {configTertiaire.libelleDateDebut ?? 'Date d’embauche (ou journée de doublon)'} <span className="champ-obligatoire">*</span>
                  </span>
                  <input type="date" value={donnees.dateDebut} onChange={(e) => definir('dateDebut', e.target.value)} />
                </label>
                {erreurChamp('dateDebut')}
              </div>

              {/* Date de fin : obligatoire pour un CDD, absente pour un CDI. */}
              {donnees.typeContrat !== 'cdi' && (
                <div ref={refChamp('dateFin')}>
                  <label>
                    <span>
                      Date de fin {donnees.typeContrat === 'cdd' && <span className="champ-obligatoire">*</span>}
                    </span>
                    <input type="date" value={donnees.dateFin} min={donnees.dateDebut || undefined} onChange={(e) => definir('dateFin', e.target.value)} />
                  </label>
                  {erreurChamp('dateFin')}
                </div>
              )}

              <div ref={refChamp('typeContrat')}>
                <fieldset>
                  <legend>
                    Type de contrat <span className="champ-obligatoire">*</span>
                  </legend>
                  {(configTertiaire.typesContrat ?? []).map((type) => (
                    <label key={type} className="champ-inline">
                      <input type="radio" name="typeContrat" checked={donnees.typeContrat === type} onChange={() => definir('typeContrat', type)} />
                      {type.toUpperCase()}
                    </label>
                  ))}
                </fieldset>
                {erreurChamp('typeContrat')}
              </div>

              {donnees.typeContrat === 'cdd' && (
                <>
                  <div ref={refChamp('motifCdd')}>
                    <fieldset>
                      <legend>
                        Motif du CDD <span className="champ-obligatoire">*</span>
                      </legend>
                      {(configTertiaire.motifsCdd ?? []).map((motif) => (
                        <label key={motif.code} className="champ-inline">
                          <input type="radio" name="motifCdd" checked={donnees.motifCdd === motif.code} onChange={() => definir('motifCdd', motif.code)} />
                          {motif.libelle}
                        </label>
                      ))}
                    </fieldset>
                    {erreurChamp('motifCdd')}
                  </div>
                  {estCddRemplacement && (
                    <>
                      <div ref={refChamp('salarieRemplaceNom')}>
                        <label>
                          <span>
                            Nom du salarié remplacé <span className="champ-obligatoire">*</span>
                          </span>
                          <input type="text" value={donnees.salarieRemplaceNom} maxLength={configTertiaire.limiteTexte} onChange={(e) => definir('salarieRemplaceNom', e.target.value)} />
                        </label>
                        {erreurChamp('salarieRemplaceNom')}
                      </div>
                      <div ref={refChamp('motifAbsence')}>
                        <label>
                          <span>
                            Motif d&rsquo;absence <span className="champ-obligatoire">*</span>
                          </span>
                          <input type="text" value={donnees.motifAbsence} maxLength={configTertiaire.limiteTexte} onChange={(e) => definir('motifAbsence', e.target.value)} />
                        </label>
                        {erreurChamp('motifAbsence')}
                      </div>
                    </>
                  )}
                </>
              )}

              <div ref={refChamp('poste')}>
                <label>
                  <span>
                    Catégorie <span className="champ-obligatoire">*</span>
                  </span>
                  <select value={donnees.poste} onChange={(e) => setDonnees((precedent) => donneesApresChangementPoste(precedent, e.target.value, echelonsParPoste))}>
                    <option value="">Choisir…</option>
                    {qualifications.map((qualification) => (
                      <option key={qualification.code} value={qualification.code}>
                        {qualification.libelle}
                      </option>
                    ))}
                  </select>
                </label>
                {erreurChamp('poste')}
              </div>
              {echelonsPoste.length > 0 && (
                <div ref={refChamp('echelon')}>
                  <fieldset>
                    <legend>
                      Échelon <span className="champ-obligatoire">*</span>
                    </legend>
                    {echelonsPoste.map((echelon) => (
                      <label key={echelon} className="champ-inline">
                        <input type="radio" name="echelon" checked={donnees.echelon === echelon} onChange={() => definir('echelon', echelon)} />
                        {echelon}
                      </label>
                    ))}
                  </fieldset>
                  {erreurChamp('echelon')}
                </div>
              )}

              <div ref={refChamp('sites')}>
                <SelecteurSitesAffectation
                  secteur="tertiaire"
                  peutRenommer={peut(utilisateur, 'gestionSitesTertiaire')}
                  selection={donnees.sitesAffectationIds}
                  onChangerSelection={changerSites}
                  ouvert={sitesOuverts}
                  onChangerOuvert={setSitesOuverts}
                  onSitesCharges={setSitesChargees}
                />
                {erreurChamp('sites')}
              </div>
            </fieldset>
          )}

          <fieldset className="bloc-formulaire">
            <legend>{tertiaire ? 'Répartition des jours, horaires et temps de pause' : 'Semaine type'}</legend>
            <label className="champ-inline">
              <input
                type="checkbox"
                checked={donnees.horairesDifferentsParJour}
                onChange={(e) => definir('horairesDifferentsParJour', e.target.checked)}
              />
              Horaires différents selon les jours
            </label>

            {!donnees.horairesDifferentsParJour && (
              <div className="page-demande-dpae__horaires-communs">
                <label>
                  <span>Début de journée</span>
                  <input
                    type="time"
                    value={donnees.heureDebutCommune}
                    onChange={(e) => definir('heureDebutCommune', e.target.value)}
                  />
                </label>
                <label>
                  <span>Fin de journée</span>
                  <input
                    type="time"
                    value={donnees.heureFinCommune}
                    onChange={(e) => definir('heureFinCommune', e.target.value)}
                  />
                </label>
                {/* Une seule pause, appliquée à tous les jours travaillés. */}
                <div ref={refChamp('pause')}>
                  <label>
                    <span>Pause</span>
                    <SelecteurPause
                      minutes={donnees.pauseCommuneMinutes}
                      onChanger={(minutes) => definir('pauseCommuneMinutes', minutes)}
                      invalide={Boolean(messageErreur('pause'))}
                    />
                  </label>
                  {erreurChamp('pause')}
                </div>
              </div>
            )}

            {/* Grille de jours en grand format, tactile (demande utilisateur : "les jours en gros
                ... intuitif", même esprit que la maquette d'origine — un jour = une carte qu'on
                bascule Travail/Repos d'un tap, plutôt qu'un tableau HTML classique). Chaque carte
                porte son propre couple horaire quand "Horaires différents selon les jours" est
                cochée, sinon les deux champs communs juste au-dessus s'appliquent à tous les jours
                "Travail" (voir la recopie faite dans envoyer() à l'envoi). */}
            <div className="page-demande-dpae__semaine-type">
              {donnees.semaineType.map((jour, index) => {
                const libelle = JOURS_SEMAINE.find((j) => j.code === jour.jour)?.libelle;
                const enTravail = jour.statut === 'travail';
                return (
                  // <div>, pas <button> : un <input type="time"> ne peut pas vivre dans un
                  // <button> (contenu interactif interdit par la spec HTML) — seule la bascule
                  // Travail/Repos ci-dessous est un vrai <button>, les champs d'heure restent des
                  // frères, pas des enfants du bouton.
                  <div key={jour.jour} className={`page-demande-dpae__carte-jour${enTravail ? ' page-demande-dpae__carte-jour--travail' : ''}`}>
                    <button
                      type="button"
                      className="page-demande-dpae__carte-jour-bascule"
                      onClick={() => basculerJour(index, enTravail ? 'repos' : 'travail')}
                    >
                      <span className="page-demande-dpae__carte-jour-nom">{libelle}</span>
                      <span className="page-demande-dpae__carte-jour-statut">{enTravail ? 'Travail' : 'Repos'}</span>
                    </button>
                    {enTravail && plusieursSites && (
                      <div className="page-demande-dpae__carte-jour-site" ref={refChamp(`semaine:${jour.jour}`)}>
                        <SelecteurSitesJour
                          sites={sitesSelectionnes}
                          selection={jour.siteIds ?? []}
                          onChanger={(ids) => definirJourSemaine(index, { siteIds: ids.length > 0 ? ids : undefined })}
                          libelleJour={libelle.toLowerCase()}
                          invalide={Boolean(messageErreur(`semaine:${jour.jour}`))}
                        />
                        {erreurChamp(`semaine:${jour.jour}`)}
                      </div>
                    )}
                    {enTravail && donnees.horairesDifferentsParJour && (
                      <div className="page-demande-dpae__carte-jour-horaires">
                        <label className="page-demande-dpae__carte-jour-etiquette" htmlFor={`heure-debut-${jour.jour}`}>
                          Début
                        </label>
                        <input
                          id={`heure-debut-${jour.jour}`}
                          type="time"
                          value={jour.heureDebut}
                          onChange={(e) => definirJourSemaine(index, { heureDebut: e.target.value })}
                        />
                        <label className="page-demande-dpae__carte-jour-etiquette" htmlFor={`heure-fin-${jour.jour}`}>
                          Fin
                        </label>
                        <input
                          id={`heure-fin-${jour.jour}`}
                          type="time"
                          value={jour.heureFin}
                          onChange={(e) => definirJourSemaine(index, { heureFin: e.target.value })}
                        />
                        <label className="page-demande-dpae__carte-jour-etiquette" htmlFor={`pause-heures-${jour.jour}`}>
                          Pause
                        </label>
                        <SelecteurPause
                          idHeures={`pause-heures-${jour.jour}`}
                          minutes={jour.pauseMinutes}
                          onChanger={(minutes) => definirJourSemaine(index, { pauseMinutes: minutes })}
                          invalide={Boolean(messageErreur(`pause:${jour.jour}`))}
                          libelleJour={libelle.toLowerCase()}
                        />
                        <span ref={refChamp(`pause:${jour.jour}`)}>{erreurChamp(`pause:${jour.jour}`)}</span>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </fieldset>

          <fieldset className="bloc-formulaire">
            <legend>{tertiaire ? 'Envoi' : 'Validation avant envoi'}</legend>
            {!tertiaire && (
            <>
            <label>
              <span>Autre chose à signaler ?</span>
              <textarea
                rows={2}
                value={donnees.autreChoseSignaler}
                onChange={(e) => definir('autreChoseSignaler', e.target.value)}
              />
            </label>

            <label className="champ-inline">
              <input
                type="checkbox"
                checked={donnees.verifBesoinHotel}
                onChange={(e) => definir('verifBesoinHotel', e.target.checked)}
                required
              />
              J&rsquo;ai vérifié le besoin auprès de l&rsquo;hôtel <span className="champ-obligatoire">*</span>
            </label>
            <label className="champ-inline">
              <input
                type="checkbox"
                checked={donnees.verifTousJoursInclus}
                onChange={(e) => definir('verifTousJoursInclus', e.target.checked)}
                required
              />
              Je confirme que tous les jours sont inclus dans cette demande <span className="champ-obligatoire">*</span>
            </label>
            <label className="champ-inline">
              <input
                type="checkbox"
                checked={donnees.verifNonPlanification}
                onChange={(e) => definir('verifNonPlanification', e.target.checked)}
                required
              />
              Je m&rsquo;engage à ne pas planifier avant validation RH <span className="champ-obligatoire">*</span>
            </label>
            </>
            )}

            {erreur && <p role="alert">{erreur}</p>}
            {conflit && (
              <p>
                Votre saisie est conservée à l&rsquo;écran, mais elle ne peut pas être enregistrée telle quelle.{' '}
                <button type="button" onClick={onRecharger}>
                  Recharger la demande à jour
                </button>{' '}
                (remplace votre saisie par la version actuelle).
              </p>
            )}

            {modification && (
              <div className="page-demande-dpae__note-modification">
                <div className="page-demande-dpae__dernieres-notes">
                  <strong>Dernières notes de la demande</strong>
                  {erreurNotes && <p role="alert">Impossible de récupérer les notes de cette demande.</p>}
                  {!erreurNotes && dernieresNotes.length === 0 && <p>Aucune note enregistrée pour cette demande.</p>}
                  {dernieresNotes.map((note) => (
                    <div key={note.id} className="page-demande-dpae__note">
                      <p>{note.contenu}</p>
                      <span>
                        {note.auteur_prenom} {note.auteur_nom} _ {FORMAT_DATE_NOTE.format(new Date(note.date_creation))}
                      </span>
                    </div>
                  ))}
                </div>
                <label>
                  <span>
                    Note sur la modification <span className="champ-obligatoire">*</span>
                  </span>
                  <textarea
                    rows={3}
                    value={noteModification}
                    onChange={(e) => setNoteModification(e.target.value)}
                    maxLength={LONGUEUR_MAX_NOTE}
                    required
                  />
                </label>
              </div>
            )}

            <div className="page-demande-dpae__actions">
              {modification && (
                <button type="button" onClick={() => navigate(`/rh/dpae/${demande.id}`)} disabled={envoiEnCours}>
                  Annuler
                </button>
              )}
              <button type="submit" disabled={!formulaireCompletHorsSites || envoiEnCours}>
                {modification
                  ? envoiEnCours
                    ? 'Enregistrement…'
                    : 'Enregistrer les modifications'
                  : envoiEnCours
                    ? 'Envoi…'
                    : libelleEnvoi}
              </button>
            </div>
          </fieldset>
        </form>

        {entiteEnAttente && (
          <ModaleConfirmationDpae
            titre="Changer l’entité de la demande ?"
            description="Les champs propres à l’entité (type de demande, contrat, qualification ou poste et échelon, sites) seront réinitialisés."
            variante="attente"
            onConfirmer={() => {
              setDonnees((precedent) => donneesApresChangementEntite(precedent, entiteEnAttente));
              setEntiteEnAttente(null);
            }}
            onAnnuler={() => setEntiteEnAttente(null)}
            enCours={false}
            erreur={null}
          />
        )}
      </div>
    </PageBackOffice>
  );
}

// Chargement de la demande à modifier, puis le même formulaire prérempli. `key` = id + version : une
// demande rechargée (après un 409) réinitialise le formulaire avec ses valeurs à jour.
function ModificationDemandeDpae({ demandeId }) {
  const [demande, setDemande] = useState(null);
  const [erreur, setErreur] = useState(null);

  const charger = () => {
    setErreur(null);
    return obtenirDemande(demandeId)
      .then(setDemande)
      .catch(() => setErreur('Impossible de récupérer cette demande.'));
  };

  useEffect(() => {
    charger();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [demandeId]);

  if (erreur || !demande) {
    return (
      <PageBackOffice>
        {erreur ? <p role="alert">{erreur}</p> : <p>Chargement…</p>}
      </PageBackOffice>
    );
  }
  return <FormulaireDemandeDpae key={`${demande.id}-${demande.version}`} demande={demande} onRecharger={charger} />;
}

// Page « Nouvelle demande DPAE » (sans identifiant dans l'adresse) ou « Modifier la demande »
// (/coordination/dpae/:demandeId/modifier) — un seul composant de formulaire pour les deux.
export default function DemandeDpae() {
  const { demandeId } = useParams();
  return demandeId ? <ModificationDemandeDpae demandeId={demandeId} /> : <FormulaireDemandeDpae />;
}
