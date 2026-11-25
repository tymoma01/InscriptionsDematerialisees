const test = require('node:test');
const assert = require('node:assert/strict');

const db = require('../../db/knex');
const dossierRepository = require('./dossierRepository');
const notesDossierRepository = require('./notesDossierRepository');
const journalAudit = require('../audit/journalAudit');
// notificationFactory() dispatche vers ce singleton pour le canal 'email' : aucun e-mail réel ne part.
const graphMailProvider = require('../../integrations/notifications/graphMailProvider');
const { construireMessageCandidatNonRetenu } = require('./messagesCandidatNonRetenu');
const { envoyerEmailSiTransitionNonRetenu } = require('./notificationCandidatNonRetenuService');

const ENTITE = { id: 1, code: 'accecit', sms_actif: true };

const TEXTE_ATTENDU =
  '<p>Bonjour Marie DUPONT,</p>' +
  "<p>Nous vous remercions pour l'intérêt que vous portez à notre entreprise ainsi que pour le temps consacré à votre candidature.</p>" +
  '<p>Après avoir étudié votre profil avec attention, nous sommes au regret de vous informer que nous ne donnerons pas suite à votre candidature pour ce poste.</p>' +
  '<p>Nous vous remercions sincèrement de votre démarche et vous souhaitons une pleine réussite dans la poursuite de vos recherches professionnelles.</p>' +
  "<p>Cordialement,</p><p>L'équipe ACCECIT<br>\n01 56 56 69 56<br>\n47 avenue Paul Vaillant Couturier, 94250 Gentilly</p>";

// Mocks communs : dossier au statut donné, e-mail renseigné, aucune note préexistante.
function mocker(t, { statut = 'invalide', email = 'marie@exemple.test', dejaNote = false, envoi } = {}) {
  t.mock.method(db, 'obtenirKnex', async () => ({}));
  t.mock.method(dossierRepository, 'trouverDossierAvecStatutParId', async () => ({
    statut_code: statut,
    candidat_prenom: 'Marie',
    candidat_nom: 'DUPONT',
  }));
  t.mock.method(dossierRepository, 'trouverCoordonneesCandidat', async () => ({ email }));
  t.mock.method(dossierRepository, 'trouverDernierPassageAuStatut', async () => ({ date_changement: new Date() }));
  t.mock.method(notesDossierRepository, 'existeNoteAutomatiqueDepuis', async () => dejaNote);
  const notes = t.mock.method(notesDossierRepository, 'ajouterNote', async () => 1);
  t.mock.method(journalAudit, 'enregistrerAction', async () => {});
  const mail = t.mock.method(graphMailProvider, 'envoyer', envoi ?? (async () => {}));
  return { notes, mail };
}

const contenuNotes = (notes) => notes.mock.calls.map((c) => c.arguments[1].contenu);

test('le message reprend mot pour mot le texte validé, avec prénom et nom du dossier', () => {
  for (const statutCode of ['invalide', 'formation_non_validee']) {
    const { sujet, corps } = construireMessageCandidatNonRetenu({ statutCode, prenom: 'Marie', nom: 'DUPONT' });
    assert.equal(sujet, 'Votre candidature chez ACCECIT');
    assert.equal(corps, TEXTE_ATTENDU);
  }
});

test('« Bonjour, » si le prénom ou le nom manque ; valeurs échappées', () => {
  assert.ok(construireMessageCandidatNonRetenu({ statutCode: 'invalide', prenom: '', nom: 'DUPONT' }).corps.startsWith('<p>Bonjour,</p>'));
  assert.ok(construireMessageCandidatNonRetenu({ statutCode: 'invalide', prenom: 'Marie', nom: null }).corps.startsWith('<p>Bonjour,</p>'));
  const { corps } = construireMessageCandidatNonRetenu({ statutCode: 'invalide', prenom: '<b>M</b>', nom: 'D' });
  assert.ok(corps.includes('&lt;b&gt;M&lt;/b&gt;'));
});

for (const [codeAction, statut] of [['invalider_test', 'invalide'], ['invalider_formation', 'formation_non_validee']]) {
  test(`${codeAction} : un seul e-mail au candidat, avec note d'envoi`, async (t) => {
    const { notes, mail } = mocker(t, { statut });
    const resultat = await envoyerEmailSiTransitionNonRetenu(ENTITE, { codeAction, dossierId: 5, utilisateurId: 9 });

    assert.deepEqual(resultat, { emailEnvoye: true });
    assert.equal(mail.mock.calls.length, 1);
    assert.equal(mail.mock.calls[0].arguments[0], 'marie@exemple.test');
    assert.equal(mail.mock.calls[0].arguments[2], TEXTE_ATTENDU);
    assert.equal(mail.mock.calls[0].arguments[3].sujet, 'Votre candidature chez ACCECIT');
    const [note] = contenuNotes(notes);
    assert.match(note, /^E-mail d'information envoyé au candidat le \d{2}\/\d{2}\/\d{4} à \d{2}h\d{2}$/);
  });
}

test("un codeAction étranger (ou « Forcer le statut », qui n'appelle jamais ce service) n'envoie rien", async (t) => {
  const { notes, mail } = mocker(t);
  await envoyerEmailSiTransitionNonRetenu(ENTITE, { codeAction: 'valider_dossier', dossierId: 5, utilisateurId: 9 });
  assert.equal(mail.mock.calls.length, 0);
  assert.equal(notes.mock.calls.length, 0);
});

test('sans adresse e-mail : pas d\'envoi, note créée', async (t) => {
  const { notes, mail } = mocker(t, { email: null });
  await envoyerEmailSiTransitionNonRetenu(ENTITE, { codeAction: 'invalider_test', dossierId: 5, utilisateurId: 9 });
  assert.equal(mail.mock.calls.length, 0);
  assert.deepEqual(contenuNotes(notes), ["E-mail d'information non envoyé : aucune adresse e-mail"]);
});

test('dossier en Refus définitif : ni envoi ni note', async (t) => {
  const { notes, mail } = mocker(t, { statut: 'blackliste' });
  await envoyerEmailSiTransitionNonRetenu(ENTITE, { codeAction: 'invalider_test', dossierId: 5, utilisateurId: 9 });
  assert.equal(mail.mock.calls.length, 0);
  assert.equal(notes.mock.calls.length, 0);
});

test('transition rejouée : pas de doublon', async (t) => {
  const { notes, mail } = mocker(t, { dejaNote: true });
  const resultat = await envoyerEmailSiTransitionNonRetenu(ENTITE, { codeAction: 'invalider_test', dossierId: 5, utilisateurId: 9 });
  assert.equal(resultat.doublon, true);
  assert.equal(mail.mock.calls.length, 0);
  assert.equal(notes.mock.calls.length, 0);
});

test("échec de Graph : ne lève pas, note d'échec sans donnée sensible", async (t) => {
  const { notes } = mocker(t, {
    statut: 'formation_non_validee',
    envoi: async () => {
      throw new Error('Graph 503 pour marie@exemple.test, jeton 123456789');
    },
  });
  t.mock.method(console, 'error', () => {});
  const resultat = await envoyerEmailSiTransitionNonRetenu(ENTITE, { codeAction: 'invalider_formation', dossierId: 5, utilisateurId: 9 });

  assert.deepEqual(resultat, { emailEnvoye: false });
  const [note] = contenuNotes(notes);
  assert.ok(note.startsWith("Échec de l'envoi de l'e-mail d'information : "));
  assert.ok(!note.includes('marie@exemple.test'));
  assert.ok(!note.includes('123456789'));
});

test('entité sans notifications actives : rien', async (t) => {
  const { mail } = mocker(t);
  await envoyerEmailSiTransitionNonRetenu({ ...ENTITE, sms_actif: false }, { codeAction: 'invalider_test', dossierId: 5, utilisateurId: 9 });
  assert.equal(mail.mock.calls.length, 0);
});
