// Einmalig: Konten von Personen löschen, die schon vor der Umstellung aus dem Strukturbaum entfernt wurden
// (employees/{id}.active == false, Konto bisher nur gesperrt). Ab jetzt löscht onStructureChange das Konto selbst.
// Gelöscht werden Auth-User, users/{uid} und employees/{id}/private/account; Admin-Konten bleiben unberührt.
//
//   node scripts/delete-removed-accounts.mjs --dry   # nur auflisten
//   node scripts/delete-removed-accounts.mjs
//
// Auth: gcloud application-default login (GOOGLE_APPLICATION_CREDENTIALS wie bei create-admin.mjs).
import { initializeApp, applicationDefault } from "firebase-admin/app"
import { getAuth } from "firebase-admin/auth"
import { getFirestore } from "firebase-admin/firestore"

const dry = process.argv.includes("--dry")
initializeApp({ credential: applicationDefault(), projectId: "finova-team-dashboard" })
const db = getFirestore()
const auth = getAuth()

const removed = await db.collection("employees").where("active", "==", false).get()
let n = 0
for (const e of removed.docs) {
  const accRef = e.ref.collection("private").doc("account")
  const uid = (await accRef.get()).get("uid")
  if (!uid) continue
  let user = null
  try {
    user = await auth.getUser(uid)
  } catch (err) {
    if (err?.code !== "auth/user-not-found") throw err
  }
  if (user?.customClaims?.role === "admin") {
    console.log(`übersprungen (Admin): ${e.get("name")}`)
    continue
  }
  console.log(`${dry ? "würde löschen" : "lösche"}: ${e.get("name")} (${e.id}) ${user?.email ?? "(Auth-User fehlt schon)"}`)
  n++
  if (dry) continue
  if (user) await auth.deleteUser(uid)
  await db.doc(`users/${uid}`).delete()
  await accRef.delete()
}
console.log(dry ? `Trockenlauf — ${n} Konten würden gelöscht.` : `Fertig — ${n} Konten gelöscht.`)
