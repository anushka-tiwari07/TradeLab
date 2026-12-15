import { useState } from 'react';
import { api } from '../lib.js';
import { Field } from '../ui.jsx';

export default function AuthPage({ onAuthenticated }) {
  const [mode, setMode] = useState('login');
  const [form, setForm] = useState({ name: '', email: '', password: '', experienceLevel: 'beginner' });
  const [errors, setErrors] = useState({});
  const [serverError, setServerError] = useState(null);
  const [busy, setBusy] = useState(false);
  const isRegister = mode === 'register';
  const set = (k) => (e) => setForm({ ...form, [k]: e.target.value });

  function validate() {
    const e = {};
    if (isRegister && form.name.trim().length < 2) e.name = 'Enter your name';
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(form.email.trim())) e.email = 'Enter a valid email address';
    if (isRegister ? form.password.length < 8 : !form.password) e.password = isRegister ? 'Use at least 8 characters' : 'Enter your password';
    return e;
  }

  async function submit(ev) {
    ev.preventDefault();
    const e = validate();
    setErrors(e);
    setServerError(null);
    if (Object.keys(e).length) return;
    setBusy(true);
    try {
      const body = isRegister ? form : { email: form.email, password: form.password };
      const { user } = await api(`/auth/${isRegister ? 'register' : 'login'}`, { method: 'POST', body });
      onAuthenticated(user);
    } catch (err) {
      setServerError(err.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="min-h-full flex flex-col items-center bg-subtle pt-[10vh] px-4">
      <div className="w-full max-w-[380px]">
        <div className="mb-6">
          <div className="text-[18px] font-semibold tracking-tight">TradeLab</div>
          <p className="caption mt-1">Paper trading with simulated prices. Practise with ₹10,00,000 of virtual capital; no real money is involved.</p>
        </div>
        <form onSubmit={submit} noValidate className="panel p-6 space-y-4">
          <h1 className="section-title">{isRegister ? 'Create your account' : 'Log in'}</h1>
          {isRegister && (
            <Field label="Name" error={errors.name}>
              <input className="input" autoComplete="name" value={form.name} onChange={set('name')} />
            </Field>
          )}
          <Field label="Email" error={errors.email}>
            <input className="input" type="email" autoComplete="email" value={form.email} onChange={set('email')} />
          </Field>
          <Field label="Password" error={errors.password} hint={isRegister ? 'At least 8 characters' : undefined}>
            <input className="input" type="password" autoComplete={isRegister ? 'new-password' : 'current-password'} value={form.password} onChange={set('password')} />
          </Field>
          {isRegister && (
            <Field label="Trading experience" hint="The AI mentor adapts its explanations to this. You can change it later.">
              <select className="input" value={form.experienceLevel} onChange={set('experienceLevel')}>
                <option value="beginner">Beginner</option>
                <option value="intermediate">Intermediate</option>
                <option value="advanced">Advanced</option>
              </select>
            </Field>
          )}
          {serverError && <p className="text-sm2 text-down" role="alert">{serverError}</p>}
          <button className="btn btn-primary w-full h-8" disabled={busy}>
            {busy ? 'Please wait…' : isRegister ? 'Create account' : 'Log in'}
          </button>
        </form>
        <p className="caption text-center mt-4">
          {isRegister ? 'Already have an account?' : 'New to TradeLab?'}{' '}
          <button
            className="text-accent hover:underline cursor-pointer"
            onClick={() => {
              setMode(isRegister ? 'login' : 'register');
              setErrors({});
              setServerError(null);
            }}
          >
            {isRegister ? 'Log in' : 'Create an account'}
          </button>
        </p>
      </div>
    </div>
  );
}
