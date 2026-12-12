'use client';
/** Migration 036: the HS code list (Dubai Customs "Tariff Report") — what is loaded, upload a newer one, check codes. */
import { useEffect, useState } from 'react';
import { api } from '@/components/api';
import { HsCheck, HsFind } from '@/components/HsCheck';
import { CountryPicker } from '@/components/PortPicker';
import { fmtDate } from '@/components/api';

export default function HsCodes() {
  const [info, setInfo] = useState<any>(undefined);
  const [file, setFile] = useState<{ name: string; data: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [codes, setCodes] = useState('');
  useEffect(() => { api('/api/hs-codes').then((r) => setInfo(r.info)).catch(() => setInfo(null)); }, []);
  const pick = (f: File | undefined) => {
    setMsg(null);
    if (!f) return setFile(null);
    if (!/\.xlsx$/i.test(f.name)) return setMsg({ ok: false, text: 'Choose the Tariff Report as an Excel file (.xlsx).' });
    if (f.size > 4 * 1024 * 1024) return setMsg({ ok: false, text: 'The file is bigger than 4 MB (the Tariff Report is about 1 MB).' });
    const r = new FileReader(); r.onload = () => setFile({ name: f.name, data: String(r.result) }); r.readAsDataURL(f);
  };
  const load = async () => {
    if (!file) return;
    setBusy(true); setMsg(null);
    try { const r = await api('/api/hs-codes', { body: { file: file.data, name: file.name } }); setInfo(r.info); setMsg({ ok: true, text: 'Loaded.' }); }
    catch (e: any) { setMsg({ ok: false, text: e.message }); }
    setBusy(false);
  };
  return (
    <div className="page" style={{ maxWidth: 900 }}>
      <div className="page-head"><h1>HS codes</h1></div>
      <p className="muted" style={{ marginTop: -6 }}>The UAE customs tariff. Every HS code on an enquiry is checked against this list:
        duty %, active or not, prohibited or restricted (and by which authority) — or "Not in our record".</p>
      <div className="panel">
        <h2 style={{ marginTop: 0 }}>Loaded list</h2>
        {info === undefined ? <div className="muted">Loading…</div> : !info ? <div className="msg warn">No list loaded yet. Upload the Tariff Report below.</div>
          : <dl className="kv">
            <dt>File</dt><dd>{info.file}</dd>
            <dt>As on</dt><dd>{info.as_of ?? '—'}</dd>
            <dt>HS codes</dt><dd>{info.codes.toLocaleString()} ({info.active.toLocaleString()} active)</dd>
            <dt>Prohibited / restricted lines</dt><dd>{info.controls == null ? 'Not in this file' : info.controls.toLocaleString()}</dd>
            <dt>Loaded</dt><dd>{new Date(info.loaded_at).toLocaleString()} by {info.loaded_by}</dd>
          </dl>}
      </div>
      <div className="panel">
        <h2 style={{ marginTop: 0 }}>Upload the Tariff Report</h2>
        <p className="small" style={{ marginTop: 0 }}>The Excel from Dubai Customs with the tabs "HSCode" (all codes) and "PR" (prohibited / restricted).
          Uploading a newer one updates the codes and replaces the prohibited / restricted list. Nothing is added twice.</p>
        <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
          <input type="file" accept=".xlsx" onChange={(e) => pick(e.target.files?.[0])} style={{ width: 'auto' }} />
          <button className="btn primary" disabled={!file || busy} onClick={load}>{busy ? 'Loading…' : 'Load'}</button>
        </div>
        {msg && <div className={`msg ${msg.ok ? 'ok' : 'err'}`}>{msg.text}</div>}
      </div>
      <Agreements />
      <div className="panel">
        <h2 style={{ marginTop: 0 }}>Check HS codes</h2>
        <label className="f"><span>HS codes (4 to 12 digits, separated by commas)</span>
          <input value={codes} onChange={(e) => setCodes(e.target.value)} placeholder="e.g. 6404, 6404.11.00, 8471300000" /></label>
        <HsCheck codes={codes} />
        <HsFind onPick={(c) => setCodes([...new Set([...String(codes ?? '').split(/[,;\s]+/).filter(Boolean), c])].join(', '))} />
      </div>
    </div>
  );
}

/**
 * 12 Dec: trade agreements (CEPA) — each agreement's tariff schedule (HS code, category, Year 1 … Year 10). Check the file first,
 * then load it; a newer file for the same agreement replaces its codes. Today's rate follows the "Year 1 rates apply from" date.
 */
function Agreements() {
  const [list, setList] = useState<any[] | null>(null);
  const [file, setFile] = useState<{ name: string; data: string } | null>(null);
  const [a, setA] = useState<any>({ name: '', partner_country: '', direction: 'into_uae', in_force: '', year1_from: '' });
  const [check, setCheck] = useState<any>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  useEffect(() => { api('/api/hs-codes/agreements').then((r) => setList(r.agreements)).catch(() => setList([])); }, []);
  const set = (k: string) => (e: any) => { setA({ ...a, [k]: e?.target ? e.target.value : e }); setCheck(null); };
  const pick = (f: File | undefined) => {
    setMsg(null); setCheck(null);
    if (!f) return setFile(null);
    if (!/\.xlsx$/i.test(f.name)) return setMsg({ ok: false, text: 'Choose the tariff schedule as an Excel file (.xlsx).' });
    if (f.size > 4 * 1024 * 1024) return setMsg({ ok: false, text: 'The file is bigger than 4 MB.' });
    const r = new FileReader(); r.onload = () => setFile({ name: f.name, data: String(r.result) }); r.readAsDataURL(f);
  };
  const send = async (preview: boolean) => {
    if (!file) return;
    setBusy(true); setMsg(null);
    try {
      const r = await api('/api/hs-codes/agreements', { body: { file: file.data, name: file.name, agreement: a, preview } });
      if (preview) setCheck(r);
      else { setList(r.agreements); setCheck(null); setFile(null); setMsg({ ok: true, text: `Loaded: ${r.codes.toLocaleString()} HS codes for ${a.name}.` }); }
    } catch (e: any) { setMsg({ ok: false, text: e.message }); }
    setBusy(false);
  };
  const edit = (x: any) => { setA({ name: x.name, partner_country: x.partner_country, direction: x.direction, in_force: x.in_force ?? '', year1_from: x.year1_from ?? '' }); setCheck(null); };
  return <div className="panel">
    <h2 style={{ marginTop: 0 }}>Trade agreements (CEPA)</h2>
    <p className="small" style={{ marginTop: 0 }}>The duty under a trade agreement, shown next to the normal duty in every HS check. On an enquiry, only the agreement with the
      origin country is shown. The goods need the agreement's certificate of origin.</p>
    {list === null ? <div className="muted">Loading…</div> : !list.length ? <p className="muted">No agreement loaded yet.</p>
      : <div style={{ overflowX: 'auto' }}><table className="t compact"><thead><tr><th>Agreement</th><th>Goods</th><th className="num">HS codes</th><th>In force</th><th>Year 1 rates from</th><th>Loaded</th><th /></tr></thead>
        <tbody>{list.map((x) => <tr key={x.id}><td><b>{x.name}</b></td>
          <td>{x.direction === 'from_uae' ? `UAE → ${x.partner_name ?? x.partner_country}` : `${x.partner_name ?? x.partner_country} → UAE`}</td>
          <td className="num">{x.codes.toLocaleString()}</td><td>{x.in_force ? fmtDate(x.in_force) : '—'}</td><td>{x.year1_from ? fmtDate(x.year1_from) : '—'}</td>
          <td className="small">{x.loaded_at ? `${fmtDate(x.loaded_at)} · ${x.loaded_by ?? ''}` : '—'}</td>
          <td><button className="btn small" onClick={() => edit(x)}>Load a newer file</button></td></tr>)}</tbody></table></div>}
    <h3 style={{ marginBottom: 6 }}>Load an agreement's tariff schedule</h3>
    <div className="grid g3">
      <label className="f"><span>Agreement name <em>*</em></span><input value={a.name} onChange={set('name')} placeholder="e.g. UAE–India CEPA" /></label>
      <label className="f"><span>Partner country <em>*</em></span><CountryPicker value={a.partner_country} onChange={set('partner_country')} /></label>
      <label className="f"><span>Goods</span><select value={a.direction} onChange={set('direction')}>
        <option value="into_uae">Into the UAE from the partner (UAE schedule)</option><option value="from_uae">From the UAE into the partner (partner's schedule)</option></select></label>
      <label className="f"><span>In force from</span><input type="date" value={a.in_force} onChange={set('in_force')} /></label>
      <label className="f"><span>Year 1 rates apply from <em>*</em></span><input type="date" value={a.year1_from} onChange={set('year1_from')} />
        <span className="muted small" style={{ fontWeight: 400 }}>Year 2 starts a year later, and so on. Check with your customs broker.</span></label>
    </div>
    <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', marginTop: 8 }}>
      <input type="file" accept=".xlsx" onChange={(e) => pick(e.target.files?.[0])} style={{ width: 'auto' }} />
      <button className="btn" disabled={!file || busy} onClick={() => send(true)}>{busy && !check ? 'Checking…' : 'Check the file'}</button>
      {check && <button className="btn primary" disabled={busy} onClick={() => send(false)}>{busy ? 'Loading…' : `Load ${check.codes.toLocaleString()} HS codes`}</button>}
    </div>
    {msg && <div className={`msg ${msg.ok ? 'ok' : 'err'}`}>{msg.text}</div>}
    {check && <div className="msg ok small" style={{ marginTop: 8 }}>
      <b>{check.codes.toLocaleString()} HS codes found</b> · {Object.entries(check.by_category).map(([k, n]: any) => `${k}: ${n.toLocaleString()}`).join(' · ')}
      <br />{check.fixed > 0 && <>{check.fixed.toLocaleString()} codes had lost their leading 0 in Excel — put back. </>}
      {check.years} year columns · <b>Year {check.year_today}</b> applies today · {check.in_our_list.toLocaleString()} of the codes are in our Dubai Customs list.
      {check.problems.length > 0 && <><br />Skipped: {check.problems.join('; ')}</>}
      <br />Nothing is saved until you press Load.
    </div>}
  </div>;
}
