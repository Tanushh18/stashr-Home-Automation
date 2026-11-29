import React, { useEffect, useRef, useState } from "react";
import { pollLaptop } from "../../api/client";
import { useVault } from "../../state/vault";
import "./LaptopLink.css";

const ytId = (url) => { try { const u = new URL(url); return u.hostname === "youtu.be" ? u.pathname.slice(1) : u.searchParams.get("v"); } catch { return null; } };

/**
 * The laptop as a Jarvis device: while you are signed in to Stashr in a tab on the laptop, this checks in with the server (battery,
 * charging, tab in front) and plays what Jarvis sends ("mac pe arijit ke gaane chalao") in a small player on the page. Browsers do
 * not let a page open tabs by itself, so when the tab is in the background a notification asks for one click.
 */
export default function LaptopLink() {
  const { status } = useVault();
  const [playing, setPlaying] = useState(null);       // { url, title, id }
  const battery = useRef(null);

  useEffect(() => {
    if (status !== "ready") return undefined;
    let stop = false, timer = 0;
    navigator.getBattery?.().then((b) => { battery.current = b; }).catch(() => {});
    const show = (c) => {
      const id = ytId(c.args.url);
      if (!document.hidden && id) { setPlaying({ id, url: c.args.url, title: c.args.title || "YouTube" }); return; }
      if ("Notification" in window && Notification.permission === "granted") {
        const n = new Notification("Jarvis", { body: `Click to play “${c.args.title || "YouTube"}”` });
        n.onclick = () => { window.open(c.args.url, "_blank"); n.close(); };
      } else if (id) setPlaying({ id, url: c.args.url, title: c.args.title || "YouTube" });
    };
    const tick = async () => {
      if (stop) return;
      try {
        const b = battery.current;
        const { commands } = await pollLaptop({ battery: b ? Math.round(b.level * 100) : null, charging: b ? b.charging : undefined, visible: !document.hidden, name: /Mac/i.test(navigator.platform) ? "Mac" : "Laptop" });
        (commands || []).filter((c) => c.type === "open_url").forEach(show);
      } catch { /* the next check-in tries again */ }
      timer = setTimeout(tick, document.hidden ? 15000 : 4000);
    };
    tick();
    const wake = () => { if (!document.hidden) { clearTimeout(timer); tick(); } };
    document.addEventListener("visibilitychange", wake);
    return () => { stop = true; clearTimeout(timer); document.removeEventListener("visibilitychange", wake); };
  }, [status]);

  if (!playing) return null;
  return (
    <aside className="laptop-player" aria-label="Playing from Jarvis">
      <header><b>Jarvis · {playing.title}</b><span><a href={playing.url} target="_blank" rel="noreferrer">Open in YouTube</a><button type="button" onClick={() => setPlaying(null)} aria-label="Close the player">✕</button></span></header>
      <iframe title={playing.title} src={`https://www.youtube.com/embed/${playing.id}?autoplay=1`} allow="autoplay; encrypted-media; picture-in-picture" allowFullScreen />
    </aside>
  );
}
