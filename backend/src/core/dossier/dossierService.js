const { z } = require('zod');
// Appel par `db.obtenirKnex()` (pas déstructuré) : les tests le remplacent sans ouvrir de connexion à la base.
const db = require('../../db/knex');
const { chiffrer, hasherNirPourUnicite } = require('../securite/nirCipher');
const dossierRepository = require('./dossierRepository');
const blacklistService = require('./blacklistService');
const homonymes = require('./homonymes');
const rendezvousRepository = require('../rendezvous/rendezvousRepository');
const workflowRepository = require('../workflow/workflowRepository');
const vivierRepository = require('../vivier/vivierRepository');
const vivierService = require('../vivier/vivierService');
const { NOTICE_RGPD_VERSION, SOURCES_VIVIER } = require('../vivier/noticeRgpd');
const { TYPES_POSTE, POSTES_BUREAU, POSTES_HOTEL } = require('./postesConstantes');

// Codes des contraintes UNIQUE posées par la migration 032_ajout_email_nir_hash_candidats —
// sert de filet de sécurité si deux inscriptions concurrentes passent toutes les deux la
// vérification préalable (trouverCandidatParNirHash/trouverCandidatParEmail ci-dessous) avant
// qu'aucune des deux n'ait encore inséré : la contrainte DB reste alors la seule à even
// détecter le doublon, et son erreur brute Postgres est traduite ici en message clair plutôt
// que de remonter telle quelle jusqu'au gestionnaire d'erreurs générique (500 opaque).
const CONTRAINTE_UNIQUE_EMAIL = 'candidats_entite_id_email_unique';
const CONTRAINTE_UNIQUE_NIR_HASH = 'candidats_entite_id_nir_hash_unique';

// Erreur métier distincte de z.ZodError (données mal formées) : signale une donnée valide mais
// déjà utilisée par un autre dossier — candidats.routes.js la traduit en 409 (Conflict) plutôt
// que 400, avec un message directement affichable au candidat.
class ErreurInscriptionConflit extends Error {
  constructor(message, champ) {
    super(message);
    this.name = 'ErreurInscriptionConflit';
    this.champ = champ; // 'nir' | 'email'
  }
}

const TELEPHONE_REGEX = /^0[1-9](\s?\d{2}){4}$/;
const NIR_REGEX = /^\d{13}\s?\d{2}$/;
const NOM_REGEX = /^[A-Za-zÀ-ÖØ-öø-ÿ' -]+$/;
// Nationalité uniquement : NOM_REGEX ci-dessus rejetait "Congolaise
// (Congo-Brazzaville)"/"Congolaise (RDC)" (nationalites.js, frontend) — les seules deux
// nationalités de la liste de référence à désambiguïser deux pays distincts partageant le même
// gentilé, parenthèses légitimes, pas une valeur mal formée. Regex DÉDIÉ plutôt qu'un
// élargissement de NOM_REGEX lui-même : ville/contactUrgenceNom/nomNaissance restent des champs
// texte libre où des parenthèses n'ont pas de sens, seule nationalite (liste fermée,
// nationalites.js) en a besoin.
const NATIONALITE_REGEX = /^[A-Za-zÀ-ÖØ-öø-ÿ' ()-]+$/;
const CODE_POSTAL_REGEX = /^\d{5}$/;
// Deux vocabulaires de créneaux distincts selon le type de poste — même contrat que
// BlocDisponibilites.schema.js (CRENEAUX_HOTEL/CRENEAUX_BUREAU) côté front, revalidé ici.
const CRENEAUX_HOTEL = ['matin', 'midi', 'soir'];
const CRENEAUX_BUREAU = ['6h-9h', '9h-18h', '18h-21h'];
const CRENEAUX = [...CRENEAUX_HOTEL, ...CRENEAUX_BUREAU];
const JOURS = ['lundi', 'mardi', 'mercredi', 'jeudi', 'vendredi', 'samedi', 'dimanche'];
const LANGUES = ['francais', 'anglais', 'autre'];
const COMMENT_CONNU = ['bouche_a_oreille', 'internet', 'cooptation', 'autre'];
// Même contrat que BlocDisponibilites.schema.js (front), revalidé ici — 'aucune' est la seule
// option qui ne rend pas experienceLieu/experienceMissions obligatoires (voir les .refine dédiés
// des deux schémas ci-dessous).
const EXPERIENCE = ['aucune', 'plus_6_mois', 'plus_2_ans', 'plus_5_ans'];
const OUI_NON = ['oui', 'non'];

// Insensible aux accents en plus de la casse : un candidat qui
// recopie "lu et approuve" au clavier tactile, sans accent, doit être accepté au même titre que
// "Lu et Approuvé" — `.normalize('NFD')` décompose chaque lettre accentuée en lettre de base +
// diacritique combinant, que `\p{Diacritic}` retire ensuite (voir normaliserMentionCharte
// ci-dessous, réutilisée par comparerMentionCharte plus bas). Même correctif que
// BlocCharte.schema.js côté front.
function normaliserMentionCharte(valeur) {
  return valeur
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase();
}
const MENTION_CHARTE_ATTENDUE = normaliserMentionCharte('lu et approuvé');

// Même contrat que les schémas front (BlocInfosPerso.schema.js / BlocCoordonnees.schema.js /
// BlocDisponibilites.schema.js), revalidé côté serveur — la validation front ne suffit jamais
// à sécuriser une écriture en base.
const donneesInscriptionSchema = z
  .object({
    civilite: z.enum(['monsieur', 'madame']),
    nom: z.string().trim().min(1),
    // Facultatif : vide/absent accepté, mais lettres uniquement si renseigné
    nomNaissance: z
      .string()
      .trim()
      .nullish()
      .transform((valeur) => valeur ?? '')
      .refine((valeur) => valeur === '' || NOM_REGEX.test(valeur), {
        message: 'Le nom de naissance ne doit contenir que des lettres',
      }),
    lieuNaissance: z.string().trim().min(1),
    nationalite: z.string().trim().min(1).regex(NATIONALITE_REGEX),
    prenom: z.string().trim().min(1),
    dateNaissance: z.string().min(1),
    // Facultatif : vide/absent accepté, mais format NIR
    // (15 chiffres) respecté si renseigné. Un dossier sans NIR ne peut simplement pas être
    // chiffré ni vérifié en doublon (voir inscrireCandidat plus bas) — décision métier assumée.
    nir: z
      .string()
      .trim()
      .nullish()
      .transform((valeur) => valeur ?? '')
      .refine((valeur) => valeur === '' || NIR_REGEX.test(valeur), {
        message: 'Le n° de sécurité sociale doit contenir 15 chiffres',
      }),
    situationFamiliale: z.string().min(1),
    adresse: z.string().trim().min(1),
    codePostal: z.string().trim().regex(CODE_POSTAL_REGEX),
    ville: z.string().trim().min(1).regex(NOM_REGEX),
    telephone: z.string().trim().regex(TELEPHONE_REGEX),
    email: z.string().trim().email(),
    contactUrgenceNom: z.string().trim().min(1).regex(NOM_REGEX),
    contactUrgenceTelephone: z.string().trim().regex(TELEPHONE_REGEX),
    // « Êtes-vous étudiant ? » : OBLIGATOIRE pour toute nouvelle inscription — absente ou
    // non booléenne -> refus explicite (400, message ci-dessous). Stockée sur dossiers.est_etudiant.
    estEtudiant: z.boolean({ error: 'Veuillez indiquer si vous êtes étudiant.' }),
    disponibiliteImmediate: z.boolean(),
    dateDebut: z.string().trim().optional().default(''),
    dateFin: z.string().trim().optional().default(''),
    creneaux: z.array(z.enum(CRENEAUX)).min(1),
    joursDisponibles: z.array(z.enum(JOURS)).min(1),
    languesParlees: z.array(z.enum(LANGUES)).default([]),
    autreLanguePrecision: z.string().trim().optional().default(''),
    typePoste: z.enum(TYPES_POSTE),
    posteBureau: z.array(z.enum(POSTES_BUREAU)).default([]),
    posteHotel: z.array(z.enum(POSTES_HOTEL)).default([]),
    experience: z.enum(EXPERIENCE),
    experienceLieu: z.string().trim().optional().default(''),
    experienceMissions: z.string().trim().optional().default(''),
    commentConnu: z.enum(COMMENT_CONNU),
    commentConnuPrecision: z.string().trim().optional().default(''),
    cas1CmuC: z.enum(OUI_NON),
    cas2Ame: z.enum(OUI_NON),
    cas3MutuelleIndividuelle: z.enum(OUI_NON),
    cas4MutuelleCollective: z.enum(OUI_NON),
    certificationAucuneDispense: z.boolean().default(false),
    // Case facultative de la notice RGPD (conservation du profil six mois) : cochée ou non, l'inscription passe.
    vivierAccepte: z.boolean(),
    // Version de la notice affichée : une tablette restée sur un ancien texte doit recharger la page.
    versionNotice: z.literal(NOTICE_RGPD_VERSION, {
      message: "La notice d'information a changé : merci de recharger la page avant de valider l'inscription.",
    }),
    charteMention: z.string().trim(),
    charteSignatureImage: z.string().min(1, 'La signature électronique est obligatoire'),
  })
  // Date de début obligatoire uniquement si le candidat n'est pas disponible immédiatement
  // (date de fin facultative)
  .refine((donnees) => donnees.disponibiliteImmediate || donnees.dateDebut !== '', {
    message: "La date de début est obligatoire si la disponibilité n'est pas immédiate",
    path: ['dateDebut'],
  })
  // Précision obligatoire uniquement si "Autre" est coché parmi les langues parlées
  .refine((donnees) => !donnees.languesParlees.includes('autre') || donnees.autreLanguePrecision !== '', {
    message: 'Veuillez préciser la langue',
    path: ['autreLanguePrecision'],
  })
  // Au moins un poste bureau requis si le type de poste recherché est "Bureau"
  .refine((donnees) => donnees.typePoste !== 'bureau' || donnees.posteBureau.length > 0, {
    message: 'Sélectionnez au moins un poste',
    path: ['posteBureau'],
  })
  // Au moins un poste hôtel requis si le type de poste recherché est "Hôtel"
  .refine((donnees) => donnees.typePoste !== 'hotel' || donnees.posteHotel.length > 0, {
    message: 'Sélectionnez au moins un poste',
    path: ['posteHotel'],
  })
  // La famille de postes NON sélectionnée doit rester vide (audit 2026-08-24, dossier 69 "TEST
  // ETEST" : un résidu de posteBureau survivait en base sur un dossier passé en typePoste=hotel,
  // faisant compter ce dossier à la fois dans Hôtellerie ET Tertiaire côté tableau de bord — voir
  // compteurHotel/compteurBureau, TableauDeBordAccueil.jsx). Les deux useEffect front qui vident ce
  // champ au changement de typePoste (BlocDisponibilites.jsx, InformationsInscription.jsx) restent
  // la correction primaire ; ce refine est le filet de sécurité côté back, cohérent avec le principe
  // du projet de ne jamais faire confiance au seul client pour une contrainte de cohérence de
  // données (voir aussi la revalidation croisée déjà en place juste au-dessus).
  .refine((donnees) => donnees.typePoste !== 'bureau' || donnees.posteHotel.length === 0, {
    message: 'posteHotel doit être vide quand le type de poste recherché est "Bureau"',
    path: ['posteHotel'],
  })
  .refine((donnees) => donnees.typePoste !== 'hotel' || donnees.posteBureau.length === 0, {
    message: 'posteBureau doit être vide quand le type de poste recherché est "Hôtel"',
    path: ['posteBureau'],
  })
  // Disponibilité samedi ET dimanche obligatoire pour l'hôtellerie (activité du week-end) — même
  // règle que BlocDisponibilites.schema.js côté front, revalidée ici : la validation front ne
  // suffit jamais à sécuriser une écriture en base.
  .refine(
    (donnees) => donnees.typePoste !== 'hotel' || (donnees.joursDisponibles.includes('samedi') && donnees.joursDisponibles.includes('dimanche')),
    {
      message: 'Les postes en hôtellerie nécessitent une disponibilité le week-end (samedi et dimanche)',
      path: ['joursDisponibles'],
    },
  )
  // Les créneaux soumis doivent appartenir au vocabulaire du type de poste (voir
  // CRENEAUX_HOTEL/CRENEAUX_BUREAU ci-dessus) — même garde défensive que le front
  // (BlocDisponibilites.schema.js) contre un payload manipulé.
  .refine(
    (donnees) => {
      const codesAutorises = donnees.typePoste === 'bureau' ? CRENEAUX_BUREAU : CRENEAUX_HOTEL;
      return donnees.creneaux.every((code) => codesAutorises.includes(code));
    },
    { message: 'Créneaux invalides pour le type de poste sélectionné', path: ['creneaux'] },
  )
  // Côté bureau, "9h-18h" ne peut jamais être coché seul : au moins "6h-9h" ou "18h-21h" est
  // obligatoire — même règle que BlocDisponibilites.schema.js côté front, revalidée ici.
  .refine(
    (donnees) =>
      donnees.typePoste !== 'bureau' || donnees.creneaux.includes('6h-9h') || donnees.creneaux.includes('18h-21h'),
    {
      message: 'Sélectionnez au moins un créneau 6h-9h ou 18h-21h (9h-18h seul ne suffit pas)',
      path: ['creneaux'],
    },
  )
  // Lieu/Missions obligatoires dès que "Expérience" vaut autre chose que "Pas d'expérience"
  // ('aucune') — même règle que BlocDisponibilites.schema.js côté front, revalidée ici.
  .refine((donnees) => donnees.experience === 'aucune' || donnees.experienceLieu !== '', {
    message: 'Veuillez préciser le lieu de cette expérience',
    path: ['experienceLieu'],
  })
  .refine((donnees) => donnees.experience === 'aucune' || donnees.experienceMissions !== '', {
    message: 'Veuillez préciser la ou les mission(s) effectuée(s)',
    path: ['experienceMissions'],
  })
  // Précision obligatoire uniquement si "Internet" ou "Autre" est sélectionné
  .refine(
    (donnees) => !['internet', 'autre'].includes(donnees.commentConnu) || donnees.commentConnuPrecision !== '',
    {
      message: 'Veuillez préciser',
      path: ['commentConnuPrecision'],
    },
  )
  // La certification n'est possible que si les 4 cas de dispense sont tous à "Non"
  .refine(
    (donnees) =>
      !donnees.certificationAucuneDispense ||
      [donnees.cas1CmuC, donnees.cas2Ame, donnees.cas3MutuelleIndividuelle, donnees.cas4MutuelleCollective].every(
        (cas) => cas === 'non',
      ),
    {
      message: "La certification n'est possible que si les 4 cas de dispense sont à « Non »",
      path: ['certificationAucuneDispense'],
    },
  )
  // La mention recopiée doit correspondre à « Lu et Approuvé » aux espaces superflus, à la casse
  // et aux accents près (voir normaliserMentionCharte plus haut) — même correctif que
  // BlocCharte.schema.js côté front.
  .refine((donnees) => normaliserMentionCharte(donnees.charteMention) === MENTION_CHARTE_ATTENDUE, {
    message: 'Merci de recopier exactement la mention « Lu et Approuvé »',
    path: ['charteMention'],
  });

// Assemble candidat (bloc infos_perso) + dossier + données du bloc coordonnées dans une
// seule transaction : soit tout est enregistré, soit rien ne l'est (pas de candidat orphelin
// sans dossier en cas d'échec à mi-parcours).
async function inscrireCandidat(entite, donneesBrutes) {
  const donnees = donneesInscriptionSchema.parse(donneesBrutes);
  // NIR facultatif : rien à chiffrer ni à hasher quand absent
  // — nirChiffre/iv/nirHash restent tous les trois `null` (colonnes nullable depuis la migration
  // 058), et la vérification de doublon ci-dessous est simplement sautée pour ce dossier, faute
  // de valeur à comparer (décision métier assumée : deux dossiers sans NIR ne sont jamais détectés
  // comme doublons l'un de l'autre).
  const nirSansEspaces = donnees.nir === '' ? null : donnees.nir.replace(/\s/g, '');
  let nirChiffre = null;
  let iv = null;
  let nirHash = null;
  if (nirSansEspaces) {
    ({ nirChiffre, iv } = await chiffrer(nirSansEspaces));
    // Hash déterministe (HMAC-SHA256) distinct du chiffrement AES-256-GCM ci-dessus : seul lui
    // permet une recherche d'unicité par égalité (voir core/securite/nirCipher.js) — jamais
    // stocké ni comparé en clair.
    nirHash = await hasherNirPourUnicite(nirSansEspaces);
  }
  const bd = await db.obtenirKnex();
  return bd.transaction(async (trx) => {
    // Vérification préalable (message clair, cas normal) — la contrainte UNIQUE en base reste
    // le filet de sécurité contre une course entre deux inscriptions concurrentes (voir plus bas).
    // Sautée quand nirHash est `null` : pas de NIR renseigné, donc rien à comparer.
    if (nirHash) {
      const candidatNirExistant = await dossierRepository.trouverCandidatParNirHash(trx, entite.id, nirHash);
      if (candidatNirExistant) {
        throw new ErreurInscriptionConflit(
          'Ce numéro de sécurité sociale est déjà utilisé par un autre dossier.',
          'nir',
        );
      }
    }

    const candidatEmailExistant = await dossierRepository.trouverCandidatParEmail(trx, entite.id, donnees.email);
    if (candidatEmailExistant) {
      throw new ErreurInscriptionConflit('Cet email est déjà utilisé par un autre dossier.', 'email');
    }

    let candidatId;
    try {
      candidatId = await dossierRepository.insererCandidat(trx, {
        entiteId: entite.id,
        civilite: donnees.civilite,
        nom: donnees.nom,
        nomNaissance: donnees.nomNaissance,
        lieuNaissance: donnees.lieuNaissance,
        nationalite: donnees.nationalite,
        prenom: donnees.prenom,
        dateNaissance: donnees.dateNaissance,
        situationFamiliale: donnees.situationFamiliale,
        nirChiffre,
        nirIv: iv,
        nirHash,
        email: donnees.email,
      });
    } catch (erreurInsertion) {
      // code 23505 = violation de contrainte UNIQUE Postgres — n'arrive ici qu'en cas de course
      // entre deux inscriptions concurrentes passées toutes les deux la vérification ci-dessus
      // avant qu'aucune n'ait encore inséré.
      if (erreurInsertion.code === '23505' && erreurInsertion.constraint === CONTRAINTE_UNIQUE_NIR_HASH) {
        throw new ErreurInscriptionConflit(
          'Ce numéro de sécurité sociale est déjà utilisé par un autre dossier.',
          'nir',
        );
      }
      if (erreurInsertion.code === '23505' && erreurInsertion.constraint === CONTRAINTE_UNIQUE_EMAIL) {
        throw new ErreurInscriptionConflit('Cet email est déjà utilisé par un autre dossier.', 'email');
      }
      throw erreurInsertion;
    }

    const statutInitial = await dossierRepository.trouverStatutInitial(trx, entite.id);
    if (!statutInitial) {
      throw new Error(`Aucun statut initial configuré pour l'entité « ${entite.code} ».`);
    }

    const dossierId = await dossierRepository.creerDossier(trx, {
      candidatId,
      entiteId: entite.id,
      statutId: statutInitial.id,
      estEtudiant: donnees.estEtudiant,
      rangHomonyme: await homonymes.calculerRangHomonyme(trx, {
        entiteId: entite.id,
        candidatId,
        nom: donnees.nom,
        prenom: donnees.prenom,
      }),
    });

    await dossierRepository.enregistrerDonneesBloc(trx, {
      dossierId,
      blocCode: 'coordonnees',
      donnees: {
        adresse: donnees.adresse,
        codePostal: donnees.codePostal,
        ville: donnees.ville,
        telephone: donnees.telephone,
        email: donnees.email,
        contactUrgenceNom: donnees.contactUrgenceNom,
        contactUrgenceTelephone: donnees.contactUrgenceTelephone,
      },
    });

    await dossierRepository.enregistrerDonneesBloc(trx, {
      dossierId,
      blocCode: 'disponibilites',
      donnees: {
        disponibiliteImmediate: donnees.disponibiliteImmediate,
        dateDebut: donnees.dateDebut,
        dateFin: donnees.dateFin,
        creneaux: donnees.creneaux,
        joursDisponibles: donnees.joursDisponibles,
        languesParlees: donnees.languesParlees,
        autreLanguePrecision: donnees.autreLanguePrecision,
        typePoste: donnees.typePoste,
        posteBureau: donnees.posteBureau,
        posteHotel: donnees.posteHotel,
        experience: donnees.experience,
        experienceLieu: donnees.experienceLieu,
        experienceMissions: donnees.experienceMissions,
        commentConnu: donnees.commentConnu,
        commentConnuPrecision: donnees.commentConnuPrecision,
      },
    });

    await dossierRepository.enregistrerDonneesBloc(trx, {
      dossierId,
      blocCode: 'mutuelle',
      donnees: {
        cas1CmuC: donnees.cas1CmuC,
        cas2Ame: donnees.cas2Ame,
        cas3MutuelleIndividuelle: donnees.cas3MutuelleIndividuelle,
        cas4MutuelleCollective: donnees.cas4MutuelleCollective,
        certificationAucuneDispense: donnees.certificationAucuneDispense,
      },
    });

    // Choix sur la case vivier, coché ou non : la preuve porte aussi sur un refus. Horodatage fixé par la base.
    await vivierRepository.enregistrerChoix(trx, {
      candidatId,
      accepte: donnees.vivierAccepte,
      versionNotice: donnees.versionNotice,
      source: SOURCES_VIVIER.FORMULAIRE_INSCRIPTION,
    });

    // Signature de la charte : stockée dans chartes/signatures_charte, pas dans
    // dossier_donnees_formulaire — ce n'est pas une donnée de bloc générique mais une preuve
    // légale liée à une version précise de la charte (voir CLAUDE.md, section signature
    // électronique). La mention recopiée n'est pas persistée : ce n'est qu'une confirmation de
    // lecture (gate), la preuve légale repose sur le tracé et le lien vers la charte signée.
    const charteActive = await dossierRepository.trouverCharteActive(trx, entite.id);
    if (!charteActive) {
      throw new Error(`Aucune charte active configurée pour l'entité « ${entite.code} ».`);
    }

    const charteSignatureBuffer = Buffer.from(
      donnees.charteSignatureImage.replace(/^data:image\/\w+;base64,/, ''),
      'base64',
    );

    await dossierRepository.enregistrerSignatureCharte(trx, {
      candidatId,
      charteId: charteActive.id,
      signatureImage: charteSignatureBuffer,
    });

    // Fin des étapes du formulaire : SI l'entité configure une transition 'inscription_soumise'
    // depuis le statut initial (transitions_statut), le dossier avance automatiquement — sinon
    // (workflow v5 ACCECIT, audit 2026-08-21) il reste au statut initial ("Inscrit"/nouveau),
    // volontairement observable désormais, jusqu'à ce qu'un agent capture la première pièce
    // justificative (voir pieceJustificativeService.uploaderPieceJustificative, codeAction
    // premiere_piece_chargee). Recherche générique via workflowRepository — CE fichier ne doit
    // connaître ni "en_attente_pieces" ni aucun autre code de statut en dur (Modularité, CLAUDE.md) :
    // le comportement varie déjà par entité PUREMENT via la présence ou l'absence de cette ligne de
    // configuration. Aucun agent n'est connecté à cette étape (le candidat saisit
    // lui-même, voir candidats.routes.js) : l'acteur tracé dans historique_statuts, quand la
    // transition existe, est l'utilisateur système de l'entité, pas un choix arbitraire, pour que
    // la traçabilité RGPD reste exacte.
    const transitionInscriptionSoumise = await workflowRepository.trouverTransition(
      trx,
      entite.id,
      statutInitial.id,
      'inscription_soumise',
    );
    if (transitionInscriptionSoumise) {
      const utilisateurSysteme = await dossierRepository.trouverUtilisateurSysteme(trx, entite.id);
      if (!utilisateurSysteme) {
        throw new Error(`Utilisateur système non configuré pour l'entité « ${entite.code} ».`);
      }
      await dossierRepository.enregistrerChangementStatut(trx, {
        dossierId,
        statutId: transitionInscriptionSoumise.statut_destination_id,
        utilisateurId: utilisateurSysteme.id,
        commentaire: 'Inscription soumise par le candidat — passage automatique en attente de pièces justificatives.',
      });
    }

    return { candidatId, dossierId };
  });
}

// Vérification ponctuelle d'unicité (NIR ou email), appelée au blur du champ concerné avant la
// soumission finale (voir candidats.routes.js POST /disponibilite) — même logique de recherche
// que les vérifications préalables d'inscrireCandidat ci-dessus, mais sans écriture et sans
// jamais exposer au front autre chose qu'un booléen (ne pas révéler l'identité du dossier en
// conflit, voir CLAUDE.md/RGPD). Une valeur qui ne respecte pas encore le format attendu n'est
// pas considérée en conflit : la validation de format reste du ressort des schémas front/zod.
async function verifierDisponibilite(entite, champ, valeurBrute) {
  const bd = await db.obtenirKnex();

  if (champ === 'nir') {
    if (!NIR_REGEX.test(valeurBrute.trim())) {
      return true;
    }
    const nirHash = await hasherNirPourUnicite(valeurBrute.replace(/\s/g, ''));
    const candidatExistant = await dossierRepository.trouverCandidatParNirHash(bd, entite.id, nirHash);
    return !candidatExistant;
  }

  const email = valeurBrute.trim();
  if (!z.string().email().safeParse(email).success) {
    return true;
  }
  const candidatExistant = await dossierRepository.trouverCandidatParEmail(bd, entite.id, email);
  return !candidatExistant;
}

// Autocomplétion "nom du salarié" (module Demandes DPAE, GET /api/candidats/recherche) — texte
// trop court (1 caractère) volontairement ignoré : évite de renvoyer une bonne partie de la base
// candidats à la première frappe.
// `typePoste` : limite la recherche aux candidats d'un secteur (Planning Tertiaire et Formateur Tertiaire :
// 'bureau') ; absent = tous les candidats.
async function rechercherCandidats(entite, texte, { typePoste = null } = {}) {
  const valeur = texte.trim();
  if (valeur.length < 2) return [];

  const bd = await db.obtenirKnex();
  return dossierRepository.rechercherCandidatsParNom(bd, entite.id, valeur, 8, typePoste);
}

// Disponibilité EFFECTIVE (audit 2026-09-28, filtre "Disponibilité des candidats prêts à
// l'embauche") — la correction fait foi ENTIÈREMENT si elle existe (jamais un mélange champ par
// champ avec la déclaration : une correction sans date de fin signifie "volontairement sans fin
// connue", pas "reprendre la fin déclarée"), sinon la déclaration d'origine du bloc
// 'disponibilites'. `dateDebut: null` signifie "immédiate" (déclaration) — une correction, elle,
// a TOUJOURS une date de début réelle (voir disponibiliteEmbaucheService, jamais "immédiate").
// `nonRenseignee` (audit 2026-09-28, ajustement affichage colonne "Statut") — corrige une
// confusion : SANS ce champ, un dossier n'ayant STRICTEMENT AUCUN bloc 'disponibilites' enregistré
// (donneesDeclarees null, dossier créé avant que ce bloc n'existe, ou jamais rempli) retombait
// sur EXACTEMENT le même { dateDebut: null, dateFin: null } qu'une disponibilité réellement
// déclarée "immédiate, sans date de fin" — impossible de distinguer les deux côté front,
// affichait "immédiate" dans les deux cas alors qu'aucune déclaration n'existe dans le second.
// `nonRenseignee: true` UNIQUEMENT quand donneesDeclarees est absent ET qu'aucune correction
// n'existe (une correction, elle, renseigne TOUJOURS une date de début concrète — jamais
// "non renseignée" une fois corrigée, voir le premier bloc if ci-dessous).
function calculerDisponibiliteEffective(donneesDeclarees, correction) {
  if (correction) {
    return {
      dateDebut: correction.dateDebut,
      dateFin: correction.dateFin ?? null,
      corrigee: true,
      nonRenseignee: false,
      correction: {
        commentaire: correction.commentaire,
        auteurPrenom: correction.auteurPrenom,
        auteurNom: correction.auteurNom,
        date: correction.date,
      },
    };
  }
  if (!donneesDeclarees) {
    return { dateDebut: null, dateFin: null, corrigee: false, nonRenseignee: true, correction: null };
  }
  return {
    dateDebut: donneesDeclarees.disponibiliteImmediate ? null : donneesDeclarees.dateDebut || null,
    dateFin: donneesDeclarees.dateFin || null,
    corrigee: false,
    nonRenseignee: false,
    correction: null,
  };
}

// Postes recherchés exposés à plat (postesBureau/postesHotel) pour la colonne "Poste" des
// tableaux de bord — même patron que evaluationEngine.listerRendezvousAEvaluer, qui fait la même
// extraction depuis le même bloc 'disponibilites' (voir dossierRepository.listerDossiers).
//
// candidat_telephone/candidat_email extraits du bloc 'coordonnees' au même titre, pour les
// colonnes "Téléphone"/"Email" du tableau de bord (voir DossierList.jsx) — null si le bloc n'a
// pas encore été rempli (dossier tout juste créé).
// candidat_code_postal : même bloc 'coordonnees' déjà joint, même patron que
// candidat_telephone/candidat_email juste au-dessus — colonne "Code postal" de DossierList.jsx.
//
// dispoDebut (audit 2026-09-28, dispoFin retiré le même jour — demande utilisateur explicite,
// voir dossiers.routes.js) : optionnel, filtrage SERVEUR (voir dossierRepository.listerDossiers)
// — sert de date ponctuelle ("qui est disponible à cette date"), pas de borne basse d'une plage
// ouverte.
async function listerDossiers(entite, { statutCode, dispoDebut, perimetre = null, avecVivier = false } = {}) {
  const bd = await db.obtenirKnex();
  const dossiers = await dossierRepository.listerDossiers(bd, entite.id, { statutCode, dispoDebut, perimetre, avecVivier });
  return dossiers.map(
    ({
      donnees_disponibilites,
      donnees_coordonnees,
      piece_identite_a_completer,
      rib_a_completer,
      rendezvous_test_date_heure,
      rendezvous_test_formateur_prenom,
      rendezvous_test_formateur_nom,
      disponibilite_corrigee_date_debut,
      disponibilite_corrigee_date_fin,
      disponibilite_corrigee_commentaire,
      disponibilite_corrigee_date,
      disponibilite_corrigee_auteur_prenom,
      disponibilite_corrigee_auteur_nom,
      ...reste
    }) => ({
      ...reste,
      piecesACompleter: piece_identite_a_completer === true || rib_a_completer === true,
      postesBureau: donnees_disponibilites?.posteBureau ?? [],
      postesHotel: donnees_disponibilites?.posteHotel ?? [],
      // Colonne "Expérience", même patron que postesBureau/postesHotel
      // ci-dessus : extrait du même bloc JSONB déjà joint, aucune requête supplémentaire.
      experience: donnees_disponibilites?.experience ?? null,
      // Filtres « Créneaux souhaités » / « Jours disponibles » de Dossiers candidats.
      creneaux: donnees_disponibilites?.creneaux ?? [],
      joursDisponibles: donnees_disponibilites?.joursDisponibles ?? [],
      candidat_telephone: donnees_coordonnees?.telephone ?? null,
      candidat_email: donnees_coordonnees?.email ?? null,
      candidat_code_postal: donnees_coordonnees?.codePostal ?? null,
      // Infobulle "Test planifié" (audit 2026-09-14, colonne "Statut", TableauDeBordAccueil.jsx) —
      // regroupé en un seul objet plutôt que 3 champs plats séparés : null d'un bloc si le dossier
      // n'a pas de rendez-vous de test actif (voir dossierRepository.listerDossiers, LEFT JOIN
      // LATERAL), le front n'a qu'une seule vérification à faire plutôt que de recomposer l'objet
      // lui-même à partir de champs potentiellement partiellement nuls.
      rendezvousTestActif: rendezvous_test_date_heure
        ? {
            dateHeure: rendezvous_test_date_heure,
            formateurPrenom: rendezvous_test_formateur_prenom,
            formateurNom: rendezvous_test_formateur_nom,
          }
        : null,
      // Déclaration d'origine — affichée en lecture seule dans la fenêtre de
      // correction (ModaleDisponibiliteEmbauche.jsx) : jamais modifiée par ce module, voir
      // disponibiliteEmbaucheService.js.
      // nonRenseignee : même raison que calculerDisponibiliteEffective
      // ci-dessus — sans ce champ, disponibiliteImmediate retombait sur `true` par défaut
      // (`?? true`) même en l'ABSENCE totale de bloc 'disponibilites', affichant à tort
      // "Immédiate" dans la fenêtre de correction pour un dossier n'ayant jamais rien déclaré.
      disponibiliteDeclaree: {
        nonRenseignee: !donnees_disponibilites,
        disponibiliteImmediate: donnees_disponibilites?.disponibiliteImmediate ?? true,
        dateDebut: donnees_disponibilites?.dateDebut || null,
        dateFin: donnees_disponibilites?.dateFin || null,
      },
      disponibiliteEffective: calculerDisponibiliteEffective(donnees_disponibilites, disponibilite_corrigee_date_debut ? {
        dateDebut: disponibilite_corrigee_date_debut,
        dateFin: disponibilite_corrigee_date_fin,
        commentaire: disponibilite_corrigee_commentaire,
        auteurPrenom: disponibilite_corrigee_auteur_prenom,
        auteurNom: disponibilite_corrigee_auteur_nom,
        date: disponibilite_corrigee_date,
      } : null),
    }),
  );
}

// "Suivi des formations" — postesBureau/postesHotel extraits ici, même patron
// que listerDossiers ci-dessus.
async function listerSuiviFormation(entite) {
  const bd = await db.obtenirKnex();
  const dossiers = await dossierRepository.listerSuiviFormation(bd, entite.id);
  return dossiers.map(({ donnees_disponibilites, donnees_coordonnees, ...reste }) => ({
    ...reste,
    postesBureau: donnees_disponibilites?.posteBureau ?? [],
    postesHotel: donnees_disponibilites?.posteHotel ?? [],
    experience: donnees_disponibilites?.experience ?? null,
    // Colonne/filtre "Code postal" (audit 2026-09-11, harmonisation avec Dossiers candidats/Suivi
    // des tests) — même patron que listerDossiers ci-dessus.
    candidat_code_postal: donnees_coordonnees?.codePostal ?? null,
  }));
}

// Reconstitue les "envois en formation" (une entrée par ligne valide_envoi_formation, avec son
// issue éventuelle) à partir de l'historique brut, déjà trié du plus ANCIEN au plus récent (voir
// dossierRepository.listerHistoriqueFormation) — chaque entrée est fermée par la PROCHAINE ligne
// valide_pret_embauche/formation_non_validee qui suit dans cet ordre chronologique ; elle reste
// "en attente" (resultatCode: null) si la ligne suivante n'en est pas une (dossier replanifié en
// test avant toute décision, voir replanifier_test, workflow.config.json ACCECIT) ou s'il n'y a
// pas de ligne suivante du tout. `entreeOuverte` garantit qu'un résultat ne s'attache jamais à une
// entrée déjà fermée : utile si, un jour, formation_non_validee gagnait elle-même une transition
// de sortie vers un nouveau valide_envoi_formation sans jamais repasser par test_planifie — cas
// non atteignable aujourd'hui (formation_non_validee n'a aucune transition sortante, voir
// workflow.config.json), gardé par prudence plutôt que supposé impossible pour toujours.
function construireHistoriqueFormation(lignes) {
  const entrees = [];
  let entreeOuverte = null;
  for (const ligne of lignes) {
    if (ligne.statut_code === 'valide_envoi_formation') {
      entreeOuverte = {
        dateEnvoi: ligne.date_changement,
        commentaireEnvoi: ligne.commentaire,
        envoyeParNom: ligne.utilisateur_nom,
        envoyeParPrenom: ligne.utilisateur_prenom,
        envoyeParRole: ligne.role_libelle,
        dateResultat: null,
        resultatCode: null,
        resultatLibelle: null,
        commentaireResultat: null,
        decideParNom: null,
        decideParPrenom: null,
        decideParRole: null,
      };
      entrees.push(entreeOuverte);
    } else if (entreeOuverte) {
      entreeOuverte.dateResultat = ligne.date_changement;
      entreeOuverte.resultatCode = ligne.statut_code;
      entreeOuverte.resultatLibelle = ligne.statut_libelle;
      entreeOuverte.commentaireResultat = ligne.commentaire;
      entreeOuverte.decideParNom = ligne.utilisateur_nom;
      entreeOuverte.decideParPrenom = ligne.utilisateur_prenom;
      entreeOuverte.decideParRole = ligne.role_libelle;
      entreeOuverte = null;
    }
  }
  // Plus récent en premier, même convention que listerRelances (relanceRepository).
  return entrees.reverse();
}

// Onglet "Formation" de la fiche dossier — lecture seule, ces entrées sont
// produites automatiquement par les transitions de "Suivi des formations" (SuiviFormation.jsx),
// jamais saisies directement ici.
async function listerHistoriqueFormation(entite, dossierId) {
  const bd = await db.obtenirKnex();
  const dossier = await dossierRepository.trouverDossierParId(bd, entite.id, dossierId);
  if (!dossier) {
    throw new Error(`Dossier "${dossierId}" introuvable pour l'entité « ${entite.code} ».`);
  }
  const lignes = await dossierRepository.listerHistoriqueFormation(bd, entite.id, dossierId);
  return construireHistoriqueFormation(lignes);
}

// Un seul dossier, avec statut et nom/prénom du candidat déjà joints (voir
// trouverDossierAvecStatutParId) — sert par exemple à afficher le nom du candidat en en-tête de
// l'écran de capture de pièces (CaptureTablette.jsx), sans dupliquer une requête candidats à
// part. undefined si le dossier n'existe pas pour cette entité (même filtre IDOR que le reste de
// ce module) : à la route d'appel de traduire ça en 404.
//
// postesBureau/postesHotel extraits ici, même patron que listerDossiers ci-dessus — sert à
// VerificationPieces.jsx pour transmettre les postes déclarés du dossier à la sélection de
// poste(s) testé(s) de ModalePlanificationTest.jsx (via CaptureTablette.jsx).
async function obtenirDossier(entite, dossierId) {
  const bd = await db.obtenirKnex();
  const dossier = await dossierRepository.trouverDossierAvecStatutParId(bd, entite.id, dossierId);
  if (!dossier) return dossier;
  const { donnees_disponibilites, statut_force, piece_identite_a_completer, rib_a_completer, ...reste } = dossier;
  const estBlackliste = dossier.statut_code === blacklistService.CODE_STATUT_BLACKLISTE;
  const statutAvantBlacklist =
    estBlackliste && dossier.statut_avant_blacklist_id
      ? await dossierRepository.trouverStatutParId(bd, entite.id, dossier.statut_avant_blacklist_id)
      : null;
  return {
    ...reste,
    // Fenêtre « Refus définitif » : rendez-vous encore actifs, qui NE sont PAS refermés par le blacklistage.
    rendezvousActifs: (await rendezvousRepository.listerRendezvousActifsDossier(bd, dossierId)).map((rdv) => ({
      id: rdv.id,
      type: rdv.type_rdv,
      dateHeure: rdv.date_heure,
      statut: rdv.statut,
    })),
    statutAvantBlacklist: statutAvantBlacklist
      ? { code: statutAvantBlacklist.code, libelle: statutAvantBlacklist.libelle }
      : null,
    // Bandeau « Candidat ayant fait l'objet d'un refus définitif » : dossiers blacklistés correspondants (NIR, à défaut
    // identité). Information seule, aucun refus automatique.
    blacklistsCorrespondants: await dossierRepository.trouverDossiersBlacklistesCorrespondants(
      bd,
      entite.id,
      dossierId,
      blacklistService.CODE_STATUT_BLACKLISTE,
    ),
    // Badge « Pièces à compléter » : informations reportées (« Renseigner plus tard »).
    piecesACompleter: piece_identite_a_completer === true || rib_a_completer === true,
    postesBureau: donnees_disponibilites?.posteBureau ?? [],
    postesHotel: donnees_disponibilites?.posteHotel ?? [],
    // Badge "Statut forcé manuellement" (audit 2026-09-22, dossiers #16/#54, Validation.jsx) —
    // même coercition que rendezvousService.listerRendezvousTest : `statut_force` brut vaut
    // `null` (jamais `false`) tant qu'aucun changement de statut n'est encore tracé pour ce
    // dossier, jamais mis en front sans normalisation.
    statutForce: statut_force === true,
  };
}

async function listerStatuts(entite) {
  const bd = await db.obtenirKnex();
  return dossierRepository.listerStatuts(bd, entite.id);
}

// Actions groupées "Dossiers candidats" — voir dossierRepository.
// listerResumesParIds pour le choix de cette requête légère plutôt que listerDossiersParIds.
async function listerResumesParIds(entite, dossierIds) {
  const bd = await db.obtenirKnex();
  return dossierRepository.listerResumesParIds(bd, entite.id, dossierIds);
}

// Rafraîchissement automatique du back-office par polling — voir le
// commentaire de dossierRepository.obtenirDerniereModification pour le choix de journal_audit
// comme signal unique. null (aucune ligne journal_audit pour cette entité, cas théorique — une
// entité active a normalement déjà au moins une création de dossier) plutôt qu'une date arbitraire
// : au front de traiter "jamais rien" comme "rien de nouveau à charger", pas comme une vraie date.
async function obtenirDerniereModification(entite) {
  const bd = await db.obtenirKnex();
  const { derniereModification } = await dossierRepository.obtenirDerniereModification(bd, entite.id);
  return derniereModification;
}

// Section repliable "Informations d'inscription complètes" de la fiche dossier (Validation.jsx/
// Relances.jsx) — undefined si le dossier n'existe pas pour cette entité, à la route d'appel de
// traduire ça en 404 (même contrat que obtenirDossier ci-dessus).
async function obtenirInscriptionComplete(entite, dossierId) {
  const bd = await db.obtenirKnex();
  const inscription = await dossierRepository.trouverInscriptionCompleteParDossierId(bd, entite.id, dossierId);
  if (!inscription) return undefined;
  return { ...inscription, vivier: await vivierService.obtenirChoixVivier(entite, dossierId) };
}

// Schéma du bouton "Modifier" (InformationsInscription.jsx, correction d'une erreur de saisie de
// l'accueil/de l'admin après coup) — SOUS-ENSEMBLE volontairement dupliqué de
// donneesInscriptionSchema plutôt que factorisé avec lui (voir CLAUDE.md, conventions du projet :
// duplication déjà la norme ailleurs dans ce fichier/ces pages plutôt qu'une abstraction
// partagée) : donneesInscriptionSchema est un chemin sensible (chiffrement NIR, signature légale
// de charte, choix vivier horodaté) qu'on préfère ne jamais toucher pour les besoins d'un
// écran d'édition annexe — un refactor commun aurait fait courir un risque de régression sur
// l'inscription elle-même pour un gain de lisibilité marginal ici.
//
// Volontairement ABSENTS (donc jamais modifiables par cette voie) :
// - nir : jamais exposé après inscription (CLAUDE.md, Contraintes RGPD — déchiffrement serveur
//   réservé aux usages qui en ont explicitement besoin, la correction d'état civil n'en fait pas
//   partie) ; une erreur de NIR nécessite une procédure à part, hors périmètre de ce bouton.
// - vivierAccepte/charteMention/charteSignatureImage : preuve légale
//   horodatée au moment de l'inscription (le retrait du vivier a sa propre route) (voir enregistrerSignatureCharte) — un bouton "Modifier"
//   générique ne doit jamais pouvoir la réécrire après coup.
// Mêmes règles de validation (formats + contraintes croisées) que donneesInscriptionSchema sur
// les champs qu'elle couvre bel et bien, revalidées ici à l'identique.
const modificationInscriptionSchema = z
  .object({
    civilite: z.enum(['monsieur', 'madame']),
    nom: z.string().trim().min(1),
    nomNaissance: z
      .string()
      .trim()
      .nullish()
      .transform((valeur) => valeur ?? '')
      .refine((valeur) => valeur === '' || NOM_REGEX.test(valeur), {
        message: 'Le nom de naissance ne doit contenir que des lettres',
      }),
    lieuNaissance: z.string().trim().min(1),
    nationalite: z.string().trim().min(1).regex(NATIONALITE_REGEX),
    prenom: z.string().trim().min(1),
    dateNaissance: z.string().min(1),
    situationFamiliale: z.string().min(1),
    adresse: z.string().trim().min(1),
    codePostal: z.string().trim().regex(CODE_POSTAL_REGEX),
    ville: z.string().trim().min(1).regex(NOM_REGEX),
    telephone: z.string().trim().regex(TELEPHONE_REGEX),
    email: z.string().trim().email(),
    contactUrgenceNom: z.string().trim().min(1).regex(NOM_REGEX),
    contactUrgenceTelephone: z.string().trim().regex(TELEPHONE_REGEX),
    disponibiliteImmediate: z.boolean(),
    dateDebut: z.string().trim().optional().default(''),
    dateFin: z.string().trim().optional().default(''),
    creneaux: z.array(z.enum(CRENEAUX)).min(1),
    joursDisponibles: z.array(z.enum(JOURS)).min(1),
    languesParlees: z.array(z.enum(LANGUES)).default([]),
    autreLanguePrecision: z.string().trim().optional().default(''),
    typePoste: z.enum(TYPES_POSTE),
    posteBureau: z.array(z.enum(POSTES_BUREAU)).default([]),
    posteHotel: z.array(z.enum(POSTES_HOTEL)).default([]),
    experience: z.enum(EXPERIENCE),
    experienceLieu: z.string().trim().optional().default(''),
    experienceMissions: z.string().trim().optional().default(''),
    commentConnu: z.enum(COMMENT_CONNU),
    commentConnuPrecision: z.string().trim().optional().default(''),
    cas1CmuC: z.enum(OUI_NON),
    // Facultative en modification : les dossiers antérieurs à la question AME n'ont aucune réponse
    // (la valeur vide du formulaire est lue comme « non renseigné »). Obligatoire à l'inscription.
    cas2Ame: z.preprocess((valeur) => (valeur === '' ? undefined : valeur), z.enum(OUI_NON).optional()),
    cas3MutuelleIndividuelle: z.enum(OUI_NON),
    cas4MutuelleCollective: z.enum(OUI_NON),
    certificationAucuneDispense: z.boolean().default(false),
  })
  // Date de début obligatoire uniquement si le candidat n'est pas disponible immédiatement
  // (date de fin facultative)
  .refine((donnees) => donnees.disponibiliteImmediate || donnees.dateDebut !== '', {
    message: "La date de début est obligatoire si la disponibilité n'est pas immédiate",
    path: ['dateDebut'],
  })
  .refine((donnees) => !donnees.languesParlees.includes('autre') || donnees.autreLanguePrecision !== '', {
    message: 'Veuillez préciser la langue',
    path: ['autreLanguePrecision'],
  })
  .refine((donnees) => donnees.typePoste !== 'bureau' || donnees.posteBureau.length > 0, {
    message: 'Sélectionnez au moins un poste',
    path: ['posteBureau'],
  })
  .refine((donnees) => donnees.typePoste !== 'hotel' || donnees.posteHotel.length > 0, {
    message: 'Sélectionnez au moins un poste',
    path: ['posteHotel'],
  })
  // La famille de postes NON sélectionnée doit rester vide — même filet de sécurité que
  // donneesInscriptionSchema ci-dessus (voir son commentaire, audit 2026-08-24 dossier 69), mais
  // d'autant plus nécessaire ici : c'est précisément le bouton "Modifier" (InformationsInscription.jsx)
  // qui a produit le résidu constaté, en gardant l'ancien tableau de postes en mémoire lors d'un
  // changement de typePoste en cours d'édition.
  .refine((donnees) => donnees.typePoste !== 'bureau' || donnees.posteHotel.length === 0, {
    message: 'posteHotel doit être vide quand le type de poste recherché est "Bureau"',
    path: ['posteHotel'],
  })
  .refine((donnees) => donnees.typePoste !== 'hotel' || donnees.posteBureau.length === 0, {
    message: 'posteBureau doit être vide quand le type de poste recherché est "Hôtel"',
    path: ['posteBureau'],
  })
  .refine(
    (donnees) => donnees.typePoste !== 'hotel' || (donnees.joursDisponibles.includes('samedi') && donnees.joursDisponibles.includes('dimanche')),
    {
      message: 'Les postes en hôtellerie nécessitent une disponibilité le week-end (samedi et dimanche)',
      path: ['joursDisponibles'],
    },
  )
  .refine(
    (donnees) => {
      const codesAutorises = donnees.typePoste === 'bureau' ? CRENEAUX_BUREAU : CRENEAUX_HOTEL;
      return donnees.creneaux.every((code) => codesAutorises.includes(code));
    },
    { message: 'Créneaux invalides pour le type de poste sélectionné', path: ['creneaux'] },
  )
  .refine(
    (donnees) =>
      donnees.typePoste !== 'bureau' || donnees.creneaux.includes('6h-9h') || donnees.creneaux.includes('18h-21h'),
    {
      message: 'Sélectionnez au moins un créneau 6h-9h ou 18h-21h (9h-18h seul ne suffit pas)',
      path: ['creneaux'],
    },
  )
  .refine(
    (donnees) => !['internet', 'autre'].includes(donnees.commentConnu) || donnees.commentConnuPrecision !== '',
    {
      message: 'Veuillez préciser',
      path: ['commentConnuPrecision'],
    },
  )
  // Même règle que donneesInscriptionSchema ci-dessus (Lieu/Missions obligatoires hors "Pas
  // d'expérience"), revalidée ici pour le bouton "Modifier".
  .refine((donnees) => donnees.experience === 'aucune' || donnees.experienceLieu !== '', {
    message: 'Veuillez préciser le lieu de cette expérience',
    path: ['experienceLieu'],
  })
  .refine((donnees) => donnees.experience === 'aucune' || donnees.experienceMissions !== '', {
    message: 'Veuillez préciser la ou les mission(s) effectuée(s)',
    path: ['experienceMissions'],
  })
  .refine(
    (donnees) =>
      !donnees.certificationAucuneDispense ||
      [donnees.cas1CmuC, donnees.cas2Ame ?? 'non', donnees.cas3MutuelleIndividuelle, donnees.cas4MutuelleCollective].every(
        (cas) => cas === 'non',
      ),
    {
      message: "La certification n'est possible que si les 4 cas de dispense sont à « Non »",
      path: ['certificationAucuneDispense'],
    },
  );

// Bouton "Modifier" de la section "Informations d'inscription complètes" (InformationsInscription.jsx)
// — corrige une erreur de saisie du candidat à l'inscription, jamais utilisé par le candidat
// lui-même (voir dossiers.routes.js pour la restriction RBAC : Accueil/Coordination + Admin
// uniquement). dossierId résolu -> candidat_id avant toute écriture, même filtre IDOR que le
// reste de ce module (trouverDossierParId, scopé entite.id) : un dossierId d'une autre entité
// renvoie undefined plutôt que de laisser fuiter/écraser les données d'un candidat qui n'est pas
// le sien.
async function modifierInscription(entite, dossierId, donneesBrutes) {
  const donnees = modificationInscriptionSchema.parse(donneesBrutes);

  const bd = await db.obtenirKnex();
  return bd.transaction(async (trx) => {
    const dossier = await dossierRepository.trouverDossierParId(trx, entite.id, dossierId);
    if (!dossier) return undefined;

    // Email potentiellement modifié : même contrôle d'unicité qu'à l'inscription (voir
    // inscrireCandidat ci-dessus), mais EXCLUANT le candidat courant — conserver son propre email
    // inchangé ne doit jamais se lire comme un conflit avec lui-même.
    const candidatEmailExistant = await dossierRepository.trouverCandidatParEmail(trx, entite.id, donnees.email);
    if (candidatEmailExistant && candidatEmailExistant.id !== dossier.candidat_id) {
      throw new ErreurInscriptionConflit('Cet email est déjà utilisé par un autre dossier.', 'email');
    }

    await dossierRepository.mettreAJourCandidat(trx, dossier.candidat_id, {
      civilite: donnees.civilite,
      nom: donnees.nom,
      nomNaissance: donnees.nomNaissance,
      lieuNaissance: donnees.lieuNaissance,
      nationalite: donnees.nationalite,
      prenom: donnees.prenom,
      dateNaissance: donnees.dateNaissance,
      situationFamiliale: donnees.situationFamiliale,
      email: donnees.email,
    });

    await dossierRepository.mettreAJourDonneesBloc(trx, {
      dossierId,
      blocCode: 'coordonnees',
      donnees: {
        adresse: donnees.adresse,
        codePostal: donnees.codePostal,
        ville: donnees.ville,
        telephone: donnees.telephone,
        email: donnees.email,
        contactUrgenceNom: donnees.contactUrgenceNom,
        contactUrgenceTelephone: donnees.contactUrgenceTelephone,
      },
    });

    await dossierRepository.mettreAJourDonneesBloc(trx, {
      dossierId,
      blocCode: 'disponibilites',
      donnees: {
        disponibiliteImmediate: donnees.disponibiliteImmediate,
        dateDebut: donnees.dateDebut,
        dateFin: donnees.dateFin,
        creneaux: donnees.creneaux,
        joursDisponibles: donnees.joursDisponibles,
        languesParlees: donnees.languesParlees,
        autreLanguePrecision: donnees.autreLanguePrecision,
        typePoste: donnees.typePoste,
        posteBureau: donnees.posteBureau,
        posteHotel: donnees.posteHotel,
        experience: donnees.experience,
        experienceLieu: donnees.experienceLieu,
        experienceMissions: donnees.experienceMissions,
        commentConnu: donnees.commentConnu,
        commentConnuPrecision: donnees.commentConnuPrecision,
      },
    });

    // L'ancienne réponse ACS n'est plus une question du formulaire mais reste une donnée
    // enregistrée : l'upsert remplace tout le JSON du bloc, on la reporte donc telle quelle.
    const mutuelleExistante = await dossierRepository.trouverDonneesBloc(trx, dossierId, 'mutuelle');
    const ancienneReponseAcs = mutuelleExistante?.cas2Acs;

    await dossierRepository.mettreAJourDonneesBloc(trx, {
      dossierId,
      blocCode: 'mutuelle',
      donnees: {
        cas1CmuC: donnees.cas1CmuC,
        ...(ancienneReponseAcs !== undefined && { cas2Acs: ancienneReponseAcs }),
        cas2Ame: donnees.cas2Ame,
        cas3MutuelleIndividuelle: donnees.cas3MutuelleIndividuelle,
        cas4MutuelleCollective: donnees.cas4MutuelleCollective,
        certificationAucuneDispense: donnees.certificationAucuneDispense,
      },
    });

    return dossierRepository.trouverInscriptionCompleteParDossierId(trx, entite.id, dossierId);
  });
}

module.exports = {
  inscrireCandidat,
  verifierDisponibilite,
  rechercherCandidats,
  listerDossiers,
  listerSuiviFormation,
  listerHistoriqueFormation,
  listerStatuts,
  listerResumesParIds,
  obtenirDerniereModification,
  obtenirDossier,
  obtenirInscriptionComplete,
  modifierInscription,
  ErreurInscriptionConflit,
  // Exportée pour test direct (dossierService.test.js) — logique métier pure (audit 2026-09-28,
  // filtre "Disponibilité des candidats prêts à l'embauche"), pas seulement un détail interne de
  // listerDossiers.
  calculerDisponibiliteEffective,
};
