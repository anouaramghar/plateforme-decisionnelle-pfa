import { useState } from 'react'
import { useAuth } from '../context/AuthContext'
import { Icon, type IconName } from '../components/ui/Icon'

const ACCOUNTS: { email: string; nom: string; role: string; desc: string; icon: IconName }[] = [
  {
    email: 'samira.bennis@eniad.example', nom: 'Samira Bennis', role: 'Administration', icon: 'dashboard',
    desc: 'Tableau de bord, modèle ML, comptes et données',
  },
  {
    email: 'karim.lahlou@eniad.example', nom: 'Karim Lahlou', role: 'Responsable pédagogique', icon: 'bell',
    desc: 'Alertes, interventions et suivi des étudiants',
  },
  {
    email: 'hicham.berrada@eniad.example', nom: 'Hicham Berrada', role: 'Enseignant', icon: 'edit',
    desc: 'Notes, absences et suivi de sa promotion',
  },
]

/** Replaces the sign-in form in the demo: one click enters as a fictional member of staff. */
export function DemoAccounts() {
  const { login } = useAuth()
  const [pending, setPending] = useState<string | null>(null)

  const enter = async (email: string) => {
    setPending(email)
    try {
      await login(email, 'demo')
    } finally {
      setPending(null)
    }
  }

  return (
    <div className="w-full max-w-[420px] rise-in-2">
      <div className="cap mb-2">Démo · données fictives</div>
      <h2 className="text-[24px] font-semibold tracking-tight">Choisissez un profil</h2>
      <p className="text-[12.5px] mt-1.5 mb-6" style={{ color: 'var(--text-3)' }}>
        Chaque rôle a son propre espace. Vos actions sont partagées entre les profils jusqu'au
        rechargement de la page.
      </p>
      <div className="space-y-2.5">
        {ACCOUNTS.map(account => (
          <button
            key={account.email}
            type="button"
            className="card w-full p-4 flex items-center gap-3.5 text-left transition hover:bg-[var(--surface-2)]"
            onClick={() => enter(account.email)}
            disabled={pending !== null}
          >
            <span
              className="w-10 h-10 rounded-lg flex items-center justify-center shrink-0"
              style={{ background: 'var(--accent-50)', color: 'var(--accent-700)' }}
            >
              <Icon name={account.icon} size={17} />
            </span>
            <span className="flex-1 min-w-0">
              <span className="block text-[13.5px] font-semibold tracking-tight">{account.role}</span>
              <span className="block text-[12px] mt-0.5" style={{ color: 'var(--text-3)' }}>{account.desc}</span>
              <span className="cap block mt-1">{pending === account.email ? 'Connexion en cours…' : account.nom}</span>
            </span>
            <Icon name="arrowRight" size={14} style={{ color: 'var(--text-3)' }} />
          </button>
        ))}
      </div>
    </div>
  )
}
