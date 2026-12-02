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
// APVMA numbers are deliberately absent rather than guessed: a wrong
// registration number on a compliance document is worse than a blank one.
// Fill them in as they're confirmed from the label — `apvma` is optional and
// the report simply omits what isn't known.
(() => {
  'use strict';

  // v207 (Formitize comparison, group C): Tal's termite products that were
  // missing (Requiem, Trelona, Altriset, Premise 200 SC, Fipforce Dust,
  // Magnathor Dust, Prothor, Termidor SC, Biflex Ultra Low). Where the
  // active constituent could not be confirmed it is left blank rather than
  // guessed (`labelUnchecked`), and the report asks for it to be typed from
  // the label. Prothor's formulation is not known either, so it is asked for
  // an amount, with the concentrate box optional.
  const PEST_PRODUCTS = [
    { name: 'Abide Termite Bait', active: 'Chlorfluazuron 1.0 g/kg', form: 'bait' },
    { name: 'Advion Ant Gel', active: 'Indoxacarb 0.5 g/kg', form: 'gel' },
    { name: 'Advion Cockroach Gel AEPMA', active: 'Indoxacarb 6 g/kg', form: 'gel' },
    { name: 'Altriset', active: 'Chlorantraniliprole 200 g/L', form: 'concentrate' },
    { name: 'Antagonist Pro', active: 'Bifenthrin 80 g/L', form: 'concentrate' },
    { name: 'Attrathor', active: 'Fipronil 26 g/L', form: 'concentrate' },
    { name: 'Battleaxe Pro Crack & Crevice Aerosol', active: 'Propoxur 20 g/kg, Tetramethrin 2 g/kg, Piperonyl Butoxide 10 g/kg', form: 'aerosol' },
    { name: 'Battleaxe Pro Roach Bait', active: 'Fipronil 0.5 g/kg', form: 'bait' },
    { name: 'Biflex Aqua Max', active: 'Bifenthrin 100 g/L', form: 'concentrate' },
    { name: 'Biflex Ultra', active: 'Bifenthrin 100 g/L', form: 'concentrate' },
    { name: 'Biflex Ultra Low', active: '', form: 'concentrate', labelUnchecked: true },
    { name: 'Chainrite', active: 'Permethrin 25:75 10 g/kg', form: 'dust' },
    { name: 'Cislin 25', active: 'Deltamethrin 25 g/L', form: 'concentrate' },
    { name: 'Clear-Out Crawling Insect Aerosol', active: 'Fipronil 0.6 g/kg', form: 'aerosol' },
    { name: 'Contrac Blox', active: 'Bromadiolone 0.05 g/kg', form: 'rodenticide' },
    { name: 'Coopex Dusting Powder', active: 'Permethrin 25:75 250 g/kg', form: 'dust' },
    { name: 'Country 10 Deltamethrin', active: 'Deltamethrin 10 g/L', form: 'concentrate' },
    { name: 'Deltathor Insecticide', active: 'Deltamethrin 10 g/L', form: 'concentrate' },
    { name: 'Ditrac All Weather Blox', active: 'Bromadiolone 0.05 g/kg', form: 'rodenticide' },
    { name: 'Fipforce Aqua', active: 'Fipronil 100 g/L', form: 'concentrate' },
    { name: 'Fipforce Dust', active: '', form: 'dust', labelUnchecked: true },
    { name: 'Generation First Strike Soft Baits', active: 'Difethialone 0.025 g/kg', form: 'rodenticide' },
    { name: 'Goliath Cockroach Gel', active: 'Fipronil 0.5 g/kg', form: 'gel' },
    { name: 'Goliath Liquid Ant Bait', active: 'Fipronil 0.6 g/L', form: 'bait' },
    { name: 'Magnathor Dust', active: '', form: 'dust', labelUnchecked: true },
    { name: 'Maxforce Gold Cockroach Gel', active: 'Fipronil 0.3 g/kg', form: 'gel' },
    { name: 'Maxforce Quantum Liquid Ant Bait', active: 'Imidacloprid 0.3 g/L', form: 'bait' },
    { name: 'Maxforce White Cockroach Gel', active: 'Imidacloprid 21.5 g/kg', form: 'gel' },
    { name: 'Maxxthor', active: 'Bifenthrin 100 g/L', form: 'concentrate' },
    { name: 'Nemesis Termite Bait', active: 'Chlorfluazuron 1.0 g/kg', form: 'bait' },
    { name: 'Premise 200 SC', active: 'Imidacloprid 200 g/L', form: 'concentrate' },
    { name: 'Prothor', active: '', form: '', labelUnchecked: true },
    { name: 'Requiem Termite Bait', active: 'Chlorfluazuron 1.0 g/kg', form: 'bait' },
    { name: 'Sentricon Always Active', active: 'Hexaflumuron 5 g/kg', form: 'bait' },
    { name: 'Stardust Pro', active: 'Permethrin 40:60 20 g/kg, Triflumuron 5 g/kg', form: 'dust' },
    { name: 'Starycide Pro', active: 'Fipronil 0.25 g/kg', form: 'concentrate' },
    { name: 'Temprid 75', active: 'Beta-cyfluthrin 25 g/L, Imidacloprid 50 g/L', form: 'concentrate' },
    { name: 'Termatrix Termite Bait', active: 'Chlorfluazuron 1.0 g/kg', form: 'bait' },
    { name: 'Termidor Dry', active: 'Fipronil 5 g/kg', form: 'dust' },
    { name: 'Termidor Foam Termiticide & Insecticide', active: 'Fipronil 0.05 g/kg', form: 'foam' },
    { name: 'Termidor HE Residual Termiticide', active: 'Fipronil 96 g/L', form: 'concentrate' },
    { name: 'Termidor SC', active: 'Fipronil 100 g/L', form: 'concentrate' },
    { name: 'Terminade', active: 'Fipronil 100 g/L', form: 'concentrate' },
    { name: 'Trelona Termite Bait', active: 'Novaluron 5 g/kg', form: 'bait' },
    { name: 'Ultrathor', active: 'Fipronil 100 g/L', form: 'concentrate' },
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

  window.PEST_PRODUCTS = PEST_PRODUCTS;
  window.PestProducts = { isReadyToUse, activeFor, productLabel, READY_TO_USE, treatmentFromProducts, isListed, needsConcentrate };
})();
