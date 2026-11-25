import React, { useCallback, useEffect, useState } from "react";
import { getRenderAccounts, getRenderServices } from "../../api/client";
import ServiceDetail from "../Render/ServiceDetail";
import { useConfirm } from "../Render/RenderUi";
import { useOps } from "../Render/useOps";
import { normalizeServices, serviceKey, errorMessage } from "../Render/renderUtils";
import "../Render/RenderDashboard.css";

/*
 * The full Render manager (deploy, restart, logs, environment, domains…) for the server behind one URL, as a popup on the Server URLs page.
 * It finds the Render service whose public address has the same host as the URL, so nothing has to be linked by hand.
 */
const hostOf = (value) => { try { return new URL(String(value || "")).host.toLowerCase(); } catch { return ""; } };

export default function ServiceManagerDialog({ url, onClose }) {
  const [services, setServices] = useState(null);
  const [error, setError] = useState("");
  const [selectedKey, setSelectedKey] = useState(null);
  const [ask, confirmDialog] = useConfirm();
  const ops = useOps();

  const load = useCallback(async ({ quiet = false } = {}) => {
    if (!quiet) setServices(null);
    try {
      const { accounts } = await getRenderAccounts();
      const all = await Promise.all((accounts || []).map(async (a) => {
        try {
          const data = await getRenderServices(a.id);
          return normalizeServices(data.services).map((s) => ({ ...s, accountId: a.id, accountName: a.name }));
        } catch { return []; }
      }));
      const list = all.flat();
      setServices(list);
      setError("");
      const wanted = hostOf(url);
      const hit = list.find((s) => hostOf(s.url) === wanted);
      if (hit) setSelectedKey((key) => key || serviceKey(hit));
      else if (!quiet) setError("No Render service in your connected accounts answers at " + wanted + ". It may be on another host, or its Render account is not connected.");
    } catch (e) { setError(errorMessage(e, "Could not load your Render servers.")); setServices([]); }
  }, [url]);

  useEffect(() => { void load(); void ops.refresh(); }, [load]); // eslint-disable-line react-hooks/exhaustive-deps

  const selected = services && selectedKey ? services.find((s) => serviceKey(s) === selectedKey) : null;

  if (selected) {
    return (
      <>
        <ServiceDetail key={serviceKey(selected)} service={selected} services={services} incidentKeys={new Set((ops.openIncidents || []).map((i) => i.serviceKey))} opsConfig={ops.config}
          askConfirm={ask} isFavorite={false} onToggleFavorite={() => {}} onClose={onClose}
          onOpenService={(s) => setSelectedKey(serviceKey(s))} onRefresh={() => load({ quiet: true })} onAudit={() => {}} />
        {confirmDialog}
      </>
    );
  }
  return (
    <div className="rd-modal-backdrop" role="presentation" onClick={onClose} style={{ position: "fixed", inset: 0, zIndex: 80, display: "grid", placeItems: "center", background: "rgba(0,0,0,.5)" }}>
      <div className="card" role="dialog" aria-label="Server manager" onClick={(e) => e.stopPropagation()} style={{ padding: 20, maxWidth: 460, width: "calc(100% - 32px)" }}>
        <h2 style={{ marginTop: 0 }}>Server manager</h2>
        <p><code>{url}</code></p>
        {services === null && !error ? <p>Loading your Render servers…</p> : null}
        {error ? <p role="alert">{error}</p> : null}
        <button type="button" className="btn btn--ghost btn--sm" onClick={onClose}>Close</button>
      </div>
    </div>
  );
}
