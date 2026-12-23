/** The school year that contains `date`, e.g. "2026/2027". It starts in September. */
export function currentAcademicYear(date = new Date()): string {
  const start = date.getMonth() >= 8 ? date.getFullYear() : date.getFullYear() - 1
  return `${start}/${start + 1}`
}

export function previousAcademicYear(annee: string): string {
  const start = Number(annee.slice(0, 4)) - 1
  return `${start}/${start + 1}`
}
