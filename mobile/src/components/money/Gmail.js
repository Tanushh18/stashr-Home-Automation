import React, { useCallback, useEffect, useState } from "react";
import { AppState, Linking } from "react-native";
import { Box, Btn, Dim, Input, Row, Toggle, Bad, ask, useAct } from "../home/h";
import { money } from "../../lib/moneyApi";

/** Statement e-mails from the bank: Stashr reads the mail (Gmail, read-only), opens the PDF with the saved password and settles the expenses. */
export default function GmailStatements({ onChecked }) {
  const act = useAct();
  const [g, setG] = useState(null);
  const [password, setPassword] = useState("");
  const [sender, setSender] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const load = useCallback(() => money.gmail().then((d) => { setG(d); setSender(d.sender || ""); setError(""); }).catch((e) => setError(e.message || "Could not load.")), []);
  useEffect(() => { load(); const sub = AppState.addEventListener("change", (s) => { if (s === "active") load(); }); return () => sub.remove(); }, [load]);
  if (!g) return error ? <Bad>{error}</Bad> : null;
  const run = async (fn, done) => { setBusy(true); const r = await act(fn, done); setBusy(false); return r; };
  const last = g.lastResult;
  return (
    <Box title="Statements from Gmail" subtitle="When the bank mails your statement (a password-protected PDF), Stashr reads the mail, opens the PDF with the password you save here and settles your expenses. Only mail from the bank's address, only PDFs; nothing from the mail is kept.">
      {!g.configured ? <Dim>Google sign-in is not set up on the server yet.</Dim> : !g.connected ? (
        <Btn kind="primary" label="Connect Gmail (read-only)" disabled={busy} onPress={async () => { const r = await run(() => money.gmailStart()); if (r && r.url) Linking.openURL(r.url); }} />
      ) : (
        <>
          <Dim>Connected as {g.email}. Stashr can read your Gmail but cannot send, delete or change mail.</Dim>
          <Input value={password} onChangeText={setPassword} secureTextEntry placeholder={g.hasPassword ? "PDF password saved (type to change)" : "PDF password of the statement"} />
          <Row>
            <Btn label="Save password" disabled={busy || !password} onPress={async () => { const r = await run(() => money.gmailSave({ password }), "Password saved (encrypted)"); if (r && r !== true) { setPassword(""); setG(r); } }} />
            {g.hasPassword ? <Btn kind="danger" label="Forget password" disabled={busy} onPress={async () => { if (await ask("Forget the saved PDF password?", "Stashr will not be able to open statements until you save it again.", "Forget", true)) { const r = await run(() => money.gmailSave({ password: "" }), "Password forgotten"); if (r && r !== true) setG(r); } }} /> : null}
          </Row>
          <Input value={sender} onChangeText={setSender} keyboardType="email-address" placeholder="Bank's e-mail address" />
          <Row><Btn label="Save address" disabled={busy || sender.trim() === g.sender} onPress={async () => { const r = await run(() => money.gmailSave({ sender }), "Saved"); if (r && r !== true) setG(r); }} /></Row>
          <Toggle label="Look by itself" hint="About every 6 hours" value={Boolean(g.auto)} onChange={async (v) => { const r = await run(() => money.gmailSave({ auto: v })); if (r && r !== true) setG(r); }} />
          <Row>
            <Btn kind="primary" label={busy ? "Checking…" : "Check the mail now"} disabled={busy || !g.hasPassword} onPress={async () => { const r = await run(() => money.gmailImport(), (x) => (x.result && x.result.checked ? `Checked ${x.result.checked} statement${x.result.checked > 1 ? "s" : ""}` : (x.result && x.result.message) || "Done")); if (r && r !== true) { if (r.gmail) setG(r.gmail); if (onChecked) onChecked(); } }} />
            <Btn kind="danger" label="Disconnect" disabled={busy} onPress={async () => { if (await ask("Disconnect Gmail?", "The saved password is forgotten too.", "Disconnect", true)) { await run(() => money.gmailOff(), "Disconnected"); load(); } }} />
          </Row>
          {last ? <Dim>Last look: {new Date(g.lastRunAt || last.at).toLocaleString()}. {last.message || (last.checked ? `Checked ${last.checked} statement${last.checked > 1 ? "s" : ""}.` : "")}</Dim> : null}
        </>
      )}
      {error ? <Bad>{error}</Bad> : null}
    </Box>
  );
}
