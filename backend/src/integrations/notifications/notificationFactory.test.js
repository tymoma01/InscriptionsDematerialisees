const test = require('node:test');
const assert = require('node:assert/strict');

const graphMailProvider = require('./graphMailProvider');
const notificationFactory = require('./notificationFactory');

test('les notifications candidats passent par graphMailProvider', () => {
  assert.equal(notificationFactory(), graphMailProvider);
});

test("graphMailProvider refuse le canal 'sms', qui n'existe plus", async () => {
  await assert.rejects(() => notificationFactory().envoyer('0600000000', 'sms', 'Contenu'), /ne gère que le canal 'email'/);
});
