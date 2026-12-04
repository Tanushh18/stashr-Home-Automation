import React, { useCallback, useState } from "react";
import { View } from "react-native";
import { Page, Loading, Note, Heading } from "../components/kit";
import { Box, Btn, Dim, Good, Bad, Txt, Row, Input, Toggle, Pick, Boundary, ask, usePoll, useAct } from "../components/home/h";
import { jobs } from "../lib/linkedinApi";

const FILTERS = [["all", "All"], ["found", "In line"], ["needs_answer", "Needs answer"], ["applied", "Applied"], ["ready", "Dry run"], ["failed", "Failed"]];

/** Job auto-apply (LinkedIn + Naukri): switches, search, questions and the jobs list, all native. */
export default function JobApply() {
  const [data, setData] = useState(null);
  const [list, setList] = useState(null);
  const [filter, setFilter] = useState("all");
  const [error, setError] = useState("");
  const [refreshing, setRefreshing] = useState(false);
  const act = useAct();
  const load = useCallback(async () => {
    try {
      const [o, l] = await Promise.all([jobs.overview(), jobs.list(filter)]);
      setData(o); setList(l); setError("");
    } catch (e) { setError(e.message || "Could not load job apply."); }
  }, [filter]);
  usePoll(load, 10000);
  const refresh = async () => { setRefreshing(true); await load(); setRefreshing(false); };
  const run = async (fn, done) => { if (await act(fn, done)) load(); };
  const open = (data?.questions || []).filter((q) => q.status === "asked" || q.status === "open" || (!q.answer && q.status !== "answered"));

  return (
    <Page title="Job auto-apply" subtitle="LinkedIn and Naukri apply from the tablet inside your limits." onRefresh={refresh} refreshing={refreshing}>
      {error ? <Note tone="bad">{error}</Note> : null}
      {!data && !error ? <Loading /> : null}
      {data ? (
        <View style={{ gap: 14 }}>
          <Boundary name="LinkedIn">
            <Box title="LinkedIn" subtitle={data.settings.lastStatus || "Waiting"}>
              <Toggle label="Auto-apply" value={data.settings.enabled} onChange={(v) => run(() => jobs.saveLinkedIn({ enabled: v }), v ? "LinkedIn is on." : "LinkedIn is off.")} />
              <Toggle label="Really submit" hint="Off = dry run, forms are filled but not sent" value={data.settings.submit} onChange={async (v) => { if (!v || await ask("Really submit?", "Applications will be sent for real.", "Turn on", true)) run(() => jobs.saveLinkedIn({ submit: v }), v ? "Real sending on." : "Dry run.") }} />
              <Row gap={14}><Txt bold>{data.today} today of {data.settings.dailyLimit}</Txt>{data.counts.found ? <Dim>{data.counts.found + (data.counts.queued || 0)} in line</Dim> : null}</Row>
            </Box>
          </Boundary>
          <Boundary name="Naukri">
            <Box title="Naukri" subtitle={data.naukri.lastStatus || "Waiting"}>
              <Toggle label="Auto-apply" value={data.naukri.enabled} onChange={(v) => run(() => jobs.saveNaukri({ enabled: v }), v ? "Naukri is on." : "Naukri is off.")} />
              <Toggle label="Really submit" value={data.naukri.submit} onChange={async (v) => { if (!v || await ask("Really submit?", "Applications will be sent for real.", "Turn on", true)) run(() => jobs.saveNaukri({ submit: v }), v ? "Real sending on." : "Dry run.") }} />
              <Txt bold>{data.naukri.today} today of {data.naukri.dailyLimit}</Txt>
            </Box>
          </Boundary>
          <Btn label="Search now" kind="primary" onPress={() => run(() => jobs.searchNow(), "Search started.")} />
          {open.length ? (<><Heading>Questions for you</Heading>{open.slice(0, 20).map((q) => <Boundary key={q.id} name="Question"><Question q={q} onSend={(a) => run(() => jobs.answer(q.id, a), "Saved.")} /></Boundary>)}</>) : null}
          <Heading>Jobs</Heading>
          <Pick options={FILTERS} value={filter} onChange={setFilter} />
          {!list ? <Loading /> : list.jobs.length === 0 ? <Dim>No jobs here yet.</Dim> : list.jobs.map((j) => (
            <Boundary key={j.id} name={j.title}>
              <Box title={j.title} subtitle={`${j.company || ""}${j.location ? " · " + j.location : ""}`}>
                <Row gap={10}>{j.status === "applied" ? <Good>applied</Good> : j.status === "failed" ? <Bad>failed</Bad> : <Dim>{j.status}</Dim>}<Dim>{j.platform}</Dim></Row>
                {j.result ? <Dim>{j.result}</Dim> : null}
                {["failed", "skipped", "external"].includes(j.status) ? <Btn label="Retry" onPress={() => run(() => jobs.retry(j.id), "Back in line.")} /> : null}
                {["found", "queued", "needs_answer"].includes(j.status) ? <Btn label="Skip" onPress={() => run(() => jobs.skip(j.id), "Skipped.")} /> : null}
              </Box>
            </Boundary>
          ))}
        </View>
      ) : null}
    </Page>
  );
}

function Question({ q, onSend }) {
  const [v, setV] = useState("");
  return (
    <Box title={q.text} subtitle={q.options && q.options.length ? q.options.join(" · ") : ""}>
      <Input value={v} onChangeText={setV} placeholder="Your answer" autoCapitalize="sentences" />
      <Btn label="Send" kind="primary" disabled={!v.trim()} onPress={() => { onSend(v.trim()); setV(""); }} />
    </Box>
  );
}
