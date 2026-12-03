import { createTheme } from '@mui/material/styles';
import type {} from '@mui/x-data-grid/themeAugmentation';
import type { Theme } from '../contexts/ThemeContext';

export const adminColors = {
  dark: {
    canvas: '#202020', surface: '#282828', sidebar: '#232323', raised: '#303030',
    border: '#3d3d3d', text: '#f2f3f5', muted: '#b2b5bd', accent: '#8bbcff',
    accentHover: '#aed0ff', accentText: '#15243a', accentSoft: '#2c394b',
    danger: '#ffaaa4', dangerSoft: '#432d2d', success: '#8fd6af', successSoft: '#293b31',
    warning: '#ebc77e', warningSoft: '#3e3525', shadow: '0 4px 20px rgba(0, 0, 0, 0.12)',
  },
  light: {
    canvas: '#f4f5f7', surface: '#ffffff', sidebar: '#fafbfc', raised: '#f7f8fa',
    border: '#dce0e6', text: '#202630', muted: '#606a78', accent: '#245ec7',
    accentHover: '#194ca9', accentText: '#ffffff', accentSoft: '#eaf1fd',
    danger: '#b43232', dangerSoft: '#fceeee', success: '#247249', successSoft: '#eaf6ef',
    warning: '#835b12', warningSoft: '#fbf3e2', shadow: '0 4px 20px rgba(24, 39, 60, 0.04)',
  },
} as const;

export const createAdminTheme = (mode: Theme) => {
  const colors = adminColors[mode];
  return createTheme({
    palette: {
      mode,
      primary: { main: colors.accent, contrastText: colors.accentText },
      background: { default: colors.canvas, paper: colors.surface },
      text: { primary: colors.text, secondary: colors.muted },
      divider: colors.border,
      error: { main: colors.danger },
      success: { main: colors.success },
      warning: { main: colors.warning },
    },
    shape: { borderRadius: 10 },
    typography: {
      fontFamily: "'Segoe UI', -apple-system, BlinkMacSystemFont, sans-serif",
      fontSize: 14,
      h5: { fontSize: '1.5rem', fontWeight: 650, letterSpacing: '-0.025em' },
      h6: { fontSize: '1rem', fontWeight: 650 },
      button: { textTransform: 'none', fontWeight: 600, letterSpacing: 0 },
    },
    components: {
      MuiCssBaseline: { styleOverrides: { body: { backgroundColor: colors.canvas } } },
      MuiPaper: { styleOverrides: { root: { backgroundImage: 'none' } } },
      MuiAppBar: { styleOverrides: { root: { background: colors.sidebar, color: colors.text, boxShadow: 'none', borderBottom: `1px solid ${colors.border}` } } },
      MuiButton: {
        defaultProps: { disableElevation: true },
        styleOverrides: {
          root: { borderRadius: 8, minHeight: 38, paddingInline: 14, whiteSpace: 'nowrap', '&.MuiButton-contained.MuiButton-colorError': { color: mode === 'dark' ? '#351615' : '#ffffff' } },
          sizeSmall: { minHeight: 32, paddingInline: 10 },
        },
      },
      MuiIconButton: { styleOverrides: { root: { borderRadius: 8, '&:focus-visible': { outline: `2px solid ${colors.accent}`, outlineOffset: 2 } } } },
      MuiOutlinedInput: { styleOverrides: {
        root: { background: colors.surface, borderRadius: 8, '& .MuiOutlinedInput-notchedOutline': { borderColor: colors.border } },
        input: { fontSize: '0.875rem' },
      } },
      MuiInputLabel: { styleOverrides: { root: { fontSize: '0.875rem' } } },
      MuiDialog: { styleOverrides: { paper: { border: `1px solid ${colors.border}`, borderRadius: 14, backgroundImage: 'none', width: 'calc(100% - 32px)', margin: 16 } } },
      MuiDialogTitle: { styleOverrides: { root: { padding: '24px 24px 18px', fontSize: '1.2rem', fontWeight: 650 } } },
      MuiDialogContent: { styleOverrides: { root: { padding: 24 }, dividers: { borderColor: colors.border } } },
      MuiDialogActions: { styleOverrides: { root: { padding: '16px 24px', gap: 8, flexWrap: 'wrap' } } },
      MuiMenu: { styleOverrides: { paper: { border: `1px solid ${colors.border}`, borderRadius: 10, boxShadow: colors.shadow, minWidth: 180 } } },
      MuiMenuItem: { styleOverrides: { root: { fontSize: '0.875rem', minHeight: 40, gap: 8 } } },
      MuiTooltip: { defaultProps: { arrow: true }, styleOverrides: { tooltip: { fontSize: '0.75rem', maxWidth: 440, overflowWrap: 'anywhere' } } },
      MuiAlert: { styleOverrides: { root: { borderRadius: 8, alignItems: 'center' }, action: { paddingTop: 0, alignItems: 'center' } } },
      MuiChip: { styleOverrides: { root: { borderRadius: 6, fontWeight: 600 } } },
      MuiTableCell: { styleOverrides: {
        root: { borderColor: colors.border, padding: '14px 16px', fontSize: '0.8125rem' },
        head: { background: colors.raised, color: colors.muted, fontWeight: 600, whiteSpace: 'nowrap' },
      } },
      MuiTableRow: { styleOverrides: { root: { '&:last-child td': { borderBottom: 0 } } } },
      MuiDataGrid: {
        defaultProps: { rowHeight: 56, columnHeaderHeight: 46 },
        styleOverrides: {
          root: {
            border: 0, borderRadius: 0, fontSize: '0.8125rem',
            '--DataGrid-containerBackground': colors.raised,
            '--DataGrid-rowBorderColor': colors.border,
            '--DataGrid-overlayHeight': '160px',
          },
          columnHeader: { color: colors.muted, fontSize: '0.75rem' },
          columnHeaderTitle: { fontWeight: 600 },
          columnSeparator: { color: colors.border },
          cell: { display: 'flex', alignItems: 'center', paddingInline: 16 },
          footerContainer: { borderColor: colors.border, minHeight: 56 },
        },
      },
    },
  });
};
