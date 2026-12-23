// The six report templates of the backend's ReportGenerator, built from the demo
// database and rendered in the browser.

import { mean, round, semesterWindow, sum, type Alerte, type Etudiant } from './model'
import { renderPdf } from './pdf'
import type { Database } from './seed'

interface Section { title: string; headers: string[]; rows: string[][]; lead?: string }
export interface ReportDocument { title: string; subtitle: string; date: string; sections: Section[] }

export interface ReportRequest { templateId: string; format: string; filiereCode: string; periode: string }

const parsePeriode = (periode: string) => ({
  annee: /\d{4}\/\d{4}/.exec(periode)![0],
  semestre: /Semestre (\d)/.exec(periode)?.[1],
})
const nomComplet = (e: Etudiant) => `${e.prenom} ${e.nom}`
const percent = (n: number, total: number) => `${total ? ((n / total) * 100).toFixed(1) : '0.0'} %`

/** Null when the template does not exist. */
export function buildReport(
  db: Database,
  request: ReportRequest,
  scope: { moduleId: number | null; scoreOf: (e: Etudiant, moyenne: number, absencesH: number) => number; now: number },
): ReportDocument | null {
  const { annee, semestre: numero } = parsePeriode(request.periode)
  const semestre = numero ? `S${numero}` : null
  const [start, end] = semesterWindow(annee, semestre)
  const inModule = (row: { moduleId: number | null }) => scope.moduleId === null || row.moduleId === scope.moduleId
  const modules = new Map(db.modules.map(m => [m.id, m]))
  const filieres = new Map(db.filieres.map(f => [f.id, f.code]))

  const rows = db.etudiants
    .filter(e => !e.desinscritLe && (request.filiereCode === 'TOUS' || filieres.get(e.filiereId) === request.filiereCode))
    .map(etudiant => {
      const notes = db.notes.filter(n =>
        n.etudiantId === etudiant.id && n.annee === annee && (!semestre || n.semestre === semestre) && inModule(n))
      const absences = db.absences.filter(a => {
        const date = Date.parse(a.dateAbsence)
        return a.etudiantId === etudiant.id && date >= start && date < end && inModule(a)
      })
      const finals = notes.flatMap(n => (n.noteFinal === null ? [] : [n.noteFinal]))
      const moyenne = finals.length ? round(mean(finals), 2) : 0
      const absencesH = sum(absences.map(a => a.nombreHeures))
      return {
        etudiant, notes, absences, moyenne, absencesH,
        filiere: filieres.get(etudiant.filiereId)!,
        score: scope.scoreOf(etudiant, moyenne, absencesH),
      }
    })
    // A semester is taught to one year group: the others have no grades in it.
    .filter(r => r.notes.length > 0 || (!semestre && (scope.moduleId === null || r.absences.length > 0)))

  const graded = rows.filter(r => r.moyenne > 0)
  const eleves = rows.filter(r => r.score >= 0.65).length
  const moderes = rows.filter(r => r.score >= 0.35 && r.score < 0.65).length

  const templates: Record<string, () => { title: string; sections: Section[] }> = {
    'perf-globale': () => ({
      title: 'Performance globale',
      sections: [
        {
          title: 'Indicateurs clés',
          headers: ['Indicateur', 'Valeur'],
          rows: [
            ['Étudiants', String(rows.length)],
            ['Moyenne globale', `${(graded.length ? mean(graded.map(r => r.moyenne)) : 0).toFixed(2)} /20`],
            ['Taux de réussite', percent(graded.filter(r => r.moyenne >= 10).length, graded.length)],
            ['Risque élevé (ML)', String(eleves)],
          ],
        },
        {
          title: 'Moyennes par filière',
          headers: ['Filière', 'Étudiants', 'Moyenne /20'],
          rows: [...new Set(graded.map(r => r.filiere))].sort().map(code => {
            const members = graded.filter(r => r.filiere === code)
            return [code, String(members.length), mean(members.map(r => r.moyenne)).toFixed(2)]
          }),
        },
      ],
    }),
    risque: () => ({
      title: 'Étudiants à risque',
      sections: [{
        title: 'Étudiants à risque (top 50)',
        lead: "Liste triée par score ML décroissant. Au-dessus de 65 % le risque est qualifié d'élevé.",
        headers: ['Matricule', 'Étudiant', 'Filière', 'Niveau', 'Moy.', 'Absences (h)', 'Score ML', 'Risque'],
        rows: [...rows].sort((a, b) => b.score - a.score || a.moyenne - b.moyenne).slice(0, 50).map(r => [
          r.etudiant.matricule, nomComplet(r.etudiant), r.filiere, r.etudiant.niveau, r.moyenne.toFixed(2),
          String(r.absencesH), `${(r.score * 100).toFixed(1)} %`,
          r.score >= 0.65 ? 'Élevé' : r.score >= 0.35 ? 'Modéré' : 'Faible',
        ]),
      }],
    }),
    notes: () => ({
      title: 'Notes par module',
      sections: [{
        title: 'Notes par module',
        headers: ['Étudiant', 'Code', 'Module', 'CC', 'TP', 'Examen', 'Finale', 'Statut'],
        rows: [...rows]
          .sort((a, b) => nomComplet(a.etudiant).localeCompare(nomComplet(b.etudiant), 'fr'))
          .flatMap(r => r.notes.flatMap(n => (n.noteFinal === null ? [] : [[
            nomComplet(r.etudiant), modules.get(n.moduleId)!.code, modules.get(n.moduleId)!.nom,
            n.noteTD?.toFixed(2) ?? '', n.noteTP?.toFixed(2) ?? '', n.noteExamen?.toFixed(2) ?? '',
            n.noteFinal.toFixed(2), n.noteFinal >= 10 ? 'Validé' : 'Non validé',
          ]])))
          .slice(0, 2000),
      }],
    }),
    absences: () => {
      const weeks = new Map<string, { total: number; justifiees: number; autres: number }>()
      for (const a of rows.flatMap(r => r.absences)) {
        const date = new Date(a.dateAbsence)
        date.setUTCDate(date.getUTCDate() - ((date.getUTCDay() + 6) % 7))
        const monday = date.toISOString().slice(0, 10)
        const week = weeks.get(monday) ?? { total: 0, justifiees: 0, autres: 0 }
        week.total += a.nombreHeures
        if (a.justifiee) week.justifiees += 1
        else week.autres += 1
        weeks.set(monday, week)
      }
      return {
        title: 'Absences hebdomadaires',
        sections: [{
          title: "Heures d'absence par semaine",
          headers: ['Semaine du', 'Total heures', 'Non justifiées', 'Justifiées'],
          rows: [...weeks].sort(([a], [b]) => b.localeCompare(a)).slice(0, 14)
            .map(([monday, w]) => [monday, String(w.total), String(w.autres), String(w.justifiees)]),
        }],
      }
    },
    alertes: () => {
      const students = new Map(rows.map(r => [r.etudiant.id, r.etudiant]))
      return {
        title: 'Journal des alertes',
        sections: [{
          title: 'Journal des alertes',
          headers: ['Date', 'Étudiant', 'Type', 'Niveau', 'Message', 'Statut'],
          rows: db.alertes
            .filter((a: Alerte) => students.has(a.etudiantId) && inModule(a))
            .sort((a, b) => b.creeLe.localeCompare(a.creeLe))
            .slice(0, 500)
            .map(a => [
              a.creeLe.slice(0, 16).replace('T', ' '), nomComplet(students.get(a.etudiantId)!),
              a.type, a.niveau, a.message, a.resolue ? 'Résolue' : 'Active',
            ]),
        }],
      }
    },
    'bilan-ml': () => ({
      title: 'Bilan modèle ML',
      sections: [
        {
          title: 'Métriques modèle',
          headers: ['Métrique', 'Valeur'],
          rows: [
            ['Modèle', `XGBoost ${METRICS.modelVersion}`],
            ['AUC', METRICS.auc.toFixed(2)],
            ['F1-score', METRICS.f1.toFixed(2)],
            ['Précision', METRICS.precision.toFixed(2)],
            ['Rappel', METRICS.recall.toFixed(2)],
            ['Dataset', `${rows.length} étudiants évalués`],
          ],
        },
        {
          title: 'Distribution du risque',
          headers: ['Niveau', 'Étudiants', 'Part'],
          rows: ([['Faible', rows.length - moderes - eleves], ['Modéré', moderes], ['Élevé', eleves]] as const)
            .map(([label, n]) => [label, String(n), percent(n, rows.length)]),
        },
      ],
    }),
  }

  const template = templates[request.templateId]?.()
  if (!template) return null
  return {
    title: `${template.title} — ${request.periode}`,
    subtitle: `Filière : ${request.filiereCode} · Période : ${request.periode}`,
    date: new Date(scope.now).toLocaleDateString('fr-FR'),
    sections: template.sections,
  }
}

/** The figures the platform's own ML report prints. */
export const METRICS = { auc: 0.87, f1: 0.81, precision: 0.83, recall: 0.79, modelVersion: '2.0.0' }

export const REPORT_FORMATS = ['PDF', 'XLSX', 'CSV']

export async function renderReport(report: ReportDocument, format: string): Promise<Blob> {
  if (format === 'PDF') return renderPdf(report)
  if (format === 'CSV') {
    const cell = (value: string) => (/[",;\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value)
    const lines = report.sections.flatMap(s => [`# ${s.title}`, ...[s.headers, ...s.rows].map(r => r.map(cell).join(',')), ''])
    return new Blob(['\uFEFF' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8' })
  }
  const XLSX = await import('xlsx')
  const workbook = XLSX.utils.book_new()
  for (const s of report.sections) {
    XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([s.headers, ...s.rows]), s.title.slice(0, 31))
  }
  return new Blob([XLSX.write(workbook, { type: 'array', bookType: 'xlsx' })], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  })
}
