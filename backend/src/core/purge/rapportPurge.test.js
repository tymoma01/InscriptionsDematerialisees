const test = require('node:test');
const assert = require('node:assert/strict');

const env = require('../../config/env');
const notificationFactory = require('../../integrations/notifications/notificationFactory');
const { construireRapport } = require('./rapportPurge');

const DATE = new Date('2026-12-04T07:30:00Z');
const ENTITE_VIDE = { code: 'accecit', purge: { eligibles: 0, candidats: [] }, abandonnees: { eligibles: 0, dossierIds: [] } };
const EVENEMENTS_VIDES = { eligibles: 0, supprimes: 0, echecs: 0 };

test('aucun rapport quand tous les totaux sont nuls', () => {
  assert.equal(construireRapport({ reel: false, date: DATE, entites: [ENTITE_VIDE], evenements: EVENEMENTS_VIDES }), null);
});

test('simulation : liste les dossiers, la règle et la date, sans nom de candidat', () => {
  const rapport = construireRapport({
    reel: false,
    date: DATE,
    entites: [
      {
        code: 'accecit',
        purge: {
          eligibles: 2,
          candidats: [
            { candidatId: 10, regle: 'refus_definitif', dernierContact: '2026-10-02T10:00:00Z', dossierIds: [120, 121] },
            { candidatId: 11, regle: 'recrute', dernierContact: '2016-06-01T10:00:00Z', validationDpae: '2016-05-01T10:00:00Z', dossierIds: [7] },
          ],
        },
        abandonnees: { eligibles: 1, dossierIds: [55] },
        refusees: { eligibles: 2, dossierIds: [60, 61] },
      },
    ],
    evenements: { eligibles: 3, supprimes: 0, echecs: 0 },
  });
  assert.equal(rapport.sujet, '[ACCECIT] Purge RGPD (simulation) : 2 candidat(s), 1 candidature(s) à invalider, 2 candidature(s) en refus définitif, 3 événement(s) Outlook');
  assert.match(rapport.message, /simulation, rien n'a été supprimé/);
  assert.match(rapport.message, /dossiers n° 120, 121 : refus définitif, dernier contact le 02\/10\/2026/);
  assert.match(rapport.message, /dossier n° 7 : recruté, DPAE validée le 01\/05\/2016/);
  assert.match(rapport.message, /qui passeraient en « Invalidé » : 1\n {2}- dossier n° 55/);
  assert.match(rapport.message, /qui passeraient en « Refus définitif » : 2\n {2}- dossiers n° 60, 61/);
  assert.match(rapport.message, /qui seraient retirés des agendas : 3/);
  assert.match(rapport.message, /PURGE_RGPD_REELLE=true/);
});

test('réel : donne les purgés et les échecs', () => {
  const rapport = construireRapport({
    reel: true,
    date: DATE,
    entites: [
      {
        code: 'accecit',
        purge: {
          eligibles: 2,
          purges: 1,
          echecs: 1,
          candidats: [
            { candidatId: 10, regle: 'refus_definitif', dernierContact: '2026-10-02T10:00:00Z', dossierIds: [120] },
            { candidatId: 12, regle: 'recrute', dernierContact: '2016-05-02T10:00:00Z', validationDpae: '2016-05-01T10:00:00Z', dossierIds: [130] },
          ],
        },
      },
    ],
    evenements: EVENEMENTS_VIDES,
    preuves: 0,
  });
  assert.equal(rapport.sujet, '[ACCECIT] Purge RGPD : 2 candidat(s)');
  assert.match(rapport.message, /Candidats purgés : 1 sur 2 éligible\(s\), 1 échec\(s\)/);
  assert.doesNotMatch(rapport.message, /PURGE_RGPD_REELLE/);
});

test('envoi à l\'adresse configurée, rien sans adresse, jamais d\'exception', async (t) => {
  delete require.cache[require.resolve('./rapportPurge')];
  const envois = [];
  const fournisseur = { envoyer: async (...args) => envois.push(args) };
  require.cache[require.resolve('../../integrations/notifications/notificationFactory')].exports = () => fournisseur;
  t.after(() => {
    require.cache[require.resolve('../../integrations/notifications/notificationFactory')].exports = notificationFactory;
    delete require.cache[require.resolve('./rapportPurge')];
    env.PURGE_RGPD_EMAIL_RAPPORT = undefined;
  });
  t.mock.method(console, 'log', () => {});
  t.mock.method(console, 'error', () => {});
  const { envoyerRapportPurge } = require('./rapportPurge');
  const donnees = { reel: false, entites: [{ code: 'accecit', abandonnees: { eligibles: 1, dossierIds: [55] } }], evenements: null };

  env.PURGE_RGPD_EMAIL_RAPPORT = undefined;
  assert.equal(await envoyerRapportPurge(donnees), false);
  assert.equal(envois.length, 0);

  env.PURGE_RGPD_EMAIL_RAPPORT = 'destinataire@example.com';
  assert.equal(await envoyerRapportPurge(donnees), true);
  assert.equal(envois[0][0], 'destinataire@example.com');
  assert.equal(envois[0][1], 'email');
  assert.match(envois[0][3].sujet, /simulation/);

  fournisseur.envoyer = async () => {
    throw new Error('Graph indisponible');
  };
  assert.equal(await envoyerRapportPurge(donnees), false);
});
