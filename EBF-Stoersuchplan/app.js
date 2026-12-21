/* Störsuchplan Eisenbahnbetriebsfeld Gotha
   Alle sehen die Inhalte nur lesend. Fachlehrer melden sich unter ?lehrer mit Name und Passwort an,
   ändern Texte und Zahlen direkt in der App und speichern sie in der Datenbank (Supabase, nur über fetch).
   Wer schreiben darf, entscheidet die Datenbank, nicht diese Datei. daten.json ist der Rückfall,
   falls die Datenbank nicht erreichbar ist, und wird wöchentlich automatisch aus der Datenbank aktualisiert. */
'use strict';

const DB_URL = 'https://ymvaflkoxboiyrnvyzay.supabase.co';
const DB_KEY = 'sb_publishable_UtChmfMBKdFxsqiLmcNq-Q_M-mEuWLz'; // öffentlicher Schlüssel, darf hier stehen: mit ihm kann man nur lesen
const ENTWURF_KEY = 'ebf-entwurf-lehrer';
const SITZUNG_KEY = 'ebf-sitzung';
const DBCACHE_KEY = 'ebf-db-stand';
const BETRIEBSART_KEY = 'ebf-betriebsart';
const ELEMENTTYPEN = ['Gleisabschnitt', 'Weiche', 'Signal', 'Gleissperre', 'Bahnübergang', 'Streckenblock', 'Stelltisch / Stellwerk', 'Stromversorgung', 'Sonstiges'];
const REITER_ALLE = [
  { id: 'raum', name: 'Raum & Stellwerk' },
  { id: 'unterlagen', name: 'Datenblätter & Pläne' },
  { id: 'stoersuche', name: 'Störsuche' },
  { id: 'bearbeiten', name: 'Bearbeiten' }
];
const reiterListe = () => REITER_ALLE.filter((r) => r.id !== 'bearbeiten' || sitzung); // „Bearbeiten“ gibt es nur nach der Anmeldung

let basis = null;        // gespeicherter Stand (Datenbank, sonst Zwischenspeicher, sonst daten.json)
let daten = null;        // was angezeigt wird (Entwurf des Lehrers oder Basis)
let entwurf = null;      // { gespeichert, daten } oder null, nur bei angemeldeten Lehrern
let sitzung = null;      // { at, rt, exp, uid, name, rolle } nur bei angemeldeten Lehrern
let dbStand = null;      // { version, geaendert, von } des geladenen Stands
let datei = null;        // Inhalt der mitgelieferten daten.json
let dbLeer = false;      // Datenbank erreichbar, aber noch ohne Inhalt
const zustand = { seite: null, raum: null, reiter: 'raum', bst: null, typ: '', element: '', stoerung: '', suche: '' };
const offen = new Set(); // geöffnete Abschnitte im Bearbeiten-Reiter

/* ---------- Hilfen ---------- */
function h(tag, attrs, ...kinder) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === null || v === undefined || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'class') el.className = v;
    else if (k === 'value' || k === 'checked' || k === 'selected') el[k] = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const kind of kinder.flat(Infinity)) {
    if (kind === null || kind === undefined || kind === false) continue;
    el.append(kind instanceof Node ? kind : document.createTextNode(String(kind)));
  }
  return el;
}
const $ = (sel) => document.querySelector(sel);
const klon = (o) => JSON.parse(JSON.stringify(o));
const neueId = (p) => p + '-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
const heute = () => new Date().toISOString().slice(0, 10);
const datumDe = (iso) => { const d = new Date(iso); return isNaN(d) ? iso : d.toLocaleString('de-DE', { dateStyle: 'short', timeStyle: 'short' }); };

const bstById = (id) => daten.betriebsstellen.find((b) => b.id === id);
const raumById = (id) => daten.raeume.find((r) => r.id === id);
const raumVonBst = (bstId) => daten.raeume.find((r) => r.betriebsstellen.includes(bstId));
const elementById = (id) => daten.elemente.find((e) => e.id === id);
const klappeByNr = (nr) => daten.klappen.find((k) => k.nr === nr);

function leer(text, mitLink) {
  return h('p', { class: 'leer' }, text, mitLink && sitzung ? [' ', h('a', { href: '#', onclick: (e) => { e.preventDefault(); wechsleReiter('bearbeiten'); } }, 'Jetzt eintragen')] : null);
}

/* ---------- Betriebsart ---------- */
function ladeBetriebsart() {
  const std = {};
  for (const g of daten.betriebsarten) std[g.id] = g.optionen[0].id;
  try { return Object.assign(std, JSON.parse(localStorage.getItem(BETRIEBSART_KEY)) || {}); } catch { return std; }
}
let betriebsart = {};

/* ---------- Datenbank und Anmeldung (Supabase) ---------- */
/* Anmelden geht mit Name und Passwort. Aus dem Namen wird eine feste Adresse gebildet (wie in der Datenbankfunktion lehrer_email). */
const emailAus = (name) => name.toLowerCase().replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue').replace(/ß/g, 'ss')
  .replace(/[^a-z0-9]+/g, '.').replace(/^\.+|\.+$/g, '') + '@ebf-gotha.example';
const zeitgrenze = () => (typeof AbortSignal !== 'undefined' && AbortSignal.timeout ? AbortSignal.timeout(8000) : undefined);

async function dbFetch(pfad, opt, mitToken) {
  const kopf = { apikey: DB_KEY, 'Content-Type': 'application/json' };
  if (mitToken) { await sitzungFrisch(); kopf.Authorization = 'Bearer ' + sitzung.at; }
  const r = await fetch(DB_URL + pfad, Object.assign({ signal: zeitgrenze() }, opt, { headers: Object.assign(kopf, (opt && opt.headers) || {}) }));
  const text = await r.text();
  let inhalt = null;
  try { inhalt = text ? JSON.parse(text) : null; } catch { inhalt = text; }
  if (!r.ok) {
    const f = new Error((inhalt && (inhalt.message || inhalt.msg || inhalt.error_description)) || 'HTTP ' + r.status);
    f.status = r.status;
    throw f;
  }
  return inhalt;
}
function ladeSitzung() { try { sitzung = JSON.parse(localStorage.getItem(SITZUNG_KEY)); } catch { sitzung = null; } if (sitzung && !sitzung.at) sitzung = null; }
function speichereSitzung() { try { localStorage.setItem(SITZUNG_KEY, JSON.stringify(sitzung)); } catch { /* Browser erlaubt keinen Speicher */ } }
async function sitzungFrisch() {
  if (!sitzung) throw new Error('Nicht angemeldet.');
  if (Date.now() / 1000 < sitzung.exp - 90) return;
  const r = await fetch(DB_URL + '/auth/v1/token?grant_type=refresh_token', { method: 'POST', signal: zeitgrenze(), headers: { apikey: DB_KEY, 'Content-Type': 'application/json' }, body: JSON.stringify({ refresh_token: sitzung.rt }) });
  if (!r.ok) { abmelden(); throw new Error('Die Anmeldung ist abgelaufen. Bitte melde dich neu an (?lehrer).'); }
  const j = await r.json();
  sitzung.at = j.access_token; sitzung.rt = j.refresh_token; sitzung.exp = Math.floor(Date.now() / 1000) + j.expires_in;
  speichereSitzung();
}
async function anmelden(name, passwort) {
  let r;
  try {
    r = await fetch(DB_URL + '/auth/v1/token?grant_type=password', { method: 'POST', signal: zeitgrenze(), headers: { apikey: DB_KEY, 'Content-Type': 'application/json' }, body: JSON.stringify({ email: emailAus(name), password: passwort }) });
  } catch { throw new Error('Keine Verbindung zur Datenbank. Prüfe das Netz und versuche es erneut.'); }
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(r.status === 400 ? 'Name oder Passwort stimmt nicht.' : 'Anmeldung nicht möglich (' + (j.msg || 'HTTP ' + r.status) + ').');
  sitzung = { at: j.access_token, rt: j.refresh_token, exp: Math.floor(Date.now() / 1000) + j.expires_in, uid: j.user.id, name, rolle: 'fachlehrer' };
  const z = await dbFetch('/rest/v1/lehrer?select=name,rolle&user_id=eq.' + sitzung.uid, null, true);
  if (!z || !z.length) { sitzung = null; throw new Error('Dieses Konto ist kein Lehrerkonto.'); }
  sitzung.name = z[0].name; sitzung.rolle = z[0].rolle;
  speichereSitzung();
}
function abmelden() { sitzung = null; try { localStorage.removeItem(SITZUNG_KEY); } catch { /* egal */ } }
const istAdmin = () => !!sitzung && sitzung.rolle === 'admin';

async function ladeDb() {
  const z = await dbFetch('/rest/v1/inhalt?id=eq.1&select=daten,version,geaendert,geaendert_von', null, false);
  if (!z || !z.length || !z[0].daten || !Array.isArray(z[0].daten.raeume)) return null;
  const stand = { daten: z[0].daten, stand: { version: z[0].version, geaendert: z[0].geaendert, von: z[0].geaendert_von } };
  try { localStorage.setItem(DBCACHE_KEY, JSON.stringify(stand)); } catch { /* zu groß: dann ohne Zwischenspeicher */ }
  return stand;
}
function leseDbCache() {
  try { const c = JSON.parse(localStorage.getItem(DBCACHE_KEY)); return c && c.daten && Array.isArray(c.daten.raeume) ? c : null; } catch { return null; }
}
function uebernimmDb(q) {
  basis = q.daten; dbStand = q.stand; dbLeer = false;
  entwurf = null;
  try { localStorage.removeItem(ENTWURF_KEY); } catch { /* egal */ }
  daten = klon(basis); ergaenze(daten, basis);
}

/* ---------- URL ---------- */
function leseUrl() {
  const p = new URLSearchParams(location.search);
  zustand.raum = p.get('raum');
  const r = p.get('reiter');
  zustand.reiter = reiterListe().some((x) => x.id === r) ? r : 'raum';
  zustand.bst = p.get('bst');
  zustand.typ = p.get('art') || '';
  zustand.element = p.get('el') || '';
  zustand.stoerung = p.get('fall') || '';
  zustand.seite = ['bildfahrplan', 'betriebsfeld'].includes(p.get('seite')) ? p.get('seite') : null;
  if (p.has('lehrer')) { if (sitzung) zustand.reiter = 'bearbeiten'; else zustand.seite = 'anmeldung'; }
}
/* Jeder Wechsel von Raum, Reiter, Unterseite oder Störsuch-Schritt bekommt einen eigenen Eintrag im Verlauf.
   So führt die Zurück-Taste des Handys zum vorigen Stand statt aus der App heraus. */
let urlErsetzen = true; // beim Start und nach einem Rücksprung wird der Eintrag ersetzt statt neu angelegt
function schreibeUrl() {
  const p = new URLSearchParams();
  if (zustand.seite === 'anmeldung') p.set('lehrer', '1');
  else if (zustand.seite) p.set('seite', zustand.seite);
  if (zustand.raum) p.set('raum', zustand.raum);
  if (zustand.reiter !== 'raum') p.set('reiter', zustand.reiter);
  if (zustand.reiter === 'stoersuche' && !zustand.seite) {
    if (zustand.bst) p.set('bst', zustand.bst);
    if (zustand.typ) p.set('art', zustand.typ);
    if (zustand.element) p.set('el', zustand.element);
    if (zustand.stoerung) p.set('fall', zustand.stoerung);
  }
  const q = p.toString() ? '?' + p.toString() : '';
  const ersetzen = urlErsetzen;
  urlErsetzen = false;
  if (q === location.search) return;
  if (ersetzen) { history.replaceState(history.state, '', q || location.pathname); return; }
  history.replaceState(Object.assign({}, history.state, { y: window.scrollY }), '');
  history.pushState({}, '', q || location.pathname);
}
window.addEventListener('popstate', (e) => {
  if (ueberlagerung) { const u = ueberlagerung; ueberlagerung = null; u.schliesse(); if (u.danach) u.danach(); return; }
  if (!daten || location.search === letzteSuche) return; // nur der Sprung zu einem Anker auf derselben Seite
  urlErsetzen = true;
  leseUrl();
  if (zustand.raum && raumById(zustand.raum) && !zustand.bst) zustand.bst = raumById(zustand.raum).betriebsstellen[0];
  render();
  window.scrollTo(0, (e.state && e.state.y) || 0);
});
let letzteSuche = null;

/* Überlagerungen (Plan-Betrachter, Suche) haben einen eigenen Verlaufseintrag: die Zurück-Taste schließt sie. */
let ueberlagerung = null; // { schliesse, danach }
function oeffneUeberlagerung(schliesse) {
  ueberlagerung = { schliesse, danach: null };
  history.replaceState(Object.assign({}, history.state, { y: window.scrollY }), '');
  history.pushState({ ov: 1 }, '', location.href);
}
/* Schließt die Überlagerung über die Zurück-Funktion. danach() läuft erst, wenn der Verlauf wieder stimmt. */
function schliesseUeberlagerung(danach) {
  if (!ueberlagerung) { if (danach) danach(); return; }
  ueberlagerung.danach = danach || null;
  history.back();
}

/* ---------- Laden ---------- */
async function start() {
  ladeSitzung();
  leseUrl();
  try { entwurf = sitzung ? JSON.parse(localStorage.getItem(ENTWURF_KEY)) : null; } catch { entwurf = null; }
  let dateiFehler = null;
  try {
    const antwort = await fetch('daten.json', { cache: 'no-store' });
    if (!antwort.ok) throw new Error('HTTP ' + antwort.status);
    datei = await antwort.json();
  } catch (fehler) { dateiFehler = fehler; }
  /* Vorrang hat die Datenbank. Ist sie nicht erreichbar, gilt der zuletzt gesehene Stand, zuletzt die mitgelieferte Datei. */
  let quelle = null; let dbErreichbar = true;
  try { quelle = await ladeDb(); } catch { dbErreichbar = false; }
  if (!quelle && !dbErreichbar) quelle = leseDbCache();
  dbLeer = dbErreichbar && !quelle;
  basis = quelle ? quelle.daten : datei;
  dbStand = quelle ? quelle.stand : null;
  if (!basis && entwurf) basis = klon(entwurf.daten);
  if (!basis) {
    $('#inhalt').replaceChildren(h('div', { class: 'leer' },
      h('p', {}, 'Die Daten konnten nicht geladen werden' + (dateiFehler ? ' (' + dateiFehler.message + ')' : '') + '.'),
      h('p', {}, 'Prüfe die Verbindung und lade die Seite neu. Lokal geöffnet (file://) funktioniert die App nicht, sie braucht einen Webserver wie GitHub Pages.')));
    return;
  }
  if (datei && basis !== datei) ergaenze(basis, datei); // ältere Datenbankstände: Fehlendes aus der Datei nachtragen
  daten = entwurf ? klon(entwurf.daten) : klon(basis);
  ergaenze(daten, basis);
  betriebsart = ladeBetriebsart();
  if (zustand.raum && raumById(zustand.raum) && !zustand.bst) zustand.bst = raumById(zustand.raum).betriebsstellen[0];
  if ('scrollRestoration' in history) history.scrollRestoration = 'manual';
  baueKopf();
  render();
  starteKomfort();
  window.addEventListener('online', renderHinweise);
  window.addEventListener('offline', renderHinweise);
  if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js').catch(() => {});
}

/* ---------- Kopf, Reiter, Hinweise ---------- */
function baueKopf() {
  const wahl = $('#raumwahl');
  wahl.replaceChildren(
    h('option', { value: '' }, 'Übersicht'),
    ...daten.raeume.map((r) => h('option', { value: r.id }, r.name + ': ' + r.betriebsstellen.map((b) => bstById(b)?.kuerzel || b).join(', ')))
  );
  wahl.value = raumById(zustand.raum) ? zustand.raum : '';
  wahl.onchange = () => {
    zustand.seite = null;
    zustand.raum = wahl.value || null;
    zustand.bst = zustand.raum ? raumById(zustand.raum).betriebsstellen[0] : null;
    zustand.typ = zustand.element = zustand.stoerung = '';
    render();
  };
  const nav = $('#reiter');
  nav.replaceChildren(...reiterListe().map((r) => h('button', {
    type: 'button', id: 'tab-' + r.id,
    onclick: () => wechsleReiter(r.id)
  }, r.name)), ...(sitzung ? [] : [h('button', {
    type: 'button', id: 'tab-anmeldung', class: 'reiter-konto',
    onclick: () => { zustand.seite = 'anmeldung'; render(); window.scrollTo(0, 0); }
  }, 'Lehrer-Anmeldung')]));
}
function wechsleReiter(id) {
  zustand.seite = null;
  zustand.reiter = id;
  render();
  $('#inhalt').focus({ preventScroll: true });
  window.scrollTo(0, 0);
}

function renderHinweise() {
  const box = $('#hinweise');
  box.replaceChildren();
  if (sitzung && entwurf) {
    box.append(h('div', { class: 'leiste-entwurf' }, h('div', { class: 'leiste' },
      h('span', {}, h('strong', {}, 'Nicht gespeichert'), ', zuletzt geändert ' + datumDe(entwurf.gespeichert) + '. Andere sehen die Änderungen erst nach dem Speichern.'),
      h('button', { class: 'knopf knopf-haupt', type: 'button', 'data-speichern': true, onclick: speichern }, 'Speichern')
    )));
  }
  if (sitzung && neuerStand && dbStand && neuerStand.version > dbStand.version) {
    const wer = 'Version ' + neuerStand.version + (neuerStand.geaendert_von ? ' von ' + neuerStand.geaendert_von : '') + ', ' + datumDe(neuerStand.geaendert);
    box.append(h('div', { class: 'leiste-neu' }, h('div', { class: 'leiste' }, entwurf
      ? h('span', {}, h('strong', {}, 'Inzwischen neuer Stand gespeichert'), ' (' + wer + '). Beim Speichern werden deine Änderungen darauf übertragen, nichts geht verloren.')
      : [h('span', {}, h('strong', {}, 'Neuer Stand verfügbar'), ' (' + wer + ').'),
        h('button', { class: 'knopf', type: 'button', onclick: () => pruefeNeuenStand(true, true) }, 'Neu laden')])));
  }
  if (!navigator.onLine) {
    box.append(h('div', { class: 'leiste-offline' }, h('div', { class: 'leiste' }, 'Offline: Du siehst den zuletzt geladenen Stand.')));
  }
}

function render() {
  schliesseAbk();
  for (const r of reiterListe()) { const b = $('#tab-' + r.id); if (!b) continue; if (zustand.seite === 'betriebsfeld' ? r.id === 'raum' : !zustand.seite && r.id === zustand.reiter) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current'); }
  const kontoTab = $('#tab-anmeldung');
  if (kontoTab) { if (zustand.seite === 'anmeldung') kontoTab.setAttribute('aria-current', 'page'); else kontoTab.removeAttribute('aria-current'); }
  $('#raumwahl').value = raumById(zustand.raum) ? zustand.raum : '';
  renderHinweise();
  const ziel = $('#inhalt');
  const inhalt = zustand.seite === 'anmeldung' ? seiteAnmeldung() : zustand.seite === 'bildfahrplan' ? seiteGesamt() : zustand.seite === 'betriebsfeld' ? seiteBetriebsfeld() : { raum: seiteRaum, unterlagen: seiteUnterlagen, stoersuche: seiteStoersuche, bearbeiten: seiteBearbeiten }[zustand.reiter]();
  ziel.replaceChildren(inhalt);
  schreibeUrl(); // erst jetzt: die Störsuche ergänzt beim Aufbau eindeutige Schritte selbst
  letzteSuche = location.search;
  markiereAbk(ziel);
  pruefeWach();
  $('#fuss').replaceChildren(...[
    h('span', {}, 'Datenstand ' + (daten.meta.stand || 'unbekannt') + (dbStand ? ', Version ' + dbStand.version : '') + (sitzung && entwurf ? ' (mit nicht gespeicherten Änderungen)' : '')),
    sitzung ? h('span', {}, 'Angemeldet: ' + sitzung.name + (istAdmin() ? ' (Admin)' : '')) : null,
    sitzung ? h('button', { class: 'knopf', type: 'button', onclick: () => { if (entwurf && !confirm('Es gibt nicht gespeicherte Änderungen. Trotzdem abmelden? Sie bleiben auf diesem Gerät erhalten, bis du dich wieder anmeldest.')) return; abmelden(); entwurf = null; daten = klon(basis); ergaenze(daten, basis); zustand.reiter = 'raum'; baueKopf(); render(); } }, 'Abmelden') : null,
    sitzung ? null : h('button', { class: 'knopf', type: 'button', onclick: () => { zustand.seite = 'anmeldung'; render(); window.scrollTo(0, 0); } }, 'Lehrer-Anmeldung'),
    h('a', { class: 'knopf', href: 'qr.html' }, 'QR-Codes drucken')
  ].filter(Boolean));
  document.title = (raumById(zustand.raum) ? raumById(zustand.raum).name + ' – ' : '') + 'Störsuchplan EBF Gotha';
}

/* ---------- Reiter 1: Raum & Stellwerk ---------- */
function raumGitter(ohne) {
  return h('ul', { class: 'raumgitter' }, daten.raeume.filter((r) => r.id !== ohne).map((r) =>
    h('li', {}, h('a', { href: '?raum=' + encodeURIComponent(r.id), onclick: (e) => { e.preventDefault(); geheZuRaum(r.id); } },
      h('strong', {}, r.name),
      h('span', {}, r.betriebsstellen.map((b) => bstById(b)?.name || b).join(', '))))));
}
function geheZuRaum(id) {
  zustand.seite = null;
  zustand.raum = id;
  zustand.bst = raumById(id).betriebsstellen[0];
  zustand.typ = zustand.element = zustand.stoerung = '';
  zustand.reiter = 'raum';
  render();
  window.scrollTo(0, 0);
}

function anlageAbschnitt(eingeklappt) {
  const a = daten.anlage;
  const koerper = [
    a.historie.map((t) => h('p', { class: 'text' }, t)),
    h('div', { class: 'tab-wrap' }, h('table', { class: 'datenblatt' }, h('tbody', {}, a.kennzahlen.map((k) => h('tr', {}, h('th', { scope: 'row' }, k.feld), h('td', {}, k.wert)))))),
    h('p', { class: 'leise klein text' }, 'Grundlage: ' + a.quellen.join('; ') + '.'),
    a.betriebsfeld ? h('div', { class: 'knopfreihe' }, h('button', { class: 'knopf knopf-haupt', type: 'button', onclick: zeigeBetriebsfeld }, 'Geschichte, Finanzierung und Funktionsweise')) : null
  ];
  if (eingeklappt) return h('details', { class: 'abschnitt' }, h('summary', {}, h('h2', { style: 'display:inline' }, 'Über das Betriebsfeld')), koerper);
  return h('section', { class: 'abschnitt' }, h('h2', {}, 'Geschichte des Betriebsfeldes'), koerper);
}

function seiteRaum() {
  const raum = raumById(zustand.raum);
  if (!raum) {
    return h('div', {},
      zustand.raum ? h('p', { class: 'leer' }, 'Einen Raum „' + zustand.raum + '“ gibt es im Betriebsfeld nicht. Wähle deinen Raum aus der Liste.') : null,
      h('div', { class: 'tafel' },
        h('div', { class: 'tafel-kopf' }, h('h1', {}, daten.anlage.name)),
        h('p', { style: 'margin:.6rem 0 0;max-width:40rem' }, daten.anlage.kurz),
        h('p', { class: 'tafel-zusatz', style: 'margin:.6rem 0 0' }, 'In jedem Raum hängt ein QR-Code. Scanne ihn, dann öffnet sich der Plan für genau diesen Raum.'),
        daten.anlage.betriebsfeld ? h('div', { class: 'knopfreihe' }, h('button', { class: 'knopf knopf-haupt', type: 'button', onclick: zeigeBetriebsfeld }, 'Geschichte und Funktionsweise lesen')) : null),
      h('section', { class: 'abschnitt' }, h('h2', {}, 'Räume'), raumGitter()),
      uebersichtsplanAbschnitt(),
      h('section', { class: 'abschnitt' }, h('h2', {}, 'Bildfahrplan'),
        h('p', { class: 'text' }, 'Zeit und Weg in einem Diagramm, für alle Betriebsstellen eines Rings. Grundlage sind die Übungsfahrpläne und der Mittellastfahrplan.'),
        h('div', { class: 'knopfreihe' }, h('button', { class: 'knopf knopf-haupt', type: 'button', onclick: zeigeGesamt }, 'Bildfahrplan Gesamtstrecke'))),
      anlageAbschnitt(false));
  }

  const bsts = raum.betriebsstellen.map(bstById).filter(Boolean);
  const klappen = daten.klappen.filter((k) => k.raum === raum.id);
  return h('div', {},
    h('div', { class: 'tafel' },
      h('div', { class: 'tafel-kopf' },
        h('h1', { class: 'tafel-raum' }, raum.name),
        raum.hinweis ? h('span', { class: 'tafel-zusatz' }, raum.hinweis) : null),
      h('div', { class: 'gleisbild', 'aria-label': 'Betriebsstellen in diesem Raum' }, h('ol', {}, bsts.map((b) =>
        h('li', {},
          h('a', { class: 'bst-feld', href: '#' + b.id }, b.kuerzel),
          h('span', { class: 'stw' }, b.stellwerke.map((s) => s.name).join(', '))))))),
    bsts.map((b) => h('section', { class: 'abschnitt', id: b.id },
      h('div', { class: 'bst-kopf' }, h('h2', {}, b.name), h('span', { class: 'strecke' }, b.strecke === 'nebenbahn' ? 'Nebenbahn' : 'Hauptbahn'), b.ril100 ? h('span', { class: 'strecke', title: 'Kürzel nach Ril 100' }, b.ril100) : null),
      h('div', { class: 'tab-wrap' }, h('table', {},
        h('thead', {}, h('tr', {}, h('th', { scope: 'col' }, 'Stellwerk'), h('th', { scope: 'col' }, 'Bauform'))),
        h('tbody', {}, b.stellwerke.map((s) => h('tr', {}, h('td', { class: 'kennz' }, s.name), h('td', {}, s.bauform)))))),
      h('p', { class: 'text' }, h('strong', {}, 'Streckenblock: '), b.streckenblock || 'nicht erfasst'),
      b.historie ? h('p', { class: 'text' }, b.historie) : null,
      gleisplanBlock(b, true),
      h('div', { class: 'knopfreihe' },
        h('button', { class: 'knopf knopf-haupt', type: 'button', onclick: () => { zustand.bst = b.id; zustand.typ = zustand.element = zustand.stoerung = ''; wechsleReiter('stoersuche'); } }, 'Störung suchen in ' + b.kuerzel),
        h('button', { class: 'knopf', type: 'button', onclick: () => wechsleReiter('unterlagen') }, 'Datenblatt und Gleisplan')))),
    h('section', { class: 'abschnitt' },
      h('h2', {}, 'Klappen in diesem Raum'),
      klappen.length
        ? h('div', { class: 'tab-wrap' }, h('table', {}, h('thead', {}, h('tr', {}, h('th', {}, 'Klappe'), h('th', {}, 'Lage'))),
            h('tbody', {}, klappen.map((k) => h('tr', {}, h('td', { class: 'kennz' }, k.nr), h('td', {}, k.lage || '–'))))))
        : leer('Den Klappen ist noch kein Raum zugeordnet.', true)),
    anlageAbschnitt(true),
    h('section', { class: 'abschnitt' }, h('h2', {}, 'Andere Räume'), raumGitter(raum.id)));
}

/* ---------- Reiter 1, Unterseite: Das Betriebsfeld ---------- */
function zeigeBetriebsfeld() { zustand.seite = 'betriebsfeld'; render(); window.scrollTo(0, 0); }
function seiteBetriebsfeld() {
  const a = daten.anlage; const b = a.betriebsfeld;
  const zurueck = h('p', { class: 'leise klein' }, h('a', { href: '?', onclick: (e) => { e.preventDefault(); zustand.seite = null; render(); window.scrollTo(0, 0); } }, '← Zurück zur Übersicht'));
  if (!b) return h('div', {}, zurueck, leer('Für das Betriebsfeld sind noch keine Texte erfasst.', true));
  const kapitel = [['eckdaten', 'Eckdaten'], ['geschichte', 'Geschichte'], ['finanzierung', 'Finanzierung'], ['probleme', 'Probleme beim Bau'], ['ziele', 'Ziele'], ['funktion', 'Funktionsweise'], ['offen', 'Noch offen']];
  const punkte = (liste) => liste.map((x) => h('div', { class: 'bfs-punkt' }, h('h3', {}, x.titel), h('p', { class: 'text' }, x.text)));
  const abschnitt = (id, titel, ...k) => h('section', { class: 'abschnitt', id }, h('h2', {}, titel), k);
  return h('div', { class: 'bfs' },
    zurueck,
    h('h1', { style: 'margin-bottom:.4rem' }, 'Das Betriebsfeld'),
    h('p', { class: 'text leise' }, a.kurz),
    h('nav', { class: 'fp-wahl', 'aria-label': 'Abschnitte dieser Seite' }, kapitel.map(([id, t]) => h('a', { class: 'fp-knopf', href: '#' + id }, t))),
    abschnitt('eckdaten', 'Eckdaten', h('div', { class: 'tab-wrap' }, h('table', { class: 'datenblatt' }, h('tbody', {}, b.eckdaten.map((k) => h('tr', {}, h('th', { scope: 'row' }, k.feld), h('td', {}, k.wert))))))),
    abschnitt('geschichte', 'Geschichte', h('ol', { class: 'zeitgleis' }, b.zeitleiste.map((z) => h('li', {}, h('b', {}, z.jahr), h('h3', {}, z.titel), h('p', { class: 'text' }, z.text))))),
    abschnitt('finanzierung', 'Finanzierung', b.finanzierung.map((t) => h('p', { class: 'text' }, t))),
    abschnitt('probleme', 'Probleme beim Bau', punkte(b.probleme)),
    abschnitt('ziele', 'Ziele', punkte(b.ziele)),
    abschnitt('funktion', 'Funktionsweise', punkte(b.funktion),
      h('div', { class: 'knopfreihe' }, h('button', { class: 'knopf', type: 'button', onclick: () => { zustand.seite = null; zustand.raum = null; zustand.reiter = 'unterlagen'; render(); window.scrollTo(0, 0); } }, 'Datenblätter der Betriebsstellen'))),
    abschnitt('offen', 'Noch offen', h('p', { class: 'text' }, 'Das steht in den Unterlagen nicht oder ist noch nicht geklärt:'), h('ul', { class: 'text' }, b.offen.map((t) => h('li', {}, t)))),
    h('p', { class: 'leise klein text' }, 'Grundlage: ' + b.quellen.join('; ') + '. Die Texte fassen die Quellen zusammen. Jahreszahlen und Beträge stehen so in den Quellen.'));
}
/* ---------- Reiter 2: Datenblätter & Pläne ---------- */
/* Datenblatt: Stammdaten aus der Betriebsstelle, Elementlisten aus den Elementen, belegte Zusatzangaben (stammdaten), eigene Zeilen (datenblatt) */
function datenblattZeilen(b) {
  const nat = (x, y) => x.localeCompare(y, 'de', { numeric: true });
  const raum = daten.raeume.find((r) => r.betriebsstellen.includes(b.id));
  const nachbarn = BF_SEITEN[b.id] ? [...new Set(BF_SEITEN[b.id].flat())].map((n) => bstById(n)?.name).filter(Boolean) : [];
  const z = [];
  const zeile = (feld, wert) => { if (wert) z.push({ feld, wert }); };
  zeile('Kürzel (Ril 100)', b.ril100);
  zeile('Raum', raum && raum.name);
  zeile('Strecke', b.strecke === 'nebenbahn' ? 'Nebenbahn' : 'Hauptbahn');
  zeile('Nachbarn', nachbarn.join(', '));
  zeile(b.stellwerke.length > 1 ? 'Stellwerke' : 'Stellwerk', b.stellwerke.map((s) => s.name + ': ' + s.bauform).join('. '));
  zeile('Streckenblock', b.streckenblock);
  zeile('Besonderheit', b.historie);
  const el = daten.elemente.filter((e) => e.betriebsstelle === b.id);
  const gruppe = (label, filter, strip) => {
    const namen = el.filter(filter).map((e) => e.name.replace(/\s+\(.*\)$/, '').replace(strip, '')).sort(nat);
    if (namen.length) zeile(label + ' (' + namen.length + ')', namen.join(', '));
  };
  gruppe('Gleise', (e) => e.typ === 'Gleisabschnitt', /^Gleis /);
  gruppe('Weichen', (e) => e.typ === 'Weiche', /^Weiche /);
  gruppe('Hauptsignale', (e) => e.typ === 'Signal' && !/^(Vorsignal|Sperrsignal|Blocksignal)/.test(e.name), /^Signal /);
  gruppe('Blocksignale', (e) => /^Blocksignal/.test(e.name), /^Blocksignal /);
  gruppe('Vorsignale', (e) => /^Vorsignal/.test(e.name), /^Vorsignal /);
  gruppe('Sperrsignale', (e) => /^Sperrsignal/.test(e.name), /^Sperrsignal /);
  gruppe('Gleissperren', (e) => e.typ === 'Gleissperre', /^Gleissperre /);
  const wz = el.filter((e) => /^Wartezeichen /.test(e.name)).map((e) => e.name.replace(/^Wartezeichen /, '')).sort(nat);
  if (wz.length) zeile('Wartezeichen (' + wz.length + ')', wz.join(', '));
  el.filter((e) => e.typ === 'Sonstiges' && !/^Wartezeichen /.test(e.name)).forEach((e) => zeile('Sonstiges', e.name));
  return z.concat(b.stammdaten || [], b.datenblatt || []);
}

/* Datenblatt übersichtlich: gleiche Zeilen wie datenblattZeilen(), nur nach Themen sortiert und lesbarer gesetzt.
   Kein Wert wird geändert oder weggelassen. „Noch offen“ steht als Hinweiskasten oben, der Stand der Unterlagen unten. */
const DB_UEBERBLICK = /^(Kürzel \(Ril 100\)|Raum|Strecke|Nachbarn|Stellwerke?|Besonderheit)$/;
const DB_THEMEN = [
  ['pult', 'Stellwerk und Pult', /Stellwerk|hebel|Hebel|Pult|Tasten|Stelltisch|Gleisbild im/],
  ['fahrwege', 'Fahrstraßen, Block und Strecke', /fahrstra|Durchrutsch|Streckenblock|Streckenziele|^Strecke nach|^Strecken |^Abstand vom Gefahrpunkt|^Durchfahrten|^Bahnübergang$|^Hinweis im Verschlussplan/i],
  ['signale', 'Signale', /signal|^Zusatz|^Wartezeichen/i],
  ['anlage', 'Gleise, Weichen und Ausstattung', /Gleis|Bahnsteig|Weiche|^Lage$|^Strecke \(|Streckenklasse|Notstrom|Übersichtsplan|Gleissperre/],
];
function dbWert(wert) {
  const s = String(wert);
  // kurze Aufzählung (Gleise, Weichen, Signale): einzelne Kästchen
  if (/^[^,;:.]{1,9}(, [^,;:.]{1,9}){2,}$/.test(s)) return h('span', { class: 'db-chips' }, s.split(', ').map((x) => h('span', { class: 'db-chip' }, x)));
  // mehrere Angaben: als Liste, der Teil vor dem Doppelpunkt fett
  const saetze = (x) => (x.length > 90 ? x.split(/(?<=(?:[a-zäöüß]{4}|\d|\)))\. (?=[A-ZÄÖÜ])/).map((y, i, a) => (i < a.length - 1 ? y + '.' : y)) : [x]);
  const teile = (s.includes('; ') ? s.split('; ') : [s]).flatMap(saetze);
  const zeile = (x) => { const m = /^([^:]{2,32}): (.+)$/s.exec(x); return m ? [h('strong', {}, m[1] + ':'), ' ' + m[2]] : x; };
  if (teile.length > 1) return h('ul', { class: 'db-punkte' }, teile.map((x) => h('li', {}, zeile(x))));
  return zeile(s);
}
const dbOffen = new Set(); // geöffnete Themen bleiben beim Neuzeichnen offen
function datenblattAnsicht(b) {
  const zeilen = datenblattZeilen(b);
  const offen = []; const stand = []; const kurz = []; const themen = DB_THEMEN.map(([k, t]) => ({ k, t, z: [] })); const rest = { k: 'weitere', t: 'Weitere Angaben', z: [] };
  zeilen.forEach((z) => {
    const f = String(z.feld);
    if (/^Noch offen/.test(f)) offen.push(z);
    else if (/^Stand der Unterlage/.test(f)) stand.push(z);
    else if (DB_UEBERBLICK.test(f) && !(b.stammdaten || []).includes(z) && !(b.datenblatt || []).includes(z)) kurz.push(z);
    else (themen.find((x) => DB_THEMEN.find((d) => d[0] === x.k)[2].test(f)) || rest).z.push(z);
  });
  const gruppen = themen.concat(rest).filter((g) => g.z.length);
  const gid = (g) => 'db-' + b.id + '-' + g.k;
  // Themen sind beim Öffnen der Seite zu; darin ist jede Angabe einzeln einklappbar
  const liste = (z) => h('div', { class: 'db-liste' }, z.map((x) => h('details', { class: 'db-zeile', open: true }, h('summary', {}, x.feld), h('div', { class: 'db-wert' }, dbWert(x.wert)))));
  return h('div', { class: 'db' },
    kurz.length ? h('dl', { class: 'db-kurz' }, kurz.map((x) => h('div', { class: String(x.wert).length > 45 ? 'db-breit' : null }, h('dt', {}, x.feld), h('dd', {}, dbWert(x.wert))))) : null,
    offen.map((x) => h('div', { class: 'db-offen', role: 'note' }, h('strong', {}, x.feld), h('div', {}, dbWert(x.wert)))),
    gruppen.length > 2 ? h('nav', { class: 'db-sprung', 'aria-label': 'Themen im Datenblatt' }, gruppen.map((g) =>
      h('button', { type: 'button', class: 'db-sprungknopf', onclick: () => { const e = document.getElementById(gid(g)); if (e) { e.open = true; e.scrollIntoView({ behavior: 'smooth', block: 'start' }); } } }, g.t))) : null,
    gruppen.map((g) => h('details', { class: 'db-gruppe', id: gid(g), open: dbOffen.has(gid(g)), ontoggle: (e) => { if (e.target === e.currentTarget) (e.target.open ? dbOffen.add(gid(g)) : dbOffen.delete(gid(g))); } },
      h('summary', {}, g.t, h('span', { class: 'db-anzahl' }, String(g.z.length))),
      liste(g.z))),
    stand.length ? h('p', { class: 'db-stand' }, stand.map((x, i) => [i ? ' ' : null, h('strong', {}, x.feld + ': '), x.wert])) : null);
}

/* Bild mit Unterschrift, Antippen öffnet es groß */
/* Alle Pläne liegen zusätzlich als Vektorgrafik (SVG) vor: beim Hineinzoomen bleibt alles scharf.
   In den Daten stehen weiter die alten .png/.jpg-Namen, die App nimmt dafür die SVG. */
const PLAN_SVG = ['adorf', 'bk-gruen', 'bk-heide', 'carolafels', 'hoersel', 'langmoor', 'muehlbach', 'neben', 'schoenhausen', 'tessin',
  'adorf-lageplan-bebu', 'adorf-pultplan', 'adorf-signaltabelle', 'adorf-stellpult', 'adorf-verschlussplan',
  'carolafels-bedienung', 'carolafels-pultplan', 'carolafels-stellpult', 'carolafels-tabellen',
  'hoersel-pultplan', 'hoersel-signaltabelle', 'hoersel-stellpult', 'hoersel-verschlussplan',
  'langmoor-verschlussplan-b2', 'langmoor-verschlussplan-w1',
  'muehlbach-bedienung', 'muehlbach-pultplan', 'muehlbach-stellpult', 'muehlbach-tabellen',
  'neben-bedienung', 'neben-leuchtschaltbild-pultplan', 'neben-leuchtschaltbild', 'neben-pultplan', 'neben-stellpult', 'neben-tabellen',
  'schoenhausen-verschlussplan-b1', 'schoenhausen-verschlussplan-w2',
  'tessin-pultplan', 'tessin-signaltabelle', 'tessin-stellpult', 'uebersichtsplan-2025'];
const planQuelle = (src) => {
  const m = /^plaene\/([a-z0-9-]+)\.(png|jpg)$/.exec(src || '');
  return m && PLAN_SVG.includes(m[1]) ? 'plaene/' + m[1] + '.svg' : src;
};
function bildFigur(src, alt, text) {
  src = planQuelle(src);
  return h('figure', { class: 'gleisplan', style: 'margin:0' },
    h('a', { href: src, target: '_blank', rel: 'noopener', 'data-plan': alt,
      onclick: (e) => { if (e.ctrlKey || e.metaKey || e.shiftKey || e.button) return; e.preventDefault(); zeigePlan(src); } },
      h('img', { src, alt, loading: 'lazy' })),
    h('figcaption', { class: 'leise klein' }, text || 'Antippen zum Vergrößern.'));
}
function gleisplanBlock(b, aufgeklappt) {
  if (!b.gleisplan) return null;
  return h('details', { class: 'fl-block', open: aufgeklappt },
    h('summary', {}, 'Gleisplan ' + b.name),
    h('div', { class: 'fl-bild' }, bildFigur(b.gleisplan, 'Gleisplan ' + b.name)));
}
/* Pultpläne, Stellpult, Bedienungsübersicht und Tabellen aus den Unterlagen der Fachschule */
function unterlagenBlock(b) {
  const u = b.unterlagen || [];
  if (!u.length) return null;
  return h('div', {},
    h('h3', { style: 'margin:1.1rem 0 .3rem' }, 'Weitere Pläne, Pult und Tabellen'),
    u.map((x) => h('details', { class: 'fl-block' },
      h('summary', {}, x.titel),
      x.hinweis ? h('p', { class: 'leise klein' }, x.hinweis) : null,
      h('div', { class: 'fl-bild' }, bildFigur(x.bild, x.titel + ', ' + b.name)))));
}
function uebersichtsplanAbschnitt() {
  const u = daten.anlage && daten.anlage.uebersichtsplan;
  if (!u) return null;
  return h('section', { class: 'abschnitt' },
    h('h2', {}, u.titel),
    h('p', { class: 'text' }, u.text),
    bildFigur(u.bild, u.titel, u.hinweis));
}

/* Fahrleitungsschalter laut Anweisung von 1988: aufklappbar, mit Vorbehalt (Legende fehlt) */
function fahrleitungBlock(b) {
  const f = b.fahrleitung;
  if (!f || !(f.schalter || []).length) return null;
  const zeile = (s) => h('tr', {},
    h('th', { scope: 'row' }, s.nr),
    h('td', {}, s.lage),
    h('td', {}, s.grund),
    h('td', {}, s.gefahr ? h('span', { class: 'fl-gefahr' }, 'rot markiert') : '–'));
  return h('details', { class: 'fl-block' },
    h('summary', {}, 'Fahrleitungsschalter · Stellwerk ' + f.stellwerk + ' · Stand 1988'),
    h('p', { class: 'leise klein' }, 'Die Tabelle stammt aus der Anweisung zur Bedienung der Fahrleitungsschalter vom August 1988. Eine Legende fehlt. „Schräg gezeichnet“ heißt vermutlich „geöffnet“, das ist aber nur abgeleitet. Prüfe die Angaben an der Anlage, bevor du danach arbeitest.'),
    h('div', { class: 'tab-wrap' }, h('table', { class: 'fl-tab' },
      h('thead', {}, h('tr', {}, h('th', {}, 'Schalter'), h('th', {}, 'Lage'), h('th', {}, 'Grundstellung'), h('th', {}, 'Bei Gefahr'))),
      h('tbody', {}, f.schalter.map(zeile)))),
    f.gruppen ? h('p', { class: 'klein' }, h('strong', {}, 'Schaltgruppen: '), f.gruppen) : null,
    f.offen ? h('p', { class: 'klein' }, h('strong', {}, 'Noch offen: '), f.offen) : null);
}

/* Angaben aus dem Streckenbuch 2026, als Text übernommen (ohne Namen aus Titelblatt und Aktualisierungsübersicht) */
function streckenbuchBlock(b) {
  const s = b.streckenbuch;
  if (!s || !(s.gruppen || []).length) return null;
  return h('details', { class: 'fl-block' },
    h('summary', {}, 'Streckenbuch 2026'),
    h('p', { class: 'leise klein' }, s.stand + '. Die Angaben sind aus dem Streckenbuch übernommen und gekürzt. Maßgebend bleibt das Streckenbuch selbst.'),
    s.gruppen.map((g) => h('div', {},
      h('h4', { style: 'margin:.9rem .8rem .3rem' }, g.titel),
      h('div', { class: 'tab-wrap' }, h('table', { class: 'datenblatt' },
        h('tbody', {}, g.zeilen.map((z) => h('tr', {}, h('th', { scope: 'row' }, z.feld), h('td', {}, z.wert)))))))),
    s.offen ? h('p', { class: 'klein', style: 'margin:.8rem' }, h('strong', {}, 'Noch offen: '), s.offen) : null);
}

/* Kilometer der Betriebsstellen im Hauptring, aus dem Kopf des Mittellastfahrplans 2012 (Hörsel dort falsch beschriftet, richtig 33,400).
   Adorf steht am Ringende bei km 51,100. Der Bildfahrplan zeigt sie über den Spalten und stellt die Spalten im Abstand der Kilometer. */
const BF_KM = { adorf: 0, tessin: 10.2, schoenhausen: 20, langmoor: 24.2, hoersel: 33.4 };
function bfKmWert(id, i, n) { return BF_KM[id] === undefined ? null : (id === 'adorf' && i === n - 1 ? 51.1 : BF_KM[id]); }
function bfKmText(id) { return BF_KM[id] === undefined ? null : BF_KM[id].toFixed(3).replace('.', ','); }
function seiteUnterlagen() {
  const raum = raumById(zustand.raum);
  const bsts = (raum ? raum.betriebsstellen : daten.betriebsstellen.map((b) => b.id)).map(bstById).filter(Boolean);
  const fp = daten.fahrplan;
  return h('div', {},
    h('h1', { style: 'margin-bottom:.4rem' }, raum ? 'Unterlagen ' + raum.name : 'Unterlagen aller Betriebsstellen'),
    raum ? null : h('p', { class: 'leise' }, 'Wähle oben deinen Raum, um nur die Unterlagen dort zu sehen.'),
    bsts.map((b) => h('section', { class: 'abschnitt', id: 'u-' + b.id },
      h('h2', {}, b.name),
      h('h3', { style: 'margin:.8rem 0 .3rem' }, 'Datenblatt'),
      datenblattAnsicht(b),
      h('p', { class: 'leise klein' }, 'Weichen, Signale und Gleise kommen aus den Elementen der App. Längen und Kilometer stehen so in den Unterlagen (Streckenband, Signalübersicht, Laborkonzeption 1995, bei Hörsel auch Streckenbuch, Signaltabelle und Verschlussplan). Gemessen wurde nichts.'),
      h('h3', { style: 'margin:.8rem 0 .3rem' }, 'Gleisplan'),
      b.gleisplan
        ? bildFigur(b.gleisplan, 'Gleisplan ' + b.name)
        : leer('Noch kein Gleisplan hinterlegt.', true),
      unterlagenBlock(b),
      fahrleitungBlock(b),
      streckenbuchBlock(b),
      h('h3', { style: 'margin:1.1rem 0 .3rem' }, 'Übungsfahrplan'),
      fahrplanBlock(b))));
}

/* Ältere Entwürfe und Importe kennen die Fahrplantabellen noch nicht: aus der Basis nachtragen */
function ergaenze(d, vorlage) {
  if (!d.fahrplan) d.fahrplan = { titel: '', hinweis: '' };
  if (!Array.isArray(d.fahrplaene)) d.fahrplaene = klon((vorlage && vorlage.fahrplaene) || []);
  /* Texte und Zahlen sind jetzt alle in „Bearbeiten“ änderbar. Hier wird nur nachgetragen, was in älteren Ständen noch fehlt. */
  for (const vb of (vorlage && vorlage.betriebsstellen) || []) {
    const b = (d.betriebsstellen || []).find((x) => x.id === vb.id);
    if (!b) continue;
    for (const k of ['stammdaten', 'gleisplan', 'fahrleitung', 'unterlagen', 'streckenbuch']) if (b[k] === undefined && vb[k] !== undefined) b[k] = klon(vb[k]);
    if (!Array.isArray(b.stammdaten)) b.stammdaten = [];
    if (!Array.isArray(b.datenblatt)) b.datenblatt = [];
  }
  if (vorlage && vorlage.anlage) {
    if (!d.anlage) d.anlage = klon(vorlage.anlage);
    for (const k of ['uebersichtsplan', 'betriebsfeld']) if (d.anlage[k] === undefined && vorlage.anlage[k] !== undefined) d.anlage[k] = klon(vorlage.anlage[k]);
  }
}

/* Übungsfahrpläne: je Betriebsstelle mehrere Tabellen (Zeitfenster, Verkehrstage), eine davon ist gewählt */
const fpAuswahl = {};
function fpLabel(t, alle) {
  const basis = (x) => x.fenster + (x.tage ? ' · ' + x.tage : '') + (/\+QMCH/.test(x.datei || '') ? ' · mit Mühlbach' : '');
  let s = basis(t);
  if (alle.filter((x) => basis(x) === s).length > 1) s += ' (Stand ' + (t.datei || '').slice(0, 10) + ')';
  return s;
}
/* Fahrpläne einer Betriebsstelle als Ordner: Übungsfahrpläne oder Mittellastfahrplan, darunter die Uhrzeiten, darunter die einzelnen Fahrpläne (nach Verkehrstagen) */
const ordnerOffen = new Set(); const ordnerStart = new Set();
const istMittellast = (t) => /Mittellast/.test(t.fenster);
const fpFenster = (f) => String(f).replace(/\s*·\s*Mittellast/, '');
function fpTage(x, alle) {
  const basis = (y) => (y.tage || 'täglich') + (/\+QMCH/.test(y.datei || '') ? ' · mit Mühlbach' : '');
  let s = basis(x);
  if (alle.filter((y) => basis(y) === s).length > 1) s += ' (Stand ' + (x.datei || '').slice(0, 10) + ')';
  return s;
}
function fpGewaehlt(b, tabellen) { return tabellen.find((x) => x.id === fpAuswahl[b.id]) || tabellen.find((x) => !istMittellast(x)) || tabellen[0]; }
function fahrplanOrdner(b, tabellen, t) {
  const gruppen = [['Übungsfahrpläne', tabellen.filter((x) => !istMittellast(x))], ['Mittellastfahrplan 2012', tabellen.filter(istMittellast)]].filter((g) => g[1].length);
  const sch = (g, f) => b.id + '|' + g + '|' + f;
  if (!ordnerStart.has(b.id)) { ordnerStart.add(b.id); for (const [g, liste] of gruppen) if (liste.includes(t)) { ordnerOffen.add(sch(g, '')); ordnerOffen.add(sch(g, t.fenster)); } }
  const ordner = (key, titel, klasse, ...inhalt) => h('details', { class: klasse, open: ordnerOffen.has(key), ontoggle: (e) => { if (e.target !== e.currentTarget) return; e.target.open ? ordnerOffen.add(key) : ordnerOffen.delete(key); } }, h('summary', {}, titel), ...inhalt);
  return h('div', { class: 'fp-ordner', role: 'group', 'aria-label': 'Fahrpläne von ' + b.name }, gruppen.map(([g, liste]) => {
    const fenster = [...new Set(liste.map((x) => x.fenster))].sort((a, c) => parseInt(a, 10) - parseInt(c, 10));
    return ordner(sch(g, ''), g + ' (' + liste.length + ')', 'fp-o1', fenster.map((f) => {
      const inF = liste.filter((x) => x.fenster === f);
      return ordner(sch(g, f), fpFenster(f) + ' (' + inF.length + ')', 'fp-o2', h('div', { class: 'fp-wahl' }, inF.map((x) =>
        h('button', { type: 'button', class: 'fp-knopf', 'aria-pressed': String(x === t), onclick: () => { fpAuswahl[b.id] = x.id; render(); } }, fpTage(x, inF)))));
    }));
  }));
}
function fahrplanBlock(b) {
  const tabellen = (daten.fahrplaene || []).filter((t) => t.betriebsstelle === b.id);
  if (!tabellen.length) return leer('Für ' + b.kuerzel + ' ist noch kein Übungsfahrplan eingetragen.', true);
  const ansicht = BF_SEITEN[b.id] ? (fpAnsicht[b.id] || 'tabelle') : 'tabelle';
  const umschalter = BF_SEITEN[b.id] ? h('div', { class: 'fp-wahl fp-ansicht', role: 'group', 'aria-label': 'Ansicht wählen' },
    [['tabelle', 'Tabelle'], ['bild', 'Bildfahrplan']].concat(tabellen.some((x) => !/Mittellast/.test(x.fenster) && x.zeilen.some((z) => z.gleis)) ? [['gleis', 'Gleisbelegung']] : []).map(([k, text]) => h('button', { type: 'button', class: 'fp-knopf', 'aria-pressed': String(ansicht === k), onclick: () => { fpAnsicht[b.id] = k; render(); } }, text))) : null;
  if (ansicht === 'bild') return h('div', { class: 'fp' }, umschalter, bildBlock(b, tabellen));
  if (ansicht === 'gleis') return h('div', { class: 'fp' }, umschalter, gleisBlock(b, tabellen));
  const t = fpGewaehlt(b, tabellen);
  const durch = t.zeilen.some((z) => z.durch);
  const zeit = (v) => (v ? h('span', { class: /^(durch|\()/.test(v) ? 'fp-zeit fp-neben' : 'fp-zeit' }, v) : h('span', { class: 'fp-leer' }, '–'));
  const spalten = ['Zug', 'Tage'].concat(durch ? ['Durchfahrt'] : ['An', 'Ab', 'Gleis'], ['Von', 'Nach', 'Bemerkung']);
  return h('div', { class: 'fp' },
    umschalter,
    fahrplanOrdner(b, tabellen, t),
    h('p', { class: 'fp-aktiv' }, (istMittellast(t) ? 'Mittellastfahrplan 2012' : 'Übungsfahrplan') + ' · ' + fpFenster(t.fenster) + ' · ' + fpTage(t, tabellen.filter((x) => x.fenster === t.fenster && istMittellast(x) === istMittellast(t)))),
    h('div', { class: 'tab-wrap' }, h('table', { class: 'fp-tab' },
      h('thead', {}, h('tr', {}, spalten.map((s) => h('th', { scope: 'col' }, s)))),
      h('tbody', {}, t.zeilen.map((z) => h('tr', {},
        h('td', {}, h('span', { class: 'fp-zug' }, z.zug), ' ', h('span', { class: 'fp-nr' }, z.nr)),
        h('td', { class: 'fp-tage' }, z.tage),
        durch ? h('td', {}, zeit(z.durch)) : [h('td', {}, zeit(z.an)), h('td', {}, zeit(z.ab)), h('td', {}, z.gleis ? h('span', { class: 'fp-gleis' }, z.gleis) : h('span', { class: 'fp-leer' }, '–'))],
        h('td', {}, z.von), h('td', {}, z.nach), h('td', { class: 'fp-bem' }, z.bem)))))),
    h('p', { class: 'leise klein' }, t.zeilen.length + ' Züge.' + (t.datei ? ' Quelle: Fahrplan für Zugmeldestelle, Datei „' + t.datei + '“. ' : ' ') + (daten.fahrplan.hinweis || '')),
    h('div', { class: 'knopfreihe' },
      h('button', { class: 'knopf knopf-haupt', type: 'button', onclick: () => druckeFahrplaene(b, [t]) }, 'Diesen Fahrplan drucken'),
      tabellen.length > 1 ? h('button', { class: 'knopf', type: 'button', onclick: () => druckeFahrplaene(b, tabellen) }, 'Alle ' + tabellen.length + ' Fahrpläne von ' + b.kuerzel + ' drucken') : null));
}

/* Fahrplantabellen als sauberes Druckblatt (A4 quer, eine Tabelle pro Seite), ohne Kopf, Reiter und Knöpfe */
function druckeFahrplaene(b, tabellen) {
  const blatt = h('div', { id: 'druckbereich' }, tabellen.map((t) => {
    const durch = t.zeilen.some((z) => z.durch);
    const spalten = ['Zug', 'Nr.', 'Tage'].concat(durch ? ['Durchfahrt'] : ['An', 'Ab', 'Gleis'], ['Von', 'Nach', 'Bemerkung']);
    const wert = (v) => (v ? v : '');
    return h('section', { class: 'druck-seite' },
      h('h1', {}, 'Übungsfahrplan ' + b.name),
      h('p', { class: 'druck-unter' }, [t.fenster, t.tage, (/\+QMCH/.test(t.datei || '') ? 'mit Mühlbach' : '')].filter(Boolean).join(' · ') + ' · ' + t.zeilen.length + ' Züge'),
      h('table', {},
        h('thead', {}, h('tr', {}, spalten.map((s) => h('th', {}, s)))),
        h('tbody', {}, t.zeilen.map((z) => h('tr', {},
          h('td', {}, wert(z.zug)), h('td', {}, wert(z.nr)), h('td', {}, wert(z.tage)),
          durch ? h('td', {}, wert(z.durch)) : [h('td', {}, wert(z.an)), h('td', {}, wert(z.ab)), h('td', {}, wert(z.gleis))],
          h('td', {}, wert(z.von)), h('td', {}, wert(z.nach)), h('td', {}, wert(z.bem)))))),
      h('p', { class: 'druck-fuss' }, 'Eisenbahnbetriebsfeld Gotha, ' + b.name + '. Stand der Daten: ' + (daten.meta.stand || '') + '. Nur zur Übung, nicht für den Betrieb.'));
  }));
  document.body.append(blatt);
  document.body.classList.add('druckt');
  const aufraeumen = () => { blatt.remove(); document.body.classList.remove('druckt'); window.removeEventListener('afterprint', aufraeumen); };
  window.addEventListener('afterprint', aufraeumen);
  setTimeout(() => window.print(), 50);
}

/* ---------- Vordrucke: Zugmeldebuch (Einlage) leer drucken ---------- */
/* Die Zeichnung kommt aus vordrucke.js, dieselbe Beschreibung baut die ausfüllbaren PDF-Dateien (vordrucke/). */
const vordruckWahl = { art: 'ein', blaetter: 1, richtung: '', t1: '', t2: '' };
function vordruckSvg(d) {
  const NS = 'http://www.w3.org/2000/svg'; const pt = 0.3528;
  const s = document.createElementNS(NS, 'svg'); s.setAttribute('viewBox', '0 0 ' + d.b + ' ' + d.h); s.setAttribute('aria-hidden', 'true');
  const mk = (tag, a) => { const e = document.createElementNS(NS, tag); for (const [k, v] of Object.entries(a)) e.setAttribute(k, v); return e; };
  for (const o of d.ops) {
    if (o.t === 'linie') s.append(mk('line', Object.assign({ x1: o.x1, y1: o.y1, x2: o.x2, y2: o.y2, stroke: '#000', 'stroke-width': o.w }, o.strich ? { 'stroke-dasharray': '0.5 0.7' } : {})));
    else if (o.t === 'dreieck') s.append(mk('polygon', { points: o.pkt.map((p) => p.join(',')).join(' '), fill: '#000' }));
    else if (o.t === 'text') { const e = mk('text', Object.assign({ x: o.x, y: o.y, 'text-anchor': o.anker, 'font-size': o.groesse * pt, 'font-family': o.mono ? 'Courier New, monospace' : 'Arial, Helvetica, sans-serif', fill: '#000' }, o.fett ? { 'font-weight': 'bold' } : {})); e.textContent = o.s; s.append(e); }
  }
  return s;
}
function druckeVordrucke(w) {
  const n = Math.max(1, Math.min(50, parseInt(w.blaetter, 10) || 1));
  const opt = { richtung: w.richtung.trim(), t1: w.t1.trim(), t2: w.t2.trim() };
  const seiten = [];
  for (let i = 0; i < n; i++) { if (w.art === 'ein') seiten.push(Vordrucke.seite('ein', 0, opt)); else seiten.push(Vordrucke.seite('zwei', 0, opt), Vordrucke.seite('zwei', 1, opt)); }
  const blatt = h('div', { id: 'druckbereich' }, seiten.map((d) => h('section', { class: 'vordruck-seite' }, vordruckSvg(d))));
  document.body.append(blatt);
  document.body.classList.add('druckt', 'druckt-hoch');
  const aufraeumen = () => { blatt.remove(); document.body.classList.remove('druckt', 'druckt-hoch'); window.removeEventListener('afterprint', aufraeumen); };
  window.addEventListener('afterprint', aufraeumen);
  setTimeout(() => window.print(), 50);
}
function vordruckBereich() {
  const w = vordruckWahl; const ein = w.art === 'ein';
  const ortNamen = Object.keys(BF_NAME);
  const paare = BF_KANTEN.flatMap(([a, c]) => [bfKurzname(a) + ' – ' + bfKurzname(c), bfKurzname(c) + ' – ' + bfKurzname(a)]);
  const textFeld = (label, key, liste) => h('label', { class: 'feld' }, h('span', {}, label),
    h('input', { type: 'text', value: w[key], list: 'vl-' + key, oninput: (e) => { w[key] = e.target.value; } }),
    h('datalist', { id: 'vl-' + key }, liste.map((o) => h('option', { value: o }))));
  return aufklapp('vordrucke', 'ed-sektion', 'Vordrucke drucken (Zugmeldebuch)',
    h('p', { class: 'leise text' }, 'Leere Zugmeldebuch-Einlagen (Ril 408) zum Ausdrucken auf A4, für die Schüler im Übungsbetrieb. Optional trägst du vorher die Strecke ein, sie wird mitgedruckt. Zum Ausfüllen am Bildschirm gibt es dieselben Vordrucke als PDF.'),
    h('div', { class: 'vordruck-form' },
      h('label', { class: 'feld' }, h('span', {}, 'Vordruck'),
        h('select', { onchange: (e) => { w.art = e.target.value; render(); } },
          h('option', { value: 'ein', selected: ein }, 'Zugmeldebuch für eingleisige Strecken'), h('option', { value: 'zwei', selected: !ein }, 'Zugmeldebuch für zweigleisige Strecken (linke und rechte Seite)'))),
      h('label', { class: 'feld' }, h('span', {}, ein ? 'Anzahl Blätter' : 'Anzahl Doppelseiten (je eine linke und eine rechte Seite)'),
        h('input', { type: 'number', min: '1', max: '50', value: String(w.blaetter), oninput: (e) => { w.blaetter = e.target.value; } })),
      ein ? textFeld('Richtung von und nach (optional), z. B. Neben – Carolafels', 'richtung', paare)
        : [textFeld('Regelgleis von / Gegengleis nach, linke Gruppe (optional)', 't1', ortNamen), textFeld('Regelgleis nach / Gegengleis von, rechte Gruppe (optional)', 't2', ortNamen)]),
    h('div', { class: 'knopfreihe' }, h('button', { class: 'knopf knopf-haupt', type: 'button', onclick: () => druckeVordrucke(w) }, 'Vordruck drucken')),
    h('p', { class: 'vordruck-links' }, 'PDF zum Ausfüllen am Bildschirm: ',
      h('a', { href: 'vordrucke/Zugmeldebuch-eingleisig.pdf', download: '' }, 'eingleisig'), h('a', { href: 'vordrucke/Zugmeldebuch-zweigleisig.pdf', download: '' }, 'zweigleisig')));
}

/* ---------- Bildfahrplan: Betriebsstelle mit ihren Nachbarn ---------- */
/* Die Linien entstehen aus den Tabellen: gleiche Zugnummer an zwei benachbarten Betriebsstellen, Fahrzeit 1 bis 40 Minuten. */
const fpAnsicht = {};   // je Betriebsstelle: 'tabelle' oder 'bild'
const bfWahl = {};      // je Betriebsstelle: { quelle, tabelle, fenster }
const BF_NAME = { 'Hörsel': 'hoersel', 'Adorf': 'adorf', 'Tessin': 'tessin', 'Schönhausen': 'schoenhausen', 'Langmoor': 'langmoor', 'Neben': 'neben', 'Mühlbach': 'muehlbach', 'Carolafels': 'carolafels' };
const BF_KANTEN = [['adorf', 'hoersel'], ['hoersel', 'langmoor'], ['langmoor', 'schoenhausen'], ['schoenhausen', 'tessin'], ['tessin', 'adorf'], ['adorf', 'carolafels'], ['carolafels', 'neben'], ['neben', 'muehlbach'], ['muehlbach', 'tessin']];
/* je Betriebsstelle: [Nachbarn links (nah zuerst), Nachbarn rechts (nah zuerst)] */
const BF_SEITEN = {
  /* Hauptring in Kilometer-Reihenfolge wie im Mittellastfahrplan 2012: Adorf 0, Tessin 10,2, Schönhausen 20, Langmoor 24,2, Hörsel 33,4, Adorf 51,1 */
  adorf: [['hoersel', 'carolafels'], ['tessin']], hoersel: [['langmoor'], ['adorf']], langmoor: [['schoenhausen'], ['hoersel']],
  schoenhausen: [['tessin'], ['langmoor']], tessin: [['adorf', 'muehlbach'], ['schoenhausen']], carolafels: [['adorf'], ['neben']],
  neben: [['carolafels'], ['muehlbach']], muehlbach: [['neben'], ['tessin']],
};
const bfNachbarn = (x) => BF_KANTEN.filter((k) => k.includes(x)).map((k) => (k[0] === x ? k[1] : k[0]));
function bfNah(id, ort) { // erster Schritt von id in Richtung ort
  if (!ort || ort === id) return null;
  const erste = {}; const q = [];
  for (const n of bfNachbarn(id)) { erste[n] = n; q.push(n); }
  while (q.length) { const x = q.shift(); if (x === ort) return erste[x]; for (const n of bfNachbarn(x)) if (!(n in erste) && n !== id) { erste[n] = erste[x]; q.push(n); } }
  return null;
}
const bfOrte = (s) => String(s || '').split(' - ').map((x) => BF_NAME[x.replace(/[()]/g, '').trim()]).filter(Boolean);
const tmin = (s) => { const m = /^(?:\+\s*)?(\d{1,2}):(\d{2})$/.exec(String(s || '').trim()); return m ? +m[1] * 60 + +m[2] : null; };
const tminK = (s) => { const m = /^\((\d{1,2}):(\d{2})\)$/.exec(String(s || '').trim()); return m ? +m[1] * 60 + +m[2] : null; };
const hhmm = (m) => String(Math.floor(m / 60)).padStart(2, '0') + ':' + String(m % 60).padStart(2, '0');
const bfArt = (zug) => (/^ICE/.test(zug) ? 'ice' : /^(RB|RE|DRB|DRE|DER)/.test(zug) ? 'nv' : 'gz');
function bfRow(z, id) {
  const v = bfOrte(z.von); const n = bfOrte(z.nach);
  return { z, nr: z.nr, von: bfNah(id, v[v.length - 1]), nach: bfNah(id, n[0]), an: tmin(z.an), ab: tmin(z.ab), abK: tminK(z.ab), durchAn: z.an === 'durch', du: tmin(z.durch) };
}
const bfAb = (x) => (x.du != null ? x.du : x.ab);
const bfAn = (x) => (x.du != null ? x.du : x.an != null ? x.an : x.durchAn ? x.ab : null);
function bfEreignisse(r) { // Zeitpunkte, an denen der Zug die gewählte Betriebsstelle berührt
  if (r.du != null) return [{ t: r.du, ein: true, aus: true }];
  if (r.durchAn && r.ab != null) return [{ t: r.ab, ein: true, aus: true }];
  if (r.an != null && r.ab != null) return [{ t: r.an, ein: true, aus: false, bis: r.ab }, { t: r.ab, ein: false, aus: true }];
  if (r.an != null) return [{ t: r.an, ein: true, aus: false, bis: r.abK }];
  if (r.ab != null) return [{ t: r.ab, ein: false, aus: true }];
  return [];
}
/* Verkehrstage: Mo = 0 … So = 6. W gilt als Montag bis Samstag (Werktage), S als Sonntag.
   Klammerzusätze wie „(Mi)“ erklären die Unterlagen nicht: sie werden nicht ausgewertet, es zählen die Tage vor der Klammer. */
const BF_TAGE = ['Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa', 'So'];
const BF_TAGE_LANG = ['Montag', 'Dienstag', 'Mittwoch', 'Donnerstag', 'Freitag', 'Samstag', 'Sonntag'];
let bfTag = null; // null = alle Tage übereinander
function bfTagMenge(s) {
  const haupt = String(s || '').replace(/\([^)]*\)/g, '').trim();
  if (!haupt || /^tgl$/i.test(haupt)) return null;
  const idx = (x) => (x === 'S' ? 6 : BF_TAGE.indexOf(x));
  const menge = new Set();
  for (const teil of haupt.split('+').map((x) => x.trim())) {
    if (teil === 'tgl') return null;
    if (teil === 'W') { for (let i = 0; i < 6; i++) menge.add(i); continue; }
    const m = /^(\S+?)\s*-\s*(\S+)$/.exec(teil);
    if (m) {
      let a = idx(m[1]); const e = idx(m[2]);
      if (a < 0 || e < 0) return null;
      for (let k = 0; k < 7; k++) { menge.add(a); if (a === e) break; a = (a + 1) % 7; }
      continue;
    }
    const i = idx(teil); if (i < 0) return null;
    menge.add(i);
  }
  return menge;
}
const bfFaehrt = (tage) => { if (bfTag == null) return true; const m = bfTagMenge(tage); return !m || m.has(bfTag); };
function bfZeilen(id, quelle, fenster, tab) {
  const tt = (tab ? [tab] : (daten.fahrplaene || []).filter((t) => t.betriebsstelle === id && (quelle === 'mittellast' ? t.fenster === fenster : !/Mittellast/.test(t.fenster) && (t.fenster === fenster || t.fenster === 'ganztägig')))).filter((t) => bfFaehrt(t.tage));
  return tt.flatMap((t) => t.zeilen.filter((z) => bfFaehrt(z.tage)).map((z) => bfRow(z, id)));
}
const svg = (tag, attrs, ...kinder) => {
  const el = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [k, v] of Object.entries(attrs || {})) if (v !== null && v !== undefined && v !== false) el.setAttribute(k, v);
  for (const k of kinder.flat()) if (k !== null && k !== undefined && k !== false) el.append(k instanceof Node ? k : document.createTextNode(String(k)));
  return el;
};
const bfSagt = (r) => [r.z.zug + ' ' + r.z.nr, r.z.tage || '', r.z.an ? 'an ' + r.z.an : '', r.z.ab ? 'ab ' + r.z.ab : '', r.z.durch ? 'Durchfahrt ' + r.z.durch : '', r.z.gleis ? 'Gleis ' + r.z.gleis : '', (r.z.von || '') + ' → ' + (r.z.nach || ''), r.z.bem || ''].filter(Boolean).join(' · ');
const bfTageKurz = (s) => String(s || '').replace(/\s*-\s*/g, '–').replace(/\s*\+\s*/g, '+').trim();
const bfTeil = (r) => bfTag == null && !!r.z.tage && !/^(tgl|W)$/.test(r.z.tage.trim());
const bfKlasse = (r, extra) => 'bf-z bf-' + bfArt(r.z.zug) + (bfTeil(r) ? ' bf-teil' : '') + (extra ? ' ' + extra : '');
/* Wie im Fachbuch Abb. 2-1: Zugnummer an der Linie, Verkehrstag dahinter, wenn der Zug nicht täglich fährt */
const bfName = (r) => r.z.zug + ' ' + r.z.nr + (bfTeil(r) ? ' · ' + bfTageKurz(r.z.tage) : '');

/* Gemeinsame Zeichnung für die Ansicht einer Betriebsstelle und die Gesamtstrecke.
   Zeit senkrecht nach unten, Betriebsstellen als senkrechte Linien (im deutschen Sprachraum üblich).
   d = { spalten, mitte (Index oder null), tA, tE, SP, titel, segs:[{r,c1,t1,c2,t2}], stubs:[{r,c,t,dir}], halte:[{r,c,t,bis}] } */
/* Breite, die die Zeichnung auf diesem Gerät höchstens füllen soll (Inhaltsbreite der Seite) */
const bfVerfuegbar = () => Math.min(document.documentElement.clientWidth, 992) - 62;
function bfZeichnung(d, info) {
  const { spalten, mitte, tA, tE } = d;
  const X0 = 50; const XR = 50; const PPM = 8; const OBEN = 10; const KOPF = 40;
  const SP = Math.max(d.SP, Math.floor((bfVerfuegbar() - X0 - XR) / spalten.length)); // wenige Betriebsstellen: Spalten aufweiten, bis die Breite gefüllt ist
  // Mit Kilometerangaben (d.kmPos) stehen die Spalten im Abstand ihrer Kilometer, wie im Mittellastfahrplan; sonst gleichmäßig
  const PKM = d.kmPos ? Math.max(24, Math.floor((bfVerfuegbar() - 2 * X0 - 2 * XR) / (d.kmPos[d.kmPos.length - 1] - d.kmPos[0]))) : 0;
  const breite = d.kmPos ? X0 + XR + 2 * 30 + (d.kmPos[d.kmPos.length - 1] - d.kmPos[0]) * PKM : X0 + spalten.length * SP + XR; const hoehe = OBEN + (tE - tA) * PPM + 12;
  const cx = (i) => (d.kmPos ? X0 + 30 + (d.kmPos[i] - d.kmPos[0]) * PKM : X0 + SP * (i + 0.5)); const y = (m) => OBEN + (m - tA) * PPM;
  const name = (s) => (bstById(s) ? bstById(s).name.replace(/^\S+\s+/, '') : s);
  const grundtext = info.textContent;

  // Kopfzeile: eigene Grafik, bleibt beim Scrollen oben stehen
  const kopf = svg('svg', { width: breite, height: KOPF, viewBox: '0 0 ' + breite + ' ' + KOPF, class: 'bf-svg', 'aria-hidden': 'true' });
  spalten.forEach((s, i) => {
    if (i === mitte) kopf.append(svg('rect', { x: cx(i) - SP / 2 + 6, y: 6, width: SP - 12, height: 28, class: 'bf-kopf-mitte' }));
    let km = bfKmText(s);
    if (km && s === 'adorf' && i > 0 && spalten[0] === 'adorf' && i === spalten.length - 1) km = '51,100'; // Ringende, wie im Mittellastfahrplan
    kopf.append(svg('text', { x: cx(i), y: km ? 20 : 25, 'text-anchor': 'middle', class: i === mitte ? 'bf-kopf bf-kopf-an' : 'bf-kopf' }, name(s)));
    if (km) kopf.append(svg('text', { x: cx(i), y: 32, 'text-anchor': 'middle', class: i === mitte ? 'bf-kopf-km bf-kopf-km-an' : 'bf-kopf-km' }, 'km ' + km));
  });

  const el = svg('svg', { viewBox: '0 0 ' + breite + ' ' + hoehe, width: breite, height: hoehe, class: 'bf-svg', role: 'img', 'aria-label': d.titel });
  // jede zweite Stunde leicht hinterlegt
  for (let hh = Math.floor(tA / 60); hh * 60 < tE; hh++) {
    if (hh % 2 === 0) continue;
    const a = Math.max(tA, hh * 60); const e = Math.min(tE, hh * 60 + 60);
    el.append(svg('rect', { x: X0, y: y(a), width: spalten.length * SP, height: (e - a) * PPM, class: 'bf-band' }));
  }
  // Zeitraster, Zeiten links und rechts
  for (let m = Math.ceil(tA / 10) * 10; m <= tE; m += 10) {
    const voll = m % 60 === 0; const halb = m % 30 === 0;
    const k = voll ? 'bf-zeit bf-zeit-std' : 'bf-zeit'; const txt = voll ? hhmm(m) : ':' + String(m % 60).padStart(2, '0');
    el.append(svg('line', { x1: X0 - 4, x2: breite - XR + 4, y1: y(m), y2: y(m), class: voll ? 'bf-std' : halb ? 'bf-halb' : 'bf-raster' }),
      svg('text', { x: X0 - 8, y: y(m) + 3.5, class: k, 'text-anchor': 'end' }, txt),
      svg('text', { x: breite - XR + 8, y: y(m) + 3.5, class: k, 'text-anchor': 'start' }, txt));
  }
  spalten.forEach((s, i) => {
    if (i === mitte) el.append(svg('rect', { x: cx(i) - 14, y: 0, width: 28, height: hoehe, class: 'bf-mitte' }));
    el.append(svg('line', { x1: cx(i), x2: cx(i), y1: 0, y2: hoehe, class: 'bf-spalte' }));
  });
  for (const hl of d.halte) {
    el.append(svg('line', { x1: cx(hl.c), x2: cx(hl.c), y1: y(Math.max(hl.t, tA)), y2: y(Math.min(hl.bis, tE)), class: 'bf-halt bf-' + bfArt(hl.r.z.zug), 'data-nr': hl.r.nr }));
  }

  // Hervorheben: angetippter Zug kräftig, alle anderen blass
  const fokus = (r) => {
    el.classList.add('bf-fokus');
    el.querySelectorAll('.bf-an').forEach((x) => x.classList.remove('bf-an'));
    el.querySelectorAll('[data-nr="' + r.nr + '"]').forEach((x) => x.classList.add('bf-an'));
    info.textContent = bfSagt(r) + '. Leere Stelle antippen hebt die Hervorhebung auf.';
    info.classList.remove('leise');
  };
  el.addEventListener('click', (e) => {
    if (e.target.closest('.bf-z')) return;
    el.classList.remove('bf-fokus');
    el.querySelectorAll('.bf-an').forEach((x) => x.classList.remove('bf-an'));
    info.textContent = grundtext; info.classList.add('leise');
  });
  const zugGruppe = (r, extra) => {
    const g = svg('g', { class: bfKlasse(r, extra), tabindex: 0, 'data-nr': r.nr }, svg('title', {}, bfSagt(r)));
    g.addEventListener('click', () => fokus(r));
    g.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); fokus(r); } });
    return g;
  };

  // Beschriftung entlang der Linie: nur dort, wo sie keine andere überdeckt
  const boxen = [];
  const frei = (b) => !boxen.some((o) => Math.abs(o.x - b.x) * 2 < o.w + b.w && Math.abs(o.y - b.y) * 2 < o.h + b.h);
  const beschrifte = (g, x1, y1, x2, y2, text, stellen) => {
    let wl = Math.atan2(y2 - y1, x2 - x1); if (wl > Math.PI / 2) wl -= Math.PI; if (wl < -Math.PI / 2) wl += Math.PI;
    const tw = text.length * 5.5 + 4; const th = 11; const c = Math.abs(Math.cos(wl)); const s = Math.abs(Math.sin(wl));
    for (const f of stellen) {
      const mx = x1 + (x2 - x1) * f; const my = y1 + (y2 - y1) * f;
      const b = { x: mx + Math.sin(wl) * 7, y: my - Math.cos(wl) * 7, w: c * tw + s * th, h: s * tw + c * th };
      if (!frei(b)) continue;
      boxen.push(b);
      g.append(svg('text', { x: mx, y: my - 3, class: 'bf-t', 'text-anchor': 'middle', transform: 'rotate(' + (wl * 180 / Math.PI).toFixed(1) + ' ' + mx + ' ' + my + ')' }, text));
      return;
    }
  };
  // Minuten an den Linienenden, in der Mitte mit Gleis. Mehrere Marken auf gleicher Höhe rücken nach außen.
  const ecken = {};
  const marke = (g, c, seite, t, r, mitGleis) => {
    const liste = ecken[c + ':' + seite] || (ecken[c + ':' + seite] = []);
    const yy = y(t) + 3; const gl = mitGleis && r.z.gleis ? ' Gl ' + r.z.gleis : '';
    const w = 11 + gl.length * 5;
    let off = 5; for (const b of liste) if (Math.abs(b.y - yy) < 9) off = Math.max(off, b.off + b.w + 3);
    liste.push({ y: yy, off, w });
    const tx = svg('text', { x: cx(c) + seite * off, y: yy, class: 'bf-min', 'text-anchor': seite > 0 ? 'start' : 'end' }, String(((t % 60) + 60) % 60).padStart(2, '0'));
    if (gl) tx.append(svg('tspan', { class: 'bf-min-gl' }, gl));
    g.append(tx);
  };

  const linien = svg('g', {}); const texte = svg('g', { class: 'bf-texte' });
  const segs = d.segs.slice().sort((a, b) => Math.min(a.t1, a.t2) - Math.min(b.t1, b.t2));
  for (const s of segs) {
    const x1 = cx(s.c1); const y1 = y(s.t1); const x2 = cx(s.c2); const y2 = y(s.t2);
    { const g = zugGruppe(s.r); g.append(svg('line', { x1, y1, x2, y2, class: 'bf-l' }), svg('line', { x1, y1, x2, y2, class: 'bf-treffer' })); linien.append(g); }
    const tg = svg('g', { class: bfKlasse(s.r, 'bf-beschr'), 'data-nr': s.r.nr });
    const r2 = x2 > x1 ? 1 : -1;
    marke(tg, s.c1, -r2, s.t1, s.r, s.c1 === mitte);
    marke(tg, s.c2, r2, s.t2, s.r, s.c2 === mitte);
    beschrifte(tg, x1, y1, x2, y2, bfName(s.r), [0.5, 0.36, 0.64, 0.24, 0.76]);
    texte.append(tg);
  }
  for (const s of d.stubs) {
    const x1 = cx(s.c); const yy = y(s.t); const x2 = x1 + s.dir * SP * 0.4;
    { const g = zugGruppe(s.r, 'bf-offen'); g.append(svg('line', { x1, y1: yy, x2, y2: yy, class: 'bf-l' }), svg('line', { x1, y1: yy, x2, y2: yy, class: 'bf-treffer' })); linien.append(g); }
    const tg = svg('g', { class: bfKlasse(s.r, 'bf-offen bf-beschr'), 'data-nr': s.r.nr });
    marke(tg, s.c, -s.dir, s.t, s.r, s.c === mitte);
    beschrifte(tg, x1, yy, x2, yy, bfName(s.r), [0.55]);
    texte.append(tg);
  }
  el.append(linien, texte);
  const wrap = h('div', { class: 'bf-wrap' }, h('div', { class: 'bf-kopfzeile' }, kopf), el);
  return { wrap, cx };
}
function bfTagWahl() {
  return h('div', { class: 'fp-wahl', role: 'group', 'aria-label': 'Verkehrstag' },
    [[null, 'Alle Tage']].concat(BF_TAGE.map((t, i) => [i, t])).map(([k, text]) =>
      h('button', { type: 'button', class: 'fp-knopf', 'aria-pressed': String(bfTag === k), onclick: () => { bfTag = k; render(); } }, text)));
}
function bfLegende() {
  return h('div', { class: 'bf-legende' },
    h('span', { class: 'bf-ice' }, h('i', {}), 'ICE'), h('span', { class: 'bf-nv' }, h('i', {}), 'Nahverkehr'), h('span', { class: 'bf-gz' }, h('i', {}), 'Güter, Lok- und Dienstfahrten'),
    h('span', { class: 'bf-haltz' }, h('i', {}), 'Aufenthalt'),
    bfTag == null ? h('span', { class: 'bf-teil' }, h('i', {}), 'nicht täglich, Verkehrstag steht am Zug') : null,
    h('span', { class: 'bf-offen' }, h('i', {}), 'Nachbar ohne Fahrplan oder Zug dort nicht gefunden'));
}
function bfHinweisTage() {
  return bfTag == null
    ? 'Alle Verkehrstage liegen übereinander. Wähle einen Tag, dann siehst du nur die Züge dieses Tages. '
    : 'Gezeigt sind nur Züge, die am ' + BF_TAGE_LANG[bfTag] + ' verkehren. W gilt als Montag bis Samstag, S als Sonntag. Klammerzusätze wie „(Mi)“ sind in den Unterlagen nicht erklärt und werden nicht ausgewertet. ';
}
const BF_HINWEIS = 'Fachlich heißt die Darstellung Bildliche Übersicht aus Zeit-Weg-Linien. An den Linienenden stehen die Minuten, an der gewählten Betriebsstelle dazu das Gleis. Beschriftungen, die sich überdecken würden, sind weggelassen: Zug antippen zeigt alle Angaben und hebt den Zug hervor. Die Linien entstehen aus den Tabellen (gleiche Zugnummer an der Nachbarstelle, 1 bis 40 Minuten Fahrzeit). ';

function bildBlock(b, tabellen) {
  const w = bfWahl[b.id] || (bfWahl[b.id] = {});
  const knopf = (text, an, fn) => h('button', { type: 'button', class: 'fp-knopf', 'aria-pressed': String(an), onclick: fn }, text);
  const wahl = [];
  const t = fpGewaehlt(b, tabellen);
  const quelle = istMittellast(t) ? 'mittellast' : 'uebung';
  wahl.push(fahrplanOrdner(b, tabellen, t), h('p', { class: 'fp-aktiv' }, (quelle === 'mittellast' ? 'Mittellastfahrplan 2012' : 'Übungsfahrplan') + ' · ' + fpFenster(t.fenster) + ' · ' + fpTage(t, tabellen.filter((x) => x.fenster === t.fenster && istMittellast(x) === istMittellast(t)))));
  let fenster = t.fenster;
  if (fenster === 'ganztägig') {
    const opts = [];
    for (const n of BF_SEITEN[b.id].flat()) for (const x of daten.fahrplaene || []) if (x.betriebsstelle === n && x.fenster !== 'ganztägig' && !/Mittellast/.test(x.fenster) && !opts.includes(x.fenster)) opts.push(x.fenster);
    fenster = opts.includes(w.fenster) ? w.fenster : opts[0] || '09–11 Uhr';
    wahl.push(h('div', { class: 'fp-wahl', role: 'group', 'aria-label': 'Ausschnitt' }, opts.map((o) => knopf(o, o === fenster, () => { w.fenster = o; render(); }))));
  }
  wahl.push(bfTagWahl());
  const info = h('p', { class: 'bf-info leise' }, 'Zug antippen für Einzelheiten.');
  const grafik = bildfahrplan(b, t, quelle, fenster, info);
  setTimeout(() => { grafik.wrap.scrollLeft = Math.max(0, grafik.mitteX - grafik.wrap.clientWidth / 2); }, 0);
  return h('div', { class: 'bf' }, wahl,
    grafik.leer ? h('p', { class: 'leer' }, 'Dieser Fahrplan enthält am ' + BF_TAGE_LANG[bfTag] + ' keine Züge.') : null,
    grafik.leer ? null : vollbildKnopf(grafik.wrap, info, 'Bildfahrplan ' + b.name),
    grafik.wrap, info,
    h('p', { class: 'klein' }, h('button', { class: 'knopf', type: 'button', onclick: zeigeGesamt }, 'Gesamtstrecke ansehen')),
    bfLegende(),
    h('p', { class: 'leise klein' }, grafik.verbunden + ' Fahrten verbunden, ' + grafik.offen + ' ohne Gegenstelle. ' + bfHinweisTage() + BF_HINWEIS
      + (quelle === 'mittellast' ? 'Mittellastfahrplan 2012: Adorf, Hörsel und Langmoor aus den Fahrplantabellen; Tessin und Schönhausen aus den Minuten in der Grafik, dort ohne Gleisangabe. Für den Nebenring gibt es keinen Mittellastfahrplan.' : '')));
}
function bildfahrplan(b, t, quelle, fenster, info) {
  const id = b.id; const [links, rechts] = BF_SEITEN[id];
  const spalten = links.slice().reverse().concat([id], rechts); const mitte = spalten.indexOf(id);
  const fm = /^(\d{1,2})–(\d{1,2})/.exec(fenster) || [0, 9, 11];
  const tA = +fm[1] * 60 - 6; const tE = +fm[2] * 60 + 6;
  const sp = {}; spalten.forEach((s, i) => { sp[s] = i; });
  const nz = {}; for (const s of spalten) if (s !== id) nz[s] = bfZeilen(s, quelle, fenster);
  const mz = bfZeilen(id, quelle, fenster, t);
  const segs = []; const offen = []; const balken = []; const gesehen = new Set();
  for (const r of mz) {
    for (const ev of bfEreignisse(r)) {
      if (ev.t < tA || ev.t > tE) continue;
      if (ev.bis != null && ev.bis >= ev.t) balken.push({ r, ev });
      if (ev.ein && r.von && r.von in sp) {
        const k = (nz[r.von] || []).filter((x) => x.nr === r.nr && x.nach === id).map((x) => ({ x, m: bfAb(x) })).filter((q) => q.m != null && ev.t - q.m > 0 && ev.t - q.m <= 40).sort((a, c) => c.m - a.m)[0];
        const key = 'e' + r.nr + r.von + ev.t + r.z.tage + r.z.gleis;
        if (!gesehen.has(key)) { gesehen.add(key); if (k) segs.push({ r, von: r.von, t1: k.m, nach: id, t2: ev.t }); else offen.push({ r, ort: r.von, t: ev.t }); }
      }
      if (ev.aus && r.nach && r.nach in sp) {
        const k = (nz[r.nach] || []).filter((x) => x.nr === r.nr && x.von === id).map((x) => ({ x, m: bfAn(x) })).filter((q) => q.m != null && q.m - ev.t > 0 && q.m - ev.t <= 40).sort((a, c) => a.m - c.m)[0];
        const key = 'a' + r.nr + r.nach + ev.t + r.z.tage + r.z.gleis;
        if (!gesehen.has(key)) { gesehen.add(key); if (k) segs.push({ r, von: id, t1: ev.t, nach: r.nach, t2: k.m }); else offen.push({ r, ort: r.nach, t: ev.t }); }
      }
    }
  }
  const z = bfZeichnung({
    spalten, mitte, tA, tE, SP: 150,
    titel: 'Bildfahrplan ' + b.name + ' mit Nachbarbahnhöfen, ' + fenster + (bfTag == null ? '' : ', ' + BF_TAGE_LANG[bfTag]),
    segs: segs.map((s) => ({ r: s.r, c1: sp[s.von], t1: s.t1, c2: sp[s.nach], t2: s.t2 })),
    stubs: offen.map((o) => ({ r: o.r, c: mitte, t: o.t, dir: sp[o.ort] < mitte ? -1 : 1 })),
    halte: balken.map(({ r, ev }) => ({ r, c: mitte, t: ev.t, bis: ev.bis })),
  }, info);
  return { wrap: z.wrap, verbunden: segs.length, offen: offen.length, mitteX: z.cx(mitte), leer: !mz.length && bfTag != null };
}

/* ---------- Gleisbelegung: welcher Zug steht wann auf welchem Gleis ---------- */
/* Aus den Tabellen: Halt von An bis Ab, bei nur An oder nur Ab ein kurzer Block, Durchfahrt als gestrichelte Linie. */
const gbWahl = {};
function gleisBlock(b, tabellen) {
  const w = gbWahl[b.id] || (gbWahl[b.id] = {});
  const liste = tabellen.filter((t) => !/Mittellast/.test(t.fenster) && t.zeilen.some((z) => z.gleis));
  if (!liste.length) return leer('Für diese Betriebsstelle stehen in den Tabellen keine Gleisangaben.', true);
  const t = liste.find((x) => x.id === fpAuswahl[b.id]) || liste[0];
  const wahl = [];
  wahl.push(fahrplanOrdner(b, liste, t), h('p', { class: 'fp-aktiv' }, 'Übungsfahrplan · ' + fpFenster(t.fenster) + ' · ' + fpTage(t, liste.filter((x) => x.fenster === t.fenster))));
  wahl.push(bfTagWahl());
  const info = h('p', { class: 'bf-info leise' }, 'Block antippen für Einzelheiten.');
  const grundtext = info.textContent;
  const bl = []; const gesehen = new Set();
  for (const z of bfFaehrt(t.tage) ? t.zeilen : []) {
    if (!z.gleis || !bfFaehrt(z.tage)) continue;
    const an = tmin(z.an); const ab = tmin(z.ab); const abK = tminK(z.ab); const du = tmin(z.durch) != null ? tmin(z.durch) : (z.an === 'durch' ? ab : null);
    let t1 = null; let t2 = null; let art = 'halt';
    if (du != null) { t1 = t2 = du; art = 'durch'; } else if (an != null && ab != null) { t1 = an; t2 = ab; } else if (an != null) { t1 = an; t2 = abK != null ? abK : an; } else if (ab != null) { t1 = t2 = ab; }
    if (t1 == null) continue;
    const key = [z.nr, z.gleis, t1, t2, z.tage].join('|'); if (gesehen.has(key)) continue; gesehen.add(key);
    bl.push({ r: { z, nr: z.nr }, gleis: String(z.gleis), t1, t2, art });
  }
  // Ein einzelner Punkt, der schon als Ende (oder Anfang) eines Halts desselben Zuges auf demselben Gleis vorkommt, ist doppelt
  for (let i = bl.length - 1; i >= 0; i--) { const p = bl[i]; if (p.art === 'halt' && p.t1 === p.t2 && bl.some((q) => q !== p && q.art === 'halt' && q.t1 !== q.t2 && q.r.nr === p.r.nr && q.gleis === p.gleis && (q.t2 === p.t1 || q.t1 === p.t1))) bl.splice(i, 1); }
  if (!bl.length) return h('div', { class: 'bf' }, wahl, h('p', { class: 'leer' }, 'In diesem Fahrplan ist am ' + (bfTag == null ? 'gewählten Tag' : BF_TAGE_LANG[bfTag]) + ' kein Zug mit Gleisangabe eingetragen.'));
  const gleise = [...new Set(bl.map((x) => x.gleis))].sort((a, c) => parseInt(a, 10) - parseInt(c, 10));
  const ci = {}; gleise.forEach((g, i) => { ci[g] = i; });
  if (bfTag != null) { // Überschneidungen auf dem selben Gleis markieren
    for (const a of bl) for (const c of bl) if (a !== c && a.gleis === c.gleis && a.art !== 'durch' && c.art !== 'durch' && a.r.nr !== c.r.nr && a.t1 < c.t2 && c.t1 < a.t2) a.konflikt = true;
  }
  const tA = Math.floor((Math.min(...bl.map((x) => x.t1)) - 3) / 10) * 10; const tE = Math.ceil((Math.max(...bl.map((x) => x.t2)) + 3) / 10) * 10;
  const X0 = 48; const KOPF = 34; const PPM = 10; const OBEN = 8;
  const CW = Math.max(84, Math.floor((bfVerfuegbar() - X0 - 8) / gleise.length)); // wenige Gleise: Spalten aufweiten
  const BH = Math.min(CW - 12, 150) / 2; // halbe Blockbreite
  const breite = X0 + gleise.length * CW + 8; const hoehe = OBEN + (tE - tA) * PPM + 10;
  const cx = (i) => X0 + CW * (i + 0.5); const y = (m) => OBEN + (m - tA) * PPM;
  const kopf = svg('svg', { width: breite, height: KOPF, viewBox: '0 0 ' + breite + ' ' + KOPF, class: 'bf-svg', 'aria-hidden': 'true' });
  gleise.forEach((g, i) => kopf.append(svg('text', { x: cx(i), y: 22, 'text-anchor': 'middle', class: 'bf-kopf' }, 'Gleis ' + g)));
  const el = svg('svg', { viewBox: '0 0 ' + breite + ' ' + hoehe, width: breite, height: hoehe, class: 'bf-svg', role: 'img', 'aria-label': 'Gleisbelegung ' + b.name + ', ' + t.fenster });
  gleise.forEach((g, i) => { if (i % 2 === 0) el.append(svg('rect', { x: X0 + CW * i, y: 0, width: CW, height: hoehe, class: 'bf-band' })); });
  for (let m = tA; m <= tE; m += 10) {
    const voll = m % 60 === 0;
    el.append(svg('line', { x1: X0 - 4, x2: breite - 8, y1: y(m), y2: y(m), class: voll ? 'bf-std' : 'bf-raster' }), svg('text', { x: X0 - 8, y: y(m) + 3.5, class: voll ? 'bf-zeit bf-zeit-std' : 'bf-zeit', 'text-anchor': 'end' }, hhmm(m)));
  }
  const fokus = (r) => {
    el.classList.add('bf-fokus'); el.querySelectorAll('.bf-an').forEach((x) => x.classList.remove('bf-an'));
    el.querySelectorAll('[data-nr="' + r.nr + '"]').forEach((x) => x.classList.add('bf-an'));
    info.textContent = bfSagt(r) + '. Leere Stelle antippen hebt die Hervorhebung auf.'; info.classList.remove('leise');
  };
  el.addEventListener('click', (e) => { if (e.target.closest('.bf-z')) return; el.classList.remove('bf-fokus'); el.querySelectorAll('.bf-an').forEach((x) => x.classList.remove('bf-an')); info.textContent = grundtext; info.classList.add('leise'); });
  for (const x of bl.sort((a, c) => a.t1 - c.t1)) {
    const g = svg('g', { class: bfKlasse(x.r, x.konflikt ? 'gb-konflikt' : ''), tabindex: 0, 'data-nr': x.r.nr }, svg('title', {}, bfSagt(x.r) + (x.konflikt ? ' · überschneidet sich auf diesem Gleis mit einem anderen Zug' : '')));
    const mx = cx(ci[x.gleis]); const name = x.r.z.zug + ' ' + x.r.z.nr;
    if (x.art === 'durch') {
      g.append(svg('line', { x1: mx - BH, x2: mx + BH, y1: y(x.t1), y2: y(x.t1), class: 'gb-durch' }), svg('line', { x1: mx - BH, x2: mx + BH, y1: y(x.t1), y2: y(x.t1), class: 'bf-treffer' }), svg('text', { x: mx, y: y(x.t1) - 3, class: 'gb-dtext', 'text-anchor': 'middle' }, name + ' durch'));
    } else {
      const hh = Math.max(14, (x.t2 - x.t1) * PPM); const y1 = x.t1 === x.t2 ? y(x.t1) - hh / 2 : y(x.t1);
      g.append(svg('rect', { x: mx - BH, y: y1, width: BH * 2, height: hh, rx: 2, class: 'gb-block' }), svg('text', { x: mx, y: y1 + 10, class: 'gb-text', 'text-anchor': 'middle' }, name));
      if (hh >= 26) g.append(svg('text', { x: mx, y: y1 + 21, class: 'gb-text gb-text2', 'text-anchor': 'middle' }, x.t1 === x.t2 ? hhmm(x.t1) : hhmm(x.t1) + '–' + hhmm(x.t2)));
    }
    g.addEventListener('click', () => fokus(x.r));
    g.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); fokus(x.r); } });
    el.append(g);
  }
  const gwrap = h('div', { class: 'bf-wrap' }, h('div', { class: 'bf-kopfzeile' }, kopf), el);
  return h('div', { class: 'bf' }, wahl,
    vollbildKnopf(gwrap, info, 'Gleisbelegung ' + b.name), gwrap, info,
    h('div', { class: 'bf-legende' },
      h('span', { class: 'bf-ice' }, h('i', {}), 'ICE'), h('span', { class: 'bf-nv' }, h('i', {}), 'Nahverkehr'), h('span', { class: 'bf-gz' }, h('i', {}), 'Güter, Lok- und Dienstfahrten'),
      bfTag == null ? h('span', { class: 'bf-teil' }, h('i', {}), 'nicht täglich (blasser)') : h('span', { class: 'gb-leg-k' }, h('i', {}), 'Überschneidung auf dem Gleis')),
    h('p', { class: 'leise klein' }, bl.length + ' Einträge. Ein Block reicht von der Ankunft bis zur Abfahrt. Ein kurzer Block steht für einen Zug, bei dem die Tabelle nur Ankunft oder nur Abfahrt nennt, die gestrichelte Linie für eine Durchfahrt. ' + bfHinweisTage()
      + (bfTag != null ? 'Überschneidungen sind rechnerisch aus den Tabellenzeiten ermittelt und kein Beleg für einen Fehler, die Tabellen enthalten teils widersprüchliche Zeiten. ' : 'Alle Verkehrstage liegen übereinander, deshalb können sich Blöcke überlagern. ') + 'Quelle: Fahrplan für Zugmeldestelle, Datei „' + (t.datei || '') + '“.'));
}
/* ---------- Bildfahrplan: Gesamtstrecke ---------- */
/* Ein Ring wird aufgeschnitten: Adorf steht links und rechts. Aufenthalte erscheinen an beiden Adorf-Spalten, wo der Zug dort ankommt oder abfährt. */
const BF_RINGE = {
  haupt: { name: 'Hauptring', spalten: ['adorf', 'tessin', 'schoenhausen', 'langmoor', 'hoersel', 'adorf'] },
  neben: { name: 'Nebenring', spalten: ['adorf', 'carolafels', 'neben', 'muehlbach', 'tessin', 'adorf'] },
};
const bfGesamt = { ring: 'haupt', quelle: 'uebung', fenster: null };
function bfFensterListe(quelle) {
  const f = [];
  for (const t of daten.fahrplaene || []) {
    if (t.fenster === 'ganztägig' || (quelle === 'mittellast') !== /Mittellast/.test(t.fenster)) continue;
    if (!f.includes(t.fenster)) f.push(t.fenster);
  }
  return f.sort((a, c) => parseInt(a, 10) - parseInt(c, 10));
}
function bildfahrplanGesamt(ring, quelle, fenster, info) {
  const cols = ring.spalten; const n = cols.length;
  const fm = /^(\d{1,2})–(\d{1,2})/.exec(fenster) || [0, 9, 11];
  const tA = +fm[1] * 60 - 6; const tE = +fm[2] * 60 + 6;
  const rows = {}; for (const s of new Set(cols)) rows[s] = bfZeilen(s, quelle, fenster);
  const segs = []; const stubs = []; const halte = [];
  for (let i = 0; i < n - 1; i++) {
    for (const [io, id] of [[i, i + 1], [i + 1, i]]) {
      const o = cols[io]; const d = cols[id]; const gesehen = new Set();
      const deps = []; const arrs = [];
      for (const r of rows[o]) for (const ev of bfEreignisse(r)) if (ev.aus && r.nach === d) { const k = 'd' + r.nr + '|' + ev.t + '|' + r.z.tage + '|' + r.z.gleis; if (!gesehen.has(k)) { gesehen.add(k); deps.push({ r, t: ev.t }); } }
      for (const r of rows[d]) for (const ev of bfEreignisse(r)) if (ev.ein && r.von === o) { const k = 'a' + r.nr + '|' + ev.t + '|' + r.z.tage + '|' + r.z.gleis; if (!gesehen.has(k)) { gesehen.add(k); arrs.push({ r, t: ev.t, benutzt: false }); } }
      deps.sort((a, c) => a.t - c.t);
      for (const dp of deps) {
        const a = arrs.filter((q) => !q.benutzt && q.r.nr === dp.r.nr && q.t - dp.t > 0 && q.t - dp.t <= 40).sort((p, q) => p.t - q.t)[0];
        if (a) { a.benutzt = true; if (a.t >= tA && dp.t <= tE) segs.push({ r: dp.r, c1: io, t1: dp.t, c2: id, t2: a.t }); } else if (dp.t >= tA && dp.t <= tE) stubs.push({ r: dp.r, c: io, t: dp.t, dir: id > io ? 1 : -1 });
      }
      for (const a of arrs) if (!a.benutzt && a.t >= tA && a.t <= tE) stubs.push({ r: a.r, c: id, t: a.t, dir: io > id ? 1 : -1 });
    }
  }
  cols.forEach((s, i) => {
    const nb = [cols[i - 1], cols[i + 1]];
    for (const r of rows[s]) for (const ev of bfEreignisse(r)) {
      if (ev.bis == null || ev.bis < ev.t || ev.t > tE || ev.bis < tA) continue;
      if (!nb.includes(r.von) && !nb.includes(r.nach)) continue;
      halte.push({ r, c: i, t: ev.t, bis: ev.bis });
    }
  });
  const kmPos = cols.every((c, i) => bfKmWert(c, i, n) !== null) ? cols.map((c, i) => bfKmWert(c, i, n)) : null;
  const z = bfZeichnung({ spalten: cols, mitte: null, tA, tE, SP: 132, kmPos, titel: 'Bildfahrplan ' + ring.name + ', ' + fenster + (bfTag == null ? '' : ', ' + BF_TAGE_LANG[bfTag]), segs, stubs, halte }, info);
  const fehlen = [...new Set(cols)].filter((s) => !rows[s].length).map((s) => (bstById(s) ? bstById(s).name.replace(/^\S+\s+/, '') : s));
  return { wrap: z.wrap, verbunden: segs.length, offen: stubs.length, fehlen };
}
function zeigeGesamt() { zustand.seite = 'bildfahrplan'; render(); window.scrollTo(0, 0); }
function seiteGesamt() {
  const w = bfGesamt;
  const hatM = (daten.fahrplaene || []).some((t) => /Mittellast/.test(t.fenster));
  const quelle = w.quelle === 'mittellast' && hatM ? 'mittellast' : 'uebung';
  const fl = bfFensterListe(quelle);
  const fenster = fl.includes(w.fenster) ? w.fenster : fl[0];
  const ring = BF_RINGE[w.ring] || BF_RINGE.haupt;
  const knopf = (text, an, fn) => h('button', { type: 'button', class: 'fp-knopf', 'aria-pressed': String(an), onclick: fn }, text);
  const gruppe = (label, knoepfe) => h('div', { class: 'fp-wahl', role: 'group', 'aria-label': label }, knoepfe);
  const info = h('p', { class: 'bf-info leise' }, 'Zug antippen für Einzelheiten.');
  const grafik = fenster ? bildfahrplanGesamt(ring, quelle, fenster, info) : null;
  return h('div', { class: 'bf' },
    h('h1', { style: 'margin-bottom:.4rem' }, 'Bildfahrplan Gesamtstrecke'),
    h('p', { class: 'leise klein' }, h('a', { href: '?', onclick: (e) => { e.preventDefault(); zustand.seite = null; render(); window.scrollTo(0, 0); } }, '← Zurück zur Übersicht')),
    gruppe('Ring', Object.entries(BF_RINGE).map(([k, r]) => knopf(r.name, r === ring, () => { w.ring = k; render(); }))),
    hatM ? gruppe('Quelle', [['uebung', 'Übungsfahrplan'], ['mittellast', 'Mittellast 2012']].map(([k, text]) => knopf(text, quelle === k, () => { w.quelle = k; w.fenster = null; render(); }))) : null,
    fl.length ? gruppe('Zeitfenster', fl.map((f) => knopf(f.replace(/ · Mittellast/, ''), f === fenster, () => { w.fenster = f; render(); }))) : null,
    bfTagWahl(),
    grafik && grafik.fehlen.length ? h('p', { class: 'leer' }, 'In diesem Zeitfenster liegt kein Fahrplan vor für: ' + grafik.fehlen.join(', ') + '. Dort bleibt die Spalte leer.') : null,
    grafik ? vollbildKnopf(grafik.wrap, info, 'Bildfahrplan ' + ring.name) : null,
    grafik ? vollbildKnopf(grafik.wrap, info, 'Bildfahrplan ' + ring.name) : null,
    grafik ? grafik.wrap : leer('Für diese Quelle gibt es keinen Fahrplan.', false),
    info,
    bfLegende(),
    grafik ? h('p', { class: 'leise klein' }, grafik.verbunden + ' Fahrten zwischen zwei Betriebsstellen verbunden, ' + grafik.offen + ' ohne Gegenstelle. Der Ring ist aufgeschnitten, Adorf steht links und rechts. Beim Hauptring stehen die Spalten im Abstand der Kilometer, beim Nebenring gleich weit auseinander. ' + bfHinweisTage() + BF_HINWEIS
      + (quelle === 'mittellast' ? 'Mittellastfahrplan 2012: Adorf, Hörsel und Langmoor aus den Fahrplantabellen, Tessin und Schönhausen aus den Minuten in der Grafik (ohne Gleisangabe). Die Streckenblockstellen (SBK) zwischen Hörsel und Adorf fehlen noch.' : '')) : null);
}

/* ---------- Reiter 3: Störsuche ---------- */
function passtBetriebsart(stoerung, bst) {
  if (!stoerung.betriebsart) return true;
  return betriebsart[bst.strecke] === stoerung.betriebsart;
}
/* Vorlagen: Fehlerbilder, die für alle Elemente einer Art gelten (z. B. alle Weichen im GS III), statt für ein einzelnes Element */
const vorlagenFuer = (bst, typ) => (daten.vorlagen || []).filter((v) => v.elementtyp === typ && passtBetriebsart(v, bst) && (!v.betriebsstellen || v.betriebsstellen.includes(bst.id)));
const stoerungById = (id) => daten.stoerungen.find((s) => s.id === id) || (daten.vorlagen || []).find((v) => v.id === id);
function auswahl(label, wert, optionen, beiAenderung, gesperrt, platzhalter) {
  const id = 'w-' + label.replace(/\W/g, '');
  return h('label', { for: id },
    h('span', {}, label),
    h('select', { id, disabled: gesperrt, onchange: (e) => beiAenderung(e.target.value) },
      h('option', { value: '' }, platzhalter),
      optionen.map((o) => h('option', { value: o.value, selected: o.value === wert }, o.text))));
}

function seiteStoersuche() {
  const raum = raumById(zustand.raum);
  if (!bstById(zustand.bst)) zustand.bst = raum ? raum.betriebsstellen[0] : '';
  const bst = bstById(zustand.bst);

  const schalter = h('div', { class: 'betriebsart' }, daten.betriebsarten.map((g) => h('fieldset', {},
    h('legend', {}, g.name),
    h('div', { class: 'schalter' }, g.optionen.map((o) => h('label', {},
      h('input', { type: 'radio', name: 'ba-' + g.id, value: o.id, checked: betriebsart[g.id] === o.id,
        onchange: () => { betriebsart[g.id] = o.id; localStorage.setItem(BETRIEBSART_KEY, JSON.stringify(betriebsart)); zustand.stoerung = ''; render(); } }),
      h('span', {}, o.name)))))));

  const eigene = raum ? raum.betriebsstellen : [];
  const bstOptionen = [
    ...eigene.map((id) => ({ value: id, text: bstById(id).name + ' (hier)' })),
    ...daten.betriebsstellen.filter((b) => !eigene.includes(b.id)).map((b) => ({ value: b.id, text: b.name }))
  ];
  const elemente = bst ? daten.elemente.filter((e) => e.betriebsstelle === bst.id) : [];
  const typen = ELEMENTTYPEN.filter((t) => elemente.some((e) => e.typ === t));
  if (!typen.includes(zustand.typ)) zustand.typ = typen.length === 1 ? typen[0] : '';
  const elOfTyp = elemente.filter((e) => e.typ === zustand.typ);
  if (!elOfTyp.some((e) => e.id === zustand.element)) zustand.element = elOfTyp.length === 1 ? elOfTyp[0].id : '';
  const stoerungen = bst ? [...daten.stoerungen.filter((s) => s.element === zustand.element && passtBetriebsart(s, bst)), ...(zustand.element ? vorlagenFuer(bst, zustand.typ) : [])] : [];
  if (!stoerungen.some((s) => s.id === zustand.stoerung)) zustand.stoerung = stoerungen.length === 1 ? stoerungen[0].id : '';

  const setze = (feld) => (v) => {
    zustand[feld] = v;
    const reihe = ['bst', 'typ', 'element', 'stoerung'];
    for (const f of reihe.slice(reihe.indexOf(feld) + 1)) zustand[f] = '';
    render();
  };

  const schritt = (fertig, gesperrt, inhalt) => h('li', { class: fertig ? 'gewaehlt' : gesperrt ? 'gesperrt' : '' }, inhalt);
  const stoerung = stoerungById(zustand.stoerung);

  const trefferBox = h('div', { class: 'treffer', 'aria-live': 'polite' });
  zeigeTreffer(trefferBox);
  const suche = h('div', { class: 'suche' },
    h('label', { class: 'feld', for: 'suche' }, h('span', {}, 'Direkt suchen'),
      h('input', { type: 'search', id: 'suche', value: zustand.suche, autocomplete: 'off', placeholder: 'z. B. F004, +K050 oder Weiche 4',
        oninput: (e) => { zustand.suche = e.target.value; zeigeTreffer(trefferBox); } })),
    trefferBox);

  return h('div', {},
    h('h1', { style: 'margin-bottom:.8rem' }, 'Störung eingrenzen'),
    'wakeLock' in navigator ? h('p', { class: 'leise klein', style: 'margin:-.5rem 0 .8rem' }, 'Der Bildschirm bleibt an, solange die Störsuche offen ist.') : null,
    schalter,
    suche,
    h('p', { class: 'leise klein', style: 'margin:.2rem 0 .8rem' }, 'Oder Schritt für Schritt auswählen:'),
    h('ol', { class: 'schritte' },
      schritt(!!bst, false, auswahl('Betriebsstelle', zustand.bst, bstOptionen, setze('bst'), false, 'Betriebsstelle wählen')),
      schritt(!!zustand.typ, !bst, [
        auswahl('Elementart', zustand.typ, typen.map((t) => ({ value: t, text: t })), setze('typ'), !bst || !typen.length, 'Elementart wählen'),
        bst && !typen.length ? leer('Für ' + bst.kuerzel + ' sind noch keine Elemente erfasst.', true) : null]),
      schritt(!!zustand.element, !zustand.typ, auswahl('Element', zustand.element, elOfTyp.map((e) => ({ value: e.id, text: e.name })), setze('element'), !zustand.typ, 'Element wählen')),
      schritt(!!zustand.stoerung, !zustand.element, [
        auswahl('Fehlerbild', zustand.stoerung, stoerungen.map((s) => ({ value: s.id, text: s.fehlerbild })), setze('stoerung'), !zustand.element || !stoerungen.length, 'Was ist zu beobachten?'),
        zustand.element && !stoerungen.length ? leer('Für dieses Element ist in der gewählten Betriebsart noch kein Fehlerbild hinterlegt.', true) : null])),
    stoerung ? befund(stoerung, bst) : null,
    bst ? gleisplanBlock(bst, false) : null);
}

/* Suchfeld: findet Störungen über Sicherung, Klappe, Element, Fehlerbild, Ursache und Betriebsstelle */
const norm = (t) => String(t || '').toLowerCase().replace(/\s+/g, '');
function zeigeTreffer(box) {
  const q = norm(zustand.suche);
  box.replaceChildren();
  if (q.length < 2) return;
  const optionName = (id) => daten.betriebsarten.flatMap((g) => g.optionen).find((o) => o.id === id)?.name;

  const stoer = daten.stoerungen.map((s) => {
    const el = elementById(s.element);
    if (!el) return null;
    const bst = bstById(el.betriebsstelle);
    const nr = s.klappe || el.klappe || '';
    const heu = [s.fehlerbild, s.ursache, s.betriebsmittel, nr, el.name, el.typ, bst?.name, bst?.kuerzel, bst?.ril100].map(norm);
    return heu.some((x) => x.includes(q)) ? { s, el, bst, nr } : null;
  }).filter(Boolean).slice(0, 25);

  const klappen = daten.klappen.filter((k) => norm(k.nr).includes(q)).slice(0, 10);
  const vor = (daten.vorlagen || []).filter((v) => [v.fehlerbild, v.anzeige, v.elementtyp, v.ursache, v.massnahme].map(norm).some((x) => x.includes(q))).slice(0, 15);

  if (!stoer.length && !klappen.length && !vor.length) {
    box.append(h('p', { class: 'leer' }, daten.stoerungen.length + (daten.vorlagen || []).length
      ? 'Nichts gefunden für „' + zustand.suche.trim() + '“. Prüfe die Schreibweise oder wähle unten Schritt für Schritt.'
      : 'Es sind noch keine Störungen erfasst, darum findet die Suche noch nichts.'));
    return;
  }

  if (stoer.length) box.append(h('ul', { class: 'trefferliste' }, stoer.map(({ s, el, bst, nr }) => h('li', {},
    h('button', { type: 'button', onclick: () => waehleTreffer(s, el) },
      h('strong', {}, s.fehlerbild || 'ohne Fehlerbild'),
      h('span', {}, [el.name, bst?.kuerzel, nr, s.betriebsmittel, s.betriebsart ? 'nur ' + optionName(s.betriebsart) : ''].filter(Boolean).join(', ')))))));

  if (vor.length) box.append(h('ul', { class: 'trefferliste' }, vor.map((v) => h('li', {},
    h('button', { type: 'button', onclick: () => waehleVorlage(v) },
      h('strong', {}, v.fehlerbild || 'ohne Fehlerbild'),
      h('span', {}, ['Elementart ' + v.elementtyp, v.betriebsart ? 'nur ' + optionName(v.betriebsart) : ''].filter(Boolean).join(', ')))))));

  if (klappen.length) box.append(h('ul', { class: 'trefferliste' }, klappen.map((k) => {
    const raum = raumById(k.raum);
    const anzahl = daten.elemente.filter((e) => e.klappe === k.nr).length;
    return h('li', {}, h('div', { class: 'treffer-klappe' },
      h('strong', {}, 'Klappe ' + k.nr),
      h('span', {}, [raum ? raum.name : 'Raum nicht zugeordnet', k.lage, anzahl ? anzahl + (anzahl === 1 ? ' Element' : ' Elemente') : ''].filter(Boolean).join(', '))));
  })));
}
function waehleTreffer(s, el) {
  if (s.betriebsart) {
    const gruppe = daten.betriebsarten.find((g) => g.optionen.some((o) => o.id === s.betriebsart));
    if (gruppe && betriebsart[gruppe.id] !== s.betriebsart) {
      betriebsart[gruppe.id] = s.betriebsart;
      localStorage.setItem(BETRIEBSART_KEY, JSON.stringify(betriebsart));
    }
  }
  zustand.bst = el.betriebsstelle; zustand.typ = el.typ; zustand.element = el.id; zustand.stoerung = s.id;
  zustand.suche = '';
  render();
  document.querySelector('.befund')?.scrollIntoView({ block: 'start' });
}

function waehleVorlage(v) {
  if (v.betriebsart) {
    const gruppe = daten.betriebsarten.find((g) => g.optionen.some((o) => o.id === v.betriebsart));
    if (gruppe && betriebsart[gruppe.id] !== v.betriebsart) {
      betriebsart[gruppe.id] = v.betriebsart;
      localStorage.setItem(BETRIEBSART_KEY, JSON.stringify(betriebsart));
    }
  }
  const passend = daten.betriebsstellen.filter((b) => (!v.betriebsstellen || v.betriebsstellen.includes(b.id)) && passtBetriebsart(v, b) && daten.elemente.some((e) => e.betriebsstelle === b.id && e.typ === v.elementtyp));
  const ziel = passend.find((b) => b.id === zustand.bst) || passend[0];
  if (!ziel) return;
  zustand.bst = ziel.id; zustand.typ = v.elementtyp;
  zustand.element = daten.elemente.find((e) => e.betriebsstelle === ziel.id && e.typ === v.elementtyp).id;
  zustand.stoerung = v.id; zustand.suche = '';
  render();
  document.querySelector('.befund')?.scrollIntoView({ block: 'start' });
}

function befund(s, bst) {
  const el = elementById(s.element) || elementById(zustand.element);
  const nr = s.klappe || el?.klappe || '';
  const klappe = nr ? klappeByNr(nr) : null;
  const klappenRaum = klappe?.raum ? raumById(klappe.raum) : null;
  const zeilen = [
    ['Anzeige', s.anzeige],
    ['Ursache', s.ursache],
    ['Betriebsmittel', [s.betriebsmittel, s.bemessung].filter(Boolean).join(', ')],
    ['Element', el ? el.name + ' (' + el.typ + '), ' + bst.name : ''],
    ['Gilt für', (s.elementtyp ? 'Elementart ' + s.elementtyp + ', ' : '') + (s.betriebsart ? daten.betriebsarten.flatMap((g) => g.optionen).find((o) => o.id === s.betriebsart)?.name : 'alle Betriebsarten')],
    ['Quelle', s.quelle]
  ].filter(([, w]) => w);
  return h('section', { class: 'befund', 'aria-live': 'polite' },
    h('h2', {}, s.fehlerbild),
    h('div', { class: 'befund-ort' },
      nr ? h('div', {}, h('div', { class: 'leise klein' }, 'Klappe öffnen'), h('span', { class: 'klappenschild' }, nr)) : h('p', { class: 'leer' }, 'Keine Klappe zugeordnet.'),
      klappe ? h('div', { class: 'klein', style: 'padding-top:1.2rem' }, [klappenRaum?.name, klappe.lage].filter(Boolean).join(', ')) : null),
    h('dl', {}, zeilen.map(([k, w]) => [h('dt', {}, k), h('dd', {}, w)])),
    s.pruefschritte?.length ? [h('h3', { style: 'margin-top:1rem' }, 'Prüfen'), h('ol', {}, s.pruefschritte.map((p) => h('li', {}, p)))] : null,
    s.massnahme ? [h('h3', {}, 'Beheben'), h('p', { class: 'text' }, s.massnahme)] : null);
}

/* ---------- Reiter 4: Bearbeiten ---------- */
let speicherTimer = null;
function aenderung(sofort) {
  /* grund: der gespeicherte Stand, auf dem der Entwurf beruht. Damit lassen sich die eigenen Änderungen
     später mit einem inzwischen neueren Stand zusammenführen, statt ihn zu überschreiben. */
  entwurf = { gespeichert: new Date().toISOString(), daten,
    grundVersion: entwurf ? entwurf.grundVersion : (dbStand ? dbStand.version : null),
    grund: entwurf ? entwurf.grund : klon(basis) };
  clearTimeout(speicherTimer);
  const sichern = () => {
    try { localStorage.setItem(ENTWURF_KEY, JSON.stringify(entwurf)); } catch { /* ohne lokale Kopie weiterarbeiten, Speichern in die Datenbank geht trotzdem */ }
    renderHinweise();
  };
  if (sofort) sichern(); else speicherTimer = setTimeout(sichern, 400);
}

/* In die Datenbank schreiben. Die Datenbank prüft selbst, ob das Konto Lehrer ist. */
let speichernLaeuft = false;
async function speichern() {
  if (!sitzung || speichernLaeuft) return;
  speichernLaeuft = true;
  const knopfText = (t) => document.querySelectorAll('[data-speichern]').forEach((b) => { b.textContent = t; b.disabled = t !== 'Speichern'; });
  knopfText('Speichert …');
  try {
    const sende = (version) => {
      const aus = klon(daten);
      aus.meta.stand = heute();
      return dbFetch('/rest/v1/inhalt?id=eq.1' + (version ? '&version=eq.' + version : ''),
        { method: 'PATCH', headers: { Prefer: 'return=representation' }, body: JSON.stringify({ daten: aus }) }, true);
    };
    let z = await sende(dbStand ? dbStand.version : null);
    if (!z.length) {
      /* Inzwischen hat jemand anderes gespeichert. Die eigenen Änderungen werden auf dessen Stand übertragen. */
      const aktuell = await dbFetch('/rest/v1/inhalt?id=eq.1&select=daten,version,geaendert,geaendert_von', null, false);
      const a = aktuell && aktuell[0];
      if (!a) throw new Error('Der Stand in der Datenbank wurde nicht gefunden.');
      const wer = 'Version ' + a.version + ' von ' + (a.geaendert_von || 'unbekannt') + ', ' + datumDe(a.geaendert);
      if (entwurf && entwurf.grund) {
        const grund = klon(entwurf.grund); ergaenze(grund, entwurf.grund);
        const ihr = klon(a.daten); ergaenze(ihr, a.daten);
        const konflikte = [];
        const neu = zusammenfuehren(grund, daten, ihr, [], konflikte);
        const stellen = konflikte.length
          ? '\n\nAn ' + (konflikte.length === 1 ? 'einer Stelle haben' : konflikte.length + ' Stellen haben') + ' ihr beide geändert. Dort gilt dein Wert:\n– '
            + konflikte.slice(0, 6).map(pfadText).join('\n– ') + (konflikte.length > 6 ? '\n– und ' + (konflikte.length - 6) + ' weitere' : '')
          : '';
        if (!confirm('Seit du geladen hast, hat jemand anderes gespeichert (' + wer + ').\n\nDeine Änderungen werden auf diesen Stand übertragen. Was die anderen geändert haben, bleibt erhalten.' + stellen + '\n\nZusammenführen und speichern?')) { knopfText('Speichern'); speichernLaeuft = false; return; }
        daten = klon(neu);
        /* Ab jetzt beruht der Entwurf auf dem neueren Stand. Schlägt das Speichern gleich fehl, ist nichts verloren. */
        entwurf = Object.assign({}, entwurf, { daten, grund: a.daten, grundVersion: a.version });
        try { localStorage.setItem(ENTWURF_KEY, JSON.stringify(entwurf)); } catch { /* egal */ }
      } else if (!confirm('Seit du geladen hast, wurde schon gespeichert (' + wer + '). Mit deinem Stand überschreiben? Die andere Version bleibt im Verlauf und lässt sich wiederherstellen.')) { knopfText('Speichern'); speichernLaeuft = false; return; }
      z = await sende(a.version);
      if (!z.length) throw new Error('Gleichzeitig hat jemand anderes gespeichert. Bitte noch einmal versuchen.');
    }
    neuerStand = null;
    const neu = z[0];
    basis = klon(neu.daten); dbStand = { version: neu.version, geaendert: neu.geaendert, von: neu.geaendert_von }; dbLeer = false;
    try { localStorage.setItem(DBCACHE_KEY, JSON.stringify({ daten: basis, stand: dbStand })); localStorage.removeItem(ENTWURF_KEY); } catch { /* egal */ }
    entwurf = null; daten = klon(basis); ergaenze(daten, basis);
    baueKopf(); render();
    toast('Gespeichert als Version ' + neu.version + '. Alle sehen jetzt den neuen Stand.');
  } catch (f) {
    knopfText('Speichern');
    alert('Speichern hat nicht geklappt: ' + f.message + '\nDeine Änderungen sind auf diesem Gerät noch da. Versuche es später noch einmal.');
  }
  speichernLaeuft = false;
}
function toast(text) {
  const t = h('div', { class: 'toast', role: 'status' }, text);
  document.body.append(t);
  setTimeout(() => t.remove(), 5000);
}
function neuZeichnen() { aenderung(true); render(); }

function feld(label, obj, key, art, optionen) {
  let eingabe;
  const beiEingabe = (e) => { obj[key] = e.target.value; aenderung(); };
  if (art === 'textarea') eingabe = h('textarea', { oninput: beiEingabe }, obj[key] || '');
  else if (art === 'select') eingabe = h('select', { onchange: (e) => { obj[key] = e.target.value; neuZeichnen(); } },
    optionen.map((o) => h('option', { value: o.value, selected: (obj[key] || '') === o.value }, o.text)));
  else eingabe = h('input', { type: 'text', value: obj[key] || '', oninput: beiEingabe });
  return h('label', { class: 'feld' }, h('span', {}, label), eingabe);
}
/* ---------- Auswahllisten für die Fahrplantabellen ---------- */
/* Gleise je Betriebsstelle. Quelle: Gleislängen, Streckenbuch und die Bemerkungen der Übungsfahrpläne.
   Im Editor je Betriebsstelle änderbar (Feld „Gleise“); für Tessin gibt es noch keine Angabe, dort bleibt das Feld frei. */
const GLEISE_STANDARD = {
  hoersel: ['1', '2', '3', '3a', '3b'], carolafels: ['1', '2', '3'], adorf: ['1', '2', '3', '5', '5a', '6', '7', '9', '13'],
  langmoor: ['1', '2', '3', '4'], neben: ['1', '2', '3', '4'], muehlbach: ['1', '2'],
  schoenhausen: ['1', '2', '3', '3a', '3b', '4', '5', '6', '7', '8', '9', '10'],
};
const gleiseVon = (b) => (b ? (Array.isArray(b.gleise) ? b.gleise : GLEISE_STANDARD[b.id] || []) : []);
const bfKurzname = (id) => (bstById(id) ? bstById(id).name.replace(/^\S+\s+/, '') : id);
/* Betriebsstellen hinter einem Nachbarn (höchstens drei Schritte weit, ohne über st zurückzugehen), nächste zuerst */
function bfHinter(st, n) {
  const gesehen = new Set([st, n]); const aus = []; let rand = [n];
  for (let schritt = 0; schritt < 3 && rand.length; schritt++) {
    const neu = [];
    for (const x of rand) for (const y of bfNachbarn(x)) if (!gesehen.has(y)) { gesehen.add(y); aus.push(y); neu.push(y); }
    rand = neu;
  }
  return aus;
}
/* Optionen für „Von“ (entfernteste zuerst, wie in den Fahrplänen) und „Nach“ (nächste zuerst) */
function ortGruppen(st, art) {
  const nb = bfNachbarn(st);
  const kette = (n, x) => (art === 'von' ? bfKurzname(x) + ' - ' + bfKurzname(n) : bfKurzname(n) + ' - ' + bfKurzname(x));
  const ketten = nb.flatMap((n) => bfHinter(st, n).map((x) => kette(n, x)));
  const fern = Object.values(BF_NAME).filter((id) => id !== st && !nb.includes(id)).map(bfKurzname);
  return [{ name: 'Diese Betriebsstelle', items: [bfKurzname(st)] }, { name: 'Nachbar', items: nb.map(bfKurzname) },
    { name: 'Weiter entfernt', items: fern }, { name: 'In Klammern', items: [...nb.map(bfKurzname), ...fern].map((n) => '(' + n + ')') },
    { name: 'Über einen Nachbarn hinaus', items: ketten }].filter((g) => g.items.length);
}
const TAGE_KURZ = ['Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa'];
function tageGruppen() {
  const bereich = []; const paar = [];
  for (let i = 0; i < TAGE_KURZ.length; i++) for (let j = i + 1; j < TAGE_KURZ.length; j++) { bereich.push(TAGE_KURZ[i] + ' - ' + TAGE_KURZ[j]); paar.push(TAGE_KURZ[i] + ' + ' + TAGE_KURZ[j]); }
  const gruppen = [{ name: 'Allgemein', items: ['tgl', 'W', 'S'] }, { name: 'Einzeltag', items: [...TAGE_KURZ] }, { name: 'Von bis', items: bereich }, { name: 'Zwei Tage', items: paar }];
  // Schreibweisen aus den vorhandenen Fahrplänen (z. B. „Mi - Fr + S“, „W (Sa)“), häufigste zuerst
  const bekannt = new Set(gruppen.flatMap((g) => g.items)); const zaehl = new Map();
  for (const t of daten.fahrplaene) for (const z of t.zeilen) if (z.tage && !bekannt.has(z.tage)) zaehl.set(z.tage, (zaehl.get(z.tage) || 0) + 1);
  const weitere = [...zaehl.entries()].sort((a, c) => c[1] - a[1]).map((e) => e[0]);
  if (weitere.length) gruppen.push({ name: 'Weitere aus den Fahrplänen', items: weitere });
  return gruppen;
}
const freiZellen = new WeakMap(); // Zeile oder Tabelle -> Felder, die gerade als freies Textfeld bearbeitet werden
/* Auswahlliste in einer Tabellenzelle. Ein bisheriger Wert, der nicht in der Liste steht, bleibt wählbar; „Anderer Wert …“ öffnet ein Textfeld. */
function wahlZelle(z, key, label, gruppen, leer) {
  const cur = z[key] || '';
  const alle = gruppen.flatMap((g) => g.items);
  const frei = freiZellen.get(z) || freiZellen.set(z, new Set()).get(z);
  const eingabe = (e) => { z[key] = e.target.value; aenderung(); };
  if (!alle.length || frei.has(key)) {
    return h('div', { class: 'ed-frei' }, h('input', { type: 'text', value: cur, 'aria-label': label, oninput: eingabe }),
      alle.length ? h('button', { class: 'knopf', type: 'button', title: 'Zurück zur Auswahlliste', 'aria-label': 'Zurück zur Auswahlliste', onclick: () => { frei.delete(key); render(); } }, '▾') : null);
  }
  const opt = (v) => h('option', { value: v, selected: v === cur }, v);
  return h('select', { 'aria-label': label, onchange: (e) => { if (e.target.value === '__frei') { frei.add(key); render(); return; } z[key] = e.target.value; aenderung(); } },
    h('option', { value: '', selected: !cur }, leer || '–'),
    cur && !alle.includes(cur) ? h('option', { value: cur, selected: true }, cur + ' (bisher)') : null,
    gruppen.map((g) => h('optgroup', { label: g.name }, g.items.map(opt))),
    h('option', { value: '__frei' }, 'Anderer Wert …'));
}
/* Mehrzeiliges Feld in einer Tabellenzelle: wächst mit dem Text, nichts wird abgeschnitten */
function mehrzeilig(z, key, label) {
  const passe = (t) => { t.style.height = 'auto'; t.style.height = t.scrollHeight + 2 + 'px'; };
  const ta = h('textarea', { rows: 2, 'aria-label': label, class: 'ed-mehr', oninput: (e) => { z[key] = e.target.value; passe(e.target); aenderung(); } }, z[key] || '');
  // erst nach dem Einfügen in die Seite messen, sonst ist die Höhe 0
  requestAnimationFrame(() => passe(ta));
  return ta;
}
function zeilen(liste, spalten, neu, klasse) {
  return h('div', {},
    h('div', { class: 'tab-wrap' }, h('table', { class: 'ed-zeilen' + (klasse ? ' ' + klasse : '') },
      h('thead', {}, h('tr', {}, spalten.map((s) => h('th', { scope: 'col' }, s.label)), h('th', {}, ''))),
      h('tbody', {}, liste.map((z, i) => h('tr', {},
        spalten.map((s) => h('td', {}, s.wahl ? wahlZelle(z, s.key, s.label, s.wahl(z), s.leer) : s.mehrzeilig ? mehrzeilig(z, s.key, s.label) : h('input', { type: 'text', value: z[s.key] || '', 'aria-label': s.label, oninput: (e) => { z[s.key] = e.target.value; aenderung(); } }))),
        h('td', {}, h('button', { class: 'knopf knopf-gefahr', type: 'button', 'aria-label': 'Zeile löschen', onclick: () => { liste.splice(i, 1); neuZeichnen(); } }, 'Löschen'))))))),
    h('button', { class: 'knopf', type: 'button', onclick: () => { liste.push(neu()); neuZeichnen(); } }, 'Zeile hinzufügen'));
}
function aufklapp(schluessel, klasse, titel, ...inhalt) {
  return h('details', { class: klasse, open: offen.has(schluessel), ontoggle: (e) => { e.target.open ? offen.add(schluessel) : offen.delete(schluessel); } },
    h('summary', {}, titel), klasse === 'ed-eintrag' ? h('div', { class: 'ed-koerper' }, inhalt) : inhalt);
}
function loeschKnopf(text, aktion) {
  return h('button', { class: 'knopf knopf-gefahr', type: 'button', onclick: () => { if (confirm(text)) { aktion(); neuZeichnen(); } } }, 'Eintrag löschen');
}
const bstOptionenAlle = () => daten.betriebsstellen.map((b) => ({ value: b.id, text: b.name }));

/* Einfache Absatzliste (Text je Eintrag) als Textfeld, Absätze durch Leerzeile getrennt */
function absatzFeld(label, obj, key) {
  return h('label', { class: 'feld' }, h('span', {}, label + ', Absätze durch eine Leerzeile trennen'),
    h('textarea', { style: 'min-height:9rem', oninput: (e) => { obj[key] = e.target.value.split(/\n\s*\n/).map((t) => t.trim()).filter(Boolean); aenderung(); } }, (obj[key] || []).join('\n\n')));
}
function zeilenFeld(label, obj, key) {
  return h('label', { class: 'feld' }, h('span', {}, label + ', einer pro Zeile'),
    h('textarea', { oninput: (e) => { obj[key] = e.target.value.split('\n').map((t) => t.trim()).filter(Boolean); aenderung(); } }, (obj[key] || []).join('\n')));
}
function haken(label, obj, key) {
  return h('label', { class: 'feld' }, h('span', {}, label),
    h('input', { type: 'checkbox', checked: !!obj[key], onchange: (e) => { obj[key] = e.target.checked; aenderung(); } }));
}

function seiteBearbeiten() {
  const elFilter = zustand.edBst || '';
  if (!sitzung) return seiteAnmeldung();
  return h('div', {},
    h('h1', {}, 'Bearbeiten'),
    h('p', { class: 'text' }, 'Hier änderst du Texte und Zahlen. Bilder und Pläne bleiben, wie sie sind. Die Änderungen sehen nur du, bis du auf „Speichern“ drückst. Danach sehen alle den neuen Stand, sobald sie die Seite öffnen oder neu laden.'),
    h('div', { class: 'knopfreihe' },
      h('button', { class: 'knopf knopf-haupt', type: 'button', 'data-speichern': true, disabled: !entwurf, onclick: speichern }, 'Speichern'),
      entwurf ? h('button', { class: 'knopf knopf-gefahr', type: 'button', onclick: verwerfe }, 'Änderungen verwerfen') : null),
    dbStand ? h('p', { class: 'leise klein' }, 'Gespeicherter Stand: Version ' + dbStand.version + (dbStand.von ? ' von ' + dbStand.von : '') + ', ' + datumDe(dbStand.geaendert) + '.') : null,
    dbLeer ? h('div', { class: 'leer' }, h('p', {}, 'Die Datenbank ist noch leer, im Moment sieht jeder den Stand der mitgelieferten Datei.'),
      istAdmin() ? h('button', { class: 'knopf knopf-haupt', type: 'button', onclick: dbAusDatei }, 'Stand aus der Datei in die Datenbank übernehmen') : h('p', {}, 'Das kann ein Admin erledigen.')) : null,

    vordruckBereich(),

    aufklapp('stoer', 'ed-sektion', 'Störungen (' + daten.stoerungen.length + ')',
      h('p', { class: 'leise text' }, 'Eine Störung gehört zu einem Element. Die Klappe übernimmt sie vom Element, außer du trägst hier eine andere ein.'),
      daten.elemente.length ? null : h('p', { class: 'leer' }, 'Lege zuerst unter „Elemente“ ein Element an.'),
      daten.stoerungen.map((s) => {
        const el = elementById(s.element);
        return aufklapp('s-' + s.id, 'ed-eintrag', (s.fehlerbild || 'Neue Störung') + (el ? ', ' + el.name + ' ' + (bstById(el.betriebsstelle)?.kuerzel || '') : ''),
          feld('Element', s, 'element', 'select', [{ value: '', text: 'Element wählen' }, ...daten.elemente.map((e) => ({ value: e.id, text: (bstById(e.betriebsstelle)?.kuerzel || '?') + ': ' + e.name }))]),
          feld('Fehlerbild (was man beobachtet)', s, 'fehlerbild'),
          feld('Ursache', s, 'ursache', 'textarea'),
          feld('Betriebsmittel, z. B. -F004', s, 'betriebsmittel'),
          feld('Bemessung, z. B. 2 A träge', s, 'bemessung'),
          feld('Abweichende Klappe, z. B. +K012', s, 'klappe'),
          feld('Gilt nur in Betriebsart', s, 'betriebsart', 'select', [{ value: '', text: 'alle Betriebsarten' }, ...daten.betriebsarten.flatMap((g) => g.optionen.map((o) => ({ value: o.id, text: g.name + ': ' + o.name })))]),
          h('label', { class: 'feld' }, h('span', {}, 'Prüfschritte, einer pro Zeile'),
            h('textarea', { oninput: (e) => { s.pruefschritte = e.target.value.split('\n').map((t) => t.trim()).filter(Boolean); aenderung(); } }, (s.pruefschritte || []).join('\n'))),
          feld('Beheben', s, 'massnahme', 'textarea'),
          loeschKnopf('Diese Störung löschen?', () => daten.stoerungen.splice(daten.stoerungen.indexOf(s), 1)));
      }),
      daten.elemente.length ? h('button', { class: 'knopf', type: 'button', onclick: () => {
        const s = { id: neueId('s'), element: '', fehlerbild: '', ursache: '', betriebsmittel: '', bemessung: '', klappe: '', betriebsart: '', pruefschritte: [], massnahme: '' };
        daten.stoerungen.push(s); offen.add('s-' + s.id); neuZeichnen();
      } }, 'Störung hinzufügen') : null),

    aufklapp('elem', 'ed-sektion', 'Elemente (' + daten.elemente.length + ')',
      h('p', { class: 'leise text' }, 'Elemente sind Gleisabschnitte, Weichen, Signale usw. einer Betriebsstelle, jeweils mit der Klappe, hinter der ihre Technik liegt.'),
      h('label', { class: 'feld ed-filter' }, h('span', {}, 'Nur Betriebsstelle'),
        h('select', { onchange: (e) => { zustand.edBst = e.target.value; render(); } },
          h('option', { value: '' }, 'alle'), bstOptionenAlle().map((o) => h('option', { value: o.value, selected: o.value === elFilter }, o.text)))),
      daten.elemente.filter((e) => !elFilter || e.betriebsstelle === elFilter).map((e) =>
        aufklapp('e-' + e.id, 'ed-eintrag', (e.name || 'Neues Element') + ', ' + (bstById(e.betriebsstelle)?.kuerzel || '?') + (e.klappe ? ', ' + e.klappe : ''),
          feld('Betriebsstelle', e, 'betriebsstelle', 'select', bstOptionenAlle()),
          feld('Elementart', e, 'typ', 'select', ELEMENTTYPEN.map((t) => ({ value: t, text: t }))),
          feld('Bezeichnung, z. B. Weiche 4 oder Gleis 2', e, 'name'),
          feld('Klappe, z. B. +K012', e, 'klappe'),
          loeschKnopf('Dieses Element löschen? Seine Störungen bleiben ohne Element zurück.', () => daten.elemente.splice(daten.elemente.indexOf(e), 1)))),
      h('button', { class: 'knopf', type: 'button', onclick: () => {
        const e = { id: neueId('e'), betriebsstelle: elFilter || zustand.bst || daten.betriebsstellen[0].id, typ: ELEMENTTYPEN[0], name: '', klappe: '' };
        daten.elemente.push(e); offen.add('e-' + e.id); neuZeichnen();
      } }, 'Element hinzufügen')),

    aufklapp('klap', 'ed-sektion', 'Klappen (' + daten.klappen.length + ')',
      h('p', { class: 'leise text' }, 'Die Zählung beginnt in Raum 1 auf Höhe des Dispatcherraums.'),
      daten.klappen.length ? null : h('button', { class: 'knopf', type: 'button', onclick: () => {
        for (let i = 1; i <= 101; i++) daten.klappen.push({ nr: '+K' + String(i).padStart(3, '0'), raum: '', lage: '' });
        neuZeichnen();
      } }, 'Klappen +K001 bis +K101 anlegen'),
      daten.klappen.length ? h('div', { class: 'tab-wrap' }, h('table', { class: 'ed-zeilen' },
        h('thead', {}, h('tr', {}, h('th', {}, 'Klappe'), h('th', {}, 'Raum'), h('th', {}, 'Lage'))),
        h('tbody', {}, daten.klappen.map((k) => h('tr', {},
          h('td', { class: 'kennz' }, k.nr),
          h('td', {}, h('select', { 'aria-label': 'Raum von ' + k.nr, onchange: (e) => { k.raum = e.target.value; aenderung(); } },
            h('option', { value: '' }, '–'), daten.raeume.map((r) => h('option', { value: r.id, selected: k.raum === r.id }, r.name)))),
          h('td', {}, h('input', { type: 'text', value: k.lage || '', 'aria-label': 'Lage von ' + k.nr, oninput: (e) => { k.lage = e.target.value; aenderung(); } }))))))) : null),

    aufklapp('bst', 'ed-sektion', 'Betriebsstellen und Datenblätter',
      daten.betriebsstellen.map((b) => aufklapp('b-' + b.id, 'ed-eintrag', b.name,
        feld('Name', b, 'name'),
        feld('Kürzel', b, 'kuerzel'),
        feld('Kürzel nach Ril 100, z. B. QHOE', b, 'ril100'),
        feld('Strecke', b, 'strecke', 'select', [{ value: 'hauptbahn', text: 'Hauptbahn' }, { value: 'nebenbahn', text: 'Nebenbahn' }]),
        h('h3', {}, 'Stellwerke'), zeilen(b.stellwerke, [{ key: 'name', label: 'Name' }, { key: 'bauform', label: 'Bauform' }], () => ({ name: '', bauform: '' })),
        feld('Streckenblock', b, 'streckenblock', 'textarea'),
        h('label', { class: 'feld' }, h('span', {}, 'Gleise dieser Betriebsstelle, durch Komma getrennt (Auswahl in den Fahrplantabellen)'),
          h('input', { type: 'text', value: gleiseVon(b).join(', '), oninput: (e) => { b.gleise = e.target.value.split(',').map((t) => t.trim()).filter(Boolean); aenderung(); } })),
        feld('Geschichte', b, 'historie', 'textarea'),
        h('h3', {}, 'Eigene Zeilen im Datenblatt'), zeilen(b.datenblatt, [{ key: 'feld', label: 'Angabe' }, { key: 'wert', label: 'Wert' }], () => ({ feld: '', wert: '' })),
        h('h3', { style: 'margin-top:1rem' }, 'Belegte Zusatzangaben im Datenblatt'), zeilen(b.stammdaten, [{ key: 'feld', label: 'Angabe' }, { key: 'wert', label: 'Wert' }], () => ({ feld: '', wert: '' })),
        h('h3', { style: 'margin-top:1rem' }, 'Texte zu den Plänen'),
        (b.unterlagen || []).length ? (b.unterlagen).map((u) => aufklapp('u-' + b.id + '-' + u.bild, 'ed-eintrag', u.titel || 'Plan',
          feld('Titel', u, 'titel'), feld('Hinweis', u, 'hinweis', 'textarea'))) : h('p', { class: 'leise klein' }, 'Keine weiteren Pläne.'),
        b.fahrleitung ? aufklapp('fl-' + b.id, 'ed-eintrag', 'Fahrleitungsschalter',
          feld('Stellwerk', b.fahrleitung, 'stellwerk'),
          h('div', { class: 'tab-wrap' }, h('table', { class: 'ed-zeilen' },
            h('thead', {}, h('tr', {}, ['Schalter', 'Lage', 'Grundstellung', 'Bei Gefahr rot', ''].map((t) => h('th', { scope: 'col' }, t)))),
            h('tbody', {}, (b.fahrleitung.schalter || []).map((s, i) => h('tr', {},
              [['nr', 'Schalter'], ['lage', 'Lage'], ['grund', 'Grundstellung']].map(([k, l]) => h('td', {}, h('input', { type: 'text', value: s[k] || '', 'aria-label': l, oninput: (e) => { s[k] = e.target.value; aenderung(); } }))),
              h('td', {}, h('input', { type: 'checkbox', checked: !!s.gefahr, 'aria-label': 'Bei Gefahr rot markiert', onchange: (e) => { s.gefahr = e.target.checked; aenderung(); } })),
              h('td', {}, h('button', { class: 'knopf knopf-gefahr', type: 'button', onclick: () => { b.fahrleitung.schalter.splice(i, 1); neuZeichnen(); } }, 'Löschen'))))))),
          h('button', { class: 'knopf', type: 'button', onclick: () => { b.fahrleitung.schalter.push({ nr: '', lage: '', grund: '', gefahr: false }); neuZeichnen(); } }, 'Schalter hinzufügen'),
          feld('Schaltgruppen', b.fahrleitung, 'gruppen', 'textarea'),
          feld('Noch offen', b.fahrleitung, 'offen', 'textarea')) : null,
        b.streckenbuch ? aufklapp('sb-' + b.id, 'ed-eintrag', 'Streckenbuch 2026',
          feld('Stand', b.streckenbuch, 'stand'),
          (b.streckenbuch.gruppen || []).map((g) => [h('h3', { style: 'margin-top:1rem' }, g.titel), feld('Titel der Gruppe', g, 'titel'),
            zeilen(g.zeilen, [{ key: 'feld', label: 'Angabe' }, { key: 'wert', label: 'Wert' }], () => ({ feld: '', wert: '' }))]),
          feld('Noch offen', b.streckenbuch, 'offen', 'textarea')) : null))),

    aufklapp('raeume', 'ed-sektion', 'Räume',
      daten.raeume.map((r) => aufklapp('r-' + r.id, 'ed-eintrag', r.name,
        feld('Hinweis', r, 'hinweis'),
        h('div', { class: 'feld' }, h('span', { class: 'leise' }, 'Betriebsstellen in diesem Raum'),
          h('div', { class: 'ed-multi' }, daten.betriebsstellen.map((b) => h('label', {},
            h('input', { type: 'checkbox', checked: r.betriebsstellen.includes(b.id), onchange: (e) => {
              if (e.target.checked) r.betriebsstellen.push(b.id); else r.betriebsstellen.splice(r.betriebsstellen.indexOf(b.id), 1);
              baueKopf(); neuZeichnen();
            } }), b.name))))))),

    aufklapp('fahrplan', 'ed-sektion', 'Übungsfahrpläne (' + daten.fahrplaene.length + ' Tabellen)',
      h('p', { class: 'leise text' }, 'Jede Tabelle gehört zu einer Betriebsstelle. In der Ansicht „Datenblätter & Pläne“ gibt es dann den Knopf „Fahrplan drucken“ für die Schüler. Der Bildfahrplan entsteht automatisch aus den Tabellen.'),
      feld('Hinweis unter jeder Fahrplantabelle', daten.fahrplan, 'hinweis'),
      h('div', { class: 'knopfreihe' }, h('button', { class: 'knopf knopf-haupt', type: 'button', onclick: () => {
        const t = { id: neueId('fp'), betriebsstelle: zustand.bst || daten.betriebsstellen[0].id, fenster: '', tage: '', datei: '', zeilen: [] };
        daten.fahrplaene.push(t); offen.add('fp-' + t.id); neuZeichnen();
      } }, 'Neue Fahrplantabelle')),
      daten.fahrplaene.map((t) => fahrplanEintrag(t))),

    aufklapp('anlage', 'ed-sektion', 'Über das Betriebsfeld',
      feld('Kurzbeschreibung', daten.anlage, 'kurz', 'textarea'),
      h('label', { class: 'feld' }, h('span', {}, 'Geschichte, Absätze durch eine Leerzeile trennen'),
        h('textarea', { style: 'min-height:12rem', oninput: (e) => { daten.anlage.historie = e.target.value.split(/\n\s*\n/).map((t) => t.trim()).filter(Boolean); aenderung(); } }, daten.anlage.historie.join('\n\n'))),
      h('h3', {}, 'Kennzahlen'), zeilen(daten.anlage.kennzahlen, [{ key: 'feld', label: 'Angabe' }, { key: 'wert', label: 'Wert' }], () => ({ feld: '', wert: '' }))),

    daten.anlage.uebersichtsplan ? aufklapp('uebpl', 'ed-sektion', 'Übersichtsplan (Texte)',
      feld('Titel', daten.anlage.uebersichtsplan, 'titel'),
      feld('Text', daten.anlage.uebersichtsplan, 'text', 'textarea'),
      feld('Hinweis unter dem Bild', daten.anlage.uebersichtsplan, 'hinweis')) : null,

    daten.anlage.betriebsfeld ? betriebsfeldEditor(daten.anlage.betriebsfeld) : null,

    kontenBereich(),
    lehrerVerwaltung());
}

/* Ein Fahrplan im Editor. Der Inhalt wird erst beim Öffnen aufgebaut, sonst entstehen bei 38 Tabellen über 100.000 Elemente. */
function fahrplanEintrag(t) {
  const schluessel = 'fp-' + t.id; const gebaut = offen.has(schluessel);
  const kopf = (bstById(t.betriebsstelle)?.kuerzel || '?') + ': ' + t.fenster + (t.tage ? ' · ' + t.tage : '') + ' (' + t.zeilen.length + ' Züge)';
  const koerper = () => {
  const tg = tageGruppen();
  return [
          feld('Betriebsstelle', t, 'betriebsstelle', 'select', bstOptionenAlle()),
          feld('Zeitfenster, z. B. 09–11 Uhr', t, 'fenster'),
          h('div', { class: 'feld' }, h('span', {}, 'Verkehrstage dieser Tabelle (leer = alle Tage)'), wahlZelle(t, 'tage', 'Verkehrstage dieser Tabelle', tg, 'alle Tage')),
          h('p', { class: 'leise klein' }, 'Von, Nach, Tage und Gleis wählst du aus einer Liste: Von und Nach zeigen die Nachbarn von ' + (bstById(t.betriebsstelle)?.name || 'dieser Betriebsstelle') + ', Gleis die Gleise dieser Betriebsstelle. Was nicht in der Liste steht, geht über „Anderer Wert …“.'),
          zeilen(t.zeilen, [{ key: 'zug', label: 'Zugart' }, { key: 'nr', label: 'Nr.' }, { key: 'tage', label: 'Tage', wahl: () => tg, leer: 'täglich/leer' }, { key: 'an', label: 'An' }, { key: 'ab', label: 'Ab' },
            { key: 'gleis', label: 'Gleis', wahl: () => { const l = gleiseVon(bstById(t.betriebsstelle)); return l.length ? [{ name: 'Gleise ' + (bstById(t.betriebsstelle)?.name || ''), items: l }] : []; }, leer: '–' },
            { key: 'durch', label: 'Durchfahrt' },
            { key: 'von', label: 'Von', wahl: () => ortGruppen(t.betriebsstelle, 'von'), leer: '–' }, { key: 'nach', label: 'Nach', wahl: () => ortGruppen(t.betriebsstelle, 'nach'), leer: '–' }, { key: 'bem', label: 'Bemerkung', mehrzeilig: true }],
            () => ({ zug: '', nr: '', tage: '', an: '', ab: '', gleis: '', durch: '', von: '', nach: '', bem: '' }), 'ed-fahrplan'),
          h('div', { class: 'knopfreihe' },
            h('button', { class: 'knopf', type: 'button', onclick: () => druckeFahrplaene(bstById(t.betriebsstelle) || daten.betriebsstellen[0], [t]) }, 'Vorschau und Druck'),
            h('button', { class: 'knopf', type: 'button', onclick: () => {
              const k = klon(t); k.id = neueId('fp'); k.fenster = (k.fenster || '') + ' (Kopie)'; k.datei = '';
              daten.fahrplaene.splice(daten.fahrplaene.indexOf(t) + 1, 0, k); offen.add('fp-' + k.id); neuZeichnen();
            } }, 'Tabelle kopieren')),
          loeschKnopf('Diese Fahrplantabelle löschen?', () => daten.fahrplaene.splice(daten.fahrplaene.indexOf(t), 1))
  ];
  };
  const el = aufklapp(schluessel, 'ed-eintrag', kopf, ...(gebaut ? koerper() : [h('p', { class: 'leise klein' }, 'Wird beim Öffnen geladen …')]));
  if (!gebaut) el.addEventListener('toggle', () => { if (el.open) render(); });
  return el;
}

/* Seite „Das Betriebsfeld“: Eckdaten, Geschichte, Finanzierung, Probleme, Ziele, Funktionsweise, Offenes */
function betriebsfeldEditor(b) {
  const punkte = (liste) => [zeilenPunkte(liste), h('button', { class: 'knopf', type: 'button', onclick: () => { liste.push({ titel: '', text: '' }); neuZeichnen(); } }, 'Eintrag hinzufügen')];
  const zeilenPunkte = (liste) => liste.map((x, i) => h('div', { class: 'ed-eintrag-flach' },
    feld('Überschrift', x, 'titel'), feld('Text', x, 'text', 'textarea'),
    h('button', { class: 'knopf knopf-gefahr', type: 'button', onclick: () => { liste.splice(i, 1); neuZeichnen(); } }, 'Eintrag löschen')));
  return aufklapp('bf', 'ed-sektion', 'Seite „Das Betriebsfeld“',
    h('h3', {}, 'Eckdaten'), zeilen(b.eckdaten, [{ key: 'feld', label: 'Angabe' }, { key: 'wert', label: 'Wert' }], () => ({ feld: '', wert: '' })),
    h('h3', { style: 'margin-top:1rem' }, 'Geschichte'),
    b.zeitleiste.map((z, i) => h('div', { class: 'ed-eintrag-flach' },
      feld('Jahr', z, 'jahr'), feld('Titel', z, 'titel'), feld('Text', z, 'text', 'textarea'),
      h('button', { class: 'knopf knopf-gefahr', type: 'button', onclick: () => { b.zeitleiste.splice(i, 1); neuZeichnen(); } }, 'Eintrag löschen'))),
    h('button', { class: 'knopf', type: 'button', onclick: () => { b.zeitleiste.push({ jahr: '', titel: '', text: '' }); neuZeichnen(); } }, 'Eintrag hinzufügen'),
    h('h3', { style: 'margin-top:1rem' }, 'Finanzierung'), absatzFeld('Text', b, 'finanzierung'),
    h('h3', { style: 'margin-top:1rem' }, 'Probleme beim Bau'), punkte(b.probleme),
    h('h3', { style: 'margin-top:1rem' }, 'Ziele'), punkte(b.ziele),
    h('h3', { style: 'margin-top:1rem' }, 'Funktionsweise'), punkte(b.funktion),
    h('h3', { style: 'margin-top:1rem' }, 'Noch offen'), zeilenFeld('Punkte', b, 'offen'),
    h('h3', { style: 'margin-top:1rem' }, 'Grundlage'), zeilenFeld('Quellen', b, 'quellen'));
}

/* Eingabefenster (statt prompt): felder = [{ label, typ, wert }], Ergebnis = Liste der Eingaben oder null */
function frage(titel, felder, okText, hinweis) {
  return new Promise((fertig) => {
    const eing = felder.map((f) => h('input', { type: f.typ || 'text', value: f.wert || '', autocomplete: f.typ === 'password' ? 'new-password' : 'off' }));
    const dlg = h('dialog', { class: 'frage' });
    const zu = (ergebnis) => { dlg.close(); dlg.remove(); fertig(ergebnis); };
    dlg.append(h('form', { onsubmit: (e) => { e.preventDefault(); zu(eing.map((i) => i.value)); } },
      h('h3', {}, titel),
      hinweis ? h('p', { class: 'leise klein' }, hinweis) : null,
      felder.map((f, i) => h('label', { class: 'feld' }, h('span', {}, f.label), eing[i])),
      h('div', { class: 'knopfreihe' },
        h('button', { class: 'knopf knopf-haupt', type: 'submit' }, okText || 'OK'),
        h('button', { class: 'knopf', type: 'button', onclick: () => zu(null) }, 'Abbrechen'))));
    dlg.addEventListener('cancel', (e) => { e.preventDefault(); zu(null); });
    document.body.append(dlg);
    dlg.showModal();
    eing[0].focus();
  });
}
const rpc = (name, body) => dbFetch('/rest/v1/rpc/' + name, { method: 'POST', body: JSON.stringify(body) }, true);
async function passwortStimmt(pw) {
  const r = await fetch(DB_URL + '/auth/v1/token?grant_type=password', { method: 'POST', signal: zeitgrenze(), headers: { apikey: DB_KEY, 'Content-Type': 'application/json' }, body: JSON.stringify({ email: emailAus(sitzung.name), password: pw }) });
  return r.ok;
}

/* Konten: jeder Lehrer ändert Name und Passwort des eigenen Kontos, Admins verwalten alle */
function kontenBereich() {
  const box = h('div', { class: 'ed-lehrer' }, h('p', { class: 'leise' }, 'Wird geladen …'));
  const fehler = (f) => alert('Das hat nicht geklappt: ' + f.message);
  const zeichne = async () => {
    let konten = [];
    if (istAdmin()) {
      try { konten = await dbFetch('/rest/v1/lehrer?select=name,rolle&order=name', null, true); }
      catch (f) { box.replaceChildren(h('p', { class: 'leer' }, 'Die Konten konnten nicht geladen werden (' + f.message + ').')); return; }
    }
    const eigenName = async () => {
      const e = await frage('Meinen Anmeldenamen ändern', [{ label: 'Neuer Name', wert: sitzung.name }], 'Speichern', 'Mit dem neuen Namen meldest du dich beim nächsten Mal an. Das Passwort bleibt.');
      if (!e || !e[0].trim() || e[0].trim() === sitzung.name) return;
      try { await rpc('eigenen_namen_setzen', { p_neu: e[0].trim() }); sitzung.name = e[0].trim(); speichereSitzung(); toast('Name geändert. Ab jetzt meldest du dich mit „' + sitzung.name + '“ an.'); render(); } catch (f) { fehler(f); }
    };
    const eigenPw = async () => {
      const e = await frage('Mein Passwort ändern', [{ label: 'Aktuelles Passwort', typ: 'password' }, { label: 'Neues Passwort (mindestens 8 Zeichen)', typ: 'password' }, { label: 'Neues Passwort wiederholen', typ: 'password' }], 'Passwort ändern');
      if (!e) return;
      if (e[1] !== e[2]) { alert('Die beiden neuen Passwörter sind nicht gleich.'); return; }
      if (e[1].length < 8) { alert('Das neue Passwort braucht mindestens 8 Zeichen.'); return; }
      try {
        if (!(await passwortStimmt(e[0]))) { alert('Das aktuelle Passwort stimmt nicht.'); return; }
        await rpc('eigenes_passwort_setzen', { p_neu: e[1] }); toast('Dein Passwort ist geändert.');
      } catch (f) { fehler(f); }
    };
    box.replaceChildren(
      h('h3', {}, 'Mein Konto: ' + sitzung.name + (istAdmin() ? ' (Admin)' : '')),
      h('div', { class: 'knopfreihe' },
        h('button', { class: 'knopf', type: 'button', onclick: eigenPw }, 'Mein Passwort ändern'),
        h('button', { class: 'knopf', type: 'button', onclick: eigenName }, 'Meinen Namen ändern')),
      istAdmin() ? h('div', {},
        h('h3', { style: 'margin-top:1.4rem' }, 'Alle Konten'),
        h('p', { class: 'leise text' }, 'Admins verwalten die Konten und können jedes Passwort neu setzen. Fachlehrer ändern nur ihr eigenes Konto. Anmelden geht mit Name und Passwort.'),
        h('ul', { class: 'ed-verlauf' }, konten.map((k) => h('li', {}, h('strong', {}, k.name), ' (' + (k.rolle === 'admin' ? 'Admin' : 'Fachlehrer') + ') ',
          h('button', { class: 'knopf', type: 'button', onclick: async () => {
            const e = await frage('Passwort für ' + k.name + ' setzen', [{ label: 'Neues Passwort (mindestens 8 Zeichen)', typ: 'text' }], 'Passwort setzen', 'Gib das neue Passwort der Person weiter. Sie kann es danach selbst ändern.');
            if (!e) return;
            if (e[0].length < 8) { alert('Das Passwort braucht mindestens 8 Zeichen.'); return; }
            try { await rpc('passwort_setzen', { p_name: k.name, p_passwort: e[0] }); toast('Passwort für ' + k.name + ' gesetzt.'); } catch (f) { fehler(f); }
          } }, 'Passwort setzen'), ' ',
          h('button', { class: 'knopf', type: 'button', onclick: async () => {
            const e = await frage('Konto umbenennen', [{ label: 'Neuer Name', wert: k.name }], 'Umbenennen');
            if (!e || !e[0].trim() || e[0].trim() === k.name) return;
            try { await rpc('lehrer_umbenennen', { p_alt: k.name, p_neu: e[0].trim() }); if (k.name === sitzung.name) { sitzung.name = e[0].trim(); speichereSitzung(); } toast('Umbenannt.'); zeichne(); } catch (f) { fehler(f); }
          } }, 'Umbenennen'), ' ',
          h('button', { class: 'knopf', type: 'button', onclick: async () => {
            const neu = k.rolle === 'admin' ? 'fachlehrer' : 'admin';
            if (!confirm(k.name + ' wird ' + (neu === 'admin' ? 'Admin' : 'Fachlehrer') + '. Fortfahren?')) return;
            try { await rpc('rolle_setzen', { p_name: k.name, p_rolle: neu }); if (k.name === sitzung.name) { sitzung.rolle = neu; speichereSitzung(); location.reload(); return; } zeichne(); } catch (f) { fehler(f); }
          } }, k.rolle === 'admin' ? 'Zum Fachlehrer machen' : 'Zum Admin machen'), ' ',
          k.name === sitzung.name ? null : h('button', { class: 'knopf knopf-gefahr', type: 'button', onclick: async () => {
            if (!confirm(k.name + ' löschen? Das Konto kann sich danach nicht mehr anmelden.')) return;
            try { await rpc('lehrer_loeschen', { p_name: k.name }); zeichne(); } catch (f) { fehler(f); }
          } }, 'Löschen')))),
        neuesKonto(zeichne, fehler)) : null);
  };
  zeichne();
  return aufklapp('konten', 'ed-sektion', istAdmin() ? 'Konten und Passwörter' : 'Mein Konto', box);
}

/* Verlauf und Sicherung */
function lehrerVerwaltung() {
  const box = h('div', { class: 'ed-lehrer' }, h('p', { class: 'leise' }, 'Wird geladen …'));
  const fehler = (f) => alert('Das hat nicht geklappt: ' + f.message);
  const zeichne = async () => {
    let verlauf = [];
    try { verlauf = await dbFetch('/rest/v1/verlauf?select=version,geaendert,geaendert_von&order=version.desc&limit=15', null, true); }
    catch (f) { box.replaceChildren(h('p', { class: 'leer' }, 'Der Verlauf konnte nicht geladen werden (' + f.message + ').')); return; }
    box.replaceChildren(
      h('h3', {}, 'Frühere Versionen'),
      verlauf.length ? h('ul', { class: 'ed-verlauf' }, verlauf.map((v) => h('li', {},
        'Version ' + v.version + ', ' + datumDe(v.geaendert) + (v.geaendert_von ? ', ' + v.geaendert_von : '') + ' ',
        h('button', { class: 'knopf', type: 'button', onclick: async () => {
          if (!confirm('Version ' + v.version + ' wiederherstellen? Der aktuelle Stand bleibt im Verlauf erhalten.')) return;
          try { await rpc('wiederherstellen', { p_version: v.version }); location.reload(); } catch (f) { fehler(f); }
        } }, 'Wiederherstellen')))) : h('p', { class: 'leise klein' }, 'Noch keine früheren Versionen.'),
      h('div', { class: 'knopfreihe' },
        h('button', { class: 'knopf', type: 'button', onclick: exportiere }, 'Sicherung herunterladen (daten.json)'),
        istAdmin() ? h('button', { class: 'knopf', type: 'button', onclick: importiere }, 'Sicherung einlesen (als Entwurf)') : null,
        istAdmin() ? h('button', { class: 'knopf knopf-gefahr', type: 'button', onclick: dbAusDatei }, 'Alles auf die mitgelieferte daten.json zurücksetzen') : null));
  };
  zeichne();
  return aufklapp('lehrer', 'ed-sektion', 'Versionen und Sicherung', box);
}
function neuesKonto(neuZeichne, fehler) {
  const name = h('input', { type: 'text', autocomplete: 'off' });
  const pw = h('input', { type: 'text', autocomplete: 'off' });
  const rolle = h('select', {}, h('option', { value: 'fachlehrer' }, 'Fachlehrer'), h('option', { value: 'admin' }, 'Admin'));
  return h('div', { class: 'ed-eintrag-flach' },
    h('h4', {}, 'Neues Konto'),
    h('label', { class: 'feld' }, h('span', {}, 'Name zum Anmelden'), name),
    h('label', { class: 'feld' }, h('span', {}, 'Startpasswort (mindestens 8 Zeichen)'), pw),
    h('label', { class: 'feld' }, h('span', {}, 'Rolle'), rolle),
    h('button', { class: 'knopf knopf-haupt', type: 'button', onclick: async () => {
      if (!name.value.trim() || pw.value.length < 8) { alert('Bitte Name und ein Passwort mit mindestens 8 Zeichen eintragen.'); return; }
      try { await dbFetch('/rest/v1/rpc/lehrer_anlegen', { method: 'POST', body: JSON.stringify({ p_name: name.value.trim(), p_passwort: pw.value, p_rolle: rolle.value }) }, true); toast('Konto angelegt.'); neuZeichne(); }
      catch (f) { fehler(f); }
    } }, 'Konto anlegen'));
}

/* Anmeldeseite: erreichbar über ?lehrer */
function seiteAnmeldung() {
  if (sitzung) return h('div', {}, h('h1', {}, 'Angemeldet'), h('p', {}, 'Du bist als ' + sitzung.name + ' angemeldet.'),
    h('button', { class: 'knopf knopf-haupt', type: 'button', onclick: () => wechsleReiter('bearbeiten') }, 'Zum Bearbeiten'));
  const name = h('input', { type: 'text', autocomplete: 'username', required: true });
  const pw = h('input', { type: 'password', autocomplete: 'current-password', required: true });
  const meldung = h('p', { class: 'fehlermeldung', role: 'alert' });
  const knopf = h('button', { class: 'knopf knopf-haupt', type: 'submit' }, 'Anmelden');
  return h('div', { class: 'anmeldung' },
    h('h1', {}, 'Anmeldung für Fachlehrer'),
    h('p', { class: 'text' }, 'Nur wer ein Konto hat, kann Inhalte ändern. Alle anderen sehen die App nur zum Lesen.'),
    h('form', { onsubmit: async (e) => {
      e.preventDefault();
      meldung.textContent = ''; knopf.disabled = true; knopf.textContent = 'Meldet an …';
      try {
        await anmelden(name.value.trim(), pw.value);
        const entw = (() => { try { return JSON.parse(localStorage.getItem(ENTWURF_KEY)); } catch { return null; } })();
        entwurf = entw && entw.daten ? entw : null;
        daten = entwurf ? klon(entwurf.daten) : klon(basis); ergaenze(daten, basis);
        zustand.seite = null; zustand.reiter = 'bearbeiten'; baueKopf(); render();
      } catch (f) { meldung.textContent = f.message; knopf.disabled = false; knopf.textContent = 'Anmelden'; }
    } },
      h('label', { class: 'feld' }, h('span', {}, 'Name'), name),
      h('label', { class: 'feld' }, h('span', {}, 'Passwort'), pw),
      meldung, knopf));
}

/* Admin: Stand der mitgelieferten daten.json in die Datenbank schreiben */
async function dbAusDatei() {
  if (!istAdmin()) return;
  if (!datei) { alert('Die mitgelieferte daten.json ist nicht geladen.'); return; }
  if (!confirm('Den gesamten Stand der Datenbank durch die mitgelieferte daten.json ersetzen? Der bisherige Stand bleibt im Verlauf.')) return;
  try {
    const z = await dbFetch('/rest/v1/inhalt?id=eq.1', { method: 'PATCH', headers: { Prefer: 'return=representation' }, body: JSON.stringify({ daten: datei }) }, true);
    if (!z.length) throw new Error('Keine Berechtigung.');
    toast('Übernommen. Die Seite lädt neu.');
    setTimeout(() => { try { localStorage.removeItem(ENTWURF_KEY); } catch { /* egal */ } location.reload(); }, 800);
  } catch (f) { alert('Das hat nicht geklappt: ' + f.message); }
}

/* ---------- Export, Import, Verwerfen ---------- */
function exportiere() {
  const aus = klon(daten);
  aus.meta.stand = heute();
  aus.meta.version = (aus.meta.version || 0) + 1;
  const blob = new Blob([JSON.stringify(aus, null, 2)], { type: 'application/json' });
  const a = h('a', { href: URL.createObjectURL(blob), download: 'daten.json' });
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}
function importiere() {
  const datei = h('input', { type: 'file', accept: 'application/json,.json' });
  datei.onchange = async () => {
    try {
      const neu = JSON.parse(await datei.files[0].text());
      if (!Array.isArray(neu.raeume) || !Array.isArray(neu.betriebsstellen) || !Array.isArray(neu.stoerungen)) throw new Error('Struktur passt nicht');
      ergaenze(neu, basis);
      daten = neu; zustand.typ = zustand.element = zustand.stoerung = '';
      baueKopf(); neuZeichnen();
    } catch (f) { alert('Diese Datei ist keine gültige daten.json des Störsuchplans (' + f.message + ').'); }
  };
  datei.click();
}
function verwerfe() {
  if (!confirm('Änderungen verwerfen? Alles, was du seit dem letzten Speichern geändert hast, geht verloren.')) return;
  localStorage.removeItem(ENTWURF_KEY);
  entwurf = null; daten = klon(basis);
  baueKopf(); render();
}

/* =====================================================================
   Komfort (21.12.2026): Plan-Betrachter, Suche, Abkürzungen, Bildschirm an,
   Zusammenführen beim Speichern, Hinweis auf neueren Stand
   ===================================================================== */
function starteKomfort() {
  document.addEventListener('visibilitychange', () => {
    pruefeWach();
    if (document.visibilityState === 'visible') pruefeNeuenStand(false, !feldAktiv());
  });
  setInterval(() => { if (sitzung && document.visibilityState === 'visible') pruefeNeuenStand(true, false); }, 120000);
  window.addEventListener('beforeunload', (e) => { if (sitzung && entwurf) { e.preventDefault(); e.returnValue = ''; } });
  const knopf = $('#suchknopf');
  if (knopf) knopf.addEventListener('click', oeffneSuche);
  document.addEventListener('keydown', (e) => {
    if (ueberlagerung) return;
    if (e.key === 'Escape' && abkPop) { const k = abkPop.knopf; schliesseAbk(); k.focus(); return; }
    const t = e.target;
    const tippt = t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName));
    if ((e.key === '/' && !tippt && !e.ctrlKey && !e.metaKey && !e.altKey) || ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k')) { e.preventDefault(); oeffneSuche(); }
  });
  document.addEventListener('click', (e) => {
    const k = e.target.closest ? e.target.closest('.abk') : null;
    if (k) { e.preventDefault(); if (abkPop && abkPop.knopf === k) schliesseAbk(); else zeigeAbk(k); }
    else if (abkPop && !e.target.closest('.abk-pop')) schliesseAbk();
  });
  window.addEventListener('resize', schliesseAbk);
}
const feldAktiv = () => { const a = document.activeElement; return !!a && /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName); };

/* ---------- Bildschirm bleibt an, solange die Störsuche offen ist ---------- */
let wachSperre = null; let wachAnfrage = false;
async function pruefeWach() {
  if (!('wakeLock' in navigator)) return;
  const soll = !!daten && !zustand.seite && zustand.reiter === 'stoersuche' && document.visibilityState === 'visible';
  if (soll && !wachSperre && !wachAnfrage) {
    wachAnfrage = true;
    try {
      wachSperre = await navigator.wakeLock.request('screen');
      wachSperre.addEventListener('release', () => { wachSperre = null; });
    } catch { wachSperre = null; }
    wachAnfrage = false;
    if (wachSperre && !(zustand.reiter === 'stoersuche' && !zustand.seite)) pruefeWach();
  } else if (!soll && wachSperre) {
    const w = wachSperre; wachSperre = null;
    w.release().catch(() => {});
  }
}

/* ---------- Neuerer Stand in der Datenbank ---------- */
let neuerStand = null; let letztePruefung = 0;
/* Schüler bekommen beim Zurückkehren in die App still den neuen Stand. Lehrer mit offenen Änderungen
   sehen nur einen Hinweis: ihre Änderungen werden beim Speichern auf den neuen Stand übertragen. */
async function pruefeNeuenStand(ohneWarten, neuLaden) {
  if (!daten || !dbStand || !navigator.onLine) return;
  if (!ohneWarten && Date.now() - letztePruefung < 60000) return;
  letztePruefung = Date.now();
  let a = null;
  try { a = ((await dbFetch('/rest/v1/inhalt?id=eq.1&select=version,geaendert,geaendert_von', null, false)) || [])[0]; } catch { return; }
  if (!a || a.version <= dbStand.version) { if (neuerStand) { neuerStand = null; renderHinweise(); } return; }
  if ((sitzung && entwurf) || !neuLaden || ueberlagerung || speichernLaeuft) { neuerStand = a; renderHinweise(); return; }
  let q = null;
  try { q = await ladeDb(); } catch { return; }
  if (!q || (sitzung && entwurf)) return;
  if (datei) ergaenze(q.daten, datei);
  uebernimmDb(q);
  neuerStand = null;
  const y = window.scrollY;
  baueKopf(); urlErsetzen = true; render();
  window.scrollTo(0, y);
  toast('Neuer Stand geladen (Version ' + q.stand.version + ').');
}

/* ---------- Zusammenführen: eigene Änderungen auf einen neueren Stand übertragen ---------- */
const gleich = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const istObjekt = (x) => !!x && typeof x === 'object' && !Array.isArray(x);
/* Listen, deren Einträge einen eindeutigen Schlüssel haben, werden Eintrag für Eintrag zusammengeführt */
function listenSchluessel(...listen) {
  for (const k of ['id', 'nr', 'feld']) {
    if (listen.every((l) => { const s = new Set(); return l.every((x) => istObjekt(x) && (typeof x[k] === 'string' || typeof x[k] === 'number') && !s.has(x[k]) && s.add(x[k])); })) return k;
  }
  return null;
}
/* grund: Stand, auf dem die eigenen Änderungen beruhen. mein: eigener Stand. ihr: neuerer Stand in der Datenbank.
   Was nur eine Seite geändert hat, wird übernommen. Haben beide dieselbe Stelle geändert, gilt der eigene Wert
   und die Stelle landet in konflikte. */
function zusammenfuehren(grund, mein, ihr, pfad, konflikte) {
  if (gleich(mein, grund)) return ihr;
  if (gleich(ihr, grund) || gleich(mein, ihr)) return mein;
  if (istObjekt(grund) && istObjekt(mein) && istObjekt(ihr)) {
    const aus = {};
    for (const k of new Set([...Object.keys(ihr), ...Object.keys(mein)])) {
      const w = zusammenfuehren(grund[k], mein[k], ihr[k], pfad.concat(k), konflikte);
      if (w !== undefined) aus[k] = w;
    }
    return aus;
  }
  if (Array.isArray(grund) && Array.isArray(mein) && Array.isArray(ihr)) {
    const k = listenSchluessel(grund, mein, ihr);
    if (k) {
      const g = new Map(grund.map((x) => [x[k], x])); const m = new Map(mein.map((x) => [x[k], x])); const i = new Map(ihr.map((x) => [x[k], x]));
      const aus = [];
      for (const x of ihr) {
        const s = x[k];
        if (!m.has(s) && g.has(s)) { // ich habe gelöscht
          if (!gleich(x, g.get(s))) { konflikte.push(pfad.concat(s)); aus.push(x); }
          continue;
        }
        aus.push(m.has(s) ? zusammenfuehren(g.get(s), m.get(s), x, pfad.concat(s), konflikte) : x);
      }
      mein.forEach((x, n) => {
        const s = x[k];
        if (i.has(s)) return;
        if (g.has(s)) { // die anderen haben gelöscht
          if (gleich(x, g.get(s))) return;
          konflikte.push(pfad.concat(s));
        }
        let pos = 0; // hinter dem Eintrag einfügen, der in meiner Liste davor steht
        for (let j = n - 1; j >= 0; j--) { const p = aus.findIndex((y) => y[k] === mein[j][k]); if (p >= 0) { pos = p + 1; break; } }
        aus.splice(pos, 0, x);
      });
      return aus;
    }
  }
  konflikte.push(pfad);
  return mein;
}
const PFAD_NAMEN = { betriebsstellen: 'Betriebsstellen', elemente: 'Elemente', vorlagen: 'Fehlerbilder', stoerungen: 'Störungen', fahrplaene: 'Fahrpläne', klappen: 'Klappen', raeume: 'Räume', anlage: 'Betriebsfeld', stammdaten: 'Datenblatt', datenblatt: 'Datenblatt', meta: 'Allgemeines', wert: 'Wert' };
function pfadText(p) {
  return p.map((t) => {
    const b = bstById(t); if (b) return b.name;
    const el = elementById(t); if (el) return el.name;
    const s = stoerungById(t); if (s) return s.fehlerbild || t;
    return PFAD_NAMEN[t] || String(t);
  }).join(' › ') || 'ganzer Stand';
}

/* ---------- Vollbild für Bildfahrplan und Gleisbelegung ---------- */
/* Die Grafik selbst wandert in die Vollbild-Ansicht (Antippen der Züge funktioniert dort weiter) und beim Schließen zurück.
   Gezoomt wird über die echte Größe der Vektorgrafik, sie bleibt dadurch in jeder Stufe scharf. */
function vollbildKnopf(wrap, info, titel) {
  return h('div', { class: 'bf-vollreihe' }, h('button', { type: 'button', class: 'knopf bf-vollknopf', onclick: () => zeigeVollbild(wrap, info, titel) },
    svg('svg', { viewBox: '0 0 24 24', width: 18, height: 18, 'aria-hidden': 'true' }, svg('path', { d: 'M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5', fill: 'none', stroke: 'currentColor', 'stroke-width': 2.2, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' })),
    'Vollbild: ganzen Plan sehen und zoomen'));
}
function zeigeVollbild(wrap, info, titel) {
  if (ueberlagerung) return;
  const vorher = document.activeElement;
  const teile = [...wrap.querySelectorAll(':scope > .bf-kopfzeile > svg, :scope > svg')].map((s) => ({ s, w: +(s.dataset.bw || (s.dataset.bw = s.getAttribute('width'))), h: +(s.dataset.bh || (s.dataset.bh = s.getAttribute('height'))) })); // Grundgröße einmal merken
  if (!teile.length) return;
  const W = Math.max(...teile.map((t) => t.w)); const H = teile.reduce((a, t) => a + t.h, 0);
  const platzW = document.createComment('vollbild'); const platzI = document.createComment('vollbild-info');
  const scrollVorher = wrap.scrollLeft;
  wrap.replaceWith(platzW); info.replaceWith(platzI);
  const prozent = h('span', { class: 'pv-zahl' });
  const knopf = (text, label, fn, klasse) => h('button', { type: 'button', class: 'pv-knopf' + (klasse ? ' ' + klasse : ''), 'aria-label': label, title: label, onclick: fn }, text);
  const buehne = h('div', { class: 'bfv-buehne' }, wrap);
  const box = h('div', { class: 'pv bfv', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'bfv-titel' },
    h('div', { class: 'pv-leiste' },
      h('div', { class: 'pv-kopf' }, h('h2', { class: 'pv-titel', id: 'bfv-titel' }, titel), prozent),
      h('div', { class: 'pv-knoepfe' },
        knopf('−', 'Verkleinern', () => zoomMitte(1 / 1.5)),
        knopf('+', 'Vergrößern', () => zoomMitte(1.5)),
        knopf('Ganz', 'Ganzen Plan zeigen', () => ganz(), 'pv-text'),
        knopf('×', 'Schließen', () => schliesseUeberlagerung(), 'pv-zu'))),
    buehne, info,
    h('p', { class: 'pv-hilfe' }, 'Zoomen mit zwei Fingern, Strg + Mausrad oder den Knöpfen. Verschieben mit einem Finger oder mit gedrückter Maus.'));
  info.classList.add('bfv-info');
  wrap.classList.add('bfv-wrap');

  let z = 1;
  const passend = () => Math.min(wrap.clientWidth / W, wrap.clientHeight / H) * 0.995;
  const zMin = () => Math.min(1, passend());
  function setze(nz, px, py) {
    nz = Math.min(4, Math.max(zMin(), nz));
    const sx = (wrap.scrollLeft + px) / z; const sy = (wrap.scrollTop + py) / z;
    z = nz;
    for (const t of teile) { t.s.setAttribute('width', t.w * z); t.s.setAttribute('height', t.h * z); }
    wrap.scrollLeft = sx * z - px; wrap.scrollTop = sy * z - py;
    prozent.textContent = Math.round(z * 100) + ' %';
  }
  function zoomMitte(f) { setze(z * f, wrap.clientWidth / 2, wrap.clientHeight / 2); }
  function ganz() { setze(passend(), 0, 0); wrap.scrollLeft = 0; wrap.scrollTop = 0; }

  // Zwei Finger: zoomen. Ein Finger verschiebt wie gewohnt (Browser-Scrollen).
  let pinch = null;
  const mitteVon = (e) => { const r = wrap.getBoundingClientRect(); return { x: (e.touches[0].clientX + e.touches[1].clientX) / 2 - r.left, y: (e.touches[0].clientY + e.touches[1].clientY) / 2 - r.top }; };
  const abst = (e) => Math.hypot(e.touches[0].clientX - e.touches[1].clientX, e.touches[0].clientY - e.touches[1].clientY) || 1;
  wrap.addEventListener('touchstart', (e) => { if (e.touches.length === 2) pinch = { d: abst(e), z }; }, { passive: true });
  wrap.addEventListener('touchmove', (e) => {
    if (!pinch || e.touches.length < 2) return;
    e.preventDefault();
    const nz = pinch.z * abst(e) / pinch.d; const m = mitteVon(e);
    setze(nz, m.x, m.y);
  }, { passive: false });
  wrap.addEventListener('touchend', (e) => { if (e.touches.length < 2) pinch = null; });
  wrap.addEventListener('wheel', (e) => {
    if (!e.ctrlKey && !e.metaKey) return; // normales Mausrad blättert
    e.preventDefault();
    const r = wrap.getBoundingClientRect();
    setze(z * Math.exp(-e.deltaY * (e.deltaMode ? 0.05 : 0.002)), e.clientX - r.left, e.clientY - r.top);
  }, { passive: false });
  // Mit der Maus ziehen verschiebt; ein Klick ohne Ziehen erreicht weiter die Züge
  let zug = null; let gezogen = false;
  wrap.addEventListener('pointerdown', (e) => { if (e.pointerType !== 'mouse' || e.button !== 0) return; zug = { x: e.clientX, y: e.clientY, l: wrap.scrollLeft, t: wrap.scrollTop }; gezogen = false; });
  const zieh = (e) => {
    if (!zug) return;
    const dx = e.clientX - zug.x, dy = e.clientY - zug.y;
    if (!gezogen && Math.abs(dx) + Math.abs(dy) < 5) return;
    gezogen = true; wrap.classList.add('bfv-zieht');
    wrap.scrollLeft = zug.l - dx; wrap.scrollTop = zug.t - dy;
  };
  const loslassen = () => { zug = null; wrap.classList.remove('bfv-zieht'); };
  window.addEventListener('pointermove', zieh); window.addEventListener('pointerup', loslassen);
  wrap.addEventListener('click', (e) => { if (gezogen) { e.stopPropagation(); e.preventDefault(); gezogen = false; } }, true);

  box.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { e.preventDefault(); schliesseUeberlagerung(); }
    else if (e.key === '+' || e.key === '=') { e.preventDefault(); zoomMitte(1.4); }
    else if (e.key === '-') { e.preventDefault(); zoomMitte(1 / 1.4); }
    else if (e.key === '0') { e.preventDefault(); ganz(); }
    else if (e.key === 'Tab') {
      const f = [...box.querySelectorAll('button, [tabindex="0"]')];
      const n = f.indexOf(document.activeElement);
      if (e.shiftKey && n <= 0) { e.preventDefault(); f[f.length - 1].focus(); }
      else if (!e.shiftKey && n === f.length - 1) { e.preventDefault(); f[0].focus(); }
    }
  });
  const beiGroesse = () => { if (z < zMin()) setze(zMin(), 0, 0); };
  window.addEventListener('resize', beiGroesse);

  const schliesse = () => {
    window.removeEventListener('resize', beiGroesse); window.removeEventListener('pointermove', zieh); window.removeEventListener('pointerup', loslassen);
    for (const t of teile) { t.s.setAttribute('width', t.w); t.s.setAttribute('height', t.h); }
    wrap.classList.remove('bfv-wrap', 'bfv-zieht'); info.classList.remove('bfv-info');
    platzW.replaceWith(wrap); platzI.replaceWith(info);
    wrap.scrollLeft = scrollVorher;
    box.remove(); document.documentElement.classList.remove('pv-offen');
    if (vorher && vorher.isConnected) vorher.focus({ preventScroll: true });
  };
  document.body.append(box);
  document.documentElement.classList.add('pv-offen');
  oeffneUeberlagerung(schliesse);
  ganz();
  box.querySelector('.pv-zu').focus();
}

/* ---------- Plan-Betrachter: zoomen, verschieben, wischen ---------- */
function planListeSeite() {
  const gesehen = new Set(); const liste = [];
  for (const a of document.querySelectorAll('#inhalt a[data-plan]')) {
    const src = a.getAttribute('href');
    if (gesehen.has(src)) continue;
    gesehen.add(src); liste.push({ src, titel: a.dataset.plan });
  }
  return liste;
}
function planeVon(b) {
  const liste = [];
  if (b.gleisplan) liste.push({ src: planQuelle(b.gleisplan), titel: 'Gleisplan ' + b.name });
  for (const x of b.unterlagen || []) if (x.bild) liste.push({ src: planQuelle(x.bild), titel: x.titel + ', ' + b.name });
  return liste;
}
function zeigePlan(src, liste) {
  if (ueberlagerung) return;
  liste = liste && liste.length ? liste : planListeSeite();
  let i = liste.findIndex((p) => p.src === src);
  if (i < 0) { liste = [{ src, titel: '' }]; i = 0; }
  const mehrere = liste.length > 1;
  const vorher = document.activeElement;
  const bild = h('img', { class: 'pv-bild', alt: '', draggable: 'false' });
  const buehne = h('div', { class: 'pv-buehne' }, bild);
  const titel = h('h2', { class: 'pv-titel', id: 'pv-titel' });
  const zahl = h('span', { class: 'pv-zahl' });
  const laedt = h('p', { class: 'pv-laedt', role: 'status' });
  const knopf = (text, label, fn, klasse) => h('button', { type: 'button', class: 'pv-knopf' + (klasse ? ' ' + klasse : ''), 'aria-label': label, title: label, onclick: fn }, text);
  const original = h('a', { class: 'pv-knopf pv-text', target: '_blank', rel: 'noopener', title: 'Plan als Datei in neuem Fenster öffnen' }, 'Original');
  const schliessK = knopf('×', 'Schließen', () => schliesseUeberlagerung(), 'pv-zu');
  const box = h('div', { class: 'pv', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'pv-titel' },
    h('div', { class: 'pv-leiste' },
      h('div', { class: 'pv-kopf' }, titel, mehrere ? zahl : null),
      h('div', { class: 'pv-knoepfe' },
        knopf('−', 'Verkleinern', () => zoomMitte(1 / 1.6)),
        knopf('+', 'Vergrößern', () => zoomMitte(1.6)),
        knopf('Ganz', 'Ganzen Plan zeigen', () => einpassen(), 'pv-text'),
        original, schliessK)),
    buehne, laedt,
    mehrere ? [knopf('‹', 'Voriger Plan', () => wechsle(-1), 'pv-nav pv-nav-l'), knopf('›', 'Nächster Plan', () => wechsle(1), 'pv-nav pv-nav-r')] : null,
    h('p', { class: 'pv-hilfe' }, 'Zoomen mit zwei Fingern, Mausrad oder doppeltem Tippen.' + (mehrere ? ' Wischen oder Pfeiltasten wechseln den Plan.' : '')));

  /* z: Zoom relativ zur eingepassten Größe. Während der Geste wird nur per transform skaliert (flüssig),
     danach bekommt das Bild die echte Größe, damit die Vektorgrafik scharf neu gezeichnet wird. */
  let nw = 1, nh = 1, fit = 1, z = 1, x = 0, y = 0, cw = 1, festT = null, bereit = false, wisch = 0;
  const zMax = () => Math.max(4, 12000 / (nw * fit));
  const flaeche = () => buehne.getBoundingClientRect();
  function zeichne() {
    const b = flaeche(); const w = nw * fit * z, hh = nh * fit * z;
    x = w <= b.width ? (b.width - w) / 2 : Math.min(0, Math.max(b.width - w, x));
    y = hh <= b.height ? (b.height - hh) / 2 : Math.min(0, Math.max(b.height - hh, y));
    bild.style.transform = 'translate(' + (x + wisch) + 'px,' + y + 'px) scale(' + (w / cw) + ')';
    clearTimeout(festT); festT = setTimeout(fest, 160);
  }
  function fest() {
    const w = nw * fit * z, hh = nh * fit * z;
    const dpr = window.devicePixelRatio || 1;
    const s = Math.min(1, Math.sqrt(16e6 / (w * hh * dpr * dpr))); // Speicher im Handy schonen
    cw = w * s;
    bild.style.width = cw + 'px'; bild.style.height = hh * s + 'px';
    bild.style.transform = 'translate(' + (x + wisch) + 'px,' + y + 'px) scale(' + (w / cw) + ')';
  }
  function einpassen() {
    if (!bereit) return;
    const b = flaeche(); fit = Math.min(b.width / nw, b.height / nh); z = 1; cw = nw * fit;
    zeichne(); fest();
  }
  function zoomBei(nz, px, py) {
    nz = Math.min(zMax(), Math.max(1, nz));
    x = px - (px - x) * nz / z; y = py - (py - y) * nz / z; z = nz;
    zeichne();
  }
  function zoomMitte(f) { const b = flaeche(); zoomBei(z * f, b.width / 2, b.height / 2); }
  function laden(n) {
    i = (n + liste.length) % liste.length;
    const p = liste[i];
    titel.textContent = p.titel || 'Plan'; zahl.textContent = (i + 1) + ' / ' + liste.length; original.href = p.src;
    if (bild.getAttribute('src') === p.src) return;
    bereit = false; wisch = 0; bild.style.opacity = '0'; laedt.textContent = 'Plan wird geladen …'; laedt.hidden = false;
    bild.onload = () => {
      nw = bild.naturalWidth || 1000; nh = bild.naturalHeight || 700; bereit = true; laedt.hidden = true;
      einpassen();
      /* Lange, flache Pläne (Lagepläne) wären im Hochformat winzig: dann vergrößert am linken Ende beginnen */
      const b = flaeche();
      if (nh * fit < 0.35 * b.height) { z = Math.min(4, 0.6 * b.height / (nh * fit)); x = 0; zeichne(); fest(); }
      bild.style.opacity = '1';
    };
    bild.onerror = () => { laedt.textContent = 'Der Plan konnte nicht geladen werden. Ohne Netz sind nur Pläne da, die schon einmal geöffnet wurden.'; };
    bild.setAttribute('src', p.src);
  }
  function wechsle(r) { if (mehrere) laden(i + r); }

  const zeiger = new Map(); let start = null; let tipp = { t: 0, x: 0, y: 0 };
  const abstand = (p) => Math.hypot(p[0].x - p[1].x, p[0].y - p[1].y);
  function beginne() {
    const p = [...zeiger.values()]; const b = flaeche();
    if (p.length === 1) start = { art: 'zieh', sx: p[0].x, sy: p[0].y, x, y, t: Date.now(), weit: false };
    else if (p.length >= 2) start = { art: 'zwei', d: abstand(p) || 1, mx: (p[0].x + p[1].x) / 2 - b.left, my: (p[0].y + p[1].y) / 2 - b.top, z, x, y };
  }
  buehne.addEventListener('pointerdown', (e) => {
    if (!bereit) return;
    try { buehne.setPointerCapture(e.pointerId); } catch { /* egal */ }
    zeiger.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (zeiger.size > 1) wisch = 0;
    beginne();
  });
  buehne.addEventListener('pointermove', (e) => {
    if (!zeiger.has(e.pointerId) || !start) return;
    zeiger.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const p = [...zeiger.values()];
    if (start.art === 'zwei' && p.length >= 2) {
      const b = flaeche();
      const nz = Math.min(zMax(), Math.max(1, start.z * abstand(p) / start.d));
      const mx = (p[0].x + p[1].x) / 2 - b.left, my = (p[0].y + p[1].y) / 2 - b.top;
      x = mx - (start.mx - start.x) * nz / start.z; y = my - (start.my - start.y) * nz / start.z; z = nz;
      zeichne();
    } else if (start.art === 'zieh') {
      const dx = p[0].x - start.sx, dy = p[0].y - start.sy;
      if (Math.abs(dx) + Math.abs(dy) > 8) start.weit = true;
      if (z <= 1.01 && mehrere) wisch = dx; else { x = start.x + dx; y = start.y + dy; }
      zeichne();
    }
  });
  function ende(e) {
    if (!zeiger.has(e.pointerId)) return;
    zeiger.delete(e.pointerId);
    if (start && start.art === 'zieh' && zeiger.size === 0) {
      const w = wisch; wisch = 0;
      if (Math.abs(w) > 70) wechsle(w < 0 ? 1 : -1); else zeichne();
      if (!start.weit && Date.now() - start.t < 300) {
        const jetzt = Date.now(); const b = flaeche();
        if (jetzt - tipp.t < 350 && Math.hypot(e.clientX - tipp.x, e.clientY - tipp.y) < 30) {
          if (z > 1.5) { z = 1; zeichne(); } else zoomBei(3, e.clientX - b.left, e.clientY - b.top);
          tipp = { t: 0, x: 0, y: 0 };
        } else tipp = { t: jetzt, x: e.clientX, y: e.clientY };
      }
    }
    start = null;
    if (zeiger.size > 0) beginne();
  }
  buehne.addEventListener('pointerup', ende);
  buehne.addEventListener('pointercancel', ende);
  buehne.addEventListener('wheel', (e) => {
    if (!bereit) return;
    e.preventDefault();
    const b = flaeche();
    zoomBei(z * Math.exp(-e.deltaY * (e.deltaMode ? 0.05 : 0.0015)), e.clientX - b.left, e.clientY - b.top);
  }, { passive: false });
  box.addEventListener('keydown', (e) => {
    const schritt = 90;
    if (e.key === 'Escape') { e.preventDefault(); schliesseUeberlagerung(); }
    else if ((e.key === 'ArrowRight' || e.key === 'ArrowLeft') && z <= 1.01 && mehrere) { e.preventDefault(); wechsle(e.key === 'ArrowRight' ? 1 : -1); }
    else if (e.key.startsWith('Arrow') && z > 1.01) {
      e.preventDefault();
      if (e.key === 'ArrowRight') x -= schritt; if (e.key === 'ArrowLeft') x += schritt;
      if (e.key === 'ArrowDown') y -= schritt; if (e.key === 'ArrowUp') y += schritt;
      zeichne();
    } else if (e.key === '+' || e.key === '=') { e.preventDefault(); zoomMitte(1.4); }
    else if (e.key === '-') { e.preventDefault(); zoomMitte(1 / 1.4); }
    else if (e.key === '0') { e.preventDefault(); einpassen(); }
    else if (e.key === 'Tab') { // Fokus bleibt im Betrachter
      const f = [...box.querySelectorAll('button, a[href]')];
      const n = f.indexOf(document.activeElement);
      if (e.shiftKey && n <= 0) { e.preventDefault(); f[f.length - 1].focus(); }
      else if (!e.shiftKey && n === f.length - 1) { e.preventDefault(); f[0].focus(); }
    }
  });
  const beiGroesse = () => {
    if (!bereit) return;
    const b = flaeche(); const alt = fit;
    fit = Math.min(b.width / nw, b.height / nh);
    z = Math.max(1, z * alt / fit);
    zeichne(); fest();
  };
  window.addEventListener('resize', beiGroesse);
  const schliesse = () => {
    clearTimeout(festT);
    window.removeEventListener('resize', beiGroesse);
    box.remove();
    document.documentElement.classList.remove('pv-offen');
    if (vorher && vorher.focus) vorher.focus({ preventScroll: true });
  };
  document.body.append(box);
  document.documentElement.classList.add('pv-offen');
  oeffneUeberlagerung(schliesse);
  laden(i);
  schliessK.focus();
}

/* ---------- Suche über alle Inhalte ---------- */
const SUCH_GRUPPEN = ['Seiten', 'Räume', 'Betriebsstellen', 'Pläne', 'Elemente', 'Fehlerbilder', 'Klappen', 'Datenblätter', 'Züge', 'Abkürzungen'];
const kuerzen = (t, n) => { t = String(t || ''); return t.length > n ? t.slice(0, n - 1).trimEnd() + ' …' : t; };
function springeZu(id) { const el = document.getElementById(id); if (el) el.scrollIntoView({ block: 'start' }); else window.scrollTo(0, 0); }
function zuBst(id) {
  const r = raumVonBst(id);
  zustand.seite = null; zustand.reiter = 'raum'; zustand.raum = r ? r.id : null; zustand.bst = id;
  zustand.typ = zustand.element = zustand.stoerung = '';
  render(); springeZu(id);
}
function zuDatenblatt(id) {
  const r = raumVonBst(id);
  zustand.seite = null; zustand.reiter = 'unterlagen'; zustand.raum = r ? r.id : null;
  render(); springeZu('u-' + id);
}
function zuElement(el) {
  zustand.seite = null; zustand.reiter = 'stoersuche'; zustand.bst = el.betriebsstelle; zustand.typ = el.typ;
  zustand.element = el.id; zustand.stoerung = ''; zustand.suche = '';
  render(); window.scrollTo(0, 0);
}
function zurStoersuche(fn) { return () => { zustand.seite = null; zustand.reiter = 'stoersuche'; fn(); }; }
function suchIndex() {
  const e = [];
  const hierRaum = raumById(zustand.raum);
  const neu = (gruppe, titel, zusatz, extra, los, bstId) => e.push({ gruppe, titel, zusatz: zusatz || '', t: norm(titel),
    heu: norm([titel, zusatz, ...(extra || [])].filter(Boolean).join(' ')), los,
    hier: !!(hierRaum && bstId && hierRaum.betriebsstellen.includes(bstId)) });
  neu('Seiten', 'Übersicht', 'Alle Räume, Übersichtsplan, Bildfahrplan', ['Start'], () => { zustand.seite = null; zustand.raum = null; zustand.bst = null; zustand.reiter = 'raum'; render(); window.scrollTo(0, 0); });
  if (daten.anlage && daten.anlage.betriebsfeld) neu('Seiten', 'Geschichte und Funktionsweise', 'Das Betriebsfeld', ['Historie', 'Finanzierung', 'Betriebsfeld'], zeigeBetriebsfeld);
  neu('Seiten', 'Bildfahrplan Gesamtstrecke', 'Zeit-Weg-Linien aller Betriebsstellen', [], zeigeGesamt);
  neu('Seiten', 'Störsuche', 'Störung Schritt für Schritt eingrenzen', ['Fehler', 'Störung'], () => wechsleReiter('stoersuche'));
  neu('Seiten', 'QR-Codes drucken', 'Aushänge für die Räume', [], () => { location.href = 'qr.html'; });
  if (!sitzung) neu('Seiten', 'Lehrer-Anmeldung', 'Inhalte bearbeiten', ['Login', 'Bearbeiten'], () => { zustand.seite = 'anmeldung'; render(); window.scrollTo(0, 0); });
  for (const r of daten.raeume) neu('Räume', r.name, r.betriebsstellen.map((b) => bstById(b)?.name || b).join(', '), [], () => geheZuRaum(r.id));
  for (const b of daten.betriebsstellen) {
    const raum = raumVonBst(b.id);
    neu('Betriebsstellen', b.name, [b.ril100, raum && raum.name, b.stellwerke.map((s) => s.name).join(', ')].filter(Boolean).join(' · '),
      [b.kuerzel, b.stellwerke.map((s) => s.bauform).join(' ')], () => zuBst(b.id), b.id);
    const plaene = planeVon(b);
    for (const p of plaene) neu('Pläne', p.titel, '', [b.kuerzel, b.ril100], () => zeigePlan(p.src, plaene), b.id);
    for (const z of datenblattZeilen(b)) neu('Datenblätter', z.feld + ': ' + kuerzen(z.wert, 80), b.name, [z.wert, b.kuerzel], () => zuDatenblatt(b.id), b.id);
  }
  const u = daten.anlage && daten.anlage.uebersichtsplan;
  if (u && u.bild) neu('Pläne', u.titel, 'Ganzes Betriebsfeld', ['Übersicht'], () => zeigePlan(planQuelle(u.bild), [{ src: planQuelle(u.bild), titel: u.titel }]));
  for (const el of daten.elemente) {
    const b = bstById(el.betriebsstelle);
    neu('Elemente', el.name, [b && b.name, el.typ, el.klappe ? 'Klappe ' + el.klappe : ''].filter(Boolean).join(' · '), [b && b.kuerzel, b && b.ril100], () => zuElement(el), el.betriebsstelle);
  }
  for (const s of daten.stoerungen) {
    const el = elementById(s.element); if (!el) continue;
    const b = bstById(el.betriebsstelle);
    neu('Fehlerbilder', s.fehlerbild || 'ohne Fehlerbild', [el.name, b && b.kuerzel].filter(Boolean).join(' · '),
      [s.ursache, s.anzeige, s.betriebsmittel, s.klappe, s.massnahme], zurStoersuche(() => waehleTreffer(s, el)));
  }
  for (const v of daten.vorlagen || []) neu('Fehlerbilder', v.fehlerbild || 'ohne Fehlerbild', 'Elementart ' + v.elementtyp, [v.anzeige, v.ursache, v.massnahme], zurStoersuche(() => waehleVorlage(v)));
  for (const k of daten.klappen) {
    const r = raumById(k.raum);
    neu('Klappen', 'Klappe ' + k.nr, [r && r.name, k.lage].filter(Boolean).join(' · '), [k.nr], zurStoersuche(() => { zustand.suche = k.nr; render(); window.scrollTo(0, 0); }));
  }
  const zuege = new Set();
  for (const fp of daten.fahrplaene || []) for (const z of fp.zeilen || []) {
    if (!z.nr || zuege.has(z.nr + '|' + fp.betriebsstelle)) continue;
    zuege.add(z.nr + '|' + fp.betriebsstelle);
    const b = bstById(fp.betriebsstelle);
    neu('Züge', [z.zug, z.nr].filter(Boolean).join(' '), [b && b.name, [z.von, z.nach].filter(Boolean).join(' → '), fp.fenster].filter(Boolean).join(' · '), [], () => zuDatenblatt(fp.betriebsstelle), fp.betriebsstelle);
  }
  for (const [k, a] of abkMuster().map) neu('Abkürzungen', a.wort, a.lang + (a.text ? '. ' + a.text : ''), [a.lang], null);
  return e;
}
function lupe() {
  const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  s.setAttribute('viewBox', '0 0 24 24'); s.setAttribute('width', '20'); s.setAttribute('height', '20'); s.setAttribute('aria-hidden', 'true');
  s.innerHTML = '<circle cx="10.5" cy="10.5" r="6.5" fill="none" stroke="currentColor" stroke-width="2.2"/><path d="M15.5 15.5 21 21" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"/>';
  return s;
}
function oeffneSuche() {
  if (ueberlagerung || !daten) return;
  schliesseAbk();
  const index = suchIndex();
  const vorher = document.activeElement;
  const feld = h('input', { type: 'search', class: 'gs-feld', autocomplete: 'off', spellcheck: 'false', enterkeyhint: 'go',
    placeholder: 'Raum, Signal, Weiche, Zugnummer, Abkürzung …', 'aria-label': 'Suchbegriff',
    role: 'combobox', 'aria-expanded': 'true', 'aria-controls': 'gs-liste', 'aria-autocomplete': 'list' });
  const liste = h('div', { class: 'gs-liste', id: 'gs-liste', role: 'listbox', 'aria-label': 'Treffer' });
  const status = h('p', { class: 'gs-status', 'aria-live': 'polite' });
  const box = h('div', { class: 'gs', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Suche' },
    h('div', { class: 'gs-fenster' },
      h('div', { class: 'gs-kopf' }, h('span', { class: 'gs-lupe' }, lupe()), feld,
        h('button', { type: 'button', class: 'knopf', onclick: () => schliesseUeberlagerung() }, 'Schließen')),
      status, liste));
  let wahl = []; let aktiv = 0;
  function gruppe(name, eintraege) {
    const g = h('div', { role: 'group', 'aria-label': name }, h('div', { class: 'gs-gruppe', 'aria-hidden': 'true' }, name));
    for (const x of eintraege) {
      if (!x.los) { g.append(h('div', { class: 'gs-erkl', role: 'option', 'aria-disabled': 'true' }, h('strong', {}, x.titel), ' ', x.zusatz)); continue; }
      const n = wahl.length; wahl.push(x);
      g.append(h('button', { type: 'button', class: 'gs-treffer', id: 'gs-o-' + n, role: 'option', tabindex: '-1', 'aria-selected': 'false',
        onclick: () => waehle(n), onpointermove: () => { if (aktiv !== n) { aktiv = n; markiere(false); } } },
        h('strong', {}, x.titel), x.zusatz ? h('span', {}, x.zusatz) : null));
    }
    liste.append(g);
  }
  function suche() {
    const roh = feld.value.trim();
    const worte = roh.split(/\s+/).map(norm).filter(Boolean);
    liste.replaceChildren(); wahl = []; aktiv = 0;
    if (!worte.length) {
      status.textContent = 'Zum Beispiel „Weiche 4“, „Zs 1“, „Fdl“, „Verschlussplan“ oder eine Zugnummer.';
      gruppe('Räume', index.filter((x) => x.gruppe === 'Räume'));
      markiere(false); return;
    }
    const q = worte.join('');
    const treffer = [];
    for (const x of index) {
      const p = x.t === q ? 100 : x.t.startsWith(q) ? 80 : x.t.includes(q) ? 60 : x.heu.includes(q) ? 40 : worte.length > 1 && worte.every((w) => x.heu.includes(w)) ? 20 : 0;
      if (p) treffer.push({ p: p + (x.hier ? 5 : 0), x }); // Treffer aus dem eigenen Raum zuerst
    }
    if (!treffer.length) { status.textContent = 'Nichts gefunden für „' + roh + '“. Prüfe die Schreibweise oder versuche einen kürzeren Begriff.'; return; }
    status.textContent = treffer.length + ' Treffer';
    const gruppen = SUCH_GRUPPEN.map((g) => {
      const t = treffer.filter((r) => r.x.gruppe === g).sort((a, b) => b.p - a.p || a.x.titel.localeCompare(b.x.titel, 'de', { numeric: true }));
      return { g, t, best: t.length ? t[0].p : 0 };
    }).filter((r) => r.t.length).sort((a, b) => b.best - a.best || SUCH_GRUPPEN.indexOf(a.g) - SUCH_GRUPPEN.indexOf(b.g));
    for (const r of gruppen) gruppe(r.g, r.t.slice(0, r.g === 'Abkürzungen' ? 3 : 6).map((t) => t.x));
    markiere(false);
  }
  function markiere(sichtbar) {
    wahl.forEach((_, n) => { const el = document.getElementById('gs-o-' + n); if (el) el.setAttribute('aria-selected', n === aktiv ? 'true' : 'false'); });
    const a = document.getElementById('gs-o-' + aktiv);
    if (a) { feld.setAttribute('aria-activedescendant', a.id); if (sichtbar) a.scrollIntoView({ block: 'nearest' }); }
    else feld.removeAttribute('aria-activedescendant');
  }
  function waehle(n) { const x = wahl[n]; if (x) schliesseUeberlagerung(x.los); }
  feld.addEventListener('input', suche);
  feld.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (wahl.length) { aktiv = (aktiv + (e.key === 'ArrowDown' ? 1 : -1) + wahl.length) % wahl.length; markiere(true); }
    } else if (e.key === 'Enter') { e.preventDefault(); waehle(aktiv); }
  });
  box.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.preventDefault(); schliesseUeberlagerung(); } });
  box.addEventListener('click', (e) => { if (e.target === box) schliesseUeberlagerung(); });
  const schliesse = () => {
    box.remove();
    document.documentElement.classList.remove('gs-offen');
    if (vorher && vorher.focus) vorher.focus({ preventScroll: true });
  };
  document.body.append(box);
  document.documentElement.classList.add('gs-offen');
  oeffneUeberlagerung(schliesse);
  suche();
  feld.focus();
}

/* ---------- Abkürzungen antippbar ---------- */
/* Allgemeine Fachbegriffe des Eisenbahnbetriebs (Signalbuch, Fahrdienstvorschrift, DR-Bauformen).
   Abkürzungen, die in den Plänen nicht erklärt sind (Tasten im Pultplan, Merkhinweise), stehen hier bewusst nicht. */
const ABKUERZUNGEN = [
  ['Fdl', 'Fahrdienstleiter', 'Regelt die Zugfahrten auf seiner Betriebsstelle und stellt dafür die Fahrwege ein.'],
  ['Bf', 'Bahnhof', ''],
  ['Bk', 'Blockstelle', 'Betriebsstelle auf der freien Strecke. Sie teilt die Strecke in Blockabschnitte, in jedem darf nur ein Zug fahren.'],
  ['Abzw', 'Abzweigstelle', 'Betriebsstelle auf der freien Strecke, an der Züge auf eine andere Strecke übergehen können.'],
  ['Stw', 'Stellwerk', ''],
  ['ESTW', 'Elektronisches Stellwerk', ''],
  ['ESTW-UZ', 'Unterzentrale eines elektronischen Stellwerks', ''],
  ['GS', 'Gleisbildstellwerk', 'Stellwerk, das über einen Stelltisch mit Gleisbild bedient wird.'],
  ['GS II DR', 'Gleisbildstellwerk der Bauform GS II DR', 'Relaisstellwerk der Deutschen Reichsbahn.'],
  ['GS III Sp 68', 'Gleisbildstellwerk der Bauform GS III Sp 68', 'Relaisstellwerk der Deutschen Reichsbahn in Spurplantechnik.'],
  ['AB 60', 'Automatischer Streckenblock AB 60', 'Selbsttätiger Streckenblock der Deutschen Reichsbahn.'],
  ['AB 63', 'Automatischer Streckenblock AB 63', 'Selbsttätiger Streckenblock der Deutschen Reichsbahn.'],
  ['AB 70', 'Automatischer Streckenblock AB 70', 'Selbsttätiger Streckenblock der Deutschen Reichsbahn.'],
  ['RB II 60', 'Relaisblock RB II 60', 'Streckenblock der Deutschen Reichsbahn in Relaistechnik.'],
  ['DR', 'Deutsche Reichsbahn', 'Staatsbahn der DDR, bis 1993.'],
  ['DB', 'Deutsche Bahn', ''],
  ['Zs 1', 'Ersatzsignal', 'Erlaubt, am Halt zeigenden oder gestörten Hauptsignal ohne schriftlichen Befehl vorbeizufahren.'],
  ['Zs 2', 'Richtungsanzeiger', ''],
  ['Zs 3', 'Geschwindigkeitsanzeiger', ''],
  ['Zs 6', 'Gegengleisanzeiger', ''],
  ['Zs 8', 'Gegengleisfahrt-Ersatzsignal', 'Erlaubt, am Halt zeigenden oder gestörten Hauptsignal vorbeizufahren und auf dem Gegengleis weiterzufahren.'],
  ['Hp 0', 'Halt', 'Signalbegriff an Hauptsignalen.'],
  ['Hp 1', 'Fahrt', 'Signalbegriff an Hauptsignalen.'],
  ['Hp 2', 'Langsamfahrt', 'Signalbegriff an Hauptsignalen.'],
  ['Sh 0', 'Halt! Fahrverbot', ''],
  ['Sh 1', 'Fahrverbot aufgehoben', ''],
  ['Ra 10', 'Rangierhalttafel', 'Über die Tafel hinaus darf nicht rangiert werden.'],
  ['Ra 11', 'Wartezeichen', 'Vor der Weiterfahrt den Auftrag zur Rangierfahrt abwarten.'],
  ['Ra 12', 'Grenzzeichen', 'Bis hierhin darf ein Gleis besetzt sein, ohne Fahrten auf dem Nachbargleis zu gefährden.'],
  ['Ne 1', 'Trapeztafel', 'Kennzeichnet die Stelle, an der bestimmte Züge vor einer Betriebsstelle halten müssen.'],
  ['Hl', 'Hl-Signale', 'Lichtsignalsystem der Deutschen Reichsbahn.'],
  ['PZB', 'Punktförmige Zugbeeinflussung', 'Überwacht an Signalen, ob der Triebfahrzeugführer richtig reagiert, und bremst sonst den Zug.'],
  ['GSM-R', 'Zugfunk GSM-R', 'Digitaler Mobilfunk der Eisenbahn.'],
  ['VzG', 'Verzeichnis der örtlich zulässigen Geschwindigkeiten', 'Die Nummer dahinter ist die Streckennummer.'],
  ['Ril 100', 'Richtlinie 100', 'Verzeichnis der Betriebsstellen und ihrer Abkürzungen.'],
  ['Ril 301', 'Richtlinie 301', 'Signalbuch.'],
  ['Ril 408', 'Richtlinie 408', 'Fahrdienstvorschrift: Züge fahren und Rangieren.'],
  ['Ril 482', 'Richtlinie 482', 'Signalanlagen bedienen.'],
  ['DV 408', 'Dienstvorschrift 408', 'Fahrdienstvorschriften der Deutschen Reichsbahn.'],
  ['DV 873', 'Dienstvorschrift 873', 'Dienstvorschrift der Deutschen Reichsbahn. Die DV 873/51 ist laut den Unterlagen die Bedienvorschrift für das GS III Sp 68.'],
  ['HV 73', 'Handverschluss HV 73', 'Sichert eine Weiche von Hand in ihrer Lage.'],
  ['BÜ', 'Bahnübergang', ''],
  ['BÜP', 'Bahnübergangsposten', 'Mitarbeiter, der einen Bahnübergang vor Ort sichert.'],
  ['Tfz', 'Triebfahrzeug', ''],
  ['Tf', 'Triebfahrzeugführer', ''],
  ['RB', 'Regionalbahn', 'Zuggattung im Nahverkehr.'],
  ['RE', 'Regional-Express', 'Zuggattung im Nahverkehr mit weniger Halten als die Regionalbahn.'],
  ['ICE', 'Intercity-Express', 'Zuggattung im Fernverkehr.'],
  ['Esig', 'Einfahrsignal', ''],
  ['Asig', 'Ausfahrsignal', ''],
  ['Zsig', 'Zwischensignal', ''],
  ['Bksig', 'Blocksignal', ''],
  ['Vsig', 'Vorsignal', ''],
  ['Fstr', 'Fahrstraße', ''],
  ['Dweg', 'Durchrutschweg', ''],
  ['H0', 'Baugröße H0', 'Modellbahn-Baugröße mit 16,5 mm Spurweite.'],
  ['EBF', 'Eisenbahnbetriebsfeld', '']
];
const ABK_QUELLE = 'Allgemeine Erklärung, nicht aus den Unterlagen des Betriebsfelds.';
const ABK_AUS = 'a, button, select, option, input, textarea, summary, label, h1, h2, h3, th, dt, svg, .db-chip, .db-sprung, .abk, .klappenschild, .gleisbild, .tafel-kopf, .fuss, .gs, .pv';
let abkCache = null;
function abkMuster() {
  const ril = daten.betriebsstellen.filter((b) => b.ril100).map((b) => b.ril100 + '|' + b.name).join(';');
  if (abkCache && abkCache.ril === ril) return abkCache;
  const map = new Map();
  for (const [wort, lang, text] of ABKUERZUNGEN) map.set(wort.replace(/\s+/g, ''), { wort, lang, text, quelle: ABK_QUELLE });
  for (const b of daten.betriebsstellen) {
    if (!b.ril100 || map.has(b.ril100.replace(/\s+/g, ''))) continue;
    map.set(b.ril100.replace(/\s+/g, ''), { wort: b.ril100, lang: b.name, text: 'Kürzel der Betriebsstelle nach Ril 100.', quelle: 'Aus den Daten der App.' });
  }
  const alt = [...map.values()].map((a) => a.wort).sort((a, b) => b.length - a.length)
    .map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s?')).join('|');
  let re = null;
  try { re = new RegExp('(^|[^\\p{L}\\p{N}])(' + alt + ')(?![\\p{L}\\p{N}])', 'gu'); } catch { re = null; }
  abkCache = { ril, map, re };
  return abkCache;
}
/* Kennzeichnet in jedem Abschnitt das erste Vorkommen einer bekannten Abkürzung. Antippen zeigt die Erklärung. */
function markiereAbk(wurzel) {
  if (zustand.seite === 'anmeldung' || (!zustand.seite && zustand.reiter === 'bearbeiten')) return;
  const m = abkMuster();
  if (!m.re) return;
  const knoten = [];
  const gang = document.createTreeWalker(wurzel, NodeFilter.SHOW_TEXT);
  for (let n = gang.nextNode(); n; n = gang.nextNode()) {
    const p = n.parentElement;
    if (p && /[A-ZÄÖÜ]/.test(n.nodeValue) && !p.closest(ABK_AUS)) knoten.push(n);
  }
  const gesehen = new Map();
  for (const n of knoten) {
    const text = n.nodeValue;
    const bereich = n.parentElement.closest('table, details, .befund, .abschnitt, section') || wurzel;
    let set = gesehen.get(bereich);
    if (!set) gesehen.set(bereich, set = new Set());
    const teile = []; let pos = 0; let t;
    m.re.lastIndex = 0;
    while ((t = m.re.exec(text))) {
      const wort = t[2]; const k = wort.replace(/\s+/g, ''); const anfang = t.index + t[1].length;
      if (set.has(k) || !m.map.has(k)) continue;
      set.add(k);
      teile.push(text.slice(pos, anfang), h('button', { type: 'button', class: 'abk', 'data-abk': k, 'aria-expanded': 'false' }, wort));
      pos = anfang + wort.length;
    }
    if (teile.length) { teile.push(text.slice(pos)); n.replaceWith(...teile.filter((x) => x !== '')); }
  }
}
let abkPop = null;
function zeigeAbk(k) {
  schliesseAbk();
  const a = abkMuster().map.get(k.dataset.abk);
  if (!a) return;
  const el = h('div', { class: 'abk-pop', role: 'tooltip', id: 'abk-pop' },
    h('strong', {}, k.textContent.trim() + ': ' + a.lang), a.text ? h('span', {}, a.text) : null, h('span', { class: 'abk-quelle' }, a.quelle));
  document.body.append(el);
  const breite = Math.min(320, document.documentElement.clientWidth - 16);
  el.style.width = breite + 'px';
  const r = k.getBoundingClientRect();
  const links = Math.min(Math.max(8, r.left), document.documentElement.clientWidth - breite - 8);
  let oben = r.bottom + 6;
  if (oben + el.offsetHeight > window.innerHeight - 8 && r.top - 6 - el.offsetHeight > 8) oben = r.top - 6 - el.offsetHeight;
  el.style.left = (links + window.scrollX) + 'px';
  el.style.top = (oben + window.scrollY) + 'px';
  k.setAttribute('aria-expanded', 'true');
  k.setAttribute('aria-describedby', 'abk-pop');
  abkPop = { el, knopf: k };
}
function schliesseAbk() {
  if (!abkPop) return;
  abkPop.el.remove();
  abkPop.knopf.setAttribute('aria-expanded', 'false');
  abkPop.knopf.removeAttribute('aria-describedby');
  abkPop = null;
}

start();
