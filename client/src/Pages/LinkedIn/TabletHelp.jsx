import React, { useEffect, useState } from "react";
import { toast } from "react-toastify";
import { getJobAssist, sendJobAssist, startJobAssist } from "../../api/client";
import { Section } from "../Render/RenderUi";
import { errorMessage } from "../Render/renderUtils";

/* The tablet is stopped at a code or a CAPTCHA: its screen is shown here; a click taps it, the box below types into it. */
export default function TabletHelp() {
  const [help, setHelp] = useState(null);
  const [waiting, setWaiting] = useState(0);
  const [text, setText] = useState("");
  useEffect(() => {
    let timer = null;
    let gone = false;
    const look = async () => {
      let next = null;
      try {
        const data = document.hidden ? null : await getJobAssist();
        if (data) { next = data.assist; if (!gone) setWaiting(data.waiting || 0); }
      } catch { /* tried again shortly */ }
      if (gone) return;
      setHelp(next);
      timer = setTimeout(look, next ? 2000 : 5000);
    };
    look();
    return () => { gone = true; clearTimeout(timer); };
  }, []);
  const start = async () => {
    try {
      const r = await startJobAssist();
      toast.success(`${r.started} job(s) sent to the tablet, one by one. Keep this page open.`);
    } catch (e) { toast.error(errorMessage(e, "Could not start.")); }
  };
  if (!help) return waiting ? (
    <Section title={`${waiting} job(s) wait for a code or CAPTCHA`} subtitle="Press when you are here. The tablet fills them one by one and shows each check on this page.">
      <button className="rd-btn" type="button" onClick={start}>Fill them now ({waiting})</button>
    </Section>
  ) : null;
  const send = async (action) => {
    try { await sendJobAssist(help.id, action); } catch (e) { toast.error(errorMessage(e, "Could not send that to the tablet.")); }
  };
  const tap = (event) => {
    const box = event.currentTarget.getBoundingClientRect();
    send({ type: "tap", x: (event.clientX - box.left) / box.width, y: (event.clientY - box.top) / box.height });
  };
  return (
    <Section title={`The tablet needs you: ${help.company}`} subtitle={`${help.title}. ${help.text} Click on the picture to tap the tablet; it updates every few seconds.`}>
      {help.image ? <img src={help.image} alt="The form on the tablet" onClick={tap} style={{ maxWidth: "100%", cursor: "crosshair", border: "1px solid rgba(127,127,127,.4)", borderRadius: 8 }} /> : <p className="wa-muted">Waiting for the picture…</p>}
      <form className="wa-row" onSubmit={(e) => { e.preventDefault(); if (text) { send({ type: "type", text }); setText(""); } }}>
        <input className="wa-input" value={text} onChange={(e) => setText(e.target.value)} placeholder="Code or text: click the box on the picture first" autoComplete="off" />
        <button className="rd-btn" type="submit">Type it</button>
        <button className="rd-btn" type="button" onClick={() => send({ type: "key", key: "delete" })}>Delete</button>
        <button className="rd-btn" type="button" onClick={() => send({ type: "key", key: "enter" })}>Enter</button>
        <button className="rd-btn" type="button" onClick={() => send({ type: "scroll", y: -1 })}>Scroll up</button>
        <button className="rd-btn" type="button" onClick={() => send({ type: "scroll", y: 1 })}>Scroll down</button>
        <button className="rd-btn" type="button" onClick={() => send({ type: "skip" })}>Skip this job</button>
      </form>
    </Section>
  );
}
