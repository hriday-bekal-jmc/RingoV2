import { useState, useRef, useEffect, useCallback } from 'react';
import { useNavigate, useLocation } from 'react-router-dom';
import { useMutation } from '@tanstack/react-query';
import Layout from '../components/common/Layout';
import { useAuth } from '../context/AuthContext';
import { useLang } from '../context/LanguageContext';
import { usePermissions } from '../hooks/usePermissions';
import apiClient from '../services/apiClient';
import UserAvatar from '../components/common/UserAvatar';
import type { Lang } from '../i18n';


export default function Profile() {
  const navigate = useNavigate();
  /* navigate(-1) is a dead button when there is no previous entry — a pasted URL, a
     link from a notification mail, or a hard refresh. React Router marks that first
     entry with key 'default'; fall back rather than silently doing nothing. */
  const location = useLocation();
  const goBack = () => {
    if (location.key !== 'default') navigate(-1);
    else navigate('/dashboard');
  };
  const { user, setUser } = useAuth();
  const { lang, setLang, t } = useLang();
  const perms = usePermissions(user?.role, user?.is_admin);

  const [name, setName] = useState(user?.full_name ?? '');
  const [saveStatus, setSaveStatus] = useState<'idle' | 'saved' | 'error'>('idle');
  /* 定期区間 — pre-fills 外出届 legs; same value an admin edits in ユーザー管理. */
  const serverPass = user?.commuter_pass ?? null;
  const [passFrom, setPassFrom] = useState(serverPass?.from ?? '');
  const [passTo, setPassTo] = useState(serverPass?.to ?? '');
  /* Follow the server's copy (an admin edit arrives via /auth/me), like the
     notification settings below. */
  useEffect(() => {
    setPassFrom(serverPass?.from ?? ''); setPassTo(serverPass?.to ?? '');
  }, [serverPass?.from, serverPass?.to]);

  /* Notification settings.
     These are SEEDED, not derived, so they must be seeded from a user object that
     actually carries them. /auth/login used to return a hand-built object without
     notify_email / notify_gchat / gchat_webhook_url, so straight after signing in
     this page fell back to its defaults — email on, Chat off, webhook blank — and
     showed settings the user had never chosen. Pressing 保存する then WROTE those
     defaults over the real ones, turning Chat notifications off and wiping the
     webhook. That is the admin-screen-vs-profile mismatch, and it was destructive.
     Login returns the full profile now; the effect below covers the remaining case
     where /auth/me resolves after this component has already mounted. */
  const [notifyEmail,   setNotifyEmail]  = useState<boolean>(user?.notify_email  ?? true);
  const [notifyGchat,   setNotifyGchat]  = useState<boolean>(user?.notify_gchat  ?? false);
  const [webhookUrl,    setWebhookUrl]   = useState<string>(user?.gchat_webhook_url ?? '');
  const [notifStatus,   setNotifStatus]  = useState<'idle' | 'saving' | 'saved' | 'error'>('idle');

  /* Re-seed whenever the SERVER's copy changes — an admin editing this user's
     notification settings now pushes user-state-changed over SSE, AuthContext
     refetches /auth/me, and this page has to follow or the two screens disagree
     again.

     Compared against the last SERVER snapshot, not against the current inputs. That
     distinction is the whole trick: a background refresh that carries the same values
     we last seeded is a no-op (so edits in progress survive), while genuinely new
     values from the server do land. Seeding only once per user id would have frozen
     this page against the admin's change; re-seeding on every render of `user` would
     have wiped a half-typed webhook. */
  const lastServerSnapshot = useRef<string | null>(null);
  useEffect(() => {
    if (!user?.id) return;
    if (user.notify_email === undefined && user.notify_gchat === undefined) return;
    const snapshot = JSON.stringify([
      user.id, user.notify_email, user.notify_gchat, user.gchat_webhook_url ?? '',
    ]);
    if (lastServerSnapshot.current === snapshot) return;
    lastServerSnapshot.current = snapshot;
    setNotifyEmail(user.notify_email ?? true);
    setNotifyGchat(user.notify_gchat ?? false);
    setWebhookUrl(user.gchat_webhook_url ?? '');
  }, [user?.id, user?.notify_email, user?.notify_gchat, user?.gchat_webhook_url]);

  const webhookValid = !webhookUrl || webhookUrl.startsWith('https://chat.googleapis.com/');

  const saveNotifications = useCallback(async () => {
    if (!webhookValid) return;
    setNotifStatus('saving');
    try {
      const res = await apiClient.patch('/auth/me/notifications', {
        notify_email: notifyEmail,
        notify_gchat: notifyGchat,
        gchat_webhook_url: webhookUrl || null,
      });
      // Patch AuthContext so navigating away + back shows the saved values
      const saved = res.data.notifications as {
        notify_email: boolean; notify_gchat: boolean; gchat_webhook_url: string | null;
      };
      /* Keep the snapshot in step with what we just saved, so the /auth/me that
         follows is recognised as "same as ours" and does not re-seed over the top. */
      lastServerSnapshot.current = JSON.stringify([
        user?.id, saved.notify_email, saved.notify_gchat, saved.gchat_webhook_url ?? '',
      ]);
      setUser((prev) => prev ? { ...prev, ...saved } : prev);
      setNotifStatus('saved');
      setTimeout(() => setNotifStatus('idle'), 2500);
    } catch {
      setNotifStatus('error');
      setTimeout(() => setNotifStatus('idle'), 3000);
    }
  }, [notifyEmail, notifyGchat, webhookUrl, webhookValid, setUser, user?.id]);
  const [avatarStatus, setAvatarStatus] = useState<'idle' | 'uploading' | 'saved' | 'error'>('idle');
  const [avatarPreview, setAvatarPreview] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const nameChanged = !!name.trim() && name.trim() !== user?.full_name;
  const passChanged = passFrom.trim() !== (serverPass?.from ?? '') || passTo.trim() !== (serverPass?.to ?? '');
  const passHalf = (!!passFrom.trim()) !== (!!passTo.trim());
  const mutation = useMutation({
    mutationFn: async () => {
      const out: { full_name?: string; commuter_pass?: { from: string; to: string } | null } = {};
      if (nameChanged) out.full_name = (await apiClient.patch('/auth/me', { full_name: name.trim() })).data.user.full_name;
      if (passChanged) out.commuter_pass = (await apiClient.patch('/auth/me/commuter-pass', { from: passFrom, to: passTo })).data.commuter_pass;
      return out;
    },
    onSuccess: (data) => {
      setUser((prev) => prev ? { ...prev, ...data } : prev);
      setSaveStatus('saved');
      setTimeout(() => setSaveStatus('idle'), 3000);
    },
    onError: () => {
      setSaveStatus('error');
      setTimeout(() => setSaveStatus('idle'), 3000);
    },
  });

  const avatarMutation = useMutation({
    mutationFn: async (avatar_url: string) =>
      (await apiClient.post('/avatars/me', { avatar_url })).data,
    onSuccess: (data) => {
      setUser((prev) => prev ? { ...prev, avatar_url: data.avatar_url } : prev);
      setAvatarStatus('saved');
      setAvatarPreview(null);
      setTimeout(() => setAvatarStatus('idle'), 3000);
    },
    onError: () => { setAvatarStatus('error'); setTimeout(() => setAvatarStatus('idle'), 3000); },
  });

  const removeAvatarMutation = useMutation({
    mutationFn: async () => (await apiClient.delete('/avatars/me')).data,
    onSuccess: (data) => {
      setUser((prev) => prev ? { ...prev, avatar_url: data.avatar_url ?? null } : prev);
      setAvatarPreview(null);
      setAvatarStatus('saved');
      setTimeout(() => setAvatarStatus('idle'), 3000);
    },
    onError: () => { setAvatarStatus('error'); setTimeout(() => setAvatarStatus('idle'), 3000); },
  });

  function handleFileSelect(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    if (!file.type.startsWith('image/')) { setAvatarStatus('error'); return; }
    const reader = new FileReader();
    reader.onload = (ev) => {
      const dataUrl = ev.target?.result as string;
      // Resize to 300×300 using Canvas before storing
      const img = new Image();
      img.onload = () => {
        const canvas = document.createElement('canvas');
        const SIZE = 300;
        canvas.width = SIZE; canvas.height = SIZE;
        const ctx = canvas.getContext('2d')!;
        // crop to square from center
        const min = Math.min(img.width, img.height);
        const sx = (img.width - min) / 2;
        const sy = (img.height - min) / 2;
        ctx.drawImage(img, sx, sy, min, min, 0, 0, SIZE, SIZE);
        setAvatarPreview(canvas.toDataURL('image/jpeg', 0.85));
      };
      img.src = dataUrl;
    };
    reader.readAsDataURL(file);
    // Reset input so same file can be re-selected
    e.target.value = '';
  }

  const LANG_OPTIONS: { value: Lang; label: string; flag: string }[] = [
    { value: 'ja', label: '日本語', flag: '🇯🇵' },
    { value: 'en', label: 'English', flag: '🇺🇸' },
  ];

  return (
    <Layout title={t('title_profile')}>
      <div className="max-w-2xl mx-auto space-y-6">

        {/* Mobile back */}
        <button
          onClick={goBack}
          className="flex items-center gap-1.5 text-sm font-semibold text-warmgray-500 hover:text-warmgray-800 transition-colors"
        >
          <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2.5}>
            <path strokeLinecap="round" strokeLinejoin="round" d="M10.5 19.5L3 12m0 0l7.5-7.5M3 12h18" />
          </svg>
          {lang === 'en' ? 'Back' : '戻る'}
        </button>

        {/* Header */}
        <div className="animate-fade-up">
          <p className="section-title mb-0">{t('title_profile')}</p>
          <h2 className="text-2xl font-bold text-warmgray-800 mt-1">{t('nav_profile')}</h2>
        </div>

        {/* Avatar + basic info */}
        <div className="card animate-fade-up">
          <div className="flex items-center gap-5 mb-5">
            {/* Avatar display */}
            <div className="relative group shrink-0">
              {avatarPreview ? (
                // Preview uses data URL directly — not served via /api/avatars/
                <img
                  src={avatarPreview}
                  alt={user?.full_name}
                  className="w-20 h-20 rounded-2xl object-cover ring-2 ring-white/60"
                />
              ) : (
                <UserAvatar
                  name={user?.full_name ?? ''}
                  avatarUrl={user?.avatar_url}
                  size={20}
                  shape="rounded-2xl"
                  ring="ring-2 ring-white/60"
                  className="shadow-lg text-3xl"
                />
              )}
              {/* Overlay camera icon */}
              <button
                onClick={() => fileInputRef.current?.click()}
                className="absolute inset-0 rounded-2xl bg-black/40 opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center"
                title="画像を変更"
              >
                <svg className="w-6 h-6 text-white" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                  <path strokeLinecap="round" strokeLinejoin="round" d="M3 9a2 2 0 012-2h.93a2 2 0 001.664-.89l.812-1.22A2 2 0 0110.07 4h3.86a2 2 0 011.664.89l.812 1.22A2 2 0 0018.07 7H19a2 2 0 012 2v9a2 2 0 01-2 2H5a2 2 0 01-2-2V9z" />
                  <path strokeLinecap="round" strokeLinejoin="round" d="M15 13a3 3 0 11-6 0 3 3 0 016 0z" />
                </svg>
              </button>
              <input ref={fileInputRef} type="file" accept="image/*" className="hidden" onChange={handleFileSelect} />
            </div>

            <div className="min-w-0 flex-1">
              <div className="text-lg font-bold text-warmgray-800 truncate">{user?.full_name}</div>
              <div className="text-sm text-warmgray-400 truncate">{user?.email}</div>
              <div className="flex items-center gap-2 mt-1.5">
                <span className="badge-ringo">{t(`role_${user?.role}`) !== `role_${user?.role}` ? t(`role_${user?.role}`) : (lang === 'en' ? perms.label_en : perms.label)}</span>
                {user?.department_name && (
                  <span className="text-xs text-warmgray-400">{user.department_name}</span>
                )}
              </div>
            </div>
          </div>

          {/* Avatar controls */}
          <div className="flex items-center gap-2 flex-wrap">
            {avatarPreview ? (
              <>
                <button
                  className="btn-primary btn-sm"
                  disabled={avatarMutation.isPending}
                  onClick={() => avatarMutation.mutate(avatarPreview)}
                >
                  {avatarMutation.isPending ? '保存中...' : '✓ この画像を保存'}
                </button>
                <button className="btn-ghost btn-sm" onClick={() => setAvatarPreview(null)}>
                  キャンセル
                </button>
              </>
            ) : (
              <>
                <button className="btn-outline btn-sm" onClick={() => fileInputRef.current?.click()}>
                  <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                    <path strokeLinecap="round" strokeLinejoin="round" d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-8l-4-4m0 0L8 8m4-4v12" />
                  </svg>
                  画像をアップロード
                </button>
                {user?.avatar_url && (
                  <button
                    className="btn-ghost btn-sm text-red-500 hover:text-red-600"
                    disabled={removeAvatarMutation.isPending}
                    onClick={() => removeAvatarMutation.mutate()}
                  >
                    {removeAvatarMutation.isPending ? '削除中...' : '画像を削除'}
                  </button>
                )}
              </>
            )}
            <span className={`text-xs font-semibold ml-auto transition-all ${
              avatarStatus === 'saved' ? 'text-emerald-600' :
              avatarStatus === 'error' ? 'text-ringo-600' : 'text-transparent'
            }`}>
              {avatarStatus === 'saved' ? '✓ 保存しました' :
               avatarStatus === 'error' ? 'エラーが発生しました' : '・'}
            </span>
          </div>
          <p className="text-[11px] text-warmgray-400 mt-2">
            JPG・PNG・GIF対応。アップロード後、300×300pxに自動リサイズされます。
          </p>
        </div>

        {/* 基本設定 — 表示名 and 定期区間, one card, one 保存. */}
        <div className="card animate-fade-up space-y-4">
          <div>
            <p className="section-title mb-0">{lang === 'en' ? 'General' : '基本設定'}</p>
            <h3 className="text-base font-bold text-warmgray-800 mt-0.5">{lang === 'en' ? 'Name & commuter pass' : '表示名・定期区間'}</h3>
          </div>
          <div>
            <label className="label">{t('profile_name_label')}</label>
            <input
              type="text"
              className="input"
              value={name}
              onChange={(e) => { setName(e.target.value); setSaveStatus('idle'); }}
              placeholder={user?.full_name ?? '名前を入力'}
              maxLength={64}
            />
          </div>
          <div>
            <label className="label">{lang === 'en' ? 'Commuter pass' : '定期区間'}</label>
            <div className="grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-2">
              <input type="text" className="input min-w-0" maxLength={50} value={passFrom}
                onChange={(e) => { setPassFrom(e.target.value); setSaveStatus('idle'); }}
                placeholder={lang === 'en' ? 'From' : '乗車駅'} aria-label={lang === 'en' ? 'Pass from' : '定期の乗車駅'} />
              <span className="text-warmgray-400">→</span>
              <input type="text" className="input min-w-0" maxLength={50} value={passTo}
                onChange={(e) => { setPassTo(e.target.value); setSaveStatus('idle'); }}
                placeholder={lang === 'en' ? 'To' : '降車駅'} aria-label={lang === 'en' ? 'Pass to' : '定期の降車駅'} />
            </div>
            <p className={`text-[11px] mt-1 ${passHalf ? 'text-red-600' : 'text-warmgray-400'}`}>
              {passHalf
                ? (lang === 'en' ? 'Enter both stations (or leave both empty).' : '乗車駅と降車駅の両方を入力してください（未設定は両方空欄）。')
                : (lang === 'en' ? 'Pre-fills the pass section on outing legs.' : '外出届の「定期 一部区間」に自動入力されます。')}
            </p>
          </div>
          <div className="flex items-center justify-between pt-1">
            <span className={`text-xs font-semibold transition-all ${
              saveStatus === 'saved' ? 'text-emerald-600' :
              saveStatus === 'error' ? 'text-ringo-600' : 'text-transparent'
            }`}>
              {saveStatus === 'saved' ? `✓ ${t('profile_save_success')}` :
               saveStatus === 'error' ? '保存に失敗しました' : ''}
            </span>
            <button
              className="btn-primary"
              disabled={mutation.isPending || !name.trim() || passHalf || (!nameChanged && !passChanged)}
              onClick={() => mutation.mutate()}
            >
              {mutation.isPending ? (
                <span className="flex items-center gap-2">
                  <svg className="animate-spin w-4 h-4" fill="none" viewBox="0 0 24 24">
                    <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
                    <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8v8z" />
                  </svg>
                  保存中...
                </span>
              ) : t('btn_save')}
            </button>
          </div>
        </div>

        {/* Language selector */}
        <div className="card animate-fade-up space-y-4">
          <div>
            <p className="section-title mb-0">{t('profile_lang_label')}</p>
            <h3 className="text-base font-bold text-warmgray-800 mt-0.5">{t('profile_lang_label')}</h3>
            <p className="text-xs text-warmgray-400 mt-1">{t('profile_lang_hint')}</p>
          </div>
          <div className="flex gap-3">
            {LANG_OPTIONS.map((opt) => (
              <button
                key={opt.value}
                onClick={() => setLang(opt.value)}
                className={`flex-1 flex items-center justify-center gap-2.5 px-4 py-3 rounded-xl border-2 text-sm font-semibold transition-all duration-150 ${
                  lang === opt.value
                    ? 'border-ringo-500 bg-ringo-50/60 text-ringo-700 shadow-sm'
                    : 'border-white/60 bg-white/40 text-warmgray-600 hover:border-warmgray-300 hover:bg-white/70'
                }`}
              >
                <span className="text-lg">{opt.flag}</span>
                {opt.label}
                {lang === opt.value && (
                  <svg className="w-4 h-4 text-ringo-500 ml-auto" fill="currentColor" viewBox="0 0 20 20">
                    <path fillRule="evenodd" d="M10 18a8 8 0 100-16 8 8 0 000 16zm3.707-9.293a1 1 0 00-1.414-1.414L9 10.586 7.707 9.293a1 1 0 00-1.414 1.414l2 2a1 1 0 001.414 0l4-4z" clipRule="evenodd" />
                  </svg>
                )}
              </button>
            ))}
          </div>
        </div>

        {/* Notification settings */}
        <div className="card animate-fade-up space-y-4">
          <p className="section-title">{lang === 'ja' ? '通知設定' : 'Notifications'}</p>

          {/* Google Chat webhook */}
          <div>
            <label className="label">{lang === 'ja' ? 'Google Chat Webhook URL' : 'Google Chat Webhook URL'}</label>
            <input
              type="url"
              className="input"
              value={webhookUrl}
              onChange={(e) => setWebhookUrl(e.target.value)}
              placeholder="https://chat.googleapis.com/v1/spaces/..."
            />
            {webhookUrl && !webhookValid && (
              <p className="text-xs text-red-500 mt-1">
                {lang === 'ja' ? 'https://chat.googleapis.com/ から始まるURLを入力してください' : 'URL must start with https://chat.googleapis.com/'}
              </p>
            )}
            {!webhookUrl && (
              <p className="text-xs text-warmgray-400 mt-1">
                {lang === 'ja'
                  ? 'Google Chat スペースの Webhook URL を貼り付けてください'
                  : 'Paste the Incoming Webhook URL from your Google Chat space'}
              </p>
            )}
          </div>

          {/* Toggles */}
          <div className="flex flex-col gap-3">
            {([
              { key: 'email', label: lang === 'ja' ? 'メール通知' : 'Email notifications', desc: lang === 'ja' ? '各イベントでメールを受け取ります' : 'Receive email for each event', value: notifyEmail, set: setNotifyEmail },
              { key: 'gchat', label: lang === 'ja' ? 'Google Chat通知' : 'Google Chat', desc: lang === 'ja' ? 'Webhookに通知を送信します' : 'Send notifications to your webhook', value: notifyGchat, set: setNotifyGchat },
            ] as const).map((item) => (
              <div key={item.key} className="flex items-center justify-between gap-4 bg-white/60 border border-white/70 rounded-xl px-4 py-3">
                <div>
                  <p className="text-sm font-semibold text-warmgray-800">{item.label}</p>
                  <p className="text-xs text-warmgray-400">{item.desc}</p>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={item.value}
                  onClick={() => item.set(!item.value)}
                  className={`relative h-6 w-11 rounded-full transition-colors focus:outline-none ${item.value ? 'bg-ringo-500' : 'bg-warmgray-300'}`}
                >
                  <span className={`absolute top-[3px] left-[3px] h-[18px] w-[18px] rounded-full bg-white shadow-sm transition-transform duration-200 ${item.value ? 'translate-x-[20px]' : 'translate-x-0'}`} />
                </button>
              </div>
            ))}
          </div>

          <div className="flex items-center justify-between pt-1">
            {notifStatus === 'saved'  && <span className="text-xs text-emerald-600">{lang === 'ja' ? '保存しました ✓' : 'Saved ✓'}</span>}
            {notifStatus === 'error'  && <span className="text-xs text-red-500">{lang === 'ja' ? '保存に失敗しました' : 'Save failed'}</span>}
            {notifStatus !== 'saved' && notifStatus !== 'error' && <span />}
            <button
              type="button"
              disabled={notifStatus === 'saving' || !webhookValid}
              onClick={saveNotifications}
              className={`btn-primary text-sm px-5 py-2 ${notifStatus === 'saving' || !webhookValid ? 'opacity-50 cursor-not-allowed' : ''}`}
            >
              {notifStatus === 'saving' ? (lang === 'ja' ? '保存中...' : 'Saving...') : (lang === 'ja' ? '保存する' : 'Save')}
            </button>
          </div>
        </div>

        {/* Read-only info */}
        <div className="card animate-fade-up">
          <p className="section-title mb-4">アカウント情報</p>
          <dl className="space-y-3">
            <div className="flex justify-between text-sm">
              <dt className="text-warmgray-400 font-medium">{t('profile_email_label')}</dt>
              <dd className="text-warmgray-800 font-semibold">{user?.email}</dd>
            </div>
            <div className="flex justify-between text-sm">
              <dt className="text-warmgray-400 font-medium">{t('profile_role_label')}</dt>
              <dd><span className="badge-ringo">{t(`role_${user?.role}`) !== `role_${user?.role}` ? t(`role_${user?.role}`) : (lang === 'en' ? perms.label_en : perms.label)}</span></dd>
            </div>
            {user?.department_name && (
              <div className="flex justify-between text-sm">
                <dt className="text-warmgray-400 font-medium">{t('profile_dept_label')}</dt>
                <dd className="text-warmgray-800 font-semibold">{user.department_name}</dd>
              </div>
            )}
          </dl>
        </div>

      </div>
    </Layout>
  );
}
