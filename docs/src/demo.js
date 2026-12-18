// Sample data so you can click through the whole tool without connecting HubSpot.
// Everything here is invented. "Apply" changes only this in-memory copy.

export const DEMO_SETTINGS = { internal: 'ourco.example', partners: 'partner.example', maxrec: 15 };

export function createDemoApi({ delay = 0 } = {}) {
  const wait = () => new Promise((r) => setTimeout(r, delay));

  const contacts = new Map(
    [
      ['100', 'ava.chen@northwind.example', 'Ava', 'Chen'],
      ['101', 'liam.ortiz@northwind.example', 'Liam', 'Ortiz'], // exists, not on the deal yet
      ['102', 'noor.haddad@contoso.example', 'Noor', 'Haddad'],
      ['103', 'sam.reyes@fabrikam.example', 'Sam', 'Reyes'],
    ].map(([id, email, firstname, lastname]) => [email, { id, email, firstname, lastname, additionalEmails: [] }])
  );
  const byId = (id) => [...contacts.values()].find((c) => c.id === id);

  const dealContacts = {
    100001: ['100'],
    100002: ['102'],
    100003: ['103'],
    100004: [],
  };

  const m = (id, subject, from, to, cc = '', extra = {}) => ({ id, subject, from, to, cc, timestamp: '2026-12-0' + (1 + (+id.slice(-1) % 8)) + 'T09:00:00Z', ...extra });
  const emails = {
    100001: [
      m('a1', 'Northwind: scope and pricing', 'ava.chen@northwind.example', 'rep@ourco.example', 'liam.ortiz@northwind.example;maya.patel@northwind.example'),
      m('a2', 'Re: Northwind: scope and pricing', 'rep@ourco.example', 'ava.chen@northwind.example', 'maya.patel@northwind.example;pat.partner@partner.example'),
      m('a3', 'Accepted: Northwind kickoff', 'tomas.berg@northwind.example', 'rep@ourco.example'),
      m('a4', 'Monthly investor update', 'rep@ourco.example', Array.from({ length: 20 }, (_, i) => `investor${i}@fund.example`).join(';')),
    ],
    100002: [
      m('b1', 'Contoso survey proposal', 'rep@ourco.example', 'noor.haddad@contoso.example', 'noor.haddad@contoso-group.example;omar.said@contoso.example'),
      m('b2', 'Re: Contoso survey proposal', 'omar.said@contoso.example', 'rep@ourco.example'),
    ],
    100003: [m('c1', 'Fabrikam POC next steps', 'sam.reyes@fabrikam.example', 'rep@ourco.example')],
    100004: [m('d1', 'Globex renewal', 'ivy.lund@globex.example', 'rep@ourco.example', 'noreply@billing.example')],
  };

  const deals = {
    100001: { id: '100001', name: 'Northwind Mining - Phase 1', closed: false },
    100002: { id: '100002', name: 'Contoso Quarry - Survey', closed: false },
    100003: { id: '100003', name: 'Fabrikam Rail - POC', closed: false },
    100004: { id: '100004', name: 'Globex Energy - Renewal', closed: true },
  };

  let nextId = 900;
  return {
    isDemo: true,
    async listDealPipelines() {
      return [{ id: 'demo', label: 'Sample pipeline' }];
    },
    async listOpenDeals() {
      await wait();
      return Object.values(deals).filter((d) => !d.closed);
    },
    async getDealsByIds(ids) {
      await wait();
      return ids.map((id) => deals[id]).filter(Boolean);
    },
    async getListDealIds(listId) {
      await wait();
      if (String(listId) !== '555') throw new Error(`List ${listId} was not found. In the sample, try 555.`);
      return { name: 'Sample: hot deals', ids: ['100001', '100004'] };
    },
    async getDealEmails(id) {
      await wait();
      return emails[id] || [];
    },
    async getDealContacts(id) {
      await wait();
      return (dealContacts[id] || []).map(byId);
    },
    async findContactsByEmails(list) {
      return new Map(list.filter((e) => contacts.has(e)).map((e) => [e, contacts.get(e)]));
    },
    async createContact({ email, firstname, lastname }) {
      await wait();
      const id = String(nextId++);
      contacts.set(email, { id, email, firstname: firstname || '', lastname: lastname || '', additionalEmails: [] });
      return id;
    },
    async associateContactToDeal(dealId, contactId) {
      await wait();
      (dealContacts[dealId] ||= []).push(String(contactId));
    },
  };
}
