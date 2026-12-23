import { beforeEach, describe, expect, it } from 'vitest'
import type { CaseCommunication, InterventionCase, InterventionKpis, TeacherFollowUpCard, TriageGroup } from '../services/interventions'
import { createBackend, DemoHttpError } from './backend'

const NOW = Date.UTC(2026, 11, 23, 10)
const ADMIN = 'samira.bennis@eniad.example'
const RESPONSABLE = 'karim.lahlou@eniad.example'
const ENSEIGNANT = 'hicham.berrada@eniad.example'

let backend: ReturnType<typeof createBackend>
beforeEach(() => { backend = createBackend(() => NOW) })

const as = (email: string) => {
  const { token } = backend.handle({ method: 'POST', path: '/auth/login', body: { email } }) as { token: string }
  return <T>(method: string, url: string, body?: unknown) => {
    const { pathname, searchParams } = new URL(url, 'http://demo')
    return backend.handle({ method, path: pathname, query: searchParams, body, token }) as T
  }
}
const refusal = (run: () => unknown) => {
  try {
    run()
  } catch (error) {
    if (error instanceof DemoHttpError) return { status: error.status, ...error.data }
    throw error
  }
  throw new Error('expected a refusal')
}

interface Student { id: number; filiereCode: string; niveau: string; scoreRisque: number; risque: string; moyenne: number }
interface Summary {
  kpis: { nbEtudiants: number; alertesActives: number; moyGlobaleDelta: number }
  riskBreakdown: { n: number }[]
  moyenneDistribution: { n: number }[]
}

describe('demo backend', () => {
  it('starts from the same school on every visit', () => {
    const first = as(ADMIN)('GET', '/etudiants/with-stats')
    backend = createBackend(() => NOW)
    expect(as(ADMIN)('GET', '/etudiants/with-stats')).toEqual(first)
  })

  it('starts on any day of the year', () => {
    // One day a month, on a different date and weekday each time.
    for (let month = 0; month < 12; month++) {
      expect(() => createBackend(() => Date.UTC(2027, month, 1 + ((month * 11) % 28), 3))).not.toThrow()
    }
  })

  it('opens on a school where every risk level and every intervention stage has someone', () => {
    const admin = as(ADMIN)
    const summary = admin<Summary>('GET', '/dashboard/summary?period=S2')
    expect(summary.kpis.nbEtudiants).toBe(300)
    for (const level of summary.riskBreakdown) expect(level.n).toBeGreaterThan(20)
    expect(summary.moyenneDistribution.reduce((n, b) => n + b.n, 0)).toBe(300)

    const kpis = admin<InterventionKpis>('GET', '/dashboard/interventions')
    for (const stage of ['needsContact', 'emailPrepared', 'meetingsScheduled', 'meetingsHeld', 'escalatedCases', 'failedEmails'] as const) {
      expect(kpis[stage], stage).toBeGreaterThan(0)
    }
    const columns = as(ENSEIGNANT)<TeacherFollowUpCard[]>('GET', '/enseignant/suivi').map(card => card.column)
    expect(new Set(columns)).toEqual(new Set(['A voir', 'En suivi', 'Traite']))
  })

  it('shows the same totals on the dashboard, the predictions page and the student list', () => {
    const admin = as(ADMIN)
    const eleves = admin<Student[]>('GET', '/etudiants/with-stats').filter(s => s.risque === 'eleve').length
    expect(admin<Summary>('GET', '/dashboard/summary').riskBreakdown[2].n).toBe(eleves)
    expect(admin<{ kpis: { risqueEleve: number } }>('GET', '/predictions/summary').kpis.risqueEleve).toBe(eleves)
  })

  it('explains a score with contributions that add up to it', () => {
    const { contributions, baseValue, probability } = as(ADMIN)<{
      contributions: { value: number }[]; baseValue: number; probability: number
    }>('GET', '/predictions/explain/1')
    const logOdds = contributions.reduce((total, c) => total + c.value, baseValue)
    expect(1 / (1 + Math.exp(-logOdds))).toBeCloseTo(probability, 3)
  })

  it('confines each role to what the platform allows', () => {
    const teacher = as(ENSEIGNANT)
    expect(teacher<Student[]>('GET', '/etudiants/with-stats').every(s => s.filiereCode === 'IA' && s.niveau === 'CI2')).toBe(true)
    expect(refusal(() => teacher('GET', '/alertes')).status).toBe(403)
    expect(refusal(() => as(RESPONSABLE)('DELETE', '/etudiants/1')).status).toBe(403)
    expect(refusal(() => backend.handle({ method: 'GET', path: '/alertes' })).status).toBe(401)
  })

  it('lets a session that has already dropped its token sign out', () => {
    expect(backend.handle({ method: 'POST', path: '/auth/logout' })).toBeNull()
    expect(backend.handle({ method: 'DELETE', path: '/copilot/session' })).toBeNull()
  })

  it('raises an alert for a failing grade and clears it once the grade is corrected', () => {
    const teacher = as(ENSEIGNANT)
    const admin = as(ADMIN)
    const { moduleId } = teacher<{ moduleId: number }>('GET', '/enseignant/mon-module')
    const count = () => admin<{ parType: Record<string, number> }>('GET', '/alertes/stats').parType.NoteFaible
    const enter = (noteFinal: number) => teacher('PUT', '/notes/upsert', {
      etudiantId, moduleId, noteTD: null, noteTP: null, noteExamen: noteFinal, noteFinal, semestre: 'S7', annee: '2026/2027',
    })
    const etudiantId = teacher<Student[]>('GET', '/etudiants/with-stats').find(s => s.risque === 'faible')!.id
    enter(15)
    const before = count()

    enter(4)
    expect(count()).toBe(before + 1)
    enter(12)
    expect(count()).toBe(before)
  })

  it('takes a student from triage to a held meeting', () => {
    const responsable = as(RESPONSABLE)
    const target = responsable<TriageGroup[]>('GET', '/alertes/triage').find(g => g.openCaseId === null)!
    const opening = { etudiantId: target.etudiantId, motif: target.resume, priorite: target.suggestedPriorite, alerteId: target.signals[0].id }
    const { id } = responsable<InterventionCase>('POST', '/intervention-cases', opening)
    const current = () => responsable<InterventionCase>('GET', `/intervention-cases/${id}`)

    expect(refusal(() => responsable('POST', '/intervention-cases', opening))).toMatchObject({ status: 409, existingCaseId: id })
    expect(refusal(() => responsable('PATCH', `/intervention-cases/${id}/transition`, { etat: 'Resolved' })).status).toBe(400)

    const draft = responsable<CaseCommunication>('POST', `/intervention-cases/${id}/outreach/draft`, { subject: 'Entretien', body: 'Bonjour' })
    expect(current().etat).toBe('InProgress')

    const send = (scheduledFor: number) => responsable('POST', `/intervention-cases/${id}/outreach/draft/${draft.id}/send`, {
      scheduledFor: new Date(scheduledFor).toISOString(), location: 'Salle B12',
    })
    expect(refusal(() => send(NOW - 1)).status).toBe(400)
    send(NOW + 1)
    expect(current().etat).toBe('WaitingStudent')

    responsable('POST', `/intervention-cases/${id}/outreach/meeting-result`, {
      attendance: 'Held', heldAt: new Date(NOW).toISOString(), outcome: 'Improved', summary: 'Plan accepté.',
    })
    expect(current()).toMatchObject({ etat: 'Resolved', outcome: 'Improved', meetingAttendance: 'Held' })
    expect(current().events!.map(e => e.type)).toEqual(
      expect.arrayContaining(['Created', 'SignalLinked', 'EmailDraftCreated', 'EmailSent', 'MeetingHeld']))
  })

  it("shows a teacher's request to the people who run the intervention, but not their private notes to the teacher", () => {
    const teacher = as(ENSEIGNANT)
    const responsable = as(RESPONSABLE)
    const { caseId } = teacher<TeacherFollowUpCard[]>('GET', '/enseignant/suivi').find(c => c.column === 'A voir')!
    teacher('POST', `/enseignant/suivi/${caseId}/request-intervention`, { contenu: 'Besoin de tutorat' })
    responsable('POST', `/intervention-cases/${caseId}/notes`, { contenu: 'Confidentiel', isPrivate: true })

    const notes = (who: typeof teacher) => who<{ contenu: string }[]>('GET', `/intervention-cases/${caseId}/notes`).map(n => n.contenu)
    expect(notes(responsable).some(n => n.includes('Besoin de tutorat'))).toBe(true)
    expect(notes(responsable)).toContain('Confidentiel')
    expect(notes(teacher)).not.toContain('Confidentiel')
  })

  it.each([
    ['PDF', '%PDF-1.4'],
    ['CSV', '# Étud'],
    ['XLSX', 'PK'],
  ])('generates a %s report whose listed size is the file size', async (format, signature) => {
    const admin = as(ADMIN)
    const report = await admin<Promise<{ id: number; taille: number }>>('POST', '/rapports', {
      templateId: 'risque', format, filiereCode: 'IA', periode: 'Semestre 7 · 2026/2027',
    })
    const file = admin<Blob>('GET', `/rapports/${report.id}/download`)
    expect(file.size).toBe(report.taille)
    const text = await new Promise<string>(resolve => {
      const reader = new FileReader()
      reader.onload = () => resolve(reader.result as string)
      reader.readAsText(file)
    })
    expect(text.startsWith(signature)).toBe(true)
  })

  it('refuses an import with a duplicate and imports nothing', () => {
    const admin = as(ADMIN)
    const row = { rowNumber: 2, matricule: 'E99999', nom: 'Test', prenom: 'Aya', filiereCode: 'IA', niveau: 'CI1', annee: '2026/2027' }
    const total = () => admin<Student[]>('GET', '/etudiants/with-stats').length
    expect(refusal(() => admin('POST', '/etudiants/import', [row, { ...row, rowNumber: 3 }]))).toMatchObject({
      status: 400, errors: [{ rowNumber: 3, field: 'matricule' }],
    })
    expect(total()).toBe(300)
    expect(admin('POST', '/etudiants/import', [row])).toMatchObject({ imported: 1 })
    expect(total()).toBe(301)
  })
})
