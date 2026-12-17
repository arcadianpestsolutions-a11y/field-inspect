// Contact import (v214): a spreadsheet of clients (CSV) read into Scope's
// client list, for a business moving across from another system with
// thousands of contacts.
//
// AN IMPORT MESSAGES NOBODY. It makes client records and nothing else: no
// email, no text, no booking notice, no reminder and no job. Dates a file
// carries (last service, next due) are kept on the client as history and as
// a due date Follow-ups lists; Follow-ups never sends by itself (v210), and
// nothing on Scope's server reads these columns (checked for migration 061).
//
// A MATCH IS NEVER OVERWRITTEN. A row that is already a client in Scope (same
// email, any capitals; same Australian phone number however it is written;
// or the same name at the same address) only fills that client's empty
// fields. Two clients already in Scope are never merged. Running the same
// file again adds nobody twice: each row remembers where it came from (the
// file's own id when it has one, else a fingerprint of the row).
//
// v227: A MAYBE IS ASKED, NEVER GUESSED. A row that might be someone already
// here (their phone or email under another name, or the same name with
// nothing else in common) is listed for the owner to decide: same client,
// different client (the default), or skip. A sure match at a new address,
// and the same person at another address further down the file, add that
// address as one of the client's locations; Undo takes those off again.
//
// THE FILE IS READ IN THE BROWSER. Picked by the person inside Scope, read
// here, never sent anywhere as a file.
//
// Pure: bytes and records in, decisions out. No DOM, no database.
// EXPOSES: window.ContactsImport
(() => {
  'use strict';

  const MAX_ROWS = 20000;
  const MAX_BYTES = 15 * 1024 * 1024;
  const CAP = { name: 200, phone: 40, email: 200, address: 300, notes: 2000, ref: 120 };

  // ---------- Reading the bytes ----------
  // UTF-8 (with or without the byte-order mark Excel adds), UTF-16 (Excel's
  // "Unicode text"), and Windows-1252 (Excel's plain "CSV" on Windows, where
  // an e with an accent or a curly apostrophe is one byte, not valid UTF-8).
  function decode(input) {
    const b = input instanceof Uint8Array ? input : new Uint8Array(input || []);
    const dec = (label, bytes, fatal) => new TextDecoder(label, fatal ? { fatal: true } : undefined).decode(bytes);
    if (b[0] === 0xEF && b[1] === 0xBB && b[2] === 0xBF) return { text: dec('utf-8', b.subarray(3)), encoding: 'UTF-8' };
    if (b[0] === 0xFF && b[1] === 0xFE) return { text: dec('utf-16le', b.subarray(2)), encoding: 'UTF-16' };
    if (b[0] === 0xFE && b[1] === 0xFF) return { text: dec('utf-16be', b.subarray(2)), encoding: 'UTF-16' };
    try { return { text: dec('utf-8', b, true), encoding: 'UTF-8' }; } catch (e) { /* not UTF-8 */ }
    return { text: dec('windows-1252', b), encoding: 'Windows-1252' };
  }

  // A spreadsheet that is not a CSV: said in words, by name or by its first
  // bytes (an .xlsx is a zip, an old .xls an OLE file).
  function notCsv(fileName, firstBytes) {
    const n = String(fileName || '').toLowerCase();
    const b = firstBytes instanceof Uint8Array ? firstBytes : new Uint8Array(firstBytes || []);
    const zip = b[0] === 0x50 && b[1] === 0x4B && b[2] === 0x03 && b[3] === 0x04;
    const ole = b[0] === 0xD0 && b[1] === 0xCF && b[2] === 0x11 && b[3] === 0xE0;
    if (/\.(xlsx|xlsm|xls|xlsb|ods|numbers)$/.test(n) || zip || ole) {
      return 'This is a spreadsheet file, not a CSV. Save it as CSV first: in Excel choose File, Save As, '
        + 'and pick "CSV UTF-8 (Comma delimited)". Then choose that file here.';
    }
    if (/\.(pdf|docx?|jpe?g|png|heic|vcf)$/.test(n)) return 'Scope reads a CSV file (a spreadsheet saved as CSV). This file is not one.';
    return '';
  }

  // ---------- Reading the CSV ----------
  // Which of comma, semicolon or tab separates the columns: the one that
  // appears most in the first line, outside quotes. Excel's "sep=;" first
  // line says it outright.
  function detectSeparator(text) {
    const t = String(text || '');
    const hint = /^sep=(.)\r?\n/i.exec(t);
    if (hint) return hint[1];
    let inQ = false;
    const counts = { ',': 0, ';': 0, '\t': 0 };
    for (let i = 0; i < t.length && i < 20000; i++) {
      const c = t[i];
      if (c === '"') inQ = !inQ;
      else if (!inQ && (c === '\n' || c === '\r')) { if (counts[','] + counts[';'] + counts['\t'] > 0) break; }
      else if (!inQ && c in counts) counts[c]++;
    }
    if (counts['\t'] > counts[','] && counts['\t'] >= counts[';']) return '\t';
    if (counts[';'] > counts[',']) return ';';
    return ',';
  }

  // RFC 4180, leniently: quoted fields may hold the separator, line breaks
  // and doubled quotes; CRLF, LF or a lone CR end a row; a quote in the
  // middle of an unquoted field is just a character.
  function parseCsv(text, sepIn) {
    let t = String(text || '');
    if (t.charCodeAt(0) === 0xFEFF) t = t.slice(1);
    const sep = sepIn || detectSeparator(t);
    const hint = /^sep=.\r?\n/i.exec(t);
    if (hint) t = t.slice(hint[0].length);
    const rows = [];
    let row = [];
    let field = '';
    let inQ = false;
    let started = false; // the field began with a quote
    let quoteRow = 0; // v214 review: the row a quote that is still open began on
    const endField = () => { row.push(field); field = ''; started = false; };
    const endRow = () => { endField(); rows.push(row); row = []; };
    for (let i = 0; i < t.length; i++) {
      const c = t[i];
      if (inQ) {
        if (c === '"') {
          if (t[i + 1] === '"') { field += '"'; i++; } else inQ = false;
        } else field += c;
        continue;
      }
      if (c === '"' && field === '' && !started) { inQ = true; started = true; quoteRow = rows.length + 1; continue; }
      if (c === sep) { endField(); continue; }
      if (c === '\r') { if (t[i + 1] === '\n') i++; endRow(); continue; }
      if (c === '\n') { endRow(); continue; }
      field += c;
    }
    // A quote never closed swallowed the rest of the file into one cell:
    // said, not hidden in a row count that quietly dropped.
    const unclosedAt = inQ ? quoteRow : 0;
    if (field !== '' || row.length || started) endRow();
    // Blank lines at the very end are not rows.
    while (rows.length && rows[rows.length - 1].every((v) => String(v).trim() === '')) rows.pop();
    return { rows, separator: sep, unclosedAt };
  }

  // The header row (the first row with anything in it) and the rows under it,
  // every row as long as the header.
  function table(text) {
    const parsed = parseCsv(text);
    const all = parsed.rows;
    let h = 0;
    while (h < all.length && all[h].every((v) => String(v).trim() === '')) h++;
    if (h >= all.length) return { headers: [], rows: [], separator: parsed.separator, tooMany: false, unclosedAt: parsed.unclosedAt };
    const width = Math.max(...all.slice(h, h + 50).map((r) => r.length));
    const headers = [];
    for (let i = 0; i < width; i++) {
      const v = String(all[h][i] || '').replace(/\s+/g, ' ').trim();
      headers.push(v || `Column ${i + 1}`);
    }
    const body = all.slice(h + 1).map((r) => {
      const out = r.slice(0, width).map((v) => String(v == null ? '' : v));
      while (out.length < width) out.push('');
      return out;
    });
    // The file's own line the quote began on (the header is line 1 of the
    // table; blank lines above it count as the file's lines).
    return { headers, rows: body.slice(0, MAX_ROWS), separator: parsed.separator, tooMany: body.length > MAX_ROWS, unclosedAt: parsed.unclosedAt };
  }

  // ---------- Which column is which ----------
  const FIELDS = [
    { key: '', label: 'Ignore this column' },
    { key: 'name', label: 'Name' },
    { key: 'firstName', label: 'First name' },
    { key: 'lastName', label: 'Last name' },
    { key: 'company', label: 'Company or business name' },
    { key: 'phone', label: 'Phone' },
    { key: 'mobile', label: 'Mobile' },
    { key: 'email', label: 'Email' },
    { key: 'address', label: 'Address (all in one)' },
    { key: 'altAddress', label: 'Another address (kept in the notes)' },
    { key: 'street', label: 'Street' },
    { key: 'suburb', label: 'Suburb' },
    { key: 'state', label: 'State' },
    { key: 'postcode', label: 'Postcode' },
    { key: 'notes', label: 'Notes' },
    { key: 'contactType', label: 'Contact type' },
    { key: 'lastService', label: 'Last service date' },
    { key: 'nextDue', label: 'Next due date' },
    { key: 'ref', label: 'Their number in the old system' },
  ];
  const fieldLabel = (key) => (FIELDS.find((f) => f.key === key) || FIELDS[0]).label;

  const squash = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  // Whole headings, squashed (lower case, letters and digits only).
  const EXACT = {
    name: ['name', 'contactname', 'clientname', 'customername', 'fullname', 'contact', 'client', 'customer', 'displayname', 'contactperson', 'person'],
    firstName: ['firstname', 'first', 'givenname', 'forename', 'fname', 'contactfirstname'],
    lastName: ['lastname', 'last', 'surname', 'familyname', 'lname', 'contactlastname', 'contactsurname'],
    company: ['businessname', 'company', 'companyname', 'billingname', 'organisation', 'organization', 'business', 'tradingname', 'entity', 'accountname', 'clientbusinessname'],
    phone: ['phone', 'phonenumber', 'telephone', 'tel', 'landline', 'homephone', 'workphone', 'businessphone', 'contactnumber', 'phone1', 'ph', 'number'],
    mobile: ['mobile', 'mobilephone', 'mobilenumber', 'cell', 'cellphone', 'mob', 'mobileno', 'phone2'],
    email: ['email', 'emailaddress', 'mail', 'contactemail', 'billingemail', 'email1', 'emailaddress1', 'primaryemail'],
    street: ['street', 'streetaddress', 'address1', 'addressline1', 'line1', 'billingstreet', 'street1', 'billingaddressline1', 'addressline2', 'address2', 'street2', 'unit'],
    suburb: ['suburb', 'city', 'town', 'locality', 'billingcity', 'billingsuburb', 'suburbtown', 'citysuburb'],
    state: ['state', 'region', 'billingstate', 'territory', 'statecode'],
    postcode: ['postcode', 'postalcode', 'zip', 'zipcode', 'pcode', 'billingpostcode', 'postcodezip'],
    address: ['address', 'fulladdress', 'billingaddress', 'postaladdress', 'siteaddress', 'propertyaddress', 'serviceaddress', 'location', 'mailingaddress', 'streetaddressfull'],
    notes: ['notes', 'note', 'comments', 'comment', 'description', 'memo', 'details', 'remarks', 'additionalinformation'],
    contactType: ['contacttype', 'type', 'clienttype', 'customertype', 'category', 'group', 'segment', 'contactcategory', 'clientcategory'],
    lastService: ['lastservice', 'lastservicedate', 'lastvisit', 'lastjob', 'lastinspection', 'lastserviced', 'datelastserviced', 'lastjobdate', 'lastvisitdate', 'lasttreatment', 'lastinspectiondate'],
    nextDue: ['nextdue', 'nextduedate', 'nextservice', 'nextservicedate', 'duedate', 'nextinspection', 'reminderdate', 'nextvisit', 'due', 'nextinspectiondate', 'servicedue', 'nextreminder'],
    ref: ['id', 'contactid', 'clientid', 'customerid', 'externalid', 'reference', 'ref', 'accountnumber', 'accountno', 'code', 'customercode', 'clientcode', 'contactnumberid', 'recordid'],
  };
  const EXACT_KEY = new Map();
  for (const [key, list] of Object.entries(EXACT)) for (const h of list) if (!EXACT_KEY.has(h)) EXACT_KEY.set(h, key);
  // Parts of a heading, tried in this order when no whole heading matched.
  const PARTS = [
    [/e-?mail/, 'email'],
    [/mobile|cell/, 'mobile'],
    [/phone|tel\b|telephone/, 'phone'],
    [/post ?code|zip/, 'postcode'],
    [/suburb|city|town/, 'suburb'],
    [/\bstate\b/, 'state'],
    [/next.*(due|service|visit|inspection)|due ?date|reminder/, 'nextDue'],
    [/last.*(service|visit|job|inspection|treatment)/, 'lastService'],
    [/first ?name|given/, 'firstName'],
    [/last ?name|surname|family/, 'lastName'],
    [/company|business|organi[sz]ation|trading/, 'company'],
    [/street|address ?line/, 'street'],
    [/address/, 'address'],
    [/note|comment|remark/, 'notes'],
    [/type|category/, 'contactType'],
    // v214 review: only a heading that says it is a record's own number.
    // "Tax Code" or "Licence Number" is not one: a column that repeats
    // turned most rows into "repeated in the file".
    [/\bid\b|\bref(erence)?\b|(account|customer|client|contact|record)\s*(no|num|number|code|id)\b/, 'ref'],
    [/name/, 'name'],
  ];
  // Fields that may come from more than one column (joined in order). Not
  // the name (v214 review): two "Name" columns were joined into "A A2".
  const MANY = new Set(['street', 'notes', 'phone', 'mobile', 'email']);

  function guessOne(header) {
    const sq = squash(header);
    if (EXACT_KEY.has(sq)) return EXACT_KEY.get(sq);
    const low = String(header || '').toLowerCase();
    for (const [re, key] of PARTS) if (re.test(low)) return key;
    return '';
  }

  // v214 review: which address column is the client's, when a file has more
  // than one. The property (site, service) address is where the work is;
  // a billing or postal one is kept in the notes.
  const SECOND_LINE = /2|unit|line\s*two/i;
  function addressRank(header) {
    const low = String(header || '').toLowerCase();
    if (/site|property|service|job|premises|location/.test(low)) return 3;
    if (/bill|postal|post\b|mail|invoice|po box/.test(low)) return 1;
    return 2;
  }

  // One field per column. A field guessed twice keeps only its first column,
  // except the ones a file often has twice (two phones, two address lines).
  function guessColumns(headers) {
    const used = new Set();
    const keys = (headers || []).map((h) => {
      const key = guessOne(h);
      if (!key) return '';
      if (key === 'address') return key; // sorted out below
      if (used.has(key) && !MANY.has(key)) return '';
      used.add(key);
      return key;
    });
    const addressCols = keys.map((k, i) => (k === 'address' ? i : -1)).filter((i) => i >= 0);
    if (addressCols.length) {
      const best = addressCols.slice().sort((a, b) => addressRank(headers[b]) - addressRank(headers[a]) || a - b)[0];
      addressCols.forEach((i) => { if (i !== best) keys[i] = 'altAddress'; });
      // "Address" beside Suburb, State and Postcode columns is the street:
      // read as all in one, the suburb, state and postcode were lost.
      // So is "Address" beside an "Address 2" (a second line, not a street).
      const parts = keys.some((k) => k === 'suburb' || k === 'state' || k === 'postcode');
      const firstLine = keys.some((k, i) => k === 'street' && !SECOND_LINE.test(String(headers[i] || '')));
      if (parts && !firstLine) keys[best] = 'street';
    }
    return keys;
  }

  // ---------- Tidying a row's values ----------
  // v226 (BREAK-5): Excel's way of keeping a leading zero, ="0412 345 678",
  // is unwrapped to what is inside the quotes.
  const clean = (v) => String(v == null ? '' : v).replace(/ /g, ' ').replace(/[ \t]+/g, ' ').trim()
    .replace(/^="([^"]*)"$/, (all, inner) => inner.trim());
  const cap = (v, n) => (v.length > n ? v.slice(0, n).trim() : v);

  // Australian numbers as one string of digits for matching: "0412 345 678",
  // "+61 412 345 678", "(04) 1234 5678", "61412345678", and "412345678" (a
  // spreadsheet that dropped the leading zero) are one number.
  function phoneKey(phone) {
    let d = String(phone || '').replace(/\D/g, '');
    if (/^610\d{9}$/.test(d)) d = '0' + d.slice(3);
    else if (/^61\d{9}$/.test(d)) d = '0' + d.slice(2);
    else if (/^[23478]\d{8}$/.test(d)) d = '0' + d;
    return d.length >= 8 ? d : '';
  }
  // A number Excel turned into 4.12346E+08 has lost its last digits for good.
  const excelDamaged = (v) => /^\d(\.\d+)?e\+?\d+$/i.test(String(v || '').replace(/\s/g, ''));
  // A number that only lost its leading zero is given it back, spaced the
  // usual way; anything else is kept as written.
  function tidyPhone(v) {
    const raw = clean(v);
    if (!raw) return '';
    if (/^[\d\s]+$/.test(raw)) {
      const d = raw.replace(/\s/g, '');
      if (/^4\d{8}$/.test(d)) return `0${d.slice(0, 3)} ${d.slice(3, 6)} ${d.slice(6)}`;
      if (/^[2378]\d{8}$/.test(d)) return `0${d[0]} ${d.slice(1, 5)} ${d.slice(5)}`;
    }
    return cap(raw, CAP.phone);
  }
  const looksLikeEmail = (v) => /^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/.test(String(v || ''));
  const emailKey = (v) => String(v || '').trim().toLowerCase();

  // v214 review: street types are written one way ("Street" and "St" are
  // one), never dropped: "5 Oak St" and "5 Oak Ave" are two places. Only the
  // state is left out, and the country.
  const STREET_TYPES = {
    street: 'st', road: 'rd', avenue: 'ave', av: 'ave', crescent: 'cres', cr: 'cres', place: 'pl', drive: 'dr',
    court: 'ct', close: 'cl', parade: 'pde', highway: 'hwy', lane: 'ln', terrace: 'tce', boulevard: 'bvd', blvd: 'bvd',
    circuit: 'cct', way: 'wy', grove: 'gr', square: 'sq', esplanade: 'esp', parkway: 'pwy',
  };
  // v226 (review R2): only the accents of Latin, Greek and Cyrillic letters
  // (U+0300 to U+036F) are dropped, so "Renée" is "Renee". Every other mark
  // is part of the letter: a Hindi vowel sign, a Thai tone mark, Japanese
  // dakuten. Dropping them all made राम and रमा one name.
  const noMarks = (s) => { try { return s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').normalize('NFC'); } catch (e) { return s; } };
  const STATE_WORDS = /\b(nsw|vic|qld|sa|wa|tas|act|nt|new south wales|victoria|queensland|australia)\b/g;
  // v226 (BREAK-1): letters of every alphabet count (an address written in
  // Chinese came out as its numbers alone, so "12 X Road" matched "12 Y Road").
  const placeKey = (addr) => noMarks(String(addr || '').toLowerCase()).replace(STATE_WORDS, ' ')
    .split(/[^\p{L}\p{M}\p{N}]+/u).filter(Boolean).map((w) => STREET_TYPES[w] || w).join('');
  // v226 (BREAK-1): names and keys keep letters and numbers of every
  // alphabet. They used to keep a-z and 0-9 only, so 陈伟, 王芳 and Ελένη
  // all came out empty and "agreed" with each other.
  const nameKey = (name) => noMarks(String(name || '').toLowerCase()).replace(/[^\p{L}\p{M}\p{N}]/gu, '');
  // v226 (review R3): the keys as v225 made them (a-z and 0-9 only). A
  // client imported before this update carries a fingerprint made from
  // these, and the same file chosen again must still find them.
  const oldPlaceKey = (addr) => String(addr || '').toLowerCase().replace(STATE_WORDS, ' ')
    .split(/[^a-z0-9]+/).filter(Boolean).map((w) => STREET_TYPES[w] || w).join('');
  const oldNameKey = (name) => String(name || '').toLowerCase().replace(/[^a-z0-9]/g, '');

  // v214 review: whether two names can be the same client. A phone or an
  // email alone said "same client" for a whole agency's tenants, and filled
  // one person's details onto another. Same if one is blank, or every word
  // of the shorter name is in the longer one (an initial counts for its
  // word): "Ada Okafor", "A Okafor" and "Ada Okafor (Gumleaf Realty)" agree;
  // "Callum Hale" and "Marcus Webb" do not.
  const NAME_NOISE = new Set(['mr', 'mrs', 'ms', 'miss', 'dr', 'the', 'and', 'pty', 'ltd', 'co', 'inc']);
  function nameWords(name) {
    return noMarks(String(name || '').toLowerCase()).split(/[^\p{L}\p{M}\p{N}]+/u).filter((w) => w && !NAME_NOISE.has(w));
  }
  function namesAgree(a, b) {
    // A blank name agrees with any (a row with only a phone or email).
    if (!String(a || '').trim() || !String(b || '').trim()) return true;
    const A = nameWords(a);
    const B = nameWords(b);
    // v226 (BREAK-1): two written names that give nothing to compare ("Mr",
    // "???") are the same only if they are written the same; they used to
    // count as agreeing, and one person's details went onto another.
    if (!A.length || !B.length) { const ka = nameKey(a); return !!ka && ka === nameKey(b); }
    // Every word of one is in the other ("A. Quill" and "Ada Quill" agree,
    // either way round); an initial stands for a word it starts.
    const fits = (S, L) => { const all = new Set(L); return S.every((w) => all.has(w) || (w.length === 1 && L.some((x) => x[0] === w))); };
    return A.length <= B.length ? fits(A, B) || (A.length === B.length && fits(B, A)) : fits(B, A);
  }

  // ---------- Contact type ----------
  const CONTACT_TYPES = [
    { key: 'owner', label: 'Owner' },
    { key: 'agent', label: 'Agent / property manager' },
    { key: 'builder', label: 'Builder' },
    { key: 'strata', label: 'Strata' },
    { key: 'business', label: 'Business' },
    { key: 'other', label: 'Other' },
  ];
  function contactTypeFrom(v) {
    const t = clean(v).toLowerCase();
    if (!t) return '';
    if (CONTACT_TYPES.some((c) => c.key === t)) return t;
    if (/strata|body corp|owners? corp/.test(t)) return 'strata';
    if (/agent|agency|real ?estate|property manag|leasing|\bpm\b/.test(t)) return 'agent';
    if (/builder|building|construct|develop/.test(t)) return 'builder';
    if (/owner|home|residen|private|individual|landlord|domestic/.test(t)) return 'owner';
    if (/business|commercial|company|retail|restaurant|caf|warehouse|industrial|school|child ?care|council|government|club|office|shop|factory|pty|ltd/.test(t)) return 'business';
    return 'other';
  }

  // ---------- Dates ----------
  const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
  const nineAm = (y, m, d) => {
    const dt = new Date(y, m - 1, d, 9, 0, 0, 0);
    return dt.getFullYear() === y && dt.getMonth() === m - 1 && dt.getDate() === d ? dt.getTime() : null;
  };
  const fullYear = (y) => (y < 100 ? (y < 70 ? 2000 + y : 1900 + y) : y);
  // 9am on the day, as Scope's own due dates are. Australian day/month order
  // first; a month over 12 means the file was month/day. Null when it is not
  // a date, or not one between 1990 and 2100.
  function parseDate(v) {
    const s = clean(v);
    if (!s) return null;
    let y; let m; let d; let r;
    if ((r = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?:$|[\sT])/.exec(s))) { y = +r[1]; m = +r[2]; d = +r[3]; }
    else if ((r = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})(?:$|\s)/.exec(s))) {
      d = +r[1]; m = +r[2]; y = fullYear(+r[3]);
      if (m > 12 && d <= 12) { const x = d; d = m; m = x; }
    } else if ((r = /^(\d{1,2})(?:st|nd|rd|th)?[\s-]+([a-z]{3,9})\.?[\s,-]+(\d{2,4})(?:$|\s)/i.exec(s))) {
      d = +r[1]; m = MONTHS.indexOf(r[2].slice(0, 3).toLowerCase()) + 1; y = fullYear(+r[3]);
    } else if ((r = /^([a-z]{3,9})\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(\d{4})(?:$|\s)/i.exec(s))) {
      m = MONTHS.indexOf(r[1].slice(0, 3).toLowerCase()) + 1; d = +r[2]; y = +r[3];
    } else if ((r = /^(\d{5})(?:\.\d+)?$/.exec(s)) && +r[1] >= 30000 && +r[1] <= 75000) {
      // A spreadsheet's own day number (days since 30 December 1899).
      const base = new Date(1899, 11, 30, 9, 0, 0, 0);
      base.setDate(base.getDate() + Number(r[1]));
      return base.getFullYear() >= 1990 && base.getFullYear() <= 2100 ? base.getTime() : null;
    } else return null;
    if (!m || m < 1 || m > 12 || y < 1990 || y > 2100) return null;
    return nineAm(y, m, d);
  }

  // ---------- One row as a client ----------
  function valuesOf(row, mapping) {
    const got = {};
    (mapping || []).forEach((key, i) => {
      if (!key) return;
      const v = clean(row[i]);
      if (!v) return;
      (got[key] = got[key] || []).push(v);
    });
    return got;
  }

  // A short fingerprint of a row, so the same row read again is known.
  function fingerprint(text) {
    let h = 0x811c9dc5;
    const s = String(text || '');
    for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
    return h.toString(16).padStart(8, '0');
  }

  // v226 (review R3): a row's fingerprint made with v225's keys (see
  // oldNameKey). Only for a fingerprint, never a number from the old system.
  function oldRowRef(r) {
    const c = r && r.client;
    if (!c || !/^row:/.test(String(c.importRef || ''))) return '';
    const parts = [oldNameKey(c.name), oldPlaceKey(c.address), phoneKey(c.phone), emailKey(c.email)];
    if (r.fileRef) parts.push(r.fileRef);
    return `row:${fingerprint(parts.join('|'))}`;
  }

  function rowToClient(row, mapping) {
    const g = valuesOf(row, mapping);
    const first = (k) => (g[k] && g[k][0]) || '';
    const problems = [];
    const extra = [];

    const person = clean((g.name || []).join(' ')) || clean([first('firstName'), first('lastName')].filter(Boolean).join(' '));
    const company = first('company');
    let name = person && company && nameKey(person) !== nameKey(company) ? `${person} (${company})` : (person || company);
    name = cap(name, CAP.name);

    // Phones: a mobile first (texts reach it), the other kept in the notes.
    const phonesRaw = (g.mobile || []).concat(g.phone || []).flatMap((p) => p.split(/\s*[;/|]\s*|\s+or\s+/i)).filter(Boolean);
    const phones = [];
    for (const p of phonesRaw) {
      if (excelDamaged(p)) { problems.push('phone'); continue; }
      const tidy = tidyPhone(p);
      if (tidy && !phones.some((x) => phoneKey(x) && phoneKey(x) === phoneKey(tidy))) phones.push(tidy);
    }
    const phone = phones[0] || '';
    for (const p of phones.slice(1)) extra.push(`Other phone: ${p}`);

    // Emails: the first that is one; others kept in the notes.
    const emailsRaw = (g.email || []).flatMap((e) => e.split(/[\s,;]+/)).filter(Boolean);
    const emails = emailsRaw.filter(looksLikeEmail);
    const email = cap(emails[0] || '', CAP.email);
    for (const e of emails.slice(1)) if (emailKey(e) !== emailKey(email)) extra.push(`Other email: ${e}`);
    const notEmail = emailsRaw.filter((e) => !looksLikeEmail(e));
    if (notEmail.length) { problems.push('email'); extra.push(`Email as written: ${notEmail.join(' ')}`); }

    // The address, all in one, or put together from its parts. v214 review:
    // with both, the parts the one-line address does not already hold are
    // added to it (an "Address" column beside Suburb, State and Postcode was
    // saved as the street alone, and "Address 2" was lost).
    const street = clean((g.street || []).filter((v) => clean(v)).join(', '));
    const tailParts = [first('suburb'), first('state'), first('postcode')].filter(Boolean);
    let address = first('address');
    if (!address) {
      address = [street, clean(tailParts.join(' '))].filter(Boolean).join(', ');
    } else {
      const has = (part) => address.toLowerCase().includes(part.toLowerCase());
      // A street beside a one-line address that already has a number in it
      // is a second address: kept in the notes, never glued on. With no
      // number (the one-line column held only the suburb), it goes first.
      if (street && !has(street)) {
        if (/\d/.test(address)) extra.push(`Other address: ${street}`);
        else address = `${street}, ${address}`;
      }
      const missing = tailParts.filter((p) => !has(p));
      if (missing.length) address = `${address}, ${clean(missing.join(' '))}`;
    }
    address = cap(address, CAP.address);
    for (const other of g.altAddress || []) if (!address.toLowerCase().includes(other.toLowerCase())) extra.push(`Other address: ${other}`);

    const contactType = contactTypeFrom(first('contactType'));
    const dateOf = (k) => {
      const raw = first(k);
      if (!raw) return null;
      const at = parseDate(raw);
      if (at == null) problems.push('date');
      return at;
    };
    const lastServiceAt = dateOf('lastService');
    const nextDueAt = dateOf('nextDue');

    const notes = cap([clean((g.notes || []).join('\n')), ...extra].filter(Boolean).join('\n'), CAP.notes);
    const fileRef = cap(first('ref'), CAP.ref);
    const anything = !!(name || phone || email || address || notes || fileRef);
    const importRef = fileRef
      ? `id:${fileRef}`
      : `row:${fingerprint([nameKey(name), placeKey(address), phoneKey(phone), emailKey(email)].join('|'))}`;
    return {
      client: { name, phone, email, address, notes, contactType, lastServiceAt, nextDueAt, importRef },
      problems, anything, fileRef,
    };
  }

  // ---------- Matching ----------
  const keysOf = (c) => ({
    ref: c.importRef ? String(c.importRef) : '',
    email: looksLikeEmail(c.email) ? emailKey(c.email) : '',
    phone: phoneKey(c.phone),
    nameAddr: nameKey(c.name) && placeKey(c.address) ? `${nameKey(c.name)}|${placeKey(c.address)}` : '',
  });
  const ORDER = ['ref', 'nameAddr', 'email', 'phone'];
  // A shared email or phone is the same client only when the names agree
  // too (v214 review): an agency's office number is on all its tenants.
  const NEEDS_NAME = new Set(['email', 'phone']);
  const MATCH_WORDS = { ref: 'number in the old system', email: 'email', phone: 'phone number', nameAddr: 'name and address' };

  // v228 (v227 gap): a row the owner said is the "Same client", at an
  // address that is already theirs, added nothing, so nothing said the row
  // was them and the same file chosen again asked again. Its ref is now
  // kept on the client: in import_ref, after the client's own, one a line
  // (a ref is one cell, tidied, so it holds no line break). No new column:
  // import_ref already syncs, and its 140 characters hold the client's own
  // ref and several row fingerprints (12 characters each). When full, the
  // oldest extra goes first; the client's own ref is never dropped.
  const REF_SEP = '\n';
  const REF_MAX = 140;
  function refsOf(c) {
    const raw = String((c && c.importRef) || '');
    if (!raw) return [];
    if (!raw.includes(REF_SEP)) return [raw];
    return raw.split(REF_SEP).filter(Boolean);
  }
  // The client with `ref` kept as one of theirs, or null when it already
  // is, or cannot be kept.
  function withRef(client, ref) {
    const r = String(ref || '');
    if (!client || !r || r.includes(REF_SEP) || r.length > REF_MAX) return null;
    const refs = refsOf(client);
    if (refs.includes(r)) return null;
    if (!refs.length) return { ...client, importRef: r };
    const own = refs[0];
    const extras = refs.slice(1).concat([r]);
    while (extras.length && [own].concat(extras).join(REF_SEP).length > REF_MAX) extras.shift();
    if (!extras.includes(r)) return null;
    return { ...client, importRef: [own].concat(extras).join(REF_SEP) };
  }

  function indexOf(list) {
    const idx = { ref: new Map(), email: new Map(), phone: new Map(), nameAddr: new Map() };
    for (const c of list || []) {
      if (!c) continue;
      const k = keysOf(c);
      for (const how of ORDER) {
        if (!k[how]) continue;
        const at = idx[how].get(k[how]);
        if (at) at.push(c); else idx[how].set(k[how], [c]);
      }
      // v228 (v227 gap): the other rows the owner said are this client, kept
      // after the client's own ref (see withRef), are sure matches too, and
      // the client's own ref still finds it on its own.
      const refs = refsOf(c);
      for (const ref of refs.length > 1 ? refs : []) {
        const at = idx.ref.get(ref);
        if (!at) idx.ref.set(ref, [c]); else if (!at.includes(c)) at.push(c);
      }
      // v227 (review R1-1): a row the owner said is the same client (or one
      // that added a location) left its import ref on the location it
      // added. The same file chosen again finds that row is this client,
      // a sure match, instead of asking again with "add as new" ticked.
      if (Array.isArray(c.sites)) {
        for (const s of c.sites) {
          const ref = s && s.importRef ? String(s.importRef) : '';
          if (!ref || ref === k.ref) continue;
          const at = idx.ref.get(ref);
          if (!at) idx.ref.set(ref, [c]); else if (!at.includes(c)) at.push(c);
        }
      }
    }
    return idx;
  }
  // { match, how } for the same client, or { shares, how } for a different
  // client who has the same phone or email (imported as their own client,
  // and said so), or null. Two clients already in Scope are never merged: a
  // row matches one client at most.
  // `oldRef` (v226, review R3): the row's fingerprint as v225 made it, when
  // that differs. It finds a client imported before this update from a row
  // with only a name, and only when the names agree (v225's keys dropped
  // every letter outside a-z, so 陈伟 and 王芳 had the same one).
  function find(idx, c, oldRef) {
    const k = keysOf(c);
    let shares = null;
    for (const how of ORDER) {
      if (how === 'nameAddr' && oldRef && oldRef !== k.ref) {
        const was = idx.ref.get(oldRef);
        const same = was && was.find((x) => namesAgree(x.name, c.name));
        if (same) return { match: same, how: 'ref' };
      }
      const list = k[how] ? idx[how].get(k[how]) : null;
      if (!list || !list.length) continue;
      if (!NEEDS_NAME.has(how)) return { match: list[0], how };
      const same = list.find((x) => namesAgree(x.name, c.name));
      if (same) return { match: same, how };
      if (!shares) shares = { shares: list[0], how };
    }
    return shares;
  }
  function add(idx, c) {
    const k = keysOf(c);
    for (const how of ORDER) {
      if (!k[how]) continue;
      const at = idx[how].get(k[how]);
      if (at) at.push(c); else idx[how].set(k[how], [c]);
    }
  }

  // The empty fields of a client already in Scope that a row would fill.
  // Nothing that has a value is ever changed.
  const FILLABLE = ['name', 'phone', 'email', 'address', 'notes', 'contactType', 'lastServiceAt', 'nextDueAt'];
  const blank = (v) => v == null || v === '' || (typeof v === 'string' && !v.trim());
  function fillsFor(existing, values) {
    return FILLABLE.filter((k) => blank(existing[k]) && !blank(values[k]));
  }
  function withFills(existing, values, fills) {
    const out = { ...existing };
    for (const k of fills || fillsFor(existing, values)) if (blank(out[k]) && !blank(values[k])) out[k] = values[k];
    return out;
  }
  const FILL_WORDS = {
    name: 'name', phone: 'phone', email: 'email', address: 'address', notes: 'notes',
    contactType: 'contact type', lastServiceAt: 'last service date', nextDueAt: 'next due date',
  };

  // v214 review: which next-due dates come in. 'recent' (the default) keeps
  // one from the last 12 months or later; 'all' keeps every one; 'none'
  // brings none. Thousands of long-lapsed dates from an old system filled
  // Follow-ups and the Today banner.
  const DUE_CHOICES = ['recent', 'all', 'none'];
  const RECENT_MS = 365 * 24 * 3600 * 1000;
  function keptDue(at, choice, now) {
    if (at == null) return null;
    if (choice === 'none') return null;
    if (choice === 'all') return at;
    return at >= now - RECENT_MS ? at : null;
  }

  // ---------- Locations and possible duplicates (v227) ----------
  // Tal, 13 Dec 2026: "show the user that there is a duplicate or possible
  // duplicate and make sure that each client has a allowance for multiple
  // locations". A row that is surely a client already in Scope, at an
  // address they do not have yet, adds that address as one of their
  // locations (clients.js addSite). A row that only MIGHT be someone already
  // here is listed for the owner to decide; nothing is merged unless they
  // choose "Same client".
  // The address key clients.js uses for locations, so the import and the
  // client card agree on what "the same place" is.
  // v227 (review R1-3): that key alone. The import's own placeKey runs the
  // words together, so "1/23 King St" was "12/3 King St" and one of two
  // real properties was dropped as a repeat. clients.js's key now leaves
  // out the state as this one does ("12 Smith St Camden NSW 2570" and
  // "12 Smith Street Camden 2570" are still one place).
  const locKeys = (a) => {
    const C = window.Clients;
    const k = C && typeof C.addressKey === 'function' ? C.addressKey(a)
      : noMarks(String(a || '').toLowerCase()).replace(STATE_WORDS, ' ').split(/[^\p{L}\p{M}\p{N}]+/u).filter(Boolean).map((w) => STREET_TYPES[w] || w).join(' ');
    return k ? [`a:${k}`] : [];
  };
  const sitesList = (client) => {
    const C = window.Clients;
    if (C && typeof C.sitesOf === 'function') return C.sitesOf(client);
    return Array.isArray(client && client.sites) ? client.sites : [];
  };
  function savedLocKeys(client) {
    const keys = new Set();
    for (const k of locKeys(client && client.address)) keys.add(k);
    for (const s of sitesList(client)) for (const k of locKeys(s && s.address)) keys.add(k);
    return keys;
  }
  const knownIn = (keys, a) => locKeys(a).some((k) => keys.has(k));
  // Whether an address is already one of the client's places (main or saved).
  const hasPlace = (client, a) => knownIn(savedLocKeys(client), a);
  // A name alone says "maybe the same client" only when it says enough: two
  // full names that agree ("Ada Okafor" and "A. Okafor"), or one word
  // written exactly the same. "Smith" is not asked about every Smith.
  function nameOnlyAgree(a, b) {
    return entriesAgree(nameEntry({ name: a }), nameEntry({ name: b }));
  }
  // v227 (review R1-2): each name's words are worked out once, when it goes
  // into the index or is looked up, never again for every check. Working
  // them out on every check (and checking every client sharing a common
  // first name) took a 20,000-row file from half a second to a minute.
  let nameSeq = 0;
  function nameEntry(c) {
    const name = c && c.name;
    return { c, words: nameWords(name), key: nameKey(name), seq: nameSeq++ };
  }
  function entriesAgree(x, y) {
    const A = x.words;
    const B = y.words;
    if (!A.length || !B.length) return false;
    if (Math.min(A.length, B.length) < 2) return !!x.key && x.key === y.key;
    const fits = (S, L) => { const all = new Set(L); return S.every((w) => all.has(w) || (w.length === 1 && L.some((v) => v[0] === w))); };
    return A.length <= B.length ? fits(A, B) || (A.length === B.length && fits(B, A)) : fits(B, A);
  }
  const fullWords = (words) => Array.from(new Set(words.filter((w) => w.length > 1))).sort();
  const pushTo = (map, k, e) => { const at = map.get(k); if (at) at.push(e); else map.set(k, [e]); };
  // The index is narrow on purpose: by the whole name, by each PAIR of its
  // words, and (for a name with one whole word, "A. Okafor") by that word.
  // Two names that agree with two or more whole words each always share a
  // pair, so a common first name alone never brings up thousands to check.
  function nameIndex() { return { key: new Map(), pair: new Map(), one: new Map(), word: new Map() }; }
  function nameIndexAdd(ix, c) {
    const e = nameEntry(c);
    if (!e.words.length) return;
    if (e.key) pushTo(ix.key, e.key, e);
    const full = fullWords(e.words);
    if (full.length >= 2) {
      for (let i = 0; i < full.length; i++) for (let j = i + 1; j < full.length; j++) pushTo(ix.pair, `${full[i]}\u001f${full[j]}`, e);
    } else if (full.length === 1) pushTo(ix.one, full[0], e);
    for (const w of full) pushTo(ix.word, w, e);
  }
  // The first client (or earlier row) whose name may be this one's, or null.
  // Gives up after a few hundred checks so a huge file never stalls.
  function nameCandidate(ix, name) {
    const me = nameEntry({ name });
    if (!me.words.length) return null;
    const lists = [];
    if (me.key) lists.push(ix.key.get(me.key));
    const full = fullWords(me.words);
    if (full.length >= 2) {
      for (let i = 0; i < full.length; i++) for (let j = i + 1; j < full.length; j++) lists.push(ix.pair.get(`${full[i]}\u001f${full[j]}`));
      for (const w of full) lists.push(ix.one.get(w));
    } else if (full.length === 1) lists.push(ix.word.get(full[0]));
    let best = null;
    let checks = 0;
    const seen = new Set();
    for (const list of lists) {
      for (const e of list || []) {
        if (seen.has(e)) continue;
        seen.add(e);
        if (++checks > 400) return best ? best.c : null;
        if ((!best || e.seq < best.seq) && entriesAgree(e, me)) best = e;
      }
    }
    return best ? best.c : null;
  }
  // The owner's answer for a possible duplicate. 'new' (the default: nothing
  // merged unless they choose), 'same' or 'skip'.
  const POSSIBLE_CHOICES = ['new', 'same', 'skip'];
  // The key a choice is kept under: the row (its line and what it holds) and
  // who it might be. A new due-date choice, or going back to the columns,
  // keeps the answer while the row and the other client are the same.
  function possibleKey(line, row, withKey) {
    const raw = (Array.isArray(row) ? row : []).map((v) => clean(v)).join('\u001f');
    return `${line}|${fingerprint(raw)}|${withKey}`;
  }

  // What importing would do with every row, before anything is saved.
  // status: 'new' | 'match' (surely already in Scope; `fills` may be empty)
  // | 'possible' (v227: maybe someone already in Scope, or an earlier row;
  // the owner decides, `choice`) | 'site' (v227: the same person as an
  // earlier row, at another address: that address becomes a location of
  // the client that row became) | 'repeat' (an earlier row of this file)
  // | 'noname' | 'skipped' (empty).
  // v227: every row that goes into a client has `into`: { client } (one
  // already in Scope) or { line } (the new client row `line` becomes), or
  // null (left out); and `site`, an address to save as a location of it.
  // `shares` is kept for a possible duplicate that has the same phone or
  // email as a client already in Scope.
  // opts: { dueChoice, now, choices } (choices: { [possibleKey]: 'same' |
  // 'new' | 'skip' }, or a Map).
  function plan(tbl, mapping, existingClients, opts) {
    const o = opts || {};
    const now = typeof o.now === 'number' ? o.now : Date.now();
    const dueChoice = DUE_CHOICES.includes(o.dueChoice) ? o.dueChoice : 'recent';
    const choices = o.choices || {};
    const choiceOf = (key) => {
      const v = choices instanceof Map ? choices.get(key) : choices[key];
      return POSSIBLE_CHOICES.includes(v) ? v : 'new';
    };
    const idxScope = indexOf(existingClients);
    const idxFile = indexOf([]);
    const namesScope = nameIndex();
    for (const c of existingClients || []) if (c && c.name) nameIndexAdd(namesScope, c);
    const namesFile = nameIndex();
    const byLine = new Map();
    const items = [];
    const counts = {
      rows: 0, new: 0, match: 0, fill: 0, repeat: 0, noname: 0, skipped: 0, shares: 0, refClash: 0, pastDue: 0, oldDue: 0, dueDropped: 0,
      // v227
      possible: 0, possibleSame: 0, possibleNew: 0, possibleSkip: 0, site: 0, sites: 0, sitesExisting: 0, sitesNew: 0, makes: 0, existingWork: 0,
      // v228
      refOnly: 0,
    };
    const problems = { phone: 0, email: 0, date: 0 };

    // v227: the places each client this import touches has (or will have
    // after the rows before), so one address is added once.
    const targets = new Map();
    const intoOf = (line) => { const it = byLine.get(line); return it ? it.into : null; };
    function targetState(into) {
      const tk = into.client ? `c:${into.client.id}` : `l:${into.line}`;
      let t = targets.get(tk);
      if (!t) {
        if (into.client) t = { keys: savedLocKeys(into.client), mainBlank: blank(into.client.address) };
        else {
          const root = byLine.get(into.line);
          const a = root ? root.client.address : '';
          t = { keys: new Set(locKeys(a)), mainBlank: blank(a) };
        }
        targets.set(tk, t);
      }
      return t;
    }
    // The address this row adds as a location of its client, or ''. With
    // `canFill`, a client with no main address gets it as their address
    // instead (an empty field filled, as before).
    function bring(item, canFill) {
      const a = item.client.address;
      const ks = locKeys(a);
      if (!item.into || !ks.length) return '';
      const t = targetState(item.into);
      if (knownIn(t.keys, a)) return '';
      for (const k of ks) t.keys.add(k);
      if (canFill && t.mainBlank) { t.mainBlank = false; return ''; }
      return a;
    }
    const knownAt = (into, address) => !locKeys(address).length || (!!into && knownIn(targetState(into).keys, address));

    const rows = (tbl && tbl.rows) || [];
    rows.forEach((row, i) => {
      counts.rows++;
      const r = rowToClient(row, mapping);
      for (const p of new Set(r.problems)) problems[p]++;
      const item = { line: i + 2, client: r.client, status: '', match: null, how: '', fills: [], repeatOf: 0, shares: null, into: null, site: '', possible: null, choice: '', choiceKey: '', siteOf: 0 };
      if (!r.anything) { item.status = 'skipped'; counts.skipped++; items.push(item); return; }
      if (!r.client.name) { item.status = 'noname'; counts.noname++; items.push(item); return; }
      // Repeated in the file: the same number in the old system, or the same
      // name at the same address, or the same name with the same phone or
      // email. Two rows with their own numbers are never repeats of each
      // other, and two names that differ never are (v214 review).
      const inFile = find(idxFile, r.client);
      let fileSame = null;
      if (inFile && inFile.match) {
        const sameRef = inFile.how === 'ref';
        const sameName = namesAgree(inFile.match.name, r.client.name);
        const ownRefs = !!(r.fileRef && inFile.match.__fileRef && !sameRef);
        if (sameRef && !sameName) {
          // A number column that is not each record's own: this row keeps
          // its own fingerprint instead, and the preview says so.
          counts.refClash++;
          r.client.importRef = `row:${fingerprint([nameKey(r.client.name), placeKey(r.client.address), phoneKey(r.client.phone), emailKey(r.client.email), r.fileRef].join('|'))}`;
        } else if (!ownRefs) {
          const rootLine = inFile.match.__root || inFile.match.__line;
          const rootInto = intoOf(rootLine);
          // v227: the same person at an address the earlier row did not
          // have (an agent's list exported once per property) is another
          // location of that client, no longer dropped. The same place
          // again is a plain repeat, as before.
          const sameAsEarlier = knownAt(null, r.client.address) || knownIn(new Set(locKeys(inFile.match.address)), r.client.address);
          const sameAddr = sameAsEarlier || (rootInto && knownAt(rootInto, r.client.address));
          if (sameAddr) {
            item.status = 'repeat'; item.repeatOf = inFile.match.__line; item.how = inFile.how;
            // v227 (review R2-7): another address of theirs that is already
            // one of their locations (a file chosen again), said as that.
            item.placeKnown = !sameAsEarlier;
            counts.repeat++; items.push(item); return;
          }
          item.status = 'site'; item.siteOf = rootLine; item.how = inFile.how;
          item.into = rootInto;
          item.site = bring(item, false);
          counts.site++;
          add(idxFile, { ...r.client, __line: item.line, __root: rootLine, __fileRef: r.fileRef });
          byLine.set(item.line, item);
          items.push(item);
          return;
        } else {
          // v227: two rows with their own numbers but the same person: the
          // owner decides (the default keeps them two clients, as before).
          fileSame = inFile;
        }
      }
      // The due date as it will be kept, after the choice above.
      const rawDue = r.client.nextDueAt;
      item.rawDue = rawDue;
      add(idxFile, { ...r.client, __line: item.line, __fileRef: r.fileRef });
      const inScope = find(idxScope, r.client, oldRowRef(r));
      if (inScope && inScope.match) {
        item.status = 'match'; item.match = inScope.match; item.how = inScope.how;
        item.into = { client: inScope.match };
      } else {
        // v227: possible duplicates. A different name with the same phone or
        // email as a client already in Scope (an agency's tenants share its
        // number); a name that agrees with one, with nothing else in common;
        // or the same in this file.
        let poss = null;
        if (inScope && inScope.shares) poss = { kind: 'shares', with: inScope.shares, how: inScope.how, line: 0 };
        if (!poss) { const c = nameCandidate(namesScope, r.client.name); if (c) poss = { kind: 'name', with: c, how: 'name', line: 0 }; }
        if (!poss && fileSame) {
          const e = fileSame.match;
          poss = { kind: 'file', with: e, how: fileSame.how, line: e.__root || e.__line };
        }
        if (!poss) { const f = nameCandidate(namesFile, r.client.name); if (f) poss = { kind: 'file', with: f, how: 'name', line: f.__line }; }
        if (poss) {
          item.status = 'possible';
          item.possible = poss;
          item.how = poss.how;
          if (poss.kind === 'shares') { item.shares = poss.with; counts.shares++; }
          item.choiceKey = possibleKey(item.line, row, poss.line ? `row${poss.line}` : `id:${poss.with.id}`);
          item.choice = choiceOf(item.choiceKey);
          if (item.choice === 'same') item.into = poss.line ? intoOf(poss.line) : { client: poss.with };
          else if (item.choice === 'new') item.into = { line: item.line };
          else item.into = null;
          counts.possible++;
          if (item.choice === 'same') counts.possibleSame++; else if (item.choice === 'new') counts.possibleNew++; else counts.possibleSkip++;
        } else {
          item.status = 'new';
          item.into = { line: item.line };
        }
      }
      const dueOn = item.into && item.into.client ? item.into.client : null;
      if (rawDue != null && item.into && (!dueOn || blank(dueOn.nextDueAt))) {
        if (rawDue < now) counts.pastDue++;
        if (rawDue < now - RECENT_MS) counts.oldDue++;
      }
      r.client.nextDueAt = keptDue(rawDue, dueChoice, now);
      if (rawDue != null && r.client.nextDueAt == null) counts.dueDropped++;
      if (item.status === 'match') {
        item.fills = fillsFor(item.match, r.client);
        counts.match++;
        if (item.fills.length) counts.fill++;
        item.site = bring(item, true);
      } else if (item.status === 'possible' && item.choice === 'same') {
        if (item.into && item.into.client) item.fills = fillsFor(item.into.client, r.client);
        item.site = bring(item, true);
        // v228 (v227 gap): with no location to add, the row's ref is still
        // kept on the client (applyRow), so the import must visit it.
        item.keepRef = !item.site;
      } else if (item.status === 'new') {
        counts.new++;
      }
      byLine.set(item.line, item);
      // Only a row that is its own client (or the one it matched) is a name
      // later rows can be asked about.
      if (item.status === 'new' || item.status === 'match' || (item.status === 'possible' && item.choice !== 'skip')) {
        nameIndexAdd(namesFile, { name: r.client.name, __line: item.line, address: r.client.address, phone: r.client.phone, email: r.client.email });
      }
      items.push(item);
    });
    for (const it of items) {
      if (!it.into) continue;
      if (it.site) { counts.sites++; if (it.into.client) counts.sitesExisting++; else counts.sitesNew++; }
      if (it.into.client && (it.fills.length || it.site)) counts.existingWork++;
      // v228: a "Same client" row with nothing to add but its ref.
      else if (it.into.client && it.keepRef) counts.refOnly++;
    }
    counts.makes = counts.new + counts.possibleNew;
    return { items, counts, problems, dueChoice };
  }

  // v227: what each new client gets from other rows of the file: the
  // locations of the same person at other addresses, and (from a possible
  // duplicate the owner said is the same client) empty details filled.
  // Map of line -> [items].
  function extrasForNew(p) {
    const by = new Map();
    for (const it of (p && p.items) || []) {
      if (!it.into || !it.into.line || it.into.line === it.line) continue;
      const at = by.get(it.into.line);
      if (at) at.push(it); else by.set(it.into.line, [it]);
    }
    return by;
  }
  // v227: a client with what the rows bring it: empty fields filled (only
  // from a row that is surely them, or that the owner said is), then the
  // row's address as a location when it is not one of theirs yet. Pure.
  // Returns { client, fields, sites }.
  function applyRow(client, item, batchId) {
    let next = client;
    const fields = [];
    const fillOk = item.status === 'match' || item.status === 'possible';
    if (fillOk) {
      const f = fillsFor(next, item.client);
      if (f.length) { next = withFills(next, item.client, f); fields.push(...f); }
    }
    let sites = 0;
    const a = item.client.address;
    const C = window.Clients;
    if (a && C && typeof C.addSite === 'function' && !hasPlace(next, a)) {
      const got = C.addSite(next, { address: a, importBatch: batchId, importRef: item.client.importRef || '' });
      if (got.added) { next = got.client; sites++; fields.push('sites'); }
    }
    // v228 (v227 gap): a row the owner said is the same client that added no
    // location keeps its ref on the client, so the same file chosen again
    // knows it (indexOf). A location it added already carries the ref.
    const ref = item.client.importRef || '';
    if (item.status === 'possible' && !sites && ref && !sitesList(next).some((s) => s && s.importRef === ref)) {
      const kept = withRef(next, ref);
      if (kept) { next = kept; fields.push('importRef'); }
    }
    return { client: next, fields, sites };
  }

  // v214 review: a row still new, checked again just before its batch is
  // saved against the clients as they are then (another tab or device may
  // have added them meanwhile). `idx` is scopeIndex(clients), made once per
  // batch. True when the row is now a client in Scope.
  const scopeIndex = (clients) => indexOf(clients);
  function nowInScope(idx, client) {
    const got = find(idx, client);
    return !!(got && got.match);
  }

  // ---------- Batches ----------
  const pad = (n) => String(n).padStart(2, '0');
  function newBatchId(now) {
    const d = new Date(typeof now === 'number' ? now : Date.now());
    const rand = Math.random().toString(36).slice(2, 6);
    return `imp-${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}-${rand}`;
  }
  // When a batch was made, read back from its id.
  function batchTime(id) {
    const r = /^imp-(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})-/.exec(String(id || ''));
    return r ? new Date(+r[1], +r[2] - 1, +r[3], +r[4], +r[5]).getTime() : null;
  }
  // The new client a row becomes.
  function newClient(item, batchId, id, now) {
    const t = typeof now === 'number' ? now : Date.now();
    const c = item.client;
    return {
      id,
      name: c.name, phone: c.phone, email: c.email, address: c.address, notes: c.notes,
      contactType: c.contactType || '',
      lastServiceAt: c.lastServiceAt == null ? null : c.lastServiceAt,
      nextDueAt: c.nextDueAt == null ? null : c.nextDueAt,
      importBatch: batchId,
      importRef: c.importRef || '',
      createdAt: t,
      updatedAt: t,
    };
  }

  // Every import whose clients are in the list, newest first.
  // v227: and every import that added locations to clients already in
  // Scope (`sites`: how many), so it can be undone even when it made no
  // new client.
  const batchSites = (c, id) => (Array.isArray(c && c.sites) ? c.sites : []).filter((s) => s && s.importBatch && (!id || s.importBatch === id));
  function batches(clients) {
    const by = new Map();
    const of = (id, c) => by.get(id) || { id, count: 0, sites: 0, at: batchTime(id) || (c && c.createdAt) || 0 };
    for (const c of clients || []) {
      if (!c) continue;
      // v242: a client a calendar import made (cal-...) is undone with that
      // import's jobs (calendar-import-ui.js), not listed here.
      if (c.importBatch && !/^cal-/.test(String(c.importBatch))) {
        const b = of(c.importBatch, c);
        b.count++;
        by.set(c.importBatch, b);
      }
      for (const s of batchSites(c)) {
        if (s.importBatch === c.importBatch) continue;
        const b = of(s.importBatch, null);
        b.sites++;
        by.set(s.importBatch, b);
      }
    }
    return Array.from(by.values()).sort((a, b) => b.at - a.at);
  }
  // What "Undo this import" removes: that import's clients that still have
  // no jobs. A client with a job since is kept, and so is everything added
  // to clients that were already in Scope.
  // v214 review: `alsoWithJobs` is the clients the server says have a job
  // (made on another phone and not on this device yet): kept too.
  // v226 (CODEA-1): a client the office has worked on since is kept too: a
  // call logged, a snooze or a stop on Follow-ups, let go (archived), or
  // changed after the import saved it. Undo used to remove them with their
  // call notes, without a word. `opts.savedUntil` is when this device's
  // import last saved a batch (a change after it is the office's); without
  // it, a change more than EDIT_GAP after the client was made counts.
  const EDIT_GAP = 30 * 60 * 1000;
  function workedOnSince(c, savedUntil) {
    const f = c.followUp && typeof c.followUp === 'object' ? c.followUp : null;
    if (f && ((Array.isArray(f.log) && f.log.length) || f.snoozedUntil || f.stoppedAt)) return true;
    if (c.archivedAt) return true;
    const up = Number(c.updatedAt) || 0;
    if (typeof savedUntil === 'number' && savedUntil > 0) return up > savedUntil + 2000;
    return up > (Number(c.createdAt) || 0) + EDIT_GAP;
  }
  function undoPlan(clients, jobs, batchId, alsoWithJobs, opts) {
    const o = opts || {};
    const withJobs = new Set((jobs || []).map((j) => j && j.clientId).filter(Boolean));
    for (const id of alsoWithJobs || []) if (id) withJobs.add(id);
    const mine = (clients || []).filter((c) => c && batchId && c.importBatch === batchId);
    const keepJobs = mine.filter((c) => withJobs.has(c.id));
    const keepWorked = mine.filter((c) => !withJobs.has(c.id) && workedOnSince(c, o.savedUntil));
    const kept = new Set(keepJobs.concat(keepWorked));
    // v227: the locations this import added to clients that were already in
    // Scope come off them, and nothing else of theirs changes (`sites`:
    // [{ client, without, removed }], `without` is the client as it will be
    // saved). A client the import made keeps its own locations: it is
    // removed whole, or kept whole.
    const sites = [];
    for (const c of clients || []) {
      if (!c || !batchId || c.importBatch === batchId) continue;
      const removed = batchSites(c, batchId);
      if (!removed.length) continue;
      sites.push({ client: c, removed, without: { ...c, sites: c.sites.filter((s) => !(s && s.importBatch === batchId)) } });
    }
    return {
      remove: mine.filter((c) => !kept.has(c)),
      keep: keepJobs.concat(keepWorked),
      keepJobs,
      keepWorked,
      sites,
    };
  }

  // ---------- A made-up file to try it on (the demo) ----------
  // Made-up names, example.com emails, 0491 570 phones, made-up streets.
  // It shows every case: quotes, a comma and a line break inside quotes, a
  // client already in the demo (by email, in capitals), a row repeated in
  // the file, a row with no name, an empty line, and a date Excel wrote.
  function sampleCsv() {
    const lines = [
      'Contact ID,Contact Name,Business Name,Email Address,Phone Number,Mobile,Street,Suburb,State,Postcode,Contact Type,Last Service,Next Due,Notes',
      'F-1001,Harriet Lane,,harriet.lane@example.com,,0491 570 101,4 Quandong Way,Mount Annan,NSW,2567,Owner,14/03/2025,14/03/2026,Side gate code 1234',
      'F-1002,Owen Pascoe,,owen.pascoe@example.com,+61 491 570 102,,"Unit 3, 18 Ironbark Road",Camden,NSW,2570,Owner,02/11/2025,02/11/2026,',
      'F-1003,Priya Nand,Gumleaf Realty,priya@gumleaf.example.com,,0491 570 103,22 Tallowwood Street,Narellan,NSW,2567,Real estate agent,,,"Manages 12 rentals; key at the office,\nask for Priya"',
      'F-1004,"Ben ""Benno"" Ruiz",,ben.ruiz@example.com,,491570104,9 Lilly Pilly Close,Oran Park,NSW,2570,Owner,1 Aug 2025,1 Aug 2026,Dog in yard',
      'F-1005,,Ridgeview Strata Services,admin@ridgeview.example.com,(0491) 570-105,,PO Box 55,Campbelltown,NSW,2560,Strata,,,Body corporate for 40 Lomandra Drive',
      'F-1006,Ada Okafor,,A.OKAFOR@EXAMPLE.COM,,,,,,,Owner,,,Moved from the old system',
      'F-1001,Harriet Lane,,harriet.lane@example.com,,0491 570 101,4 Quandong Way,Mount Annan,NSW,2567,Owner,14/03/2025,14/03/2026,Side gate code 1234',
      'F-1007,,,,,0491 570 107,,,,,,,,No name on this one',
      ',,,,,,,,,,,,,',
      'F-1008,Callum Ferris,Ferris Homes,build@ferrishomes.example.com,,0491 570 108,1 Bottlebrush Avenue,Gregory Hills,NSW,2557,Builder,45580,,New build pre-slab',
      'F-1009,Mei Tran,,mei.tran@example.com,,0491 570 109,7 Wattle Ridge Road,Spring Farm,NSW,2570,Owner,20/10/2024,20/10/2025,Overdue for her yearly check',
    ];
    return lines.join('\r\n') + '\r\n';
  }

  window.ContactsImport = {
    MAX_ROWS, MAX_BYTES, FIELDS, CONTACT_TYPES, FILL_WORDS, MATCH_WORDS,
    decode, notCsv, detectSeparator, parseCsv, table,
    guessOne, guessColumns, fieldLabel,
    phoneKey, tidyPhone, looksLikeEmail, placeKey, nameKey, namesAgree, contactTypeFrom, parseDate,
    rowToClient, fillsFor, withFills, plan, keptDue, DUE_CHOICES, scopeIndex, nowInScope, add,
    newBatchId, batchTime, newClient, batches, undoPlan, sampleCsv,
    // v227
    POSSIBLE_CHOICES, possibleKey, extrasForNew, applyRow, hasPlace,
    // v228
    refsOf, withRef,
  };
})();
