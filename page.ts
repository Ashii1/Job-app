import type { Page } from 'playwright';
export async function observe(page: Page) {
  const elements: any[] = [], texts: string[] = [];
  const frames = page.frames();
  for (let f = 0; f < frames.length; f++) {
    try {
      const out = await frames[f].evaluate((f) => {
        const found: any[] = [];
        document.querySelectorAll<any>('a[href],button,input,textarea,select,[role=button],[role=radio],[role=checkbox],[role=combobox],[role=option]').forEach((e, i) => {
          const r = e.getBoundingClientRect();
          if (e.type !== 'file' && (!r.width || !r.height)) return;
          if (e.type === 'password' || e.type === 'hidden') return;
          const id = `${f}-${i}`;
          e.setAttribute('data-agent', id);
          const group = e.closest('fieldset')?.querySelector('legend')?.innerText;
          const label = [group, e.labels?.[0]?.innerText, e.getAttribute('aria-label'), e.placeholder, e.innerText, e.name]
            .filter(Boolean).join(' | ').slice(0, 300);
          found.push({ id, tag: e.tagName.toLowerCase(), type: e.type, label,
            value: e.type === 'checkbox' || e.type === 'radio' ? String(e.checked) : String(e.value ?? '').slice(0, 200),
            options: e.tagName === 'SELECT' ? [...e.options].map((o: any) => o.text) : undefined,
            required: !!e.required || e.getAttribute('aria-required') === 'true' });
        });
        return { found, text: document.body?.innerText.slice(0, 6000) ?? '' };
      }, f);
      elements.push(...out.found); texts.push(out.text);
    } catch { /* frame navigated or detached */ }
  }
  return { url: page.url(), text: texts.join('\n').slice(0, 9000), elements: elements.slice(0, 250) };
}
export const locate = (page: Page, id: string) =>
  page.frames()[Number(id.split('-')[0])].locator(`[data-agent="${id}"]`).first();
