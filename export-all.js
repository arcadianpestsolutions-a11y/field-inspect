// ---------------------------------------------------------------------------
// Export everything, with the photos (v253, audit DATA-8). window.ExportAll
//
// WHY       "Export All Data" (backup.js) is the records only. A business that
//           leaves, or wants its own copy, also needs the photos, the voice
//           notes and the signed copies: until now one records pack per job.
// WHAT      Zip files, saved one at a time, each up to about 300 MB so a phone
//           can hold one:
//             scope-records.json          what Export All Data saves
//             jobs/<client> <id>/signed copies/...pdf
//             jobs/<client> <id>/photos/... and voice-notes/...
//             jobs/<client> <id>/client copy.pdf   (signed, no kept copy)
//             contents.txt                what is here, and what is missing
// WHO       The owner (or admin) only, like Export All Data.
// RULES     Reads only: nothing on the device or in the cloud is changed, and
//           a photo that comes down is not kept. Whatever could not be had is
//           named in contents.txt and counted on the screen, never left out
//           without a word. Each part waits for the person's own tap to save,
//           so an iPhone can open its share sheet.
// ---------------------------------------------------------------------------
(() => {
  'use strict';

  if (window.ExportAll) return;

  const PART_BYTES = 300 * 1024 * 1024;
  const AT_ONCE = 4;
  const WAIT_MS = 60000;

  class Stopped extends Error {}

  const isBlob = (b) => !!b && typeof b === 'object' && typeof b.size === 'number' && typeof b.arrayBuffer === 'function';
  const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

  function mayExport() {
    if (window.IS_DEMO) return true;
    const S = window.Sync;
    return !S || typeof S.isAdmin !== 'function' || !!S.isAdmin();
  }

  // What a test replaces.
  const io = {
    records: () => window.Backup.everyRecord(),
    download: (path) => (window.Media && window.Media.downloadBlob ? window.Media.downloadBlob(path) : null),
    signedCopies: (jobId, report) => (window.KeptCopies ? window.KeptCopies.forPack(jobId, report) : []),
    deliver: (file) => window.RecordsPack._io.deliver(file),
  };

  function inTime(promise) {
    let timer = null;
    return Promise.race([
      Promise.resolve(promise).catch(() => null),
      new Promise((resolve) => { timer = setTimeout(() => resolve(null), WAIT_MS); }),
    ]).finally(() => clearTimeout(timer));
  }

  // Tried twice: one dropped download should not cost the photo.
  async function fetchFile(path) {
    if (!path || (typeof navigator !== 'undefined' && navigator.onLine === false)) return null;
    for (let i = 0; i < 2; i += 1) {
      const b = await inTime(Promise.resolve().then(() => io.download(path)));
      if (isBlob(b) && b.size) return b;
    }
    return null;
  }

  // Builds the parts. `save(file, n, last)` is awaited for each one before the
  // next is begun. Resolves { parts, files, missing }.
  async function run(opts) {
    const o = opts || {};
    const step = o.step || (() => {});
    const limit = o.partBytes || PART_BYTES;
    const check = () => { if (o.stopped && o.stopped()) throw new Stopped(); };
    if (!mayExport()) throw new Error('Only the owner can export everything.');
    const RP = window.RecordsPack;
    if (!window.ZipWriter || !RP) throw new Error('The zip maker did not load. Close Scope and open it again.');

    step('Reading your records…');
    const data = await io.records();
    const day = window.Backup.localDate(new Date());
    const missing = [];
    let files = 0;
    let part = 1;
    let zip = window.ZipWriter.create();
    let size = 0;
    let lines = [];

    const add = async (name, blob, date) => {
      await zip.add(name, blob, date ? { date } : undefined);
      size += isBlob(blob) ? blob.size : String(blob).length;
      files += 1;
      lines.push(name);
    };
    const flush = async (last) => {
      const text = [
        `Scope export, ${day}, part ${part}${last ? ' (the last)' : ''}`,
        '',
        'scope-records.json (in part 1) holds every record. Scope can read it back: Saved reports, Restore from a backup file.',
        '',
        'In this part:', ...lines.map((l) => `  ${l}`),
        ...(last ? ['', missing.length ? `Not included (${missing.length}):` : 'Nothing was missing.', ...missing.map((m) => `  ${m}`)] : []),
        '',
      ].join('\r\n');
      await zip.add('contents.txt', text);
      const blob = zip.finish({ first: ['contents.txt'] });
      check();
      await o.save(new File([blob], `scope-export-${day}-part-${part}.zip`, { type: 'application/zip' }), part, last);
      part += 1;
      zip = window.ZipWriter.create();
      size = 0;
      lines = [];
    };

    await add('scope-records.json', JSON.stringify(data, null, 2));
    if (data.orders === null) missing.push('The orders agents sent you: they could not be read. Export again signed in, with signal.');

    const jobs = new Map((data.jobs || []).map((j) => [j.id, j]));
    const ids = Array.from(new Set([...jobs.keys(), ...(data.reports || []).map((r) => r.jobId)]));
    for (let i = 0; i < ids.length; i += 1) {
      check();
      const id = ids[i];
      step(`Job ${i + 1} of ${ids.length}${missing.length ? `. ${plural(missing.length, 'file', 'files')} missing so far` : ''}`, i / ids.length);
      const report = await window.DB.getReport(id).catch(() => null);
      const job = jobs.get(id) || { id, name: '' };
      const folder = `jobs/${RP.safeName(job.name || job.address, 40, 'Job')} ${RP.safeName(id, 40, 'job')}`;
      const who = job.name || job.address || id;

      const copies = report && report.finalizedAt ? await io.signedCopies(id, report) : [];
      let n = 0;
      for (const c of copies) {
        n += 1;
        if (c.blob) await add(`${folder}/signed copies/${String(n).padStart(2, '0')} ${RP.safeName(window.KeptCopies.label(c.entry), 80, 'Signed copy')}.pdf`, c.blob);
        else missing.push(`${who}: ${c.why || 'a signed copy could not be read.'}`);
      }
      // Signed before copies were kept (v234): the one on the client's link.
      if (report && report.finalizedAt && !copies.length) {
        const pdf = await fetchFile(`${id}/report/report.pdf`);
        if (pdf) await add(`${folder}/client copy.pdf`, pdf);
        else missing.push(`${who}: no PDF is kept of this signed report. Its answers are in scope-records.json; open the report in Scope to save its PDF.`);
      }

      const captures = await window.DB.getCaptures(id).catch(() => []);
      const items = RP.photoItems(job, report, captures).filter((it) => it.name);
      for (let k = 0; k < items.length; k += AT_ONCE) {
        check();
        const lot = items.slice(k, k + AT_ONCE);
        const blobs = await Promise.all(lot.map((it) => (isBlob(it.blob) && it.blob.size ? it.blob : fetchFile(it.path))));
        for (let m = 0; m < lot.length; m += 1) {
          if (blobs[m]) await add(`${folder}/${lot[m].name}`, blobs[m], lot[m].at);
          else missing.push(`${who}: ${lot[m].where} could not be downloaded.`);
        }
        if (size >= limit) await flush(false);
      }
      if (size >= limit) await flush(false);
    }

    // v261: and the photos in the safety statements, which belong to no job.
    for (const st of await window.DB.getAllSwms().catch(() => [])) {
      check();
      const who = st.siteAddress || st.title || 'Safety statement';
      const folder = `safety statements/${RP.safeName(who, 40, 'Statement')} ${RP.safeName(st.id, 40, 'statement')}`;
      let n = 0;
      for (const values of Object.values(st.sections || {})) {
        for (const list of Object.values(values || {})) {
          if (!Array.isArray(list)) continue;
          for (const p of list) {
            if (!p || typeof p !== 'object' || !p.id) continue;
            n += 1;
            const blob = isBlob(p.blob) && p.blob.size ? p.blob : await fetchFile(p.path);
            const ext = blob && /png/.test(blob.type) ? 'png' : blob && /webp/.test(blob.type) ? 'webp' : 'jpg';
            if (blob) await add(`${folder}/photo ${String(n).padStart(2, '0')}.${ext}`, blob);
            else missing.push(`Safety statement, ${who}: photo ${n} could not be downloaded.`);
          }
        }
      }
      if (size >= limit) await flush(false);
    }
    await flush(true);
    return { parts: part - 1, files, missing };
  }

  // ---------- The button on the Archive screen ----------
  const LABEL = 'Export everything, with photos';
  const HINT = 'Your records, every photo and voice note, and the signed copies, as zip files you save one at a time. Use Wi-Fi and keep Scope open: a big business can take a while.';
  let running = false;

  function mount() {
    const exportBtn = document.getElementById('export-data-btn');
    if (!exportBtn || document.getElementById('export-all-btn')) return;
    const make = (tag, cls, text) => { const n = document.createElement(tag); n.className = cls; if (text) n.textContent = text; return n; };
    const btn = make('button', 'btn btn-outline full', LABEL);
    btn.type = 'button';
    btn.id = 'export-all-btn';
    const line = make('p', 'empty-hint', HINT);
    line.id = 'export-all-status';
    line.setAttribute('role', 'status');
    const saveBtn = make('button', 'btn btn-primary full hidden');
    saveBtn.type = 'button';
    saveBtn.id = 'export-all-save';
    const hint = exportBtn.nextElementSibling && exportBtn.nextElementSibling.classList.contains('empty-hint') ? exportBtn.nextElementSibling : exportBtn;
    hint.after(btn, line, saveBtn);

    let stop = false;
    let wake = null; // ends the wait for a tap on Save
    // Resolves once the part is saved; closing the share sheet leaves the button.
    const waitForSave = (file, n, last) => new Promise((resolve, reject) => {
      const size = window.RecordsPack.fmtSize(file.size);
      line.textContent = `Part ${n}${last ? ' (the last)' : ''} is ready, ${size}. Save it${last ? '' : ' and the next part will be made'}.`;
      saveBtn.textContent = `Save part ${n} (${size})`;
      saveBtn.classList.remove('hidden');
      const done = (fn, v) => { saveBtn.classList.add('hidden'); saveBtn.onclick = null; wake = null; fn(v); };
      wake = () => done(reject, new Stopped());
      saveBtn.onclick = async () => {
        saveBtn.disabled = true;
        let how = 'cancelled';
        try { how = await io.deliver(file); } catch (e) { if (window.ErrorLog) window.ErrorLog.note(e, 'export everything: save'); }
        saveBtn.disabled = false;
        if (!wake) return;
        if (how === 'cancelled') { line.textContent = `Part ${n} was not saved. Tap Save to try again.`; return; }
        done(resolve);
      };
    });

    btn.addEventListener('click', async () => {
      if (running) { stop = true; if (wake) wake(); return; }
      running = true;
      stop = false;
      btn.textContent = 'Stop the export';
      try {
        const r = await run({ stopped: () => stop, save: waitForSave, step: (t) => { line.textContent = t; } });
        line.textContent = `Done: ${plural(r.files, 'file', 'files')} in ${plural(r.parts, 'part', 'parts')}. ${r.missing.length
          ? `${plural(r.missing.length, 'thing', 'things')} could not be included: contents.txt in the last part says which.`
          : 'Nothing was missing.'}`;
      } catch (e) {
        if (e instanceof Stopped) line.textContent = 'Stopped. Any part you saved is good, but it is not the whole export.';
        else {
          if (window.ErrorLog) window.ErrorLog.note(e, 'export everything');
          line.textContent = `The export stopped: ${(e && e.message) || 'something went wrong'}. Try again.`;
        }
      } finally {
        running = false;
        wake = null;
        saveBtn.classList.add('hidden');
        btn.textContent = LABEL;
      }
    });

    const follow = () => {
      const off = exportBtn.classList.contains('hidden');
      btn.classList.toggle('hidden', off);
      line.classList.toggle('hidden', off);
      if (off && running) { stop = true; if (wake) wake(); }
    };
    follow();
    new MutationObserver(follow).observe(exportBtn, { attributes: true, attributeFilter: ['class'] });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mount);
  else mount();

  window.ExportAll = { run, mount, mayExport, Stopped, PART_BYTES, _io: io };
})();
