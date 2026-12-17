// Vergütungssumme (totals.totalEur) der abgeschlossenen Monate in org/archiveIndex neu berechnen — nötig, wenn sich die
// Vergütungsregeln rückwirkend ändern. Alle anderen Werte rechnet die App ohnehin live aus den Snapshots.
//
//   (cd functions && npm run build)   # erzeugt functions/lib/shared.cjs
//   node scripts/recalc-archive-eur.mjs [--apply]     # ohne --apply nur Trockenlauf
//
// Auth: gcloud application-default login (wie bei den anderen Skripten).
import { initializeApp, applicationDefault } from "firebase-admin/app"
import { getFirestore } from "firebase-admin/firestore"
import shared from "../functions/lib/shared.cjs"

const apply = process.argv.includes("--apply")
initializeApp({ credential: applicationDefault(), projectId: "finova-team-dashboard" })
const db = getFirestore()

const indexRef = db.doc("org/archiveIndex")
const index = (await indexRef.get()).data()
const months = []
for (const entry of index?.months ?? []) {
  const ref = db.doc(`snapshots/${entry.month}`)
  const [meta, emps] = await Promise.all([ref.get(), ref.collection("employees").get()])
  if (!meta.exists || emps.empty) {
    console.warn(`${entry.month}: kein Snapshot — unverändert`)
    months.push(entry)
    continue
  }
  const rows = emps.docs.map((d) => shared.employeeDocToRow(d.data()))
  const { totalEur } = shared.buildIndexEntry({ ...meta.data(), rows }).totals
  console.log(`${entry.month}: ${entry.totals.totalEur.toFixed(2)} € -> ${totalEur.toFixed(2)} €`)
  months.push({ ...entry, totals: { ...entry.totals, totalEur } })
}
if (apply && months.length) await indexRef.set({ ...index, months })
console.log(apply ? "Fertig." : "Trockenlauf — nichts geschrieben. Mit --apply ausführen.")
