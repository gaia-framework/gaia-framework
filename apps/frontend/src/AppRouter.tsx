import React, { Suspense, lazy } from 'react';
import { Link, matchPath, Navigate, Routes, Route, useLocation, useNavigate } from "react-router-dom";
import { useAuth } from "./hooks";
import { useTheme } from "./hooks/useTheme";
import AuthProgress from './pages/Auth/AuthProgress';
import { isAllowedAbsolutePostLoginRedirect } from "./utils/postLoginRedirect";
import { integrationDetailProvider, integrationPath } from './components/Modals/Settings/integrations/navigation';
import { getSettingsTabFromHash } from './components/Modals/Settings/settingsRoute';

const LoginPage = lazy(() => import('./pages/LoginPage/LoginPage'));
const AuthLogoutPage = lazy(() => import('./pages/Auth/AuthLogoutPage'));
const AuthCallbackPage = lazy(() => import('./pages/Auth/AuthCallbackPage'));
const GoogleRedirectCompletionPage = lazy(() => import('./pages/Auth/GoogleRedirectCompletionPage'));
const AndroidNativeCallbackPage = lazy(() => import('./pages/Auth/AndroidNativeCallbackPage'));
const AppShell = lazy(() => import('./pages/HomePage/AppShell'));
const ChatPage = lazy(() => import('./pages/Chat/ChatPage'));
const LibraryPage = lazy(() => import('./pages/LibraryPage/LibraryPage'));
const IdentityPage = lazy(() => import('./components/Modals/Settings/IdentityPage'));
const IntegrationsPage = lazy(() => import('./components/Modals/Settings/integrations/IntegrationsSettings'));
const ProjectsPage = lazy(() => import('./pages/Projects/ProjectsPage'));
const TasksPage = lazy(() => import('./pages/Tasks/TasksPage'));
const CodePage = lazy(() => import('./pages/Code/CodePage'));
const WatchersPage = lazy(() => import('./pages/Watchers/WatchersPage'));
const DeskPage = lazy(() => import('./pages/Desk/DeskPage'));
const ActivityPage = lazy(() => import('./pages/Activity/ActivityPage'));
const InsightsPage = lazy(() => import('./pages/Insights/InsightsPage'));
const AgentTeamsPage = lazy(() => import('./pages/AgentTeamsPage'));
const WorkflowsPage = lazy(() => import('./pages/Workflows/WorkflowsPage'));
const KnowledgePage = lazy(() => import('./pages/Knowledge/KnowledgePage'));
const PromptsPage = lazy(() => import('./pages/Prompts/PromptsPage'));
const SpeechPage = lazy(() => import('./pages/Speech/SpeechPage'));
const ConnectedDevicesPage = lazy(() => import('./pages/ConnectedDevices/ConnectedDevicesPage'));
const ComputersPage = lazy(() => import('./pages/Computers/ComputersPage'));
const ResetPasswordPage = lazy(() => import('./pages/ResetPasswordPage/ResetPasswordPage'));
const RecoverAccountPage = lazy(() => import('./pages/RecoverAccountPage/RecoverAccountPage'));
const CliOperationAuthorizationPage = lazy(() => import('./pages/Auth/CliOperationAuthorizationPage'));
const CliAuthorizePage = lazy(() => import('./pages/Auth/CliAuthorizePage'));
const ConfirmAccountEmailPage = lazy(() => import('./pages/ConfirmAccountEmailPage/ConfirmAccountEmailPage'));
const GoogleIdentityLinkPage = lazy(() => import('./pages/AccountAccess/GoogleIdentityLinkPage'));
const MicrosoftIdentityLinkPage = lazy(() => import('./pages/AccountAccess/MicrosoftIdentityLinkPage'));
const PasskeyAccountAccessPage = lazy(() => import('./pages/AccountAccess/PasskeyAccountAccessPage'));

const RouteFallback = () => <AuthProgress label="Loading GAIA…" />;

function WorkspaceRoute({ children }: Readonly<React.PropsWithChildren>) {
  const loading = (
    <output className="d-flex flex-grow-1 align-items-center justify-content-center gap-2">
      <span className="spinner-border spinner-border-sm" aria-hidden="true" />
      Loading page…
    </output>
  );

  return <Suspense fallback={loading}>{children}</Suspense>;
}

const ProtectedAppShell: React.FC = () => {
  const { loggedIn, authResolved } = useAuth();
  const location = useLocation();

  if (!authResolved) {
    return <AuthProgress label="Checking your session…" />;
  }

  if (loggedIn) {
    return (
      <Suspense fallback={<RouteFallback />}>
        <AppShell />
      </Suspense>
    );
  }

  if (location.pathname !== '/') {
    const intendedPath = `${location.pathname}${location.search}${location.hash}`;
    return <Navigate to={`/?redirect=${encodeURIComponent(intendedPath)}`} replace />;
  }

  if (getSettingsTabFromHash(location.hash) === 'integrations' && !new URLSearchParams(location.search).has('redirect')) {
    const provider = integrationDetailProvider(location.hash, location.search);
    const intendedPath = integrationPath(provider) + location.search;

    return <Navigate to={`/?redirect=${encodeURIComponent(intendedPath)}`} replace />;
  }

  return (
    <Suspense fallback={<RouteFallback />}>
      <LoginPage />
    </Suspense>
  );
};

const PublicLoginPage: React.FC = () => {
  const { loggedIn, authResolved } = useAuth();
  const location = useLocation();
  const loginParams = new URLSearchParams(location.search);
  const requiresInteractiveNativeLogin = loginParams.get("native_oauth") === "1"
    && (loginParams.has("login_method") || loginParams.get("prompt") === "login");

  if (!authResolved) {
    return <AuthProgress label="Checking your session…" />;
  }

  if (loggedIn && !requiresInteractiveNativeLogin) {
    const redirect = loginParams.get("redirect");
    if (redirect && /^https?:\/\//i.test(redirect) && isAllowedAbsolutePostLoginRedirect(redirect)) {
      window.location.assign(redirect);
      return <RouteFallback />;
    }

    return <Navigate to="/" replace />;
  }

  return (
    <Suspense fallback={<RouteFallback />}>
      <LoginPage />
    </Suspense>
  );
};

const pageTitles: Record<string, string> = {
  '/': 'Chat', '/conversations/:conversationId': 'Chat', '/library': 'Media Library',
  '/integrations/:provider?': 'Integrations',
  '/identity': 'GAIA Identity', '/assistants/:assistantId/identity': 'Assistant identity',
  '/knowledge': 'Knowledge', '/tasks': 'Scheduled tasks', '/prompts': 'Prompts',
  '/projects': 'Projects', '/projects/:projectId': 'Project', '/speech/:mode': 'Speech',
  '/computers': 'Computers',
  '/code': 'Code',
  '/watchers': 'Watchers',
  '/desk/:id?': 'Desk',
  '/activity': 'Activity',
  '/insights': 'Insights',
  '/agent-teams': 'Agent Teams',
  '/workflows': 'Workflows',
  '/workflows/:workflowId': 'Workflow designer',
  '/workflow-executions/:executionId': 'Workflow execution',
  '/connected-devices': 'Connected Devices', '/login': 'Sign in', '/auth/logout': 'Sign out',
  '/reset-password': 'Reset password', '/recover-account': 'Recover account',
  '/confirm-account-email': 'Confirm account email', '/account-access/google/link': 'Link Google account',
  '/account-access/microsoft/link': 'Link Microsoft account', '/account-access/passkeys': 'Passkeys',
  '/cli/authorize': 'Authorize CLI', '/cli/authorize-operation': 'Authorize CLI operation',
  '/auth/callback': 'Sign in', '/auth/google/redirect-complete': 'Sign in',
  '/oauth/native/android/callback': 'Sign in', '/account-access/native/android/callback': 'Account access',
  '/integrations/native/android/callback': 'Integrations', '/speech': 'Speech',
  '/translation': 'Speech', '/transcription': 'Speech',
};

function MissingPage() {
  const { theme } = useTheme();
  return <main data-bs-theme={theme} className="min-vh-100 d-grid align-content-center text-center bg-body text-body p-4">
    <h1>Page not found</h1>
    <p>This address doesn’t lead to a GAIA page.</p>
    <div><Link className="btn btn-primary" to="/">Return to GAIA</Link></div>
  </main>;
}

const AppRouter: React.FC = () => {
  const { pathname, search } = useLocation();
  const navigate = useNavigate();
  const exitSource = () => {
    const params = new URLSearchParams(search);
    for (const key of ['messageId', 'fromChat', 'fromAnswer']) params.delete(key);
    navigate({ pathname, search: params.toString() }, { replace: true });
  };

  React.useEffect(() => {
    const page = Object.entries(pageTitles).find(([path]) => matchPath(path, pathname));
    document.title = `${page?.[1] ?? 'Page not found'} · GAIA`;
  }, [pathname]);

  return (
    <Routes>
      <Route path="/login" element={<PublicLoginPage />} />
      <Route path="/auth/callback" element={<Suspense fallback={<RouteFallback />}><AuthCallbackPage /></Suspense>} />
      <Route path="/auth/google/redirect-complete" element={<Suspense fallback={<RouteFallback />}><GoogleRedirectCompletionPage /></Suspense>} />
      <Route path="/oauth/native/android/callback" element={<Suspense fallback={<RouteFallback />}><AndroidNativeCallbackPage /></Suspense>} />
      <Route path="/account-access/native/android/callback" element={<Suspense fallback={<RouteFallback />}><AndroidNativeCallbackPage /></Suspense>} />
      <Route path="/integrations/native/android/callback" element={<Suspense fallback={<RouteFallback />}><AndroidNativeCallbackPage /></Suspense>} />
      <Route path="/auth/logout" element={<Suspense fallback={<RouteFallback />}><AuthLogoutPage /></Suspense>} />
      <Route path="/cli/authorize-operation" element={<Suspense fallback={<RouteFallback />}><CliOperationAuthorizationPage /></Suspense>} />
      <Route path="/cli/authorize" element={<Suspense fallback={<RouteFallback />}><CliAuthorizePage /></Suspense>} />
      <Route path="/" element={<ProtectedAppShell />}>
        <Route index element={<WorkspaceRoute><ChatPage search={search} /></WorkspaceRoute>} />
        <Route path="conversations/:conversationId" element={<WorkspaceRoute><ChatPage search={search} onExitSource={exitSource} /></WorkspaceRoute>} />
        <Route path="library" element={<WorkspaceRoute><LibraryPage /></WorkspaceRoute>} />
        <Route path="identity" element={<WorkspaceRoute><IdentityPage /></WorkspaceRoute>} />
        <Route path="assistants/:assistantId/identity" element={<WorkspaceRoute><IdentityPage /></WorkspaceRoute>} />
        <Route path="integrations/:provider?" element={<WorkspaceRoute><IntegrationsPage /></WorkspaceRoute>} />
        <Route path="projects" element={<WorkspaceRoute><ProjectsPage /></WorkspaceRoute>} />
        <Route path="projects/:projectId" element={<WorkspaceRoute><ProjectsPage /></WorkspaceRoute>} />
        <Route path="tasks" element={<WorkspaceRoute><TasksPage /></WorkspaceRoute>} />
        <Route path="code" element={<WorkspaceRoute><CodePage /></WorkspaceRoute>} />
        <Route path="watchers" element={<WorkspaceRoute><WatchersPage /></WorkspaceRoute>} />
        <Route path="desk/:id?" element={<WorkspaceRoute><DeskPage /></WorkspaceRoute>} />
        <Route path="activity/:id?" element={<WorkspaceRoute><ActivityPage /></WorkspaceRoute>} />
        <Route path="insights/:id?" element={<WorkspaceRoute><InsightsPage /></WorkspaceRoute>} />
        <Route path="agent-teams" element={<WorkspaceRoute><AgentTeamsPage /></WorkspaceRoute>} />
        <Route path="workflows" element={<WorkspaceRoute><WorkflowsPage /></WorkspaceRoute>} />
        <Route path="workflows/:workflowId" element={<WorkspaceRoute><WorkflowsPage /></WorkspaceRoute>} />
        <Route path="workflow-executions/:executionId" element={<WorkspaceRoute><WorkflowsPage /></WorkspaceRoute>} />
        <Route path="knowledge" element={<WorkspaceRoute><KnowledgePage /></WorkspaceRoute>} />
        <Route path="/prompts" element={<WorkspaceRoute><PromptsPage /></WorkspaceRoute>} />
        <Route path="speech" element={<Navigate to="/speech/transcription" replace />} />
        <Route path="speech/:mode" element={<WorkspaceRoute><SpeechPage /></WorkspaceRoute>} />
        <Route path="translation" element={<Navigate to="/speech/translation" replace />} />
        <Route path="transcription" element={<Navigate to="/speech/transcription" replace />} />
        <Route path="connected-devices" element={<WorkspaceRoute><ConnectedDevicesPage /></WorkspaceRoute>} />
        <Route path="computers" element={<WorkspaceRoute><ComputersPage /></WorkspaceRoute>} />
      </Route>
      <Route path="/reset-password" element={<Suspense fallback={<RouteFallback />}><ResetPasswordPage /></Suspense>} />
      <Route path="/recover-account" element={<Suspense fallback={<RouteFallback />}><RecoverAccountPage /></Suspense>} />
      <Route path="/confirm-account-email" element={<Suspense fallback={<RouteFallback />}><ConfirmAccountEmailPage /></Suspense>} />
      <Route path="/account-access/google/link" element={<Suspense fallback={<RouteFallback />}><GoogleIdentityLinkPage /></Suspense>} />
      <Route path="/account-access/microsoft/link" element={<Suspense fallback={<RouteFallback />}><MicrosoftIdentityLinkPage /></Suspense>} />
      <Route path="/account-access/passkeys" element={<Suspense fallback={<RouteFallback />}><PasskeyAccountAccessPage /></Suspense>} />
      <Route path="*" element={<MissingPage />} />
    </Routes>
  );
};

export default AppRouter;
