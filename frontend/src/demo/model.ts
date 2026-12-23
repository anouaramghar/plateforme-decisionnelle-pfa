// Row types of the in-browser database, plus the pure rules the backend and the
// ML service apply to them.

export interface Utilisateur {
  id: number; nom: string; prenom: string; email: string; role: string
  estActif: boolean; creeLe: string; moduleId: number | null
}
export interface Filiere { id: number; code: string; intitule: string }
export interface Module {
  id: number; code: string; nom: string; filiereId: number; filiereCode: string
  niveau: string; coefficient: number; semestre: string
}
export interface Etudiant {
  id: number; matricule: string; nom: string; prenom: string; email: string | null
  filiereId: number; niveau: string; annee: string; creeLe: string; desinscritLe: string | null
}
export interface Note {
  id: number; etudiantId: number; moduleId: number; annee: string; semestre: string
  noteTD: number | null; noteTP: number | null; noteExamen: number | null; noteFinal: number | null
}
export interface Absence {
  id: number; etudiantId: number; moduleId: number; nombreHeures: number
  justifiee: boolean; dateAbsence: string; creeLe: string
}
export interface Alerte {
  id: number; etudiantId: number; moduleId: number | null; type: string; niveau: string
  message: string; resolue: boolean; creeLe: string; resolueeLe: string | null
  resolueeParId: number | null; caseId: number | null; motifTriage: string | null
}
export interface Prediction { etudiantId: number; score: number; niveau: string; creeLe: string }
export interface Cas {
  id: number; etudiantId: number; filiereId: number; motif: string; priorite: string; etat: string
  ownerId: number | null; dueDate: string | null; outcome: string | null
  resolutionSummary: string | null; followUpDate: string | null
  meetingScheduledFor: string | null; meetingLocation: string | null
  meetingAttendance: string | null; meetingHeldAt: string | null
  creeLe: string; creeParId: number | null; clotureLe: string | null
}
export interface CasEvent {
  id: number; caseId: number; type: string; contenu: string | null; isPrivate: boolean
  utilisateurId: number | null; utilisateurNom: string; creeLe: string
}
export interface Communication {
  id: number; caseId: number; destinataire: string; templateId: string; sujet: string; corps: string
  status: 'Draft' | 'Queued' | 'Sent' | 'Failed'; erreur: string | null
  creeLe: string; envoyeLe: string | null; creeParId: number | null
}
export interface Rapport {
  id: number; templateId: string; titre: string; format: string; filiereCode: string
  periode: string; auteurId: number; auteurNom: string; creeLe: string; contenu: Blob
}
export interface AuditEntry {
  id: number; action: string; utilisateurNom: string; message: string; creeLe: string
}

export const round = (value: number, digits: number) => {
  const factor = 10 ** digits
  return Math.round((value + Number.EPSILON) * factor) / factor
}
export const mean = (values: number[]) => values.reduce((a, b) => a + b, 0) / values.length
export const sum = (values: number[]) => values.reduce((a, b) => a + b, 0)

// ── Academic calendar (AcademicPeriod.cs) ────────────────────────────────────

const SESSIONS_PER_MODULE = 32

export function semesterWindow(annee: string, semestre: string | null): [number, number] {
  const start = Number(annee.slice(0, 4))
  const autumn = [Date.UTC(start, 8, 1), Date.UTC(start + 1, 1, 1)] as [number, number]
  const spring = [Date.UTC(start + 1, 1, 1), Date.UTC(start + 1, 7, 1)] as [number, number]
  if (!semestre) return [autumn[0], spring[1]]
  return Number(semestre.slice(1)) % 2 === 1 ? autumn : spring
}

// ── Risk rules (RiskScorer.cs, AlerteService.cs) ─────────────────────────────

export const bucket = (score: number) => (score >= 0.65 ? 'eleve' : score >= 0.35 ? 'modere' : 'faible')

export const statutLabel = (moyenne: number) =>
  moyenne === 0 ? 'Suivi' : moyenne < 10 ? 'En difficulté' : moyenne < 12 ? 'Suivi' : 'Régulier'

/** Score of a student the model has not seen yet. */
export function heuristicScore(moyenne: number | null, absencesH: number) {
  if (moyenne === null) return 0.4
  const grade = moyenne === 0 ? 0.4 : moyenne < 10 ? 0.55 : moyenne < 12 ? 0.32 : 0.12
  const absence = absencesH > 30 ? 0.22 : absencesH > 18 ? 0.12 : 0
  return Math.min(0.98, grade + absence)
}

export const NIVEAU_RANK: Record<string, number> = { Faible: 0, Moyen: 1, Eleve: 2, Critique: 3 }
const PRIORITES = ['Low', 'Medium', 'High', 'Critical']

/** The more severe of the model's score and the worst raw signal. */
export function suggestedPriorite(score: number, maxNiveau: string) {
  const fromRisk = score >= 0.8 ? 3 : score >= 0.6 ? 2 : score >= 0.35 ? 1 : 0
  return PRIORITES[Math.max(fromRisk, NIVEAU_RANK[maxNiveau] ?? 0)]
}

// ── Case workflow (CaseWorkflow.cs) ──────────────────────────────────────────

const TRANSITIONS: Record<string, string[]> = {
  Open: ['InProgress'],
  InProgress: ['WaitingStudent', 'Monitoring', 'Resolved'],
  WaitingStudent: ['InProgress', 'Monitoring'],
  Monitoring: ['InProgress', 'Resolved'],
  Resolved: ['Closed', 'InProgress'],
  Closed: ['InProgress'],
}

export const isTerminal = (etat: string) => etat === 'Resolved' || etat === 'Closed'

/** Why a transition is refused, or null when it is allowed. */
export function transitionError(
  from: string,
  to: string,
  facts: { hasOwner: boolean; hasOutcome: boolean; hasReason: boolean; monitoringComplete: boolean; meetingHeld: boolean },
): string | null {
  if (!TRANSITIONS[from]?.includes(to)) return `Transition ${from} → ${to} non autorisée.`
  if (to === 'InProgress' && !facts.hasOwner) return 'Un responsable doit être assigné avant de démarrer le cas.'
  if (to === 'Resolved' && !facts.hasOutcome) return 'Un résultat et un résumé de résolution sont requis.'
  if (to === 'Resolved' && !facts.meetingHeld) return "L'entretien doit avoir été réalisé avant de résoudre ce cas."
  if (to === 'Closed' && !facts.monitoringComplete)
    return "La période de suivi n'est pas terminée ; clôture impossible avant la date de suivi."
  if (isTerminal(from) && to === 'InProgress' && !facts.hasReason) return 'Une raison est requise pour rouvrir le cas.'
  return null
}

// ── Stand-in for the XGBoost service ─────────────────────────────────────────
// A logistic model over the service's five features. In log-odds each feature
// adds weight × (value − reference), so the explanation the page draws is exactly
// what produced the score.

const FEATURES = [
  { feature: 'moyenne_generale', label: 'Note moyenne', weight: -0.62, reference: 11.6 },
  { feature: 'taux_absence', label: "Taux d'absence", weight: 14, reference: 0.02 },
  { feature: 'nb_modules', label: 'Nombre de modules', weight: 0.02, reference: 14 },
  { feature: 'ecart_type_modules', label: 'Variabilité des notes', weight: 0.3, reference: 1.9 },
  { feature: 'nb_echecs_anterieurs', label: 'Échecs antérieurs', weight: 0.4, reference: 0.2 },
] as const
const BASE_VALUE = -1.3

type Features = Record<(typeof FEATURES)[number]['feature'], number>

/** Per-period features, or null when the period holds no final grade. */
export function extractFeatures(notes: Note[], absences: Absence[], annee: string): Features | null {
  const period = notes.filter(n => n.annee === annee)
  const finals = period.flatMap(n => (n.noteFinal === null ? [] : [n.noteFinal]))
  if (finals.length === 0) return null

  const [start, end] = semesterWindow(annee, null)
  const heures = sum(
    absences
      .filter(a => !a.justifiee && Date.parse(a.dateAbsence) >= start && Date.parse(a.dateAbsence) < end)
      .map(a => a.nombreHeures),
  )
  const nbModules = new Set(period.map(n => n.moduleId)).size
  const average = mean(finals)
  const variance = finals.length < 2 ? 0 : sum(finals.map(n => (n - average) ** 2)) / (finals.length - 1)

  const priorPeriods = new Map<string, number[]>()
  for (const n of notes) {
    if (n.annee >= annee || n.noteFinal === null) continue
    const key = `${n.annee}${n.semestre}`
    priorPeriods.set(key, [...(priorPeriods.get(key) ?? []), n.noteFinal])
  }

  return {
    moyenne_generale: average,
    taux_absence: Math.min(heures / (nbModules * SESSIONS_PER_MODULE), 1),
    nb_modules: nbModules,
    ecart_type_modules: Math.sqrt(variance),
    nb_echecs_anterieurs: [...priorPeriods.values()].filter(p => mean(p) < 10).length,
  }
}

export function explain(features: Features) {
  const values = FEATURES.map(f => f.weight * (features[f.feature] - f.reference))
  const total = sum(values.map(Math.abs)) || 1
  return {
    contributions: FEATURES.map((f, i) => ({
      feature: f.feature,
      label: f.label,
      value: round(values[i], 4),
      pct: round(Math.abs(values[i]) / total, 4),
    })),
    baseValue: BASE_VALUE,
    probability: round(1 / (1 + Math.exp(-(BASE_VALUE + sum(values)))), 4),
  }
}

/** Same boundaries as `bucket`, so a batch counts the students the pages show as high risk. */
export const predictedNiveau = (p: number) =>
  p < 0.35 ? 'Faible' : p < 0.65 ? 'Moyen' : p < 0.85 ? 'Eleve' : 'Critique'

export function forecast(features: Features) {
  const next = 1.6 + 0.88 * features.moyenne_generale - 9 * features.taux_absence - 0.25 * features.nb_echecs_anterieurs
  return round(Math.min(20, Math.max(0, next)), 2)
}
