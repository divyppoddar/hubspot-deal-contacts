import test from 'node:test';
import assert from 'node:assert/strict';
import { analyseEmails, decide, extractAddresses, guessNameFromAddress, ACTIONS } from '../public/src/logic.js';

const settings = { internalDomains: ['ourco.example'], partnerDomains: ['partner.example'], maxRecipients: 15 };
const mail = (o) => ({ id: String(Math.random()), subject: 'Proposal', timestamp: '2026-12-01T10:00:00Z', ...o });

test('extracts addresses from plain, semicolon and "Name <addr>" forms', () => {
  assert.deepEqual(extractAddresses('A@x.com;b@y.org'), ['a@x.com', 'b@y.org']);
  assert.deepEqual(extractAddresses('Jo Bloggs <Jo.Bloggs@X.com>, c@z.io'), ['jo.bloggs@x.com', 'c@z.io']);
  assert.deepEqual(extractAddresses(''), []);
});

test('guesses names only when the address has two parts', () => {
  assert.deepEqual(guessNameFromAddress('mary.jones@x.com'), { first: 'Mary', last: 'Jones', guessed: true });
  assert.equal(guessNameFromAddress('mjones@x.com').first, '');
});

test('sender, To and CC all count, any number of times', () => {
  const { people } = analyseEmails(
    [
      mail({ from: 'ann@client.example', to: 'sam@ourco.example', cc: 'bob@client.example' }),
      mail({ from: 'sam@ourco.example', to: 'ann@client.example', cc: 'cy@client.example;bob@client.example' }),
    ],
    settings
  );
  const by = Object.fromEntries(people.map((p) => [p.email, p]));
  assert.equal(by['ann@client.example'].wrote, 1);
  assert.equal(by['ann@client.example'].to, 1);
  assert.equal(by['bob@client.example'].cc, 2);
  assert.equal(by['cy@client.example'].cc, 1);
  assert.equal(by['sam@ourco.example'], undefined, 'own team is never listed');
});

test('ignores calendar replies, auto replies, system senders and broadcasts', () => {
  const many = Array.from({ length: 20 }, (_, i) => `inv${i}@fund.example`).join(';');
  const { people, stats } = analyseEmails(
    [
      mail({ subject: 'Accepted: Intro call', from: 'ann@client.example', to: 'sam@ourco.example' }),
      mail({ subject: 'Automatic reply: away', from: 'bob@client.example', to: 'sam@ourco.example' }),
      mail({ subject: 'Cancelado: Reunião', from: 'cy@client.example', to: 'sam@ourco.example' }),
      mail({ subject: 'Monthly update', from: 'sam@ourco.example', to: many }),
      mail({ subject: 'Hello', from: 'noreply@tool.example', to: 'dee@client.example' }),
    ],
    settings
  );
  assert.deepEqual(people.map((p) => p.email), ['dee@client.example']);
  assert.equal(stats.skippedCalendarOrAuto, 3);
  assert.equal(stats.skippedBroadcast, 1);
});

test('uses real names from email headers when HubSpot has them', () => {
  const headers = JSON.stringify({ from: { email: 'ann@client.example', firstName: 'Ann', lastName: "O'Neil" } });
  const { people } = analyseEmails([mail({ from: 'ann@client.example', to: 'sam@ourco.example', headers })], settings);
  assert.deepEqual([people[0].name.first, people[0].name.last, people[0].name.guessed], ['Ann', "O'Neil", false]);
});

test('decide: attach, create, already, partner, possible duplicate', () => {
  const { people } = analyseEmails(
    [
      mail({
        from: 'ann.lee@client.example',
        to: 'new.person@client.example;exists.one@client.example;pat.partner@partner.example;carl.mathew@alt.example;sam@ourco.example',
        cc: 'carl.mathew@client.example',
      }),
    ],
    settings
  );
  const dealContacts = [
    { id: '1', email: 'ann.lee@client.example', firstname: 'Ann', lastname: 'Lee' },
    { id: '2', email: 'carl.mathew@alt.example', firstname: 'Carl', lastname: 'Mathew' },
  ];
  const known = new Map([['exists.one@client.example', { id: '9' }]]);
  const rows = Object.fromEntries(decide(people, dealContacts, known, settings).map((r) => [r.email, r]));

  assert.equal(rows['ann.lee@client.example'].action, ACTIONS.ALREADY);
  assert.equal(rows['carl.mathew@alt.example'].action, ACTIONS.ALREADY);
  assert.equal(rows['carl.mathew@client.example'].action, ACTIONS.DUPLICATE, 'same name, other address');
  assert.equal(rows['carl.mathew@client.example'].safe, false);
  assert.equal(rows['exists.one@client.example'].action, ACTIONS.ATTACH);
  assert.equal(rows['exists.one@client.example'].contactId, '9');
  assert.equal(rows['new.person@client.example'].action, ACTIONS.CREATE);
  assert.equal(rows['new.person@client.example'].firstname, 'New');
  assert.equal(rows['pat.partner@partner.example'].action, ACTIONS.PARTNER);
  assert.equal(rows['pat.partner@partner.example'].safe, false);
});

test('a contact whose secondary address appears in the emails counts as already on the deal', () => {
  const { people } = analyseEmails([mail({ from: 'dan@old.example', to: 'sam@ourco.example' })], settings);
  const rows = decide(people, [{ id: '3', email: 'dan@new.example', firstname: 'Dan', lastname: 'X', additionalEmails: ['dan@old.example'] }], new Map(), settings);
  assert.equal(rows[0].action, ACTIONS.ALREADY);
});

import { parseDealIds } from '../public/src/logic.js';
test('deal ids can be typed, comma separated, or pasted as HubSpot links', () => {
  assert.deepEqual(parseDealIds('123456789, 987654321\n123456789'), ['123456789', '987654321']);
  assert.deepEqual(parseDealIds('https://app.hubspot.com/contacts/1/record/0-3/555666777?x=1 and 111222333'), ['555666777', '111222333']);
  assert.deepEqual(parseDealIds(''), []);
  assert.deepEqual(parseDealIds('12'), [], 'short numbers are not deal ids');
});
