// Vergütung je Karriereplan — Einheiten werden pro Sparte (Insurance/Investment/
// Credit/Real Estate) geführt und mit dem Stufensatz der jeweiligen Person
// bewertet. Zusätzlich verdienen Führungskräfte ab Teamleiter an der Produktion
// ihres gesamten Unterbaums die Satzdifferenz zur nächsttieferen Führungsebene
// (Differenzvergütung), analog zur Logik im Umdrehrechner (umdreh.ts), aber
// über beliebig viele Führungsebenen kaskadierend statt nur Berater→FK.
//
// Direkter Parallelstand (gilt für alle Führungsstufen): Steht die nächste
// Führungskraft über einer Person auf demselben Satz, bekommt die obere der
// beiden einen Gleichstand-Bonus je Einheit (TIE_BONUS, je Karriereplan). Der Bonus wird der nächsthöheren Führungskraft
// von deren Differenz abgezogen (reicht die nicht, der Rest bei der darüber).
// Gibt es in der Kette niemanden darüber (nicht angelegt), wird der Bonus
// trotzdem bezahlt. Pro Satzstufe (Kette-Plateau) ist höchstens 1x ein Bonus
// möglich — eine dritte gleichrangige Person bekommt nichts mehr.
//
// Wichtig: Differenzvergütung läuft ausschließlich entlang der eigenen
// Vorgesetztenkette (MergedRow.managerName) des Produzenten — Führungskräfte in
// Seitenzweigen der Struktur werden nie erreicht und bekommen nichts.
//
// Die "Von"-Zuordnung in den Quellzeilen bündelt auf das nächste FÜHRUNGS-Kind
// auf dem Weg nach oben (isLeadRole) — Nicht-Führungskräfte (z. B. ein Trainee,
// der selbst übersprungen wird) werden dabei nicht als "Von" eingesetzt, sonst
// würde Produktion aus deren Unterbaum fälschlich unter dem Satz des Trainees
// erscheinen, obwohl sie zum höheren Differenzsatz der nächsten echten
// Führungskraft gerechnet wird.
import { ehIsAbwickler } from "./eh"
import type { EmployeeRow } from "./format"
import { PLAN_IDS, isLeadRole, sbGetPlanRate, type PlanId } from "./struktur"
import { TRAINEE_PLAN_IDS, careerDeltaOf, planStageOf, stageSegments, type CareerUnits } from "./planStufen"
import type { MergedRow } from "./team"

/** Einheiten je Plan aus einer Mitarbeiterzeile lesen. Fehlt ehByPlan (Altbestand
 * vor der Karrierepläne-Aufteilung), gilt der bisherige Gesamtwert `ist` als
 * reine Insurance-Produktion — das reproduziert das bis dahin gültige Verhalten
 * (ist × Insurance-Satz), ohne dass eine Migration nötig ist. */
export function readPlanUnits(row: Pick<EmployeeRow, "ist" | "ehByPlan">): Record<PlanId, number> {
  const out = {} as Record<PlanId, number>
  PLAN_IDS.forEach((p) => (out[p] = 0))
  if (row.ehByPlan) {
    PLAN_IDS.forEach((p) => (out[p] = Number(row.ehByPlan?.[p]) || 0))
  } else {
    out.insurance = Number(row.ist) || 0
  }
  return out
}

export function sumPlanUnits(units: Record<PlanId, number>): number {
  return PLAN_IDS.reduce((s, p) => s + (Number(units[p]) || 0), 0)
}

/** Setzt die Plan-Einheiten einer Zeile und hält `ist` als Summe synchron.
 * Mutiert `row` nicht. */
export function withPlanUnits(row: EmployeeRow, units: Record<PlanId, number>): EmployeeRow {
  const ehByPlan: NonNullable<EmployeeRow["ehByPlan"]> = {}
  PLAN_IDS.forEach((p) => (ehByPlan[p] = Number(units[p]) || 0))
  return { ...row, ehByPlan, ist: sumPlanUnits(units) }
}

/** Karrierezähler (Trainee-Stufen je Plan) um die Buchung erhöhen. Mutiert `row` nicht. */
function withCareerUnits(row: EmployeeRow, delta: Partial<Record<PlanId, number>>): EmployeeRow {
  const add = careerDeltaOf(delta)
  const careerUnits: CareerUnits = { ...(row.careerUnits ?? {}) }
  TRAINEE_PLAN_IDS.forEach((p) => { careerUnits[p] = Math.max(0, (Number(careerUnits[p]) || 0) + add[p]) })
  return { ...row, careerUnits }
}

/** Einheiten je Plan von Hand setzen (Mitarbeiter-Dialog): der Karrierezähler bekommt dieselbe Differenz, damit
 * Zähler und Monatseinheiten zusammenpassen (siehe stageSegments). Mutiert `row` nicht. */
export function withUnitsAdjustingCareer(row: EmployeeRow, units: Record<PlanId, number>): EmployeeRow {
  const current = readPlanUnits(row)
  const delta = {} as Record<PlanId, number>
  PLAN_IDS.forEach((p) => { delta[p] = (Number(units[p]) || 0) - (Number(current[p]) || 0) })
  return withCareerUnits(withPlanUnits(row, units), delta)
}

/** Buchung (EH-Rechner) auf eine Zeile anwenden: Einheiten je Plan addieren, `ist` nachziehen und
 * VB-Einheiten dem Abwickler zuschreiben. Mutiert `row` nicht. */
export function applyUnitDelta(row: EmployeeRow, delta: Record<PlanId, number>, abwickler?: string): EmployeeRow {
  const current = readPlanUnits(row)
  const next = {} as Record<PlanId, number>
  PLAN_IDS.forEach((p) => { next[p] = (Number(current[p]) || 0) + (Number(delta[p]) || 0) })
  const base = withCareerUnits(withPlanUnits(row, next), delta)
  const vbDelta = Number(delta.investmentVb) || 0
  if (!abwickler || vbDelta <= 0) return base
  const vb = { ...(row.vbByAbwickler ?? {}) }
  vb[abwickler] = (Number(vb[abwickler]) || 0) + vbDelta
  return { ...base, vbByAbwickler: vb }
}

/** Wie eine Buchung in die Cloud geschrieben wird, ohne gleichzeitige Buchungen anderer zu überschreiben:
 * `increments` werden atomar auf dem Server addiert (Pfad im Dokument, Betrag), `absolute` sind Felder, die
 * einmalig als Endwert gesetzt werden müssen (nur bei Altzeilen ohne ehByPlan, die erst umgestellt werden). */
export interface UnitBookingOps {
  increments: { path: string[]; by: number }[]
  absolute: Record<string, unknown>
}

export function unitBookingOps(row: EmployeeRow, delta: Record<PlanId, number>, abwickler?: string): UnitBookingOps {
  const increments: UnitBookingOps["increments"] = []
  const absolute: Record<string, unknown> = {}
  const added = PLAN_IDS.reduce((s, p) => s + (Number(delta[p]) || 0), 0)
  if (row.ehByPlan) {
    PLAN_IDS.forEach((p) => {
      const by = Number(delta[p]) || 0
      if (by !== 0) increments.push({ path: ["ehByPlan", p], by })
    })
    if (added !== 0) increments.push({ path: ["ist"], by: added })
    const career = careerDeltaOf(delta)
    TRAINEE_PLAN_IDS.forEach((p) => {
      if (career[p] !== 0) increments.push({ path: ["careerUnits", p], by: career[p] })
    })
  } else {
    // Altbestand: nur `ist` vorhanden -> einmal die Aufteilung als Endwert anlegen (ab dann atomar).
    const after = applyUnitDelta(row, delta)
    absolute.ehByPlan = after.ehByPlan
    absolute.ist = after.ist
    absolute.careerUnits = after.careerUnits
  }
  const vbDelta = Number(delta.investmentVb) || 0
  if (abwickler && vbDelta > 0) increments.push({ path: ["vbByAbwickler", abwickler], by: vbDelta })
  return { increments, absolute }
}

export type EarningKind = "eigen" | "differenz" | "gleichstand"

export interface PlanEarning {
  units: number
  /** Satz der zuletzt gutgeschriebenen Stufe; bei Aufstieg mitten im Monat siehe `segments`. */
  rate: number
  amount: number
  /** Einheiten je Satz, aufsteigend nach Vorkommen (mehr als ein Eintrag = Aufstieg im Monat). */
  segments?: { units: number; rate: number }[]
}

export interface DiffSource {
  /** Name der Person, deren Produktion diese Gutschrift ausgelöst hat. */
  fromName: string
  units: number
  ratePerUnit: number
  amount: number
  kind: EarningKind
}

export interface EmployeeEarnings {
  name: string
  /** Eigenproduktion je Plan (inkl. eigener Gleichstands-Aufstockung). */
  own: Record<PlanId, PlanEarning>
  /** Differenz-/Gleichstandsanteile aus fremder Produktion, je Plan mit Quellen. */
  diff: Record<PlanId, { amount: number; sources: DiffSource[] }>
  ownTotal: number
  diffTotal: number
  /** Manuell erfasster Bonusbetrag (€, aus EmployeeRow.bonus), fließt in `total` ein. */
  bonus: number
  total: number
}

/**
 * Einbehaltene Stornoreserve: nur auf die Insurance-Vergütung (eigen + Differenz).
 * Investment, Kredit und Immobilien sind stornofrei; der manuelle Bonus ebenfalls.
 */
export function stornoreserveAmount(e: EmployeeEarnings, rate: number): number {
  return (e.own.insurance.amount + e.diff.insurance.amount) * rate
}

function emptyEarnings(name: string): EmployeeEarnings {
  const own = {} as Record<PlanId, PlanEarning>
  const diff = {} as Record<PlanId, { amount: number; sources: DiffSource[] }>
  PLAN_IDS.forEach((p) => {
    own[p] = { units: 0, rate: 0, amount: 0 }
    diff[p] = { amount: 0, sources: [] }
  })
  return { name, own, diff, ownTotal: 0, diffTotal: 0, bonus: 0, total: 0 }
}

// Schutz gegen zyklische managerName-Ketten (sollte im Strukturbaum nicht
// vorkommen, da Bäume kreisfrei sind — trotzdem defensiv abgesichert).
const MAX_CHAIN_DEPTH = 64

/** Gleichstand-Bonus je Einheit in Euro. */
const TIE_BONUS: Record<PlanId, number> = {
  insurance: 0.5,
  investment: 0.5,
  investmentVb: 0.2, // Tarif mit Abwickler
  credit: 0.2,
  realestate: 0.1,
}

/**
 * Berechnet für jede Person in `merged` die Vergütung je Karriereplan: eigene
 * Produktion zum eigenen Stufensatz, plus Differenzvergütung entlang der
 * eigenen Führungskette (siehe Modul-Kommentar oben für die Gleichstandsregel).
 */
export function computeEarnings(
  merged: MergedRow[],
  planRates: Record<PlanId, Record<string, number>>
): Map<string, EmployeeEarnings> {
  const byName = new Map<string, MergedRow>()
  merged.forEach((r) => byName.set(r.name, r))

  const result = new Map<string, EmployeeEarnings>()
  merged.forEach((r) => {
    const e = emptyEarnings(r.name)
    e.bonus = Number(r.bonus) || 0
    e.total += e.bonus
    result.set(r.name, e)
  })

  function credit(
    name: string,
    planId: PlanId,
    kind: EarningKind,
    units: number,
    ratePerUnit: number,
    fromName: string
  ) {
    if (units <= 0 || ratePerUnit <= 0) return
    const amount = units * ratePerUnit
    const earnings = result.get(name)
    if (!earnings) return
    if (kind === "eigen") {
      earnings.own[planId].units += units
      earnings.own[planId].rate = ratePerUnit
      const segs = (earnings.own[planId].segments ??= [])
      const last = segs[segs.length - 1]
      if (last && last.rate === ratePerUnit) last.units += units
      else segs.push({ units, rate: ratePerUnit })
      earnings.own[planId].amount += amount
      earnings.ownTotal += amount
    } else {
      earnings.diff[planId].amount += amount
      // Pro direktem Unterbau-Kind (fromName) und Art (kind) nur eine Zeile:
      // Produktion, die tiefer im Unterbaum dieses Kindes entsteht, wird hier
      // dazugerechnet statt als eigene Zeile je Ursprungs-Produzent zu erscheinen.
      const sources = earnings.diff[planId].sources
      const existing = sources.find(
        (s) => s.fromName === fromName && s.kind === kind && s.ratePerUnit === ratePerUnit
      )
      if (existing) {
        existing.units += units
        existing.amount += amount
      } else {
        sources.push({ fromName, units, ratePerUnit, amount, kind })
      }
      earnings.diffTotal += amount
    }
    earnings.total += amount
  }

  merged.forEach((producer) => {
    const units = readPlanUnits(producer)
    PLAN_IDS.forEach((planId) => {
      const u = units[planId]
      if (u <= 0) return

      // Aufstieg mitten im Monat: Einheiten bis zur Schwelle zum alten, danach zum neuen Satz.
      const segments = stageSegments(producer, planId, units).map((seg) => ({
        share: seg.units / u,
        units: seg.units,
        rate: sbGetPlanRate(planRates, seg.role, planId),
      }))
      segments.forEach((seg) => credit(producer.name, planId, "eigen", seg.units, seg.rate, producer.name))

      // Beim Plan "investmentVb" kann ein Teil der Einheiten beim Buchen einem
      // Abwickler zugewiesen worden sein (vbByAbwickler). Dieser Teil läuft
      // über die Kette OHNE die Abwickler selbst und der gewählte Abwickler
      // bekommt zusätzlich die Differenz seines Satzes zum bis dahin
      // erreichten Satz. Der Rest läuft wie bisher komplett über die Kette.
      const assigned: [string, number][] = []
      let assignedSum = 0
      if (planId === "investmentVb" && producer.vbByAbwickler) {
        for (const [abw, n] of Object.entries(producer.vbByAbwickler)) {
          const take = Math.min(Number(n) || 0, u - assignedSum)
          if (take > 0 && byName.has(abw)) {
            assigned.push([abw, take])
            assignedSum += take
          }
        }
      }
      const skip = new Set<string>(assigned.map(([abw]) => abw))
      merged.forEach((m) => {
        if (ehIsAbwickler(m.name)) skip.add(m.name)
      })

      const runChain = (chainUnits: number, abwickler: string | null, producerRate: number) => {
        // c: bereits durch echte Differenz abgedeckter Satz (startet beim eigenen
        // Satz des Produzenten). tieUsedAtLevel: ob auf dem aktuellen Satz-Plateau
        // bereits ein Gleichstand-Bonus vergeben wurde — wird bei jeder echten
        // Differenz (neues Plateau) zurückgesetzt, sodass pro Stufe höchstens 1x
        // ein Bonus möglich ist.
        let c = producerRate
        let tieUsedAtLevel = false
        // Satz der Führungskraft (bzw. des Produzenten) direkt darunter: Bonus nur bei direktem Parallelstand.
        let belowRate = producerRate
        // Ausbezahlter Bonus, der noch von der nächsten Differenz darüber abzuziehen ist.
        let openBonus = 0
        const tieBonus = TIE_BONUS[planId]
        const creditDiff = (name: string, rate: number) => {
          const deduct = Math.min(openBonus, rate - c)
          openBonus -= deduct
          credit(name, planId, "differenz", chainUnits, rate - c - deduct, fromName)
        }
        // Wer in der Anzeige als "Von" erscheint: das direkte Unterbau-Kind auf
        // dem Weg zur jeweils gutgeschriebenen Führungskraft, nicht der ganz
        // unten stehende Ursprungs-Produzent — Produktion, die tiefer im
        // Unterbau dieses Kindes entsteht, wird so bei dessen direktem Chef
        // gebündelt (z. B. Josef/Nico unter David, David/Noah unter Erik) statt
        // als einzelne Zeile je Ursprungs-Produzent aufzuscheinen.
        let fromName = producer.name
        let managerName = producer.managerName
        const visited = new Set<string>([producer.name])
        let depth = 0

        while (managerName && depth < MAX_CHAIN_DEPTH) {
          if (visited.has(managerName)) break // Zyklenschutz
          visited.add(managerName)
          const manager = byName.get(managerName)
          if (!manager) break
          depth++

          // Zugewiesene VB-Einheiten: Abwickler-Kandidaten bekommen nichts aus
          // der Kette, der gewählte Abwickler wird unten explizit bedient.
          const skipManager = abwickler !== null && skip.has(manager.name)
          if (isLeadRole(manager.role) && !skipManager) {
            const rA = sbGetPlanRate(planRates, planStageOf(manager, planId), planId)
            if (rA > c) {
              creditDiff(manager.name, rA)
              c = rA
              tieUsedAtLevel = false
            } else if (rA > 0 && rA === c && rA === belowRate && !tieUsedAtLevel) {
              // Nur die obere Seite des Gleichstands bekommt den Bonus — die
              // untere (Produzent oder bereits per Differenz bezahlte Führungs-
              // kraft) hat ihren Anteil schon erhalten.
              credit(manager.name, planId, "gleichstand", chainUnits, tieBonus, fromName)
              openBonus += tieBonus
              tieUsedAtLevel = true
            }
            belowRate = rA
          }
          if (isLeadRole(manager.role) && !skipManager) fromName = manager.name
          managerName = manager.managerName
        }

        if (abwickler !== null) {
          const abw = byName.get(abwickler)
          const rAbw = abw ? sbGetPlanRate(planRates, planStageOf(abw, planId), planId) : 0
          if (abw && abw.name !== producer.name && rAbw > c) {
            creditDiff(abw.name, rAbw)
          }
        }
      }

      segments.forEach((seg) => {
        assigned.forEach(([abw, n]) => runChain(n * seg.share, abw, seg.rate))
        if (u - assignedSum > 0) runChain((u - assignedSum) * seg.share, null, seg.rate)
      })
    })
  })

  return result
}
