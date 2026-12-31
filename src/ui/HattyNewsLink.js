import { isOfficialDisclosure } from './Disclosure.js?v=27';

/** Hatty's News already resolves an exact source article URL (not merely a
 * similar title) within its feed and editions. It displays a shared-headline
 * fallback when the story is outside its current feed. No background requests
 * to Netlify are added; the user deliberately opens the existing News page. */
export function hattyNewsStoryUrl(incident, mode = 'world') {
  if (!incident || incident.legacyFilterReview || incident.verification?.status !== 'reported' ||
      incident.kind === 'ransomware_claim' || /^ransomware-live-/.test(incident.sourceId || incident.source?.id || '') || isOfficialDisclosure(incident)) return null;
  const title = String(incident.headline || incident.title || '').trim();
  if (!title || !['world','crypto'].includes(mode)) return null;
  try {
    const raw = incident.source?.url;
    if (typeof raw !== 'string' || raw.length > 1800) return null;
    const source = new URL(raw);
    if (!['https:','http:'].includes(source.protocol) || source.username || source.password ||
        (source.pathname === '/' && !source.search)) return null;
    const home = incident.source?.homepage;
    if (typeof home === 'string' && new URL(home).href === source.href) return null;
    const destination = new URL('https://hattynews.org/');
    destination.searchParams.set('mode',mode);
    destination.searchParams.set('q',title.slice(0,300));
    destination.searchParams.set('source',source.href);
    return destination.href;
  } catch { return null; }
}

export function renderHattyNewsLink(container, incident, related = []) {
  if (!container) return;
  container.replaceChildren();
  let candidate = incident;
  let url = hattyNewsStoryUrl(candidate);
  if (!url) {
    candidate = related.find(item => hattyNewsStoryUrl(item));
    url = hattyNewsStoryUrl(candidate);
  }
  if (!url) return;
  const section = document.createElement('section');
  section.className = 'hatty-news-link';
  const label = document.createElement('span');
  label.className = 'hatty-news-kicker'; label.textContent = 'HATTY NETWORK';
  const heading = document.createElement('h3');
  heading.textContent = 'Check Hatty’s News coverage';
  const note = document.createElement('p');
  note.textContent = candidate === incident
    ? 'Open the exact article if it is in Hatty’s News. Otherwise, News shows the shared headline and original publisher link.'
    : 'Check related publisher coverage in Hatty’s News. This link is not a confirmation that the story is in the current feed.';
  const actions = document.createElement('div');
  actions.className = 'hatty-news-actions';
  function addLink(href, text) {
    const a = document.createElement('a'); a.href=href; a.target='_blank'; a.rel='noopener noreferrer'; a.textContent=text; actions.append(a);
  }
  addLink(url,'World & Tech ↗');
  const title = String(candidate.headline || candidate.title || '');
  if (/\b(?:crypto(?:currency)?|bitcoin|ethereum|blockchain|stablecoin|defi|digital assets?)\b/i.test(title)) {
    const crypto = hattyNewsStoryUrl(candidate,'crypto');
    if (crypto) addLink(crypto,'Crypto ↗');
  }
  section.append(label,heading,note,actions);
  container.append(section);
}
