import React, { useEffect, useState } from "react";
import { Box, Btn, Dim, Input, Toggle, ask, useAct } from "../home/h";
import { money } from "../../lib/moneyApi";
import { bills } from "../../lib/billsApi";

/** Keep every entry for life (no 4-month deletion). Only for Stashr storage; a Google Sheet already keeps everything. */
export function KeepForever({ settings, onChanged }) {
  const act = useAct();
  if (!settings || settings.storage === "sheet") return null;
  return (
    <Box title="How long to keep entries" subtitle="Add every entry of a statement however old, and never delete any after 4 months.">
      <Toggle label="Keep every entry for life" hint={settings.keepForever ? "On: nothing is deleted" : "Off: entries older than 4 months are deleted"} value={Boolean(settings.keepForever)} onChange={async (on) => {
        if (!on && !(await ask("Go back to 4 months?", "Entries older than 4 months will be deleted from Stashr.", "Delete old entries", true))) return;
        if (await act(() => money.forever(on), on ? "Every entry is now kept for life" : "Back to 4 months")) onChanged();
      }} />
    </Box>
  );
}

/** Reminders to a WhatsApp group: the group's name and how many days before the due date. The home tablet sends them. */
export function BillReminders() {
  const act = useAct();
  const [group, setGroup] = useState(null);
  const [days, setDays] = useState("3, 1, 0");
  useEffect(() => { bills.settings().then((s) => { setGroup(s.group || ""); setDays((s.days || [3, 1, 0]).join(", ")); }).catch(() => setGroup("")); }, []);
  if (group === null) return null;
  const save = async () => {
    const list = days.split(/[ ,]+/).filter(Boolean).map(Number);
    const r = await act(() => bills.saveSettings(group, list), group ? "Saved. Reminders go to the group" : "Saved. No group reminders");
    if (r && r !== true) setDays((r.days || []).join(", "));
  };
  return (
    <Box title="WhatsApp group reminders" subtitle="As a bill's due date comes close, Stashr sends its name, amount and last date to your WhatsApp group (from 9 am). Leave the group empty to turn it off. Needs your home tablet online.">
      <Input value={group} onChangeText={setGroup} placeholder="Group name, exactly as in WhatsApp" autoCapitalize="words" maxLength={80} />
      <Input value={days} onChangeText={setDays} placeholder="Days before: 3, 1, 0" keyboardType="numbers-and-punctuation" />
      <Btn kind="primary" label="Save" onPress={save} />
    </Box>
  );
}
