import React, { useCallback, useEffect, useState } from "react";
import { toast } from "react-toastify";
import { getLeadBanners, renameLeadBanner, getBannerLeads } from "../../api/client";

const when = (v) => v ? new Date(v).toLocaleDateString(undefined, { day: "numeric", month: "short" }) : "—";
const why = (e, fallback) => e?.response?.data?.error || fallback;

function Banner({ banner, onRenamed }) {
  const [name, setName] = useState(banner.name);
  const [busy, setBusy] = useState(false);
  const [list, setList] = useState(null);
  const save = async (e) => {
    e.preventDefault(); setBusy(true);
    try { await renameLeadBanner(banner.id, name.trim()); toast.success("Banner renamed."); await onRenamed(); }
    catch (err) { toast.error(why(err, "Could not rename.")); }
    finally { setBusy(false); }
  };
  const page = async (n) => {
    try { setList(await getBannerLeads(banner.id, n)); } catch (err) { toast.error(why(err, "Could not load the leads.")); }
  };
  const pages = list ? Math.max(1, Math.ceil(list.total / list.size)) : 1;
  return (
    <li className="card lead-banner">
      <div className="lead-banner__head"><strong>{banner.label}</strong><b>{banner.count}</b></div>
      <small>Ad: {banner.adName} · last lead {when(banner.lastLeadAt)}</small>
      <form onSubmit={save} className="lead-banner__name">
        <input className="input" maxLength={80} value={name} onChange={(e) => setName(e.target.value)} placeholder="Your name for it, e.g. Sector 37D" aria-label={"Name for " + banner.adName} />
        <button className="btn btn--primary btn--sm" type="submit" disabled={busy || name.trim() === banner.name}>Save</button>
      </form>
      <button type="button" className="btn btn--ghost btn--sm" onClick={() => (list ? setList(null) : page(1))}>{list ? "Hide leads" : "Show leads"}</button>
      {list ? <>
        <ul className="lead-banner__leads">{list.leads.map((l) => <li key={l.id}><span>{l.name || "No name"}</span><a href={"tel:" + l.phone}>{l.phone}</a><small>{l.status} · {when(l.at)}</small></li>)}</ul>
        {pages > 1 ? <div className="lead-banner__pager">
          <button type="button" className="btn btn--ghost btn--sm" disabled={list.page <= 1} onClick={() => page(list.page - 1)}>‹ Previous</button>
          <small>Page {list.page} of {pages}</small>
          <button type="button" className="btn btn--ghost btn--sm" disabled={list.page >= pages} onClick={() => page(list.page + 1)}>Next ›</button>
        </div> : null}
      </> : null}
    </li>
  );
}

/** Which ad banner the leads came from, grouped by Sale / Construction, with your own name for each. */
export default function LeadBanners() {
  const [banners, setBanners] = useState(null);
  const [error, setError] = useState("");
  const load = useCallback(async () => {
    try { setBanners((await getLeadBanners()).banners || []); setError(""); }
    catch (e) { setError(why(e, "Could not load the banners.")); }
  }, []);
  useEffect(() => { load(); }, [load]);
  if (error) return <p className="shine-crm__error">{error}</p>;
  if (!banners) return <p>Loading banners…</p>;
  if (!banners.length) return <p>No ad banners yet. They appear here when the lead sheet has an ad name.</p>;
  // Sale first, then the rest by name.
  const segments = [...new Set(banners.map((b) => b.segment))].sort((a, b) => (/sale/i.test(b) ? 1 : 0) - (/sale/i.test(a) ? 1 : 0) || a.localeCompare(b));
  return (
    <section className="lead-banners">
      {segments.map((segment) => {
        const mine = banners.filter((b) => b.segment === segment);
        return (
          <div key={segment}>
            <h2>{segment} leads · {mine.reduce((n, b) => n + b.count, 0)}</h2>
            <ul>{mine.map((b) => <Banner key={b.id + b.name} banner={b} onRenamed={load} />)}</ul>
          </div>
        );
      })}
    </section>
  );
}
