const test = require('node:test');
const assert = require('node:assert/strict');

const db = require('../../db/knex');
const journalAudit = require('../audit/journalAudit');
const vivierRepository = require('./vivierRepository');
const vivierService = require('./vivierService');
const { NOTICE_RGPD_VERSION } = require('./noticeRgpd');

const ENTITE = { id: 1, code: 'accecit' };

// Base factice : `dossiers` renvoie le candidat du dossier (ou rien), `candidats` sert au verrou. Aucune connexion.
function mockerBase(t, { candidatId = 5, dernierChoix }) {
  const bd = (table) => {
    const requete = {
      where: () => requete,
      forUpdate: () => requete,
      first: async () => (table === 'dossiers' ? (candidatId ? { candidat_id: candidatId } : undefined) : { id: candidatId }),
    };
    return requete;
  };
  bd.transaction = async (fn) => fn(bd);
  t.mock.method(db, 'obtenirKnex', async () => bd);
  const choix = [dernierChoix];
  t.mock.method(vivierRepository, 'trouverDernierChoix', async () => choix[choix.length - 1]);
  const enregistrer = t.mock.method(vivierRepository, 'enregistrerChoix', async (_bd, ligne) => {
    choix.push({ ...ligne, accepte: ligne.accepte });
  });
  const audit = t.mock.method(journalAudit, 'enregistrerAction', async () => {});
  return { enregistrer, audit };
}

test('retrait : nouvelle ligne accepte = false, source retrait_candidat, collaborateur tracé ; l’accord initial n’est pas modifié', async (t) => {
  const { enregistrer, audit } = mockerBase(t, { dernierChoix: { accepte: true, source: 'formulaire_inscription' } });
  await vivierService.retirerAccord(ENTITE, '42', { utilisateurId: 9, adresseIp: '10.0.0.1' });
  assert.equal(enregistrer.mock.callCount(), 1);
  assert.deepEqual(enregistrer.mock.calls[0].arguments[1], {
    candidatId: 5,
    accepte: false,
    versionNotice: NOTICE_RGPD_VERSION,
    source: 'retrait_candidat',
    utilisateurId: 9,
  });
  assert.equal(audit.mock.callCount(), 1);
  assert.equal(audit.mock.calls[0].arguments[1].action, 'vivier_retrait');
  assert.equal(audit.mock.calls[0].arguments[1].cibleId, 5);
});

test('retrait refusé si le candidat n’est pas dans le vivier (aucun choix, refus ou retrait déjà fait) : rien n’est écrit', async (t) => {
  for (const dernierChoix of [undefined, { accepte: false }]) {
    await t.test(String(dernierChoix?.accepte), async (st) => {
      const { enregistrer, audit } = mockerBase(st, { dernierChoix });
      await assert.rejects(() => vivierService.retirerAccord(ENTITE, 42, { utilisateurId: 9 }), vivierService.ErreurPasDansLeVivier);
      assert.equal(enregistrer.mock.callCount(), 0);
      assert.equal(audit.mock.callCount(), 0);
    });
  }
});

test('dossier inconnu, d’une autre entité ou identifiant non numérique : introuvable', async (t) => {
  mockerBase(t, { candidatId: null, dernierChoix: { accepte: true } });
  for (const dossierId of [999, 'abc']) {
    await assert.rejects(() => vivierService.retirerAccord(ENTITE, dossierId, { utilisateurId: 9 }), vivierService.ErreurDossierIntrouvable);
    await assert.rejects(() => vivierService.obtenirChoixVivier(ENTITE, dossierId), vivierService.ErreurDossierIntrouvable);
  }
});

test('le dernier enregistrement fait foi : choix lu par obtenirChoixVivier, null sans aucun choix', async (t) => {
  mockerBase(t, { dernierChoix: undefined });
  assert.equal(await vivierService.obtenirChoixVivier(ENTITE, 42), null);
});

test('SQL du dernier choix : tri horodatage puis id décroissants, une seule ligne', () => {
  const bd = require('knex')({ client: 'pg' });
  const sql = vivierRepository.trouverDernierChoix(bd, 5).toSQL().sql;
  assert.match(sql, /order by "consentements_vivier"\."horodatage" desc, "consentements_vivier"\."id" desc limit \?/);
  // Jamais d'horodatage fourni à l'insertion : la base le fixe (DEFAULT now()).
  const insertion = vivierRepository.enregistrerChoix(bd, { candidatId: 5, accepte: true, versionNotice: 'v', source: 'formulaire_inscription' }).toSQL().sql;
  assert.doesNotMatch(insertion, /horodatage/);
});
