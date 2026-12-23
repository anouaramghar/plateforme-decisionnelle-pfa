import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useForm } from 'react-hook-form'
import { z } from 'zod'
import { zodResolver } from '@hookform/resolvers/zod'
import { useAuth } from '../context/AuthContext'
import { homeFor } from '../auth/roles'
import { DemoAccounts } from '../demo/DemoAccounts'
import { currentAcademicYear } from '../lib/academicYear'
import { IS_DEMO } from '../lib/demo'
import { Field } from '../components/ui/Field'
import { Icon } from '../components/ui/Icon'
import { PasswordInput } from '../components/ui/PasswordInput'

const schema = z.object({
  email: z.string().email('Email invalide'),
  password: z.string().min(1, 'Mot de passe requis'),
})
type FormValues = z.infer<typeof schema>

export default function Login() {
  const { login, user } = useAuth()
  const navigate = useNavigate()
  const [error, setError] = useState<string | null>(null)

  const {
    register,
    handleSubmit,
    formState: { errors, isSubmitting },
  } = useForm<FormValues>({
    resolver: zodResolver(schema),
    defaultValues: { email: '', password: '' },
  })

  // Navigate only after React has committed the authenticated user. Navigating
  // directly from login() races ProtectedRoute's token read on fast responses.
  useEffect(() => {
    if (user) navigate(homeFor(user.role), { replace: true })
  }, [navigate, user])

  const onSubmit = async ({ email, password }: FormValues) => {
    try {
      setError(null)
      await login(email, password)
    } catch {
      setError('Email ou mot de passe incorrect.')
    }
  }

  return (
    <div className="vh-full flex" style={{ background: 'var(--bg)' }}>
      {/* Left brand panel */}
      <div
        className="hidden lg:flex flex-col justify-between p-10 flex-1"
        style={{
          backgroundImage: `url(${import.meta.env.BASE_URL}ecole-eniad.avif)`,
          backgroundSize: 'cover',
          backgroundPosition: 'center',
          color: '#fff',
          position: 'relative',
          overflow: 'hidden',
        }}
      >
        {/* dark overlay for readability */}
        <div
          style={{
            position: 'absolute',
            inset: 0,
            background: 'linear-gradient(165deg, rgba(12,10,9,0.78) 0%, rgba(28,25,23,0.72) 60%, rgba(41,37,36,0.65) 100%)',
          }}
        />
        {/* teal glow accent */}
        <div
          style={{
            position: 'absolute',
            bottom: 0,
            left: 0,
            right: 0,
            height: '40%',
            background: 'linear-gradient(to top, color-mix(in oklch, var(--accent-500) 18%, transparent) 0%, transparent 100%)',
          }}
        />

        <div className="relative z-10 flex justify-start">
          <img
            src={`${import.meta.env.BASE_URL}eniad-logo.png`}
            alt="ENIAD"
            style={{ height: 110, width: 'auto', objectFit: 'contain' }}
          />
        </div>

        <div className="relative z-10 max-w-[440px] rise-in">
          <div
            className="text-[11px] uppercase tracking-[0.18em] mb-3"
            style={{ color: 'var(--accent-300)', fontWeight: 500 }}
          >
            Plateforme décisionnelle · {currentAcademicYear()}
          </div>
          <h1 className="text-[42px] font-bold leading-[1.08]" style={{ letterSpacing: '-0.03em' }}>
            Décider, anticiper, accompagner —{' '}
            <span className="display-serif" style={{ color: 'var(--accent-400)' }}>chaque étudiant compte</span>.
          </h1>
          <p
            className="mt-4 text-[13.5px] leading-relaxed"
            style={{ color: 'rgba(255,255,255,0.65)' }}
          >
            BI académique et analyse prédictive du risque de décrochage. Tableaux de bord en temps
            réel, alertes automatisées, rapports prêts pour le conseil pédagogique.
          </p>

          <div className="mt-7 grid grid-cols-3 gap-4">
            {/* Pre-auth screen: no API access, so only stable institutional
                facts here — never live-looking numbers that could contradict
                the real dashboard. */}
            {[
              { v: '5',     l: 'Filières · CP & ingénieur' },
              { v: 'S1–S9', l: 'Semestres couverts' },
              { v: '3',     l: 'Modèles ML embarqués' },
            ].map(s => (
              <div key={s.l} className="border-l-2 pl-3" style={{ borderColor: 'color-mix(in oklch, var(--accent-500) 60%, transparent)' }}>
                <div className="num text-[22px]" style={{ color: '#fff', fontWeight: 500, letterSpacing: '-0.02em' }}>
                  {s.v}
                </div>
                <div className="text-[10.5px] mt-0.5" style={{ color: 'rgba(255,255,255,.5)' }}>
                  {s.l}
                </div>
              </div>
            ))}
          </div>
        </div>

        <div
          className="relative z-10 flex items-center justify-between text-[11px]"
          style={{ color: 'rgba(255,255,255,.4)' }}
        >
          <span>© 2026 ENIAD · Berkane · Maroc</span>
          <span className="font-mono">v0.4.2</span>
        </div>
      </div>

      {/* Right form */}
      <div
        className="flex-1 flex flex-col items-center justify-center p-8 lg:p-12"
        style={{ background: 'var(--surface)' }}
      >
        {IS_DEMO ? <DemoAccounts /> : (
          <form
            onSubmit={handleSubmit(onSubmit)}
            className="w-full max-w-[400px] rise-in-2"
            style={{
              background: 'var(--surface)',
              border: '1px solid var(--border-2)',
              borderRadius: 20,
              padding: '40px 36px',
              boxShadow:
                '0 0 0 1px rgba(0,0,0,0.04), 0 2px 4px rgba(0,0,0,0.04), 0 8px 24px -4px rgba(0,0,0,0.08), 0 32px 64px -12px rgba(0,0,0,0.10)',
            }}
          >
            <div className="mb-7">
              <div
                className="text-[11px] uppercase tracking-wider mb-2"
                style={{ color: 'var(--text-3)', fontWeight: 500, letterSpacing: '0.08em' }}
              >
                Connexion
              </div>
              <h2 className="text-[24px] font-semibold tracking-tight">Bon retour parmi nous</h2>
              <p className="text-[12.5px] mt-1.5" style={{ color: 'var(--text-3)' }}>
                Connectez-vous pour accéder au tableau de bord du conseil pédagogique.
              </p>
            </div>

            {error && (
              <div
                role="alert"
                className="mb-3 text-[12.5px] rounded-md px-3 py-2"
                style={{
                  background: 'color-mix(in oklch, var(--bad) 8%, transparent)',
                  color: 'var(--bad)',
                  border: '1px solid color-mix(in oklch, var(--bad) 25%, transparent)',
                }}
              >
                {error}
              </div>
            )}

            <div className="space-y-3.5">
              <Field label="Adresse e-mail ENIAD" required error={errors.email?.message}>
                <input
                  {...register('email')}
                  type="email"
                  autoComplete="email"
                  placeholder="prenom.nom@eniad.ma"
                  className="input"
                />
              </Field>
              <Field
                label="Mot de passe"
                hint={
                  <a
                    href="mailto:admin@eniad.ma?subject=Demande%20de%20r%C3%A9initialisation%20de%20mot%20de%20passe"
                    className="hover:underline"
                    style={{ color: 'var(--accent-600)', background: 'none', border: 'none', padding: 0, cursor: 'pointer', font: 'inherit' }}
                  >
                    Mot de passe oublié&nbsp;?
                  </a>
                }
                required
                error={errors.password?.message}
              >
                <PasswordInput
                  {...register('password')}
                  autoComplete="current-password"
                />
              </Field>
              {/* No "Remember me" checkbox: tokens are intentionally kept in memory
                  only (XSS hardening, see AuthContext). A persistent checkbox here
                  would lie to the user — the session always ends on hard reload. */}
            </div>

            <button type="submit" disabled={isSubmitting} className="btn btn-accent btn-lg w-full mt-5">
              {isSubmitting ? (
                'Connexion en cours…'
              ) : (
                <>
                  Se connecter <Icon name="arrowRight" size={14} strokeWidth={2} />
                </>
              )}
            </button>

            <p className="mt-6 text-[11.5px] text-center" style={{ color: 'var(--text-3)' }}>
              Pas de compte ?{' '}
              <a
                href="mailto:admin@eniad.ma?subject=Demande%20d%27acc%C3%A8s%20%C3%A0%20la%20plateforme%20d%C3%A9cisionnelle"
                className="hover:underline"
                style={{ color: 'var(--accent-600)', fontWeight: 500, background: 'none', border: 'none', padding: 0, cursor: 'pointer', font: 'inherit' }}
              >
                Demander un accès au responsable
              </a>
            </p>
          </form>
        )}
      </div>
    </div>
  )
}
