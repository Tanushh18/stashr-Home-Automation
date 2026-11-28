import React, { useEffect, useRef } from "react";

const TINT = { idle: ["#9fe7ff", "#2a78d6"], listening: ["#ff9ab0", "#d6336c"], thinking: ["#d4b8ff", "#7048e8"], speaking: ["#a5f3fc", "#0ea5b7"] };

/**
 * The live Jarvis orb: breathes when idle, follows your voice while listening, spins while thinking, pulses while speaking.
 * `levelRef.current` (0..1) is the microphone level; the drawing runs on requestAnimationFrame (no React re-render per frame).
 */
export default function TalkOrb({ state = "idle", levelRef, size = 260, onClick, label }) {
  const canvas = useRef(null);
  const stateRef = useRef(state);
  stateRef.current = state;

  useEffect(() => {
    const c = canvas.current;
    if (!c) return undefined;
    const dpr = window.devicePixelRatio || 1;
    c.width = size * dpr; c.height = size * dpr;
    const g = c.getContext("2d");
    g.scale(dpr, dpr);
    const reduce = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    let raf = 0, t = 0, smooth = 0;
    const draw = () => {
      t += reduce ? 0 : 1 / 60;
      const st = stateRef.current, lvl = levelRef?.current || 0;
      smooth += ((st === "listening" ? lvl : st === "speaking" ? 0.35 + 0.25 * Math.sin(t * 9) : 0) - smooth) * 0.2;
      const cx = size / 2, cy = size / 2, base = size * 0.3;
      g.clearRect(0, 0, size, size);
      const [inner, outer] = TINT[st] || TINT.idle;
      // glow
      const glow = g.createRadialGradient(cx, cy, base * 0.5, cx, cy, size / 2);
      glow.addColorStop(0, outer + "55"); glow.addColorStop(1, outer + "00");
      g.fillStyle = glow; g.beginPath(); g.arc(cx, cy, size / 2, 0, Math.PI * 2); g.fill();
      // the blob: a circle whose edge wobbles with the voice
      const r = base * (1 + 0.05 * Math.sin(t * 2) + smooth * 0.35);
      g.beginPath();
      for (let i = 0; i <= 64; i++) {
        const a = (i / 64) * Math.PI * 2;
        const wob = 1 + (smooth * 0.12) * Math.sin(a * 5 + t * 6) + 0.02 * Math.sin(a * 3 - t * 2);
        const x = cx + Math.cos(a) * r * wob, y = cy + Math.sin(a) * r * wob;
        if (i) g.lineTo(x, y); else g.moveTo(x, y);
      }
      const fill = g.createRadialGradient(cx - r * 0.35, cy - r * 0.35, r * 0.1, cx, cy, r * 1.2);
      fill.addColorStop(0, inner); fill.addColorStop(0.6, outer); fill.addColorStop(1, "#0b1f40");
      g.fillStyle = fill; g.fill();
      // thinking: a spinning arc
      if (st === "thinking") {
        g.strokeStyle = inner; g.lineWidth = 4; g.lineCap = "round";
        g.beginPath(); g.arc(cx, cy, base * 1.35, t * 4, t * 4 + Math.PI * 0.6); g.stroke();
        g.beginPath(); g.arc(cx, cy, base * 1.35, t * 4 + Math.PI, t * 4 + Math.PI * 1.6); g.stroke();
      }
      raf = requestAnimationFrame(draw);
    };
    raf = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(raf);
  }, [size, levelRef]);

  return (
    <button type="button" className={"jv-orbbtn is-" + state} onClick={onClick} aria-label={label} style={{ width: size, height: size }}>
      <canvas ref={canvas} style={{ width: size, height: size }} aria-hidden="true" />
    </button>
  );
}
