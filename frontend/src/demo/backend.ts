// The platform's API, answered in the browser. Each route mirrors its ASP.NET
// controller: same access rules, thresholds, messages and response shapes.

import { currentAcademicYear, previousAcademicYear } from '../lib/academicYear'
import { EMAIL_TEMPLATES, fill } from './emails'
import {
  bucket, explain, extractFeatures, forecast, heuristicScore, isTerminal, mean, NIVEAU_RANK,
  predictedNiveau, round, statutLabel, suggestedPriorite, sum, transitionError,
  type Alerte, type Cas, type Communication, type Etudiant, type Module, type Note, type Utilisateur,
} from './model'
import { buildReport, METRICS, renderReport, REPORT_FORMATS, type ReportRequest } from './reports'
import { createDatabase, DAY } from './seed'

export interface DemoRequest {
  method: string
  /** Path below the API root, without the query string. */
  path: string
  query?: URLSearchParams
  body?: unknown
  /** Bearer token, as issued by /auth/login. */
  token?: string | null
}

export class DemoHttpError extends Error {
  constructor(readonly status: number, readonly data: { message: string; [key: string]: unknown }) {
    super(data.message)
  }
}
const fail = (status: number, message: string, extra: object = {}): never => {
  throw new DemoHttpError(status, { message, ...extra })
}
/** The row, or a 404 with the platform's message. */
const found = <T,>(row: T | undefined, message: string): T => row ?? fail(404, message)

interface Context { user: Utilisateur; ids: number[]; query: URLSearchParams; body: unknown }
type Handler = (context: Context) => unknown
type Role = 'Admin' | 'Responsable' | 'Enseignant'
const STAFF: Role[] = ['Admin', 'Responsable']
const TEACHING: Role[] = ['Admin', 'Enseignant']
const ALL: Role[] = ['Admin', 'Responsable', 'Enseignant']

const OUTREACH = 'student_outreach'
const TREATED = '[teacher-follow-up:treated]'
const REQUESTED = '[teacher-follow-up:requested]'
const FILIERE_COLORS: Record<string, string> = { IA: '#ec4899', ROC: '#a855f7', IRSI: '#0ea5e9' }
const TOKEN_PREFIX = 'demo-'

export function createBackend(realNow: () => number = Date.now) {
  const db = createDatabase(realNow())
  // The seed story is replayed through the real routes at past dates.
  let replayAt: number | null = null
  const now = () => replayAt ?? realNow()
  const isoNow = () => new Date(now()).toISOString()
  let trainedAt = realNow() - 12 * DAY

  let lastId = 10_000
  const nextId = () => ++lastId

  // ── Shared queries ─────────────────────────────────────────────────────────

  const nom = (u: Utilisateur) => `${u.prenom} ${u.nom}`
  const isStaff = (u: Utilisateur) => u.role !== 'Enseignant'
  const filiereCode = (id: number) => db.filieres.find(f => f.id === id)!.code
  const moduleOf = (u: Utilisateur) => db.modules.find(m => m.id === u.moduleId) ?? null
  const inCohort = (e: Etudiant, m: Module) => e.filiereId === m.filiereId && e.niveau === m.niveau

  /** Staff see every student; a teacher sees the cohort of their module. */
  const canSee = (u: Utilisateur, e: Etudiant) => {
    if (isStaff(u)) return true
    const module = moduleOf(u)
    return module !== null && inCohort(e, module)
  }
  const activeStudents = (u: Utilisateur) => db.etudiants.filter(e => !e.desinscritLe && canSee(u, e))
  const student = (id: number) => db.etudiants.find(e => e.id === id)!
  const activeStudent = (id: number) =>
    found(db.etudiants.find(e => e.id === id && !e.desinscritLe), 'Etudiant actif introuvable.')

  const byStudent = <T extends { etudiantId: number }>(rows: T[]) => {
    const groups = new Map<number, T[]>()
    for (const row of rows) {
      const group = groups.get(row.etudiantId)
      if (group) group.push(row)
      else groups.set(row.etudiantId, [row])
    }
    return groups
  }

  const latestScores = () => {
    const latest = new Map<number, { score: number; creeLe: string }>()
    for (const p of db.predictions) {
      if ((latest.get(p.etudiantId)?.creeLe ?? '') <= p.creeLe) latest.set(p.etudiantId, p)
    }
    return latest
  }

  /** Average, absence hours and risk score of each student. */
  const withStats = (students: Etudiant[]) => {
    const notes = byStudent(db.notes)
    const absences = byStudent(db.absences)
    const scores = latestScores()
    return students.map(etudiant => {
      const finals = (notes.get(etudiant.id) ?? []).flatMap(n => (n.noteFinal === null ? [] : [n.noteFinal]))
      const moyenne = finals.length ? mean(finals) : null
      const absencesH = sum((absences.get(etudiant.id) ?? []).map(a => a.nombreHeures))
      return {
        etudiant, finals, moyenne, absencesH,
        predicted: scores.has(etudiant.id),
        score: scores.get(etudiant.id)?.score ?? heuristicScore(moyenne, absencesH),
      }
    })
  }
  type Stats = ReturnType<typeof withStats>[number]

  const topRisk = (rows: Stats[], limit: number) =>
    [...rows].sort((a, b) => b.score - a.score || (a.moyenne ?? 0) - (b.moyenne ?? 0)).slice(0, limit).map(r => ({
      id: r.etudiant.id,
      nomComplet: `${r.etudiant.prenom} ${r.etudiant.nom}`,
      matricule: r.etudiant.matricule,
      filiere: filiereCode(r.etudiant.filiereId),
      niveau: r.etudiant.niveau,
      moyenne: round(r.moyenne ?? 0, 2),
      absences: r.absencesH,
      scoreRisque: round(r.score, 3),
    }))

  const paginate = <T,>(rows: T[], query: URLSearchParams) => {
    const page = Math.max(Number(query.get('page') ?? 1), 1)
    const pageSize = Math.min(Math.max(Number(query.get('pageSize') ?? 20), 1), 100)
    return { items: rows.slice((page - 1) * pageSize, page * pageSize), total: rows.length, page, pageSize }
  }
  const newestFirst = <T extends { creeLe: string; id: number }>(rows: T[]) =>
    [...rows].sort((a, b) => b.creeLe.localeCompare(a.creeLe) || b.id - a.id)

  // ── Side effects shared by several routes ──────────────────────────────────

  const audit = (user: Utilisateur, action: string, message: string) =>
    db.audit.push({ id: nextId(), action, message, utilisateurNom: nom(user), creeLe: isoNow() })

  const openAlert = (etudiantId: number, type: string, moduleId: number | null = null) =>
    db.alertes.find(a => a.etudiantId === etudiantId && a.type === type && a.moduleId === moduleId && !a.resolue)

  /** Creates the alert, or escalates the open one. Returns true when it is new. */
  const raise = (etudiantId: number, type: string, niveau: string, message: string, moduleId: number | null = null) => {
    const existing = openAlert(etudiantId, type, moduleId)
    if (existing) {
      if (NIVEAU_RANK[niveau] > NIVEAU_RANK[existing.niveau]) Object.assign(existing, { niveau, message })
      return false
    }
    db.alertes.push({
      id: nextId(), etudiantId, moduleId, type, niveau, message, resolue: false, creeLe: isoNow(),
      resolueeLe: null, resolueeParId: null, caseId: null, motifTriage: null,
    })
    return true
  }
  const resolve = (alerte: Alerte | undefined, user: Utilisateur | null) => {
    if (alerte) Object.assign(alerte, { resolue: true, resolueeLe: isoNow(), resolueeParId: user?.id ?? null })
  }

  const checkNote = (note: Note) => {
    const final = note.noteFinal
    if (final === null) return false
    if (final >= 10) {
      resolve(openAlert(note.etudiantId, 'NoteFaible', note.moduleId), null)
      return false
    }
    const niveau = final < 5 ? 'Critique' : final < 8 ? 'Eleve' : 'Moyen'
    return raise(note.etudiantId, 'NoteFaible', niveau, `Note finale ${final.toFixed(2)}/20 (seuil : 10)`, note.moduleId)
  }
  const checkAbsences = (etudiantId: number) => {
    const heures = sum(db.absences.filter(a => a.etudiantId === etudiantId && !a.justifiee).map(a => a.nombreHeures))
    if (heures <= 20) {
      resolve(openAlert(etudiantId, 'AbsenceExcessive'), null)
      return false
    }
    const niveau = heures > 40 ? 'Critique' : heures > 30 ? 'Eleve' : 'Moyen'
    return raise(etudiantId, 'AbsenceExcessive', niveau, `Total absences non justifiées : ${heures}h (seuil : 20h)`)
  }

  // ── Intervention cases ─────────────────────────────────────────────────────

  const addEvent = (caseId: number, type: string, contenu: string | null, user: Utilisateur, isPrivate = false) => {
    const event = {
      id: nextId(), caseId, type, contenu, isPrivate,
      utilisateurId: user.id, utilisateurNom: nom(user), creeLe: isoNow(),
    }
    db.events.push(event)
    return event
  }
  const caseFor = (id: number, user: Utilisateur) =>
    found(db.cas.find(c => c.id === id && canSee(user, student(c.etudiantId))), 'Cas introuvable.')
  const presentCase = (c: Cas) => {
    const { id, nom, prenom, matricule } = student(c.etudiantId)
    return {
      ...c,
      enRetard: c.dueDate !== null && Date.parse(c.dueDate) < now() && !isTerminal(c.etat),
      etudiant: { id, nom, prenom, matricule },
    }
  }
  const communication = (caseId: number, id: number, message: string) =>
    found(db.communications.find(m => m.id === id && m.caseId === caseId), message)
  const addCommunication = (caseId: number, user: Utilisateur, fields: Pick<Communication, 'destinataire' | 'templateId' | 'sujet' | 'corps' | 'status'>) => {
    const row: Communication = {
      id: nextId(), caseId, ...fields, erreur: null, creeLe: isoNow(),
      envoyeLe: fields.status === 'Sent' ? isoNow() : null, creeParId: user.id,
    }
    db.communications.push(row)
    return row
  }

  const addTeacherNote = ({ user, ids, body }: Context, marker: string | null, fallback: string | null) => {
    const module = found(moduleOf(user) ?? undefined, 'Cas introuvable.')
    const c = found(db.cas.find(x => x.id === ids[0] && inCohort(student(x.etudiantId), module)), 'Cas introuvable.')
    const contenu = (body as { contenu?: string } | undefined)?.contenu?.trim() || fallback || fail(400, 'Contenu requis.')
    return addEvent(c.id, 'Note', marker ? `${marker} ${contenu}` : contenu, user)
  }

  // ── Routes ─────────────────────────────────────────────────────────────────

  const summary: Handler = ({ user, query }) => {
    const filiere = query.get('filiere')
    const period = query.get('period') ?? 'S2'
    const inScope = (e: Etudiant) =>
      canSee(user, e) && (!filiere || filiere === 'TOUS' || filiereCode(e.filiereId) === filiere)
    const enrolled = db.etudiants.filter(inScope)
    const rows = withStats(enrolled.filter(e => !e.desinscritLe))
    const graded = rows.flatMap(r => (r.moyenne === null ? [] : [{ ...r, moyenne: r.moyenne }]))
    const passRate = (averages: number[]) =>
      averages.length ? round((averages.filter(m => m >= 10).length / averages.length) * 100, 1) : 0
    const average = (averages: number[]) => (averages.length ? round(mean(averages), 2) : 0)
    const averages = graded.map(r => r.moyenne)

    const [count, days] = ({ '7j': [7, 1], '30j': [10, 3], 'Année': [12, 30] } as Record<string, number[]>)[period] ?? [14, 7]
    const today = Math.floor(now() / DAY) * DAY
    const ids = new Set(rows.map(r => r.etudiant.id))
    const absences = db.absences.filter(a => ids.has(a.etudiantId))
    const label = (start: number, i: number) => {
      const named = (options: Intl.DateTimeFormatOptions) =>
        new Date(start).toLocaleDateString('fr-FR', { ...options, timeZone: 'UTC' }).replace(/\.$/, '')
      if (period === '7j') return named({ weekday: 'short' })
      if (period === 'Année') return named({ month: 'short' })
      return `${period === '30j' ? 'J' : 'S'}${i + 1}`
    }
    const absenceTrend = Array.from({ length: count }, (_, i) => {
      const start = today - (count - 1 - i) * days * DAY - (days - 1) * DAY
      const inBucket = absences.filter(a => {
        const date = Date.parse(a.dateAbsence)
        return date >= start && date < start + days * DAY
      })
      return {
        semaine: label(start, i),
        heures: sum(inBucket.map(a => a.nombreHeures)),
        nbEtudiants: new Set(inBucket.map(a => a.etudiantId)).size,
      }
    })

    // The previous period is the other half of the school year. Every filière
    // numbers its own semesters, so the halves are told apart by parity.
    const date = new Date(now())
    const annee = currentAcademicYear(date)
    const autumn = date.getMonth() >= 8 || date.getMonth() === 0
    const prevAnnee = autumn ? previousAcademicYear(annee) : annee
    const parity = autumn ? 0 : 1
    const previous = [...byStudent(db.notes.filter(n =>
      ids.has(n.etudiantId) && n.annee === prevAnnee && Number(n.semestre.slice(1)) % 2 === parity && n.noteFinal !== null,
    )).values()].map(notes => mean(notes.map(n => n.noteFinal!)))
    const since = (value: number, before: number, digits: number) => (previous.length ? round(value - before, digits) : 0)

    const weekAgo = now() - 7 * DAY
    const alertes = db.alertes.filter(a => ids.has(a.etudiantId))
    const actives = alertes.filter(a => !a.resolue).length
    const activesBefore = alertes.filter(a =>
      Date.parse(a.creeLe) < weekAgo && (!a.resolueeLe || Date.parse(a.resolueeLe) >= weekAgo)).length
    const enrolledAt = (at: number) => enrolled.filter(e =>
      Date.parse(e.creeLe) < at && (!e.desinscritLe || Date.parse(e.desinscritLe) >= at)).length
    const monthAgo = enrolledAt(now() - 30 * DAY)

    const codes = [...new Set(graded.map(r => filiereCode(r.etudiant.filiereId)))].sort()
    const bins: [string, number, number][] = [
      ['<8', 0, 8], ['8-10', 8, 10], ['10-12', 10, 12], ['12-14', 12, 14], ['14-16', 14, 16], ['16+', 16, 21],
    ]
    const risk = (level: string) => rows.filter(r => bucket(r.score) === level).length

    return {
      kpis: {
        nbEtudiants: rows.length,
        moyGlobale: average(averages),
        tauxReussite: passRate(averages),
        alertesActives: actives,
        nbEtudiantsDelta: monthAgo ? round(((rows.length - monthAgo) / monthAgo) * 100, 1) : 0,
        moyGlobaleDelta: since(average(averages), average(previous), 2),
        tauxReussiteDelta: since(passRate(averages), passRate(previous), 1),
        alertesActivesDelta: actives - activesBefore,
        compareLabel: `vs ${autumn ? 'S2' : 'S1'} ${prevAnnee}`,
      },
      notesByFiliere: codes.map(code => ({
        filiere: code,
        moyenne: average(graded.filter(r => filiereCode(r.etudiant.filiereId) === code).map(r => r.moyenne)),
        color: FILIERE_COLORS[code] ?? '#94a3b8',
      })),
      moyenneDistribution: bins.map(([label, min, max]) => ({
        label, n: averages.filter(m => m >= min && m < max).length,
      })),
      riskBreakdown: [
        { label: 'Faible', n: risk('faible'), color: '#16a34a' },
        { label: 'Modéré', n: risk('modere'), color: '#f59e0b' },
        { label: 'Élevé', n: risk('eleve'), color: '#dc2626' },
      ],
      absenceTrend,
      topARisque: topRisk(rows, 6),
      etudiantsParSemaine: Array.from({ length: 14 }, (_, i) => enrolledAt(today - (13 - i) * 7 * DAY)),
      nouveauxCetteSemaine: rows.filter(r => Date.parse(r.etudiant.creeLe) >= weekAgo).length,
      retraitsCetteSemaine: enrolled.filter(e => e.desinscritLe && Date.parse(e.desinscritLe) >= weekAgo).length,
    }
  }

  const interventionKpis: Handler = () => {
    const open = db.cas.filter(c => !isTerminal(c.etat))
    const late = open.filter(c => c.dueDate && Date.parse(c.dueDate) < now())
    const inState = (etat: string) => db.cas.filter(c => c.etat === etat).length
    const percent = (part: number, total: number) => (total ? round((part / total) * 100, 1) : 0)
    const outreach = db.communications.filter(m => m.templateId === OUTREACH)
    const sent = outreach.filter(m => m.status === 'Sent')
    const failed = outreach.filter(m => m.status === 'Failed').length
    const held = db.cas.filter(c => c.meetingAttendance === 'Held').length

    const eligible = new Set(
      db.alertes.filter(a => !a.resolue && NIVEAU_RANK[a.niveau] >= 2).map(a => a.etudiantId))
    const contacted = new Set(sent.map(m => db.cas.find(c => c.id === m.caseId)!.etudiantId))

    const hours = db.cas.flatMap(c => {
      const firstSent = sent.filter(m => m.caseId === c.id).map(m => Date.parse(m.envoyeLe!))
      const signals = db.alertes.filter(a => a.caseId === c.id).map(a => Date.parse(a.creeLe))
      return firstSent.length && signals.length ? [(Math.min(...firstSent) - Math.min(...signals)) / 3_600_000] : []
    }).sort((a, b) => a - b)
    const middle = Math.floor(hours.length / 2)
    const median = hours.length === 0 ? 0 : hours.length % 2 ? hours[middle] : (hours[middle - 1] + hours[middle]) / 2

    return {
      triageQueue: db.alertes.filter(a => !a.resolue && a.caseId === null).length,
      openCases: open.length,
      unassignedCases: open.filter(c => c.ownerId === null).length,
      escalatedCases: late.filter(c => c.priorite === 'Critical').length,
      overdueCases: late.length,
      failedEmails: db.communications.filter(m => m.status === 'Failed').length,
      needsContact: inState('Open'),
      emailPrepared: inState('InProgress'),
      meetingsScheduled: inState('WaitingStudent'),
      meetingsHeld: held,
      duplicateCasesPrevented: db.audit.filter(a => a.action === 'DuplicateCasePrevented').length,
      contactedEligiblePercent: percent([...eligible].filter(id => contacted.has(id)).length, eligible.size),
      emailDeliverySuccessPercent: percent(sent.length, sent.length + failed),
      meetingHeldPercent: percent(held, db.cas.filter(c => c.meetingScheduledFor).length),
      medianHoursRiskToEmail: round(median, 1),
    }
  }

  const triage: Handler = () => {
    const signals = byStudent(newestFirst(db.alertes.filter(a => !a.resolue && a.caseId === null)))
    return withStats([...signals.keys()].map(student)).map(({ etudiant: e, moyenne, absencesH, score }) => {
      const own = signals.get(e.id)!
      const maxNiveau = own.map(s => s.niveau).sort((a, b) => NIVEAU_RANK[b] - NIVEAU_RANK[a])[0]
      const openCase = db.cas.find(c => c.etudiantId === e.id && !isTerminal(c.etat))
      return {
        etudiantId: e.id, matricule: e.matricule, etudiantNom: `${e.prenom} ${e.nom}`, filiereId: e.filiereId,
        signalCount: own.length, maxNiveau,
        suggestedPriorite: suggestedPriorite(score, maxNiveau),
        scoreRisque: round(score, 2),
        moyenne: moyenne === null ? null : round(moyenne, 1),
        absencesH,
        resume: [
          `Risque ${Math.round(score * 100)}%`,
          ...(moyenne === null ? [] : [`moyenne ${round(moyenne, 1)}`]),
          ...(absencesH > 0 ? [`${absencesH}h d'absence`] : []),
          `${own.length} signal(s)`,
        ].join(' · '),
        openCaseId: openCase?.id ?? null,
        signals: own,
      }
    }).sort((a, b) =>
      b.scoreRisque - a.scoreRisque
      || NIVEAU_RANK[b.maxNiveau] - NIVEAU_RANK[a.maxNiveau]
      || b.signalCount - a.signalCount,
    ).slice(0, 50)
  }

  const predictionsSummary: Handler = ({ user }) => {
    const rows = withStats(activeStudents(user))
    const runs = new Map<string, { day: string; code: string; n: number; eleves: number }>()
    for (const p of db.predictions) {
      const e = student(p.etudiantId)
      if (e.desinscritLe) continue
      const day = p.creeLe.slice(0, 10)
      const code = filiereCode(e.filiereId)
      const run = runs.get(day + code) ?? { day, code, n: 0, eleves: 0 }
      run.n += 1
      if (NIVEAU_RANK[p.niveau] >= 2) run.eleves += 1
      runs.set(day + code, run)
    }
    return {
      kpis: {
        evalues: rows.length,
        risqueEleve: rows.filter(r => bucket(r.score) === 'eleve').length,
        risqueModere: rows.filter(r => bucket(r.score) === 'modere').length,
        auc: METRICS.auc,
        mlScored: rows.filter(r => r.predicted).length,
      },
      scatter: rows.flatMap(r =>
        r.moyenne ? [{ x: r.absencesH, y: round(r.moyenne, 2), r: bucket(r.score) }] : []).slice(0, 400),
      topARisque: topRisk(rows, 10),
      runs: [...runs.values()].sort((a, b) => b.day.localeCompare(a.day)).slice(0, 10).map(run => ({
        id: `PR-${run.day.slice(2).replace(/-/g, '')}-${run.code}`,
        // ISO, because the page parses this field as a date.
        date: run.day,
        filiere: run.code,
        etudiants: run.n,
        risqueEleve: run.eleves,
        modele: `XGBoost ${METRICS.modelVersion}`,
        auc: METRICS.auc,
        statut: 'OK',
      })),
    }
  }

  const batch: Handler = ({ user, body }) => {
    const { filiereCode: code, niveau } = (body ?? {}) as { filiereCode?: string; niveau?: string }
    const cohort = db.etudiants.filter(e =>
      !e.desinscritLe && (!code || filiereCode(e.filiereId) === code) && (!niveau || e.niveau === niveau))
    const notes = byStudent(db.notes)
    const absences = byStudent(db.absences)
    const annee = currentAcademicYear(new Date(now()))
    const result = { total: cohort.length, predicted: 0, failed: 0, skipped: 0, risqueEleve: 0 }

    for (const e of cohort) {
      const features = extractFeatures(notes.get(e.id) ?? [], absences.get(e.id) ?? [], annee)
      if (!features) {
        result.skipped += 1
        continue
      }
      const { probability } = explain(features)
      const level = predictedNiveau(probability)
      db.predictions.push({ etudiantId: e.id, score: probability, niveau: level, creeLe: isoNow() })
      result.predicted += 1
      if (NIVEAU_RANK[level] >= 2) {
        result.risqueEleve += 1
        raise(e.id, 'RisqueEchec', level, `Risque élevé détecté : ${level} (${Math.round(probability * 100)} %)`)
      }
    }
    audit(user, 'PredictionBatch',
      `Batch ${code ?? 'TOUS'}/${niveau ?? '—'} : ${result.predicted}/${result.total} prédits, ${result.risqueEleve} risque élevé`)
    return result
  }

  const featuresOf = (id: number, message: string) =>
    extractFeatures(
      db.notes.filter(n => n.etudiantId === activeStudent(id).id),
      db.absences.filter(a => a.etudiantId === id),
      currentAcademicYear(new Date(now())),
    ) ?? fail(422, message)

  const metrics: Handler = () => {
    const shared = {
      modelVersion: METRICS.modelVersion, trainedAt: new Date(trainedAt).toISOString(),
      source: 'computed', dataSource: 'synthetic', splitStrategy: 'grouped_student',
    }
    const { auc, f1, precision, recall } = METRICS
    const risk = { auc, f1, precision, recall, nSamples: 400, ...shared }
    return { ...risk, risk, forecast: { mae: 1.12, r2: 0.78, nSamples: 400, ...shared } }
  }

  const upsertStudent = (body: unknown, id: number | null) => {
    const { matricule, nom, prenom, email, filiereId, niveau, annee } = body as Etudiant
    if (db.etudiants.some(e => e.matricule === matricule && e.id !== id)) fail(409, `Matricule '${matricule}' déjà utilisé.`)
    if (!db.filieres.some(f => f.id === filiereId)) fail(400, `FiliereId ${filiereId} introuvable.`)
    return { matricule, nom, prenom, email: email || null, filiereId, niveau, annee }
  }
  const insertStudent = (fields: ReturnType<typeof upsertStudent>) => {
    const row: Etudiant = { id: nextId(), ...fields, creeLe: isoNow(), desinscritLe: null }
    db.etudiants.push(row)
    return row
  }

  const importStudents: Handler = ({ body }) => {
    const rows = body as { rowNumber: number; matricule: string; nom: string; prenom: string; email?: string; filiereCode: string; niveau: string; annee: string }[]
    const errors: { rowNumber: number; field: string; message: string }[] = []
    if (rows.length === 0) errors.push({ rowNumber: 0, field: 'file', message: 'Le fichier ne contient aucune ligne.' })
    const seen = new Set<string>()
    const valid = rows.map(row => {
      const error = (field: string, message: string) => errors.push({ rowNumber: row.rowNumber, field, message })
      const clean = {
        matricule: row.matricule.trim(), nom: row.nom.trim(), prenom: row.prenom.trim(),
        filiereCode: row.filiereCode.trim(), niveau: row.niveau.trim().toUpperCase(), annee: row.annee.trim(),
      }
      for (const [field, value] of Object.entries(clean)) if (!value) error(field, 'Champ obligatoire.')
      const matricule = clean.matricule.toLowerCase()
      if (matricule && seen.has(matricule)) error('matricule', 'Matricule dupliqué dans le fichier.')
      seen.add(matricule)
      if (db.etudiants.some(e => e.matricule.toLowerCase() === matricule)) error('matricule', 'Matricule déjà enregistré.')
      const filiere = db.filieres.find(f => f.code.toLowerCase() === clean.filiereCode.toLowerCase())
      if (clean.filiereCode && !filiere) error('filiereCode', 'Filière introuvable.')
      if (clean.niveau && !/^(CP[12]|CI[123])$/.test(clean.niveau)) error('niveau', 'Niveau invalide.')
      if (clean.annee && !/^\d{4}\/\d{4}$/.test(clean.annee)) error('annee', 'Format requis : YYYY/YYYY')
      const email = row.email?.trim() || null
      if (email && !/^[^@\s]+@[^@\s]+$/.test(email)) error('email', 'Adresse email invalide.')
      return { matricule: clean.matricule, nom: clean.nom, prenom: clean.prenom, niveau: clean.niveau, annee: clean.annee, email, filiereId: filiere?.id ?? 0 }
    })
    if (errors.length) throw new DemoHttpError(400, { message: 'Import refusé.', imported: 0, errors })
    valid.forEach(insertStudent)
    return { imported: valid.length, errors: [] }
  }

  /** Grades and absences belong to a module of the student's own filière and level. */
  const moduleForEntry = (user: Utilisateur, etudiantId: number, moduleId: number) => {
    const e = activeStudent(etudiantId)
    const module = found(db.modules.find(m => m.id === moduleId), 'Module introuvable.')
    if (!inCohort(e, module)) fail(400, "L'étudiant et le module doivent appartenir à la même filière et au même niveau.")
    if (!isStaff(user) && user.moduleId !== moduleId) fail(403, 'Accès refusé.')
    return module
  }

  const createCase: Handler = ({ user, body }) => {
    const dto = body as { etudiantId: number; motif: string; priorite?: string; ownerId?: number; dueDate?: string; alerteId?: number }
    const e = db.etudiants.find(x => x.id === dto.etudiantId) ?? fail(400, 'Étudiant introuvable.')
    const existing = db.cas.find(c => c.etudiantId === e.id && !isTerminal(c.etat))
    if (existing) {
      audit(user, 'DuplicateCasePrevented', `Doublon évité pour étudiant ${e.id}`)
      fail(409, 'Une intervention active existe déjà pour cet étudiant.', { existingCaseId: existing.id })
    }
    const defaultOwner = db.utilisateurs.find(u => u.role === 'Responsable')
    const c: Cas = {
      id: nextId(), etudiantId: e.id, filiereId: e.filiereId, motif: dto.motif, priorite: dto.priorite ?? 'Medium',
      etat: 'Open', ownerId: dto.ownerId ?? defaultOwner?.id ?? null, dueDate: dto.dueDate ?? null,
      outcome: null, resolutionSummary: null, followUpDate: null, meetingScheduledFor: null, meetingLocation: null,
      meetingAttendance: null, meetingHeldAt: null, creeLe: isoNow(), creeParId: user.id, clotureLe: null,
    }
    db.cas.push(c)
    addEvent(c.id, 'Created', c.motif, user)
    const alerte = db.alertes.find(a => a.id === dto.alerteId && a.etudiantId === e.id)
    if (alerte) {
      alerte.caseId = c.id
      addEvent(c.id, 'SignalLinked', `Alerte #${alerte.id} liée au cas.`, user)
    }
    audit(user, 'CreateCase', `Cas ouvert pour étudiant ${e.id}`)
    return presentCase(c)
  }

  /** The platform scans every grade under 10; on a school seeded all at once that would raise over a thousand alerts. */
  const alarmingNotes = (annee: string) =>
    db.notes.filter(n => n.annee === annee && n.noteFinal !== null && n.noteFinal < 6.5)

  const transition: Handler = ({ user, ids, body }) => {
    const c = caseFor(ids[0], user)
    const dto = body as { etat: string; outcome?: string; resolutionSummary?: string; followUpDate?: string; raison?: string; ownerId?: number }
    const ownerId = dto.ownerId ?? c.ownerId ?? (dto.etat === 'InProgress' ? user.id : null)
    const outcome = dto.outcome ?? c.outcome
    const resolutionSummary = dto.resolutionSummary ?? c.resolutionSummary
    const from = c.etat
    const refused = transitionError(from, dto.etat, {
      hasOwner: ownerId !== null,
      hasOutcome: Boolean(outcome?.trim() && resolutionSummary?.trim()),
      hasReason: Boolean(dto.raison?.trim()),
      monitoringComplete: !c.followUpDate || Date.parse(c.followUpDate) <= now(),
      meetingHeld: c.meetingAttendance === 'Held',
    })
    if (refused) fail(400, refused)

    if (dto.etat === 'Resolved') Object.assign(c, { outcome, resolutionSummary, followUpDate: dto.followUpDate ?? null })
    if (dto.etat === 'Closed') c.clotureLe = isoNow()
    Object.assign(c, { ownerId, etat: dto.etat })
    addEvent(c.id, isTerminal(from) && dto.etat === 'InProgress' ? 'Reopened' : 'StateChanged',
      `${from} → ${dto.etat}${dto.raison ? ` — ${dto.raison}` : ''}`, user)
    audit(user, 'TransitionCase', `${from} → ${dto.etat}`)
  }

  const createDraft: Handler = ({ user, ids, body }) => {
    const c = caseFor(ids[0], user)
    const dto = body as { subject: string; body: string }
    const email = student(c.etudiantId).email ?? fail(400, "L'étudiant ne possède pas d'adresse email.")
    if (db.communications.some(m => m.caseId === c.id && m.templateId === OUTREACH && m.status === 'Draft'))
      fail(409, 'Un brouillon ou un envoi en attente existe déjà pour cette intervention.')
    const reschedule = c.etat === 'WaitingStudent' && ['Absent', 'Cancelled'].includes(c.meetingAttendance ?? '')
    if (c.etat !== 'Open' && c.etat !== 'InProgress' && !reschedule)
      fail(400, "L'état actuel du cas ne permet pas de préparer une invitation.")
    if (reschedule) Object.assign(c, { meetingScheduledFor: null, meetingLocation: null, meetingAttendance: null, meetingHeldAt: null })
    c.etat = 'InProgress'
    const row = addCommunication(c.id, user, {
      destinataire: email, templateId: OUTREACH, sujet: dto.subject.trim(), corps: dto.body.trim(), status: 'Draft',
    })
    addEvent(c.id, 'EmailDraftCreated', row.sujet, user)
    audit(user, 'EmailDraftCreated', row.sujet)
    return row
  }

  const sendDraft: Handler = ({ user, ids: [caseId, commId], body }) => {
    const row = communication(caseId, commId, 'Brouillon introuvable.')
    if (row.status !== 'Draft') fail(400, 'Cet email a déjà été traité.')
    const c = caseFor(caseId, user)
    const { scheduledFor, location } = body as { scheduledFor: string; location: string }
    if (c.etat !== 'InProgress') fail(400, "L'intervention doit être en cours pour envoyer l'invitation.")
    if (Date.parse(scheduledFor) <= now()) fail(400, 'La date du rendez-vous doit être dans le futur.')
    if (!location.trim()) fail(400, 'Le lieu du rendez-vous est requis.')
    Object.assign(c, { meetingScheduledFor: new Date(scheduledFor).toISOString(), meetingLocation: location.trim(), etat: 'WaitingStudent' })
    Object.assign(row, { status: 'Sent', envoyeLe: isoNow() })
    const when = new Date(scheduledFor).toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'short' })
    addEvent(c.id, 'MeetingScheduled', `Rendez-vous le ${when} — ${c.meetingLocation}`, user)
    addEvent(c.id, 'EmailSent', row.sujet, user)
    audit(user, 'EmailSent', row.sujet)
  }

  const recordMeeting: Handler = ({ user, ids, body }) => {
    const c = caseFor(ids[0], user)
    const dto = body as { attendance: string; heldAt?: string; outcome?: string; summary?: string }
    if (!['Held', 'Absent', 'Cancelled'].includes(dto.attendance)) fail(400, 'Présence invalide.')
    if (c.etat !== 'WaitingStudent') fail(400, 'Aucun rendez-vous en attente pour cette intervention.')
    if (dto.attendance === 'Held') {
      if (!dto.heldAt || Date.parse(dto.heldAt) > now() || !dto.outcome?.trim() || !dto.summary?.trim())
        fail(400, 'La date, le résultat et le résumé sont requis.')
      Object.assign(c, {
        meetingHeldAt: dto.heldAt, outcome: dto.outcome, resolutionSummary: dto.summary, etat: 'Resolved',
      })
      addEvent(c.id, 'MeetingHeld', dto.summary!, user)
    } else {
      c.meetingHeldAt = null
      if (dto.attendance === 'Absent') addEvent(c.id, 'MeetingAbsent', 'Étudiant absent au rendez-vous.', user)
      else addEvent(c.id, 'MeetingCancelled', 'Rendez-vous annulé.', user)
    }
    c.meetingAttendance = dto.attendance
    audit(user, `Meeting${dto.attendance}`, dto.summary ?? '')
  }

  const sendTemplate: Handler = ({ user, ids, body }) => {
    const c = caseFor(ids[0], user)
    const template = EMAIL_TEMPLATES.find(t => t.id === (body as { templateId: string }).templateId)
      ?? fail(400, "Modèle d'email inconnu.")
    const e = student(c.etudiantId)
    const values = { Prenom: e.prenom, Nom: e.nom, Matricule: e.matricule }
    const row = addCommunication(c.id, user, {
      destinataire: e.email ?? fail(400, "L'étudiant n'a pas d'adresse email."), templateId: template.id,
      sujet: fill(template.sujet, values), corps: fill(template.corps, values), status: 'Sent',
    })
    addEvent(c.id, 'EmailSent', row.sujet, user)
    return row
  }

  const followUps: Handler = ({ user }) => {
    const module = moduleOf(user)
    if (!module) return []
    return newestFirst(db.cas.filter(c => inCohort(student(c.etudiantId), module))).slice(0, 100).map(c => {
      const notes = newestFirst(db.events.filter(e => e.caseId === c.id && e.type === 'Note' && !e.isPrivate))
      const own = notes.filter(n => n.utilisateurId === user.id)
      const treated = isTerminal(c.etat) || own.some(n => n.contenu?.startsWith(TREATED))
      const followed = c.etat !== 'Open' || own.length > 0
      const e = student(c.etudiantId)
      return {
        caseId: c.id, etudiantId: e.id, studentName: `${e.nom} ${e.prenom}`, motif: c.motif, priority: c.priorite,
        column: treated ? 'Traite' : followed ? 'En suivi' : 'A voir',
        lastAction: notes[0]?.contenu?.replace(TREATED, '').replace(REQUESTED, '').trim() || null,
        creeLe: c.creeLe,
      }
    })
  }

  const createReport: Handler = async ({ user, body }) => {
    const dto = body as ReportRequest
    if (!isStaff(user) && dto.filiereCode !== moduleOf(user)?.filiereCode) fail(403, 'Accès refusé.')
    const createdAt = isoNow()
    const scores = latestScores()
    const report = buildReport(db, dto, {
      moduleId: isStaff(user) ? null : user.moduleId,
      scoreOf: (e, moyenne, absencesH) => scores.get(e.id)?.score ?? heuristicScore(moyenne, absencesH),
      now: now(),
    }) ?? fail(400, `Template inconnu : ${dto.templateId}`)
    if (!REPORT_FORMATS.includes(dto.format)) fail(400, `Format non supporté : ${dto.format}`)
    audit(user, 'RapportGenere', `${report.title} (${dto.format})`)
    const row = {
      id: nextId(), templateId: dto.templateId, titre: report.title, format: dto.format,
      filiereCode: dto.filiereCode, periode: dto.periode, auteurId: user.id, auteurNom: nom(user),
      creeLe: createdAt, contenu: await renderReport(report, dto.format),
    }
    db.rapports.push(row)
    return presentReport(row)
  }
  const presentReport = ({ id, templateId, titre, format, filiereCode, periode, auteurNom, creeLe, contenu }: (typeof db.rapports)[number]) =>
    ({ id, templateId, titre, format, filiereCode, periode, auteurNom, creeLe, taille: contenu.size })
  const ownReports = (user: Utilisateur) => db.rapports.filter(r => isStaff(user) || r.auteurId === user.id)

  // Patterns use `:id` for numbers; the matched numbers arrive in `ids`.
  const routes: [method: string, pattern: string, roles: Role[], handler: Handler][] = [
    ['GET', '/dashboard/summary', ALL, summary],
    ['GET', '/dashboard/interventions', STAFF, interventionKpis],
    ['GET', '/dashboard/activity', ALL, ({ user, query }) =>
      isStaff(user) ? newestFirst(db.audit).slice(0, Number(query.get('limit') ?? 12)) : []],

    ['GET', '/etudiants/with-stats', ALL, ({ user }) =>
      withStats(activeStudents(user)).map(({ etudiant, finals, moyenne, absencesH, score }) => {
        const filiere = db.filieres.find(f => f.id === etudiant.filiereId)!
        const rounded = round(moyenne ?? 0, 2)
        return {
          ...etudiant, nomComplet: `${etudiant.prenom} ${etudiant.nom}`,
          filiereCode: filiere.code, filiereIntitule: filiere.intitule,
          moyenne: rounded, absences: absencesH,
          modulesValides: finals.filter(n => n >= 10).length, modulesTotal: finals.length,
          scoreRisque: round(score, 3), risque: bucket(score), statut: statutLabel(rounded),
        }
      })],
    ['GET', '/etudiants/:id/notes', ALL, ({ user, ids }) => {
      const e = activeStudent(ids[0])
      const seen = new Set<number>()
      return db.notes
        .filter(n => n.etudiantId === e.id && (isStaff(user) || n.moduleId === user.moduleId))
        .sort((a, b) => b.annee.localeCompare(a.annee) || b.semestre.localeCompare(a.semestre) || a.moduleId - b.moduleId)
        .filter(n => !seen.has(n.moduleId) && seen.add(n.moduleId))
        .map(n => {
          const module = db.modules.find(m => m.id === n.moduleId)!
          return {
            moduleId: module.id, code: module.code, nom: module.nom, semestre: n.semestre, annee: n.annee,
            coef: module.coefficient, cc: n.noteTD, tp: n.noteTP, exam: n.noteExamen, finale: n.noteFinal,
            valide: n.noteFinal !== null && n.noteFinal >= 10,
          }
        })
    }],
    ['POST', '/etudiants/import', STAFF, importStudents],
    ['POST', '/etudiants', STAFF, ({ body }) => insertStudent(upsertStudent(body, null))],
    ['PUT', '/etudiants/:id', STAFF, ({ ids, body }) => {
      Object.assign(activeStudent(ids[0]), upsertStudent(body, ids[0]))
    }],
    ['DELETE', '/etudiants/:id', ['Admin'], ({ ids }) => { activeStudent(ids[0]).desinscritLe = isoNow() }],

    ['GET', '/filieres', ALL, ({ query }) => paginate(db.filieres, query)],
    ['GET', '/modules', ALL, ({ query }) => paginate(db.modules, query)],

    ['PUT', '/notes/upsert', TEACHING, ({ user, body }) => {
      const dto = body as Omit<Note, 'id'>
      const module = moduleForEntry(user, dto.etudiantId, dto.moduleId)
      if (dto.semestre !== module.semestre)
        fail(400, `Le semestre de la note (${dto.semestre}) ne correspond pas au semestre du module (${module.semestre}).`)
      const existing = db.notes.find(n =>
        n.etudiantId === dto.etudiantId && n.moduleId === dto.moduleId && n.annee === dto.annee && n.semestre === dto.semestre)
      const { noteTD, noteTP, noteExamen, noteFinal, etudiantId, moduleId, annee, semestre } = dto
      const note = existing ?? { id: nextId(), etudiantId, moduleId, annee, semestre, noteTD, noteTP, noteExamen, noteFinal }
      if (existing) Object.assign(existing, { noteTD, noteTP, noteExamen, noteFinal })
      else db.notes.push(note)
      checkNote(note)
      return { id: note.id, created: !existing }
    }],
    ['GET', '/absences/etudiant/:id', ALL, ({ user, ids }) =>
      db.absences
        .filter(a => a.etudiantId === ids[0] && (isStaff(user) || a.moduleId === user.moduleId))
        .sort((a, b) => b.dateAbsence.localeCompare(a.dateAbsence))],
    ['POST', '/absences', TEACHING, ({ user, body }) => {
      const dto = body as { etudiantId: number; moduleId: number; nombreHeures: number; justifiee: boolean; dateAbsence: string }
      moduleForEntry(user, dto.etudiantId, dto.moduleId)
      const row = {
        id: nextId(), etudiantId: dto.etudiantId, moduleId: dto.moduleId, nombreHeures: Number(dto.nombreHeures),
        justifiee: dto.justifiee, dateAbsence: new Date(dto.dateAbsence).toISOString(), creeLe: isoNow(),
      }
      db.absences.push(row)
      checkAbsences(row.etudiantId)
      return row
    }],

    ['GET', '/alertes', STAFF, ({ query }) => {
      const resolue = query.get('resolue')
      const rows = db.alertes.filter(a => resolue === null || String(a.resolue) === resolue)
      const page = paginate(newestFirst(rows), query)
      return {
        ...page,
        items: page.items.map(a => {
          const e = student(a.etudiantId)
          const semestres = db.notes.filter(n => n.etudiantId === e.id).map(n => n.semestre).sort()
          return {
            ...a,
            etudiant: {
              id: e.id, matricule: e.matricule, nom: e.nom, prenom: e.prenom, nomComplet: `${e.prenom} ${e.nom}`,
              filiere: filiereCode(e.filiereId), niveau: e.niveau, semestre: semestres[semestres.length - 1] ?? null,
            },
          }
        }),
      }
    }],
    ['GET', '/alertes/stats', STAFF, () => {
      const parType: Record<string, number> = {}
      for (const a of db.alertes) if (!a.resolue) parType[a.type] = (parType[a.type] ?? 0) + 1
      const active = sum(Object.values(parType))
      return { active, resolue: db.alertes.length - active, total: db.alertes.length, parType }
    }],
    ['GET', '/alertes/triage', STAFF, triage],
    ['POST', '/alertes', ['Admin'], ({ body }) => {
      const dto = body as { etudiantId: number; type: string; niveau: string; message: string }
      if (!['RisqueEchec', 'AbsenceExcessive', 'NoteFaible', 'Abandon'].includes(dto.type)) fail(400, "Type d'alerte invalide.")
      if (!(dto.niveau in NIVEAU_RANK)) fail(400, "Niveau d'alerte invalide.")
      const e = found(db.etudiants.find(x => x.id === dto.etudiantId), 'Etudiant introuvable.')
      const alerte: Alerte = {
        id: nextId(), etudiantId: e.id, moduleId: null, type: dto.type, niveau: dto.niveau, message: dto.message,
        resolue: false, creeLe: isoNow(), resolueeLe: null, resolueeParId: null, caseId: null, motifTriage: null,
      }
      db.alertes.push(alerte)
      return alerte
    }],
    ['PATCH', '/alertes/batch-resolve', STAFF, ({ user, body }) => {
      const { ids } = body as { ids?: number[] }
      if (!ids?.length) fail(400, 'Aucun ID fourni.')
      const rows = db.alertes.filter(a => ids!.includes(a.id) && !a.resolue)
      rows.forEach(a => resolve(a, user))
      return { resolved: rows.length }
    }],
    ['PATCH', '/alertes/:id/resoudre', STAFF, ({ user, ids }) => {
      resolve(found(db.alertes.find(a => a.id === ids[0]), 'Alerte introuvable.'), user)
    }],
    ['PATCH', '/alertes/:id/dismiss', STAFF, ({ user, ids, body }) => {
      const alerte = found(db.alertes.find(a => a.id === ids[0]), 'Alerte introuvable.')
      if (alerte.caseId !== null) fail(400, 'Signal déjà lié à un cas ; impossible de le rejeter.')
      resolve(alerte, user)
      alerte.motifTriage = (body as { raison: string }).raison
    }],

    ['GET', '/predictions/summary', STAFF, predictionsSummary],
    ['GET', '/predictions/metrics', STAFF, metrics],
    ['POST', '/predictions/batch', STAFF, batch],
    ['POST', '/predictions/retrain', ['Admin'], ({ user }) => {
      trainedAt = now()
      audit(user, 'MlRetrain', 'Modèles réentraînés')
      return { status: 'ok', message: 'All models retrained and reloaded.' }
    }],
    ['GET', '/predictions/explain/:id', ALL, ({ ids }) =>
      explain(featuresOf(ids[0], "Données insuffisantes pour l'explication SHAP."))],
    ['GET', '/predictions/forecast/:id', ALL, ({ ids }) => ({
      notePredite: forecast(featuresOf(ids[0], 'Données insuffisantes pour la prévision.')),
    })],

    ['GET', '/intervention-cases', ALL, ({ user, query }) => {
      const etat = query.get('etat')
      const etudiantId = query.get('etudiantId')
      const page = paginate(newestFirst(db.cas.filter(c =>
        (!etat || c.etat === etat) && (!etudiantId || c.etudiantId === Number(etudiantId)) && canSee(user, student(c.etudiantId)),
      )), query)
      return { ...page, items: page.items.map(presentCase) }
    }],
    ['POST', '/intervention-cases', STAFF, createCase],
    ['GET', '/intervention-cases/:id', ALL, ({ user, ids }) => {
      const c = caseFor(ids[0], user)
      return {
        ...presentCase(c),
        events: newestFirst(db.events.filter(e => e.caseId === c.id && (isStaff(user) || !e.isPrivate))),
      }
    }],
    ['PATCH', '/intervention-cases/:id/transition', STAFF, transition],
    ['GET', '/intervention-cases/:id/notes', ALL, ({ user, ids }) => {
      const c = caseFor(ids[0], user)
      return newestFirst(db.events.filter(e => e.caseId === c.id && e.type === 'Note' && (isStaff(user) || !e.isPrivate)))
    }],
    ['POST', '/intervention-cases/:id/notes', ALL, ({ user, ids, body }) => {
      const { contenu, isPrivate } = body as { contenu: string; isPrivate: boolean }
      return addEvent(caseFor(ids[0], user).id, 'Note', contenu, user, isStaff(user) && isPrivate)
    }],
    ['GET', '/intervention-cases/:id/communications', ALL, ({ user, ids }) => {
      const c = caseFor(ids[0], user)
      return newestFirst(db.communications.filter(m => m.caseId === c.id))
    }],
    ['POST', '/intervention-cases/:id/communications', STAFF, sendTemplate],
    ['POST', '/intervention-cases/:id/communications/:id/retry', STAFF, ({ user, ids: [caseId, commId] }) => {
      const row = communication(caseId, commId, 'Communication introuvable.')
      if (row.status !== 'Failed') fail(400, 'Seules les communications échouées peuvent être renvoyées.')
      Object.assign(row, { status: 'Sent', erreur: null, envoyeLe: isoNow() })
      addEvent(caseId, 'EmailSent', row.sujet, user)
    }],
    ['POST', '/intervention-cases/:id/outreach/draft', STAFF, createDraft],
    ['PUT', '/intervention-cases/:id/outreach/draft/:id', STAFF, ({ user, ids: [caseId, commId], body }) => {
      const row = communication(caseId, commId, 'Brouillon introuvable.')
      if (row.status !== 'Draft') fail(400, 'Seul un brouillon peut être modifié.')
      const dto = body as { subject: string; body: string }
      Object.assign(row, { sujet: dto.subject.trim(), corps: dto.body.trim() })
      addEvent(caseId, 'EmailDraftEdited', row.sujet, user)
    }],
    ['POST', '/intervention-cases/:id/outreach/draft/:id/send', STAFF, sendDraft],
    ['POST', '/intervention-cases/:id/outreach/meeting-result', STAFF, recordMeeting],
    ['POST', '/outreach/draft', STAFF, ({ body }) => {
      const { firstName, scheduledFor, location } = body as { firstName: string; scheduledFor: string; location: string }
      const template = EMAIL_TEMPLATES.find(t => t.id === 'meeting_outreach')!
      const date = new Date(scheduledFor)
      return {
        subject: template.sujet,
        body: fill(template.corps, {
          Prenom: firstName, Location: location,
          Date: date.toLocaleDateString('fr-FR'),
          Time: date.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' }),
        }).replace(' ,', ','),
      }
    }],
    ['GET', '/email-templates', STAFF, () => EMAIL_TEMPLATES],

    ['GET', '/enseignant/mon-module', TEACHING, ({ user }) => {
      const m = moduleOf(user)
      return m && {
        moduleId: m.id, moduleCode: m.code, moduleNom: m.nom, semestre: m.semestre, coefficient: m.coefficient,
        filiereId: m.filiereId, filiereCode: m.filiereCode,
        filiereIntitule: db.filieres.find(f => f.id === m.filiereId)!.intitule, niveau: m.niveau,
      }
    }],
    ['GET', '/enseignant/mes-etudiants', TEACHING, ({ user }) =>
      moduleOf(user) === null ? [] : activeStudents(user)
        .sort((a, b) => a.nom.localeCompare(b.nom) || a.prenom.localeCompare(b.prenom))
        .map(e => ({ ...e, nomComplet: `${e.nom} ${e.prenom}` }))],
    ['GET', '/enseignant/suivi', TEACHING, followUps],
    ['POST', '/enseignant/suivi/:id/observation', TEACHING, c => addTeacherNote(c, null, null)],
    ['POST', '/enseignant/suivi/:id/treated', TEACHING, c => addTeacherNote(c, TREATED, "Traite par l'enseignant.")],
    ['POST', '/enseignant/suivi/:id/request-intervention', TEACHING, c =>
      addTeacherNote(c, REQUESTED, "Intervention demandee par l'enseignant.")],

    ['GET', '/rapports', ALL, ({ user }) => newestFirst(ownReports(user)).slice(0, 50).map(presentReport)],
    ['POST', '/rapports', ALL, createReport],
    ['GET', '/rapports/:id/download', ALL, ({ user, ids }) =>
      found(ownReports(user).find(r => r.id === ids[0]), 'Rapport introuvable.').contenu],

    ['GET', '/utilisateurs', ['Admin'], ({ query }) => paginate(db.utilisateurs, query)],
    ['POST', '/utilisateurs', ['Admin'], ({ body }) => {
      const dto = body as { nom: string; prenom: string; email: string; role: string; moduleId?: number | null }
      if (db.utilisateurs.some(u => u.email === dto.email)) fail(409, `Email '${dto.email}' déjà utilisé.`)
      if (dto.role === 'Enseignant' && !dto.moduleId) fail(400, 'ModuleId est requis pour le rôle Enseignant.')
      const row: Utilisateur = {
        id: nextId(), nom: dto.nom, prenom: dto.prenom, email: dto.email, role: dto.role, estActif: true,
        creeLe: isoNow(), moduleId: dto.role === 'Enseignant' ? dto.moduleId! : null,
      }
      db.utilisateurs.push(row)
      return row
    }],
    ['POST', '/admin/sync-dw', ['Admin'], () => ({ message: 'Synchronisation DW terminée.', timestamp: isoNow() })],
    ['POST', '/admin/generate-alerts', ['Admin'], () => {
      const active = new Set(db.etudiants.filter(e => !e.desinscritLe).map(e => e.id))
      const notes = alarmingNotes(currentAcademicYear(new Date(now()))).filter(n => active.has(n.etudiantId) && checkNote(n)).length
      const absences = [...active].filter(checkAbsences).length
      return {
        message: `Scan terminé : ${notes} alerte(s) NoteFaible, ${absences} alerte(s) AbsenceExcessive créées.`,
        notes, absences, timestamp: isoNow(),
      }
    }],
  ]
  const compiled = routes.map(([method, pattern, roles, handler]) => ({
    method, roles, handler, regex: new RegExp(`^${pattern.replace(/:id/g, '(\\d+)')}$`),
  }))

  const login = (body: unknown) => {
    const { email } = body as { email: string }
    const user = db.utilisateurs.find(u => u.email === email) ?? fail(401, 'Email ou mot de passe incorrect.')
    const token = `${TOKEN_PREFIX}${user.id}`
    return {
      token, refreshToken: token, expiration: new Date(now() + DAY).toISOString(),
      role: user.role, email: user.email, nomComplet: nom(user),
    }
  }

  const handle = (request: DemoRequest): unknown => {
    if (request.path === '/auth/login') return login(request.body)
    // Sent as the session ends, already without its token. A 401 here would reach
    // the client late and sign out whichever profile was opened next.
    if (request.path === '/auth/logout' || request.path === '/copilot/session') return null
    const user = db.utilisateurs.find(u => `${TOKEN_PREFIX}${u.id}` === request.token) ?? fail(401, 'Non authentifié.')
    for (const route of compiled) {
      const match = route.method === request.method && route.regex.exec(request.path)
      if (!match) continue
      if (!route.roles.includes(user.role as Role)) fail(403, 'Accès refusé.')
      return route.handler({
        user, ids: match.slice(1).map(Number), query: request.query ?? new URLSearchParams(), body: request.body,
      })
    }
    return fail(404, `La démo ne répond pas à ${request.method} ${request.path}.`)
  }

  // ── The story so far ───────────────────────────────────────────────────────

  const [admin, responsable, enseignant] = db.utilisateurs
  const at = (daysAgo: number, user: Utilisateur, method: string, path: string, body?: unknown) => {
    replayAt = realNow() - daysAgo * DAY
    const answer = handle({ method, path, body, token: `${TOKEN_PREFIX}${user.id}` })
    replayAt = null
    return answer
  }

  const seedAlerts = () => {
    for (const [i, e] of db.etudiants.entries()) {
      replayAt = realNow() - (22 + (i % 9)) * DAY
      checkAbsences(e.id)
    }
    // Recent grades only: the platform raises these as teachers enter them.
    const annee = currentAcademicYear(new Date(realNow()))
    for (const [i, note] of alarmingNotes(annee).filter((_, i) => i % 4 === 0).entries()) {
      replayAt = realNow() - (0.2 + (i % 13) * 0.9) * DAY
      checkNote(note)
    }
    replayAt = null
  }

  const seedCases = () => {
    const ranked = topRisk(withStats(db.etudiants), db.etudiants.length)
    const cohort = ranked.filter(r => r.filiere === 'IA' && r.niveau === 'CI2')
    const others = ranked.filter(r => !cohort.includes(r))
    const inDays = (days: number) => new Date(realNow() + days * DAY).toISOString()
    /** Mid-morning on a working day: weekends move further from today, so past meetings stay past. */
    const meetingAt = (days: number) => {
      const day = new Date(realNow() + days * DAY)
      while (day.getUTCDay() % 6 === 0) day.setUTCDate(day.getUTCDate() + Math.sign(days))
      return new Date(day.setUTCHours(9, 30, 0, 0)).toISOString()
    }

    const open = (daysAgo: number, target: { id: number }, motif: string, priorite: string, dueInDays?: number) => {
      const alerte = db.alertes.find(a => a.etudiantId === target.id && !a.resolue
        && Date.parse(a.creeLe) < realNow() - daysAgo * DAY)
      const c = at(daysAgo, responsable, 'POST', '/intervention-cases', {
        etudiantId: target.id, motif, priorite, alerteId: alerte?.id,
        dueDate: dueInDays === undefined ? undefined : inDays(dueInDays),
      }) as { id: number }
      return `/intervention-cases/${c.id}`
    }
    const draft = (daysAgo: number, path: string, target: { nomComplet: string }, meetingInDays: number, location: string) => {
      const firstName = target.nomComplet.split(' ')[0]
      const text = at(daysAgo, responsable, 'POST', '/outreach/draft', { firstName, scheduledFor: meetingAt(meetingInDays), location })
      return (at(daysAgo, responsable, 'POST', `${path}/outreach/draft`, text) as { id: number }).id
    }
    const invite = (daysAgo: number, path: string, target: { nomComplet: string }, meetingInDays: number, location: string) => {
      const id = draft(daysAgo, path, target, meetingInDays, location)
      at(daysAgo - 0.1, responsable, 'POST', `${path}/outreach/draft/${id}/send`, { scheduledFor: meetingAt(meetingInDays), location })
    }
    const held = (daysAgo: number, path: string, meetingInDays: number, outcome: string, summary: string) =>
      at(daysAgo, responsable, 'POST', `${path}/outreach/meeting-result`, { attendance: 'Held', heldAt: meetingAt(meetingInDays), outcome, summary })

    // The teacher's own cohort: one card per stage of the follow-up board.
    open(1.6, cohort[0], 'Moyenne en baisse et absences répétées', 'High', 6)
    let path = open(4.2, cohort[1], 'Résultats insuffisants en Deep Learning', 'High', 5)
    draft(3.1, path, cohort[1], 4, 'Salle B12')
    at(2.4, enseignant, 'POST', `${path}/notes`, { contenu: 'Participe bien en TP mais décroche sur la partie théorique.', isPrivate: false })
    path = open(8.3, cohort[2], 'Risque de décrochage au semestre 7', 'Medium', 9)
    invite(6.8, path, cohort[2], 2.2, 'Bureau de la scolarité')
    path = open(19.4, cohort[3], 'Absences non justifiées en début de semestre', 'Medium')
    invite(17.9, path, cohort[3], -13.2, 'Salle B12')
    held(12, path, -13.2, 'Improved', 'Plan de rattrapage accepté, assiduité rétablie depuis deux semaines.')

    open(9.1, others[0], 'Score de risque critique et moyenne sous 8', 'Critical', -1.5)
    open(0.8, others[1], "Cumul d'absences non justifiées", 'High', 7)
    path = open(5.7, others[2], 'Échecs dans plusieurs modules', 'High', 3)
    draft(4.6, path, others[2], 5, 'Salle A04')
    path = open(7.6, others[3], 'Risque élevé détecté par le modèle', 'Critical', 4)
    invite(6.2, path, others[3], 1.1, 'Bureau du responsable')
    path = open(12.5, others[4], 'Absences et notes en baisse', 'High', 2)
    invite(11.3, path, others[4], -5.1, 'Salle A04')
    at(4, responsable, 'POST', `${path}/outreach/meeting-result`, { attendance: 'Absent' })
    path = open(16.2, others[5], 'Difficultés en mathématiques', 'Medium', 12)
    at(15.8, responsable, 'PATCH', `${path}/transition`, { etat: 'InProgress' })
    at(12.1, responsable, 'PATCH', `${path}/transition`, { etat: 'Monitoring' })
    at(12, admin, 'POST', `${path}/notes`, { contenu: 'Tutorat mis en place avec un étudiant de CI3.', isPrivate: true })
    path = open(27.3, others[6], 'Moyenne sous 10 sur deux semestres', 'High')
    invite(25.9, path, others[6], -21.4, 'Bureau de la scolarité')
    held(20.2, path, -21.4, 'Stable', 'Réorientation écartée, soutien hebdomadaire pendant un mois.')
    at(8.4, responsable, 'PATCH', `${path}/transition`, { etat: 'Closed' })

    const mail = at(5.5, responsable, 'POST', `${open(6.1, others[7], 'Assiduité à surveiller', 'Medium', 8)}/communications`, {
      templateId: 'absence_warning',
    }) as { id: number }
    const failed = db.communications.find(m => m.id === mail.id)!
    Object.assign(failed, { status: 'Failed', envoyeLe: null, erreur: 'Boîte de réception pleine (552).' })
    Object.assign(db.events.find(e => e.type === 'EmailSent' && e.caseId === failed.caseId)!, {
      type: 'EmailFailed', contenu: 'Échec : Avertissement — absences répétées',
    })
  }

  seedAlerts()
  at(29, admin, 'POST', '/predictions/batch', {})
  at(16.3, responsable, 'POST', '/predictions/batch', { filiereCode: 'EPSI' })
  at(9.4, responsable, 'POST', '/predictions/batch', { filiereCode: 'IRSI' })
  at(2.3, admin, 'POST', '/predictions/batch', { filiereCode: 'IA' })
  seedCases()
  for (const a of db.alertes.filter((a, i) => a.caseId === null && i % 5 === 2)) {
    at(Math.max(0.1, (realNow() - Date.parse(a.creeLe)) / DAY - 1.5), responsable, 'PATCH', `/alertes/${a.id}/resoudre`)
  }
  const annee = currentAcademicYear(new Date(realNow()))
  void at(6.4, responsable, 'POST', '/rapports', { templateId: 'risque', format: 'PDF', filiereCode: 'TOUS', periode: `Semestre 7 · ${annee}` })
  void at(3.2, admin, 'POST', '/rapports', { templateId: 'absences', format: 'CSV', filiereCode: 'EPSI', periode: `Semestre 1 · ${annee}` })
  void at(1.4, enseignant, 'POST', '/rapports', { templateId: 'notes', format: 'PDF', filiereCode: 'IA', periode: `Semestre 7 · ${annee}` })

  return { handle }
}
