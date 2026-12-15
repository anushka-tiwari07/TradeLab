import { useState } from 'react';
import { api } from '../lib.js';
import { Field, KV, useToast } from '../ui.jsx';
import { useSession } from '../App.jsx';

export default function Settings() {
  const { user, setUser } = useSession();
  const toast = useToast();
  const [profile, setProfile] = useState({ name: user.name, experienceLevel: user.experienceLevel });
  const [pw, setPw] = useState({ currentPassword: '', newPassword: '' });
  const [errors, setErrors] = useState({});
  const [busy, setBusy] = useState(null);

  async function saveProfile(e) {
    e.preventDefault();
    if (profile.name.trim().length < 2) return setErrors({ name: 'Enter at least 2 characters' });
    setErrors({});
    setBusy('profile');
    try {
      const r = await api('/auth/me', { method: 'PATCH', body: profile });
      setUser(r.user);
      toast('Profile updated');
    } catch (err) {
      setErrors({ profile: err.message });
    } finally {
      setBusy(null);
    }
  }

  async function changePassword(e) {
    e.preventDefault();
    if (pw.newPassword.length < 8) return setErrors({ newPassword: 'Use at least 8 characters' });
    setErrors({});
    setBusy('pw');
    try {
      await api('/auth/me/password', { method: 'POST', body: pw });
      setPw({ currentPassword: '', newPassword: '' });
      toast('Password changed');
    } catch (err) {
      setErrors({ pw: err.message });
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="max-w-2xl px-6 py-5 space-y-8">
      <h1 className="section-title">Settings</h1>
      <section>
        <h2 className="caption uppercase tracking-wide mb-1">Account</h2>
        <div className="text-sm2">
          <KV label="Email">{user.email}</KV>
          <KV label="Role">{user.role}</KV>
          <KV label="Member since">{new Date(user.createdAt).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' })}</KV>
        </div>
      </section>
      <form onSubmit={saveProfile} className="space-y-4" noValidate>
        <h2 className="caption uppercase tracking-wide">Profile</h2>
        <div className="grid grid-cols-2 gap-4">
          <Field label="Name" error={errors.name}>
            <input className="input" value={profile.name} onChange={(e) => setProfile({ ...profile, name: e.target.value })} />
          </Field>
          <Field label="Trading experience" hint="Used by the AI mentor to set the depth of explanations">
            <select className="input" value={profile.experienceLevel} onChange={(e) => setProfile({ ...profile, experienceLevel: e.target.value })}>
              <option value="beginner">Beginner</option>
              <option value="intermediate">Intermediate</option>
              <option value="advanced">Advanced</option>
            </select>
          </Field>
        </div>
        {errors.profile && <p className="text-sm2 text-down">{errors.profile}</p>}
        <button className="btn btn-primary" disabled={busy === 'profile'}>{busy === 'profile' ? 'Saving…' : 'Save profile'}</button>
      </form>
      <form onSubmit={changePassword} className="space-y-4" noValidate>
        <h2 className="caption uppercase tracking-wide">Change password</h2>
        <div className="grid grid-cols-2 gap-4">
          <Field label="Current password">
            <input className="input" type="password" autoComplete="current-password" value={pw.currentPassword} onChange={(e) => setPw({ ...pw, currentPassword: e.target.value })} />
          </Field>
          <Field label="New password" error={errors.newPassword}>
            <input className="input" type="password" autoComplete="new-password" value={pw.newPassword} onChange={(e) => setPw({ ...pw, newPassword: e.target.value })} />
          </Field>
        </div>
        {errors.pw && <p className="text-sm2 text-down">{errors.pw}</p>}
        <button className="btn btn-secondary" disabled={busy === 'pw'}>{busy === 'pw' ? 'Updating…' : 'Change password'}</button>
      </form>
      <section>
        <h2 className="caption uppercase tracking-wide mb-1">About the data</h2>
        <p className="text-sm2 leading-relaxed text-muted">
          TradeLab is a paper-trading platform. Your ₹10,00,000 is virtual, and all prices come from a deterministic simulator: every user sees the same price at the same moment, but the prices are not real exchange data. Balances can only be changed by executed trades on the server.
        </p>
      </section>
    </div>
  );
}
