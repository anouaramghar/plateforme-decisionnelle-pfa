// Fictional school data. The generator is seeded, so every visit starts from the
// same students; only the dates move, to stay relative to today.

import { currentAcademicYear, previousAcademicYear } from '../lib/academicYear'
import { CURRICULUM, FILIERES, NIVEAU_OF_SEMESTRE } from './curriculum'
import {
  round,
  type Absence, type Alerte, type AuditEntry, type Cas, type CasEvent, type Communication,
  type Etudiant, type Filiere, type Module, type Note, type Prediction, type Rapport, type Utilisateur,
} from './model'

export const DAY = 86_400_000

const PRENOMS = [
  'Youssef', 'Fatima', 'Amine', 'Salma', 'Karim', 'Aya', 'Mehdi', 'Khadija', 'Hamza', 'Imane',
  'Omar', 'Sara', 'Yassine', 'Meryem', 'Ilyas', 'Hiba', 'Aymen', 'Reda', 'Zineb', 'Saad',
  'Kenza', 'Zakaria', 'Hajar', 'Ayoub', 'Nada', 'Oussama', 'Najat', 'Bilal',
]
const NOMS = [
  'Alaoui', 'Benali', 'Amrani', 'El Idrissi', 'Bennani', 'Tazi', 'Ait Ali', 'Chraibi', 'Tahiri',
  'Zeroual', 'Berrada', 'El Fassi', 'Mansouri', 'Ouazzani', 'Guessous', 'Lahlou', 'El Oufir',
  'Benjelloun', 'Belghiti', 'Moutaouakil', 'Zidane', 'El Amrani',
]

/** Grades around `level`; `absences` is a range of absence events over 100 days. */
const PROFILES = {
  regulier: { level: 13.9, spread: 1.3, absences: [0, 4], justified: 0.55 },
  fragile: { level: 10.5, spread: 0.7, absences: [3, 9], justified: 0.3 },
  aRisque: { level: 8.2, spread: 1.1, absences: [6, 13], justified: 0.15 },
} as const
const profileOf = (roll: number) =>
  roll < 0.14 ? PROFILES.aRisque : roll < 0.38 ? PROFILES.fragile : PROFILES.regulier

function mulberry32(seed: number) {
  let state = seed
  return () => {
    state = (state + 0x6d2b79f5) | 0
    let t = Math.imul(state ^ (state >>> 15), 1 | state)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const emailOf = (prenom: string, nom: string) =>
  `${prenom}.${nom}`.toLowerCase().replace(/\s+/g, '') + '@eniad.example'

export interface Database {
  utilisateurs: Utilisateur[]; filieres: Filiere[]; modules: Module[]; etudiants: Etudiant[]
  notes: Note[]; absences: Absence[]; alertes: Alerte[]; predictions: Prediction[]
  cas: Cas[]; events: CasEvent[]; communications: Communication[]; rapports: Rapport[]
  audit: AuditEntry[]
}

export function createDatabase(now: number): Database {
  const random = mulberry32(2054)
  const int = (min: number, max: number) => min + Math.floor(random() * (max - min))
  const pick = <T,>(list: readonly T[]) => list[int(0, list.length)]
  // Sum of uniforms: bell-shaped, bounded, no tail to clamp.
  const around = (level: number, spread: number) => level + (random() + random() + random() - 1.5) * 2 * spread
  const grade = (level: number) => round(Math.min(19.5, Math.max(1, around(level, 2))), 2)

  const filieres = FILIERES.map((f, i) => ({ id: i + 1, ...f }))
  const modules: Module[] = []
  for (const filiere of filieres) {
    let counter = 1
    for (const [semestre, noms] of Object.entries(CURRICULUM[filiere.code])) {
      for (const nom of noms) {
        modules.push({
          id: modules.length + 1,
          code: `${filiere.code}${String(counter++).padStart(2, '0')}`,
          nom, filiereId: filiere.id, filiereCode: filiere.code,
          niveau: NIVEAU_OF_SEMESTRE[semestre], coefficient: 4, semestre,
        })
      }
    }
  }

  const annee = currentAcademicYear(new Date(now))
  const anneePrecedente = previousAcademicYear(annee)
  const etudiants: Etudiant[] = []
  const notes: Note[] = []
  const absences: Absence[] = []
  const names = new Set<string>()

  const enroll = (filiere: Filiere, niveau: string) => {
    let prenom: string, nom: string
    do { prenom = pick(PRENOMS); nom = pick(NOMS) } while (names.has(`${prenom} ${nom}`))
    names.add(`${prenom} ${nom}`)

    const id = etudiants.length + 1
    etudiants.push({
      id, matricule: `E${10000 + id}`, nom, prenom, email: emailOf(prenom, nom),
      filiereId: filiere.id, niveau, annee, desinscritLe: null,
      creeLe: new Date(now - (random() < 0.03 ? int(1, 28) : int(95, 360)) * DAY).toISOString(),
    })

    const profile = profileOf(random())
    const level = around(profile.level, profile.spread)
    const gradeModules = (at: string, taken: Module[]) => {
      for (const m of taken) {
        const noteExamen = grade(level - 0.4)
        const noteTD = grade(level + 0.6)
        const noteTP = grade(level + 0.6)
        notes.push({
          id: notes.length + 1, etudiantId: id, moduleId: m.id, annee: at, semestre: m.semestre,
          noteExamen, noteTD, noteTP,
          noteFinal: round(noteExamen * 0.6 + noteTD * 0.2 + noteTP * 0.2, 2),
        })
      }
    }
    const previousNiveau: Record<string, string> = { CP2: 'CP1', CI2: 'CI1', CI3: 'CI2' }
    const curriculum = modules.filter(m => m.filiereId === filiere.id)
    const current = curriculum.filter(m => m.niveau === niveau)
    gradeModules(anneePrecedente, curriculum.filter(m => m.niveau === previousNiveau[niveau]))
    gradeModules(annee, current)

    const today = Math.floor(now / DAY) * DAY
    for (let i = int(profile.absences[0], profile.absences[1]); i > 0; i--) {
      const day = new Date(today - int(1, 100) * DAY)
      const pastFriday = [2, 0, 0, 0, 0, 0, 1][day.getUTCDay()]
      const date = new Date(day.getTime() - pastFriday * DAY).toISOString()
      absences.push({
        id: absences.length + 1, etudiantId: id, moduleId: pick(current).id,
        nombreHeures: int(1, 4) * 2, justifiee: random() < profile.justified,
        dateAbsence: date, creeLe: date,
      })
    }
  }

  for (const filiere of filieres) {
    const cohorts = filiere.code === 'EPSI' ? [['CP1', 30], ['CP2', 30]] as const : [['CI1', 20], ['CI2', 20], ['CI3', 20]] as const
    for (const [niveau, size] of cohorts) for (let i = 0; i < size; i++) enroll(filiere, niveau)
  }

  const moduleId = (code: string) => modules.find(m => m.code === code)!.id
  const utilisateurs = ([
    ['Bennis', 'Samira', 'Admin', null],
    ['Lahlou', 'Karim', 'Responsable', null],
    ['Berrada', 'Hicham', 'Enseignant', 'IA17'],
    ['Mansouri', 'Leila', 'Enseignant', 'GINF21'],
    ['Tahiri', 'Nabil', 'Enseignant', 'IRSI25'],
    ['Guessous', 'Asmae', 'Enseignant', 'EPSI05'],
  ] as const).map(([nom, prenom, role, code], i): Utilisateur => ({
    id: i + 1, nom, prenom, role, email: emailOf(prenom, nom), estActif: true,
    creeLe: new Date(now - (300 - i * 20) * DAY).toISOString(),
    moduleId: code ? moduleId(code) : null,
  }))

  return {
    utilisateurs, filieres, modules, etudiants, notes, absences,
    alertes: [], predictions: [], cas: [], events: [], communications: [], rapports: [], audit: [],
  }
}
