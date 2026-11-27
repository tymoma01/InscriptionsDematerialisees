// Utilisateur à plusieurs rôles (rôle principal + rôles supplémentaires) : union des droits et des périmètres.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const knex = require('knex');

const { ROLES, ENTITES } = require('./rbac');
const { rolesDe } = require('./permissions');
const perimetreDossiers = require('./perimetreDossiers');
const entiteDpae = require('../dpae/entiteDpae');
const { filtresListeRendezvousTestParRole } = require('../rendezvous/rendezvousService');
const { avecRoleEvaluateur } = require('../rendezvous/roleEvaluateur');
const evaluationEngine = require('../evaluation/evaluationEngine');
const workflowRepository = require('../workflow/workflowRepository');
const utilisateurRepository = require('./utilisateurRepository');

const { PLANNING, PLANNING_TERTIAIRE: PT, INSPECTEUR_HOTELLERIE: IH, RH, FORMATEUR, INSPECTEUR, ACCUEIL_COORDINATION } = ROLES;

test('rolesDe : le code seul pour un seul rôle, la liste sinon (sessions anciennes comprises)', () => {
  assert.equal(rolesDe({ roleCode: PLANNING }), PLANNING);
  assert.equal(rolesDe({ roleCode: PLANNING, rolesCodes: [PLANNING] }), PLANNING);
  assert.deepEqual(rolesDe({ roleCode: PLANNING, rolesCodes: [PLANNING, RH] }), [PLANNING, RH]);
});

test('Périmètre de dossiers : un rôle sans restriction ouvre tout ; deux périmètres différents se combinent (OU)', () => {
  assert.equal(perimetreDossiers.perimetreDossiersPourRole([PT, RH]), null);
  assert.equal(perimetreDossiers.perimetreDossiersPourRole([IH, PLANNING]), null);
  assert.equal(perimetreDossiers.perimetreDossiersPourRole([PT, PT]), perimetreDossiers.perimetreDossiersPourRole(PT));
  const combine = perimetreDossiers.perimetreDossiersPourRole([PT, IH]);
  assert.equal(combine.alternatives.length, 2);
  assert.equal(perimetreDossiers.rolePerimetreDossiers([PT, IH]), null);
  assert.equal(perimetreDossiers.rolePerimetreDossiers(IH), IH);

  const sql = perimetreDossiers.requeteDossierDansPerimetre(knex({ client: 'pg' }), 1, 41, combine).toString();
  assert.match(sql, /\(\(bloc_disponibilites.donnees ->> 'typePoste' = 'bureau'\) or \(/);
  assert.match(sql, /'typePoste' = 'hotel'/);
});

test('Entité DPAE : seuls comptent les rôles qui ont l’accès concerné ; RH ouvre les deux entités', () => {
  assert.equal(entiteDpae.entiteDuRole([PT, RH]), null);
  assert.equal(entiteDpae.entiteDuRole([PT, PLANNING]), null);
  // File « À valider par le Planning » : la RH n'y a pas accès, seul le Planning Tertiaire compte.
  assert.equal(entiteDpae.entiteDuRole([PT, RH], 'dpaeValidationPlanning'), ENTITES.TERTIAIRE);
  // Accueil/Coordination n'a pas accès aux DPAE : il n'ouvre pas l'Hôtellerie au Planning Tertiaire.
  assert.equal(entiteDpae.entiteDuRole([PT, ACCUEIL_COORDINATION]), ENTITES.TERTIAIRE);
  assert.equal(entiteDpae.entiteDuRole(PT), ENTITES.TERTIAIRE);
});

test('Suivi des tests : une restriction ne s’applique que si tous les rôles concernés l’imposent', () => {
  assert.deepEqual(filtresListeRendezvousTestParRole({ roleCode: [FORMATEUR, PLANNING], utilisateurId: 5, formateurIdDemande: 8 }), { formateurId: 8, typePoste: null });
  assert.deepEqual(filtresListeRendezvousTestParRole({ roleCode: [INSPECTEUR, PT], utilisateurId: 5, formateurIdDemande: 8 }), { formateurId: 8, typePoste: 'bureau' });
  assert.deepEqual(filtresListeRendezvousTestParRole({ roleCode: [FORMATEUR, INSPECTEUR], utilisateurId: 5 }), { formateurId: 5, typePoste: null });
});

test('Évaluations : Formateur Hôtellerie + Tertiaire = ses rendez-vous OU tout le secteur bureau', () => {
  assert.deepEqual(evaluationEngine.filtresEvaluationsParRole({ roleCode: [FORMATEUR, INSPECTEUR], utilisateurId: 5, vue: 'a_faire' }), {
    formateurId: { id: 5, ouTypePoste: 'bureau' },
    typePoste: null,
  });
});

test('Transitions : autorisées pour l’un des rôles, chaque transition une seule fois', () => {
  const sql = workflowRepository.listerTransitionsAutoriseesDepuisStatut(knex({ client: 'pg' }), 1, 2, [PLANNING, RH]).toString();
  assert.match(sql, /select distinct/);
  assert.match(sql, /"roles"\."code" in \('planning', 'rh'\)/);
});

test('Formateur en rôle supplémentaire : vu sous son rôle évaluateur, celui du secteur du dossier s’il a les deux', () => {
  assert.equal(avecRoleEvaluateur({ role_code: PLANNING, roles_codes: [PLANNING, FORMATEUR] }).role_code, FORMATEUR);
  assert.equal(avecRoleEvaluateur({ role_code: FORMATEUR, roles_codes: [FORMATEUR, INSPECTEUR] }, 'bureau').role_code, INSPECTEUR);
  assert.equal(avecRoleEvaluateur({ role_code: PLANNING, roles_codes: [PLANNING, RH] }), null);
});

test('Liste des formateurs : un compte apparaît une fois par rôle évaluateur porté, par défaut seulement sous son rôle principal', async (t) => {
  const lignes = [
    { id: 1, nom: 'A', role_code: FORMATEUR, par_defaut: true, roles_codes: [FORMATEUR, INSPECTEUR] },
    { id: 2, nom: 'B', role_code: PLANNING, par_defaut: true, roles_codes: [PLANNING, FORMATEUR] },
  ];
  const requete = { join: () => requete, where: () => requete, modify: () => requete, select: () => requete, orderBy: async () => lignes };
  const bd = Object.assign(() => requete, { raw: () => ({}) });
  t.mock.method(utilisateurRepository, 'filtrerParRoles', () => {});
  const liste = await utilisateurRepository.listerUtilisateursParRoles(bd, 1, [FORMATEUR, INSPECTEUR]);
  assert.deepEqual(
    liste.map(({ id, role_code: role, par_defaut: parDefaut }) => [id, role, parDefaut]),
    [
      [1, FORMATEUR, true],
      [1, INSPECTEUR, false],
      [2, FORMATEUR, false],
    ],
  );
});
