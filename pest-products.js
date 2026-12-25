// The chemical products Arcadian actually applies, each carrying its own
// active constituent.
//
// WHY THIS IS A LIST AND NOT A TEXT BOX
// The active constituent and its concentration are a legal particular of a
// pesticide-use record (NSW Pesticides Regulation 2017 cl 36). Asking a
// technician to type "Beta-cyfluthrin 25g/L & Imidacloprid 50g/L" on a phone,
// at a job, is asking for a transcription error on a document that has to
// stand up years later. Picking "Temprid 75" and having the chemistry come
// with it is both faster and correct by construction.
//
// Ported from the product list Arcadian has been using in the field, so the
// names match what is already on the shelf and in past records.
//
// APVMA numbers are never guessed: a wrong registration number on a
// compliance document is worse than a blank one. `apvma` is filled only where
// it was read off the label (v220, the concentrates), and is optional.
//
// v220 (Tal, 9 Dec 2026): each concentrate carries the mix strengths its
// label allows (`rates`), so the report can offer them as a pick, default to
// the label's highest rate for the kind of job, and work the concentrate out
// from the total mix. Only uses for building / structural pest control in
// NSW (south of the Tropic of Capricorn) are listed: turf, plants, crops,
// stored grain, animals, net dips, north-only and fogging rows are left out,
// and so are rows the label gives only per area with no mix strength. Each
// rate: mlPerL (mL of concentrate per litre of mix), label (the strength as
// the label writes it), use ('pest' or 'termite') and what (short, own
// words). A soil treated zone mixed stronger for less water carries the
// same dose per m2, so those rows say "reduced water volume". The rates
// were checked twice against the labels linked beside each product; the
// sheet "Scope label rates - please check.xlsx" lists them for Tal.
(() => {
  'use strict';

  // One rate. The label's own strength (e.g. 600 mL in 60 L) is kept as the
  // text, and mL per litre is worked out from it rather than typed twice.
  function R(productMl, perLitres, use, what) {
    const amount = productMl >= 1000 ? `${productMl / 1000} L` : `${productMl} mL`;
    return { mlPerL: productMl / perLitres, label: `${amount} / ${perLitres} L`, use, what };
  }
  // v220 review: a stronger mix the label allows only because less water goes
  // into the soil. Never the default for a reticulation refill: the labels
  // want at least 100 L of mix per m3 through a retic system.
  const RW = (productMl, perLitres, what) => ({ ...R(productMl, perLitres, 'termite', what), reducedWater: true });
  // The three Biflex labels and Maxxthor share one rate table.
  const BIFENTHRIN_100_RATES = (pests) => [
    R(100, 10, 'pest', `${pests}, high rate`),
    R(50, 10, 'pest', `spiders (high rate), paper nest wasps; ${pests} (low rate, follow-ups)`),
    R(25, 10, 'pest', 'spiders, low rate'),
    R(1000, 100, 'termite', 'soil treated zone under slab, perimeter and perimeter retic, south of the Tropic: at least 10 years'),
    R(500, 100, 'termite', 'soil treated zone and perimeter retic (10 years); retic cavity infill and footings (5 years); poles and posts; nests'),
    R(250, 100, 'termite', 'perimeter zone and perimeter retic only: 3 years'),
  ];
  // Fipronil 100 g/L termiticides (Termidor, Terminade, Ultrathor, Fipforce):
  // one standard strength, made stronger only when the water is cut.
  const FIPRONIL_600_TERMITE = [
    R(600, 100, 'termite', 'soil treated zone, standard water volume (5 L/m2 or 100 L/m3); retic, poles and posts, nests; wall cavity foam (6 mL / 1 L)'),
    RW(600, 90, 'soil treated zone, reduced water volume (vertical 90 L/m3)'),
    RW(600, 80, 'soil treated zone, reduced water volume (4 L/m2 or 80 L/m3)'),
    RW(600, 70, 'soil treated zone, reduced water volume (vertical 70 L/m3)'),
    RW(600, 60, 'soil treated zone, reduced water volume (3 L/m2)'),
  ];
  // Imidacloprid 200 g/L (Premise 200 SC, Prothor): the same rate table.
  const IMIDACLOPRID_200_TERMITE = [
    R(250, 100, 'termite', 'soil treated zone, poles and posts, nests, retic (not Mastotermes); dry foam into workings (12.5 mL / 5 L)'),
    RW(500, 100, 'soil that will not take 100 L/m3: double strength at reduced water volume (50 L/m3), low end; foam carrier under concrete (12.5 mL / 2.5 L)'),
    RW(1000, 100, 'soil that will not take 100 L/m3: double strength at reduced water volume (50 L/m3), top end'),
  ];

  // v207 (Formitize comparison, group C): Tal's termite products that were
  // missing (Requiem, Trelona, Altriset, Premise 200 SC, Fipforce Dust,
  // Magnathor Dust, Prothor, Termidor SC, Biflex Ultra Low). Where the
  // active constituent could not be confirmed it is left blank rather than
  // guessed (`labelUnchecked`), and the report asks for it to be typed from
  // the label. v220: Prothor and Biflex Ultra Low have since been read off
  // their labels (both concentrates); the two dusts are still unchecked.
  const PEST_PRODUCTS = [
    { name: 'Abide Termite Bait', termite: true, active: 'Chlorfluazuron 1.0 g/kg', form: 'bait' },
    { name: 'Advion Ant Gel', active: 'Indoxacarb 0.5 g/kg', form: 'gel' },
    { name: 'Advion Cockroach Gel AEPMA', active: 'Indoxacarb 6 g/kg', form: 'gel' },
    // Label: https://elabels.apvma.gov.au/64594ELBL.pdf (termites only; the
    // dose per m2 is fixed, so less water means a stronger mix).
    {
      name: 'Altriset', active: 'Chlorantraniliprole 200 g/L', form: 'concentrate', apvma: '64594/109049',
      rates: [
        R(250, 100, 'termite', 'soil treated zone, standard water volume (5 L/m2 or 100 L/m3); timber workings and wall cavities (liquid or foam), poles and posts, nests'),
        RW(250, 90, 'soil treated zone, reduced water volume (vertical 90 L/m3)'),
        RW(250, 80, 'soil treated zone, reduced water volume (4 L/m2 or 80 L/m3)'),
        RW(250, 70, 'soil treated zone, reduced water volume (vertical 70 L/m3)'),
        RW(250, 60, 'soil treated zone, reduced water volume (3 L/m2)'),
        R(12.5, 10, 'termite', 'foam under slab, 10 L of water per m2'),
      ],
    },
    // Label: https://elabels.apvma.gov.au/67858ELBL.pdf
    {
      name: 'Antagonist Pro', active: 'Bifenthrin 80 g/L', form: 'concentrate', apvma: '67858/141439',
      rates: [
        R(75, 5, 'pest', 'nuisance ants outdoors (trails, nests, walls); fire ants and yellow crazy ants'),
        R(125, 10, 'pest', 'ants, cockroaches, mosquitoes, biting midges, fleas, flies, ticks (not paralysis tick), high rate'),
        R(65, 10, 'pest', 'spiders (high rate), paper nest wasps; ants, cockroaches, mosquitoes, fleas, flies, ticks (low rate, follow-ups)'),
        R(30, 10, 'pest', 'spiders, low rate'),
        R(625, 100, 'termite', 'poles and fence posts (south of the Tropic); termite nests'),
      ],
    },
    // Label: https://elabels.apvma.gov.au/68053ELBL.pdf (general pest only)
    {
      name: 'Attrathor', active: 'Fipronil 26 g/L', form: 'concentrate', apvma: '68053/124421',
      rates: [
        R(115, 5, 'pest', 'Portuguese millipedes, outdoor perimeter'),
        R(50, 5, 'pest', 'cockroaches (crack and crevice), ants, earwigs, crickets, silverfish, slaters, springtails, houseflies'),
      ],
    },
    { name: 'Battleaxe Pro Crack & Crevice Aerosol', active: 'Propoxur 20 g/kg, Tetramethrin 2 g/kg, Piperonyl Butoxide 10 g/kg', form: 'aerosol' },
    { name: 'Battleaxe Pro Roach Bait', active: 'Fipronil 0.5 g/kg', form: 'bait' },
    // Label: https://www.assets.envu.com/-/media/prfaustralia/gss-web-downloads/biflex-aquamax/biflex-aquamax-web-label-.ashx
    // (same number as the scanned https://elabels.apvma.gov.au/60678ELBL.pdf)
    {
      name: 'Biflex Aqua Max', active: 'Bifenthrin 100 g/L', form: 'concentrate', apvma: '60678/0109',
      rates: BIFENTHRIN_100_RATES('ants, cockroaches, mosquitoes, biting midges, fleas, flies, ticks'),
    },
    // Label: https://elabels.apvma.gov.au/59269ELBL.pdf
    {
      name: 'Biflex Ultra', active: 'Bifenthrin 100 g/L', form: 'concentrate', apvma: '59269/108187',
      rates: BIFENTHRIN_100_RATES('ants, cockroaches, mosquitoes, fleas, flies, ticks (not paralysis tick)'),
    },
    // The only Biflex Ultra label found is the Lo-Odour one, the same
    // registration as "Biflex Ultra" above: very likely one product. Label:
    // https://www.assets.envu.com/-/media/prfaustralia/gss-web-downloads/biflex-ultra-lo-odour/biflex-ultra-web-label-12-3-2019.ashx
    {
      name: 'Biflex Ultra Low', active: 'Bifenthrin 100 g/L', form: 'concentrate', apvma: '59269/108187',
      rates: BIFENTHRIN_100_RATES('ants, cockroaches, mosquitoes, fleas, flies, ticks (not paralysis tick)'),
    },
    { name: 'Chainrite', active: 'Permethrin 25:75 10 g/kg', form: 'dust' },
    // Label: https://www.assets.envu.com/-/media/prfaustralia/product-sds-and-labels/cislin-25-insecticide-label-au.ashx
    // The dose per 100 m2 is fixed; 5 L of water on non-porous surfaces, up to
    // 10 L on porous ones.
    {
      name: 'Cislin 25', active: 'Deltamethrin 25 g/L', form: 'concentrate', apvma: '62147/134735',
      rates: [
        R(60, 5, 'pest', 'crawling pests (ants, cockroaches, spiders, fleas, silverfish, bed bugs) and paralysis ticks, non-porous surfaces'),
        R(60, 10, 'pest', 'crawling pests and paralysis ticks, porous surfaces; crawling pests low rate, mosquitoes and flies, non-porous (30 mL / 5 L)'),
        R(30, 10, 'pest', 'crawling pests (low rate), mosquitoes and flies, porous surfaces'),
        R(40, 10, 'pest', 'borer beetles in fresh logs, poles, posts and sawn timber'),
      ],
    },
    { name: 'Clear-Out Crawling Insect Aerosol', active: 'Fipronil 0.6 g/kg', form: 'aerosol' },
    { name: 'Contrac Blox', active: 'Bromadiolone 0.05 g/kg', form: 'rodenticide' },
    { name: 'Coopex Dusting Powder', active: 'Permethrin 25:75 250 g/kg', form: 'dust' },
    // Label: https://elabels.apvma.gov.au/53349ELBL.pdf (2008 leaflet: check
    // it against the container)
    {
      name: 'Country 10 Deltamethrin', active: 'Deltamethrin 10 g/L', form: 'concentrate', apvma: '53349/1007',
      rates: [
        R(150, 5, 'pest', 'crawling insects (cockroaches, spiders, ants, fleas, silverfish, bed bugs), first treatment, non-porous surfaces'),
        R(150, 10, 'pest', 'crawling insects, first treatment, porous surfaces or power sprayer; maintenance, mosquitoes and flies, non-porous (75 mL / 5 L)'),
        R(75, 10, 'pest', 'crawling insects maintenance, mosquitoes and flies, porous surfaces or power sprayer'),
        R(100, 10, 'pest', 'borer beetles in fresh logs, poles, posts and sawn timber'),
      ],
    },
    // Label: https://cdn.shopify.com/s/files/1/0561/5720/8620/files/A-AU-CHEDE1000_3.02_05.23_Deltathor_Insecticide_Leaflet_EAU-v9_pt.pdf
    {
      name: 'Deltathor Insecticide', active: 'Deltamethrin 10 g/L', form: 'concentrate', apvma: '58723/133924',
      rates: [
        R(150, 5, 'pest', 'crawling insects (cockroaches, spiders, ants, fleas, silverfish, bed bugs), first treatment, non-porous surfaces'),
        R(150, 10, 'pest', 'crawling insects, first treatment, porous surfaces or power sprayer; maintenance, stored product pests, flies, mosquitoes and moths, non-porous (75 mL / 5 L)'),
        R(75, 10, 'pest', 'crawling insects maintenance, porous surfaces or power sprayer'),
        R(100, 10, 'pest', 'borer beetles in fresh logs, poles, posts and sawn timber'),
      ],
    },
    { name: 'Ditrac All Weather Blox', active: 'Bromadiolone 0.05 g/kg', form: 'rodenticide' },
    // Now sold as Fipforce HP (same registration). Label:
    // https://globepestsolutions.com.au/media/catalog/product/file/Fipforce_HP_5L_Label.pdf
    {
      name: 'Fipforce Aqua', active: 'Fipronil 100 g/L', form: 'concentrate', apvma: '63789/126108',
      rates: [
        R(6, 1, 'pest', 'ants, cockroaches, spiders, millipedes, earwigs, crickets, houseflies: outside surfaces only'),
        ...FIPRONIL_600_TERMITE,
      ],
    },
    { name: 'Fipforce Dust', termite: true, active: '', form: 'dust', labelUnchecked: true },
    { name: 'Generation First Strike Soft Baits', active: 'Difethialone 0.025 g/kg', form: 'rodenticide' },
    { name: 'Goliath Cockroach Gel', active: 'Fipronil 0.5 g/kg', form: 'gel' },
    { name: 'Goliath Liquid Ant Bait', active: 'Fipronil 0.6 g/L', form: 'bait' },
    { name: 'Magnathor Dust', termite: true, active: '', form: 'dust', labelUnchecked: true },
    { name: 'Maxforce Gold Cockroach Gel', active: 'Fipronil 0.3 g/kg', form: 'gel' },
    { name: 'Maxforce Quantum Liquid Ant Bait', active: 'Imidacloprid 0.3 g/L', form: 'bait' },
    { name: 'Maxforce White Cockroach Gel', active: 'Imidacloprid 21.5 g/kg', form: 'gel' },
    // Label: https://elabels.apvma.gov.au/60113ELBL.pdf and
    // https://cdn.shopify.com/s/files/1/0561/5720/8620/files/A-AU-CHEMX2010_2.04_05.23_Maxxthor_100_Leaflet_EAU-v5_pt.pdf
    {
      name: 'Maxxthor', active: 'Bifenthrin 100 g/L', form: 'concentrate', apvma: '60113/61349',
      rates: BIFENTHRIN_100_RATES('ants, cockroaches, flies, mosquitoes, biting midges, fleas, ticks (not paralysis tick)'),
    },
    { name: 'Nemesis Termite Bait', termite: true, active: 'Chlorfluazuron 1.0 g/kg', form: 'bait' },
    // Label: https://elabels.apvma.gov.au/49098ELBL.pdf (termites only)
    {
      name: 'Premise 200 SC', active: 'Imidacloprid 200 g/L', form: 'concentrate', apvma: '49098/148461',
      rates: IMIDACLOPRID_200_TERMITE,
    },
    // Prothor 200 SC. Label: https://elabels.apvma.gov.au/60558ELBL.pdf
    {
      name: 'Prothor', active: 'Imidacloprid 200 g/L', form: 'concentrate', apvma: '60558/56005',
      rates: IMIDACLOPRID_200_TERMITE,
    },
    { name: 'Requiem Termite Bait', termite: true, active: 'Chlorfluazuron 1.0 g/kg', form: 'bait' },
    { name: 'Sentricon Always Active', termite: true, active: 'Hexaflumuron 5 g/kg', form: 'bait' },
    { name: 'Stardust Pro', active: 'Permethrin 40:60 20 g/kg, Triflumuron 5 g/kg', form: 'dust' },
    // No product called "Starycide Pro" is registered: this is Starycide
    // Insect Growth Regulator (triflumuron 48 g/L). The name is kept so past
    // records still match. Label: https://elabels.apvma.gov.au/61251ELBL.pdf
    {
      name: 'Starycide Pro', active: 'Triflumuron 48 g/L', form: 'concentrate', apvma: '61251/155716',
      rates: [
        R(20, 1, 'pest', 'cockroach nymphs, silverfish, container mosquito larvae, high rate'),
        R(10, 1, 'pest', 'cockroach nymphs, silverfish, container mosquito larvae, low rate'),
        R(5, 1, 'pest', 'flea larvae, indoors and outdoors'),
      ],
    },
    // Label: https://elabels.apvma.gov.au/64371ELBL.pdf (turf and garden rates left out)
    {
      name: 'Temprid 75', active: 'Beta-cyfluthrin 25 g/L, Imidacloprid 50 g/L', form: 'concentrate', apvma: '64371/155666',
      rates: [
        R(10, 1, 'pest', 'ants, cockroaches, spiders, fleas, bed bugs, silverfish, flies, wasps, ticks (not paralysis tick): indoors and outdoor perimeter'),
      ],
    },
    { name: 'Termatrix Termite Bait', termite: true, active: 'Chlorfluazuron 1.0 g/kg', form: 'bait' },
    { name: 'Termidor Dry', termite: true, active: 'Fipronil 5 g/kg', form: 'dust' },
    { name: 'Termidor Foam Termiticide & Insecticide', termite: true, active: 'Fipronil 0.05 g/kg', form: 'foam' },
    // Label: https://pest-control.basf.com.au/sites/basf.com.au/files/2025-03/Termidor%20HE%20Label_%20FINAL%2080820_142592_2025.pdf
    {
      name: 'Termidor HE Residual Termiticide', active: 'Fipronil 96 g/L', form: 'concentrate', apvma: '80820/146381',
      rates: [
        R(625, 100, 'termite', 'soil treated zone, standard water volume (5 L/m2 or 100 L/m3); retic, poles and posts, nests; cavity foam (6.25 mL / 1 L)'),
        RW(625, 90, 'soil treated zone, reduced water volume (vertical 90 L/m3)'),
        RW(625, 80, 'soil treated zone, reduced water volume (4 L/m2 or 80 L/m3)'),
        RW(625, 70, 'soil treated zone, reduced water volume (vertical 70 L/m3)'),
        RW(625, 60, 'soil treated zone, reduced water volume (3 L/m2 or 60 L/m3)'),
        RW(625, 50, 'soil treated zone, reduced water volume (vertical 50 L/m3); High Pressure Device double strength'),
      ],
    },
    // Registered in Australia as Termidor Residual Termiticide and
    // Insecticide. Label:
    // https://pest-control.basf.com.au/sites/basf.com.au/files/2025-02/Termidor%20Residual%20Label%2003022025.pdf
    {
      name: 'Termidor SC', active: 'Fipronil 100 g/L', form: 'concentrate', apvma: '54624/142387',
      rates: [
        R(6, 1, 'pest', 'ants (high rate), cockroaches, spiders, millipedes, earwigs, crickets, houseflies: outside'),
        R(3, 1, 'pest', 'nuisance and nesting ants, low rate'),
        ...FIPRONIL_600_TERMITE,
      ],
    },
    // Label: https://pcti.com.au/download/terminade-label/
    {
      name: 'Terminade', active: 'Fipronil 100 g/L', form: 'concentrate', apvma: '63502/142319',
      rates: [
        R(6, 1, 'pest', 'ants, cockroaches, spiders, millipedes, earwigs, crickets, houseflies: outside'),
        ...FIPRONIL_600_TERMITE,
      ],
    },
    { name: 'Trelona Termite Bait', termite: true, active: 'Novaluron 5 g/kg', form: 'bait' },
    // Ultrathor X. Label:
    // https://cdn.shopify.com/s/files/1/0561/5720/8620/files/A-AU-CHEUL1000_1017_8.01_03_24_Ultrathor_Leaflet_EAU-v16_pt.pdf
    {
      name: 'Ultrathor', active: 'Fipronil 100 g/L', form: 'concentrate', apvma: '64449/141406',
      rates: [
        R(60, 10, 'pest', 'ants (high rate), millipedes, cockroaches, spiders, silverfish, earwigs, houseflies: outside'),
        R(30, 10, 'pest', 'nuisance and nesting ants, low rate'),
        ...FIPRONIL_600_TERMITE,
      ],
    },
    { name: 'Wasp Freeze', active: 'd-Allethrin 1.3 g/kg, d-Phenothrin 1.2 g/kg', form: 'aerosol' },
    { name: 'Wasp Jet', active: 'Cyphenothrin 2.5 g/kg, d-Tetramethrin 2.5 g/kg', form: 'aerosol' },
  ];

  // Ready-to-use products are not diluted, so asking for a concentrate volume
  // is asking for a number that does not exist — and a field that cannot be
  // answered honestly is a field that gets left blank or invented. These forms
  // record an applied amount instead.
  const READY_TO_USE = new Set(['gel', 'bait', 'aerosol', 'rodenticide', 'dust', 'foam']);

  function isReadyToUse(productName) {
    const product = PEST_PRODUCTS.find((p) => p.name === productName);
    return !!product && READY_TO_USE.has(product.form);
  }

  function activeFor(productName) {
    const product = PEST_PRODUCTS.find((p) => p.name === productName);
    return product ? product.active : '';
  }

  // v207 (group C): whether the name is one on the list. A product typed in
  // under "Other product" is not, and nor is its formulation known.
  function isListed(productName) {
    return !!productName && PEST_PRODUCTS.some((p) => p.name === productName);
  }

  // v207 (group C): only a product known to be diluted must give the
  // concentrate figure. One typed in under "Other product", or listed with
  // its formulation unknown, gives an amount, and the concentrate if it was
  // diluted: demanding it would ask for a number that may not exist.
  function needsConcentrate(productName) {
    const product = PEST_PRODUCTS.find((p) => p.name === productName);
    return !!product && product.form === 'concentrate';
  }

  // v226 (bug hunt VET-12): whether a product is for termites, so a termite
  // document's product list does not offer ant and cockroach gels (a plan,
  // a certificate and a service record are legal records). Termite if its
  // label rates include a termite use, or it is marked `termite` (the
  // termite baits, dusts and foam, which carry no rates here).
  function isTermiteProduct(product) {
    const p = typeof product === 'string' ? PEST_PRODUCTS.find((x) => x.name === product) : product;
    if (!p) return false;
    return !!p.termite || (Array.isArray(p.rates) && p.rates.some((r) => r && r.use === 'termite'));
  }

  // What the picklist shows: name and chemistry together, so the technician
  // can see at a glance that they've grabbed the right tin.
  function productLabel(product) {
    return product.active ? `${product.name} (${product.active})` : product.name;
  }

  // ---------- What today's product rows already say (v207) ----------
  // Formitize comparison: the technician ticked Internal / External on each
  // product, then ticked the same areas again under "Areas Treated", and
  // ticked Spray or Gel when the products already said so. These are worked
  // out from TODAY'S rows only (never carried from another visit), and are
  // shown ticked for the technician to check and change (report.js).
  //
  // The product's form gives the method. Forms with no method of their own
  // here (an insect bait, a foam) give nothing, and are ticked by hand.
  const METHOD_BY_FORM = {
    concentrate: 'Spray',
    aerosol: 'Spray',
    gel: 'Gel Bait',
    dust: 'Dust',
    rodenticide: 'Bait Stations',
  };
  // A product row's areas, in the words of the "Areas Treated" question.
  // "Bin area" has no match there and is left for the technician.
  const AREA_BY_ROW_AREA = {
    Internal: 'Interior',
    External: 'Exterior Perimeter',
    'Roof Void': 'Roof Void',
    Subfloor: 'Subfloor',
    'Garden / Landscape': 'Garden/Landscape',
  };
  // Outdoors, for "Was any pesticide applied outdoors using spray equipment?"
  const OUTDOOR_ROW_AREAS = new Set(['External', 'Garden / Landscape', 'Bin area']);

  function formOf(productName) {
    const product = PEST_PRODUCTS.find((p) => p.name === productName);
    return product ? product.form : '';
  }

  // { treatmentMethods: [...], areasTreated: [...], sprayedOutdoors: bool }.
  // Empty lists when the rows say nothing.
  function treatmentFromProducts(rows) {
    const methods = [];
    const areas = [];
    let sprayedOutdoors = false;
    for (const row of Array.isArray(rows) ? rows : []) {
      if (!row || !row.productName) continue;
      const form = formOf(row.productName);
      const method = METHOD_BY_FORM[form];
      if (method && !methods.includes(method)) methods.push(method);
      const rowAreas = Array.isArray(row.areaApplied) ? row.areaApplied : (row.areaApplied ? [row.areaApplied] : []);
      for (const a of rowAreas) {
        const mapped = AREA_BY_ROW_AREA[a];
        if (mapped && !areas.includes(mapped)) areas.push(mapped);
        // Only a diluted product counts as spray equipment: an aerosol can
        // is not a sprayer.
        if (form === 'concentrate' && OUTDOOR_ROW_AREAS.has(a)) sprayedOutdoors = true;
      }
    }
    return { treatmentMethods: methods, areasTreated: areas, sprayedOutdoors };
  }

  // ---------- Label rates (v220) ----------
  // The label's mix strengths for a product, or [] when none are on file
  // (a product typed in, a ready-to-use one, or a label not yet read).
  function ratesFor(productName) {
    const product = PEST_PRODUCTS.find((p) => p.name === productName);
    return product && Array.isArray(product.rates) ? product.rates : [];
  }

  // The rate a new row starts on: the label's highest strength for this kind
  // of work ('pest' or 'termite'), else the highest on the label, else null.
  // Tal's rule: "default is the maximum mix rate", changeable by the tech.
  // opts.retic (v220 review): a reticulation refill, where the reduced-water
  // strengths are not label rates, so the highest of the rest is used.
  function defaultRate(productName, kind, opts) {
    const all = ratesFor(productName);
    const rates = opts && opts.retic ? all.filter((r) => !r.reducedWater) : all;
    const highest = (list) => list.reduce((best, r) => (!best || r.mlPerL > best.mlPerL ? r : best), null);
    return highest(rates.filter((r) => r.use === kind)) || highest(rates);
  }

  // v256 (national): the termite rates here are the labels' rates for south
  // of the Tropic of Capricorn; some labels ask for a stronger mix north of
  // it. True when the property is up there: by its map position, else by its
  // postcode (Queensland from 4700, the NT but for Alice Springs, WA from
  // 6707). An address that says neither: not known, so false.
  const TROPIC = -23.4364;
  function northOfTropic(address, lat) {
    if (typeof lat === 'number' && Number.isFinite(lat) && lat !== 0) return lat > TROPIC;
    const m = /\b(\d{4})\s*$/.exec(String(address == null ? '' : address).trim());
    if (!m) return false;
    const pc = Number(m[1]);
    return (pc >= 4700 && pc <= 4999) || (pc >= 800 && pc <= 899 && !(pc >= 870 && pc <= 873)) || (pc >= 6707 && pc <= 6770);
  }

  // Litres in what the technician typed for the total mix: "8 L", "8",
  // "8000 mL", "8 litres", "1.5L". null when it is not a volume ("35 g").
  function litresFrom(text) {
    const m = String(text == null ? '' : text).trim().replace(/(\d),(\d{3})\b/g, '$1$2')
      .match(/^(\d+(?:\.\d*)?|\.\d+)\s*(ml|mls|millilitres?|milliliters?|l|lt|ltr|ltrs|litres?|liters?)?\.?$/i);
    if (!m) return null;
    const n = parseFloat(m[1]);
    if (!(n > 0)) return null;
    return m[2] && /^m/i.test(m[2]) ? n / 1000 : n;
  }

  // mL of concentrate per litre in a written strength: "60 mL / 10 L",
  // "8 mL / L", "1 L / 100 L", "6 mL in 1 L". null when it can't be read.
  function mlPerLFrom(text) {
    const m = String(text == null ? '' : text).trim()
      .match(/^(\d+(?:\.\d+)?|\.\d+)\s*(ml|l)\s*(?:\/|per|in)\s*(\d+(?:\.\d+)?)?\s*(?:l|litres?|liters?)$/i);
    if (!m) return null;
    const amount = parseFloat(m[1]) * (/^l$/i.test(m[2]) ? 1000 : 1);
    const per = m[3] ? parseFloat(m[3]) : 1;
    // v226 (BREAK-4): more than a litre of concentrate in each litre of mix
    // is not a strength (99999 mL / L filled in "799.99 L" of concentrate).
    // Not read, so nothing is worked out from it.
    if (!(amount > 0 && per > 0)) return null;
    const rate = amount / per;
    return rate > MAX_ML_PER_L ? null : rate;
  }
  const MAX_ML_PER_L = 1000;

  // v226 (BREAK-4): what to say under a typed strength. '' when it is
  // within the label, or is not a strength Scope reads ("as per label");
  // otherwise a plain warning. `rates` is the
  // label's (ratesFor), so "above the label" is only said when it has some.
  function rateWarning(text, rates) {
    const t = String(text == null ? '' : text).trim();
    if (!t) return '';
    const m = t.match(/^(\d+(?:\.\d+)?|\.\d+)\s*(ml|l)\s*(?:\/|per|in)\s*(\d+(?:\.\d+)?)?\s*(?:l|litres?|liters?)$/i);
    if (m) {
      const amount = parseFloat(m[1]) * (/^l$/i.test(m[2]) ? 1000 : 1);
      const per = m[3] ? parseFloat(m[3]) : 1;
      if (amount > 0 && per > 0 && amount / per > MAX_ML_PER_L) {
        return 'That strength can\'t be right: it is more than 1 L of concentrate in each litre of mix. Check the numbers.';
      }
    }
    const ml = mlPerLFrom(t);
    if (ml == null) return '';
    const top = (rates || []).reduce((best, r) => (r && r.mlPerL > best ? r.mlPerL : best), 0);
    if (top > 0 && ml > top + 1e-9) return 'This is stronger than the label\'s highest rate. Check it against the label before you use it.';
    return '';
  }

  // The concentrate in a mix: concentrateFor('8 L', 6) is "48 mL", and
  // concentrateFor('290 L', 5) is "1.45 L". '' when either can't be read, so
  // nothing is filled in on a guess.
  function concentrateFor(totalMixText, mlPerL) {
    const litres = litresFrom(totalMixText);
    const rate = Number(mlPerL);
    if (litres == null || !(rate > 0)) return '';
    const ml = litres * rate;
    const trim = (n, places) => String(Number(n.toFixed(places)));
    if (Math.round(ml) >= 1000) return `${trim(ml / 1000, 2)} L`;
    if (ml >= 10) return `${Math.round(ml)} mL`;
    return `${trim(ml, ml >= 1 ? 1 : 2)} mL`;
  }

  window.PEST_PRODUCTS = PEST_PRODUCTS;
  window.PestProducts = {
    isReadyToUse, activeFor, productLabel, READY_TO_USE, treatmentFromProducts, isListed, needsConcentrate, isTermiteProduct,
    ratesFor, defaultRate, northOfTropic, concentrateFor, litresFrom, mlPerLFrom, rateWarning, MAX_ML_PER_L,
  };
})();
