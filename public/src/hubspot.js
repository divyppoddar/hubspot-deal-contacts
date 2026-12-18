// Thin HubSpot client. Every call goes through the Worker proxy at `${base}/api/hubspot`.
// Only the calls this tool needs exist here. There is no delete anywhere.

const EMAIL_PROPS = [
  'hs_email_subject',
  'hs_email_from_email',
  'hs_email_to_email',
  'hs_email_cc_email',
  'hs_email_bcc_email',
  'hs_email_headers',
  'hs_timestamp',
];
const CONTACT_PROPS = ['email', 'firstname', 'lastname', 'hs_additional_emails'];

const chunk = (arr, n) => {
  const out = [];
  for (let i = 0; i < arr.length; i += n) out.push(arr.slice(i, i + n));
  return out;
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function createApi({ token, base = '', fetchImpl = fetch }) {
  async function call(method, path, body, attempt = 0) {
    const res = await fetchImpl(`${base}/api/hubspot${path}`, {
      method,
      headers: { 'content-type': 'application/json', 'x-hubspot-token': token },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    if ((res.status === 429 || res.status >= 500) && attempt < 4) {
      const wait = Number(res.headers.get('retry-after')) * 1000 || 800 * 2 ** attempt;
      await sleep(wait);
      return call(method, path, body, attempt + 1);
    }
    const text = await res.text();
    let json = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      /* not JSON */
    }
    if (!res.ok) {
      const err = new Error(json?.message || `HubSpot ${res.status}`);
      err.status = res.status;
      err.body = json;
      throw err;
    }
    return json;
  }

  async function assocIds(dealId, toType) {
    const ids = [];
    let after;
    do {
      const q = `?limit=500${after ? `&after=${after}` : ''}`;
      const j = await call('GET', `/crm/v4/objects/deals/${dealId}/associations/${toType}${q}`);
      for (const r of j.results) ids.push(String(r.toObjectId));
      after = j.paging?.next?.after;
    } while (after);
    return ids;
  }

  const toContact = (r) => ({
    id: String(r.id),
    email: (r.properties.email || '').toLowerCase(),
    firstname: r.properties.firstname || '',
    lastname: r.properties.lastname || '',
    additionalEmails: (r.properties.hs_additional_emails || '').split(';').map((s) => s.trim()).filter(Boolean),
  });

  return {
    async listDealPipelines() {
      const j = await call('GET', '/crm/v3/pipelines/deals');
      return j.results.map((p) => ({ id: p.id, label: p.label }));
    },

    async listOpenDeals(pipelineId) {
      const deals = [];
      let after;
      do {
        const j = await call('POST', '/crm/v3/objects/deals/search', {
          filterGroups: [
            {
              filters: [
                { propertyName: 'pipeline', operator: 'EQ', value: String(pipelineId) },
                { propertyName: 'hs_is_closed', operator: 'EQ', value: 'false' },
              ],
            },
          ],
          properties: ['dealname', 'dealstage'],
          limit: 100,
          after,
        });
        for (const d of j.results) deals.push({ id: String(d.id), name: d.properties.dealname || `Deal ${d.id}` });
        after = j.paging?.next?.after;
      } while (after);
      return deals;
    },

    // For deals picked by id or by segment. Returns the deals found; missing ids are simply absent.
    async getDealsByIds(ids) {
      const out = [];
      for (const part of chunk([...new Set(ids.map(String))], 100)) {
        const j = await call('POST', '/crm/v3/objects/deals/batch/read', {
          properties: ['dealname', 'hs_is_closed'],
          inputs: part.map((id) => ({ id })),
        });
        for (const d of j.results) {
          out.push({ id: String(d.id), name: d.properties.dealname || `Deal ${d.id}`, closed: d.properties.hs_is_closed === 'true' });
        }
      }
      return out;
    },

    // A segment (HubSpot "list"). Must be a deal list.
    async getListDealIds(listId) {
      const info = await call('GET', `/crm/v3/lists/${encodeURIComponent(listId)}`);
      const list = info.list || info;
      if (String(list.objectTypeId) !== '0-3') throw new Error(`List ${listId} is not a deal list.`);
      const ids = [];
      let after;
      do {
        const q = `?limit=250${after ? `&after=${after}` : ''}`;
        const j = await call('GET', `/crm/v3/lists/${encodeURIComponent(listId)}/memberships${q}`);
        for (const r of j.results) ids.push(String(r.recordId));
        after = j.paging?.next?.after;
      } while (after);
      return { name: list.name || `List ${listId}`, ids };
    },

    async getDealEmails(dealId) {
      const ids = await assocIds(dealId, 'emails');
      const emails = [];
      for (const part of chunk(ids, 100)) {
        const j = await call('POST', '/crm/v3/objects/emails/batch/read', {
          properties: EMAIL_PROPS,
          inputs: part.map((id) => ({ id })),
        });
        for (const r of j.results) {
          const p = r.properties;
          emails.push({
            id: String(r.id),
            subject: p.hs_email_subject,
            from: p.hs_email_from_email,
            to: p.hs_email_to_email,
            cc: p.hs_email_cc_email,
            bcc: p.hs_email_bcc_email,
            headers: p.hs_email_headers,
            timestamp: p.hs_timestamp,
          });
        }
      }
      return emails;
    },

    async getDealContacts(dealId) {
      const ids = await assocIds(dealId, 'contacts');
      const out = [];
      for (const part of chunk(ids, 100)) {
        const j = await call('POST', '/crm/v3/objects/contacts/batch/read', {
          properties: CONTACT_PROPS,
          inputs: part.map((id) => ({ id })),
        });
        out.push(...j.results.map(toContact));
      }
      return out;
    },

    // Returns Map<email, contact> for every address that already has a contact record.
    async findContactsByEmails(emails) {
      const found = new Map();
      for (const part of chunk([...new Set(emails.map((e) => e.toLowerCase()))], 50)) {
        const j = await call('POST', '/crm/v3/objects/contacts/search', {
          filterGroups: [{ filters: [{ propertyName: 'email', operator: 'IN', values: part }] }],
          properties: CONTACT_PROPS,
          limit: 100,
        });
        for (const r of j.results) {
          const c = toContact(r);
          found.set(c.email, c);
        }
      }
      return found;
    },

    async createContact({ email, firstname, lastname }) {
      const properties = { email };
      if (firstname) properties.firstname = firstname;
      if (lastname) properties.lastname = lastname;
      try {
        const j = await call('POST', '/crm/v3/objects/contacts', { properties });
        return String(j.id);
      } catch (err) {
        // Someone created it a moment ago. HubSpot says "Existing ID: 123".
        const m = err.status === 409 && /Existing ID:\s*(\d+)/.exec(err.message || '');
        if (m) return m[1];
        throw err;
      }
    },

    async associateContactToDeal(dealId, contactId) {
      await call('PUT', `/crm/v4/objects/deals/${dealId}/associations/default/contacts/${contactId}`);
    },
  };
}
