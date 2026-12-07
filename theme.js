import { Platform } from 'react-native';

export const colors = {
  white: '#FFFFFF', surface: '#F8FAFC', ink: '#111827', muted: '#4B5563',
  primary: '#2563EB', primaryPressed: '#1D4ED8', tint: '#EDF4FF',
  line: '#E1E8F2', fieldBorder: '#CBD5E1', highlightBorder: '#BFDBFE',
  skeleton: '#E2E8F0', error: '#A3352A', success: '#166534', successSurface: '#F0FDF4',
  waiting: '#854D0E', waitingSurface: '#FEF3C7'
};

const cardShadow = Platform.select({
  web: { boxShadow: '0 10px 30px -10px rgba(17, 24, 39, .12)' },
  ios: { shadowColor: colors.ink, shadowOpacity: 0.08, shadowRadius: 10, shadowOffset: { width: 0, height: 4 } },
  android: { elevation: 1 }
});

export const cardSurface = {
  backgroundColor: colors.white, borderColor: colors.line, borderWidth: 1, borderRadius: 18, ...cardShadow
};

export const fieldChrome = {
  backgroundColor: colors.white, borderColor: colors.fieldBorder, borderWidth: 1, borderRadius: 10, color: colors.ink
};

export const pressFeedback = base => ({ pressed }) => [base, pressed && { opacity: 0.76 }];

export function installWebTheme() {
  if (Platform.OS !== 'web' || typeof document === 'undefined') return;

  const style = document.createElement('style');
  style.textContent = `
    @import url('https://cdn.jsdelivr.net/gh/orioncactus/pretendard@v1.3.9/dist/web/variable/pretendardvariable-dynamic-subset.min.css');
    #root, #root *, [role="dialog"], [role="dialog"] * {
      font-family: 'Pretendard Variable', Pretendard, system-ui, -apple-system, 'Apple SD Gothic Neo', 'Malgun Gothic', sans-serif !important;
    }
    :is([role="button"], [role="radio"], [role="tab"], input, textarea):focus-visible {
      outline: 2px solid ${colors.primary}; outline-offset: 2px;
    }
    input:focus, textarea:focus { border-color: ${colors.primary} !important; }
    @media (hover: hover) {
      :is([role="button"], [role="radio"], [role="tab"]):not([aria-disabled="true"]):hover {
        filter: brightness(.96);
      }
    }
    @media (prefers-reduced-motion: no-preference) {
      :is([role="button"], [role="radio"], [role="tab"], input, textarea) {
        transition: filter 120ms ease, border-color 120ms ease, background-color 120ms ease;
      }
    }
  `;
  document.head.appendChild(style);
  return () => style.remove();
}
