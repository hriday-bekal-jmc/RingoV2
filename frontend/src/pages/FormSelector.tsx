/**
 * Form selector page — shown when user clicks "作成" on dashboard.
 * Lists all active application forms as a vertical list (rakumo-style); click
 * navigates to the dedicated form entry page at /applications/new/:templateCode.
 */

import { useNavigate } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { useAuth } from '../context/AuthContext';
import { useLang } from '../context/LanguageContext';
import Layout from '../components/common/Layout';
import PatternBadge from '../components/common/PatternBadge';
import Icon from '../components/common/Icon';
import TruncateTooltip from '../components/common/TruncateTooltip';
import { CHIP_TONE } from '../components/common/ActionButton';
import { templateLabel } from '../config/templateLabels';
import { resolveTemplateIconTone } from '../config/templateTones';
import apiClient from '../services/apiClient';
import RingoLoader from '../components/common/RingoLoader';
import { useDelayedLoading } from '../hooks/useDelayedLoading';

interface TemplateTile {
  id:             string;
  code:           string;
  title:          string;
  title_ja:       string;
  pattern_id:     number;
  icon:           string | null;
  icon_tone:      string | null;
  description_ja: string | null;
  description_en: string | null;
}

export default function FormSelector() {
  const { loading } = useAuth();
  const { lang } = useLang();
  const navigate = useNavigate();

  const { data: templates, isLoading } = useQuery<TemplateTile[]>({
    queryKey: ['templates', 'active'],
    queryFn: async () => (await apiClient.get('/templates')).data,
    enabled: !loading,
    staleTime: 300_000,
  });

  const showLoader = useDelayedLoading(isLoading);

  return (
    <Layout title={lang === 'en' ? 'New Application' : '申請フォーム'}>
      <div className="max-w-6xl mx-auto space-y-6">
        {/* Header */}
        <div className="animate-fade-up">
          <button
            onClick={() => navigate('/dashboard')}
            className="flex items-center gap-1.5 text-xs font-semibold text-warmgray-400 hover:text-warmgray-700 transition-colors mb-4"
          >
            <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2.5}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M15.75 19.5L8.25 12l7.5-7.5" />
            </svg>
            {lang === 'en' ? 'Back to dashboard' : 'ダッシュボードに戻る'}
          </button>
          <p className="section-title mb-0">{lang === 'en' ? 'Select form' : '申請フォームを選択'}</p>
          <h2 className="text-2xl font-bold text-warmgray-800 mt-1">
            {lang === 'en' ? 'New Application' : '新規申請'}
          </h2>
          <p className="text-sm text-warmgray-400 mt-1">
            {lang === 'en' ? 'Choose the form type that matches your request.' : '申請内容に合ったフォームを選んでください。'}
          </p>
        </div>

        {/* Template list — each form its own card, title/description in separate columns */}
        {showLoader ? (
          <RingoLoader.Block />
        ) : isLoading ? null : (
          <div className="space-y-2.5 stagger">
            {(templates ?? []).map((tmpl) => {
              const label = templateLabel(tmpl.code, lang, tmpl.title_ja, tmpl.title);
              const desc = lang === 'en' ? (tmpl.description_en ?? tmpl.description_ja) : tmpl.description_ja;
              const { icon, tone } = resolveTemplateIconTone(tmpl);

              return (
                <button
                  key={tmpl.id}
                  onClick={() => navigate(`/applications/new/${tmpl.code}`)}
                  aria-label={label}
                  className="group animate-fade-up card !py-3.5 w-full grid grid-cols-[auto_1fr_auto] sm:grid-cols-[auto_1fr_1fr_auto] items-center gap-4 text-left hover:shadow-card-hover hover:-translate-y-0.5 transition-all duration-200 cursor-pointer"
                >
                  <div className={`shrink-0 w-11 h-11 rounded-xl flex items-center justify-center border border-white/60 ${CHIP_TONE[tone]}`}>
                    <Icon name={icon} className="w-5 h-5" />
                  </div>

                  <div className="min-w-0 flex items-center gap-2">
                    <TruncateTooltip
                      text={label}
                      wrapClassName="min-w-0"
                      className="text-sm font-bold text-warmgray-800 group-hover:text-ringo-600 transition-colors leading-tight"
                    />
                    <PatternBadge patternId={tmpl.pattern_id} size="sm" className="shrink-0" />
                  </div>

                  <TruncateTooltip
                    text={desc ?? ''}
                    wrapClassName="hidden sm:block min-w-0"
                    className="text-[11px] text-warmgray-400 leading-relaxed"
                  />

                  <Icon name="arrow-right" className="w-4 h-4 text-warmgray-300 group-hover:text-ringo-400 shrink-0 transition-colors" />
                </button>
              );
            })}
          </div>
        )}
      </div>
    </Layout>
  );
}
