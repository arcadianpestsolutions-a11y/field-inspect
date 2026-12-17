// Demo mode — a self-contained sandbox for showing the app to someone.
//
// WHY THIS EXISTS RATHER THAN A TEST LOGIN
// Every RLS policy on this project is `to authenticated using (true)`: a
// deliberate shared-team model, so any signed-in account can read every job,
// report, photo and invoice. That is correct for a technician and completely
// wrong for an audience — handing someone a login would hand them real
// clients' names, addresses, phone numbers and inspection photographs.
//
// So demo mode never signs in at all. It runs against its own IndexedDB
// (field-inspect-db-demo), seeded with invented jobs, and touches nothing
// real. Cloud features are inert because they are auth-gated server-side —
// which also means a viewer tapping "AI Draft" cannot spend real money.
//
// WHAT IT SEEDS
// A fortnight of a plausible working week, built so that every part of the
// product has something to show rather than an empty state: finalized termite
// and pest-treatment reports, a job with live termites and one without,
// commercial and industrial treatments, photo galleries with zones, mud maps,
// invoices at three stages of the Xero pipeline, jobs due for re-inspection,
// and a booked calendar ahead.
//
// Sample photographs are drawn on a canvas and watermarked SAMPLE. That is
// deliberate: a demo report should never contain an image that could be
// mistaken for real evidence of termite damage at a real address.
//
// Activated with ?demo=1. Everything below no-ops otherwise.
(() => {
  'use strict';

  if (!window.IS_DEMO) return;

  const DAY = 24 * 60 * 60 * 1000;

  function atLocal(dayOffset, hour, minute) {
    const d = new Date();
    d.setDate(d.getDate() + dayOffset);
    d.setHours(hour, minute || 0, 0, 0);
    return d.getTime();
  }

  // Local date, never toISOString() — that renders in UTC and dates a morning
  // job in AEST to the previous day, which on a compliance document is wrong.
  function localDate(dayOffset) {
    const d = new Date();
    d.setDate(d.getDate() + (dayOffset || 0));
    const { pad2: pad } = window.Common;
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  }

  // ---------- generated sample media ----------

  function canvasToBlob(canvas) {
    return new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.85));
  }

  // A stand-in for an inspection photograph: readable, obviously synthetic,
  // and watermarked so it can never be mistaken for real site evidence.
  function samplePhotoCanvas(zone, caption, hue) {
    const c = document.createElement('canvas');
    c.width = 640;
    c.height = 480;
    const x = c.getContext('2d');

    const bg = x.createLinearGradient(0, 0, 0, c.height);
    bg.addColorStop(0, `hsl(${hue}, 22%, 34%)`);
    bg.addColorStop(1, `hsl(${hue}, 26%, 18%)`);
    x.fillStyle = bg;
    x.fillRect(0, 0, c.width, c.height);

    // Suggestion of structure, so the tile doesn't read as a flat colour chip.
    x.strokeStyle = `hsla(${hue}, 30%, 70%, 0.20)`;
    x.lineWidth = 2;
    for (let i = -c.height; i < c.width; i += 46) {
      x.beginPath();
      x.moveTo(i, 0);
      x.lineTo(i + c.height, c.height);
      x.stroke();
    }

    x.fillStyle = 'rgba(0,0,0,0.35)';
    x.fillRect(0, c.height - 108, c.width, 108);

    x.fillStyle = '#fff';
    x.font = 'bold 34px system-ui, sans-serif';
    x.fillText(zone, 28, c.height - 62);
    x.font = '20px system-ui, sans-serif';
    x.fillStyle = 'rgba(255,255,255,0.82)';
    x.fillText(caption, 28, c.height - 28);

    x.save();
    x.translate(c.width - 40, 40);
    x.rotate(-Math.PI / 18);
    x.font = 'bold 26px system-ui, sans-serif';
    x.textAlign = 'right';
    x.fillStyle = 'rgba(255,255,255,0.55)';
    x.fillText('SAMPLE', 0, 0);
    x.restore();

    return c;
  }

  function samplePhotoBlob(zone, caption, hue) {
    return canvasToBlob(samplePhotoCanvas(zone, caption, hue));
  }

  // A handwriting-ish squiggle derived from the name, so each fictional
  // signatory gets a stable, distinct-looking mark.
  function sampleSignature(name) {
    const c = document.createElement('canvas');
    c.width = 420;
    c.height = 140;
    const x = c.getContext('2d');
    x.fillStyle = '#fff';
    x.fillRect(0, 0, c.width, c.height);

    let seed = 0;
    for (let i = 0; i < name.length; i++) seed = (seed * 31 + name.charCodeAt(i)) >>> 0;
    const rand = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };

    x.strokeStyle = '#12244a';
    x.lineWidth = 2.6;
    x.lineCap = 'round';
    x.lineJoin = 'round';
    x.beginPath();
    x.moveTo(36, 96);
    for (let i = 0; i < 9; i++) {
      const cx = 36 + (i + 0.5) * 38;
      const cy = 96 - (28 + rand() * 46);
      const ex = 36 + (i + 1) * 38;
      const ey = 96 - rand() * 16;
      x.quadraticCurveTo(cx, cy, ex, ey);
    }
    x.stroke();

    x.beginPath();
    x.moveTo(30, 112);
    x.lineTo(384, 112);
    x.strokeStyle = 'rgba(18,36,74,0.28)';
    x.lineWidth = 1.4;
    x.stroke();

    return c.toDataURL('image/png');
  }

  // A finished mud map: perimeter, a few internal annotations and labels —
  // what the sketch pad produces once a technician has worked over a traced
  // outline. Drawn at the same 340x420 the sketch field uses.
  function sampleMudMap(outline, labels) {
    const c = document.createElement('canvas');
    c.width = 340;
    c.height = 420;
    const x = c.getContext('2d');

    x.fillStyle = '#fff';
    x.fillRect(0, 0, c.width, c.height);
    x.strokeStyle = '#eef1f6';
    x.lineWidth = 1;
    for (let i = 0; i <= c.width; i += 20) { x.beginPath(); x.moveTo(i, 0); x.lineTo(i, c.height); x.stroke(); }
    for (let i = 0; i <= c.height; i += 20) { x.beginPath(); x.moveTo(0, i); x.lineTo(c.width, i); x.stroke(); }

    x.beginPath();
    outline.forEach(([px, py], i) => {
      const ax = px * c.width, ay = py * c.height;
      if (i === 0) x.moveTo(ax, ay); else x.lineTo(ax, ay);
    });
    x.closePath();
    x.fillStyle = 'rgba(44,122,75,0.10)';
    x.fill();
    x.strokeStyle = '#2c7a4b';
    x.lineWidth = 2.5;
    x.stroke();

    x.font = '12px system-ui, sans-serif';
    // v221 review: a label near an outside wall is written to the left of
    // its spot ('left'), so it stays inside the house outline.
    for (const [lx, ly, text, kind, side] of labels) {
      const ax = lx * c.width, ay = ly * c.height;
      x.beginPath();
      x.arc(ax, ay, 4, 0, Math.PI * 2);
      x.fillStyle = kind === 'alert' ? '#c0552a' : '#1a1a1a';
      x.fill();
      x.textAlign = side === 'left' ? 'right' : 'left';
      x.fillText(text, side === 'left' ? ax - 8 : ax + 8, ay + 4);
    }
    x.textAlign = 'left';

    x.fillStyle = '#666';
    x.font = 'italic 11px system-ui, sans-serif';
    x.fillText('N ↑', 12, 20);
    return c.toDataURL('image/png');
  }

  const HOUSE_L = [[0.18, 0.20], [0.78, 0.20], [0.78, 0.52], [0.52, 0.52], [0.52, 0.82], [0.18, 0.82]];
  const HOUSE_RECT = [[0.16, 0.24], [0.82, 0.24], [0.82, 0.78], [0.16, 0.78]];
  const SHED_UNIT = [[0.14, 0.18], [0.86, 0.18], [0.86, 0.62], [0.14, 0.62]];

  // The sample subcontractor (subcontractor.js demoState, org.js demo list).
  const DEMO_SUB_EMAIL = 'jordan@leepest.example';
  // v213: the made-up team of two (org.js): Sam Rivera, the owner, and Alex
  // Chen, a technician. Who does which sample job; a job not listed here is
  // nobody's yet. Alex is on leave three and four days out
  // (unavailability.js), so that day's run and the day after are Sam's.
  const DEMO_TEAM = { sam: 'sam@samplepest.example', alex: 'alex@samplepest.example' };
  const DEMO_WHO = {
    routeRydal: 'sam', routeElderslie: 'sam', routeMinto: 'sam', routeNarellan: 'sam',
    hartley: 'alex', okafor: 'sam', minto: 'alex', earlylearning: 'alex', raby: 'sam', whitmore: 'sam',
    delaney: 'sam', harrington: 'sam', moffatInstall: 'sam', moffat: 'sam', bellamy: 'sam', bellamyVisit: 'alex',
    todayFischer: 'alex', todayDental: 'alex', todayPrescott: 'sam',
    stgeorges: 'alex', pemberton: 'sam',
  };

  // ---------- seed jobs ----------
  // Fictional clients at real-looking Macarthur-region addresses. Coordinates
  // are real so the mud map's aerial backdrop resolves for anyone who opens
  // the sketch pad during a demo.
  const SEED_JOBS = [
    // A deliberately badly ordered day, three days out. Four real Macarthur
    // suburbs booked east, west, east, west — two crossings of the region
    // that never needed to happen.
    //
    // It exists because the demo is what somebody is shown, and until this
    // was here no day in it had more than two jobs on it, so the scheduler's
    // route ordering had nothing to work with and simply never appeared. A
    // feature that cannot be demonstrated may as well not have been built.
    {
      key: 'routeRydal', name: 'Rydal Street Units', address: '22 Rydal Street, Campbelltown NSW 2560',
      lat: -34.0650, lng: 150.8140, jobType: 'pest_treatment', service: 'general-pest-spray',
      clientPhone: '0401 552 118', clientEmail: 'strata@example.com',
      dayOffset: 3, hour: 8, mins: 60,
    },
    {
      key: 'routeElderslie', name: 'Rachel Tanner', address: '9 Macarthur Road, Camden NSW 2570',
      lat: -34.0547, lng: 150.6967, jobType: 'termite', service: 'termite-inspection',
      clientPhone: '0455 209 663', clientEmail: 'r.tanner@example.com',
      dayOffset: 3, hour: 9, mins: 90,
    },
    {
      key: 'routeMinto', name: 'Minto Marketplace Cafe', address: '3 Brookfield Road, Minto NSW 2566',
      lat: -34.0340, lng: 150.8470, jobType: 'pest_treatment', service: 'german-cockroach',
      clientPhone: '0466 771 430', clientEmail: 'cafe@example.com',
      dayOffset: 3, hour: 11, mins: 60,
    },
    {
      key: 'routeNarellan', name: 'Daniel Whitfield', address: '18 Sunshine Place, Narellan Vale NSW 2567',
      lat: -34.0420, lng: 150.7370, jobType: 'termite', service: 'termite-inspection',
      clientPhone: '0478 330 922', clientEmail: 'd.whitfield@example.com',
      dayOffset: 3, hour: 13, mins: 90,
    },
    {
      key: 'hartley', name: 'Jess Hartley', address: '14 Wattle Grove, Ingleburn NSW 2565',
      lat: -33.9989, lng: 150.8671, jobType: 'termite', service: 'termite-inspection',
      clientPhone: '0412 334 561', clientEmail: 'j.hartley@example.com',
      dayOffset: -6, hour: 8, mins: 90, status: 'completed', report: 'termiteClean',
      invoice: 'sent', dueOffset: 359,
    },
    {
      key: 'okafor', name: 'Ada Okafor', address: '7 Banksia Crescent, Leumeah NSW 2560',
      lat: -34.0533, lng: 150.8402, jobType: 'termite', service: 'termite-inspection',
      clientPhone: '0433 887 210', clientEmail: 'a.okafor@example.com',
      dayOffset: -4, hour: 9, mins: 120, status: 'completed', report: 'termiteActive',
      invoice: 'paid', dueOffset: 88,
    },
    // v214: Ada Okafor's action plan, written the day after her inspection
    // found live termites. Four priced options: she said yes to two and no
    // to one, and one is not asked yet. Its invoice is not made yet, so
    // opening it offers "Add the agreed lines from the action plan".
    {
      key: 'okaforPlan', name: 'Ada Okafor', address: '7 Banksia Crescent, Leumeah NSW 2560',
      lat: -34.0533, lng: 150.8402, jobType: 'termite', service: 'termite-proposal',
      clientPhone: '0433 887 210', clientEmail: 'a.okafor@example.com',
      unbooked: true, status: 'completed', report: 'okaforPlan', dayOffset: -3, hour: 14, mins: 60,
    },
    {
      key: 'minto', name: 'Minto Trade Supplies', address: '2 Airds Road, Minto NSW 2566',
      lat: -34.0361, lng: 150.8447, jobType: 'pest_treatment', service: 'general-pest-spray', plan: 2,
      clientPhone: '02 9603 1188', clientEmail: 'ops@mintotrade.example.com',
      dayOffset: -3, hour: 11, mins: 60, status: 'completed', report: 'pestCommercial',
      invoice: 'paid', dueOffset: 58,
    },
    {
      key: 'earlylearning', name: 'Campbelltown Early Learning', address: '31 Queen Street, Campbelltown NSW 2560',
      lat: -34.0648, lng: 150.8142, jobType: 'pest_treatment', service: 'general-pest-spray', plan: 4,
      clientPhone: '02 4625 7740', clientEmail: 'admin@ctownearly.example.com',
      dayOffset: -2, hour: 13, mins: 90, status: 'completed', report: 'pestChildcare',
      invoice: 'sent', dueOffset: 119,
    },
    {
      key: 'raby', name: 'Raby Road Warehouse', address: '88 Raby Road, Gledswood Hills NSW 2557',
      lat: -34.0004, lng: 150.7638, jobType: 'pest_treatment', service: 'commercial-rodent-stations', plan: 1,
      clientPhone: '02 4648 2201', clientEmail: 'site@rabyroad.example.com',
      dayOffset: -1, hour: 10, mins: 180, status: 'completed', report: 'pestIndustrial',
      invoice: 'draft', dueOffset: 29,
    },
    // Drafted but not signed off — shows the mid-flow review state.
    {
      key: 'whitmore', name: 'Sarah Whitmore', address: '9 Kendall Place, Glen Alpine NSW 2560',
      lat: -34.0873, lng: 150.7794, jobType: 'termite', service: 'termite-inspection',
      clientPhone: '0400 552 913', clientEmail: 's.whitmore@example.com',
      dayOffset: 0, hour: 8, mins: 90, status: 'review', report: 'termiteDraft',
    },
    // Overdue and upcoming re-inspections, for the Due filter.
    {
      key: 'delaney', name: 'Mark Delaney', address: '5 Rosewood Avenue, Ambarvale NSW 2560',
      lat: -34.0891, lng: 150.8006, jobType: 'termite', service: 'termite-inspection',
      clientPhone: '0421 668 034', clientEmail: 'm.delaney@example.com',
      // Last visited a year before it fell due (v179): it said "overdue 9d" over "last done today".
      unbooked: true, status: 'completed', report: 'termiteClean', dueOffset: -9, dayOffset: -374, hour: 9, mins: 90, invoice: 'paid',
    },
    {
      key: 'harrington', name: 'Paul Harrington', address: '22 Fitzgibbon Lane, Woodbine NSW 2560',
      lat: -34.0796, lng: 150.8177, jobType: 'termite', service: 'termite-renewal', plan: 12,
      clientPhone: '0407 119 425', clientEmail: 'p.harrington@example.com',
      unbooked: true, status: 'completed', report: 'termiteClean', dueOffset: 11, dayOffset: -354, hour: 10, mins: 90, invoice: 'paid',
    },
    // v212: the certificate for Helen Moffat's reticulation system, with its
    // fill point table. Her refill record below started from these rows.
    {
      key: 'moffatInstall', name: 'Helen Moffat', address: '17 Thunderbolt Drive, Raby NSW 2566',
      lat: -34.0198, lng: 150.8183, jobType: 'termite', service: 'termite-installation',
      clientPhone: '0419 664 207', clientEmail: 'h.moffat@example.com',
      unbooked: true, status: 'completed', report: 'reticCertificate', dayOffset: -2076, hour: 8, mins: 240, invoice: 'paid',
      lines: [{ description: 'Reticulation system installation', quantity: 1, unitAmountCents: 286000 }],
    },
    // v210: a reticulation system refilled about 32 months ago, on a
    // three-yearly plan. Its service reminds the client at 32 months, so the
    // demo has a service reminder that is due now.
    // v212: its refill record, with the fill points carried from the
    // certificate above and what went into each one that visit.
    {
      key: 'moffat', name: 'Helen Moffat', address: '17 Thunderbolt Drive, Raby NSW 2566',
      lat: -34.0198, lng: 150.8183, jobType: 'termite', service: 'retic-refill', plan: 36,
      clientPhone: '0419 664 207', clientEmail: 'h.moffat@example.com',
      unbooked: true, status: 'completed', report: 'reticRefill', dueOffset: 116, dayOffset: -980, hour: 9, mins: 90, invoice: 'paid',
      lines: [{ description: 'Reticulation system refill', quantity: 1, unitAmountCents: 42000 }],
    },
    // v212: a bait system put in last month. Signing its certificate started
    // the station register from the counts on it, and the first monitoring
    // visit (next week) lists those stations.
    {
      key: 'bellamy', name: 'Grace Bellamy', address: '26 Lantana Avenue, Mount Annan NSW 2567',
      lat: -34.0526, lng: 150.7618, jobType: 'termite', service: 'termite-installation',
      clientPhone: '0427 318 554', clientEmail: 'g.bellamy@example.com',
      status: 'completed', report: 'baitCertificate', dayOffset: -26, hour: 8, mins: 240, invoice: 'paid',
      lines: [{ description: 'Termite baiting system installation (13 stations)', quantity: 1, unitAmountCents: 268000 }],
    },
    {
      key: 'bellamyVisit', name: 'Grace Bellamy', address: '26 Lantana Avenue, Mount Annan NSW 2567',
      lat: -34.0526, lng: 150.7618, jobType: 'termite', service: 'monitoring-inspection',
      clientPhone: '0427 318 554', clientEmail: 'g.bellamy@example.com',
      dayOffset: 5, hour: 10, mins: 60,
    },
    // v213: today for a team of two. Alex's two jobs, one more of Sam's, and
    // one nobody has yet, so Today's "Mine / Everyone" and "Not assigned
    // yet", the diary's columns and Home's names all have a day to show.
    // Phone numbers from the range set aside for fiction (0491 570 xxx).
    {
      key: 'todayFischer', name: 'Lena Fischer', address: '15 Carlisle Street, Ingleburn NSW 2565',
      lat: -33.9978, lng: 150.8655, jobType: 'pest_treatment', service: 'general-pest-spray',
      clientPhone: '0491 570 156', clientEmail: 'l.fischer@example.com',
      dayOffset: 0, hour: 9, mins: 60,
    },
    {
      key: 'todayDental', name: 'Narellan Town Dental', address: '4 Elyard Street, Narellan NSW 2567',
      lat: -34.0446, lng: 150.7356, jobType: 'pest_treatment', service: 'german-cockroach',
      clientPhone: '0491 570 157', clientEmail: 'reception@narellandental.example.com',
      dayOffset: 0, hour: 11, mins: 60,
    },
    {
      key: 'todayPrescott', name: 'Owen Prescott', address: '27 Hindmarsh Avenue, Camden South NSW 2570',
      lat: -34.0812, lng: 150.6930, jobType: 'termite', service: 'termite-inspection',
      clientPhone: '0491 570 158', clientEmail: 'o.prescott@example.com',
      dayOffset: 0, hour: 11, mins: 90,
    },
    {
      key: 'todayKowalski', name: 'Brenda Kowalski', address: '5 Cobbitty Road, Cobbitty NSW 2570',
      lat: -34.0165, lng: 150.6780, jobType: 'pest_treatment', service: 'flea-treatment',
      clientPhone: '0491 570 159', clientEmail: 'b.kowalski@example.com',
      dayOffset: 0, hour: 14, mins: 60,
    },
    // Not booked and nobody's yet: one for the diary's "book an existing job".
    {
      key: 'waitingWebb', name: 'Marcus Webb', address: '9 Jacaranda Drive, Gregory Hills NSW 2557',
      lat: -34.0290, lng: 150.7710, jobType: 'termite', service: 'termite-inspection',
      clientPhone: '0491 570 110', clientEmail: 'm.webb@example.com',
      unbooked: true, mins: 90,
    },
    // The week ahead, so the scheduler and calendar aren't empty.
    {
      key: 'nasser', sub: true, name: 'Rania Nasser', address: '3 Sturt Close, Bradbury NSW 2560',
      lat: -34.0846, lng: 150.8181, jobType: 'pest_treatment', service: 'flea-treatment',
      clientPhone: '0438 902 776', clientEmail: 'r.nasser@example.com',
      dayOffset: 1, hour: 9, mins: 60,
    },
    {
      key: 'kellerman', sub: true, name: 'David Kellerman', address: '41 Airds Road, Minto NSW 2566',
      lat: -34.0332, lng: 150.8489, jobType: 'termite', service: 'termite-inspection',
      clientPhone: '0410 776 220', clientEmail: 'd.kellerman@example.com',
      dayOffset: 1, hour: 11, mins: 90,
    },
    {
      key: 'stgeorges', name: "St George's Parish Hall", address: '12 Broughton Street, Campbelltown NSW 2560',
      lat: -34.0669, lng: 150.8171, jobType: 'pest_treatment', service: 'general-pest-spray',
      clientPhone: '02 4626 1180', clientEmail: 'office@stgeorges.example.com',
      dayOffset: 2, hour: 8, mins: 120,
    },
    {
      key: 'pemberton', name: 'Pemberton Street Units', address: '6 Pemberton Street, Oakdale NSW 2570',
      lat: -34.0703, lng: 150.5153, jobType: 'termite', service: 'specialist-timber-pest',
      clientPhone: '0447 231 909', clientEmail: 'strata@pemberton.example.com',
      dayOffset: 4, hour: 8, mins: 180,
    },
    // v227: a property manager with several rentals, one client with many
    // locations. Two of her three saved locations have a job booked; the
    // third is saved with no job yet (seeded below, after the clients).
    {
      key: 'harbourWaminda', name: 'Harbour Lane Property', address: '14 Waminda Avenue, Campbelltown NSW 2560',
      lat: -34.0712, lng: 150.8096, jobType: 'pest_treatment', service: 'general-pest-spray',
      clientPhone: '0491 570 160', clientEmail: 'rentals@harbourlane.example.com',
      dayOffset: 6, hour: 9, mins: 60,
    },
    {
      key: 'harbourKellicar', name: 'Harbour Lane Property', address: '8 Kellicar Road, Campbelltown NSW 2560',
      lat: -34.0687, lng: 150.8212, jobType: 'termite', service: 'termite-inspection',
      clientPhone: '0491 570 160', clientEmail: 'rentals@harbourlane.example.com',
      dayOffset: 8, hour: 10, mins: 90,
    },
    // v239: a builder with three new builds at different stages, for the
    // Builds board (builds.js). Lot 8 is handed over: both stages done, the
    // certificate signed with the durable notice fixed, its first inspection
    // due in about ten months. Lot 112 has its pre-slab done and its
    // post-slab booked. Lot 31 is saved with nothing booked yet (seeded
    // below, after the clients). The notes say which stage each job is, as
    // booking a stage from the board writes them.
    {
      key: 'ferrisEightPre', name: 'Ferris Homes', address: '7 Grevillea Street, Oran Park NSW 2570',
      lat: -34.0016, lng: 150.7392, jobType: 'termite', service: 'new-construction-certificate',
      clientPhone: '0491 570 108', clientEmail: 'build@ferrishomes.example.com', notes: 'New build: pre-slab (Part A). Lot 8.',
      unbooked: true, status: 'completed', report: 'preSlabCertificate', dayOffset: -150, hour: 8, mins: 120,
    },
    {
      key: 'ferrisEightPost', name: 'Ferris Homes', address: '7 Grevillea Street, Oran Park NSW 2570',
      lat: -34.0016, lng: 150.7392, jobType: 'termite', service: 'new-construction-certificate',
      clientPhone: '0491 570 108', clientEmail: 'build@ferrishomes.example.com', notes: 'New build: post-slab (Part B). Lot 8.',
      unbooked: true, status: 'completed', report: 'postSlabCertificate', dueOffset: 310, dayOffset: -55, hour: 8, mins: 120,
    },
    {
      key: 'ferrisTwelvePre', name: 'Ferris Homes', address: '15 Cascade Avenue, Gregory Hills NSW 2557',
      lat: -34.0262, lng: 150.7735, jobType: 'termite', service: 'new-construction-certificate',
      clientPhone: '0491 570 108', clientEmail: 'build@ferrishomes.example.com', notes: 'New build: pre-slab (Part A). Lot 112.',
      unbooked: true, status: 'completed', report: 'preSlabCertificate', dayOffset: -21, hour: 8, mins: 120,
    },
    {
      key: 'ferrisTwelvePost', name: 'Ferris Homes', address: '15 Cascade Avenue, Gregory Hills NSW 2557',
      lat: -34.0262, lng: 150.7735, jobType: 'termite', service: 'new-construction-certificate',
      clientPhone: '0491 570 108', clientEmail: 'build@ferrishomes.example.com', notes: 'New build: post-slab (Part B). Lot 112.',
      dayOffset: 9, hour: 8, mins: 120,
    },
  ];

  // ---------- report builders ----------

  // v218 (30-user test, the common cause): these questions lost their
  // starting answers so a technician is asked them. The sample reports are
  // signed, so they answer them the way the old starting answers did (each
  // builder below can still give its own answer).
  const DEMO_ANSWERS = {
    clientDetails: {
      inspectionClassification: 'Regular inspection (recommended at least every 12 months)',
      propertyType: 'Residential',
    },
    property: {
      furnishingStatus: 'At the time of the inspection the property was fully furnished',
      occupancyStatus: 'At the time of inspection the property was occupied',
    },
    access: { invasivePerformed: 'No' },
    findings: { reinspectionInterval: '12 months', structureChecked: 'Yes' },
    worksWarranty: { reinspectionAfterWorks: '12 months' },
    pestIdentification: { rodentStationsInUse: 'No' },
    rodentStations: { stationsSecured: 'Yes' },
    basis: { standardApplied: 'AS 3660.2 — in and around existing buildings' },
    warranty: { warrantyOffered: 'Yes', reinspectionInterval: '12 months' },
    installation: { partialInstallation: 'No' },
    stations: { stationsDamaged: 'No' },
    recommendations: { warrantyStatus: 'Current — maintained by this service', monitoringInterval: 'Every 3 months (the maximum)' },
  };

  // v218 review (P3): `noAnswers` for the sample not signed yet, which
  // leaves those questions for the person trying the demo, as a real new
  // report does.
  function baseSections(schema, opts) {
    const U = window.ReportSchemaUtils;
    const sections = {};
    for (const s of schema) {
      // v226 (OWN-8): the provider block from the demo's business, as a real
      // new report gets it (report.js passes Org). It printed blank.
      const values = U.defaultValuesForSection(s, window.Org || undefined);
      const answers = (opts && opts.noAnswers) ? {} : (DEMO_ANSWERS[s.id] || {});
      for (const f of s.fields || []) {
        if (answers[f.id] === undefined || values[f.id] !== undefined) continue;
        if (f.options && !f.options.includes(answers[f.id])) continue;
        values[f.id] = answers[f.id];
      }
      sections[s.id] = values;
    }
    return sections;
  }

  function clientBlock(job, spec, extra) {
    return Object.assign({
      clientName: spec.name,
      clientAddress: spec.address,
      clientPhone: spec.clientPhone,
      clientEmail: spec.clientEmail,
      propertyAddress: spec.address,
      inspectionDate: localDate(spec.dayOffset || 0),
      inspectionTime: String(spec.hour || 8).padStart(2, '0') + ':00',
    }, extra || {});
  }

  // v218 (30-user test, B40): each sample report is signed by the person
  // who did the job, with the name, email and licence the Team screen shows
  // for them (team-ui.js demoRows) and the subcontractor's own details on
  // the subcontractor's jobs. Every report used to be signed by "Sam Rivera"
  // with a licence and email nobody on Team had, Alex's jobs included.
  const DEMO_PEOPLE = {
    sam: { name: 'Sam Rivera', email: 'sam@samplepest.example', licence: 'DEMO-0001', phone: '0400 000 000', address: 'Ingleburn NSW 2565' },
    alex: { name: 'Alex Chen', email: 'alex@samplepest.example', licence: 'DEMO-0004', phone: '02 0000 0000', address: 'Campbelltown NSW 2560' },
    jordan: { name: 'Jordan Lee', email: 'jordan@leepest.example', licence: 'DEMO-0002', phone: '0400 000 001', address: '' },
  };
  function personFor(spec) {
    if (spec && spec.sub) return DEMO_PEOPLE.jordan;
    return DEMO_PEOPLE[(spec && DEMO_WHO[spec.key]) || 'sam'] || DEMO_PEOPLE.sam;
  }

  function inspectorBlock(signature, spec) {
    const who = personFor(spec);
    return {
      inspectorName: who.name,
      inspectorAddress: who.address,
      inspectorLicence: who.licence,
      inspectorPhone: who.phone,
      inspectorSignature: signature,
      // v226 (OWN-8): the day of the visit, not the day the demo was opened
      // (a sample signed in 2025 showed a 2026 signature date). A signed
      // sample's is its signing day (set where it is seeded).
      signatureDate: localDate((spec && spec.dayOffset) || 0),
    };
  }

  const REPORTS = {
    // A clean inspection: old inactive workings, nothing live. The common case.
    termiteClean(spec, media) {
      const s = baseSections(window.REPORT_SCHEMA);
      Object.assign(s.clientDetails, clientBlock(null, spec, { weather: 'Partly cloudy, 19°C, wind 11 km/h NE' }));
      Object.assign(s.agreement, {
        agreementAcceptedBy: spec.name.split(' ')[0] + ' (owner)',
        agreementAcceptedAt: localDate(spec.dayOffset || 0),
        agreementSignature: media.clientSignature,
        agreedAccessLimitations: 'Subfloor access hatch behind the laundry; roof void via the hallway manhole.',
      });
      Object.assign(s.property, {
        propertyPhotos: media.propertyPhotos,
        facade: 'Approximately North East', topography: 'Relatively Flat',
        structureType: 'Detached house', structureHeight: 'Single Storey',
        wallConstruction: 'Brick Veneer', floorType: 'Mixed Timber/Concrete',
        roofConstruction: 'Timber Truss — Cement Tile',
        furnishingStatus: 'At the time of the inspection the property was fully furnished',
        occupancyStatus: 'At the time of inspection the property was occupied',
      });
      s.siteSketch.sketchImage = media.mudMap;
      Object.assign(s.access, {
        accessPhotos: media.accessPhotos,
        hinderedObstructions: 'Yes', hinderedAreas: ['The Interior', 'Subfloor'],
        interiorObstructions: ['Items/belongings stored against wall'],
        subfloorObstructions: ['Low Clearance'],
        restrictedAccess: 'No', highRiskAreas: 'Yes', invasiveRecommended: 'No',
      });
      Object.assign(s.findings, {
        liveTermitesFound: 'No', nestFound: 'No', workingsFound: 'Yes',
        workingsAreas: ['Subfloor', 'Landscaping Timbers'],
        evidenceDetails: 'Inactive mudding to the eastern subfloor pier and to a retaining sleeper on the southern boundary. No live activity detected at the time of inspection.',
        damageSeverity: 'Minor', workingsDamagePotential: 'Low', treatmentRecommended: 'Yes',
        treatmentComments: 'Recommend a perimeter chemical treated zone and removal of the sleeper in contact with soil.',
        priorTreatmentEvidence: 'No', borersFound: 'No', durableNoticeFound: 'No',
        reinspectionInterval: '12 months', susceptibility: 'MODERATE',
      });
      Object.assign(s.conducive, {
        waterLeaksFound: 'No', highMoistureFound: 'Yes',
        moistureDetails: 'Elevated readings to the eastern subfloor, consistent with poor cross-flow ventilation.',
        fungalDecayFound: 'No', siteDrainage: 'Adequate', subfloorDrainage: 'Inadequate',
        ventilation: 'Inadequate', antCappingCondition: 'Adequate', weepHolesClear: 'Yes',
        // The conditions AS 3660.2 names (question set 10): a sample report is
        // a complete one, so it answers them like any other.
        bridgingFound: 'No', storedTimberFound: 'No',
        gardenBedsAgainstWall: 'Yes',
        gardenBedsDetails: 'Garden bed and mulch built up against the eastern wall. Clear it back so the slab edge and weep holes can be seen.',
        timberInGroundFound: 'Yes',
        timberInGroundDetails: 'Retaining sleeper in contact with the soil on the southern boundary. Remove it, or replace it with a wall that is not timber.',
      });
      // v179: complete, so a signed sample prints as a finished report would.
      // The photos the rules demand for what was found, and the plan the
      // "management plan proposed" answer opens.
      const shot = () => [{ id: DB.uid(), blob: media.accessPhotos[0].blob }];
      Object.assign(s.access, { obstructionPhotos: shot() });
      Object.assign(s.findings, {
        damagePhotos: shot(),
        existingManagementSystem: 'No termite management system found. No durable notice in the meter box.',
        managementSystemStatus: 'None present — management plan proposed',
      });
      Object.assign(s.conducive, { moisturePhotos: shot() });
      Object.assign(s.proposedWorks, {
        managementMethod: ['Chemical soil treated zone (AS 3660.2)'],
        treatmentExtent: 'Complete perimeter',
        areasToTreat: ['External perimeter', 'Slab penetrations', 'Landscaping timbers'],
        drillingRequired: 'Yes',
        drillingDetail: 'Rear patio and front path drilled at 200 mm centres, holes plugged with matching grey cement.',
        productsProposed: [{ id: 'pp1', productName: 'Termidor HE Residual Termiticide', activeConstituent: 'Fipronil 96 g/L', areaApplied: ['External'], concentrateUsed: '600 mL', totalMixApplied: '100 L', dilutionRate: '6 mL / L' }],
        systemLimitations: 'A treated zone deters concealed entry; it does not stop termites crossing an exposed surface in the open. Regular inspection is still required.',
        estimatedDuration: '1 day',
        occupantRequirements: 'Keep children and pets off treated soil until dry. Move pot plants and stored items away from the walls before the day.',
      });
      Object.assign(s.worksWarranty, {
        warrantyPeriod: '2 years',
        warrantyConditions: ['Annual inspection by a licensed technician', 'Do not disturb the treated zone', 'Remove timber in contact with soil'],
        reinspectionAfterWorks: '12 months',
      });
      Object.assign(s.inspector, inspectorBlock(media.techSignature, spec));
      Object.assign(s.acknowledgement, {
        clientAckName: spec.name, clientSignature: media.clientSignature, clientAckDate: localDate(spec.dayOffset || 0),
      });
      return s;
    },

    // Live activity — the serious end of the same form.
    termiteActive(spec, media) {
      const s = REPORTS.termiteClean(spec, media);
      Object.assign(s.clientDetails, { weather: 'Fine and sunny, 26°C, wind 8 km/h N' });
      Object.assign(s.findings, {
        liveTermitesFound: 'Yes', nestFound: 'No', workingsFound: 'Yes',
        workingsAreas: ['Subfloor', 'The Interior', 'Fences'],
        evidenceDetails: 'Live subterranean termites (Coptotermes sp. suspected, not identified to species on site) located in the subfloor to the south-east bearer, with active mudding tracking up the adjacent pier. Damage extends into the bearer and one floor joist. Live workings also present in the boundary fence palings.',
        termiteSpecies: 'Coptotermes (not identified to species on site)', riskOfAssociatedDamage: 'High',
        liveTermitesAreas: ['Subfloor', 'Fences'],
        liveTermitesLocation: 'South-east subfloor bearer and the adjacent pier; boundary fence palings.',
        damageSeverity: 'Moderate to Extensive', workingsDamagePotential: 'High', treatmentRecommended: 'Yes',
        treatmentComments: 'URGENT. Do not disturb the workings. Recommend a chemical treated zone to AS 3660.1 plus in-situ treatment of active workings, followed by a timber replacement assessment by a licensed builder.',
        priorTreatmentEvidence: 'No', borersFound: 'No', durableNoticeFound: 'No',
        reinspectionInterval: '3 months', susceptibility: 'HIGH',
      });
      Object.assign(s.conducive, {
        waterLeaksFound: 'Yes',
        highMoistureFound: 'Yes',
        moistureDetails: 'Leaking hot water overflow discharging against the south-east external wall. Very high readings (>28%) to the south-east subfloor bearer and the adjacent soil.',
        fungalDecayFound: 'Yes', siteDrainage: 'Inadequate', subfloorDrainage: 'Inadequate',
        ventilation: 'Inadequate', antCappingCondition: 'Inadequate', weepHolesClear: 'No',
        waterLeakAreas: ['Hot Water Service relief valve'],
        waterLeakDetails: 'Hot water relief valve discharging against the south-east wall. Pipe it to a drain.',
        fungalDecayAreas: ['Timber Bearers'],
        fungalDecayLocation: 'South-east subfloor bearer, beside the termite damage.',
      });
      // v179: the photos the rules demand for what was found.
      const shot = () => [{ id: DB.uid(), blob: media.accessPhotos[0].blob }];
      Object.assign(s.findings, { liveTermitesPhotos: shot() });
      Object.assign(s.conducive, { waterLeakPhotos: shot(), fungalDecayPhotos: shot() });
      Object.assign(s.property, { structureType: 'Townhouse', structureHeight: 'Double Storey' });
      return s;
    },

    // Same form, part-completed — lands in Review rather than Completed.
    termiteDraft(spec, media) {
      const s = baseSections(window.REPORT_SCHEMA, { noAnswers: true });
      // v218 review (B09): the type line follows the type, once chosen.
      if (s.agreement) delete s.agreement.inspectionType;
      Object.assign(s.clientDetails, clientBlock(null, spec, { weather: 'Overcast, 17°C, wind 14 km/h SW' }));
      Object.assign(s.property, {
        propertyPhotos: media.propertyPhotos,
        structureType: 'Detached house', structureHeight: 'Single Storey',
        wallConstruction: 'Weatherboard', floorType: 'Timber Floor',
      });
      s.siteSketch.sketchImage = media.mudMap;
      Object.assign(s.access, { accessPhotos: media.accessPhotos, hinderedObstructions: 'No' });
      return s;
    },

    pestCommercial(spec, media) {
      const s = baseSections(window.PEST_TREATMENT_SCHEMA);
      // v218 review (P3): a commercial site says so (it printed "Residential").
      Object.assign(s.clientDetails, { coverPhoto: media.propertyPhotos.slice(0, 1), jobCategory: 'Full General Pest', propertyType: 'Commercial' });
      Object.assign(s.clientDetails, clientBlock(null, spec, {
        applicationFinishTime: '12:05',
        weather: 'Fine, 23°C, wind 9 km/h NE',
        occupierDetails: 'Site foreman present throughout; staff amenities vacated during application.',
      }));
      Object.assign(s.pestIdentification, {
        pestPhotos: media.pestPhotos,
        targetPests: ['Cockroaches'],
        pestEvidence: 'Live German cockroach activity in the staff kitchen and behind the dishwasher. Fresh droppings along the skirting behind the fridge. Two live sightings during inspection.',
        affectedAreas: 'Staff kitchen, amenities block, rear storage racking.',
        infestationLevel: 'Moderate',
      });
      Object.assign(s.treatmentDetails, {
        treatmentPhotos: media.treatmentPhotos,
        treatmentMethods: ['Spray', 'Gel Bait'],
        areasTreated: ['Interior', 'Kitchen', 'Exterior Perimeter'],
        equipmentUsed: ['Hand Compression Sprayer', 'Gel Bait Gun'],
        treatmentNotes: 'Crack-and-crevice application to harbourage points, gel bait to void areas behind and beneath appliances. External perimeter band applied to the amenities block.',
      });
      s.chemicals.products = [
        { id: 'p1', productName: 'Temprid 75', activeConstituent: 'Beta-cyfluthrin 25 g/L, Imidacloprid 50 g/L', areaApplied: ['Internal', 'External'], concentrateUsed: '48 mL', totalMixApplied: '6 L', dilutionRate: '8 mL / L', batchNumber: 'TP-2026-0418' },
        { id: 'p2', productName: 'Maxforce Gold Cockroach Gel', activeConstituent: 'Fipronil 0.3 g/kg', areaApplied: ['Internal'], totalMixApplied: '35 g', batchNumber: 'MF-2026-1130' },
        { id: 'p3', productName: 'Coopex Dusting Powder', activeConstituent: 'Permethrin 25:75 250 g/kg', areaApplied: ['Roof Void'], totalMixApplied: '400 g', batchNumber: 'CX-2026-0077' },
      ];
      Object.assign(s.safety, {
        risksPresent: ['People / children', 'Dog(s)'],
        riskActions: ['Informed people/children to vacate the area', 'Moved animals to an unaffected part of the property'],
        safeToCommence: 'Yes', spillKitAvailable: 'Yes', sdsOnSite: 'Yes', firstAidOnSite: 'Yes',
        appliedOutdoorsWithSpray: 'Yes', windSpeed: '9', windDirection: 'NE', temperature: '23',
        ppeUsed: ['Chemical-Resistant Nitrile Gloves', 'Eye Protection (Safety Glasses/Goggles)', 'Respirator/Mask', 'Enclosed Footwear'],
        signagePlaced: 'Yes', occupantsNotified: 'Yes',
        reEntryPeriod: '4 hours, or once surfaces are dry', withholdingPeriod: 'Not applicable',
        sdsAvailable: 'Yes',
      });
      Object.assign(s.recommendations, {
        followUpRequired: 'Yes', followUpDate: localDate((spec.dayOffset || 0) + 21),
        generalRecommendations: 'Seal the gap beneath the kitchen splashback. Empty and clean beneath the dishwasher weekly. Move cardboard stock off the floor in the rear racking to reduce harbourage.',
        additionalNotes: 'Follow-up gel bait replenishment booked for three weeks.',
      });
      Object.assign(s.inspector, inspectorBlock(media.techSignature, spec));
      Object.assign(s.acknowledgement, {
        clientAckName: 'Site Foreman', clientSignature: media.clientSignature, clientAckDate: localDate(spec.dayOffset || 0),
      });
      return s;
    },

    pestChildcare(spec, media) {
      const s = REPORTS.pestCommercial(spec, media);
      Object.assign(s.clientDetails, { coverPhoto: media.propertyPhotos.slice(0, 1), jobCategory: 'Full General Pest' });
      Object.assign(s.clientDetails, clientBlock(null, spec, {
        applicationFinishTime: '14:35',
        weather: 'Fine, 21°C, wind 6 km/h E',
        occupierDetails: 'Treatment carried out after hours. Centre unoccupied. Director present for sign-off.',
      }));
      Object.assign(s.pestIdentification, {
        pestPhotos: media.pestPhotos,
        targetPests: ['Ants'],
        pestEvidence: 'Black ant trailing along the external playground edging and entering the toddler room via the door threshold. No interior nesting located.',
        affectedAreas: 'Playground perimeter, toddler room threshold, external store.',
        infestationLevel: 'Low',
      });
      Object.assign(s.treatmentDetails, {
        treatmentMethods: ['Spray', 'Gel Bait'],
        areasTreated: ['Exterior Perimeter', 'Interior', 'Garden/Landscape'],
        equipmentUsed: ['Hand Compression Sprayer', 'Gel Bait Gun'],
        treatmentNotes: 'External perimeter band to the playground edging and building line. Gel bait to the toddler room threshold void. No product applied to play surfaces or soft-fall.',
      });
      s.chemicals.products = [
        { id: 'p1', productName: 'Termidor HE Residual Termiticide', activeConstituent: 'Fipronil 96 g/L', areaApplied: ['External', 'Garden / Landscape'], concentrateUsed: '30 mL', totalMixApplied: '5 L', dilutionRate: '6 mL / L', batchNumber: 'TD-2026-0912' },
        { id: 'p2', productName: 'Advion Ant Gel', activeConstituent: 'Indoxacarb 0.5 g/kg', areaApplied: ['Internal'], totalMixApplied: '20 g', batchNumber: 'AD-2026-0233' },
      ];
      Object.assign(s.safety, {
        risksPresent: ['People / children', 'Dog(s)'],
        riskActions: ['Informed people/children to vacate the area', 'Moved animals to an unaffected part of the property'],
        safeToCommence: 'Yes', spillKitAvailable: 'Yes', sdsOnSite: 'Yes', firstAidOnSite: 'Yes',
        appliedOutdoorsWithSpray: 'Yes', windSpeed: '6', windDirection: 'E', temperature: '23',
        ppeUsed: ['Chemical-Resistant Nitrile Gloves', 'Eye Protection (Safety Glasses/Goggles)', 'Respirator/Mask', 'Enclosed Footwear'],
        signagePlaced: 'Yes', occupantsNotified: 'Yes',
        reEntryPeriod: '12 hours — centre cleared for opening next morning',
        withholdingPeriod: 'Not applicable', sdsAvailable: 'Yes',
      });
      Object.assign(s.recommendations, {
        followUpRequired: 'No',
        generalRecommendations: 'Keep the playground edging clear of leaf litter. Re-seal the toddler room door threshold before next season.',
        additionalNotes: 'All product applied outside operating hours in line with the centre\'s pest management policy.',
      });
      Object.assign(s.acknowledgement, { clientAckName: 'Centre Director' });
      return s;
    },

    pestIndustrial(spec, media) {
      const s = REPORTS.pestCommercial(spec, media);
      Object.assign(s.clientDetails, { coverPhoto: media.propertyPhotos.slice(0, 1), jobCategory: 'Rodent Services', propertyType: 'Industrial' });
      Object.assign(s.clientDetails, clientBlock(null, spec, {
        applicationFinishTime: '13:10',
        weather: 'Windy, 24°C, wind 21 km/h W',
        occupierDetails: 'Warehouse operating; forklift traffic controlled by site supervisor during application.',
      }));
      // v198: the 14 stations the notes describe, recorded, so the demo's
      // Station register has a property to show (it was empty).
      const where = ['North fence', 'North fence', 'Bin compound', 'Bin compound', 'Loading dock', 'Loading dock', 'South fence', 'South fence',
        'Racking row 1', 'Racking row 2', 'Racking row 3', 'Racking row 4', 'Racking row 5', 'Racking row 6'];
      const states = ['Untouched', 'Bait partly taken', 'Untouched', 'Droppings present', 'Untouched', 'Bait fully taken', 'Untouched', 'Untouched',
        'Bait partly taken', 'Untouched', 'Droppings present', 'Untouched', 'Untouched', 'Bait partly taken'];
      s.rodentStations = Object.assign(s.rodentStations || {}, {
        stationRecords: where.map((loc, i) => ({
          id: `demo-stn-row-${i + 1}`,
          assetId: `demo-stn-${i + 1}`,
          stationNumber: String(i + 1),
          location: `${i < 8 ? 'External' : 'Internal'}: ${loc}`,
          status: states[i],
          action: states[i] === 'Untouched' ? 'Nothing required' : 'Bait replenished',
          note: '',
        })),
        stationsSecured: 'Yes',
        rodentPressure: 'High',
      });
      Object.assign(s.pestIdentification, {
        rodentStationsInUse: 'Yes — installed this visit',
        pestPhotos: media.pestPhotos,
        targetPests: ['Rodents (Rats/Mice)', 'Cockroaches'],
        pestEvidence: 'Rodent droppings along the northern racking run and gnaw damage to two pallet wraps. No live sightings. Evidence consistent with roof rat activity.',
        affectedAreas: 'Northern racking, loading dock, external bin compound.',
        infestationLevel: 'High',
      });
      Object.assign(s.treatmentDetails, {
        treatmentPhotos: media.treatmentPhotos,
        treatmentMethods: ['Bait Stations', 'Spray', 'Exclusion Works'],
        areasTreated: ['Interior', 'Exterior Perimeter', 'Drainage/Stormwater'],
        equipmentUsed: ['Lockable Rodent Bait Stations', 'Bait Key', 'Backpack Sprayer'],
        treatmentNotes: '14 lockable stations installed and mapped to the site plan — 8 external perimeter, 6 internal along the northern racking. All stations numbered and logged.',
      });
      s.chemicals.products = [
        { id: 'p1', productName: 'Contrac Blox', activeConstituent: 'Bromadiolone 0.05 g/kg', areaApplied: ['Internal', 'External', 'Bin area'], totalMixApplied: '1.4 kg across 14 stations', batchNumber: 'CB-2026-0561' },
        { id: 'p2', productName: 'Temprid 75', activeConstituent: 'Beta-cyfluthrin 25 g/L, Imidacloprid 50 g/L', areaApplied: ['Internal', 'External'], concentrateUsed: '72 mL', totalMixApplied: '9 L', dilutionRate: '8 mL / L', batchNumber: 'TP-2026-0418' },
      ];
      Object.assign(s.safety, {
        risksPresent: ['People / children', 'Dog(s)'],
        riskActions: ['Informed people/children to vacate the area', 'Moved animals to an unaffected part of the property'],
        safeToCommence: 'Yes', spillKitAvailable: 'Yes', sdsOnSite: 'Yes', firstAidOnSite: 'Yes',
        appliedOutdoorsWithSpray: 'Yes', windSpeed: '21', windDirection: 'W', temperature: '23',
        ppeUsed: ['Heavy-Duty Rubber/Nitrile Gloves', 'Dust Mask / P2 Respirator', 'Eye Protection (Safety Glasses/Goggles)'],
        signagePlaced: 'Yes', occupantsNotified: 'Yes',
        reEntryPeriod: '4 hours for treated zones', withholdingPeriod: 'Not applicable', sdsAvailable: 'Yes',
      });
      Object.assign(s.recommendations, {
        followUpRequired: 'Yes', followUpDate: localDate((spec.dayOffset || 0) + 28),
        generalRecommendations: 'Fit brush seals to the two roller doors. Relocate the external bin compound clear of the building line. Monthly station servicing recommended under a maintenance agreement.',
        additionalNotes: 'Station map supplied to the site supervisor. Next service due in four weeks.',
      });
      Object.assign(s.acknowledgement, { clientAckName: 'Site Supervisor' });
      return s;
    },

    // v212: a certificate for a reticulation system, with its fill point
    // table (where each point is, its pipe length, the litres it needs).
    reticCertificate(spec, media) {
      const s = baseSections(window.TERMITE_CERTIFICATE_SCHEMA);
      const day = localDate(spec.dayOffset || 0);
      const shot = () => [{ id: DB.uid(), blob: media.accessPhotos[0].blob }];
      Object.assign(s.clientDetails, {
        clientName: spec.name, clientPhone: spec.clientPhone, clientEmail: spec.clientEmail,
        propertyAddress: spec.address, inspectionDate: day,
      });
      Object.assign(s.installation, {
        standardApplied: 'AS 3660.2-2017 — existing structure',
        systemType: ['Reticulation system'],
        installationDate: day,
        areasTreated: ['External perimeter'],
        singleOrIntegrated: 'Single system',
        productsUsed: [{ id: 'rc1', productName: 'Bifenthrin 100 SC (sample)', activeConstituent: 'Bifenthrin 100 g/L', areaApplied: ['External'], concentrateUsed: '1.45 L', totalMixApplied: '290 L', dilutionRate: '5 mL / L', batchNumber: 'BF-2021-0310' }],
        labelServiceLife: 'Up to 3 years',
        areaTreatedM2: 'About 17 m²: a 300 mm trench along the slab edge',
        linearMetresTreated: '58 m external perimeter, along the slab edge',
        reticMaxPressure: '200 kPa',
        reticFillPointTable: [
          { id: 'demo-fp-1', point: '1', location: 'Front left corner, by the meter box', pipeLength: '14', litres: '70' },
          { id: 'demo-fp-2', point: '2', location: 'Right side, by the side gate', pipeLength: '16', litres: '80' },
          { id: 'demo-fp-3', point: '3', location: 'Rear right corner, under the garden tap', pipeLength: '13', litres: '65' },
          { id: 'demo-fp-4', point: '4', location: 'Rear left corner, by the clothes line', pipeLength: '15', litres: '75' },
        ],
        drainRiskChecked: 'Yes',
        installationPhotos: media.propertyPhotos,
        partialInstallation: 'No',
        installationLimitations: 'None',
      });
      s.systemDiagram.systemSketch = media.mudMap;
      Object.assign(s.construction, {
        floorConstruction: ['Concrete slab'], slabType: 'Raft', slabConformance: 'Yes',
        slabInclusions: 'None known', slabWorks: 'No penetrations or joints treated. Pipe laid along the whole slab edge.',
      });
      Object.assign(s.durableNotice, {
        noticeInstalled: 'Yes', noticeLocation: 'Meter box', noticePhoto: shot(),
        reapplicationExpected: 'Yes',
        reapplicationProduct: 'Bifenthrin 100 SC (sample), or another product registered for reticulation systems',
        reapplicationVolumes: 'Pumped in through the four fill points: the litres each one needs are in the fill point table. No more than 200 kPa.',
      });
      Object.assign(s.warranty, {
        warrantyPeriod: '3 years', warrantyStart: day, reinspectionInterval: '12 months',
        nextInspectionDue: localDate((spec.dayOffset || 0) + 365),
        maintenanceAdvice: 'Keep soil, mulch and paving off the strip along the slab edge. Do not dig along the walls. Tell us before any building or garden works near the house. Book the refill when it is due.',
      });
      Object.assign(s.inspector, inspectorBlock(media.techSignature, spec), { signatureDate: day });
      Object.assign(s.acknowledgement, { clientAckName: spec.name, clientSignature: media.clientSignature, clientAckDate: day });
      return s;
    },

    // v212: the refill record for that system. Where each fill point is and
    // the litres it needs came from the certificate (descriptions only);
    // what went in, the pressure and whether it took product are this
    // visit's, and the two totals are worked out from the rows.
    reticRefill(spec, media, ctx) {
      const SR = window.SystemRecords;
      const s = baseSections(window.TERMITE_MONITORING_SCHEMA);
      const day = localDate(spec.dayOffset || 0);
      const cert = ctx.seeded.moffatInstall;
      const installed = cert ? localDate(cert.spec.dayOffset) : '';
      Object.assign(s.clientDetails, {
        clientName: spec.name, clientPhone: spec.clientPhone, clientEmail: spec.clientEmail,
        propertyAddress: spec.address, inspectionDate: day,
      });
      Object.assign(s.systemServiced, {
        systemType: 'Reticulation system', installedDate: installed, serviceNumber: '1st refill', lastServiceDate: installed,
      });
      const added = ['68', '80', '62', '75'];
      const pressure = ['150', '160', '150', '170'];
      const rows = SR ? SR.carryRows(cert ? cert.sections.installation.reticFillPointTable : []) : [];
      rows.forEach((r, i) => Object.assign(r, { litresAdded: added[i] || '', pressure: pressure[i] || '', took: 'Yes' }));
      Object.assign(s.reticRefill, {
        refillPhotos: media.propertyPhotos.slice(0, 1),
        refillFillPoints: rows,
        refillProducts: [{ id: 'rr1', productName: 'Bifenthrin 100 SC (sample)', activeConstituent: 'Bifenthrin 100 g/L', areaApplied: ['External'], concentrateUsed: '1.43 L', totalMixApplied: '285 L', dilutionRate: '5 mL / L', batchNumber: 'BF-2024-0127' }],
        refillCondition: 'Every fill point took product',
        refillWarrantyStatus: 'Current — maintained by this service',
        refillInterval: '36 months',
        nextRefillDue: localDate((spec.dayOffset || 0) + 1096),
      });
      if (SR) SR.applyWorkedOut(s.reticRefill);
      if (cert) s.fillPointsFrom = { jobId: cert.jobId, kind: 'certificate', date: installed, at: atLocal(spec.dayOffset || 0, spec.hour || 8) };
      Object.assign(s.inspector, inspectorBlock(media.techSignature, spec), { signatureDate: day });
      Object.assign(s.acknowledgement, { clientAckName: spec.name, clientSignature: media.clientSignature, clientAckDate: day });
      return s;
    },

    // v212: a bait install certificate with its station counts. Signing it
    // started the property's register (report.js startStationRegister, done
    // here the same way): stations 1 to 13 with their kinds, no results.
    baitCertificate(spec, media, ctx) {
      const SR = window.SystemRecords;
      const s = REPORTS.reticCertificate(spec, media);
      const day = localDate(spec.dayOffset || 0);
      const counts = { soft: 10, hard: 2, above: 1 };
      s.installation = {
        ...s.installation,
        systemType: ['Termite baiting system'],
        productsUsed: [{ id: 'bc1', productName: 'Termite bait matrix (sample)', activeConstituent: 'Chlorfluazuron 1 g/kg', areaApplied: ['External'], totalMixApplied: 'Placed in the above-ground station only', batchNumber: 'TB-2026-0912' }],
        baitStationCounts: counts,
        installationLimitations: 'Stations sit about 3 m apart around the house. Two go through the paving at the back patio.',
      };
      for (const id of ['labelServiceLife', 'areaTreatedM2', 'linearMetresTreated', 'reticMaxPressure', 'reticFillPointTable', 'drainRiskChecked']) delete s.installation[id];
      Object.assign(s.construction, { slabWorks: '' });
      s.durableNotice = { noticeInstalled: 'Yes', noticeLocation: 'Meter box', noticePhoto: s.durableNotice.noticePhoto };
      Object.assign(s.warranty, {
        warrantyPeriod: '12 months', reinspectionInterval: '3 months', nextInspectionDue: localDate((spec.dayOffset || 0) + 31),
        maintenanceAdvice: 'Do not move, cover or open the stations. Keep mulch and stored things clear of them. Tell us if one is damaged or goes missing.',
      });
      if (SR) {
        const started = ctx.finalizedAt || atLocal(spec.dayOffset || 0, (spec.hour || 8) + 2);
        s.stationRegister = { stationRecords: SR.registerRows(counts, () => DB.uid()), startedAt: started, counts: { ...counts } };
      }
      Object.assign(s.inspector, { signatureDate: day });
      return s;
    },

    // v239: a builder's new build, AS 3660.1. The pre-slab (Part A): a sheet
    // under the slab and collars on every penetration, before the pour. The
    // durable notice is fixed at handover, with the post-slab certificate.
    preSlabCertificate(spec, media) {
      const s = REPORTS.reticCertificate(spec, media);
      const day = localDate(spec.dayOffset || 0);
      s.installation = {
        ...s.installation,
        standardApplied: 'AS 3660.1-2014 — new construction',
        systemType: ['Physical barrier — sheet', 'Collar / penetration seal'],
        areasTreated: ['Slab penetrations', 'Construction joints'],
        singleOrIntegrated: 'Integrated system (more than one component)',
        productsUsed: [{ id: 'ps1', productName: 'Termite sheet barrier and collars (sample)', activeConstituent: 'Not applicable: a physical barrier', areaApplied: ['External'], totalMixApplied: 'About 230 m² of sheet; 14 collars', batchNumber: 'TS-2026-0731' }],
        physicalSystemName: 'A termite-resistant sheet laid under the whole slab and lapped up the edge forms, and a collar on each of the 14 service penetrations. Installed to the maker\'s instructions before the pour.',
        partialInstallation: 'No',
        installationLimitations: 'Pre-slab only. The perimeter (Part B) is done once the house is built.',
      };
      for (const id of ['labelServiceLife', 'areaTreatedM2', 'linearMetresTreated', 'reticMaxPressure', 'reticFillPointTable', 'drainRiskChecked']) delete s.installation[id];
      Object.assign(s.construction, {
        floorConstruction: ['Concrete slab'], slabType: 'Formed-void (waffle)', slabConformance: 'Yes',
        slabInclusions: 'None known', slabWorks: '14 penetrations collared. 2 construction joints (31 m) covered by the sheet.',
      });
      s.durableNotice = { noticeInstalled: 'No', noticeOmittedReason: 'Fixed at handover, with the post-slab (Part B) certificate.' };
      Object.assign(s.warranty, {
        warrantyPeriod: '8 years', warrantyStart: day, reinspectionInterval: '12 months',
        nextInspectionDue: localDate((spec.dayOffset || 0) + 365),
        maintenanceAdvice: 'Do not cut or move the sheet or the collars. Tell us before any new pipe or cable goes through the slab.',
      });
      Object.assign(s.acknowledgement, { clientAckName: 'Callum Ferris', clientAckDate: day });
      return s;
    },

    // v239: the post-slab (Part B) for the same kind of build: a chemical
    // treated zone along the slab edge once the house is built, and the
    // durable notice fixed in the meter box.
    postSlabCertificate(spec, media) {
      const s = REPORTS.reticCertificate(spec, media);
      const day = localDate(spec.dayOffset || 0);
      s.installation = {
        ...s.installation,
        standardApplied: 'AS 3660.1-2014 — new construction',
        systemType: ['Chemical soil treated zone'],
        areasTreated: ['External perimeter'],
        productsUsed: [{ id: 'pb1', productName: 'Bifenthrin 100 SC (sample)', activeConstituent: 'Bifenthrin 100 g/L', areaApplied: ['External'], concentrateUsed: '1.60 L', totalMixApplied: '320 L', dilutionRate: '5 mL / L', batchNumber: 'BF-2026-0904' }],
        labelServiceLife: 'Up to 8 years',
        areaTreatedM2: 'About 19 m²: a 300 mm strip along the slab edge',
        linearMetresTreated: '64 m external perimeter, along the slab edge',
        installationLimitations: 'None. The paths and the driveway were treated under before they were poured.',
      };
      for (const id of ['reticMaxPressure', 'reticFillPointTable']) delete s.installation[id];
      Object.assign(s.construction, {
        floorConstruction: ['Concrete slab'], slabType: 'Formed-void (waffle)', slabConformance: 'Yes',
        slabInclusions: 'None known', slabWorks: 'No penetrations treated. Slab edge treated all round.',
      });
      s.durableNotice = {
        noticeInstalled: 'Yes', noticeLocation: 'Meter box', noticePhoto: s.durableNotice.noticePhoto,
        reapplicationExpected: 'Yes',
        reapplicationProduct: 'Bifenthrin 100 SC (sample), or another product registered for a treated zone',
        reapplicationVolumes: 'Sprayed or injected along the slab edge: about 5 L of mix a metre. Not into drains.',
      };
      Object.assign(s.warranty, {
        warrantyPeriod: '8 years', warrantyStart: day, reinspectionInterval: '12 months',
        nextInspectionDue: localDate((spec.dayOffset || 0) + 365),
        maintenanceAdvice: 'Keep soil, mulch and paving off the strip along the slab edge. Tell us before any building or garden works near the house.',
      });
      Object.assign(s.acknowledgement, { clientAckName: 'Callum Ferris', clientAckDate: day });
      return s;
    },

    // v214: an action plan with Options and Prices (plan-options.js). The
    // quoted amount is worked out from the options, as the app does it.
    okaforPlan(spec, media) {
      const s = baseSections(window.TERMITE_ACTION_PLAN_SCHEMA);
      const day = localDate(spec.dayOffset || 0);
      const PO = window.PlanOptions;
      Object.assign(s.clientDetails, {
        clientName: spec.name, clientPhone: spec.clientPhone, clientEmail: spec.clientEmail,
        propertyAddress: spec.address, inspectionDate: day,
      });
      Object.assign(s.basis, {
        inspectionReference: `Termite inspection, ${localDate((spec.dayOffset || 0) - 1)}`,
        findingsSummary: 'Live termites in the skirting of the back bedroom and in a garden bed timber by the back door. Mud leads up the slab edge on the eastern side.',
        termiteActivity: 'Yes',
        termiteSpecies: 'Coptotermes (sample)',
        colonyControl: ['Termiticidal dust into active workings'],
        colonyControlNotes: 'Dust into the skirting workings and the garden bed timber. Leave them alone for two weeks, then we check them again.',
        riskLevel: 'HIGH',
        standardApplied: 'AS 3660.2 — in and around existing buildings',
      });
      Object.assign(s.riskAssessment, {
        termiteCapability: 'This termite builds large colonies and can do serious damage to framing within a season.',
        consequencesOfInaction: 'More damage to the skirting, wall frame and floor in the back bedroom, and likely spread to other rooms.',
        treatmentRisks: 'Low. Bait stations hold the bait inside a locked station. Dust is put only into the workings.',
        offTargetRisk: 'Low. The bait is only inside the stations and is not reachable by pets, birds or lizards.',
      });
      Object.assign(s.proposedWorks, {
        managementMethod: ['Termite baiting system', 'Dusting / foaming of active workings'],
        treatmentExtent: 'Complete perimeter',
        areasToTreat: ['External perimeter', 'Bait station ring'],
        drillingRequired: 'No',
        untreatableAreas: 'None.',
        productsProposed: [
          { id: 'demo-pp-1', productName: 'Termite bait matrix (sample)', proposed: true, note: 'In the stations once termites are feeding' },
          { id: 'demo-pp-2', productName: 'Termiticidal dust (sample)', proposed: true, note: '' },
        ],
        estimatedDuration: 'Half a day',
        numberOfVisits: '3',
        preWorksRequired: 'Clear the stored timber from along the eastern wall before the first visit.',
        optionsConsidered: 'A chemical treated zone was offered as well. Baiting was recommended because the colony is active.',
        systemLimitations: 'Stations only work while they are checked and topped up. They do not stop termites coming in from another direction.',
        expectedServiceLife: 'Not applicable — no treated zone proposed',
        occupantRequirements: 'Nothing on the day. Keep the stations clear and do not open them.',
        durableNoticeCommitted: 'Yes',
      });
      Object.assign(s.outcome, {
        expectedOutcome: 'The colony is controlled through the stations within a few months.',
        programDuration: '3 to 6 months',
        successCriteria: 'No live termites at the follow-up checks, and colony collapse seen in the stations.',
        ongoingRiskManagement: 'Keep the stations checked every 3 months and book the yearly inspection.',
      });
      s.actions = {
        ownerActions: [
          'Move stored items, timber and rubbish away from the walls',
          'Remove timber touching the soil (sleepers, stakes, old formwork)',
          'Do not dig into, disturb or build over the treated zone or the stations',
        ],
        ourActions: [
          'Dust or foam the active termite workings',
          'Install bait stations around the house',
          'Treat a chemical zone in the soil around the outside walls',
        ],
        priceOptions: [
          { id: 'demo-po-1', group: 'work', fromAction: 'Dust or foam the active termite workings', description: 'Dust or foam the active termite workings', priceCents: 22000, recommended: true, agreed: 'yes' },
          { id: 'demo-po-2', group: 'work', fromAction: 'Install bait stations around the house', description: 'Install bait stations around the house (12 stations)', priceCents: 249000, recommended: true, agreed: 'yes' },
          { id: 'demo-po-3', group: 'work', fromAction: 'Treat a chemical zone in the soil around the outside walls', description: 'Treat a chemical zone in the soil around the outside walls', priceCents: 385000, recommended: false, agreed: 'no' },
          { id: 'demo-po-4', group: 'future', description: 'Station checks every 3 months for the first year', priceCents: 66000, recommended: true, agreed: '' },
        ],
      };
      Object.assign(s.warranty, {
        warrantyOffered: 'Yes', warrantyPeriod: '12 months',
        warrantyConditions: ['Annual inspection by us', 'Notify us immediately of any suspected activity'],
        reinspectionInterval: '3 months',
        quotedAmount: PO ? PO.quoteFor(s.actions.priceOptions) : '$2,710.00',
        quoteValidUntil: localDate((spec.dayOffset || 0) + 30),
      });
      Object.assign(s.inspector, inspectorBlock(media.techSignature, spec), { signatureDate: day });
      Object.assign(s.acknowledgement, { clientAckName: spec.name, clientSignature: media.clientSignature, clientAckDate: day });
      return s;
    },
  };
  // v212: which document each sample report is (the others are the job's own).
  const REPORT_DOCUMENT = { reticCertificate: 'termite_certificate', baitCertificate: 'termite_certificate', reticRefill: 'termite_monitoring', okaforPlan: 'termite_action_plan', preSlabCertificate: 'termite_certificate', postSlabCertificate: 'termite_certificate' };

  // ---------- gallery captures ----------
  const CAPTURE_PLAN = {
    // Zone labels match photo-checklists.js's termite checklist where the
    // shot fits one, so the demo shows the checklist already partway ticked
    // off — same as a real job resumed mid-inspection.
    termite: [
      ['Front Elevation', 'Front elevation, north-east aspect', 205],
      ['Subfloor Entry', 'Eastern pier — inactive mudding', 25],
      ['Roof Void Entry', 'Truss inspection, hallway manhole', 260],
      ['Kitchen / Bathroom', 'Under-sink cabinet, moisture check', 190],
      ['Meter Box', 'Treatment sticker, meter box', 90],
    ],
    pest_treatment: [
      ['Exterior Perimeter', 'External treated band, north wall', 205],
      ['Kitchen', 'Harbourage behind appliances', 25],
      ['Storage', 'Racking run and pallet bases', 40],
      ['Amenities', 'Staff amenities block', 190],
    ],
  };

  async function seedCaptures(jobId, jobType, startedAt) {
    const plan = CAPTURE_PLAN[jobType] || CAPTURE_PLAN.termite;
    let offset = 0;
    for (const [zone, caption, hue] of plan) {
      const blob = await samplePhotoBlob(zone, caption, hue);
      const capture = await DB.addCapture({ jobId, zone, type: 'photo', photoBlob: blob });
      offset += 4 * 60 * 1000;
      // v238 review (R3-238-5): the front photo is marked as one, as a real
      // inspection marks it, so going back into the inspection (the photo
      // coach's Retake, say) does not ask for the front photo again.
      await DB.updateCapture(capture.id, zone === 'Front Elevation'
        ? { createdAt: startedAt + offset, isFrontElevation: true }
        : { createdAt: startedAt + offset });
    }
  }

  // v238: the photo coach on the report waiting to be signed. One sample
  // photo taken with a shaky hand (blurred all over, with a large SAMPLE
  // that still reads), checked by the coach itself as any photo is, and
  // left unanswered: the report shows "A photo to look at" with Retake.
  // A box blur three times over is close to a camera's blur, and is the
  // same on every browser (a canvas `filter` is not on older iPhones).
  function blurCanvas(canvas, r, passes) {
    const w = canvas.width;
    const h = canvas.height;
    const x = canvas.getContext('2d');
    const img = x.getImageData(0, 0, w, h);
    const d = img.data;
    const tmp = new Uint8ClampedArray(d.length);
    const run = (src, dst, len, stride, count, step) => {
      for (let line = 0; line < count; line++) {
        const base = line * step;
        for (let ch = 0; ch < 3; ch++) {
          let acc = 0;
          for (let i = -r; i <= r; i++) acc += src[base + Math.min(len - 1, Math.max(0, i)) * stride + ch];
          for (let i = 0; i < len; i++) {
            dst[base + i * stride + ch] = acc / (2 * r + 1);
            acc += src[base + Math.min(len - 1, i + r + 1) * stride + ch] - src[base + Math.max(0, i - r) * stride + ch];
          }
        }
        for (let i = 0; i < len; i++) dst[base + i * stride + 3] = 255;
      }
    };
    for (let p = 0; p < passes; p++) { run(d, tmp, w, 4, h, w * 4); run(tmp, d, h, w * 4, w, 4); }
    x.putImageData(img, 0, 0);
    return canvas;
  }
  async function seedCoachSample(jobId, startedAt) {
    if (!window.PhotoCoach) return;
    try {
      const soft = samplePhotoCanvas('Subfloor', 'Bearer near the east wall', 30);
      const x = soft.getContext('2d');
      x.font = 'bold 72px system-ui, sans-serif';
      x.textAlign = 'center';
      x.fillStyle = 'rgba(255,255,255,0.6)';
      x.fillText('SAMPLE', soft.width / 2, soft.height / 2 - 20);
      blurCanvas(soft, 4, 3);
      const blob = await canvasToBlob(soft);
      const res = await window.PhotoCoach.check(blob);
      if (!res) return; // the coach does not think it blurry: nothing to show
      const capture = await DB.addCapture({ jobId, zone: 'Subfloor', type: 'photo', photoBlob: blob });
      await DB.updateCapture(capture.id, { createdAt: startedAt + 30 * 60 * 1000 });
      window.PhotoCoach.note(jobId, capture.id, res.why);
    } catch (e) { /* the demo goes on without it */ }
  }

  // ---------- invoices ----------
  const INVOICE_LINES = {
    termite: [
      { description: 'Termite inspection — AS 3660.2', quantity: 1, unitAmountCents: 38000 },
      { description: 'Written report and site plan', quantity: 1, unitAmountCents: 6500 },
    ],
    pest_treatment: [
      { description: 'General pest treatment — internal and external', quantity: 1, unitAmountCents: 29000 },
      { description: 'Chemical products and consumables', quantity: 1, unitAmountCents: 8500 },
      { description: 'Service report and pesticide use record', quantity: 1, unitAmountCents: 4500 },
    ],
  };

  // When each sample invoice was made (v208): on the day of its job, so the
  // PC home screen's Recent activity does not list every one as made in the
  // same minute. Never before this financial year began, so Business figures
  // count the same sample invoices in "this year" as they always did.
  const visitEndsAt = (spec) => atLocal(spec.dayOffset || 0, spec.hour || 8) + (spec.mins || 60) * 60000;
  function invoiceMadeAt(spec) {
    const now = new Date();
    const fyStart = new Date(now.getMonth() >= 6 ? now.getFullYear() : now.getFullYear() - 1, 6, 1, 9, 0, 0, 0).getTime();
    // An hour after the visit ends, and never before three hours after it
    // starts: a long job's invoice still comes after it is signed.
    const made = Math.max(atLocal(spec.dayOffset || 0, (spec.hour || 8) + 3), visitEndsAt(spec) + 60 * 60000);
    return Math.max(fyStart, Math.min(Date.now(), made));
  }
  // Numbered the way the app numbers its own (invoicing.js, INV-2026-0041),
  // in the order they were made, so the next invoice made in the demo follows
  // on from them instead of starting again at 0001 beside INV-1046. Two made
  // at the same moment (both from before this financial year) are a minute
  // apart, so every list shows them in number order.
  function invoiceNumbers(specs) {
    const out = new Map();
    const perYear = {};
    let last = 0;
    specs.filter((s) => s.invoice).slice()
      .sort((a, b) => invoiceMadeAt(a) - invoiceMadeAt(b))
      .forEach((s) => {
        const at = Math.min(Date.now(), Math.max(invoiceMadeAt(s), last + 60000));
        last = at;
        const year = new Date(at).getFullYear();
        perYear[year] = (perYear[year] || 40) + 1;
        out.set(s, { number: `INV-${year}-${String(perYear[year]).padStart(4, '0')}`, at });
      });
    return out;
  }

  async function seedInvoice(job, spec, made) {
    // A sample job can bring its own lines (v210: the retic refill's price).
    const lines = spec.lines || INVOICE_LINES[spec.jobType] || INVOICE_LINES.termite;
    const issue = localDate(spec.dayOffset || 0);
    const invoice = {
      id: DB.uid(),
      jobId: job.id,
      number: made.number,
      issueDate: issue,
      dueDate: localDate((spec.dayOffset || 0) + 14),
      clientName: spec.name,
      clientEmail: spec.clientEmail,
      propertyAddress: spec.address,
      reference: spec.name,
      lineItems: lines.map((l) => ({ id: DB.uid(), ...l, taxExempt: false })),
      gstRegistered: true,
      status: spec.invoice === 'draft' ? 'draft' : 'sent',
      xeroInvoiceId: spec.invoice === 'draft' ? null : 'demo-xero-' + job.id,
      xeroStatus: spec.invoice === 'paid' ? 'PAID' : spec.invoice === 'sent' ? 'AUTHORISED' : null,
      createdAt: made.at,
      updatedAt: Date.now(),
    };
    await DB.saveInvoice(invoice);
  }

  // A plausible history for each seeded report, so the audit trail has
  // something to show. One job (Okafor — the live-termite find) carries a
  // post-finalization amendment, because that is the case the audit trail
  // exists for and the one worth demonstrating.
  // v232 (R2-7): `weather` is what the report ends up saying, so the history
  // (and a records pack made from it) never disagrees with the report.
  function seedAuditLog(spec, finalizedAt, weather) {
    // v218 (B40): the person who did the job, as Team names them.
    const tech = personFor(spec).email;
    const start = atLocal(spec.dayOffset || 0, spec.hour || 8);
    const v = window.REPORT_SCHEMA_VERSION || null;
    const base = { userId: null, userEmail: tech, schemaVersion: v, afterFinalize: false };
    const log = [{ ...base, at: start, event: 'created' }];
    // v212: the certificates and the refill record have no weather question.
    if (spec.report === 'reticRefill') {
      log.push({ ...base, at: start, event: 'carried-forward', sectionId: 'reticRefill', to: 'Fill points (4)', basis: localDate(-2076), kind: 'certificate' });
    } else if (!REPORT_DOCUMENT[spec.report]) {
      log.push({ ...base, at: start + 22 * 60000, event: 'field-changed', sectionId: 'clientDetails',
        sectionTitle: 'Client Details', fieldId: 'weather', label: 'Weather Conditions at time of inspection',
        from: '(blank)', to: weather || 'Partly cloudy, 19°C, wind 11 km/h NE', reason: '' });
    }
    if (!finalizedAt) return log;

    if (spec.report === 'baitCertificate') {
      log.push({ ...base, at: finalizedAt, event: 'register-started', sectionId: 'installation', to: 'Stations 1 to 13' });
    }
    log.push({ ...base, at: finalizedAt, event: 'finalized' });

    if (spec.key === 'okafor') {
      log.push({
        ...base,
        at: finalizedAt + 2 * DAY,
        afterFinalize: true,
        event: 'field-changed',
        sectionId: 'findings',
        sectionTitle: 'What We Found',
        fieldId: 'reinspectionInterval',
        label: 'Recommended Re-inspection Interval',
        from: '6 months',
        to: '3 months',
        reason: 'Interval shortened after discussing the extent of damage with the owner.',
      });
    }
    return log;
  }

  // ---------- seeding ----------

  async function buildMedia(spec) {
    const isTermite = spec.jobType === 'termite';
    const outline = isTermite ? (spec.key === 'okafor' ? HOUSE_RECT : HOUSE_L) : SHED_UNIT;
    // v212: the certificates' diagrams mark what was installed, not a finding.
    const SYSTEM_LABELS = {
      reticCertificate: [[0.16, 0.18, 'Fill point 1', 'note'], [0.80, 0.30, 'Fill point 2', 'note'],
        [0.80, 0.50, 'Fill point 3', 'note'], [0.16, 0.84, 'Fill point 4', 'note']],
      baitCertificate: [[0.16, 0.18, 'Station 1', 'note'], [0.50, 0.18, 'Station 4', 'note'],
        [0.80, 0.40, 'Station 7', 'note'], [0.40, 0.60, 'Station 13 (above-ground)', 'note']],
      preSlabCertificate: [[0.22, 0.26, 'Sheet under the slab', 'note'], [0.48, 0.50, 'Collars on penetrations', 'note']],
      postSlabCertificate: [[0.16, 0.18, 'Treated zone (slab edge)', 'note'], [0.80, 0.50, 'Treated zone (slab edge)', 'note']],
    };
    // v221: the termite sketch's marked spot says what that report found. It
    // used to say "Active workings" on every one, which contradicted the
    // clean inspections ("No live termites were found", inactive mudding).
    // A draft has no findings yet, and the other termite documents mark none.
    const TERMITE_FINDING_LABEL = {
      termiteClean: 'Old workings',
      termiteActive: 'Live termites',
      okaforPlan: 'Live termites',
    };
    const termiteRooms = [[0.30, 0.34, 'Living', 'note'], [0.60, 0.32, 'Kitchen', 'note'], [0.21, 0.68, 'Subfloor access', 'note']];
    const finding = TERMITE_FINDING_LABEL[spec.report];
    const labels = SYSTEM_LABELS[spec.report] || (isTermite
      ? (finding ? [...termiteRooms, [0.70, 0.46, finding, 'alert', 'left']] : termiteRooms)
      : [[0.28, 0.30, 'Staff kitchen', 'note'], [0.62, 0.30, 'Storage', 'note'],
         [0.30, 0.54, 'Amenities', 'note'], [0.66, 0.52, 'Bait station 3', 'alert']]);

    // v221 review: the pest evidence photo is its own sample picture, not a
    // second copy of the front of the house.
    const [p1, p2, a1, e1] = await Promise.all([
      samplePhotoBlob('Front Elevation', spec.address.split(',')[0], 205),
      samplePhotoBlob('Rear Elevation', 'Yard and boundary', 120),
      samplePhotoBlob(isTermite ? 'Subfloor Access' : 'Treatment Area', 'Access point', 40),
      samplePhotoBlob('Pest Activity', 'Evidence found', 10),
    ]);

    return {
      mudMap: sampleMudMap(outline, labels),
      techSignature: sampleSignature(personFor(spec).name),
      clientSignature: sampleSignature(spec.name),
      propertyPhotos: [{ id: DB.uid(), blob: p1 }, { id: DB.uid(), blob: p2 }],
      accessPhotos: [{ id: DB.uid(), blob: a1 }],
      pestPhotos: [{ id: DB.uid(), blob: e1 }],
      treatmentPhotos: [{ id: DB.uid(), blob: a1 }],
    };
  }

  async function seedIfEmpty() {
    const existing = await (DB.__allJobs ? DB.__allJobs() : DB.getJobs());
    if (existing.length) return;

    const numbers = invoiceNumbers(SEED_JOBS);
    // v212: the reports made so far, by key (the refill record starts from
    // the certificate's fill points).
    const seeded = {};
    for (const spec of SEED_JOBS) {
      // v210: each sample job is booked as one of the starting services, so
      // the lists, the diary's colours and the reminders have them to show.
      const service = spec.service && window.Services ? window.Services.get(spec.service) : null;
      const job = await DB.addJob({
        name: spec.name,
        address: spec.address,
        addressLat: spec.lat,
        addressLng: spec.lng,
        jobType: service ? service.jobType : spec.jobType,
        preferredDocumentType: service && service.documentType !== 'general_pest' && service.documentType !== 'timber_pest_inspection'
          ? service.documentType : undefined,
        clientPhone: spec.clientPhone,
        clientEmail: spec.clientEmail,
        // v239: which stage of a new build (the Builds board reads it).
        notes: spec.notes,
        scheduledAt: spec.unbooked ? null : atLocal(spec.dayOffset, spec.hour),
        scheduledDurationMins: spec.mins || 60,
        serviceId: service ? service.id : undefined,
        serviceName: service ? service.name : undefined,
        // Repeat plans at the intervals v210 added: monthly stations, two- and
        // four-monthly commercial work, yearly renewals, a three-yearly refill.
        recurrenceMonths: spec.plan || undefined,
      });

      const changes = {};
      // v198: two sample jobs belong to the sample subcontractor, so the
      // demo shows both sides: the business sees them labelled as theirs,
      // and the subcontractor view (&as=sub) shows only these.
      if (spec.sub) changes.assignedTo = DEMO_SUB_EMAIL;
      else if (DEMO_WHO[spec.key]) changes.assignedTo = DEMO_TEAM[DEMO_WHO[spec.key]];
      if (spec.status && spec.status !== 'new') changes.status = spec.status;
      if (typeof spec.dueOffset === 'number') changes.nextDueAt = atLocal(spec.dueOffset, 9);
      if (spec.status && (!spec.unbooked || typeof spec.dayOffset === 'number')) {
        const startedAt = atLocal(spec.dayOffset, spec.hour);
        // A past visit was also added in the past, not "Added today".
        if (spec.dayOffset < 0) changes.createdAt = startedAt - 3 * 24 * 60 * 60 * 1000;
        // v211: never later than now. A job "finished" at 10:30 this morning
        // seeded at 7am read "-1 days ago" on Money.
        changes.inspectionStartedAt = Math.min(startedAt, Date.now());
        changes.inspectionEndedAt = Math.min(startedAt + (spec.mins || 60) * 60 * 1000, Date.now());
        changes.inspectionDate = localDate(spec.dayOffset);
        changes.inspectionTime = String(spec.hour).padStart(2, '0') + ':00';
      }
      // The job list shows the newest-added first. Upcoming sample jobs are
      // "added" soonest-first (v179), so the list reads today, tomorrow, then
      // later, instead of the order this file happens to make them in.
      if (!(typeof spec.dayOffset === 'number' && spec.dayOffset < 0)) {
        changes.createdAt = Date.now() - ((spec.dayOffset || 0) + 1) * 60 * 1000 - (spec.hour || 0) * 1000;
      }
      if (Object.keys(changes).length) await DB.updateJob(job.id, changes);
      // v217: one sample request from Alex to the owner (job-requests.js),
      // so the Requests card on Home can be seen and tried.
      if (spec.key === 'todayDental' && window.JobRequests && window.JobRequests._seedDemo) {
        window.JobRequests._seedDemo(job.id, {
          from: DEMO_TEAM.alex, to: DEMO_TEAM.sam,
          note: 'Running behind at Ingleburn. Could you take this one?',
        });
      }

      if (spec.report) {
        const media = await buildMedia(spec);
        // Two hours after the start, or half an hour after a long visit
        // ends (v208: a three-hour job was signed before it finished).
        const finalizedAt = spec.status === 'completed'
          ? Math.max(atLocal(spec.dayOffset || 0, (spec.hour || 8) + 2), visitEndsAt(spec) + 30 * 60000)
          : undefined;
        const sections = REPORTS[spec.report](spec, media, { seeded, finalizedAt });
        // v226 (OWN-8): a signed sample's signature date is the day it was
        // signed.
        if (finalizedAt && sections.inspector && sections.inspector.signatureDate) {
          const f = new Date(finalizedAt);
          sections.inspector.signatureDate = `${f.getFullYear()}-${window.Common.pad2(f.getMonth() + 1)}-${window.Common.pad2(f.getDate())}`;
        }
        const report = {
          jobId: job.id,
          sections,
          schemaVersion: window.REPORT_SCHEMA_VERSION || null,
        };
        if (REPORT_DOCUMENT[spec.report]) report.documentType = REPORT_DOCUMENT[spec.report];
        if (finalizedAt) report.finalizedAt = finalizedAt;
        report.auditLog = seedAuditLog(spec, report.finalizedAt, sections.clientDetails && sections.clientDetails.weather);
        await DB.saveReport(report);
        seeded[spec.key] = { spec, jobId: job.id, sections };
      }

      if (spec.status && !spec.unbooked) {
        await seedCaptures(job.id, spec.jobType, atLocal(spec.dayOffset, spec.hour));
      }
      if (spec.key === 'whitmore') await seedCoachSample(job.id, atLocal(spec.dayOffset, spec.hour));

      if (spec.invoice) await seedInvoice(job, spec, numbers.get(spec));
    }
    // A few enquiries at each open stage (v179), so the Enquiries tab shows
    // what it is for instead of an empty screen.
    if (DB.addLead && DB.saveLead) {
      const DAY = 24 * 60 * 60 * 1000;
      const LEADS = [
        { name: 'Priya Raman', phone: '0413 552 018', address: '14 Banksia Way, Mount Annan NSW 2567', source: 'Google', jobType: 'termite',
          notes: 'Buying the house next week. Wants a pre-purchase inspection before settlement.', stage: 'new', ageDays: 0 },
        { name: 'Greg Hollis', phone: '0428 301 774', address: '3 Wattle Crescent, Narellan NSW 2567', source: 'Facebook', jobType: 'pest_treatment',
          notes: 'Cockroaches in the kitchen. Two young kids and a dog.', stage: 'contacted', ageDays: 2 },
        { name: 'Elena Marsh', phone: '0402 889 140', address: '27 Riverview Road, Camden NSW 2570', source: 'Referral', jobType: 'termite',
          notes: 'Mud leads on the garage door frame. Quoted a chemical treated zone.', stage: 'quoted', ageDays: 5, quotedCents: 247500 },
        { name: 'Tom Whitfield', phone: '0435 117 602', address: '9 Kurrajong Street, Gregory Hills NSW 2557', source: 'Repeat client', jobType: 'termite',
          notes: 'Annual inspection due. Prefers a morning.', stage: 'new', ageDays: 1 },
      ];
      // At working-hours times on their days (v208), not the clock time the
      // demo was opened at: Recent activity said 11:23pm on every day.
      const LEAD_HOURS = [[8, 40], [10, 15], [13, 5], [15, 30]];
      for (const [k, spec] of LEADS.entries()) {
        const lead = await DB.addLead(spec);
        const [h, m] = LEAD_HOURS[k % LEAD_HOURS.length];
        const at = Math.min(Date.now() - (k + 1) * 60000, atLocal(-spec.ageDays, h, m));
        await DB.saveLead({ ...lead, stage: spec.stage, stageChangedAt: at, createdAt: at,
          lastContactedAt: spec.stage === 'new' ? null : at });
      }
    }
    // Group the sample jobs into clients now (v164). The app's own grouping
    // runs as it opens, before these exist, so every demo client said
    // "no jobs yet" and searching Clients by address found nothing.
    if (DB.backfillClients) await DB.backfillClients();
    // Each sample client was added when their first job was (v208), at a
    // working-hours time, not all in the minute the demo was opened ("16 new
    // clients added" at 11:23pm on the PC home screen).
    if (DB.getClients && DB.saveClient) {
      const jobs = await (DB.__allJobs ? DB.__allJobs() : DB.getJobs());
      const firstJob = new Map();
      for (const j of jobs) {
        if (!j.clientId) continue;
        const at = typeof j.inspectionStartedAt === 'number' ? j.inspectionStartedAt - 3 * DAY : null;
        const prev = firstJob.get(j.clientId);
        if (at && (!prev || at < prev)) firstJob.set(j.clientId, at);
        else if (!at && !prev) firstJob.set(j.clientId, 0);
      }
      let k = 0;
      for (const c of await DB.getClients()) {
        let at = firstJob.get(c.id);
        // Clients of jobs still to come were added over the last week.
        if (!at) at = atLocal(-(1 + (k % 6)), 9 + ((k * 3) % 8), (k * 17) % 60);
        k++;
        await DB.saveClient({ ...c, createdAt: Math.min(Date.now() - 60000, at) });
      }
    }
    // v214: what sort of contact each sample client is (Clients, contact type).
    if (DB.getClients && DB.saveClient) {
      const TYPES = {
        'Ada Okafor': 'owner', 'Jess Hartley': 'owner', 'Minto Trade Supplies': 'business',
        'Campbelltown Early Learning': 'business', 'Raby Road Warehouse': 'business',
        'Minto Marketplace Cafe': 'business', 'Narellan Town Dental': 'business',
        'Rydal Street Units': 'strata', 'Pemberton Street Units': 'strata', "St George's Parish Hall": 'other',
        'Harbour Lane Property': 'agent', 'Ferris Homes': 'builder',
      };
      for (const c of await DB.getClients()) {
        if (TYPES[c.name] && !c.contactType) await DB.saveClient({ ...c, contactType: TYPES[c.name] });
      }
      // Ada Okafor's record has something under "Messages and calls": her
      // report and invoice were emailed, and the office rang her about the
      // action plan (the booking notices come from demoHistory below).
      const ada = (await DB.getClients()).find((c) => c.name === 'Ada Okafor');
      const spec = SEED_JOBS.find((s) => s.key === 'okafor');
      const job = ada && spec && (await (DB.__allJobs ? DB.__allJobs() : DB.getJobs()))
        .find((j) => j.clientId === ada.id && j.serviceId === spec.service);
      if (job) {
        const doneAt = atLocal(spec.dayOffset, spec.hour + 3);
        const rep = await DB.getReport(job.id).catch(() => null);
        if (rep) await DB.saveReport({ ...rep, emailedAt: doneAt, emailStatus: 'opened' });
        for (const inv of await DB.getAllInvoices()) {
          if (inv.jobId === job.id) await DB.saveInvoice({ ...inv, emailedAt: doneAt + 5 * 60000, emailStatus: 'delivered' });
        }
        await DB.saveClient({ ...ada, followUp: { log: [{ at: atLocal(-2, 11, 20), outcome: 'thinking', note: 'Went through the action plan options with her.' }] } });
      }
    }
    // v239: Ferris Homes, a builder. Its office is its main address, and its
    // three builds are saved locations labelled with the lot. Lot 31 has no
    // job yet, so the Builds board offers "Book pre-slab" for it.
    if (DB.getClients && DB.saveClient && window.Clients && window.Clients.addSite) {
      const fh = (await DB.getClients()).find((c) => c.name === 'Ferris Homes');
      if (fh && !window.Clients.sitesOf(fh).length) {
        let next = { ...fh, address: fh.address || 'Unit 4, 10 Hartley Road, Smeaton Grange NSW 2567' };
        const builds = [
          { address: '7 Grevillea Street, Oran Park NSW 2570', label: 'Lot 8', notes: '' },
          { address: '15 Cascade Avenue, Gregory Hills NSW 2557', label: 'Lot 112', notes: 'Site manager: Dean, on the builder\'s number.' },
          { address: 'Lot 31, Ironbark Road, Leppington NSW 2179', label: 'Lot 31', notes: 'Site gate code in the builder\'s email. Slab pour not booked yet.' },
        ];
        builds.forEach((p, i) => { next = window.Clients.addSite(next, p, { now: atLocal(-160 + i * 60, 10) }).client; });
        await DB.saveClient(next);
      }
    }
    // v227: Harbour Lane Property's office is its main address, and three of
    // its rentals are saved locations: two with a job booked (seeded above),
    // one with none yet, so the client card and a new booking have a list
    // of places to show and pick from.
    if (DB.getClients && DB.saveClient && window.Clients && window.Clients.addSite) {
      const hl = (await DB.getClients()).find((c) => c.name === 'Harbour Lane Property');
      if (hl && !window.Clients.sitesOf(hl).length) {
        let next = { ...hl, address: hl.address || 'Suite 2, 171 Queen Street, Campbelltown NSW 2560' };
        const places = [
          { address: '14 Waminda Avenue, Campbelltown NSW 2560', label: 'Rental - Waminda Ave', notes: 'Tenant works nights. Text before knocking.' },
          { address: '8 Kellicar Road, Campbelltown NSW 2560', label: 'Rental - Kellicar Rd', notes: 'Key in the lockbox by the side gate.' },
          { address: 'Unit 3, 52 Lithgow Street, Campbelltown NSW 2560', label: 'Rental - Unit 3', notes: '' },
        ];
        places.forEach((p, i) => { next = window.Clients.addSite(next, p, { now: atLocal(-20 + i, 10) }).client; });
        await DB.saveClient(next);
        // v240: an inspection the agent ordered from their client page for
        // the rental with no job yet, waiting on Home for the owner to book
        // or decline (client-orders.js). Kept on this device only.
        if (window.ClientOrders && window.ClientOrders.seedDemo) window.ClientOrders.seedDemo(next);
      }
    }
    // v210: the starting services' prices, from the sample invoices just made.
    if (window.Services && window.Services.refreshPrices) await window.Services.refreshPrices();
    // v210: the client reminders the sample services ask for, set exactly the
    // way signing a report sets them (service-reminders.js). Helen Moffat's
    // retic refill comes up as due now in Follow-ups. A yearly inspection
    // whose own due date is that same visit gets no second reminder; Ada
    // Okafor's (re-inspect in 3 months) gets its yearly one under Coming up.
    if (window.ServiceReminders) {
      for (const j of await (DB.__allJobs ? DB.__allJobs() : DB.getJobs())) {
        if (j.status !== 'completed' || !j.serviceId) continue;
        await window.ServiceReminders.onFinished(j.id, await DB.getReport(j.id).catch(() => null));
      }
    }
  }

  function banner() {
    const bar = document.createElement('div');
    bar.className = 'demo-banner';
    const text = document.createElement('span');
    const strong = document.createElement('strong');
    strong.textContent = 'DEMO';
    text.appendChild(strong);
    // v226 (OFF-8): and nothing is looked up online (geo.js demoNoLookups).
    text.appendChild(document.createTextNode(' · Sample data only. Nothing is real, saved to the cloud or looked up online.'));
    bar.appendChild(text);

    const reset = document.createElement('button');
    reset.className = 'link-btn';
    reset.textContent = 'Reset demo';
    reset.addEventListener('click', async () => {
      const { askConfirm } = window.Common;
      if (!await askConfirm('Clear the demo data and start again?',
        // v226 (OWN-5): danger, so the question starts on Cancel: one
        // press of Enter used to wipe the trial.
        { title: 'Reset demo', okLabel: 'Reset', danger: true })) return;
      if (DB.clearDemoData) await DB.clearDemoData();
      else {
        for (const j of await (DB.__allJobs ? DB.__allJobs() : DB.getJobs())) await DB.deleteJob(j.id);
        for (const inv of await DB.getAllInvoices()) await DB.deleteInvoice(inv.id);
      }
      // v218 (B38): the demo's Settings go back to the sample business too.
      if (window.Org && window.Org.clearDemoSettings) window.Org.clearDemoSettings();
      // v231 review (R2-9): and Follow-ups > Drafts: today's "Done today"
      // and its tone and sign-off, kept on this device.
      if (window.FollowUpDrafts && window.FollowUpDrafts.clearDevice) window.FollowUpDrafts.clearDevice();
      // v234: and the demo's kept copies of signed reports, held on this device.
      if (window.KeptCopies && window.KeptCopies._reset) await window.KeptCopies._reset().catch(() => {});
      // v237: and What's new seeds its samples again for the new jobs.
      if (window.WhatsNew && window.WhatsNew._reset) window.WhatsNew._reset();
      // v233 review (R2-4): and the report templates go back to the sample.
      if (window.ReportTemplates && window.ReportTemplates.clearDemo) window.ReportTemplates.clearDemo();
      location.reload();
    });
    bar.appendChild(reset);
    document.body.insertBefore(bar, document.body.firstChild);
  }

  // v214: what the server would have sent Ada Okafor and the text she sent
  // back, for her client record's "Messages and calls". The demo has no
  // server, so these are handed to ClientHistory each time it opens; nothing
  // is sent and nothing is saved.
  async function demoHistory() {
    const CH = window.ClientHistory;
    if (!CH || !CH.setDemoRows || !DB.getClients) return;
    const ada = (await DB.getClients()).find((c) => c.name === 'Ada Okafor');
    const spec = SEED_JOBS.find((s) => s.key === 'okafor');
    const job = ada && spec && (await (DB.__allJobs ? DB.__allJobs() : DB.getJobs()))
      .find((j) => j.clientId === ada.id && j.serviceId === spec.service);
    if (!job) return;
    const day = spec.dayOffset;
    const rows = [
      { id: 'demo-cm-1', job_id: job.id, kind: 'booking_confirmation', channel: 'email', recipient: spec.clientEmail, sent_at: atLocal(day - 2, 10, 5), status: 'delivered' },
      { id: 'demo-cm-2', job_id: job.id, kind: 'day_before', channel: 'sms', recipient: spec.clientPhone, sent_at: atLocal(day - 1, 16, 0), status: 'sent' },
      { id: 'demo-cm-3', job_id: job.id, kind: 'report_ready', channel: 'email', recipient: spec.clientEmail, sent_at: atLocal(day, spec.hour + 3, 1), status: 'sent' },
    ];
    const sms = [
      { id: 'demo-sms-1', job_id: job.id, kind: 'reply', body: 'Thanks, see you at 9. The side gate will be open.', received_at: atLocal(day - 1, 16, 12) },
    ];
    CH.setDemoRows(rows, sms);
  }

  // Runs after the other modules have defined themselves.
  window.addEventListener('load', async () => {
    try {
      banner();
      await seedIfEmpty();
      await demoHistory().catch((err) => console.warn('[demo] no sample messages:', err));
      // v230: four quotes (quotes.js): a draft, one sent and quiet from
      // Elena Marsh's enquiry, one accepted to book, one declined. Only into
      // an empty store; nothing is sent.
      if (window.Quotes && window.Quotes.seedDemo) {
        await window.Quotes.seedDemo().catch((err) => console.warn('[demo] no sample quotes:', err));
        if (window.QuotesUI) window.QuotesUI.refreshCounts();
      }
      // v237: a few lines in What's new (whats-new.js), kept on this device
      // only: a job Alex booked, a payment, a report opened, an agreement
      // signed. Quote answers and Alex's request come from the samples above.
      if (window.WhatsNew && window.WhatsNew.seedDemo) {
        await window.WhatsNew.seedDemo().catch((err) => console.warn('[demo] no sample notices:', err));
      }
      // The home screen on a PC, the job list on a phone (v208).
      if (window.showStartView) window.showStartView();
      else if (window.showJobListView) window.showJobListView();
      if (window.renderJobListPublic) await window.renderJobListPublic();
    } catch (err) {
      console.error('[demo] could not start demo mode:', err);
    }
  });
})();
