import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileP = promisify(execFile);

// Reads the macOS Contacts app via JXA (osascript). This is the OS address
// book — the user's own system contacts — not any messaging app's store.
// First run triggers a TCC "control Contacts" prompt; grant it, or read() -> null.
const JXA = `
const C = Application('Contacts');
const out = C.people().map(p => {
  let name = ''; try { name = p.name() || ''; } catch (e) {}
  let phones = []; try { phones = p.phones().map(x => ({ type: 'phone', value: x.value() })); } catch (e) {}
  let emails = []; try { emails = p.emails().map(x => ({ type: 'email', value: x.value() })); } catch (e) {}
  return { name, handles: phones.concat(emails) };
});
JSON.stringify(out);
`;

export const macosContactSource = {
  async read(log = console) {
    try {
      const { stdout } = await execFileP("osascript", ["-l", "JavaScript", "-e", JXA], {
        timeout: 20000,
        maxBuffer: 8 * 1024 * 1024,
      });
      return JSON.parse(stdout.trim() || "[]");
    } catch (err) {
      // Permission denied / Contacts unavailable — signal "no read", not "empty".
      log?.error?.(`[contacts:macos] ${err.message}`);
      return null;
    }
  },
};
