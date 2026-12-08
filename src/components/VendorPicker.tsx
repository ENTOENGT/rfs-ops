'use client';
import { useEffect, useMemo, useState } from 'react';
import { api } from './api';
import { VENDOR_TYPES } from '@/lib/masters';

const MODE_NAME: Record<string, string> = { sea_fcl: 'FCL', sea_lcl: 'LCL', air: 'Air', road: 'Road', courier: 'Courier', other: 'Other' };
const typeName = (t: string) => VENDOR_TYPES.find((x) => x.value === t)?.label ?? t;

/**
 * 7 Dec (point 5): pick vendors / agents by country instead of scrolling the whole list. Choose a country (where the agent is
 * based or covers) and / or type a name; tick one or more. Each shows its contact, email, city and country, type and modes,
 * and ★ when it is a preferred agent. The ones already ticked stay listed on top.
 */
export function VendorPicker({ allowed, picked, onPick }: { allowed: string[]; picked: string[]; onPick: (ids: string[]) => void }) {
  const [dir, setDir] = useState<{ vendors: any[]; countries: { code: string; name: string }[] } | null>(null);
  const [country, setCountry] = useState('');
  const [search, setSearch] = useState('');
  const [err, setErr] = useState('');
  useEffect(() => { api('/api/vendors/directory').then(setDir).catch((e) => setErr(e.message)); }, []);
  const ok = useMemo(() => new Set(allowed), [allowed]);
  const all = (dir?.vendors ?? []).filter((v) => ok.has(v.id));
  const s = search.trim().toLowerCase();
  const shown = all.filter((v) => (!country || v.country_code === country || (v.covers ?? []).includes(country))
    && (!s || [v.name, v.contact_person, v.email, v.city].some((x) => String(x ?? '').toLowerCase().includes(s))));
  const looking = !!country || !!s;
  const chosen = all.filter((v) => picked.includes(v.id));
  const list = looking ? shown : chosen;
  const cname = (c: string | null) => dir?.countries.find((x) => x.code === c)?.name ?? c ?? '';
  const toggle = (id: string) => onPick(picked.includes(id) ? picked.filter((x) => x !== id) : [...picked, id]);
  if (err) return <div className="msg err small">{err}</div>;
  if (!dir) return <span className="muted small">Loading vendors…</span>;
  return <div className="vpick">
    <div className="vpick-bar">
      <select aria-label="Country" value={country} onChange={(e) => setCountry(e.target.value)}>
        <option value="">All countries</option>
        {dir.countries.map((c) => <option key={c.code} value={c.code}>{c.name}</option>)}</select>
      <input aria-label="Search vendor" placeholder="Search by name, contact or email" value={search} onChange={(e) => setSearch(e.target.value)} />
      {looking && shown.length > 1 && <button type="button" className="linkish small" onClick={() => onPick([...new Set([...picked, ...shown.map((v) => v.id)])])}>Tick all {shown.length}</button>}
    </div>
    {!looking && <p className="muted small" style={{ margin: '4px 0' }}>Choose a country or type a name to see the vendors.{chosen.length ? ' Ticked so far:' : ''}</p>}
    {looking && !shown.length && <p className="muted small" style={{ margin: '4px 0' }}>No vendor {country ? `in or covering ${cname(country)}` : ''}{s ? ` matching "${search}"` : ''}. Set a vendor's country or coverage under Vendors.</p>}
    <div className="vpick-list">{list.map((v) => <label key={v.id} className={`vpick-row${picked.includes(v.id) ? ' on' : ''}`}>
      <input type="checkbox" checked={picked.includes(v.id)} onChange={() => toggle(v.id)} />
      <span className="vpick-main"><b>{v.preferred && <span title="Preferred agent" aria-label="Preferred agent">★ </span>}{v.name}</b>
        <span className="muted small">{[typeName(v.vendor_type), (v.modes ?? []).map((m: string) => MODE_NAME[m] ?? m).join(' / ')].filter(Boolean).join(' · ')}</span>
        <span className="small">{[v.contact_person, v.email || 'no email saved'].filter(Boolean).join(' · ')}</span>
        <span className="muted small">{[v.city, cname(v.country_code)].filter(Boolean).join(', ') || 'Country not set'}{country && v.country_code !== country ? ` · covers ${cname(country)}` : ''}</span></span>
    </label>)}</div>
    {picked.length > 0 && <div className="muted small">{picked.length} vendor{picked.length === 1 ? '' : 's'} ticked</div>}
  </div>;
}
