// Fixed templates from the backend's EmailTemplates.cs.

const SIGNATURE = "\n\nCordialement,\nL'équipe pédagogique ENIAD"
const corps = (text: string) => `Bonjour {{Prenom}} {{Nom}},\n\n${text}${SIGNATURE}`

export const EMAIL_TEMPLATES = [
  {
    id: 'meeting_invitation',
    nom: 'Invitation à un entretien',
    sujet: 'Invitation à un entretien — ENIAD',
    corps: corps('Nous souhaitons vous rencontrer pour faire le point sur votre parcours. Merci de vous présenter au bureau de la scolarité.'),
  },
  {
    id: 'absence_warning',
    nom: "Avertissement d'absences",
    sujet: 'Avertissement — absences répétées',
    corps: corps("Nous avons constaté un nombre élevé d'absences dans votre suivi. Merci de régulariser votre situation au plus vite."),
  },
  {
    id: 'academic_warning',
    nom: 'Avertissement académique',
    sujet: 'Avertissement — résultats académiques',
    corps: corps('Vos résultats récents nous préoccupent. Un accompagnement vous est proposé pour vous aider à progresser.'),
  },
  {
    id: 'intervention_followup',
    nom: "Suivi d'intervention",
    sujet: 'Suivi de votre accompagnement — ENIAD',
    corps: corps("Nous faisons suite à notre échange concernant votre accompagnement. N'hésitez pas à nous contacter pour toute question."),
  },
  {
    id: 'case_resolution',
    nom: "Clôture de l'accompagnement",
    sujet: 'Clôture de votre accompagnement — ENIAD',
    corps: corps("Votre dossier d'accompagnement a été clôturé. Nous restons à votre disposition si besoin."),
  },
  {
    id: 'meeting_outreach',
    nom: 'Invitation à un entretien (rendez-vous)',
    sujet: 'Invitation à un entretien — ENIAD',
    corps: corps('Nous souhaitons vous rencontrer afin de faire le point sur votre parcours et vous proposer un accompagnement adapté.\n\nRendez-vous : {{Date}} à {{Time}}\nLieu : {{Location}}'),
  },
]

export const fill = (text: string, values: Record<string, string>) =>
  text.replace(/\{\{(\w+)\}\}/g, (_, key: string) => values[key] ?? '')
