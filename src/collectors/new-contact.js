import { getContactSource } from "../contacts/index.js";

const norm = (s) => (s || "").toLowerCase().trim();
const digits = (s) => (s || "").replace(/\D/g, "");

// Stable identity for a contact: prefer email, then phone (digits only),
// then name. Used to tell a genuinely new contact from an edit to an old one.
function contactKey(c) {
  const email = (c.handles || []).find((h) => h.type === "email" && h.value);
  if (email) return `email:${norm(email.value)}`;
  const phone = (c.handles || []).find((h) => h.type === "phone" && digits(h.value));
  if (phone) return `phone:${digits(phone.value)}`;
  const n = norm(c.name);
  return n ? `name:${n}` : null;
}

const primaryHandle = (c) => (c.handles || [])[0]?.value || "";

// Detects contacts added to the device's address book. On the first ever scan
// it silently baselines the existing contacts (no events), so only additions
// made afterwards raise a `new_contact` event. Self-throttles to
// intervals.contactsSeconds.
export const newContactCollector = {
  name: "new-contact",

  async collect({ repo, config, log = console }) {
    const everyMs = (config.intervals.contactsSeconds ?? 3600) * 1000;
    const last = repo.getState("last_contacts_scan_at");
    if (last && Date.now() - new Date(last).getTime() < everyMs) return;

    const source = getContactSource(config);
    if (!source) return;

    const contacts = await source.read(log);
    if (!Array.isArray(contacts)) return; // could not read (permission/no file)

    const baselined = repo.getState("contacts_baselined") === "1";
    const seen = repo.getSeenContactKeys();
    let added = 0;

    for (const c of contacts) {
      const key = contactKey(c);
      if (!key || seen.has(key)) continue;
      seen.add(key);
      const handle = primaryHandle(c);
      repo.markContactSeen({ key, name: c.name, handle });
      if (baselined) {
        repo.addEvent("new_contact", { name: c.name, handle, handles: c.handles });
        added += 1;
        log.info(`[collect:new-contact] + ${c.name || handle}`);
      }
    }

    if (!baselined) {
      repo.setState("contacts_baselined", "1");
      log.info(`[collect:new-contact] baselined ${contacts.length} existing contacts (silent)`);
    } else if (added === 0) {
      log.info("[collect:new-contact] no new contacts");
    }
    repo.setState("last_contacts_scan_at", new Date().toISOString());
  },
};
