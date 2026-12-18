# Deal contacts for HubSpot

Finds people who appear on a deal's emails but are not on the deal, and attaches them. If a person has no contact record yet, it creates one.

It runs in your browser. A small Cloudflare Worker relays the calls to HubSpot, because HubSpot's API does not accept calls straight from a web page. **You always see a dry run first. Nothing changes in HubSpot until you press Apply.**

## Who gets attached

You choose the deals in one of three ways: every open deal in a pipeline, specific deals (IDs or links, separated by commas), or a segment (a HubSpot list of deals, by its number). For each deal it reads the emails logged on that deal (all of them, no date limit).

A person is attached if they wrote an email, were in To, or were in CC, any number of times.

Skipped on purpose:
- Your own team (your company domains).
- Calendar replies and automatic replies ("Accepted", "Cancelled", "Automatic reply", "Out of office").
- System senders (no-reply, notifications, mailer-daemon).
- Emails sent to more than 15 people (newsletters, investor updates). You can change the number.
- Anyone already on the deal, including by a secondary email address.

Held back and unticked, for you to decide:
- **Partner staff**, from the partner domains you list.
- **Possible duplicates**: same name as a contact already on the deal, but a different address.

It never removes anyone from a deal and never deletes anything.

## Set up (about 10 minutes)

1. **Make a HubSpot private app.** Settings, Integrations, Private Apps, Create. Give it these scopes:
   - `crm.objects.deals.read`
   - `crm.objects.deals.write` (needed to attach a contact to a deal)
   - `crm.objects.contacts.read`
   - `crm.objects.contacts.write`
   - `crm.lists.read` (only for the segment option)
   - `sales-email-read` (to read emails on deals)

   Copy the token. You paste it into the page each time. It is not saved anywhere.

2. **Deploy the Worker.** You need a free Cloudflare account and Node installed.
   ```
   npm install
   npx wrangler login
   npx wrangler deploy
   ```
   Wrangler prints your relay address, like `https://hubspot-deal-contacts.<you>.workers.dev`. Put it in `RELAY_URL` at the top of `docs/app.js`, and put your GitHub Pages address (like `https://<you>.github.io`) in `ALLOWED_ORIGIN` in `wrangler.toml`. You can also connect the repo to Cloudflare in its dashboard instead of using the terminal, and it redeploys on every push.

3. **Publish the page.** In the repo, open Settings, Pages, choose "Deploy from a branch", branch `main`, folder `/docs`. Open `https://<you>.github.io/hubspot-deal-contacts/`, paste the token, press Connect, pick the pipeline, and run the dry run.

4. Review the list. Every person starts undecided. Press Accept or Reject on each person, or use "Accept all safe", "Reject all", or the per-deal buttons to do it in bulk. Press Apply. Only accepted people are processed.

**Want to look first?** Press "Try with sample data" on the page. It runs the whole flow on invented deals and touches nothing real.

Before you share the repo, edit the two lines at the top of `docs/app.js` (`PREFILL_INTERNAL`, `PREFILL_PARTNERS`) to your own domains, or just type them into the page.

## Safety

- The proxy only allows the 10 calls this tool needs. Every delete, every deal write and every other HubSpot endpoint is refused (see `worker/index.js`).
- The token travels in a header, never in a URL, and is never logged or stored.
- The relay only answers browsers that load the page from your GitHub Pages address. Anyone who calls it directly with their own token could still only do what the list above allows. To lock it down further, put the Worker behind Cloudflare Access.

## Develop

```
npm test        # 19 tests, no network needed
npm run dev     # run locally
```

Files:
- `docs/src/logic.js`: the rules. No network.
- `docs/src/engine.js`: dry run and apply.
- `docs/src/hubspot.js`: the HubSpot calls.
- `worker/index.js`: the proxy.
- `docs/index.html`, `docs/app.js`: the page.

## Known limits

- Tested against a fake HubSpot, not yet against a live account. Run it on a small pipeline first.
- Only emails that HubSpot has logged on the deal are read. People who only appear in calls or WhatsApp are not seen.
- Names for new contacts come from the email's headers when HubSpot has them, otherwise they are guessed from the address (`jane.doe@` becomes Jane Doe). The report marks guesses.
- Duplicate detection works on names, so it will not catch the same person under an unrelated address.
- Companies are not handled yet. HubSpot may attach a new contact to a company by its domain on its own, depending on your settings.
