// App-Shell: Sidebar-Navigation, Topbar, Banner, Section-Routing, Auth und die Verdrahtung der Datenschicht.
//
// AppShell ist von App abgespalten, weil handleCloseMonth einen Bestätigungs-
// Dialog braucht (useConfirm) — der Context dafür wird von ConfirmProvider
// bereitgestellt, das App selbst rendert. Ein Provider kann seinen eigenen
// Context nicht konsumieren, daher lebt die gesamte Logik in einer Kind-
// Komponente von ConfirmProvider statt in App (analog dazu, wie Kalender.tsx
// useConfirm() bereits als Kind-Komponente nutzt).
import { lazy, Suspense, useCallback, useEffect, useMemo, useState } from "react"
import { PillTabs } from "@/components/ui/dark"
import { AlarmClock, ChevronDown } from "lucide-react"
import { ConfirmProvider, useConfirm } from "@/hooks/useConfirm"
import { isGstOrHigher, PLAN_IDS, sbFind, sbRoster, sbScopedTree, withDefaultPlanRates, type PlanId } from "@/lib/calc/struktur"
import { planStageOf } from "@/lib/calc/planStufen"
import { applyMonthStats, mergeRosterWithRows, relabelRowsByRoster, rowsMatchedToRoster } from "@/lib/calc/team"
import { ehAbwicklerOptions } from "@/lib/calc/eh"
import type { UmsatzDraft } from "@/lib/calc/umsatz"
import { readPlanUnits } from "@/lib/calc/verguetung"
import { archiveNow, isMonthCloseDue, monthKeyOf, monthLabel, nextMonthGoal } from "@/lib/calc/archive"
import { formatISODateDE, toISODate, type EmployeeRow } from "@/lib/calc/format"
import { canViewEmployee } from "@/lib/calc/roles"
import { useAuth, type UseAuthResult } from "@/hooks/useAuth"
import { useHashSection, SECTION_IDS, type SectionId } from "@/hooks/useHashSection"
import { useDashboardDoc } from "@/hooks/useDashboardDoc"
import { useAttendanceDoc } from "@/hooks/useAttendanceDoc"
import { useOrgChartDoc } from "@/hooks/useOrgChartDoc"
import { useTrainingDoc } from "@/hooks/useTrainingDoc"
import { usePlanungDoc } from "@/hooks/usePlanungDoc"
import { useUmsaetzeDoc } from "@/hooks/useUmsaetzeDoc"
import { useFinanzierungenDoc } from "@/hooks/useFinanzierungenDoc"
import { useBoardTodosDoc } from "@/hooks/useBoardTodosDoc"
import { useMonthArchive } from "@/hooks/useMonthArchive"
import { useFinancingStats } from "@/hooks/useFinancingStats"
import { useToday } from "@/hooks/useToday"
import { daysUntil, dueSoonTodos, dueState, hasOpenDueTodos, hasUnseenAssigned } from "@/lib/calc/todos"
import { announceCelebration } from "@/lib/celebrate"
import { useCelebrations } from "@/hooks/useCelebrations"
import { ConfettiRain } from "@/components/ConfettiRain"
import { ErrorBoundary } from "@/components/ErrorBoundary"
import { Sidebar } from "@/components/Sidebar"
import { Topbar } from "@/components/Topbar"
import { LoginPage } from "@/components/LoginPage"
import { Button } from "@/components/ui/button"
import { cn } from "@/lib/utils"
import { ChangePasswordPage } from "@/components/ChangePasswordPage"
import type { MonthKey } from "@/types/archive"
import type { OrgChartDoc, TrainingDay } from "@/types/dashboard"

// Sektionen außer dem Dashboard werden erst beim Öffnen geladen (kleineres Start-Paket).
const Overview = lazy(() => import("@/components/sections/Overview").then((m) => ({ default: m.Overview })))
const Team = lazy(() => import("@/components/sections/Team").then((m) => ({ default: m.Team })))
const Rechner = lazy(() => import("@/components/sections/Rechner").then((m) => ({ default: m.Rechner })))
const Karriere = lazy(() => import("@/components/sections/Karriere").then((m) => ({ default: m.Karriere })))
const Guide = lazy(() => import("@/components/sections/Guide").then((m) => ({ default: m.Guide })))
const Kalender = lazy(() => import("@/components/sections/Kalender").then((m) => ({ default: m.Kalender })))
const Training = lazy(() => import("@/components/sections/Training").then((m) => ({ default: m.Training })))
const Finanzierungen = lazy(() => import("@/components/sections/Finanzierungen").then((m) => ({ default: m.Finanzierungen })))
const Partner = lazy(() => import("@/components/sections/Partner").then((m) => ({ default: m.Partner })))
const MeinBoard = lazy(() => import("@/components/sections/MeinBoard").then((m) => ({ default: m.MeinBoard })))
const Einstellungen = lazy(() => import("@/components/sections/Einstellungen").then((m) => ({ default: m.Einstellungen })))
const StrukturBaum = lazy(() => import("@/components/sections/struktur/StrukturBaum").then((m) => ({ default: m.StrukturBaum })))
const Statistik = lazy(() => import("@/components/sections/Statistik").then((m) => ({ default: m.Statistik })))
const Planung = lazy(() => import("@/components/sections/Planung").then((m) => ({ default: m.Planung })))
const Umsatz = lazy(() => import("@/components/sections/Umsatz").then((m) => ({ default: m.Umsatz })))

/**
 * Alle Sektionen kurz nach dem Start im Hintergrund vorladen. Jeder Deploy auf GitHub Pages ersetzt alle Dateien;
 * ein schon offener Tab kennt die Teile einer noch nie geöffneten Sektion dann nicht mehr (404) und würde beim
 * Wechsel dorthin komplett neu laden (siehe ErrorBoundary). Vorgeladen ist der Wechsel immer ohne Nachladen.
 */
function preloadSections() {
  const loaders = [
    () => import("@/components/sections/Overview"), () => import("@/components/sections/Team"),
    () => import("@/components/sections/Rechner"), () => import("@/components/sections/Karriere"),
    () => import("@/components/sections/Guide"), () => import("@/components/sections/Kalender"),
    () => import("@/components/sections/Training"), () => import("@/components/sections/Finanzierungen"),
    () => import("@/components/sections/Partner"), () => import("@/components/sections/MeinBoard"),
    () => import("@/components/sections/Einstellungen"),
    () => import("@/components/sections/struktur/StrukturBaum"), () => import("@/components/sections/Statistik"),
    () => import("@/components/sections/Planung"), () => import("@/components/sections/Umsatz"),
  ]
  for (const load of loaders) load().catch(() => { /* nur Vorladen — beim echten Öffnen greift die normale Fehlerbehandlung */ })
}

/** Strukturbaum und Karrierepläne teilen sich einen Sidebar-Punkt; dieser Umschalter wechselt zwischen den beiden Sektionen. */
type StrukturView = "struktur" | "me" | "plans"
function StrukturTabs({ section, view, onChange, className }: {
  section: SectionId; view: "me" | "plans"; onChange: (s: SectionId, v: "me" | "plans") => void; className?: string
}) {
  const value: StrukturView = section === "karriere" ? view : "struktur"
  return (
    <PillTabs
      className={className}
      tabs={[
        { id: "struktur" as const, label: "Strukturbaum" },
        { id: "me" as const, label: "Mein Karrierestand" },
        { id: "plans" as const, label: "Karrierepläne" },
      ]}
      value={value}
      onChange={(v) => (v === "struktur" ? onChange("struktur", view) : onChange("karriere", v))}
    />
  )
}

const SECTION_LABELS:Record<SectionId, string> = {
  overview: "Dashboard",
  team: "Mitarbeiter",
  struktur: "Strukturbaum",
  statistik: "Statistik",
  planung: "Planung",
  umsatz: "Umsatzverfolgung",
  rechner: "Rechner",
  karriere: "Karrierepläne",
  guide: "Guide",
  kalender: "Anwesenheitsliste",
  training: "Training",
  finanzierungen: "Finanzierungen",
  partner: "Partner",
  board: "Mein Board",
  konten: "Konten",
  einstellungen: "Einstellungen",
}

// Nur diese drei Sektionen kennen einen Monatswähler/Archiv-Modus. Statistik zeigt Archiv-Daten
// über einen eigenen Zeitraum-Picker, nicht über den globalen Monatswähler.
const ARCHIVE_SECTIONS = new Set<SectionId>(["overview", "team", "struktur"])

function ArchiveStatusCard({
  month, errored, onBack,
}: {
  month: MonthKey
  errored: boolean
  onBack: () => void
}) {
  return (
    <div className="flex flex-col items-center justify-center gap-3 rounded-xl border bg-card p-12 text-center text-sm text-muted-foreground">
      {errored ? (
        <>
          <div>Archiv für {monthLabel(month)} konnte nicht geladen werden.</div>
          <Button size="sm" variant="outline" onClick={onBack}>Zurück zum laufenden Monat</Button>
        </>
      ) : (
        <div>Monat {monthLabel(month)} wird geladen…</div>
      )}
    </div>
  )
}

function AppShell({ auth }: { auth: UseAuthResult }) {
  const confirm = useConfirm()
  const { section, navigateTo } = useHashSection()
  const [karriereView, setKarriereView] = useState<"me" | "plans">("me")
  const switchStruktur = (s: SectionId, v: "me" | "plans") => { setKarriereView(v); navigateTo(s) }
  useEffect(() => {
    const id = window.setTimeout(preloadSections, 1500) // erst nachdem die erste Sektion angezeigt wird
    return () => window.clearTimeout(id)
  }, [])
  const dashboard = useDashboardDoc(auth)
  // Alle Eingeloggten sehen alle Mitarbeiter (dashboard.employees); Controlling, Anwesenheit und Einheiten
  // gehören aber nur der Person selbst und ihren Vorgesetzten — die Regeln erzwingen das, hier die passenden Listen.
  const accessibleEmployees = useMemo(
    () => {
      const account = { role: auth.role, employeeId: auth.employeeId, mustChangePassword: false }
      return dashboard.employees.filter((e) => canViewEmployee(account, e.id, e.ancestors))
    },
    [auth.role, auth.employeeId, dashboard.employees]
  )
  const accessibleNames = useMemo(() => new Set(accessibleEmployees.map((e) => e.name.trim().toLowerCase())), [accessibleEmployees])
  const canEditRow = useMemo(
    () => (name: string) => accessibleNames.has(name.trim().toLowerCase()),
    [accessibleNames]
  )
  const attendance = useAttendanceDoc(accessibleEmployees)
  const orgChart = useOrgChartDoc(auth.isAdmin, auth.employeeId)
  // Training-Tab (nur Führungskräfte, Admin, Lesemodus): Anwesenheit ALLER Personen + gemeinsame Einteilung.
  // Die Abos laufen nur, solange der Tab offen ist.
  const canSeeTraining = auth.isAdmin || auth.isViewer || auth.isLead
  // Trainees sehen nur das Ergebnis der Einteilung (training/{fr|sa}); die Anwesenheit aller laden nur canSeeTraining.
  const trainingActive = section === "training"
  const trainingAttendanceActive = canSeeTraining && trainingActive
  const trainingEmployees = useMemo(() => (trainingAttendanceActive ? dashboard.employees : []), [trainingAttendanceActive, dashboard.employees])
  const trainingAttendance = useAttendanceDoc(trainingEmployees)
  const [trainingDay, setTrainingDay] = useState<TrainingDay>("fr")
  const training = useTrainingDoc(trainingActive, trainingDay)
  const planung = usePlanungDoc(accessibleEmployees)
  const umsaetze = useUmsaetzeDoc(auth, dashboard.employees)
  const finanzierungen = useFinanzierungenDoc(auth, dashboard.employees)
  const boardTodos = useBoardTodosDoc(auth.employeeId)
  useCelebrations(auth.ready && !!auth.user)
  const today = useToday()
  const dueSoon = dueSoonTodos(boardTodos.todos, today)
  // Rufzeichen auch schon, sobald das Banner "Bald fällige Todos" auf dem Dashboard erscheint
  const boardAlert = dueSoon.length > 0 || hasOpenDueTodos(boardTodos.todos, today) || hasUnseenAssigned(boardTodos.todos)
  const archive = useMonthArchive(auth.isAdmin, dashboard.employees, auth.isViewer)
  // Controlling, Anwesenheit, Finanzierungen und Rechner-Auswahl: Admin sieht den ganzen Baum,
  // alle anderen nur den Teilbaum ab dem eigenen Knoten. Dashboard, Mitarbeiter und Strukturbaum zeigen den ganzen Baum.
  const seesAll = auth.isAdmin || auth.isViewer // Lesemodus sieht wie der Admin den ganzen Baum (schreiben darf nur der Admin)
  const scopeId = seesAll ? null : (auth.employeeId ?? "none")
  const scopedTree = useMemo(() => sbScopedTree(orgChart.tree, scopeId), [orgChart.tree, scopeId])
  const financingStats = useFinancingStats()
  // Controlling: auch der Admin sieht nur den eigenen Teilbaum (sofern er einen Knoten hat).
  const controllingTree = useMemo(
    () => sbScopedTree(orgChart.tree, auth.employeeId ?? (seesAll ? null : "none")),
    [orgChart.tree, auth.employeeId, seesAll]
  )
  const controllingRoster = useMemo(() => sbRoster(controllingTree), [controllingTree])

  // Dashboard: "Gesamt" (alle Mitarbeiter) oder "Mein Team" (man selbst und alle darunter). Wer keinem Knoten
  // zugeordnet ist (z. B. reiner Admin) kann nicht wechseln und sieht immer Gesamt.
  const canSwitchScope = !!auth.employeeId
  // Export in der Kopfzeile: Admin und alle ab Geschäftsstellenleiter.
  const myNodeRole = auth.employeeId && orgChart.tree ? sbFind(orgChart.tree, auth.employeeId)?.role : undefined
  const canExport = auth.isAdmin || isGstOrHigher(myNodeRole ?? "")
  const [dashScope, setDashScope] = useState<"gesamt" | "team">(() => {
    try { return localStorage.getItem("finova_dashboard_scope") === "team" ? "team" : "gesamt" } catch { return "gesamt" }
  })
  function changeDashScope(next: "gesamt" | "team") {
    setDashScope(next)
    try { localStorage.setItem("finova_dashboard_scope", next) } catch { /* nur Komfort */ }
  }
  const teamScope = canSwitchScope && dashScope === "team"

  const [archiveMonth, setArchiveMonth] = useState<MonthKey | null>(null)
  const isArchive = archiveMonth !== null

  // Mobil: Sidebar ist standardmäßig eingeklappt (off-canvas), siehe Sidebar.tsx.
  const [sidebarOpen, setSidebarOpen] = useState(false)
  const [dueSoonOpen, setDueSoonOpen] = useState(true)

  // Archiv-Modus verlassen, sobald eine Sektion ohne Monatswähler aktiv wird
  // (Rechner/Karriere/Guide/Kalender/Partner/Statistik zeigen immer live/den
  // eigenen Zeitraum).
  useEffect(() => {
    if (!ARCHIVE_SECTIONS.has(section)) setArchiveMonth(null)
  }, [section])

  const snapshot = archiveMonth ? archive.getSnapshot(archiveMonth) : null
  const archiveLoading = isArchive && !snapshot
  const archiveErrored = isArchive && archive.snapshotStatus[archiveMonth!] === "error"

  // Soll (Einheiten) kommt live aus dem Einheitenziel der Monatsplanung (Umsatzmonat);
  // gespeicherte rows.soll wird dafür überlagert. Fehlt das Ziel, bleibt 0.
  const zielDoc = snapshot ? null : planung.getMonthNotes(monthKeyOf(dashboard.teamGoal))
  // Für Personen außerhalb der eigenen Unterstruktur (Planung nicht lesbar) kommen AT/BT/ST/ET und Soll aus den
  // vom Server berechneten Monatssummen (employees/{id}.monthStats).
  const liveRows = useMemo(() => {
    const withSoll = zielDoc
      ? dashboard.rows.map((r) => (canEditRow(r.name) ? { ...r, soll: Number(zielDoc.entries[r.name]?.ehZiel) || 0 } : r))
      : dashboard.rows
    return applyMonthStats(withSoll, monthKeyOf(dashboard.teamGoal), canEditRow)
  }, [dashboard.rows, dashboard.teamGoal, zielDoc, canEditRow])

  const view = useMemo(() => {
    const orgDoc: OrgChartDoc = snapshot
      ? {
          tree: snapshot.orgChart.tree, notes: snapshot.orgChart.notes,
          conns: snapshot.orgChart.conns, rates: snapshot.orgChart.rates,
          planRates: snapshot.orgChart.planRates,
        }
      : {
          tree: orgChart.tree, notes: orgChart.notes, conns: orgChart.conns,
          rates: orgChart.rates, planRates: orgChart.planRates,
        }
    return {
      rows: relabelRowsByRoster(sbRoster(orgDoc.tree), snapshot?.rows ?? liveRows),
      teamGoal: snapshot?.teamGoal ?? dashboard.teamGoal,
      history: snapshot?.history ?? dashboard.history,
      orgTree: orgDoc.tree,
      orgDoc,
      // Archiv-Snapshots aus der Zeit vor "Investment (mit VB)" haben den Plan
      // noch nicht in planRates — withDefaultPlanRates füllt ihn mit den
      // aktuellen Defaults auf. Harmlos, da historische Zeilen dort 0
      // Einheiten haben (Satz × 0 = 0), sorgt aber dafür, dass der Key
      // existiert (SnapshotOrgChart.planRates ist nicht optional).
      planRates: withDefaultPlanRates(snapshot?.orgChart.planRates ?? orgChart.planRates),
      now: snapshot ? archiveNow(snapshot.teamGoal) : undefined,
    }
  }, [snapshot, liveRows, dashboard.teamGoal, dashboard.history, orgChart.tree, orgChart.notes, orgChart.conns, orgChart.rates, orgChart.planRates])

  // Die Team-Seite sieht bei fremden Personen die Monatssummen statt der Rohwerte (applyMonthStats). Würde sie diese
  // Zeilen zurückgeben, schriebe saveRows die Abweichung in fremde Dokumente — Firestore lehnt das ab und verwirft
  // den ganzen Batch samt der eigenen Änderung. Fremde Zeilen daher auf den gespeicherten Stand zurücksetzen.
  const saveTeamRows = useCallback((next: EmployeeRow[]) => {
    const raw = new Map(dashboard.rows.map((r) => [r.name.trim().toLowerCase(), r]))
    dashboard.saveRows(next.map((r) => (canEditRow(r.name) ? r : raw.get(r.name.trim().toLowerCase()) ?? r)))
  }, [dashboard.rows, dashboard.saveRows, canEditRow])

  // Sicherheitsnetz: im Archiv-Modus dürfen die Seiten nichts schreiben (die
  // Seiten selbst sind über isEditor={false} bereits schreibgeschützt — siehe
  // z.B. StrukturBaum.tsx onNodePointerDown/persist()-Gates).
  function blocked() {
    console.warn("Archiv-Ansicht ist schreibgeschützt — Änderungen werden nicht gespeichert.")
  }

  // Mitarbeiterliste (wie auf der Team-Seite: aus dem Strukturbaum gespiegelt,
  // "Kommt vielleicht" ausgeblendet), gemergt mit den aktuellen Einheiten — für
  // den Mitarbeiter-Dropdown im EH-Rechner ("Übernehmen"-Buchung) und die
  // Anwesenheitsliste (die dieselbe gefilterte Roster-Reihenfolge nutzt). Immer
  // live, unabhängig vom Archiv-Modus (Rechner/Kalender sind keine Archiv-Sektionen).
  const roster = useMemo(() => sbRoster(scopedTree), [scopedTree])

  // Anwesenheitsliste: Admins mit eigenem Knoten können zwischen allen und dem eigenen Team umschalten.
  const attendanceTeamRoster = useMemo(
    () => (auth.isAdmin && auth.employeeId ? sbRoster(sbScopedTree(orgChart.tree, auth.employeeId)) : undefined),
    [auth.isAdmin, auth.employeeId, orgChart.tree]
  )

  // Dashboard-Ausschnitt: ganzer Baum bzw. nur der eigene Teilbaum ("Mein Team").
  const dashTree = useMemo(
    () => (teamScope ? sbScopedTree(view.orgTree, auth.employeeId) : view.orgTree),
    [teamScope, view.orgTree, auth.employeeId]
  )
  const dashRoster = useMemo(() => sbRoster(dashTree), [dashTree])
  const dashRows = useMemo(() => rowsMatchedToRoster(dashRoster, view.rows), [dashRoster, view.rows])
  // Der gespeicherte Verlauf ist die Summe aller Mitarbeiter, neuere Einträge enthalten zusätzlich das Ist je Person (`by`).
  // Für "Mein Team": Einträge mit `by` werden exakt über die Teammitglieder summiert; ältere Einträge ohne Personenwerte
  // werden mit dem heutigen Anteil des Teams am Gesamt-Ist skaliert (Näherung). Der heutige Punkt ist immer der echte Stand.
  const dashHistory = useMemo(() => {
    if (!teamScope) return view.history
    const names = dashRows.map((r) => r.name.trim().toLowerCase())
    const teamNow = dashRows.reduce((s, r) => s + (Number(r.ist) || 0), 0)
    const totalNow = view.rows.reduce((s, r) => s + (Number(r.ist) || 0), 0)
    const share = totalNow > 0 ? teamNow / totalNow : 0
    const today = toISODate(new Date())
    const { periodStart, periodEnd } = view.teamGoal
    const date = today > periodEnd ? periodEnd : today < periodStart ? periodStart : today
    const past = view.history
      .filter((h) => h.date !== date)
      .map((h) => ({
        date: h.date,
        ist: h.by ? names.reduce((s, n) => s + (h.by?.[n] ?? 0), 0) : Math.round(h.ist * share),
      }))
    return [...past, { date, ist: teamNow }]
  }, [teamScope, view.history, view.rows, view.teamGoal, dashRows])
  // Die Jahreswerte im Dashboard stammen aus den archivierten Monatssummen (alle Mitarbeiter). Für "Mein Team" werden
  // sie aus den Monats-Snapshots nur über die Teammitglieder neu gerechnet.
  const archiveMonths = useMemo(() => archive.index.map((e) => e.month), [archive.index])
  useEffect(() => {
    if (teamScope && archiveMonths.length > 0) void archive.loadSnapshots(archiveMonths)
    // archive ist je Render ein neues Objekt — nur bei Änderung von Scope/Monatsliste nachladen.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [teamScope, archiveMonths])
  const dashArchiveIndex = useMemo(() => {
    if (!teamScope) return archive.index
    return archive.index.map((e) => {
      const rows = archive.getSnapshot(e.month)?.rows
      const ehByPlan = { ...e.totals.ehByPlan }
      for (const p of Object.keys(ehByPlan) as (keyof typeof ehByPlan)[]) ehByPlan[p] = 0
      if (rows) {
        for (const r of rowsMatchedToRoster(dashRoster, rows)) {
          const u = readPlanUnits(r)
          for (const p of Object.keys(u) as (keyof typeof u)[]) ehByPlan[p] = (ehByPlan[p] || 0) + u[p]
        }
      }
      return { ...e, totals: { ...e.totals, ehByPlan } }
    })
    // getSnapshot ändert sich mit jedem geladenen Snapshot-Status.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [teamScope, archive.index, archive.getSnapshot, dashRoster])
  // Finanzierungen: Gesamt = Summen der Cloud Function (alle Fälle); Mein Team = sichtbare Fälle der eigenen Betreuer.
  const dashFinance = useMemo(() => {
    const names = new Set(dashRoster.map((r) => r.name.trim().toLowerCase()))
    const open = finanzierungen.cases
      .filter((c) => !c.archived)
      .filter((c) => !teamScope || names.has((c.betreuer || "").trim().toLowerCase()))
    if (!teamScope && financingStats) {
      return { volume: financingStats.openVolume, anlegerwohnungen: financingStats.anlegerwohnungen }
    }
    return {
      volume: open.reduce((s, c) => s + Number(c.betrag || 0), 0),
      anlegerwohnungen: open.filter((c) => c.art === "anlegerwohnung").length,
    }
  }, [dashRoster, teamScope, finanzierungen.cases, financingStats])
  const merged = useMemo(() => mergeRosterWithRows(roster, dashboard.rows), [roster, dashboard.rows])
  const planungRows = useMemo(() => relabelRowsByRoster(roster, dashboard.rows), [roster, dashboard.rows])
  const allRoster = useMemo(() => sbRoster(orgChart.tree), [orgChart.tree])
  const livePlanRates = useMemo(() => withDefaultPlanRates(orgChart.planRates), [orgChart.planRates])
  const myName = useMemo(
    () => dashboard.employees.find((e) => e.id === auth.employeeId)?.name,
    [dashboard.employees, auth.employeeId]
  )
  // Profilbilder: Name -> { id, Version } für die Mitarbeiterseite (nur Personen mit hochgeladenem Bild).
  const avatarsByName = useMemo(() => {
    const out: Record<string, { id: string; version: number }> = {}
    for (const e of dashboard.employees) if (e.avatarVersion) out[e.name] = { id: e.id, version: e.avatarVersion }
    return out
  }, [dashboard.employees])
  const rechnerEmployees = useMemo(
    () => merged.map((m) => ({
      name: m.name, role: m.role, units: readPlanUnits(m),
      // Trainees sind je Karriereplan getrennt eingestuft -> Satz der Sparte, nicht der Strukturbaum-Rolle.
      stages: Object.fromEntries(PLAN_IDS.map((p) => [p, planStageOf(m, p)])) as Record<PlanId, string>,
    })),
    [merged]
  )

  /** Bucht Einheiten (je Karriereplan) additiv auf einen Mitarbeiter — siehe
   * "Übernehmen"-Button im EH-Rechner. Legt bei Bedarf eine neue Zeile in
   * dashboard.rows an, analog zu Team.tsx commitField/commitPlanUnits. */
  function applyUnitsToEmployee(name: string, delta: Record<PlanId, number>, abwickler?: string, sales: UmsatzDraft[] = [], creditAbwickler?: string) {
    if (!merged.some((m) => m.name === name)) return
    // VB-Einheiten (Plan "investmentVb") gehen an den gewählten Abwickler. In der Cloud wird atomar
    // hochgezählt, damit gleichzeitige Buchungen auf dieselbe Person nicht überschrieben werden.
    dashboard.bookUnits(name, delta, abwickler, creditAbwickler)
    umsaetze.addEntries(name, sales)
    announceCelebration(name)
  }

  async function handleCloseMonth() {
    const month = monthKeyOf(dashboard.teamGoal)
    const nextGoal = nextMonthGoal(dashboard.teamGoal)
    const ok = await confirm(
      `Monat ${monthLabel(month)} (${formatISODateDE(dashboard.teamGoal.periodStart)} – ${formatISODateDE(dashboard.teamGoal.periodEnd)}) abschließen?\n\n` +
      `• Der aktuelle Stand wird als Archiv gespeichert und ist danach über den Monatswähler einsehbar.\n` +
      `• Alle Ist-Werte (Einheiten, AT/BT/ET) werden auf 0 gesetzt — Plan- und Soll-Werte bleiben erhalten.\n` +
      `• "NEU"-Markierungen bleiben bestehen und werden nicht automatisch entfernt.\n` +
      `• Der Umsatzmonat springt auf ${monthLabel(monthKeyOf(nextGoal))} (${formatISODateDE(nextGoal.periodStart)} – ${formatISODateDE(nextGoal.periodEnd)}).\n` +
      `• Bitte andere offene Tabs vorher schließen.\n\n` +
      `Das lässt sich nicht rückgängig machen.`
    )
    if (!ok) return

    const result = await archive.closeMonth({
      month,
      rows: liveRows,
      teamGoal: dashboard.teamGoal,
      history: dashboard.history,
      orgChart: {
        tree: orgChart.tree, notes: orgChart.notes, conns: orgChart.conns,
        rates: orgChart.rates, planRates: orgChart.planRates,
      },
      closedBy: auth.user?.email ?? null,
      commitReset: dashboard.saveAll,
    })
    if (!result.ok) void confirm(result.message, { info: true })
  }

  return (
    <div className="flex h-svh overflow-hidden bg-background text-foreground">
      <ConfettiRain />
      <Sidebar
        section={section}
        onNavigate={navigateTo}
        open={sidebarOpen}
        onClose={() => setSidebarOpen(false)}
        isAdmin={seesAll}
        isLead={auth.isLead}
        boardAlert={boardAlert}
      />
      <main className="flex h-full min-w-0 flex-1 flex-col overflow-y-auto">
        <Topbar
          auth={auth}
          dashboard={dashboard}
          section={section}
          archive={archive}
          archiveMonth={archiveMonth}
          onSelectMonth={setArchiveMonth}
          canExport={canExport}
          onCloseMonth={handleCloseMonth}
          onToggleSidebar={() => setSidebarOpen((o) => !o)}
          attendance={attendance.attendance}
          orgChart={{
            tree: orgChart.tree, notes: orgChart.notes, conns: orgChart.conns,
            rates: orgChart.rates, planRates: orgChart.planRates,
          }}
          financings={finanzierungen.cases}
          scope={canSwitchScope ? (teamScope ? "team" : "gesamt") : undefined}
          onScopeChange={changeDashScope}
        />

        {!auth.isEditor && (
          <div className="border-b bg-muted px-6 py-2 text-sm text-muted-foreground">
            Nur Lesezugriff — für Änderungen fehlt dir die Berechtigung.
          </div>
        )}
        {isArchive && (
          <div className="flex flex-wrap items-center justify-between gap-3 border-b bg-amber-100 px-6 py-2 text-sm font-medium text-amber-900">
            <span>
              📁 Archiv-Ansicht: {monthLabel(archiveMonth!)}
              {snapshot ? ` — abgeschlossen am ${new Date(snapshot.closedAt).toLocaleDateString("de-AT")}` : ""}
              {" · nur Lesezugriff"}
            </span>
            <Button size="sm" variant="ghost" onClick={() => setArchiveMonth(null)}>
              Zurück zum laufenden Monat
            </Button>
          </div>
        )}
        {!isArchive && auth.isAdmin && isMonthCloseDue(dashboard.teamGoal, archive.index) && (
          <div className="flex flex-wrap items-center justify-between gap-3 border-b bg-emerald-50 px-6 py-2 text-sm text-emerald-900">
            <span>
              Der Monat {monthLabel(monthKeyOf(dashboard.teamGoal))} ist beendet und wurde noch nicht automatisch abgeschlossen — jetzt von Hand abschließen.
            </span>
            <Button
              size="sm"
              onClick={handleCloseMonth}
              disabled={archive.closing}
            >
              Monat abschließen
            </Button>
          </div>
        )}

        {section === "overview" && !isArchive && dueSoon.length > 0 && (
          <div className="px-6 pt-6">
            <div
              role="status"
              className={cn(
                "rounded-2xl border p-5 shadow-sm",
                dueSoon.some((t) => dueState(t.dueDate, today) === "red")
                  ? "border-rose-200 bg-rose-50 text-rose-950"
                  : "border-orange-200 bg-orange-50 text-orange-950"
              )}
            >
              <div className="flex flex-wrap items-center justify-between gap-3">
                <button
                  type="button"
                  className="flex items-center gap-2 text-sm font-semibold"
                  aria-expanded={dueSoonOpen}
                  aria-controls="due-soon-list"
                  onClick={() => setDueSoonOpen((o) => !o)}
                >
                  <ChevronDown
                    className={cn("size-4 transition-transform", !dueSoonOpen && "-rotate-90")}
                    aria-hidden="true"
                  />
                  <AlarmClock className="size-4" aria-hidden="true" />
                  Bald fällige Todos ({dueSoon.length})
                </button>
                <Button size="sm" variant="outline" onClick={() => navigateTo("board")}>
                  Zu Mein Board
                </Button>
              </div>
              {dueSoonOpen && (
              <ul id="due-soon-list" className="mt-3 flex flex-col gap-1.5">
                {dueSoon.map((t) => {
                  const red = dueState(t.dueDate, today) === "red"
                  const days = daysUntil(t.dueDate, today)
                  return (
                    <li
                      key={t.id}
                      className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg bg-white/70 px-3 py-2 text-sm"
                    >
                      <span
                        className={cn(
                          "min-w-24 tabular-nums font-semibold",
                          red ? "text-rose-600" : "text-orange-600"
                        )}
                      >
                        {new Date(t.dueDate).toLocaleDateString("de-AT")}
                      </span>
                      <span className="flex-1 font-medium">{t.title}</span>
                      <span
                        className={cn(
                          "rounded-full px-2 py-0.5 text-xs font-medium",
                          red ? "bg-rose-100 text-rose-700" : "bg-orange-100 text-orange-700"
                        )}
                      >
                        {days < 0 ? `${-days} Tage überfällig` : `in ${days} Tagen`}
                      </span>
                    </li>
                  )
                })}
              </ul>
              )}
            </div>
          </div>
        )}

        <div className="flex-1 p-6">
          <ErrorBoundary resetKey={section}>
          <Suspense fallback={<p className="p-6 text-sm text-muted-foreground" role="status">Lade …</p>}>
          {SECTION_IDS.map((id) => (
            <section
              key={id}
              id={`section-${id}`}
              aria-label={SECTION_LABELS[id]}
              hidden={section !== id}
              tabIndex={-1}
            >
              {section === id && id === "overview" && (
                archiveLoading ? (
                  <ArchiveStatusCard month={archiveMonth!} errored={archiveErrored} onBack={() => setArchiveMonth(null)} />
                ) : (
                  <Overview
                    key={archiveMonth ?? "live"}
                    rows={dashRows}
                    teamSize={isArchive ? undefined : dashRoster.length}
                    canExport={canExport}
                    scopeLabel={isArchive ? `Archiv ${monthLabel(archiveMonth!)}` : teamScope ? "Mein Team" : "Gesamt"}
                    avatars={avatarsByName}
                    teamGoal={view.teamGoal}
                    history={dashHistory}
                    saveGoal={isArchive ? blocked : dashboard.saveGoal}
                    isEditor={auth.isAdmin && !isArchive}
                    now={view.now}
                    offenesFinanzierungsvolumen={dashFinance.volume}
                    offeneAnlegerwohnungen={dashFinance.anlegerwohnungen}
                    archiveIndex={dashArchiveIndex}
                    planung={isArchive ? undefined : planung}
                    canSeeLive={canEditRow}
                  />
                )
              )}
              {section === id && id === "team" && (
                archiveLoading ? (
                  <ArchiveStatusCard month={archiveMonth!} errored={archiveErrored} onBack={() => setArchiveMonth(null)} />
                ) : (
                  <Team
                    key={archiveMonth ?? "live"}
                    rows={view.rows}
                    saveRows={isArchive ? blocked : saveTeamRows}
                    teamGoal={view.teamGoal}
                    orgTree={view.orgTree}
                    orgPlanRates={view.planRates}
                    isEditor={auth.isEditor && !isArchive}
                    canEditRow={canEditRow}
                    myName={myName}
                    now={view.now}
                    planung={isArchive ? undefined : planung}
                    avatars={avatarsByName}
                    canExport={canExport}
                    scopeLabel={isArchive ? `Archiv ${monthLabel(archiveMonth!)}` : "Aktueller Monat"}
                  />
                )
              )}
              {section === id && id === "planung" && (
                <Planung
                  roster={controllingRoster}
                  orgTree={controllingTree}
                  liveTree={orgChart.tree}
                  livePlanRates={livePlanRates}
                  archive={archive}
                  planung={planung}
                  isEditor={auth.isEditor}
                  rows={planungRows}
                  unitsMonthKey={monthKeyOf(dashboard.teamGoal)}
                  period={dashboard.teamGoal}
                />
              )}
              {section === id && id === "umsatz" && (
                <Umsatz
                  roster={controllingRoster}
                  orgTree={controllingTree}
                  umsaetze={umsaetze}
                  isEditor={auth.isEditor}
                />
              )}
              {section === id && id === "rechner" && (
                <Rechner
                  employees={rechnerEmployees}
                  abwicklerCandidates={allRoster}
                  planRates={withDefaultPlanRates(orgChart.planRates)}
                  defaultEmployee={myName}
                  canBookUnits={auth.ready && !!auth.user && !auth.isViewer}
                  canSeePension={canSeeTraining}
                  isAdmin={auth.isAdmin}
                  onApplyUnits={applyUnitsToEmployee}
                />
              )}
              {section === id && id === "karriere" && (
                <div className="flex flex-col gap-4">
                  <StrukturTabs section={section} view={karriereView} onChange={switchStruktur} />
                  <Karriere merged={merged} planRates={withDefaultPlanRates(orgChart.planRates)} myName={myName} view={karriereView} />
                </div>
              )}
              {section === id && id === "guide" && <Guide />}
              {section === id && id === "kalender" && (
                <Kalender
                  employeeRoster={roster}
                  teamRoster={attendanceTeamRoster}
                  attendance={attendance.attendance}
                  setAttendanceEntry={attendance.setAttendanceEntry}
                  resetAttendance={attendance.resetAttendance}
                  isEditor={auth.isEditor}
                />
              )}
              {section === id && id === "training" && (
                <Training
                  day={trainingDay}
                  onDayChange={setTrainingDay}
                  roster={allRoster}
                  employees={dashboard.employees}
                  attendance={trainingAttendance.attendance}
                  topics={training.topics}
                  assignments={training.assignments}
                  setTopic={training.setTopic}
                  assign={training.assign}
                  reset={training.reset}
                  canEdit={auth.isAdmin || auth.isLead}
                  fullView={canSeeTraining}
                  ready={training.ready}
                  syncError={training.error}
                  unreadable={trainingAttendance.readErrors}
                />
              )}
              {section === id && id === "finanzierungen" && (
                <Finanzierungen
                  cases={finanzierungen.cases}
                  addCase={finanzierungen.addCase}
                  patchCase={finanzierungen.patchCase}
                  toggleDoc={finanzierungen.toggleDoc}
                  employeeRoster={controllingRoster}
                  abwicklerNames={ehAbwicklerOptions(allRoster).map((r) => r.name)}
                  removeCase={finanzierungen.removeCase}
                  isEditor={auth.isEditor}
                  canWrite={auth.ready && !!auth.user && !auth.isViewer}
                />
              )}
              {section === id && id === "partner" && <Partner />}
              {section === id && id === "board" && (
                <MeinBoard
                  todos={boardTodos.todos}
                  addTodo={boardTodos.addTodo}
                  patchTodo={boardTodos.patchTodo}
                  moveTodo={boardTodos.moveTodo}
                  removeTodo={boardTodos.removeTodo}
                  assignTodo={boardTodos.assignTodo}
                  addTodoFor={boardTodos.addTodoFor}
                  employees={dashboard.employees}
                  myId={auth.employeeId}
                  myName={myName ?? ""}
                  isAdmin={seesAll}
                />
              )}
              {section === id && id === "struktur" && <StrukturTabs section={section} view={karriereView} onChange={switchStruktur} className="mb-4" />}
              {section === id && id === "struktur" && (
                archiveLoading ? (
                  <ArchiveStatusCard month={archiveMonth!} errored={archiveErrored} onBack={() => setArchiveMonth(null)} />
                ) : (
                  <StrukturBaum
                    key={archiveMonth ?? "live"}
                    doc={view.orgDoc}
                    rows={view.rows}
                    employees={dashboard.employees}
                    isEditor={auth.isEditor && !isArchive}
                    isAdmin={auth.isAdmin}
                    myNodeId={auth.employeeId}
                    saveOrgChart={isArchive ? blocked : orgChart.saveOrgChart}
                  />
                )
              )}
              {section === id && id === "statistik" && (seesAll || auth.isLead) && <Statistik archive={archive} />}
              {section === id && id === "einstellungen" && <Einstellungen auth={auth} name={myName} avatarVersion={dashboard.employees.find((e) => e.id === auth.employeeId)?.avatarVersion} employees={dashboard.employees} showKonten={seesAll} />}
            </section>
          ))}
          </Suspense>
          </ErrorBoundary>
        </div>
      </main>
    </div>
  )
}

// Login-Gate: ohne Anmeldung ist nichts sichtbar. Die Daten-Hooks in AppShell
// starten erst nach dem Login (kein Firestore-Zugriff ohne Token).
//
// Die Login-Seite hat eine eigene Route (#login): Nicht Eingeloggte werden dorthin umgeleitet, die ursprünglich
// angeforderte Sektion merkt sich sessionStorage und wird nach dem Login wieder angesteuert.
const LOGIN_HASH = "login"
const RETURN_KEY = "finova_return_section"

function setHash(hash: string) {
  history.replaceState(null, "", `#${hash}`)
  window.dispatchEvent(new HashChangeEvent("hashchange"))
}

function AuthGate() {
  const auth = useAuth()
  const { ready, user } = auth

  useEffect(() => {
    if (!ready) return
    const sync = () => {
      const current = location.hash.slice(1)
      if (!user) {
        if (current === LOGIN_HASH) return
        try { if (current) sessionStorage.setItem(RETURN_KEY, current) } catch { /* nur Komfort */ }
        setHash(LOGIN_HASH)
      } else if (current === LOGIN_HASH) {
        let back: string | null = null
        try { back = sessionStorage.getItem(RETURN_KEY); sessionStorage.removeItem(RETURN_KEY) } catch { /* nur Komfort */ }
        setHash(back && back !== LOGIN_HASH ? back : "overview")
      }
    }
    sync()
    window.addEventListener("hashchange", sync)
    return () => window.removeEventListener("hashchange", sync)
  }, [ready, user])

  if (!auth.ready) {
    return <div className="flex min-h-svh items-center justify-center text-sm text-muted-foreground">Lädt…</div>
  }
  if (!auth.user) return <LoginPage auth={auth} />
  // Erste Anmeldung mit Startpasswort: erst neues Passwort festlegen (Datenzugriff ist bis dahin serverseitig gesperrt).
  if (auth.mustChangePassword) return <ChangePasswordPage auth={auth} />
  return <AppShell key={auth.user.uid} auth={auth} />
}

function App() {
  return (
    <ConfirmProvider>
      <AuthGate />
    </ConfirmProvider>
  )
}

export default App
