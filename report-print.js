// ===========================================================================
// report-print.js - the printed report and the emailed PDF (v127).
//
// Moved out of report.js, which was 4,700 lines. This is the one part of it
// that only READS a report: give it a job and its report and it returns the
// document. Nothing here changes a report or touches the screen being edited.
//
//   buildBodyHtml(job, report, trackedUrls)  the document's HTML (no <html>)
//   openPrintWindow(job, report)             Print / Save as PDF window
//   generatePdfBlob(job, report)             a real PDF Blob, for emailing
//   FIXED_TERMS_HTML, FIXED_TERMS_HTML_PEST  the terms both print and screen show
//
// report.js calls init() once with the few things it owns that this needs:
// the report title, which schema and sections apply, whether a field shows,
// object-URL tracking, and the audit-time format.
//
// SECURITY: every piece of text goes through escapeHtml; stored images
// (signature, sketch) go through HtmlSafe.imageSrc, which only accepts a
// base64 png/jpeg/webp data URL. The print window uses document.write; its
// Print button is wired with addEventListener, because the window inherits
// the app's CSP and an inline onclick is refused.
//
// EXPOSES: window.ReportPrint
// ===========================================================================
(() => {
  'use strict';

  const { escapeHtml, toast } = window.Common;

  // Set by init() from report.js.
  let reportTitleFor;
  let schemaFor;
  let visibleSchema;
  let isFieldVisible;
  let trackUrl;
  let fmtAuditTime;

  function init(deps) {
    ({ reportTitleFor, schemaFor, visibleSchema, isFieldVisible, trackUrl, fmtAuditTime } = deps);
  }

  // v183: the consent the client gives in the pre-inspection agreement
  // (supabase/functions/_shared/agreement.js, 'Photos, video and your
  // information'), repeated in the report's terms. A test keeps them equal.
  const PHOTO_CONSENT_TEXT = "The Inspection Provider takes photographs (and, where it helps, video) of the Property during the Inspection. Photographs, the Report and the Client's details are stored securely and kept for at least three years, and are not shared outside the Inspection Provider except as the law requires or the Client asks. Software, including artificial intelligence, may read the photographs to help draft the Report; a licensed technician checks and approves every finding before the Report is issued.";

  // v153: two versions of clauses 1 and 2, one per Standard. The rest is shared.
  const TERMS_3660_HEAD = `
    <p><strong>1. Nature of the Inspection.</strong> This Report does not conclusively determine that the Property is free of termites or damage caused by termites. The Inspection undertaken was a Non-Invasive, visual termite inspection of the Property carried out in accordance with AS 3660.2-2017 (Termite management — In and around existing buildings and structures — Guidelines). Use of and reliance upon this Report is solely at the reader's own risk, and only the Client (not any third party) may rely on it.</p>
    <p><strong>2. Scope and exclusions.</strong> This Inspection is for subterranean termites, evidence of their activity or damage, and conditions that make termite attack more likely. Borers of seasoned timber, wood decay fungi and dampwood termites are outside the scope of AS 3660.2-2017; where they were seen they are noted in this Report as additional findings, as a courtesy. A full timber pest inspection in accordance with AS 4349.3-2010 is available on request. Drywood termites and mould are also outside scope; where evidence of them or of any other pest is observed, it is noted (duty to warn) and a specific inspection by a suitably qualified provider is recommended.</p>`;

  const FIXED_TERMS_HTML = `
    <p><strong>1. Nature of the Inspection.</strong> This Report does not conclusively determine that the Property is free of timber pests or damage caused by timber pests. The Inspection undertaken was a Non-Invasive, visual Inspection of the Property carried out in accordance with AS 4349.3-2010 (Inspection of buildings — Timber pest inspections), using the inspection methodology of AS 3660.2-2017 where it applies to termite management in and around existing buildings. Use of and reliance upon this Report is solely at the reader's own risk, and only the Client (not any third party) may rely on it.</p>
    <p><strong>2. Scope and exclusions.</strong> This Inspection covers the four timber pest categories within the scope of AS 4349.3-2010: subterranean termites, dampwood termites, borers of seasoned timber, and wood decay fungi. Drywood termites and mould are outside the scope of that Standard. Where evidence of drywood termites or any other pest outside scope is observed, it is noted in the Report as a courtesy (duty to warn), and a specific inspection by a suitably qualified provider is recommended.</p>
    <p><strong>2a. Non-invasive limitation.</strong> No part of the Inspection involved cutting into, dismantling, or removing any part of the building, its linings, coverings or insulation, and furniture and stored articles were not moved. Timber pest activity and damage may be concealed behind or within any of these and remain undetectable by a non-invasive inspection.</p>
    <p><strong>3. Records retention.</strong> Records of this Inspection, including photographs and this Report, are retained by the Inspection Provider for a minimum of three (3) years in accordance with AS 3660.2-2017.</p>
    <p><strong>4. Australian Consumer Law.</strong> Nothing in this Report or these Terms excludes, restricts or modifies any guarantee, warranty, term or condition implied or imposed by the Australian Consumer Law (or any other applicable law) that cannot lawfully be excluded. Where permitted, the Inspection Provider's liability is limited, at its option, to resupply of the Inspection or Report, or payment of the cost of resupply.</p>
    <p><strong>5. Limitations.</strong> The Inspection did not include areas that were inaccessible, obstructed, restricted, or deemed unsafe at the time of Inspection (see "Areas We Were Unable to Inspect"). Non-detectable Termite activity and damage may be present at the Property despite this Inspection.</p>
    <p class="fine-print"><strong>6. Photographs, records and software.</strong> ${PHOTO_CONSENT_TEXT}</p>
    <p class="empty-hint">This wording reflects common industry practice and the AS 3660.2-2017 records-retention requirement, but it is not legal advice — have a solicitor review the final terms before relying on them commercially.</p>
  `;

  // v9: the three documents that follow an inspection used to print the
  // inspection's terms ("This Inspection was non-invasive…") on a certificate
  // or a quote. Each now prints what AS 3660.2 says about that document.
  const TERMS_ACTION_PLAN = `
    <p><strong>1. Nature of this plan.</strong> This Termite Management Plan is prepared in accordance with Section 4 of AS 3660.2-2017. It sets out the proposed actions, their expected outcome and the risks involved so that the Client and the Provider share an understanding of the process. It does not replace the inspection report it is based on.</p>
    <p><strong>2. Colony control.</strong> Where termites are active, action to eliminate the colony is taken first. Colony control (including dusting, foaming and baiting) does not provide any ongoing or residual protection against other colonies, now or in future, and other termites may use the existing galleries to resume attack (AS 3660.2-2017 clause 5.5.1).</p>
    <p><strong>3. No guarantee against future attack.</strong> A termite management system is designed to impede concealed termite entry; termites may still build around it. Regular inspection at not more than 12-month intervals remains necessary, and the warranty depends on it.</p>`;
  const TERMS_CERTIFICATE = `
    <p><strong>1. Certificate of Installation.</strong> This Certificate of Installation is issued in accordance with AS 3660.2-2017 (clauses 5.8 and 5.9). It is to be retained by the building owner or their agent. A copy is retained by the Provider for a minimum of ten (10) years.</p>
    <p><strong>2. Further applications.</strong> A separate certificate is issued for each application of termiticide made more than one calendar month after the last.</p>
    <p><strong>3. Maintenance and inspection.</strong> The system will only remain effective if it is maintained and inspected as stated in this certificate. Disturbing the treated zone, building over or against it, or bridging the inspection zone may allow concealed termite entry.</p>`;
  const TERMS_MONITORING = `
    <p><strong>1. Monitoring.</strong> Termite baits and monitoring stations are inspected at intervals not exceeding three months, and more often while termites are feeding (AS 3660.2-2017 clauses 5.2.2 and 5.5.1.3.3). Undetected feeding between visits may increase the risk to the structure.</p>
    <p><strong>2. Colony status.</strong> The absence of termites from a station is not, on its own, proof that a colony has been destroyed (clause 5.5.1.4). Baiting does not provide residual protection against other colonies.</p>
    <p><strong>3. Annual inspection.</strong> A full inspection of the building at not more than 12-month intervals is still required.</p>`;
  // A plan or a certificate can be written under AS 3660.1 (new building
  // work) instead: the form asks which. The first clauses above say the
  // document follows AS 3660.2 and cite its clauses, which would be wrong on
  // those. These say what the document is and cite nothing; the certificate
  // also loses AS 3660.2's rule about repeat applications and the ten-year
  // figure, which is AS 3660.2 clause 5.9's. Three clauses each, because the
  // consumer law clause that follows them is numbered 4.
  const TERMS_ACTION_PLAN_NEW_BUILD = `
    <p><strong>1. Nature of this plan.</strong> This Termite Management Plan sets out the proposed actions, their expected outcome and the risks involved so that the Client and the Provider share an understanding of the process. It does not replace the inspection report it is based on.</p>`
    + TERMS_ACTION_PLAN.slice(TERMS_ACTION_PLAN.indexOf('\n    <p><strong>2.'));
  const TERMS_CERTIFICATE_NEW_BUILD = `
    <p><strong>1. Certificate of Installation.</strong> This Certificate of Installation records the termite management system installed at the Property under AS 3660.1-2014.</p>
    <p><strong>2. Keeping this certificate.</strong> It is to be retained by the building owner or their agent. A copy is retained by the Provider.</p>
    <p><strong>3. Maintenance and inspection.</strong> The system will only remain effective if it is maintained and inspected as stated in this certificate. Disturbing the treated zone, building over or against it, or bridging the inspection zone may allow concealed termite entry.</p>`;
  const isNewBuild = (standard) => /^AS 3660\.1/.test(String(standard || ''));
  const TERMS_BY_DOCUMENT = {
    termite_action_plan: TERMS_ACTION_PLAN,
    termite_certificate: TERMS_CERTIFICATE,
    termite_monitoring: TERMS_MONITORING,
    termite_service_record: TERMS_MONITORING,
  };

  // v218 review (P5, P6): Scope's own terms said things the report's own
  // answers contradicted. A plan answered "Warranty offered? No" still said
  // "the warranty depends on it"; an inspection that recorded invasive work,
  // with the owner's permission, still said it was non-invasive and that
  // nothing was cut into. The built-in wording now follows those answers,
  // on a report not signed yet or signed from set 14. A report signed before
  // set 14 keeps the wording it was signed with. Never the business's own terms.
  const NOT_INVASIVE_2A = '<p><strong>2a. Non-invasive limitation.</strong>';
  const INVASIVE_2A = '<p><strong>2a. Invasive work.</strong> Invasive work was carried out only where this Report says, with the permission it records. No other part of the building, its linings, coverings or insulation was cut into, dismantled or removed, and furniture and stored articles were not moved. Timber pest activity and damage may be concealed behind or within any of these and remain undetectable.</p>';
  function answersShapeTerms(report) {
    return !!report && (!report.finalizedAt || (Number(report.schemaVersion) || 0) >= 14);
  }
  function fitTermsToAnswers(html, report) {
    if (!answersShapeTerms(report)) return html;
    const answers = report.sections || {};
    let out = html;
    if (report.documentType === 'termite_action_plan' && (answers.warranty || {}).warrantyOffered === 'No') {
      out = out.replace(' remains necessary, and the warranty depends on it.</p>', ' remains necessary.</p>');
    }
    const docType = report.documentType || 'timber_pest_inspection';
    if (docType === 'timber_pest_inspection' && (answers.access || {}).invasivePerformed === 'Yes') {
      out = out.replace('was a Non-Invasive, visual termite inspection of the Property', 'was a visual termite inspection of the Property, with the invasive work this Report describes,')
        .replace('was a Non-Invasive, visual Inspection of the Property', 'was a visual Inspection of the Property, with the invasive work this Report describes,');
      const at = out.indexOf(NOT_INVASIVE_2A);
      if (at >= 0) {
        const end = out.indexOf('</p>', at);
        out = out.slice(0, at) + INVASIVE_2A + out.slice(end + 4);
      }
    }
    return out;
  }

  // The terms for an inspection report, in the Standard it is written to.
  function termsHtmlFor(report) {
    return fitTermsToAnswers(standardTermsHtmlFor(report), report);
  }
  function standardTermsHtmlFor(report) {
    let docTerms = TERMS_BY_DOCUMENT[report && report.documentType];
    if (docTerms) {
      const answers = (report && report.sections) || {};
      if (report.documentType === 'termite_action_plan' && isNewBuild((answers.basis || {}).standardApplied)) docTerms = TERMS_ACTION_PLAN_NEW_BUILD;
      if (report.documentType === 'termite_certificate' && isNewBuild((answers.installation || {}).standardApplied)) docTerms = TERMS_CERTIFICATE_NEW_BUILD;
      // Consumer law and the legal-review note are the same for every document.
      const acl = FIXED_TERMS_HTML.slice(FIXED_TERMS_HTML.indexOf('<p><strong>4.'), FIXED_TERMS_HTML.indexOf('<p><strong>5.'));
      const note = FIXED_TERMS_HTML.slice(FIXED_TERMS_HTML.indexOf('<p class="empty-hint">'));
      return docTerms + '\n    ' + acl + note;
    }
    const U = window.ReportSchemaUtils;
    const std = U && U.inspectionStandard ? U.inspectionStandard(report) : null;
    if (!std || std.code === 'as4349') return FIXED_TERMS_HTML;
    // Clauses 2a onward are the same for both.
    const rest = FIXED_TERMS_HTML.slice(FIXED_TERMS_HTML.indexOf('<p><strong>2a.'));
    return TERMS_3660_HEAD + '\n    ' + rest;
  }

  const FIXED_TERMS_HTML_PEST = `
    <p><strong>1. Nature of the treatment.</strong> This treatment was carried out using registered pest control products in accordance with label directions and relevant state/territory pesticide legislation. Pest treatments reduce pest activity but do not guarantee total elimination or prevent future reinfestation — ongoing monitoring and, where recommended, follow-up treatment may be required.</p>
    <p><strong>2. Chemical use records.</strong> Details of the product(s), batch number(s), and application method used are recorded in this report and retained by the Service Provider for a minimum of three (3) years, as required for pesticide use record-keeping.</p>
    <p><strong>3. Re-entry and withholding.</strong> The Client must observe the re-entry period and any withholding period noted in this report before returning to treated areas or allowing pets/children access, and must comply with any safety directions on the product label.</p>
    <p><strong>4. Australian Consumer Law.</strong> Nothing in this report or these Terms excludes, restricts or modifies any guarantee, warranty, term or condition implied or imposed by the Australian Consumer Law (or any other applicable law) that cannot lawfully be excluded. Where permitted, the Service Provider's liability is limited, at its option, to resupply of the service, or payment of the cost of resupply.</p>
    <p><strong>5. Limitations.</strong> Treatment was limited to the areas accessible and treated as noted in this report. Areas that were inaccessible, obstructed, or outside the agreed scope of work were not treated.</p>
    <p class="empty-hint">This wording reflects common industry practice, but it is not legal advice — have a solicitor review the final terms before relying on them commercially.</p>
  `;

  // v214 (E7-E9): Scope's built-in terms by kind, the keys report-terms.js
  // uses. Each is put together exactly as termsHtmlFor (above) puts it
  // together for that kind of report; a test checks they are the same.
  function builtinTermsHtml(key) {
    const withCommon = (docTerms) => {
      const acl = FIXED_TERMS_HTML.slice(FIXED_TERMS_HTML.indexOf('<p><strong>4.'), FIXED_TERMS_HTML.indexOf('<p><strong>5.'));
      const note = FIXED_TERMS_HTML.slice(FIXED_TERMS_HTML.indexOf('<p class="empty-hint">'));
      return docTerms + '\n    ' + acl + note;
    };
    switch (key) {
      case 'general_pest': return FIXED_TERMS_HTML_PEST;
      case 'inspection_4349': return FIXED_TERMS_HTML;
      case 'inspection_3660': return TERMS_3660_HEAD + '\n    ' + FIXED_TERMS_HTML.slice(FIXED_TERMS_HTML.indexOf('<p><strong>2a.'));
      case 'action_plan': return withCommon(TERMS_ACTION_PLAN);
      case 'action_plan_new': return withCommon(TERMS_ACTION_PLAN_NEW_BUILD);
      case 'certificate': return withCommon(TERMS_CERTIFICATE);
      case 'certificate_new': return withCommon(TERMS_CERTIFICATE_NEW_BUILD);
      case 'monitoring': return withCommon(TERMS_MONITORING);
      default: return '';
    }
  }

  // What a report prints and shows as its terms (v214). Scope's built-in
  // text is worked out here exactly as before; report-terms.js decides
  // whether the business's own text, or the text frozen at signing, prints
  // instead. A report signed before v214 always gets the built-in text.
  function termsFor(report, job) {
    const pest = job ? job.jobType === 'pest_treatment' : !!(report && report.documentType === 'general_pest');
    const builtin = pest ? FIXED_TERMS_HTML_PEST : termsHtmlFor(report);
    return window.ReportTerms ? window.ReportTerms.termsHtml(report, job, builtin) : builtin;
  }

  // v218 (30-user test, B16): the terms as the CLIENT sees them. Scope's
  // note to the business about its own wording ("not legal advice, have a
  // solicitor review ...", class "empty-hint") is for the business only. It
  // printed on client action plans, certificates and records, and showed on
  // the agreement screen the client reads on site. Taken out of the HTML,
  // not just hidden, so no print style, PDF renderer or copy-paste can show
  // it. The business still sees it on the Terms page of the editor.
  function withoutBusinessNotes(html) {
    return String(html == null ? '' : html).replace(/[ \t]*<p\b[^>]*class="[^"]*\bempty-hint\b[^"]*"[^>]*>[\s\S]*?<\/p>\s*/g, '');
  }
  function clientTermsFor(report, job) {
    return withoutBusinessNotes(termsFor(report, job));
  }

  // `since` (v177): the schema version a question, a section or a walk item
  // arrived in. A report signed before then never had it on screen, so it is
  // left out of that report's print instead of showing as a dash or as "Not
  // recorded". A report that is not signed yet is always printed against
  // today's questions, because those are the ones it will be signed against.
  const isBlank = (v) => v === undefined || v === null || v === '' || (Array.isArray(v) && v.length === 0);
  function predatesFor(report) {
    const signedUnder = report && report.finalizedAt ? (Number(report.schemaVersion) || 0) : Infinity;
    return (thing) => !!(thing && thing.since) && signedUnder < thing.since;
  }

  // v218 review (B09): the inspection type line. Before v218 every new
  // report stored the regular inspection's line when it was made, so a
  // pre-purchase report printed "Termite Inspection in accordance with AS
  // 3660.2-2017". That stored line now gives way to the line of the type
  // chosen, on a report not signed yet or signed from set 14. A report
  // signed before set 14 prints the line it was signed with.
  function inspectionTypeLine(report, stored, std) {
    const blank = stored === undefined || stored === null || stored === '';
    if (!std) return blank ? undefined : stored;
    if (blank) return std.typeLine;
    const U = window.ReportSchemaUtils;
    const regular = U && U.INSPECTION_STANDARDS && U.INSPECTION_STANDARDS.as3660 ? U.INSPECTION_STANDARDS.as3660.typeLine : '';
    const signedBefore14 = !!(report && report.finalizedAt) && (Number(report.schemaVersion) || 0) < 14;
    if (stored === regular && !signedBefore14) return std.typeLine;
    return stored;
  }

  function fmtVal(v) {
    if (Array.isArray(v)) return v.length ? v.join(', ') : '—';
    if (v === undefined || v === null || v === '') return '—';
    return String(v);
  }

  // v221: the section bars' text is the bar's own colour (white on a schema
  // colour, or the brand's ink on the brand colour); an h2 outside a bar (the
  // amendments appendix) is no longer white on white. Photos keep their own
  // shape: html2canvas does not draw object-fit, so a fixed 140 x 100 box
  // squashed every portrait photo. Both sides are left free (max-height,
  // max-width), so a very wide photo (a panorama) shrinks evenly too rather
  // than being squeezed sideways. The products table carries its own rules,
  // so the print window (no styles.css) draws it as the PDF does, and a long
  // name or batch number wraps inside its cell instead of widening the table.
  const REPORT_PDF_STYLE = `
    body{font-family:Arial,Helvetica,sans-serif;color:#222;margin:0;padding:24px;}
    h1{color:var(--brand-text,#c0552a);} h2{margin:0;}
    .brand{font-weight:bold;font-size:20px;color:var(--brand-text,#c0552a);margin-bottom:4px;}
    .brand-logo{display:block;max-height:72px;max-width:260px;margin-bottom:8px;}
    .section{margin-bottom:28px;page-break-inside:avoid;}
    .section-head{padding:8px 14px;border-radius:4px;margin-bottom:8px;color:#fff;}
    .section-head h2{color:inherit;}
    .field{padding:6px 0;border-bottom:1px dotted #ccc;}
    .field-label{color:#555;font-size:13px;}
    .field-value{font-size:15px;}
    .photos{display:flex;flex-wrap:wrap;align-items:flex-start;gap:8px;margin-top:6px;}
    .photos img{width:auto;height:auto;max-height:100px;max-width:100%;border-radius:4px;}
    .product-pdf-table{width:100%;border-collapse:collapse;font-size:12px;margin-top:6px;}
    .product-pdf-table th,.product-pdf-table td{border:1px solid #ccc;padding:5px 6px;text-align:left;vertical-align:top;}
    .product-pdf-table th{background:#f2f2f2;}
    .product-pdf-table td{overflow-wrap:break-word;}
    .product-pdf-table td.keep{white-space:nowrap;}
    .product-pdf-table td.long{word-break:break-all;}
    img.sig{max-width:280px;border:1px solid #ddd;}
    .sketch-page{page-break-before:always;}
    .amendments-page{page-break-before:always;}
    .amendments-table{width:100%;border-collapse:collapse;font-size:11px;margin-top:8px;}
    .amendments-table th,.amendments-table td{border:1px solid #ccc;padding:5px 6px;text-align:left;vertical-align:top;}
    .amendments-table th{background:#f2f2f2;}
    .sketch-img{max-width:100%;border:1px solid #ddd;border-radius:4px;}
    .plan-print .plan-print-img{display:block;width:auto;height:auto;max-width:100%;max-height:880px;}
    .plan-print-note{font-size:12px;color:#333;margin-top:6px;}
    .product-pdf-card{border:1px solid #ccc;border-radius:6px;padding:8px 12px;margin-top:8px;font-size:13px;}
    .product-pdf-title{font-weight:bold;font-size:14px;margin-bottom:4px;}
    .limits-box{border:2px solid #c0552a;border-radius:6px;padding:8px 14px;margin:10px 0;font-size:13px;}
    .limits-head{font-weight:bold;font-size:15px;color:#c0552a;margin-bottom:4px;}
    .limits-box ul{margin:4px 0 6px 18px;padding:0;}
    .fine-print{font-size:10px;color:#555;line-height:1.35;}
    .ai-note{font-size:11px;color:#444;border-left:3px solid #999;padding:4px 10px;margin-top:10px;}
    .system-record-table{width:100%;border-collapse:collapse;font-size:12px;margin-top:6px;page-break-inside:avoid;}
    .system-record-table th,.system-record-table td{border:1px solid #ccc;padding:5px 6px;text-align:left;vertical-align:top;}
    .system-record-table thead th{background:#f2f2f2;}
    .system-record-table tfoot th,.system-record-table tfoot td{background:#f7f7f7;font-weight:bold;}
    .plan-options-table tr.plan-group th{background:#eef2f7;text-align:left;}
    .print-list{margin:4px 0 2px 18px;padding:0;font-size:14px;}
    @media print { .no-print{display:none;} }
  `;

  // v221 review: a products-table cell. A word too long for any column (a
  // 40-letter batch number with no spaces) may break between any letters
  // (word-break:break-all, which html2canvas draws where the browser put it;
  // overflow-wrap:anywhere it draws on one line, past the page edge), so the
  // table can always shrink to the page. A batch number of ordinary length
  // ("TP-2026-0418") stays on one line instead of breaking at a hyphen.
  function productCell(text, isBatch) {
    const t = String(text == null ? '' : text).trim();
    let cls = '';
    if (/[^\s\-\/,]{21,}/.test(t)) cls = 'long';
    else if (isBatch && t && t.length <= 16 && !/\s/.test(t)) cls = 'keep';
    return `<td${cls ? ` class="${cls}"` : ''}>${escapeHtml(t)}</td>`;
  }

  // v221: the section bars of the printed and emailed document. A business
  // that has chosen a brand colour gets every bar in it, with the ink that
  // reads on it (Brand.inkOn: dark on a light colour, white on a dark one).
  // One that has not keeps each section's own colour from the schema, with
  // white text, exactly as before. Returns a function of the schema colour.
  function sectionHeadStyle() {
    const brand = window.Org && window.Org.brand ? window.Org.brand() : null;
    const B = window.Brand;
    const colour = brand && brand.chosen && B ? B.normalise(brand.colour) : '';
    if (!colour) return (schemaColour) => `background:${schemaColour}`;
    const ink = B.normalise(brand.ink) || B.inkOn(colour);
    return () => `background:${colour};color:${ink}`;
  }

  // Builds the report's HTML body content (no <html>/<head> wrapper) — the
  // single source of truth for both the print-preview export and the
  // PDF-for-email generation below, so they can never drift apart.
  // trackedUrls, if provided, collects any object URLs created for photos so
  // the caller can revoke them once done (the print-window path doesn't
  // bother, since closing that tab/window naturally releases them; the PDF
  // path does, since it runs in the current page's lifetime).
  // missing (v222), if provided, collects every photo the document would
  // print but this device does not hold (no picture yet): what the send
  // checks before a report goes out (photosLeftOut below).
  // v226 (bug hunt OWN-7): the business a document goes out under. A report
  // signed from v226 keeps the name, logo and colour it was signed with
  // (report.js stamps sections.issuedBy at sign-off), so renaming the
  // business or changing its colour later does not change a reprint. A
  // report signed before v226 has no stamp and shows today's, as it always
  // did. { name, logo, vars } with vars the colour as CSS variables.
  function issuedBy(report) {
    const O = window.Org;
    const live = {
      name: (O && typeof O.businessName === 'function' && O.businessName()) || '',
      logo: (O && typeof O.logo === 'function' && O.logo()) || '',
      vars: (O && typeof O.brandVars === 'function' && O.brandVars()) || '',
    };
    const stamp = report && report.finalizedAt && report.sections && report.sections.issuedBy;
    if (!stamp || typeof stamp !== 'object') return live;
    return {
      name: typeof stamp.name === 'string' && stamp.name ? stamp.name : live.name,
      logo: typeof stamp.logo === 'string' ? stamp.logo : live.logo,
      vars: window.Brand && typeof window.Brand.cssVars === 'function' ? window.Brand.cssVars(stamp.colour || undefined) : live.vars,
    };
  }

  function buildReportBodyHtml(job, report, trackedUrls, missing) {
    const isPestTreatment = job && job.jobType === 'pest_treatment';
    // v153: a regular inspection is written to AS 3660.2; a pre-purchase one
    // to AS 4349.3, with 3660.2's methods (ReportSchemaUtils.inspectionStandard).
    const U = window.ReportSchemaUtils;
    const std = !isPestTreatment && U && U.inspectionStandard ? U.inspectionStandard(report) : null;
    const standardLine = isPestTreatment
      ? 'Chemical Application Record'
      : (std ? std.coverLine : 'In Accordance with AS 3660.2-2017');
    // The business's own logo above its name (v166). For a subcontractor this
    // is the host's: the report goes out under the business the client hired.
    // v226 (OWN-7): a signed report shows the name, logo and colour it was
    // signed under (issuedBy), not today's.
    const issued = issuedBy(report);
    const logo = issued.logo ? HtmlSafe.imageSrc(issued.logo) : '';
    // The brand colour (v196) rides on this wrapper as CSS variables, so the
    // same style sheet draws every business in its own colour. Closed at the
    // end of this function.
    const brandVars = issued.vars;
    const head = sectionHeadStyle();
    let html =`<div class="report-body" style="${brandVars}">${logo ? `<img class="brand-logo" src="${logo}" alt="">` : ''}<div class="brand">${escapeHtml(issued.name || "")}</div>
      <h1>${escapeHtml(reportTitleFor(job && job.jobType, report))}</h1>
      <p>${standardLine}<br>${escapeHtml(job ? job.address : '')}</p>`;

    // Same running number as the on-screen list: a printed report must not
    // number its sections 1-8 then 11 because two were never needed.
    let printNumber = 0;
    const predates = predatesFor(report);
    for (const section of visibleSchema(schemaFor(job && job.jobType, report), report)) {
      const values = report.sections[section.id] || {};
      // A whole section newer than the signature, with nothing in it.
      if (predates(section) && !Object.keys(values).some((k) => !isBlank(values[k]))) continue;
      printNumber++;
      html += `<div class="section"><div class="section-head" style="${head(section.color)}"><h2>${printNumber}. ${escapeHtml(section.title)}</h2></div>`;

      if (section.id === 'summary') {
        html += isPestTreatment
          ? `<p>See Pest Identification, Treatment Details, Chemicals / Products Used and Recommendations & Follow-Up sections for full detail.</p>`
          : `<p>See Findings & Observations, Areas We Were Unable to Inspect and Conducive Conditions sections for full detail.</p>`;
        html += limitationsHtml(job, report);
      } else if (section.id === 'terms') {
        // v218 (B16): the client's copy, without Scope's note to the business.
        html += clientTermsFor(report, job);
      } else if (section.fixed) {
        for (const field of section.fields) {
          let val = values[field.id] !== undefined ? values[field.id] : field.default;
          // The inspection type follows the Standard unless one was stored.
          if (field.id === 'inspectionType' && std) val = inspectionTypeLine(report, values[field.id], std);
          if (!val) continue;
          html += `<div class="field"><div class="field-label">${escapeHtml(field.label)}</div><div class="field-value">${escapeHtml(val)}</div></div>`;
        }
      } else {
        for (const field of section.fields) {
          if (!isFieldVisible(field, values)) continue;
          // v207 (Formitize comparison): office-only notes stay off the
          // client's copy. "Internal notes (not shown to the client)" was
          // printing on the PDF under that very label.
          if (field.internal) continue;
          const val = values[field.id];
          if (field.type === 'sketchData') continue; // marker data, not printable
          if (predates(field) && isBlank(val)) continue; // never asked on this report
          if (field.type === 'photos') {
            const photos = Array.isArray(val) ? val : [];
            // A client-facing label where the editor's is an instruction to
            // the technician ("this becomes the report cover").
            const label = field.printLabel || field.label;
            if (!photos.length) {
              // A mandatory photo that could not be taken: say so, and why.
              const utils = window.ReportSchemaUtils;
              const why = utils && utils.photoRequiredNow && utils.photoRequiredNow(field, values) ? utils.noPhotoReason(field, values) : '';
              if (why) html += `<div class="field"><div class="field-label">${escapeHtml(label)}</div><div class="field-value">No photograph was taken: ${escapeHtml(why)}</div></div>`;
              continue;
            }
            // v221: only photos this device holds. One synced from another
            // device whose picture has not come down yet has no blob, and
            // URL.createObjectURL(undefined) threw, so no PDF could be made.
            // With none to show, nothing prints: no label over an empty gap.
            const usable = photos.filter((p) => p && p.blob);
            if (Array.isArray(missing)) missing.push(...photos.filter((p) => p && typeof p === 'object' && !p.blob));
            if (!usable.length) continue;
            html += `<div class="field"><div class="field-label">${escapeHtml(label)}</div><div class="photos">`;
            for (const p of usable) {
              const url = URL.createObjectURL(p.blob);
              if (trackedUrls) trackedUrls.push(url); else trackUrl(url);
              html += `<img src="${url}">`;
            }
            html += `</div></div>`;
          } else if (field.type === 'signature') {
            if (!val) continue;
            html += `<div class="field"><div class="field-label">${escapeHtml(field.label)}</div><img class="sig" src="${HtmlSafe.imageSrc(val)}"></div>`;
          } else if (field.type === 'sketch') {
            if (!val) continue;
            html += `<div class="field sketch-page"><div class="field-label">${escapeHtml(field.label)}</div><img class="sketch-img" src="${HtmlSafe.imageSrc(val)}"></div>`;
          } else if (field.type === 'planMarkup') {
            // v243 (plan-markup.js): the marked-up copy of the builder's
            // plan on a page of its own, with who marked it up and when (the
            // note about the scale is on the picture; the barrier's total is
            // said again under it). The plan as added is not printed.
            const pr = window.PlanMarkup && window.PlanMarkup.forPrint ? window.PlanMarkup.forPrint(values, field) : null;
            if (!pr) continue;
            if (!pr.entry.blob) { if (Array.isArray(missing)) missing.push(pr.entry); continue; }
            const url = URL.createObjectURL(pr.entry.blob);
            if (trackedUrls) trackedUrls.push(url); else trackUrl(url);
            html += `<div class="field sketch-page plan-print"><div class="field-label">${escapeHtml(pr.caption)}</div><img class="sketch-img plan-print-img" src="${url}">${pr.note ? `<div class="plan-print-note">${escapeHtml(pr.note)}</div>` : ''}</div>`;
          } else if (field.type === 'productList') {
            const products = val || [];
            if (!products.length) continue;
            // A real pesticide-use table, not a stack of cards: this is the
            // part a regulator or an insurer reads, and it should look like a
            // record rather than a form dump.
            html += `<div class="field"><div class="field-label">${escapeHtml(field.label)}</div>`;
            // v207 (Formitize comparison, group C): a proposal is the product
            // and a note, with nothing applied yet. Figures a report started
            // before this still holds go in the note column, so nothing that
            // was written disappears from it.
            if (field.proposed) {
              html += `<table class="product-pdf-table"><thead><tr>`
                + `<th>Product</th><th>Active constituent</th><th>Note</th>`
                + `</tr></thead><tbody>`;
              // v207 review (group C): each older figure says what it is, and
              // the dilution rate and batch number are kept as well.
              const labelled = (label, v) => { const t = String(v || '').trim(); return t ? `${label} ${t}` : ''; };
              for (const p of products) {
                const areas = Array.isArray(p.areaApplied) ? p.areaApplied.join(', ') : (p.areaApplied || '');
                const note = [String(p.note || '').trim(), labelled('Areas:', areas), labelled('Concentrate', p.concentrateUsed),
                  labelled('Dilution rate', p.dilutionRate), labelled('Total mix', p.totalMixApplied), labelled('Batch', p.batchNumber)]
                  .filter(Boolean).join('; ');
                html += `<tr>`
                  + productCell(p.productName || '')
                  + productCell(p.activeConstituent || '')
                  + productCell(note)
                  + `</tr>`;
              }
              html += `</tbody></table></div>`;
              continue;
            }
            // v221: the dilution rate, which v220 fills in from the label
            // (pest-products.js), between the concentrate and the total.
            html += `<table class="product-pdf-table"><thead><tr>`
              + `<th>Product</th><th>Active constituent</th><th>Applied to</th>`
              + `<th>Concentrate</th><th>Dilution rate</th><th>Total applied</th><th>Batch</th>`
              + `</tr></thead><tbody>`;
            for (const p of products) {
              const areas = Array.isArray(p.areaApplied) ? p.areaApplied.join(', ') : (p.areaApplied || '');
              html += `<tr>`
                + productCell(p.productName || '')
                + productCell(p.activeConstituent || '')
                + productCell(areas)
                + productCell(p.concentrateUsed || '—')
                + productCell(String(p.dilutionRate || '').trim() || '—')
                + productCell(p.totalMixApplied || '')
                + productCell(p.batchNumber || '', true)
                + `</tr>`;
            }
            html += `</tbody></table></div>`;
          } else if (field.type === 'priceOptions') {
            // v214 (plan-options.js): the plan's options as a table, with
            // the recommended and agreed totals. Nothing to print, nothing.
            const table = window.PlanOptions ? window.PlanOptions.printHtml(field, val) : '';
            if (!table) continue;
            html += `<div class="field"><div class="field-label">${escapeHtml(field.label)}</div>${table}</div>`;
          } else if (field.type === 'multiselect' && field.printAsList) {
            // v214: a tick list of sentences (what the owner needs to do,
            // what we will do) reads as a list, not one line run together.
            const items = Array.isArray(val) ? val.filter((x) => typeof x === 'string' && x.trim()) : [];
            if (!items.length) continue;
            html += `<div class="field"><div class="field-label">${escapeHtml(field.label)}</div><ul class="print-list">${items.map((x) => `<li>${escapeHtml(x)}</li>`).join('')}</ul></div>`;
          } else if (field.type === 'fillPointList' || field.type === 'baitStationCounts') {
            // v212 (system-records.js): the fill point table and the bait
            // station counts, as tables with their totals. Nothing to print,
            // nothing printed.
            const table = window.SystemRecords ? window.SystemRecords.printHtml(field, val) : '';
            if (!table) continue;
            html += `<div class="field"><div class="field-label">${escapeHtml(field.label)}</div>${table}</div>`;
          } else if (field.type === 'stationList') {
            const stations = val || [];
            if (!stations.length) continue;
            // The first choice of the field's list is the clean result
            // ('No activity', or 'Untouched' for rodent stations).
            const clear = (field.statusOptions && field.statusOptions[0]) || 'No activity';
            // v207 review (Formitize comparison, group C): only a station
            // with something marked was inspected. One that could not be
            // reached is counted on its own, and one with nothing marked
            // (an older report, or a draft) prints as "Not recorded" and is
            // never part of an "all clear".
            const marked = (s) => !!String(s.status || '').trim();
            const unreached = (s) => s.status === 'Inaccessible';
            const notRecorded = stations.filter((s) => !marked(s)).length;
            const inaccessible = stations.filter(unreached).length;
            const inspected = stations.length - notRecorded - inaccessible;
            const notable = stations.filter((s) => marked(s) && !unreached(s) && s.status !== clear).length;
            const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
            let tally = inspected
              ? `${plural(inspected, 'station', 'stations')} inspected${notable ? `, ${notable} requiring attention` : ', all clear'}.`
              : 'No stations inspected.';
            if (inaccessible) tally += ` ${plural(inaccessible, 'station', 'stations')} could not be reached.`;
            if (notRecorded) tally += ` ${plural(notRecorded, 'station', 'stations')} not recorded.`;
            // v207 (Formitize comparison, group C): where each station is,
            // when any of them says. A register with no places keeps its
            // four columns.
            const withPlace = stations.some((s) => String(s.location || '').trim());
            // v212: each station's kind, when the register started from a
            // certificate says. A register without kinds keeps its columns.
            const withKind = stations.some((s) => String(s.stationType || '').trim());
            html += `<div class="field"><div class="field-label">${escapeHtml(field.label)}</div>`;
            html += `<div class="field-value">${escapeHtml(tally)}</div>`;
            html += `<table class="product-pdf-table"><thead><tr>`
              + `<th>Station</th>${withKind ? '<th>Kind</th>' : ''}${withPlace ? '<th>Where</th>' : ''}<th>Found</th><th>Action taken</th><th>Notes</th>`
              + `</tr></thead><tbody>`;
            for (const s of stations) {
              html += `<tr>`
                + `<td>${escapeHtml(s.stationNumber || '')}</td>`
                + (withKind ? `<td>${escapeHtml(s.stationType || '')}</td>` : '')
                + (withPlace ? `<td>${escapeHtml(s.location || '')}</td>` : '')
                + `<td>${escapeHtml(marked(s) ? s.status : 'Not recorded')}</td>`
                + `<td>${escapeHtml(s.action || '')}</td>`
                + `<td>${escapeHtml(s.note || '')}</td>`
                + `</tr>`;
            }
            html += `</tbody></table></div>`;
          } else {
            let shown = val;
            // A fixed line nobody stored (v153): its wording, and for the
            // inspection type the wording of the Standard the report is to.
            if (field.id === 'inspectionType' && std) shown = inspectionTypeLine(report, shown, std);
            else if (field.type === 'static' && !field.orgField && (shown === undefined || shown === null || shown === '')) {
              shown = field.default;
            }
            // v215: the plan's quoted amount when the client said No to every
            // option reads in words, not as a dash. v215 review: as the
            // warranty page shows it (quoteBoxFor), so an amount v214 stored
            // on a plan not signed yet is not printed either; a plan signed
            // before v215 prints the amount it was signed with.
            const PO = window.PlanOptions;
            if (field.quoteFromOptions && PO && typeof PO.quoteBoxFor === 'function'
              && PO.quoteBoxFor(report, shown).mode === 'declined') shown = PO.NOTHING_QUOTED;
            html += `<div class="field"><div class="field-label">${escapeHtml(field.label)}</div><div class="field-value">${escapeHtml(fmtVal(shown))}</div></div>`;
          }
        }
      }
      // v183: beside the signature, how the report was made, when software helped.
      if (section.id === 'inspector' && window.ReportAssurance) {
        const ai = window.ReportAssurance.aiDisclosure(report);
        if (ai) html += `<p class="ai-note">${escapeHtml(ai)}</p>`;
      }
      // v231: the Standard check's line, only as it was kept when the report
      // was signed with nothing missing (standard-check.js). Styled inline,
      // so a report signed before v231 prints byte for byte as it did.
      if (section.id === 'inspector') {
        const sc = report && report.finalizedAt && report.sections && report.sections.standardCheck;
        const checked = sc && sc.complete === true && typeof sc.line === 'string' ? sc.line.trim() : '';
        if (checked) html += `<p class="std-checked" style="font-size:11px;color:#444;margin-top:8px;">${escapeHtml(checked)}</p>`;
      }
      html += `</div>`;
      // v146: straight after what could NOT be inspected, what was.
      if (section.id === 'access' && !isPestTreatment) html += buildWalkHtml(job, report);
    }
    html += buildAmendmentsAppendixHtml(report, job);
    html += '</div>'; // closes .report-body (the brand wrapper opened at the top)
    return html;
  }

  // v183: what a visual inspection cannot see, then this job's blocked areas
  // (report-assurance.js). On every inspection report, near the top.
  function limitationsHtml(job, report) {
    const n = window.ReportAssurance && window.ReportAssurance.limitationsNotice(report, job);
    if (!n) return '';
    let h = `<div class="limits-box"><div class="limits-head">What this inspection could not see</div><p>${escapeHtml(n.general)}</p>`;
    if (n.areas.length) {
      h += `<p><strong>At this property, these were blocked or out of reach:</strong></p><ul>`;
      for (const a of n.areas) h += `<li>${escapeHtml(a)}</li>`;
      h += `</ul><p>Full details and how to get access are under Areas We Were Unable to Inspect.</p>`;
    } else {
      h += `<p>${escapeHtml(n.none)}</p>`;
    }
    return h + `</div>`;
  }

  // "What we inspected" (v146, agreed with Tal on 15 Nov 2026): the walk
  // (photo-walk.js) set out area by area, every spot with its result, so a
  // report with little to find still shows the work that was done. Built
  // only from what the technician recorded on the walk. Nothing here is
  // inferred: a spot nobody dealt with is listed as not recorded, never as
  // clear. Prints nothing for a report that had no walk.
  const WALK_METHODS = {
    outside: 'Visual inspection of accessible areas; sounding of accessible timbers.',
    subfloor: 'Visual inspection by torchlight; sounding of accessible timbers.',
    roof: 'Visual inspection by torchlight; sounding of accessible timbers.',
    inside: 'Visual inspection; sounding of skirtings, architraves and door frames; moisture meter readings to wet areas.',
  };
  const WALK_NOT_THERE = {
    subfloor: 'No subfloor: the building is on a concrete slab.',
    roof: 'No roof void.',
  };
  const WALK_BLOCKED = {
    subfloor: 'The subfloor could not be accessed at the time of inspection. See Areas We Were Unable to Inspect.',
    roof: 'The roof void could not be accessed at the time of inspection. See Areas We Were Unable to Inspect.',
  };

  function walkTime(ms) {
    try {
      return new Date(ms).toLocaleTimeString('en-AU', { timeZone: window.Org && window.Org.timeZone ? window.Org.timeZone() : 'Australia/Sydney', hour: 'numeric', minute: '2-digit' });
    } catch (e) { return ''; }
  }

  function buildWalkHtml(job, report) {
    const walk = report && report.sections ? report.sections.walkthrough : null;
    if (!walk || !window.PhotoWalk || !window.PhotoChecklists || !job || job.jobType !== 'termite') return '';
    // v229: the rows of the list this walk began on, so a report begun
    // before v229 prints exactly as it did (PhotoChecklists.walkSet).
    const items = window.PhotoChecklists.forJob(job, null, report.documentType, report).filter((i) => i.id !== 'frontElevation');
    if (!window.PhotoWalk.isGuided(items)) return '';
    const results = walk.results || {};
    const skipped = new Set(walk.skipped || []);
    const answers = walk.answers || {};
    if (!Object.keys(results).length && !skipped.size && !Object.keys(answers).length) return '';
    const kinds = (window.WalkRollup && window.WalkRollup.KINDS) || [];
    const kindLabel = (id) => { const k = kinds.find((x) => x.id === id); return k ? k.label.toLowerCase() : id; };
    // An item added to the walk after this report was signed, and so never
    // dealt with on it, is left out rather than printed as "Not recorded".
    const predates = predatesFor(report);
    // v207 (Formitize comparison): a spot that may not be at this property
    // (a water tank, bait stations) and was not ticked is left out too. It
    // was never checked, so it is not listed as if it had been.
    // v207 review: so is an OK "Rest are OK" gave to one that is not there
    // after all (vents on a slab, a slab edge on a timber floor). The floor
    // type is the report's, so a slab extension on a house with a subfloor
    // keeps its slab edge.
    const C = window.PhotoChecklists;
    const facts = { floorType: ((report.sections || {}).property || {}).floorType };
    const blankMaybe = (i) => !!C && !skipped.has(i.id)
      && ((!results[i.id] && !!(C.maybeAbsent && C.maybeAbsent(i, answers)))
        || !!(C.sweptAway && C.sweptAway(i, results[i.id], answers, facts)));
    const onThisWalk = (i) => !(predates(i) && !results[i.id] && !skipped.has(i.id)) && !blankMaybe(i);

    // An Issue (or a found notice) with no photograph says why (v151).
    function noPhotoText(r) { return r && r.noPhoto ? ' No photograph was taken: ' + r.noPhoto : ''; }

    function resultText(item) {
      const r = results[item.id];
      // An OK prints the item's standard sentence (photo-checklists.js OK_TEXT).
      if (r && r.r === 'ok') {
        // v229 fix (R1-1): Slab Edge & Garden Beds on a house with no slab
        // edge (the same test as walk-rollup.js onlyKindOnTimberFloor).
        const noSlab = !!item.okTextNoSlab && facts.floorType === 'Timber Floor'
          && (answers.subfloor === 'yes' || answers.subfloor === 'blocked');
        const okText = noSlab ? item.okTextNoSlab : item.okText;
        return (item.okLabel ? item.okLabel + '.' : (okText || 'Inspected. No issue seen.')) + noPhotoText(r);
      }
      if (r && r.r === 'issue') {
        const what = (r.kinds || []).map(kindLabel).join(', ');
        // A labelled answer (the meter box's "No notice") prints as it is; an
        // ordinary Issue prints its standard sentence (v156), then what kind
        // and the typed note.
        if (item.issueLabel) return item.issueLabel + (r.note ? '. ' + r.note : '.') + noPhotoText(r);
        // v229: a row with its own kinds (a merged row, the roof void's
        // insulation) prints the approved sentence of each kind picked, or
        // the row's sentence and what was picked.
        if (Array.isArray(item.issueKinds)) {
          const picked = item.issueKinds.filter((k) => (r.kinds || []).includes(k.id));
          const said = picked.filter((k) => k.text).map((k) => k.text);
          const head2 = said.length ? said.join(' ') : (item.issueText || 'An issue was found.')
            + (picked.length ? ' Type: ' + picked.map((k) => k.label.toLowerCase()).join(', ') + '.' : '');
          return head2 + (r.note ? ' ' + r.note : '') + noPhotoText(r);
        }
        const head = item.issueText || 'An issue was found.';
        return head + (what ? ' Type: ' + what + '.' : '') + (r.note ? ' ' + r.note : '') + noPhotoText(r);
      }
      if (r && r.r === 'nophoto') return 'Inspected. No photograph could be taken: ' + r.note;
      if (skipped.has(item.id)) return 'Not present at this property.';
      return 'Not recorded.';
    }

    let html = `<div class="section"><div class="section-head" style="${sectionHeadStyle()('#0f766e')}"><h2>What We Inspected</h2></div>`;
    html += `<p>Each area of the property, with every item checked and what was seen. Issues are photographed; the photographs are in the sections that follow.</p>`;
    for (const area of window.PhotoWalk.AREAS) {
      const mine = items.filter((i) => i.area === area.id && !i.hidden && onThisWalk(i));
      if (!mine.length) continue;
      html += `<div class="field"><div class="field-label">${escapeHtml(area.title)}</div>`;
      const answer = answers[area.id];
      if (area.ask && answer === 'no') {
        html += `<div class="field-value">${escapeHtml(WALK_NOT_THERE[area.id] || 'Not present.')}</div></div>`;
        continue;
      }
      if (area.ask && answer === 'blocked') {
        html += `<div class="field-value">${escapeHtml(WALK_BLOCKED[area.id] || 'Could not be accessed.')}</div></div>`;
        continue;
      }
      const times = mine.map((i) => results[i.id] && results[i.id].at).filter(Boolean);
      const when = times.length ? walkTime(Math.max(...times)) : '';
      html += `<div class="field-value">${escapeHtml(WALK_METHODS[area.id] || '')}${when ? ' Completed at ' + escapeHtml(when) + '.' : ''}</div>`;
      html += `<table class="product-pdf-table"><thead><tr><th>Item</th><th>Result</th></tr></thead><tbody>`;
      for (const item of mine) {
        html += `<tr><td>${escapeHtml(item.label)}</td><td>${escapeHtml(resultText(item))}</td></tr>`;
      }
      html += `</tbody></table></div>`;
    }
    html += `</div>`;
    return html;
  }

  // A report that was corrected after sign-off and reissued should say so on
  // its face. If the first copy a client received said one thing and the copy
  // produced later says another, the difference belongs in the document — not
  // only in an audit log the client never sees.
  //
  // Only post-finalization amendments appear. Ordinary edits made while the
  // report was still being written are working notes, not amendments, and
  // printing them would bury the ones that matter.
  // v207: a change to an office-only field (`internal`) is not listed: the
  // appendix would print the note's old and new wording. `job` is optional;
  // without it the schema is found from the report's own document type.
  function isInternalField(job, report, sectionId, fieldId) {
    if (!schemaFor) return false;
    const schemas = job ? [schemaFor(job.jobType, report)]
      : [schemaFor('termite', report), schemaFor('pest_treatment', report)];
    return schemas.some((schema) => {
      const section = (schema || []).find((s) => s.id === sectionId);
      const field = section && (section.fields || []).find((f) => f.id === fieldId);
      return !!(field && field.internal);
    });
  }

  function buildAmendmentsAppendixHtml(report, job) {
    const amendments = ((report && report.auditLog) || [])
      .filter((e) => e.afterFinalize && e.event === 'field-changed')
      .filter((e) => !isInternalField(job, report, e.sectionId, e.fieldId));
    if (!amendments.length) return '';

    const rows = amendments
      .slice()
      .sort((a, b) => a.at - b.at)
      .map((e) => `
        <tr>
          <td>${escapeHtml(fmtAuditTime(e.at))}</td>
          <td>${escapeHtml(e.sectionTitle || e.sectionId || '')}<br><strong>${escapeHtml(e.label || e.fieldId || '')}</strong></td>
          <td>${escapeHtml(e.from)} &rarr; ${escapeHtml(e.to)}</td>
          <td>${escapeHtml(e.reason || '')}</td>
          <td>${escapeHtml(e.userEmail || 'unknown')}</td>
        </tr>`)
      .join('');

    return `
      <div class="section amendments-page">
        <h2>Appendix — Amendments After Finalisation</h2>
        <p class="field-value">This report was finalised on ${escapeHtml(fmtAuditTime(report.finalizedAt))} and has been amended ${amendments.length} time${amendments.length === 1 ? '' : 's'} since. Each amendment is listed below with the reason recorded at the time.</p>
        <table class="amendments-table">
          <thead><tr><th>When</th><th>Field</th><th>Change</th><th>Reason</th><th>By</th></tr></thead>
          <tbody>${rows}</tbody>
        </table>
      </div>`;
  }

  // The client layout (report-client.js) takes over a document once it is
  // switched on for it. Until then, and for every document it does not set
  // out yet, this file prints it as it always has.
  const clientLayoutFor = (job, report) => !!(window.ReportClient && window.ReportClient.isLive && window.ReportClient.isLive(job, report));

  // v218 (B18): a subcontractor never prints or saves the client's copy. It
  // carries the business's name, logo and terms, and it is the business's to
  // check and send. Hidden on screen (styles.css), refused here and in
  // report-client.js for any other way in.
  const subcontractorSignedIn = () => !!(window.Subcontractor && window.Subcontractor.isSub && window.Subcontractor.isSub());
  function subRefusal() {
    const host = (window.Subcontractor && window.Subcontractor.hostName && window.Subcontractor.hostName()) || 'The business';
    return `${host} makes the client's PDF once they have checked your report.`;
  }

  function openPrintWindow(job, report) {
    if (subcontractorSignedIn()) { toast(subRefusal()); return; }
    if (clientLayoutFor(job, report)) return window.ReportClient.open(job, report);
    const printWin = window.open('', '_blank');
    if (!printWin) { toast('Allow pop-ups to export the PDF'); return; }

    const html = `<!DOCTYPE html><html><head><meta charset="utf-8"><title>${escapeHtml(reportTitleFor(job && job.jobType, report))}</title>
      <style>${REPORT_PDF_STYLE}</style></head><body>
      <p><button type="button" class="no-print" data-print>Print / Save as PDF</button></p>
      ${buildReportBodyHtml(job, report)}
      </body></html>`;

    printWin.document.write(html);
    printWin.document.close();
    // Wired from here (v188): the window inherits the app's CSP, which
    // refuses an onclick="" attribute, so the button did nothing.
    window.Common.wirePrint(printWin);
  }

  // Renders the report and rasterizes it into a real PDF Blob via
  // html2pdf.js (loaded in index.html) — needed for emailing, since a
  // print-preview window requires the user's own "Save as PDF" interaction
  // and produces no Blob we could ever attach to anything programmatically.
  //
  // html2canvas (which html2pdf uses internally) captures based on the
  // element's actual on-screen position — an element parked at a large
  // negative offset to "hide" it isn't in real viewport space and captures
  // blank. So this renders as a genuine full-screen overlay instead (with a
  // "Generating…" backdrop, since it's only up for well under a second) —
  // the reliable pattern for this, not a cosmetic choice.
  //
  // v221: html2pdf copies the document into a box as wide as A4 inside the
  // margins (with v220's 10 pt margins, 575.28 pt = 767 px) and cuts off
  // anything wider. The document was drawn 800 px wide, so the right
  // edge of every line, bar and table was missing from every PDF a client
  // received ("in accordance" printed "in accorda"). It is drawn narrower
  // than that box now, as report-client.js does (PDF_WIDTH there).
  //
  // The margins (top, left, bottom, right, in points) are not round numbers
  // on purpose. html2pdf decides where each page ends twice: once to keep a
  // section whole (page-break-inside: avoid), at a page height it rounds
  // down, and once to cut the picture into pages, from the box's width as
  // html2canvas rounds it up. With 10 pt all round the two disagreed by 2 px
  // a page, so a section moved to the top of page 6 had its coloured bar
  // split, 10 px of it left at the foot of page 5. These leave a box just
  // under 766 px wide and a page 1095.24 px tall, where both come out at
  // 1095 px: no drift on any page. A test reads both from html2pdf.
  const PDF_MARGIN_PT = [10.23, 10.395, 10.23, 10.395];
  const PDF_WIDTH = 760;
  async function generateReportPdfBlob(job, report, opts) {
    if (subcontractorSignedIn()) throw new Error(subRefusal());
    if (clientLayoutFor(job, report)) return window.ReportClient.generatePdfBlob(job, report, opts);
    await window.Common.ensureHtml2pdf();
    const trackedUrls = [];
    const overlay = window.Common.pdfSheet(opts);
    const container = document.createElement('div');
    container.style.width = PDF_WIDTH + 'px';
    container.style.margin = '0 auto';
    const style = document.createElement('style');
    style.textContent = REPORT_PDF_STYLE;
    container.appendChild(style);
    const content = document.createElement('div');
    content.innerHTML = buildReportBodyHtml(job, report, trackedUrls);
    container.appendChild(content);
    overlay.appendChild(container);
    document.body.appendChild(overlay);

    try {
      // Every <img> (photos, signature, sketch) loaded and the layout settled
      // before rasterizing: html2canvas captures whatever is drawn at that
      // instant, so a still-loading image would come out blank.
      await window.Common.settled(container);

      // useCORS (v221): this html2canvas skips any picture it thinks is from
      // another site unless asked to fetch it the CORS way, and it counts a
      // blob: address (every photo) as another site. Every photo in this
      // document printed as an empty gap. report-client.js already asks.
      const blob = await window.html2pdf()
        .set({ margin: PDF_MARGIN_PT, filename: 'report.pdf', html2canvas: { scale: 2, useCORS: true }, jsPDF: { unit: 'pt', format: 'a4' } })
        .from(container)
        .outputPdf('blob');
      return blob;
    } finally {
      document.body.removeChild(overlay);
      trackedUrls.forEach((url) => URL.revokeObjectURL(url));
    }
  }

  // v222: the photos the client's PDF of this report would show but this
  // device does not hold yet, whichever layout it is made in. Built the same
  // way as the PDF, so a photo in a hidden question or one the layout does not
  // print is never counted. Nothing is drawn.
  function photosLeftOut(job, report) {
    const missing = [];
    const urls = [];
    try {
      if (clientLayoutFor(job, report)) window.ReportClient.buildHtml(job, report, { trackedUrls: urls, missing });
      else buildReportBodyHtml(job, report, urls, missing);
    } finally {
      urls.forEach((url) => URL.revokeObjectURL(url));
    }
    return missing;
  }

  window.ReportPrint = {
    init,
    issuedBy,
    photosLeftOut,
    buildBodyHtml: (job, report, trackedUrls) => buildReportBodyHtml(job, report, trackedUrls),
    buildWalkHtml,
    buildAmendmentsAppendixHtml,
    openPrintWindow,
    generatePdfBlob: generateReportPdfBlob,
    subRefusal,
    STYLE: REPORT_PDF_STYLE,
    FIXED_TERMS_HTML,
    PHOTO_CONSENT_TEXT,
    limitationsHtml,
    FIXED_TERMS_HTML_PEST,
    termsHtmlFor,
    builtinTermsHtml,
    termsFor,
    // v218 (B16)
    clientTermsFor,
    withoutBusinessNotes,
  };
})();
