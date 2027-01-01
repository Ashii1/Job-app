const API = `https://api.telegram.org/bot${process.env.TELEGRAM_TOKEN}`;
const OWNER = String(process.env.TELEGRAM_CHAT_ID);
let waiting: ((t: string) => void) | null = null;
export async function say(text: string) {
  await fetch(`${API}/sendMessage`, { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ chat_id: OWNER, text: text.slice(0, 4000) }) }).catch(console.error);
}
/** Ask the owner; '' means no reply in 30 minutes. */
export async function ask(q: string): Promise<string> {
  await say(q);
  return new Promise(resolve => {
    const t = setTimeout(() => { waiting = null; resolve(''); }, 30 * 60_000);
    waiting = a => { clearTimeout(t); waiting = null; resolve(a); };
  });
}
export async function listen(onCommand: (t: string) => void) {
  let offset = 0;
  for (;;) {
    try {
      const r: any = await (await fetch(`${API}/getUpdates?timeout=50&offset=${offset}`)).json();
      for (const u of r.result ?? []) {
        offset = u.update_id + 1;
        const m = u.message;
        if (!m?.text || String(m.chat.id) !== OWNER) continue;
        if (waiting && !m.text.startsWith('/')) waiting(m.text); else onCommand(m.text);
      }
    } catch { await new Promise(r => setTimeout(r, 5000)); }
  }
}
