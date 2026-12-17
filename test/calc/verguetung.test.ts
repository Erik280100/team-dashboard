import { describe, expect, it } from "vitest"
import {
  computeEarnings, readPlanUnits, sumPlanUnits, withPlanUnits, withUnitsAdjustingCareer,
} from "../../src/lib/calc/verguetung"
import { DEFAULT_PLAN_RATES, PLAN_IDS, type PlanId } from "../../src/lib/calc/struktur"
import type { MergedRow } from "../../src/lib/calc/team"

const RATES = DEFAULT_PLAN_RATES

function row(
  name: string,
  role: string,
  managerName: string | null,
  ehByPlan?: Partial<Record<PlanId, number>>
): MergedRow {
  return {
    name,
    role,
    managerName,
    depth: 0,
    rowIndex: null,
    soll: 0,
    ist: 0,
    ehByPlan,
  }
}

function insuranceOf(map: ReturnType<typeof computeEarnings>, name: string) {
  const e = map.get(name)!
  return {
    own: e.own.insurance.amount,
    diff: e.diff.insurance.amount,
    total: e.own.insurance.amount + e.diff.insurance.amount,
  }
}

describe("readPlanUnits / sumPlanUnits / withPlanUnits", () => {
  it("falls back to { insurance: ist } when ehByPlan is missing (Altbestand)", () => {
    const units = readPlanUnits({ ist: 12 })
    expect(units).toEqual({ insurance: 12, investment: 0, investmentVb: 0, credit: 0, realestate: 0 })
  })

  it("reads ehByPlan when present, ignoring ist", () => {
    const units = readPlanUnits({ ist: 999, ehByPlan: { insurance: 2, credit: 3 } })
    expect(units).toEqual({ insurance: 2, investment: 0, investmentVb: 0, credit: 3, realestate: 0 })
  })

  it("sumPlanUnits sums all plans", () => {
    expect(sumPlanUnits({
      insurance: 2, investment: 1.5, investmentVb: 0.25, credit: 0, realestate: 0.5,
    })).toBe(4.25)
  })

  it("withPlanUnits keeps ist synchronized with the plan sum", () => {
    const next = withPlanUnits({ name: "X", soll: 0, ist: 0 }, {
      insurance: 2, investment: 0, investmentVb: 0, credit: 1, realestate: 0,
    })
    expect(next.ist).toBe(3)
    expect(next.ehByPlan).toEqual({ insurance: 2, investment: 0, investmentVb: 0, credit: 1, realestate: 0 })
  })
})

describe("computeEarnings: Kaskade ohne Gleichstand", () => {
  it("FT2 -> Teamleiter -> Geschäftsstellenleiter -> Regionalleiter -> Direktor summiert auf den Direktorensatz", () => {
    const merged: MergedRow[] = [
      row("Direktor", "Direktor", null),
      row("RL", "Regionalleiter", "Direktor"),
      row("GSL", "Geschäftsstellenleiter", "RL"),
      row("TL", "Teamleiter", "GSL"),
      row("FT2", "FT2", "TL", { insurance: 1 }),
    ]
    const e = computeEarnings(merged, RATES)
    expect(insuranceOf(e, "FT2").own).toBeCloseTo(2)
    expect(insuranceOf(e, "TL").diff).toBeCloseTo(2) // 4 - 2
    expect(insuranceOf(e, "GSL").diff).toBeCloseTo(1.5) // 5,5 - 4
    expect(insuranceOf(e, "RL").diff).toBeCloseTo(1.5) // 7 - 5,5
    expect(insuranceOf(e, "Direktor").diff).toBeCloseTo(1) // 8 - 7
    const totalPaidOut = PLAN_IDS.reduce(
      (s, p) => s + [...e.values()].reduce((s2, x) => s2 + x.own[p].amount + x.diff[p].amount, 0),
      0
    )
    expect(totalPaidOut).toBeCloseTo(8) // = 1 EH * Direktorensatz Insurance
  })
})

describe("computeEarnings: Gleichstand zweier Geschäftsstellenleiter", () => {
  it("GSL A (unten) produziert selbst: keine Differenz auf sich selbst, GSL B (gleicher Satz) bekommt den Gleichstand-Bonus, der dem Direktor abgezogen wird", () => {
    const merged: MergedRow[] = [
      row("Direktor", "Direktor", null),
      row("GSL B", "Geschäftsstellenleiter", "Direktor"),
      row("GSL A", "Geschäftsstellenleiter", "GSL B", { insurance: 1 }),
    ]
    const e = computeEarnings(merged, RATES)
    expect(insuranceOf(e, "GSL A").total).toBeCloseTo(5.5) // nur Eigenproduktion, keine Differenz/Gleichstand auf sich selbst
    expect(insuranceOf(e, "GSL B").total).toBeCloseTo(0.5) // Gleichstand-Bonus (obere Seite)
    expect(insuranceOf(e, "Direktor").total).toBeCloseTo(2) // 8 - 5,5 - 0,5 Bonus
  })

  it("ein FT2 unter GSL A produziert: GSL A bekommt nur die reine Differenz, GSL B den Gleichstand-Bonus obendrauf", () => {
    const merged: MergedRow[] = [
      row("Direktor", "Direktor", null),
      row("GSL B", "Geschäftsstellenleiter", "Direktor"),
      row("GSL A", "Geschäftsstellenleiter", "GSL B"),
      row("FT2", "FT2", "GSL A", { insurance: 1 }),
    ]
    const e = computeEarnings(merged, RATES)
    expect(insuranceOf(e, "FT2").total).toBeCloseTo(2)
    expect(insuranceOf(e, "GSL A").total).toBeCloseTo(3.5) // 5,5 - 2, keine zusätzliche Gleichstand-Gutschrift (untere Seite)
    expect(insuranceOf(e, "GSL B").total).toBeCloseTo(0.5) // Gleichstand-Bonus (obere Seite)
    expect(insuranceOf(e, "Direktor").total).toBeCloseTo(2) // 8 - 5,5 - 0,5 Bonus
  })
})

describe("computeEarnings: drei gleiche Stufen hintereinander", () => {
  it("alle drei auf dem Satz des Produzenten: nur TL2 (direkt darüber) bekommt den einmaligen Gleichstand-Bonus, TL3 nichts mehr (nur 1x pro Stufe)", () => {
    const merged: MergedRow[] = [
      row("TL3", "Teamleiter", null),
      row("TL2", "Teamleiter", "TL3"),
      row("TL1", "Teamleiter", "TL2", { insurance: 1 }),
    ]
    const e = computeEarnings(merged, RATES)
    expect(insuranceOf(e, "TL1").own).toBeCloseTo(4)
    expect(insuranceOf(e, "TL1").total).toBeCloseTo(4) // keine Gleichstands-Gutschrift auf die eigene Produktion
    expect(insuranceOf(e, "TL2").diff).toBeCloseTo(0.5)
    expect(insuranceOf(e, "TL3").diff).toBeCloseTo(0) // Stufe bereits durch TL2 "verbraucht"
  })
})

describe("computeEarnings: zwei getrennte Gleichstand-Boni auf verschiedenen Stufen derselben Kette", () => {
  it("FT2 -> TL A -> TL B -> GSL -> Direktor: TL B und Direktor bekommen ihre reine Differenz/Bonus, TL A und GSL keinen Zusatz-Bonus (untere Seite)", () => {
    const merged: MergedRow[] = [
      row("Direktor", "Direktor", null),
      row("GSL", "Geschäftsstellenleiter", "Direktor"),
      row("TL B", "Teamleiter", "GSL"),
      row("TL A", "Teamleiter", "TL B"),
      row("FT2", "FT2", "TL A", { insurance: 1 }),
    ]
    const e = computeEarnings(merged, RATES)
    expect(insuranceOf(e, "FT2").own).toBeCloseTo(2)
    expect(insuranceOf(e, "TL A").diff).toBeCloseTo(2) // reine Differenz 4 - 2, kein Bonus (untere Seite des TL-Gleichstands)
    expect(insuranceOf(e, "TL B").diff).toBeCloseTo(0.5) // Gleichstand-Bonus (obere Seite)
    expect(insuranceOf(e, "GSL").diff).toBeCloseTo(1) // 5,5 - 4 - 0,5 Bonus
    expect(insuranceOf(e, "Direktor").diff).toBeCloseTo(2.5) // 8 - 5,5
  })
})

describe("computeEarnings: Regression — TL-Produktion mit echter GSL-Differenz gefolgt von GSL-Gleichstand", () => {
  it("Noah (TL) produziert unter Erik (GSL) unter Georg (GSL): Erik bekommt nur die reine Differenz, keinen Gleichstand-Bonus obendrauf — der geht an Georg", () => {
    const merged: MergedRow[] = [
      row("Georg", "Geschäftsstellenleiter", null),
      row("Erik", "Geschäftsstellenleiter", "Georg"),
      row("Noah", "Teamleiter", "Erik", { insurance: 629 }),
    ]
    const e = computeEarnings(merged, RATES)
    expect(insuranceOf(e, "Noah").own).toBeCloseTo(629 * 4)
    expect(insuranceOf(e, "Erik").diff).toBeCloseTo(629 * 1.5) // reine Differenz 5,5 - 4, KEIN Gleichstand-Zuschlag
    expect(insuranceOf(e, "Georg").diff).toBeCloseTo(629 * 0.5) // Gleichstand-Bonus (obere Seite, gleicher GSL-Satz wie Erik)
  })
})

describe("computeEarnings: Quellen werden auf das direkte Unterbau-Kind gebündelt", () => {
  it("Georgs Gleichstand-Zeilen zeigen nur 'Erik'/'Elias' (nicht deren Mitarbeiter Noah/David), Eriks Differenz-Zeile zeigt nur 'David' (nicht dessen Mitarbeiter Josef/Nico)", () => {
    const merged: MergedRow[] = [
      row("Georg", "Geschäftsstellenleiter", null),
      row("Erik", "Geschäftsstellenleiter", "Georg"),
      row("Elias", "Geschäftsstellenleiter", "Georg"),
      row("Noah", "Teamleiter", "Erik", { insurance: 100 }),
      row("David", "Teamleiter", "Erik", { insurance: 50 }),
      row("Josef", "FT1", "David", { insurance: 10 }),
      row("Nico", "FT1", "David", { insurance: 20 }),
    ]
    const e = computeEarnings(merged, RATES)

    // Eriks Differenz kommt von seinen direkten Kindern Noah und David — nicht
    // von Josef/Nico einzeln, obwohl deren Produktion über David zu Erik läuft.
    const erikSources = e.get("Erik")!.diff.insurance.sources
    expect(erikSources.find((s) => s.fromName === "Noah")?.units).toBeCloseTo(100)
    expect(erikSources.find((s) => s.fromName === "David")?.units).toBeCloseTo(50 + 10 + 20)
    expect(erikSources.some((s) => s.fromName === "Josef" || s.fromName === "Nico")).toBe(false)

    // Georgs Gleichstand-Zeile zeigt nur "Erik" (gebündelt aus Eriks eigener
    // Produktion + Noah + David + Josef + Nico), nicht die einzelnen Namen.
    const georgSources = e.get("Georg")!.diff.insurance.sources
    expect(georgSources.length).toBe(1)
    expect(georgSources[0].fromName).toBe("Erik")
    expect(georgSources[0].kind).toBe("gleichstand")
    expect(georgSources[0].units).toBeCloseTo(100 + 50 + 10 + 20) // Erik selbst produziert hier 0
  })
})

describe("computeEarnings: Nicht-Führungsstufe bekommt keine Differenz", () => {
  it("ein FT über einer Führungskraft in der Kette wird übersprungen, aber die Kette läuft weiter", () => {
    const merged: MergedRow[] = [
      row("GSL", "Geschäftsstellenleiter", null),
      row("FT4-oben", "FT4", "GSL"), // untypische Konstellation: FT4 als "Vorgesetzter"
      row("FT1", "FT1", "FT4-oben", { insurance: 1 }),
    ]
    const e = computeEarnings(merged, RATES)
    expect(insuranceOf(e, "FT4-oben").diff).toBe(0)
    expect(insuranceOf(e, "GSL").diff).toBeCloseTo(4.5) // 5,5 - 1, FT4 wird übersprungen

    // Die Quellzeile beim GSL zeigt den Ursprungs-Produzenten ("FT1"), nicht die
    // übersprungene Nicht-Führungskraft ("FT4-oben") — sonst stünde dort ein Satz,
    // der nicht zu Einheiten × €/EH passt.
    const sources = e.get("GSL")!.diff.insurance.sources
    expect(sources.length).toBe(1)
    expect(sources[0]).toMatchObject({ fromName: "FT1", units: 1, ratePerUnit: 4.5 })
  })

  it("Regression: Trainee (FT2) zwischen zwei Führungsebenen bündelt Produktion NICHT unter seinem eigenen Namen (Michael/Kevin/Marco)", () => {
    const merged: MergedRow[] = [
      row("Michael", "Teamleiter", null),
      row("Kevin", "FT2", "Michael", { insurance: 10 }),
      row("Marco", "FT1", "Kevin", { insurance: 5 }),
    ]
    const e = computeEarnings(merged, RATES)

    // Kevin ist selbst kein Führungsrang (Trainee) und bekommt keine Differenz.
    expect(insuranceOf(e, "Kevin").diff).toBe(0)

    // Michael bekommt zwei getrennte Quellzeilen statt einer vermischten:
    // Kevins eigene Einheiten zu Kevins Differenzsatz, Marcos Einheiten zu
    // Marcos (höherem) Differenzsatz.
    const sources = e.get("Michael")!.diff.insurance.sources
    expect(sources.length).toBe(2)
    const kevinSrc = sources.find((s) => s.fromName === "Kevin")!
    const marcoSrc = sources.find((s) => s.fromName === "Marco")!
    expect(kevinSrc).toMatchObject({ units: 10, ratePerUnit: 2, amount: 20 })
    expect(marcoSrc).toMatchObject({ units: 5, ratePerUnit: 3, amount: 15 })
    expect(insuranceOf(e, "Michael").diff).toBeCloseTo(35) // Summe unverändert: 10*2 + 5*3
  })
})

describe("computeEarnings: Seitenzweige bekommen nichts", () => {
  it("Produktion unter GSL Y bringt GSL X und dessen TL keine Differenz", () => {
    const merged: MergedRow[] = [
      row("Direktor", "Direktor", null),
      row("GSL X", "Geschäftsstellenleiter", "Direktor"),
      row("TL X", "Teamleiter", "GSL X"),
      row("GSL Y", "Geschäftsstellenleiter", "Direktor"),
      row("TL Y", "Teamleiter", "GSL Y"),
      row("FT2 Y", "FT2", "TL Y", { insurance: 1 }),
    ]
    const e = computeEarnings(merged, RATES)
    expect(insuranceOf(e, "GSL X").total).toBe(0)
    expect(insuranceOf(e, "TL X").total).toBe(0)
    expect(insuranceOf(e, "TL Y").diff).toBeCloseTo(2)
    expect(insuranceOf(e, "GSL Y").diff).toBeCloseTo(1.5)
  })
})

describe("computeEarnings: alle vier Pläne unabhängig", () => {
  it("Real Estate rechnet mit eigenen Sätzen, unabhängig von Insurance", () => {
    const merged: MergedRow[] = [
      row("Direktor", "Direktor", null),
      row("TL", "Teamleiter", "Direktor"),
      row("FT1", "FT1", "TL", { insurance: 3, realestate: 2 }),
    ]
    const e = computeEarnings(merged, RATES)
    const ft1 = e.get("FT1")!
    expect(ft1.own.insurance.amount).toBeCloseTo(3 * 1) // FT1 Insurance-Satz 1
    expect(ft1.own.realestate.amount).toBeCloseTo(2 * 1) // FT1 Real-Estate-Satz 1
    const tl = e.get("TL")!
    expect(tl.diff.insurance.amount).toBeCloseTo(3 * (4 - 1))
    expect(tl.diff.realestate.amount).toBeCloseTo(2 * (1.75 - 1))
  })
})

describe("computeEarnings: Zyklenschutz", () => {
  it("terminiert, wenn managerName-Ketten sich zyklisch referenzieren", () => {
    const merged: MergedRow[] = [
      row("A", "Teamleiter", "B", { insurance: 1 }),
      row("B", "Geschäftsstellenleiter", "A"),
    ]
    expect(() => computeEarnings(merged, RATES)).not.toThrow()
  })
})

describe("VB-Abwickler-Zuweisung (investmentVb)", () => {
  const rates = {
    ...RATES,
    investmentVb: { Direktor: 6, Geschäftsstellenleiter: 4, FT1: 1 },
  }
  const mk = (vb?: Record<string, number>) => [
    row("Georg Kögerl", "Direktor", null),
    row("Sandro Test", "Direktor", "Georg Kögerl"),
    { ...row("Mitarbeiter", "FT1", "Sandro Test", { investmentVb: 10 }), vbByAbwickler: vb },
  ]

  it("ohne Zuweisung läuft die Kette wie bisher (Sandro, dann Georg)", () => {
    const m = computeEarnings(mk(), rates, "2026-11")
    expect(m.get("Sandro Test")!.diff.investmentVb.amount).toBe(50)
    expect(m.get("Georg Kögerl")!.diff.investmentVb.amount).toBe(2) // nur Gleichstand-Bonus: 10 × 0,20 (Tarif mit Abwickler)
  })

  it("Abwickler direkt darüber auf gleichem Satz: Gleichstand-Bonus auch für zugewiesene Einheiten", () => {
    const m = computeEarnings([
      row("Georg Kögerl", "Geschäftsstellenleiter", null),
      { ...row("Erik", "Geschäftsstellenleiter", "Georg Kögerl", { investmentVb: 100 }), vbByAbwickler: { "Georg Kögerl": 100 } },
    ], rates, "2026-11")
    expect(m.get("Georg Kögerl")!.diff.investmentVb.amount).toBeCloseTo(20) // 100 × 0,20
  })

  it("zugewiesener Abwickler bekommt die Differenz, der andere nichts", () => {
    const m = computeEarnings(mk({ "Georg Kögerl": 10 }), rates, "2026-11")
    expect(m.get("Georg Kögerl")!.diff.investmentVb.amount).toBe(50)
    expect(m.get("Sandro Test")!.diff.investmentVb.amount).toBe(0)
  })
})

describe("Gleichstand-Bonus: Abzug und direkter Parallelstand", () => {
  it("investmentVb: 0,20 € Bonus, abgezogen von der Führungskraft darüber", () => {
    const e = computeEarnings([
      row("Direktor", "Direktor", null),
      row("GSL B", "Geschäftsstellenleiter", "Direktor"),
      row("GSL A", "Geschäftsstellenleiter", "GSL B", { investmentVb: 10 }),
    ], RATES)
    expect(e.get("GSL B")!.diff.investmentVb.amount).toBeCloseTo(2) // 10 × 0,20
    expect(e.get("Direktor")!.diff.investmentVb.amount).toBeCloseTo(18) // 10 × (6,5 - 4,5 - 0,2)
  })

  it("credit: 0,20 € Bonus", () => {
    const e = computeEarnings([
      row("Direktor", "Direktor", null),
      row("GSL", "Geschäftsstellenleiter", "Direktor"),
      row("GSL A", "Geschäftsstellenleiter", "GSL", { credit: 10 }),
    ], RATES)
    expect(e.get("GSL")!.diff.credit.amount).toBeCloseTo(2) // 10 × 0,20
    expect(e.get("Direktor")!.diff.credit.amount).toBeCloseTo(3) // 10 × (4 - 3,5 - 0,2)
  })

  it("reicht die Differenz darüber nicht, wird der Rest bei der nächsten abgezogen", () => {
    const e = computeEarnings([
      row("Direktor", "Direktor", null),
      row("RL", "Regionalleiter", "Direktor"),
      row("GSL B", "Geschäftsstellenleiter", "RL"),
      row("GSL A", "Geschäftsstellenleiter", "GSL B", { realestate: 1 }),
    ], { ...RATES, realestate: { ...RATES.realestate, Regionalleiter: 2.05 } })
    expect(e.get("GSL B")!.diff.realestate.amount).toBeCloseTo(0.1)
    expect(e.get("RL")!.diff.realestate.amount).toBe(0) // 2,05 - 2 = 0,05 voll abgezogen
    expect(e.get("Direktor")!.diff.realestate.amount).toBeCloseTo(0.4) // 2,5 - 2,05 - 0,05 Rest
  })

  it("kein Bonus, wenn eine niedrigere Führungskraft dazwischen steht", () => {
    const e = computeEarnings([
      row("Direktor", "Direktor", null),
      row("GSL B", "Geschäftsstellenleiter", "Direktor"),
      row("TL", "Teamleiter", "GSL B"),
      row("GSL A", "Geschäftsstellenleiter", "TL", { insurance: 1 }),
    ], RATES)
    expect(insuranceOf(e, "GSL B").total).toBe(0)
    expect(insuranceOf(e, "Direktor").total).toBeCloseTo(2.5)
  })
})

describe("Abwicklervergütung ab Dezember 2026", () => {
  const mk = () => [
    row("Georg Kögerl", "Geschäftsstellenleiter", null),
    {
      ...row("Erik", "Geschäftsstellenleiter", "Georg Kögerl", { investmentVb: 100, credit: 10 }),
      vbByAbwickler: { "Georg Kögerl": 100 }, creditByAbwickler: { "Georg Kögerl": 10 },
    },
  ]

  it("Investment 2,50 € bzw. Credit 1,00 € je Einheit plus Gleichstand-Bonus", () => {
    const g = computeEarnings(mk(), RATES, "2026-12").get("Georg Kögerl")!
    expect(g.diff.investmentVb.amount).toBeCloseTo(100 * 2.5 + 100 * 0.2)
    expect(g.diff.credit.amount).toBeCloseTo(10 * 1 + 10 * 0.2)
  })

  it("frühere Monate bleiben ohne fixe Abwicklervergütung", () => {
    const g = computeEarnings(mk(), RATES, "2026-11").get("Georg Kögerl")!
    expect(g.diff.credit.amount).toBeCloseTo(10 * 0.2)
    expect(g.diff.investmentVb.amount).toBeCloseTo(100 * 0.2)
  })

  it("Führungsdifferenz bleibt dem Abwickler zusätzlich erhalten", () => {
    const g = computeEarnings([
      row("Georg Kögerl", "Geschäftsstellenleiter", null),
      { ...row("FT", "FT1", "Georg Kögerl", { credit: 10 }), creditByAbwickler: { "Georg Kögerl": 10 } },
    ], RATES, "2026-12").get("Georg Kögerl")!
    expect(g.diff.credit.amount).toBeCloseTo(10 * (3.5 - 1) + 10 * 1)
  })
})

describe("Korrektur der Einheiten zieht die Abwickler-Zuordnung mit", () => {
  const units = (investmentVb: number) => ({ insurance: 0, investment: 0, investmentVb, credit: 0, realestate: 0 })
  const booked = (vb: number, assigned: number) =>
    ({ name: "Erik", soll: 0, ist: vb, ehByPlan: units(vb), vbByAbwickler: { Georg: assigned } })

  it("dreimal gebucht und auf einmal korrigiert", () => {
    expect(withUnitsAdjustingCareer(booked(300, 300), units(100)).vbByAbwickler).toEqual({ Georg: 100 })
  })
  it("nach oben korrigiert", () => {
    expect(withUnitsAdjustingCareer(booked(100, 100), units(120)).vbByAbwickler).toEqual({ Georg: 120 })
  })
  it("auf 0 korrigiert", () => {
    expect(withUnitsAdjustingCareer(booked(100, 100), units(0)).vbByAbwickler).toEqual({ Georg: 0 })
  })
  it("teilweise zugeordnet: Anteil bleibt gleich", () => {
    expect(withUnitsAdjustingCareer(booked(100, 50), units(10)).vbByAbwickler).toEqual({ Georg: 5 })
  })
})
