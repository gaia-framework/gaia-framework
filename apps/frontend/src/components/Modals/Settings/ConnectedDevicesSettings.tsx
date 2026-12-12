import { FiSmartphone } from 'react-icons/fi';
import WorkspacePageHeader from '../../Layout/WorkspacePageHeader';
import React, { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Alert, Button, Form, Modal, Spinner } from 'react-bootstrap';
import { Button as MuiButton, CircularProgress, Dialog, DialogActions, DialogContent, DialogTitle, Typography } from '@mui/material';
import { useNavigate } from 'react-router-dom';
import type {
  ConnectedDevice,
  ConnectedDeviceCommandHistoryItem,
  ConnectedDeviceEnrollment,
  ConnectedDeviceEvent,
  ConnectedDeviceEventDeliveryHealth,
  ConnectedDeviceEventRule,
  ConnectedDeviceEventRuleCondition,
  ConnectedDeviceEventRuleEffect,
  ConnectedDeviceRuntime,
  ConnectedDeviceRuntimeMetadata,
  CreateConnectedDeviceEventRuleRequest,
  CreateConnectedDeviceEnrollmentResponse,
  DeviceActionDescriptor,
  DeviceEventDescriptor,
  RotateConnectedDeviceCredentialResponse,
} from '@gaia-framework/browser-sdk';
import { useServices } from '../../../hooks/useServices';
import { useTheme } from '../../../hooks/useTheme';
import { DeviceRuleDialog } from './connectedDevices/rules/DeviceRuleDialog';
import { DeviceRulesSection } from './connectedDevices/rules/DeviceRulesSection';
import { buildDeviceRuleEventTypeOptions } from './connectedDevices/rules/deviceRuleEvents';
import {
  CONNECTED_DEVICE_RULE_MAX_HOURLY_ATTEMPT_LIMIT,
  defaultRuleForm,
  conditionFormMode,
  conditionValueText,
  hasStructuredConditionValue,
  parseConditionJson,
  effectToForm,
  findActionDescriptor,
  getDefaultParameterValue,
  serializeRuleEffect,
  validateCameraRuleEffect,
  type DeviceRuleEffectFormState,
  type DeviceRuleFormState,
} from './connectedDevices/rules/deviceRuleForm';
import { FleetHistoryRange, type FleetHistoryTimeRange } from './connectedDevices/FleetHistoryRange';
import { enqueueFleetRead } from './connectedDevices/fleetRefreshQueue';
import { useFleetAutoRefresh } from './connectedDevices/useFleetAutoRefresh';
import { ATTENTION_COMMAND_STATUSES, attentionComponents, deviceNeedsAttention, fleetAutoRefreshMessage } from './connectedDevices/deviceFleetPresentation';
import { useFleetViewState } from './connectedDevices/useFleetViewState';
import { sortFleetDevices } from './connectedDevices/deviceFleetSort';
import type { ConnectedDevicesFleetTab, DeviceSort } from './connectedDevices/fleetViewState';
import './ConnectedDevicesSettings.css';

const RealtimeMediaFleet = lazy(() => (
  import('./connectedDevices/live/RealtimeMediaFleet')
    .then(module => ({ default: module.RealtimeMediaFleet }))
));

const permissionKeys = ['read', 'write', 'shell', 'gui'] as const;

const formatDate = (value?: string | null) => value ? new Date(value).toLocaleString() : 'Not reported';

const formatRelativeAge = (value?: string | null, nowMs = Date.now()) => {
  if (!value) return undefined;
  const timestamp = new Date(value).getTime();
  if (!Number.isFinite(timestamp)) return undefined;
  const seconds = Math.max(0, Math.floor((nowMs - timestamp) / 1000));
  if (seconds < 60) return `${seconds}s ago`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  return `${days}d ago`;
};

const getAllowedPermissions = (permissions?: Partial<Record<typeof permissionKeys[number], boolean>>) =>
  permissions ? permissionKeys.filter(key => permissions[key] !== false) : [];

const getDefaultBackendApiUrl = () => `${window.location.origin.replace(/\/$/, '')}/api/v1`;

const isRevokedDevice = (device: ConnectedDevice) =>
  device.status?.toLowerCase() === 'revoked';

const getDeviceStatusClass = (device: ConnectedDevice) => {
  if (isRevokedDevice(device)) return 'connected-device-card--revoked';
  return device.status?.toLowerCase() === 'online'
    ? 'connected-device-card--online'
    : 'connected-device-card--offline';
};

const getDeviceDisplayName = (device: ConnectedDevice) =>
  device.label || device.deviceName || 'Connected device';

const matchesDeviceSearch = (device: ConnectedDevice, search: string) => {
  const query = search.trim().toLocaleLowerCase();
  const connection = device.latestConnection?.status === 'connected' ? device.latestConnection : undefined;
  const actions = connection?.actionDescriptors || device.actionDescriptors || [];
  const events = connection?.eventDescriptors || device.eventDescriptors || [];
  const terms = [
    device.id, device.label, device.deviceName, device.platform, device.deviceKind,
    formatTransport(device), ...(connection?.supportedActions || device.supportedActions || []),
    ...(connection?.supportedEvents || device.supportedEvents || []),
    ...actions.flatMap(action => [action.action, action.label, action.capability, action.capabilityLabel]),
    ...events.flatMap(event => [event.event, event.label, event.capability, event.capabilityLabel]),
    ...(device.components ?? []).flatMap(component => [component.id, component.label, component.type]),
  ];

  return !query || terms.some(term => term?.toLocaleLowerCase().includes(query));
};

const formatTimeRemaining = (expiresAt?: string, nowMs = Date.now()) => {
  if (!expiresAt) return 'Not reported';
  const remainingMs = new Date(expiresAt).getTime() - nowMs;
  if (remainingMs <= 0) return 'Expired';
  const totalSeconds = Math.ceil(remainingMs / 1000);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return minutes > 0 ? `${minutes}m ${seconds.toString().padStart(2, '0')}s` : `${seconds}s`;
};

const enrollmentStatus = (enrollment: ConnectedDeviceEnrollment, nowMs: number) =>
  enrollment.status === 'pending' && new Date(enrollment.expiresAt).getTime() <= nowMs
    ? 'expired'
    : enrollment.status;

const getCredentialImportCommand = (runtime: string, backendApiUrl: string, deviceId: string) =>
  `GAIA_DEVICE_KEY=<paste-key-from-GAIA> yarn device:credentials import --runtime ${runtime} --backend ${backendApiUrl} --device-id ${deviceId}`;

const CUSTOM_LOCAL_AGENT_RUNTIME_VALUE = '__custom_local_agent_runtime__';
const CUSTOM_RUNTIME_NAME_PATTERN = /^[A-Za-z0-9._:-]+$/;

const getDeviceRuntimeCommandName = (device: ConnectedDevice) => {
  const runtime = device.clientKind?.replace(/-device-runtime$/, '').trim();
  return runtime || '<runtime>';
};

const EVENT_DIALOG_PAGE_SIZE = 50;
const FLEET_HISTORY_PAGE_SIZE = 50;

type ConnectedDevicesSurface = 'page' | 'settings';

interface ConnectedDevicesSettingsProps {
  surface?: ConnectedDevicesSurface;
  initialRuleId?: string | null;
}

const ConnectedDevicesSettings: React.FC<ConnectedDevicesSettingsProps> = ({ surface = 'page', initialRuleId }) => {
  const { connectedDevicesService } = useServices();
  const connectedDevicesServiceRef = useRef(connectedDevicesService);
  const { theme } = useTheme();
  const { view, updateView, previousView, returnToPrevious } = useFleetViewState(surface === 'page');
  const {
    tab: activeFleetTab, deviceSearch, deviceStatus: deviceStatusFilter, attentionOnly, showRevoked, sort: deviceSort,
    eventDevice: fleetEventsDeviceId, eventType: fleetEventsEventType, eventSeverity: fleetEventsSeverity,
    eventHasMedia: fleetEventsHasMedia, eventTimeRange,
    commandDevice: commandsDeviceId, commandStatus: commandsStatus, commandAction: commandsAction,
    commandRuntime: commandsRuntimeKind, commandTimeRange,
  } = view;
  const navigate = useNavigate();
  const [devices, setDevices] = useState<ConnectedDevice[]>([]);
  const [loading, setLoading] = useState(true);
  const [actionId, setActionId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [fleetLoadError, setFleetLoadError] = useState<string | null>(null);
  const [deviceEvents, setDeviceEvents] = useState<Record<string, ConnectedDeviceEvent[]>>({});
  const [eventRules, setEventRules] = useState<ConnectedDeviceEventRule[]>([]);
  const [enrollments, setEnrollments] = useState<ConnectedDeviceEnrollment[]>([]);
  const [autoRefresh, setAutoRefresh] = useState(false);
  const loadInFlight = useRef<Promise<void> | null>(null);
  const loadRequestId = useRef(0);
  const fleetEventsInFlight = useRef<Promise<void> | null>(null);
  const commandsInFlight = useRef<Promise<void> | null>(null);
  const queuedEventsKey = useRef<string | null>(null);
  const queuedCommandsKey = useRef<string | null>(null);
  const [pageRefreshing, setPageRefreshing] = useState(false);
  const pageRefreshCount = useRef(0);
  const overviewInFlight = useRef<Promise<void> | null>(null);
  const [overviewError, setOverviewError] = useState(false);
  const [expandedDeviceIds, setExpandedDeviceIds] = useState<Set<string>>(() => new Set(deviceSearch ? [deviceSearch] : []));
  const [devicesUpdatedAt, setDevicesUpdatedAt] = useState<string | null>(null);
  const [ruleDeleteCandidate, setRuleDeleteCandidate] = useState<ConnectedDeviceEventRule | null>(null);
  const [ruleDeleteError, setRuleDeleteError] = useState<string | null>(null);
  const ruleDeleteInFlight = useRef(false);
  const enrollmentFormId = React.useId();
  const pairingCodeRef = useRef<HTMLDivElement>(null);
  const [showEnrollment, setShowEnrollment] = useState(false);
  const [deviceRuntimes, setDeviceRuntimes] = useState<ConnectedDeviceRuntime[]>([]);
  const [runtimeCatalogLoaded, setRuntimeCatalogLoaded] = useState(false);
  const [enrollmentLabel, setEnrollmentLabel] = useState('');
  const [enrollmentDeviceKind, setEnrollmentDeviceKind] = useState('');
  const [enrollmentRuntime, setEnrollmentRuntime] = useState('');
  const [enrollmentTransport, setEnrollmentTransport] = useState<NonNullable<ConnectedDevice['transport']>>('local_agent_websocket');
  const [customEnrollmentRuntime, setCustomEnrollmentRuntime] = useState('');
  const [enrollmentDeviceName, setEnrollmentDeviceName] = useState('');
  const [enrollmentExpiresInMinutes, setEnrollmentExpiresInMinutes] = useState(10);
  const [enrollmentResult, setEnrollmentResult] = useState<CreateConnectedDeviceEnrollmentResponse | null>(null);
  useEffect(() => {
    if (enrollmentResult) pairingCodeRef.current?.focus();
  }, [enrollmentResult]);

  const [creatingEnrollment, setCreatingEnrollment] = useState(false);
  const [enrollmentError, setEnrollmentError] = useState<string | null>(null);
  const [copiedText, setCopiedText] = useState<string | null>(null);
  const [rotationResult, setRotationResult] = useState<{ device: ConnectedDevice; runtime: string; result: RotateConnectedDeviceCredentialResponse } | null>(null);
  const [rotationCandidate, setRotationCandidate] = useState<ConnectedDevice | null>(null);
  const [forgetCandidate, setForgetCandidate] = useState<ConnectedDevice | null>(null);
  const [revokeCandidate, setRevokeCandidate] = useState<ConnectedDevice | null>(null);
  const [revokeError, setRevokeError] = useState<string | null>(null);
  const revokeInFlight = useRef(false);
  const [ruleDialogOpen, setRuleDialogOpen] = useState(false);
  const [ruleForm, setRuleForm] = useState<DeviceRuleFormState>(() => defaultRuleForm());
  const [ruleError, setRuleError] = useState<string | null>(null);
  const [savingRule, setSavingRule] = useState(false);
  const [nowTick, setNowTick] = useState(() => Date.now());
  const [capabilityNowMs, setCapabilityNowMs] = useState(() => Date.now());
  const [eventDialogDevice, setEventDialogDevice] = useState<ConnectedDevice | null>(null);
  const [eventDialogEvents, setEventDialogEvents] = useState<ConnectedDeviceEvent[]>([]);
  const [eventDialogLoading, setEventDialogLoading] = useState(false);
  const [eventDialogLoadingMore, setEventDialogLoadingMore] = useState(false);
  const [eventDialogError, setEventDialogError] = useState<string | null>(null);
  const [eventDialogHasMore, setEventDialogHasMore] = useState(false);
  const [fleetEvents, setFleetEvents] = useState<ConnectedDeviceEvent[]>([]);
  const [fleetEventsLoading, setFleetEventsLoading] = useState(false);
  const [fleetEventsError, setFleetEventsError] = useState<string | null>(null);
  const [fleetEventsHasMore, setFleetEventsHasMore] = useState(false);
  const fleetEventsRequestId = useRef(0);
  const [commands, setCommands] = useState<ConnectedDeviceCommandHistoryItem[]>([]);
  const [overviewCommands, setOverviewCommands] = useState<ConnectedDeviceCommandHistoryItem[]>([]);
  const [commandsLoading, setCommandsLoading] = useState(false);
  const [commandsError, setCommandsError] = useState<string | null>(null);
  const [commandsHasMore, setCommandsHasMore] = useState(false);
  const commandsRequestId = useRef(0);

  const fleetEventsQueryKey = JSON.stringify([
    fleetEventsDeviceId, fleetEventsEventType.trim(), fleetEventsSeverity, fleetEventsHasMedia,
    eventTimeRange.from, eventTimeRange.to,
  ]);
  const commandsQueryKey = JSON.stringify([
    commandsDeviceId, commandsStatus, commandsAction.trim(), commandsRuntimeKind,
    commandTimeRange.from, commandTimeRange.to,
  ]);

  useEffect(() => {
    if (deviceSearch) setExpandedDeviceIds(current => new Set([...current, deviceSearch]));
  }, [deviceSearch]);

  useEffect(() => {
    if (!showEnrollment || !enrollmentResult) return undefined;
    const timer = window.setInterval(() => setNowTick(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [showEnrollment, enrollmentResult]);

  useEffect(() => {
    const timer = window.setInterval(() => setCapabilityNowMs(Date.now()), 10_000);
    return () => window.clearInterval(timer);
  }, []);

  const backendApiUrl = useMemo(() => getDefaultBackendApiUrl(), []);
  const trimmedEnrollmentRuntime = enrollmentRuntime.trim();
  const customRuntimeSelected = trimmedEnrollmentRuntime === CUSTOM_LOCAL_AGENT_RUNTIME_VALUE;
  const effectiveEnrollmentRuntime = customRuntimeSelected ? customEnrollmentRuntime.trim() : trimmedEnrollmentRuntime;
  const selectedRuntime = useMemo(
    () => customRuntimeSelected ? undefined : deviceRuntimes.find(runtime => runtime.name === trimmedEnrollmentRuntime),
    [customRuntimeSelected, deviceRuntimes, trimmedEnrollmentRuntime],
  );
  const supportedEnrollmentTransports = selectedRuntime?.supportedTransports?.length
    ? selectedRuntime.supportedTransports
    : [selectedRuntime?.transport ?? 'local_agent_websocket'];
  const commandTransport = enrollmentResult?.enrollment.requestedTransport ?? enrollmentTransport;
  const enrollCommand = enrollmentResult
    ? `yarn device:enroll --runtime ${effectiveEnrollmentRuntime} --transport ${commandTransport} --code ${enrollmentResult.userCode} --backend ${backendApiUrl}`
    : '';
  const startCommand = effectiveEnrollmentRuntime
    ? `yarn device:start --runtime ${effectiveEnrollmentRuntime} --transport ${commandTransport}`
    : '';
  const enrollmentExpired = enrollmentResult
    ? new Date(enrollmentResult.enrollment.expiresAt).getTime() <= Date.now()
    : false;
  const enrollmentTimeRemaining = useMemo(
    () => formatTimeRemaining(enrollmentResult?.enrollment.expiresAt, nowTick),
    [enrollmentResult?.enrollment.expiresAt, nowTick],
  );
  const revokedDeviceCount = useMemo(() => devices.filter(isRevokedDevice).length, [devices]);
  const fleetDevices = useMemo(
    () => sortFleetDevices(showRevoked ? devices : devices.filter(device => !isRevokedDevice(device)), deviceSort),
    [deviceSort, devices, showRevoked],
  );
  const visibleDevices = useMemo(
    () => fleetDevices.filter(device =>
      (!deviceStatusFilter || device.status?.toLowerCase() === deviceStatusFilter)
      && (!attentionOnly || deviceNeedsAttention(device))
      && matchesDeviceSearch(device, deviceSearch),
    ),
    [attentionOnly, fleetDevices, deviceSearch, deviceStatusFilter],
  );
  const hasDeviceFilters = Boolean(deviceSearch.trim() || deviceStatusFilter || attentionOnly);
  const allVisibleDetailsExpanded = visibleDevices.length > 0
    && visibleDevices.every(device => expandedDeviceIds.has(device.id));
  const eventTypeOptions = useMemo(
    () => buildDeviceRuleEventTypeOptions(devices, deviceEvents, eventRules),
    [devices, deviceEvents, eventRules],
  );
  const hiddenRevokedCount = showRevoked ? 0 : revokedDeviceCount;
  const onlineDeviceCount = useMemo(
    () => devices.filter(device => device.status?.toLowerCase() === 'online').length,
    [devices],
  );
  const offlineDeviceCount = useMemo(
    () => devices.filter(device => !isRevokedDevice(device) && device.status?.toLowerCase() !== 'online').length,
    [devices],
  );
  const degradedComponentCount = useMemo(
    () => devices.reduce((count, device) => count + attentionComponents(device).length, 0),
    [devices],
  );
  const failedCommandCount = useMemo(
    () => overviewCommands.filter(command => ATTENTION_COMMAND_STATUSES.includes(command.status)).length,
    [overviewCommands],
  );

  useEffect(() => {
    connectedDevicesServiceRef.current = connectedDevicesService;
  }, [connectedDevicesService]);

  const loadRecentEvents = useCallback(async (deviceList: ConnectedDevice[]) => {
    const entries = await Promise.all(
      deviceList
        .filter(device => device.status !== 'revoked')
        .map(async device => {
          try {
            return [device.id, await connectedDevicesServiceRef.current.listEvents(device.id, { limit: 3 })] as const;
          } catch {
            return [device.id, []] as const;
          }
        }),
    );
    setDeviceEvents(Object.fromEntries(entries));
  }, []);

  const loadEventDialogPage = useCallback(async (device: ConnectedDevice, offset: number) => {
    const events = await connectedDevicesServiceRef.current.listEvents(device.id, {
      limit: EVENT_DIALOG_PAGE_SIZE,
      offset,
    });
    setEventDialogEvents(current => offset === 0 ? events : [...current, ...events]);
    setEventDialogHasMore(events.length === EVENT_DIALOG_PAGE_SIZE);
  }, []);

  const openDeviceEvents = useCallback((device: ConnectedDevice) => {
    setEventDialogDevice(device);
    setEventDialogEvents([]);
    setEventDialogError(null);
    setEventDialogHasMore(false);
    setEventDialogLoading(true);
    void loadEventDialogPage(device, 0)
      .catch(loadError => setEventDialogError(loadError instanceof Error ? loadError.message : 'Failed to load device events.'))
      .finally(() => setEventDialogLoading(false));
  }, [loadEventDialogPage]);

  const loadMoreDeviceEvents = useCallback(() => {
    if (!eventDialogDevice || eventDialogLoadingMore) {
      return;
    }

    setEventDialogLoadingMore(true);
    setEventDialogError(null);
    void loadEventDialogPage(eventDialogDevice, eventDialogEvents.length)
      .catch(loadError => setEventDialogError(loadError instanceof Error ? loadError.message : 'Failed to load more device events.'))
      .finally(() => setEventDialogLoadingMore(false));
  }, [eventDialogDevice, eventDialogEvents.length, eventDialogLoadingMore, loadEventDialogPage]);

  const loadFleetEventsPage = useCallback(async (offset: number, requestId: number) => {
    const events = await connectedDevicesServiceRef.current.listFleetEvents({
      deviceId: fleetEventsDeviceId || undefined,
      eventType: fleetEventsEventType.trim() || undefined,
      severity: fleetEventsSeverity ? fleetEventsSeverity as ConnectedDeviceEvent['severity'] : undefined,
      hasMedia: fleetEventsHasMedia || undefined,
      ...eventTimeRange,
      limit: FLEET_HISTORY_PAGE_SIZE,
      offset,
    });
    if (requestId !== fleetEventsRequestId.current) return;

    setFleetEvents(current => offset === 0 ? events : [...current, ...events]);
    setFleetEventsHasMore(events.length === FLEET_HISTORY_PAGE_SIZE);
  }, [fleetEventsDeviceId, fleetEventsEventType, fleetEventsHasMedia, fleetEventsSeverity, eventTimeRange]);

  const queueFleetEventsPage = useCallback((offset: number, background = false) => {
    if (queuedEventsKey.current !== fleetEventsQueryKey) {
      queuedEventsKey.current = fleetEventsQueryKey;
      fleetEventsInFlight.current = null;
    }
    if (background && fleetEventsInFlight.current) return fleetEventsInFlight.current;
    const requestId = ++fleetEventsRequestId.current;

    setFleetEventsLoading(true);
    setFleetEventsError(null);
    return enqueueFleetRead(fleetEventsInFlight, () => loadFleetEventsPage(offset, requestId))
      .catch(loadError => {
        if (requestId === fleetEventsRequestId.current) setFleetEventsError(loadError instanceof Error ? loadError.message : 'Failed to load device events.');
      })
      .finally(() => {
        if (requestId === fleetEventsRequestId.current) setFleetEventsLoading(false);
      });
  }, [fleetEventsQueryKey, loadFleetEventsPage]);

  const refreshFleetEvents = useCallback((background = false) => queueFleetEventsPage(0, background), [queueFleetEventsPage]);
  const loadMoreFleetEvents = useCallback(() => queueFleetEventsPage(fleetEvents.length), [fleetEvents.length, queueFleetEventsPage]);

  const loadCommandsPage = useCallback(async (offset: number, requestId: number) => {
    const history = await connectedDevicesServiceRef.current.listCommands({
      deviceId: commandsDeviceId || undefined,
      status: commandsStatus && commandsStatus !== 'attention' ? commandsStatus : undefined,
      statusGroup: commandsStatus === 'attention' ? 'attention' : undefined,
      ...commandTimeRange,
      action: commandsAction.trim() || undefined,
      runtimeKind: commandsRuntimeKind ? commandsRuntimeKind as ConnectedDevice['runtimeKind'] : undefined,
      limit: FLEET_HISTORY_PAGE_SIZE,
      offset,
    });
    if (requestId !== commandsRequestId.current) return;

    setCommands(current => offset === 0 ? history : [...current, ...history]);
    setCommandsHasMore(history.length === FLEET_HISTORY_PAGE_SIZE);
  }, [commandsAction, commandsDeviceId, commandsRuntimeKind, commandsStatus, commandTimeRange]);

  const queueCommandsPage = useCallback((offset: number, background = false) => {
    if (queuedCommandsKey.current !== commandsQueryKey) {
      queuedCommandsKey.current = commandsQueryKey;
      commandsInFlight.current = null;
    }
    if (background && commandsInFlight.current) return commandsInFlight.current;
    const requestId = ++commandsRequestId.current;

    setCommandsLoading(true);
    setCommandsError(null);
    return enqueueFleetRead(commandsInFlight, () => loadCommandsPage(offset, requestId))
      .catch(loadError => {
        if (requestId === commandsRequestId.current) setCommandsError(loadError instanceof Error ? loadError.message : 'Failed to load command history.');
      })
      .finally(() => {
        if (requestId === commandsRequestId.current) setCommandsLoading(false);
      });
  }, [commandsQueryKey, loadCommandsPage]);

  const refreshCommands = useCallback((background = false) => queueCommandsPage(0, background), [queueCommandsPage]);
  const loadMoreCommands = useCallback(() => queueCommandsPage(commands.length), [commands.length, queueCommandsPage]);

  const fetchOverviewCommands = useCallback(async () => {
    try {
      const history = await connectedDevicesServiceRef.current.listCommands({ limit: FLEET_HISTORY_PAGE_SIZE, offset: 0 });
      setOverviewCommands(history);
      setOverviewError(false);
    } catch {
      setOverviewError(true);
    }
  }, []);

  const refreshOverviewCommands = useCallback((background = false) => {
    if (background && overviewInFlight.current) return overviewInFlight.current;
    return enqueueFleetRead(overviewInFlight, fetchOverviewCommands);
  }, [fetchOverviewCommands]);

  const loadFleetRules = useCallback(async () => {
    const limit = 100;
    const service = connectedDevicesServiceRef.current;
    const rules = await service.listEventRules({ limit });

    if (initialRuleId && initialRuleId !== 'new' && !rules.some(rule => rule.id === initialRuleId)) {
      for (let offset = limit; rules.length === offset; offset += limit) {
        const more = await service.listEventRules({ limit, offset });
        rules.push(...more);
        if (more.some(rule => rule.id === initialRuleId)) break;
      }
    }

    return rules;
  }, [initialRuleId]);

  const fetchFleetState = useCallback(async (silent: boolean, includeRecentEvents: boolean) => {
    try {
      const [deviceList, runtimeList, rules] = await Promise.all([
        connectedDevicesServiceRef.current.listDevices(),
        connectedDevicesServiceRef.current.listDeviceRuntimes().catch(() => []),
        loadFleetRules().catch(() => null),
      ]);
      setDevices(deviceList);
      setDevicesUpdatedAt(new Date().toISOString());
      if (rules) setEventRules(rules);
      setEnrollments(await connectedDevicesServiceRef.current.listEnrollments({ limit: 8 }).catch(() => []));
      setDeviceRuntimes(runtimeList);
      setRuntimeCatalogLoaded(true);
      if (includeRecentEvents) await loadRecentEvents(deviceList);
      setFleetLoadError(null);
    } catch (loadError) {
      if (!silent) setFleetLoadError(loadError instanceof Error ? loadError.message : 'Failed to load connected devices.');
    }
  }, [loadRecentEvents, loadFleetRules]);

  const load = useCallback((background = false, silent = false, includeRecentEvents = true) => {
    if (background && loadInFlight.current) return loadInFlight.current;
    const requestId = ++loadRequestId.current;
    if (!background) setLoading(true);

    return enqueueFleetRead(loadInFlight, () => fetchFleetState(silent, includeRecentEvents))
      .finally(() => {
        if (requestId === loadRequestId.current) setLoading(false);
      });
  }, [fetchFleetState]);

  const refreshDevicesSilently = useCallback(() => load(true, true), [load]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (surface === 'page' && activeFleetTab === 'events') {
      void refreshFleetEvents();
    }
  }, [activeFleetTab, fleetEventsDeviceId, fleetEventsEventType, fleetEventsHasMedia, fleetEventsSeverity, refreshFleetEvents, surface]);

  useEffect(() => {
    if (surface === 'page' && activeFleetTab === 'commands') {
      void refreshCommands();
    }
  }, [activeFleetTab, commandsAction, commandsDeviceId, commandsRuntimeKind, commandsStatus, refreshCommands, surface]);

  useEffect(() => {
    if (surface === 'page' && activeFleetTab === 'overview') {
      void refreshOverviewCommands();
    }
  }, [activeFleetTab, refreshOverviewCommands, surface]);

  useEffect(() => {
    if (!showEnrollment || !enrollmentResult || enrollmentExpired) return undefined;

    const timer = window.setInterval(() => {
      void refreshDevicesSilently();
    }, 3500);

    void refreshDevicesSilently();

    return () => window.clearInterval(timer);
  }, [enrollmentExpired, enrollmentResult, refreshDevicesSilently, showEnrollment]);

  const olderHistory = (activeFleetTab === 'events' && fleetEvents.length > FLEET_HISTORY_PAGE_SIZE)
    || (activeFleetTab === 'commands' && commands.length > FLEET_HISTORY_PAGE_SIZE);
  const editing = Boolean(showEnrollment || ruleDialogOpen || rotationCandidate || rotationResult
    || revokeCandidate || forgetCandidate || ruleDeleteCandidate || eventDialogDevice || actionId);
  const refreshFleet = useCallback(async (background = false) => {
    if (!background) {
      pageRefreshCount.current += 1;
      setPageRefreshing(true);
    }

    const pending: Promise<unknown>[] = [
      load(background, false, activeFleetTab === 'devices'),
      refreshOverviewCommands(background),
    ];
    if (activeFleetTab === 'events') pending.push(refreshFleetEvents(background));
    if (activeFleetTab === 'commands') pending.push(refreshCommands(background));
    await Promise.allSettled(pending);

    if (!background) {
      pageRefreshCount.current -= 1;
      setPageRefreshing(pageRefreshCount.current > 0);
    }
  }, [activeFleetTab, load, refreshCommands, refreshFleetEvents, refreshOverviewCommands]);
  const hidden = useFleetAutoRefresh(surface === 'page' && autoRefresh, editing || olderHistory, () => refreshFleet(true));

  const runAction = async (id: string, action: () => Promise<unknown>) => {
    setActionId(id);
    setError(null);
    try {
      await action();
      await load();
    } catch (actionError) {
      setError(actionError instanceof Error ? actionError.message : 'Device action failed.');
    } finally {
      setActionId(null);
    }
  };

  const applyRuntimeDefaults = useCallback((runtime: ConnectedDeviceRuntime) => {
    if (runtime.defaultLabel) {
      setEnrollmentLabel(current => current.trim() ? current : runtime.defaultLabel ?? current);
    }
    if (runtime.defaultDeviceKind) {
      setEnrollmentDeviceKind(current => current.trim() ? current : runtime.defaultDeviceKind ?? current);
    }
    setEnrollmentTransport(runtime.transport ?? 'local_agent_websocket');
  }, []);

  const selectRuntime = useCallback((runtimeName: string) => {
    setEnrollmentRuntime(runtimeName);
    if (runtimeName === CUSTOM_LOCAL_AGENT_RUNTIME_VALUE) {
      setEnrollmentDeviceName('');
      setEnrollmentTransport('local_agent_websocket');
      return;
    }
    const runtime = deviceRuntimes.find(candidate => candidate.name === runtimeName);
    if (runtime) {
      applyRuntimeDefaults(runtime);
    }
  }, [deviceRuntimes, applyRuntimeDefaults]);

  useEffect(() => {
    if (showEnrollment && !trimmedEnrollmentRuntime && deviceRuntimes.length === 1) {
      selectRuntime(deviceRuntimes[0].name);
    }
  }, [deviceRuntimes, selectRuntime, showEnrollment, trimmedEnrollmentRuntime]);

  const openEnrollment = () => {
    setShowEnrollment(true);
    setEnrollmentError(null);
    setCopiedText(null);
    if (!trimmedEnrollmentRuntime && deviceRuntimes.length === 1) {
      selectRuntime(deviceRuntimes[0].name);
    }
  };

  const createEnrollment = async () => {
    setCreatingEnrollment(true);
    setEnrollmentError(null);
    setCopiedText(null);
    if (!effectiveEnrollmentRuntime) {
      setEnrollmentError("Choose or enter a device runtime before creating a code.");
      setCreatingEnrollment(false);
      return;
    }
    if ((customRuntimeSelected || deviceRuntimes.length === 0) && !CUSTOM_RUNTIME_NAME_PATTERN.test(effectiveEnrollmentRuntime)) {
      setEnrollmentError("Runtime names can use letters, numbers, '.', '_', '-', and ':'.");
      setCreatingEnrollment(false);
      return;
    }
    if (effectiveEnrollmentRuntime.length > 80) {
      setEnrollmentError("Runtime names must be 80 characters or fewer.");
      setCreatingEnrollment(false);
      return;
    }

    try {
      const result = await connectedDevicesServiceRef.current.createEnrollment({
        label: enrollmentLabel.trim() || undefined,
        deviceKind: enrollmentDeviceKind.trim() || undefined,
        deviceName: enrollmentDeviceName.trim() || undefined,
        runtimeKind: customRuntimeSelected ? 'local_agent' : selectedRuntime?.runtimeKind ?? 'local_agent',
        transport: enrollmentTransport,
        expiresInMinutes: enrollmentExpiresInMinutes,
      });
      setEnrollmentResult(result);
      setEnrollments(await connectedDevicesServiceRef.current.listEnrollments({ limit: 8 }).catch(() => []));
    } catch (createError) {
      setEnrollmentError(createError instanceof Error ? createError.message : 'Failed to create enrollment code.');
    } finally {
      setCreatingEnrollment(false);
    }
  };

  const copyText = async (value: string, label: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedText(label);
      window.setTimeout(() => setCopiedText(current => current === label ? null : current), 2000);
    } catch {
      setCopiedText('Copy failed');
    }
  };

  const cancelEnrollment = async (enrollmentId: string) => {
    setActionId(enrollmentId);
    setEnrollmentError(null);
    try {
      await connectedDevicesServiceRef.current.revokeEnrollment(enrollmentId);
      setEnrollments(await connectedDevicesServiceRef.current.listEnrollments({ limit: 8 }));
    } catch (cancelError) {
      setEnrollmentError(cancelError instanceof Error ? cancelError.message : 'Failed to cancel enrollment code.');
    } finally {
      setActionId(null);
    }
  };

  const revokeDevice = async () => {
    const device = revokeCandidate;
    if (!device || revokeInFlight.current) return;
    revokeInFlight.current = true;
    setActionId(device.id);
    const needsReconciliation = Boolean(revokeError);
    setRevokeError(null);
    try {
      const current = needsReconciliation
        ? (await connectedDevicesServiceRef.current.listDevices()).find(candidate => candidate.id === device.id)
        : device;
      if (current && !isRevokedDevice(current)) await connectedDevicesServiceRef.current.revokeDevice(device.id);
      setRevokeCandidate(null);
      await load();
    } catch {
      setRevokeError('Could not confirm device revocation. Refresh the device status before retrying.');
    } finally {
      revokeInFlight.current = false;
      setActionId(null);
    }
  };

  const forgetDevice = async () => {
    const device = forgetCandidate;
    if (!device) {
      return;
    }

    setActionId(device.id);
    setError(null);
    try {
      await connectedDevicesServiceRef.current.deleteDevice(device.id);
      setForgetCandidate(null);
      await load();
    } catch (forgetError) {
      setError(forgetError instanceof Error ? forgetError.message : 'Failed to forget revoked device.');
    } finally {
      setActionId(null);
    }
  };

  const rotateDevice = async () => {
    const device = rotationCandidate;
    if (!device) {
      return;
    }

    setActionId(device.id);
    setError(null);
    try {
      const result = await connectedDevicesServiceRef.current.rotateDeviceCredential(device.id);
      setRotationResult({
        device,
        runtime: getDeviceRuntimeCommandName(device),
        result,
      });
      setRotationCandidate(null);
      await load();
    } catch (rotateError) {
      setError(rotateError instanceof Error ? rotateError.message : 'Failed to rotate device key.');
    } finally {
      setActionId(null);
    }
  };

  const openCreateRule = useCallback((deviceId = '') => {
    setRuleForm(defaultRuleForm(deviceId, ''));
    setRuleError(null);
    setRuleDialogOpen(true);
  }, []);

  const openEditRule = useCallback((rule: ConnectedDeviceEventRule) => {
    setRuleForm({
      id: rule.id,
      name: rule.name,
      deviceId: rule.deviceId || '',
      eventType: rule.eventType,
      conditionMode: conditionFormMode(rule.condition),
      originalCondition: rule.condition,
      conditionPath: rule.condition && 'path' in rule.condition ? rule.condition.path : '',
      conditionValue: rule.condition && 'value' in rule.condition ? conditionValueText(rule.condition.value) : '',
      effects: rule.effects.length > 0 ? rule.effects.map(effectToForm) : defaultRuleForm().effects,
      cooldownSeconds: rule.cooldownSeconds,
      failureBackoffSeconds: rule.failureBackoffSeconds,
      hourlyAttemptLimit: rule.hourlyAttemptLimit,
      enabled: rule.enabled,
    });
    setRuleError(null);
    setRuleDialogOpen(true);
  }, []);

  const openedRule = useRef<string | null>(null);
  useEffect(() => {
    if (!initialRuleId || activeFleetTab !== 'rules' || openedRule.current === initialRuleId) return;

    if (initialRuleId === 'new') {
      openedRule.current = initialRuleId;
      openCreateRule();
      return;
    }

    const rule = eventRules.find(item => item.id === initialRuleId);
    if (rule) {
      openedRule.current = initialRuleId;
      openEditRule(rule);
    }
  }, [initialRuleId, activeFleetTab, eventRules, openEditRule, openCreateRule]);

  const buildParameterPayload = (effect: DeviceRuleEffectFormState): Record<string, unknown> | undefined => {
    const descriptor = findActionDescriptor(devices, ruleForm.deviceId, effect);
    if (!descriptor?.parameters?.length) return undefined;

    const original = effect.action === effect.originalAction ? effect.originalPayload : undefined;
    const payload: Record<string, unknown> = original && typeof original === 'object' && !Array.isArray(original)
      ? { ...original as Record<string, unknown> } : {};
    for (const parameter of descriptor.parameters) {
      const storedValue = effect.parameterValues[parameter.name];
      const originalValue = payload[parameter.name];
      if (storedValue === undefined && originalValue !== undefined && !['string', 'number', 'boolean'].includes(typeof originalValue)) {
        continue;
      }
      delete payload[parameter.name];
      const rawValue = storedValue === undefined || storedValue === ''
        ? getDefaultParameterValue(parameter)
        : storedValue.trim();
      if (!rawValue) {
        if (parameter.required) {
          throw new Error(`${parameter.label} is required.`);
        }
        continue;
      }

      if (parameter.type === 'boolean') {
        payload[parameter.name] = rawValue === 'true';
      } else if (parameter.type === 'number' || parameter.type === 'integer') {
        const numericValue = Number(rawValue);
        if (!Number.isFinite(numericValue) || (parameter.type === 'integer' && !Number.isInteger(numericValue))) {
          throw new Error(`${parameter.label} needs a valid ${parameter.type === 'integer' ? 'integer' : 'number'}.`);
        }
        if (parameter.min !== undefined && numericValue < parameter.min) {
          throw new Error(`${parameter.label} must be at least ${parameter.min}.`);
        }
        if (parameter.max !== undefined && numericValue > parameter.max) {
          throw new Error(`${parameter.label} must be at most ${parameter.max}.`);
        }
        payload[parameter.name] = numericValue;
      } else if (parameter.type === 'enum') {
        const option = parameter.options?.find(candidate => String(candidate.value) === rawValue);
        if (!option) {
          throw new Error(`Choose a valid value for ${parameter.label}.`);
        }
        payload[parameter.name] = option.value;
      } else {
        payload[parameter.name] = rawValue;
      }
    }

    return payload;
  };

  const buildRuleEffect = (effect: DeviceRuleEffectFormState): ConnectedDeviceEventRuleEffect => {
    const payload = effect.type === 'invoke_device_action' ? buildParameterPayload(effect) : undefined;
    return serializeRuleEffect(effect, payload);
  };

  const buildRulePayload = (): CreateConnectedDeviceEventRuleRequest => {
    let condition: ConnectedDeviceEventRuleCondition | null = null;
    const original = ruleForm.originalCondition;
    if (ruleForm.conditionMode === 'payload_equals_json') {
      condition = { operator: 'payload_equals', path: ruleForm.conditionPath.trim(), value: parseConditionJson(ruleForm.conditionValue) };
    } else if (ruleForm.conditionMode === 'payload_equals') {
      const value = original?.operator === 'payload_equals' && !hasStructuredConditionValue(original)
        && conditionValueText(original.value) === ruleForm.conditionValue
        ? original.value : ruleForm.conditionValue;
      condition = { operator: 'payload_equals', path: ruleForm.conditionPath.trim(), value };
    } else if (ruleForm.conditionMode === 'number_greater_than') {
      condition = { operator: 'number_greater_than', path: ruleForm.conditionPath.trim(), value: Number(ruleForm.conditionValue) };
    } else if (ruleForm.conditionMode === 'number_less_than') {
      condition = { operator: 'number_less_than', path: ruleForm.conditionPath.trim(), value: Number(ruleForm.conditionValue) };
    } else if (ruleForm.conditionMode === 'preserved') {
      condition = original ?? null;
    }

    return {
      name: ruleForm.name.trim() || undefined,
      enabled: ruleForm.enabled,
      deviceId: ruleForm.deviceId || (ruleForm.id ? null : undefined),
      eventType: ruleForm.eventType.trim(),
      condition,
      cooldownSeconds: ruleForm.cooldownSeconds,
      failureBackoffSeconds: ruleForm.failureBackoffSeconds,
      hourlyAttemptLimit: ruleForm.hourlyAttemptLimit,
      effects: ruleForm.effects.map(buildRuleEffect),
    };
  };

  const saveRule = async () => {
    setRuleError(null);
    if (!ruleForm.eventType.trim()) {
      setRuleError('Choose or enter an event type.');
      return;
    }
    if (ruleForm.conditionMode !== 'none' && ruleForm.conditionMode !== 'preserved' && !ruleForm.conditionPath.trim()) {
      setRuleError('Condition path is required.');
      return;
    }
    if ((ruleForm.conditionMode === 'number_greater_than' || ruleForm.conditionMode === 'number_less_than')
      && !Number.isFinite(Number(ruleForm.conditionValue))) {
      setRuleError('Numeric conditions need a valid number.');
      return;
    }
    if (!ruleForm.effects.some(effect => effect.enabled)) {
      setRuleError('Enable at least one effect.');
      return;
    }
    if (!Number.isFinite(ruleForm.hourlyAttemptLimit)
      || ruleForm.hourlyAttemptLimit < 1
      || ruleForm.hourlyAttemptLimit > CONNECTED_DEVICE_RULE_MAX_HOURLY_ATTEMPT_LIMIT) {
      setRuleError(`Hourly attempt limit must be between 1 and ${CONNECTED_DEVICE_RULE_MAX_HOURLY_ATTEMPT_LIMIT.toLocaleString()}.`);
      return;
    }
    for (const effect of ruleForm.effects) {
      if (effect.type === 'realtime_media') {
        const validationError = validateCameraRuleEffect(devices, ruleForm.deviceId, effect);
        if (validationError) { setRuleError(validationError); return; }
      }
      if (!effect.enabled) continue;
      if (effect.type === 'run_ai' && !effect.instructions.trim()) {
        setRuleError('AI run effects need instructions.');
        return;
      }
      if (effect.type === 'invoke_device_action') {
        if (!effect.action.trim()) {
          setRuleError('Device action effects need an action name.');
          return;
        }
        if (effect.targetKind === 'device' && !effect.targetDeviceId) {
          setRuleError('Choose a target device or use the event device.');
          return;
        }
        if (effect.timeoutMs.trim() && !Number.isFinite(Number(effect.timeoutMs))) {
          setRuleError('Device action timeout needs a valid number.');
          return;
        }
        try {
          buildParameterPayload(effect);
        } catch (payloadError) {
          setRuleError(payloadError instanceof Error ? payloadError.message : 'Device action input is invalid.');
          return;
        }
      }
      if (effect.delayEnabled) {
        const delaySeconds = Number(effect.delaySeconds);
        if (!Number.isFinite(delaySeconds) || delaySeconds < 1 || delaySeconds > 300) {
          setRuleError('Effect delay must be between 1 and 300 seconds.');
          return;
        }
      }
    }

    setSavingRule(true);
    try {
      const payload = buildRulePayload();
      if (ruleForm.id) {
        await connectedDevicesServiceRef.current.updateEventRule(ruleForm.id, payload);
      } else {
        await connectedDevicesServiceRef.current.createEventRule(payload);
      }
      setRuleDialogOpen(false);
      await load();
    } catch (saveError) {
      setRuleError(saveError instanceof Error ? saveError.message : 'Failed to save device rule.');
    } finally {
      setSavingRule(false);
    }
  };

  const toggleRule = (rule: ConnectedDeviceEventRule) =>
    runAction(rule.id, () => connectedDevicesServiceRef.current.updateEventRule(rule.id, { enabled: !rule.enabled }));

  const deleteRule = async () => {
    if (!ruleDeleteCandidate || ruleDeleteInFlight.current) return;

    ruleDeleteInFlight.current = true;
    setActionId(ruleDeleteCandidate.id);
    setRuleDeleteError(null);

    try {
      await connectedDevicesServiceRef.current.deleteEventRule(ruleDeleteCandidate.id);
      setRuleDeleteCandidate(null);
      await load();
    } catch (deleteError) {
      setRuleDeleteError(deleteError instanceof Error ? deleteError.message : 'Failed to delete device rule.');
    } finally {
      ruleDeleteInFlight.current = false;
      setActionId(null);
    }
  };

  const openDeviceList = (status = '', attention = false) => {
    updateView({ tab: 'devices', deviceSearch: '', deviceStatus: status, attentionOnly: attention, showRevoked: !status });
  };

  const setDeviceDetailsExpanded = (deviceId: string, expanded: boolean) => {
    setExpandedDeviceIds(current => {
      if (current.has(deviceId) === expanded) return current;

      const next = new Set(current);
      if (expanded) next.add(deviceId);
      else next.delete(deviceId);

      return next;
    });
  };

  const toggleVisibleDeviceDetails = () => {
    setExpandedDeviceIds(current => {
      const next = new Set(current);
      for (const device of visibleDevices) {
        if (allVisibleDetailsExpanded) next.delete(device.id);
        else next.add(device.id);
      }

      return next;
    });
  };

  const emptyEventFilters = { eventDevice: '', eventType: '', eventSeverity: '', eventHasMedia: false, eventTimeRange: {} };
  const emptyCommandFilters = { commandDevice: '', commandStatus: '', commandAction: '', commandRuntime: '', commandTimeRange: {} };
  const clearFleetEventFilters = () => updateView(emptyEventFilters);
  const clearCommandFilters = () => updateView(emptyCommandFilters);

  const investigateDevice = (deviceId: string, tab: 'devices' | 'events' | 'commands') => {
    if (tab === 'devices') {
      updateView({ tab, deviceSearch: deviceId, deviceStatus: '', attentionOnly: false, showRevoked: true }, { remember: true });
      setDeviceDetailsExpanded(deviceId, true);
    } else if (tab === 'events') {
      updateView({ ...emptyEventFilters, tab, eventDevice: deviceId }, { remember: true });
    } else {
      updateView({ ...emptyCommandFilters, tab, commandDevice: deviceId }, { remember: true });
    }
  };

  const openConnectedDevicesPage = () => {
    navigate('/connected-devices');
  };

  const compactSettingsOnly = surface === 'settings' && !showEnrollment;

  if (compactSettingsOnly) {
    return (
      <div className={`connected-devices-root connected-devices-root--settings ${theme}`} data-testid="connected-devices-root">
        <h2 className="settings-panel-title">Connected Devices</h2>
        <section className="settings-card connected-devices-settings-card">
          <div className="connected-devices-settings-card__text">
            <p className="connected-devices-copy">
              Manage device health, actions, recent events, camera snapshots, and rules from the fleet console.
            </p>
          </div>
          <div className="connected-devices-settings-card__actions">
            <Button variant="primary" onClick={openConnectedDevicesPage}>Open Connected Devices</Button>
            <Button variant="secondary" onClick={openEnrollment}>Enroll Device</Button>
          </div>
        </section>
      </div>
    );
  }

  return (
    <div className={`connected-devices-root connected-devices-root--${surface} ${theme}`} data-testid="connected-devices-root">
      {surface === 'page' ? (
        <WorkspacePageHeader title="Connected Devices" icon={<FiSmartphone />}
          description="Monitor your devices and manage their rules, events and commands.">
          <Button className="connected-devices-enroll-button" variant="primary" onClick={openEnrollment}>Enroll Device</Button>
          <Button className="connected-devices-refresh" variant="secondary" onClick={() => void refreshFleet()} disabled={loading || pageRefreshing}>Refresh</Button>
        </WorkspacePageHeader>
      ) : (
        <div className="connected-devices-header">
          <div className="connected-devices-header__text">
            <h1 className="connected-devices-title">Connected Devices</h1>
            <p className="connected-devices-copy">Create pairing codes here, or open the fleet console for device health, actions, events, and rules.</p>
          </div>
          <div className="connected-devices-header__actions">
            <Button className="connected-devices-refresh" variant="primary" size="sm" onClick={openConnectedDevicesPage}>Open Connected Devices</Button>
            <Button className="connected-devices-enroll-button" variant="primary" size="sm" onClick={openEnrollment}>Enroll Device</Button>
          </div>
        </div>
      )}

      {surface === 'page' && (
        <div className="connected-devices-freshness">
          <div className="connected-devices-auto-refresh">
            <Form.Check type="switch" id="connected-devices-auto-refresh" label="Auto-refresh" aria-describedby="device-refresh-description" checked={autoRefresh} onChange={event => setAutoRefresh(event.target.checked)} />
            <span id="device-refresh-description">{fleetAutoRefreshMessage(autoRefresh, hidden, editing, olderHistory)}</span>
          </div>
          {devicesUpdatedAt && <span>Device list updated <time dateTime={devicesUpdatedAt} title={formatDate(devicesUpdatedAt)}>{formatRelativeAge(devicesUpdatedAt, capabilityNowMs)}</time></span>}
        </div>
      )}

      {surface === 'page' && (
        <section className="connected-devices-fleet-summary" aria-label="Connected device fleet summary">
          <button type="button" className="connected-devices-fleet-stat connected-devices-fleet-stat--link" aria-label="Show all devices" aria-describedby="connected-fleet-total-count" onClick={() => openDeviceList()}>
            <span>Total devices</span>
            <strong id="connected-fleet-total-count">{devices.length}</strong>
          </button>
          <button type="button" className="connected-devices-fleet-stat connected-devices-fleet-stat--link" aria-label="Show online devices" aria-describedby="connected-fleet-online-count" onClick={() => openDeviceList('online')}>
            <span>Online</span>
            <strong id="connected-fleet-online-count">{onlineDeviceCount}</strong>
          </button>
          <button type="button" className="connected-devices-fleet-stat connected-devices-fleet-stat--link" aria-label="Show offline devices" aria-describedby="connected-fleet-offline-count" onClick={() => openDeviceList('offline')}>
            <span>Offline</span>
            <strong id="connected-fleet-offline-count">{offlineDeviceCount}</strong>
          </button>
          <button type="button" className="connected-devices-fleet-stat connected-devices-fleet-stat--link" aria-label="Show device rules" aria-describedby="connected-fleet-rules-count" onClick={() => updateView({ tab: 'rules' })}>
            <span>Device rules</span>
            <strong id="connected-fleet-rules-count">{eventRules.length}</strong>
          </button>
          <button type="button" className="connected-devices-fleet-stat connected-devices-fleet-stat--link" aria-label="Show devices with degraded components" aria-describedby="fleet-degraded-count" onClick={() => {
            openDeviceList('', true);
            setExpandedDeviceIds(current => new Set([...current, ...devices.filter(deviceNeedsAttention).map(device => device.id)]));
          }}>
            <span>Degraded components</span>
            <strong id="fleet-degraded-count">{degradedComponentCount}</strong>
          </button>
          <button type="button" className="connected-devices-fleet-stat connected-devices-fleet-stat--link" aria-label="Show commands needing attention" aria-describedby="fleet-failed-count" onClick={() => {
            updateView({ ...emptyCommandFilters, tab: 'commands', commandStatus: 'attention' });
          }}>
            <span title="Failures among the most recent 50 commands">Recent failed commands</span>
            <strong id="fleet-failed-count" className={overviewError ? 'fleet-stat-unavailable' : undefined}>{overviewError ? 'Unavailable' : failedCommandCount}</strong>
          </button>
        </section>
      )}

      {fleetLoadError && <div className="connected-devices-state connected-devices-state--error" role="alert">{fleetLoadError}</div>}
      {error && !rotationCandidate && <div className="connected-devices-state connected-devices-state--error" role="alert">{error}</div>}

      {surface === 'page' && (
        <nav className="connected-devices-tabs" aria-label="Connected device fleet views">
          {(['overview', 'devices', 'live', 'rules', 'events', 'commands'] as ConnectedDevicesFleetTab[]).map(tab => (
            <button
              key={tab}
              type="button"
              className={`connected-devices-tab ${activeFleetTab === tab ? 'connected-devices-tab--active' : ''}`}
              aria-pressed={activeFleetTab === tab}
              onClick={() => updateView({ tab })}
            >
              {formatFleetTabLabel(tab)}
            </button>
          ))}
        </nav>
      )}

      {previousView && (
        <div className="connected-devices-investigation-nav">
          <Button variant="secondary" size="sm" onClick={returnToPrevious}>Back to {formatFleetTabLabel(previousView.tab)}</Button>
          <span>Device investigation · your filters are retained</span>
        </div>
      )}

      {showEnrollment && (
        <DeviceEnrollmentSurface
          page={surface === 'page'}
          theme={theme}
          busy={creatingEnrollment}
          formId={enrollmentFormId}
          hasCode={Boolean(enrollmentResult)}
          onClose={() => setShowEnrollment(false)}
        >
          <p>Create a short-lived pairing code and redeem it on the device with <code>gaia-device</code>.</p>
          <p className="connected-devices-enroll-copy">
            <code>Device Kind</code> is GAIA metadata for the connected device. <code>Device Runtime</code> is the runtime name passed to your device-side command.
          </p>
          <Form id={enrollmentFormId} className="connected-devices-enroll-form" onSubmit={(event) => { event.preventDefault(); void createEnrollment(); }}>
            <Form.Group controlId="connected-device-enrollment-label">
              <Form.Label>Label</Form.Label>
              <Form.Control
                value={enrollmentLabel}
                onChange={event => setEnrollmentLabel(event.target.value)}
                placeholder="Optional display name"
              />
            </Form.Group>
            <Form.Group controlId="connected-device-enrollment-device-kind">
              <Form.Label>Device Kind</Form.Label>
              <Form.Control
                value={enrollmentDeviceKind}
                onChange={event => setEnrollmentDeviceKind(event.target.value)}
                placeholder="raspberry_pi"
              />
            </Form.Group>
            <Form.Group controlId="connected-device-enrollment-runtime">
              <Form.Label>Device Runtime</Form.Label>
              {deviceRuntimes.length > 0 ? (
                <Form.Select
                  value={enrollmentRuntime}
                  onChange={event => selectRuntime(event.target.value)}
                >
                  {deviceRuntimes.length > 1 && (
                    <option value="" disabled>Choose a runtime</option>
                  )}
                  {deviceRuntimes.map(runtime => (
                    <option key={runtime.name} value={runtime.name}>{runtime.displayName}</option>
                  ))}
                  <option value={CUSTOM_LOCAL_AGENT_RUNTIME_VALUE}>Custom local-agent runtime...</option>
                </Form.Select>
              ) : (
                <Form.Control
                  value={enrollmentRuntime}
                  onChange={event => setEnrollmentRuntime(event.target.value)}
                  placeholder={runtimeCatalogLoaded ? 'pi, robot_arm, lights_bridge' : 'Loading runtimes...'}
                />
              )}
              {customRuntimeSelected && (
                <Form.Control
                  className="mt-2"
                  value={customEnrollmentRuntime}
                  onChange={event => setCustomEnrollmentRuntime(event.target.value)}
                  placeholder="custom-device, gateway, my-lab-controller"
                  aria-label="Custom runtime name"
                />
              )}
              {selectedRuntime?.description && (
                <Form.Text className="connected-devices-enroll-help">{selectedRuntime.description}</Form.Text>
              )}
              {customRuntimeSelected && (
                <Form.Text className="connected-devices-enroll-help">
                  Use this for local-agent runtimes that are not listed in this backend catalog.
                </Form.Text>
              )}
            </Form.Group>
            {supportedEnrollmentTransports.length > 1 && (
              <Form.Group controlId="connected-device-enrollment-transport">
                <Form.Label>Transport</Form.Label>
                <Form.Select
                  value={enrollmentTransport}
                  onChange={event => setEnrollmentTransport(event.target.value as NonNullable<ConnectedDevice['transport']>)}
                >
                  {supportedEnrollmentTransports.map(transport => (
                    <option key={transport} value={transport}>
                      {formatTransportLabel(transport, selectedRuntime?.runtimeKind, selectedRuntime?.mqttProvider)}
                    </option>
                  ))}
                </Form.Select>
                {enrollmentTransport === 'mqtt' && (
                  <Form.Text className="connected-devices-enroll-help">
                    MQTT requires an enabled broker. GAIA provisions a credential restricted to this device during enrollment.
                  </Form.Text>
                )}
              </Form.Group>
            )}
            <Form.Group controlId="connected-device-enrollment-name">
              <Form.Label>Device Name</Form.Label>
              <Form.Control
                value={enrollmentDeviceName}
                onChange={event => setEnrollmentDeviceName(event.target.value)}
                placeholder={selectedRuntime?.exampleDeviceName ? `Optional, for example ${selectedRuntime.exampleDeviceName}` : 'Optional'}
              />
            </Form.Group>
            <Form.Group controlId="connected-device-enrollment-expiry">
              <Form.Label>Expires In</Form.Label>
              <Form.Select
                value={enrollmentExpiresInMinutes}
                onChange={event => setEnrollmentExpiresInMinutes(Number(event.target.value))}
              >
                <option value={10}>10 minutes</option>
                <option value={30}>30 minutes</option>
                <option value={60}>60 minutes</option>
              </Form.Select>
            </Form.Group>
          </Form>

          {enrollmentError && <Alert variant="danger" className="connected-devices-enroll-alert">{enrollmentError}</Alert>}
          {copiedText && <Alert variant={copiedText === 'Copy failed' ? 'warning' : 'success'} className="connected-devices-enroll-alert">{copiedText}</Alert>}

          {enrollmentResult && (
            <section className="connected-devices-enrollment-result">
              <div className="connected-devices-enrollment-code-row">
                <div>
                  <div className="connected-devices-enrollment-label">Pairing Code</div>
                  <div ref={pairingCodeRef} tabIndex={-1} className="connected-devices-enrollment-code">{enrollmentResult.userCode}</div>
                </div>
                <Button variant="secondary" size="sm" onClick={() => void copyText(enrollmentResult.userCode, 'Code copied')}>Copy</Button>
              </div>
              <div className={`connected-devices-enrollment-expiry ${enrollmentExpired ? 'expired' : ''}`}>
                {enrollmentExpired ? 'Expired. Create a new code before enrolling.' : `Expires in ${enrollmentTimeRemaining}`}
              </div>
              <CommandRow label="Enroll on the device" command={enrollCommand} onCopy={() => void copyText(enrollCommand, 'Enroll command copied')} />
              <CommandRow label="Start after enrollment" command={startCommand} onCopy={() => void copyText(startCommand, 'Start command copied')} />
            </section>
          )}
          {enrollments.length > 0 && (
            <section className="connected-devices-enrollment-history">
              <div className="connected-devices-enrollment-history__header">
                <div className="connected-devices-enrollment-label">Recent pairing codes</div>
                <span>Latest {enrollments.length}</span>
              </div>
              <div className="connected-devices-enrollment-history__list">
                {enrollments.map(enrollment => (
                  <div key={enrollment.id} className="connected-devices-enrollment-history__row">
                    <div>
                      <strong>{enrollment.requestedLabel || enrollment.requestedDeviceName || 'Device enrollment'}</strong>
                      <span>{enrollmentStatus(enrollment, capabilityNowMs)} - expires {formatDate(enrollment.expiresAt)}</span>
                    </div>
                    {enrollmentStatus(enrollment, capabilityNowMs) === 'pending' && !enrollment.revokedAt && !enrollment.consumedAt && (
                      <Button
                        variant="secondary"
                        size="sm"
                        disabled={actionId === enrollment.id}
                        onClick={() => void cancelEnrollment(enrollment.id)}
                      >
                        Cancel
                      </Button>
                    )}
                  </div>
                ))}
              </div>
            </section>
          )}
        </DeviceEnrollmentSurface>
      )}

      {rotationResult && (
        <section className="connected-devices-rotation-result" aria-label="Rotated device key">
          <div className="connected-devices-rotation-result__header">
            <div>
              <h6>New device key created</h6>
              <p>Copy this key now. GAIA stores only its hash and cannot show it again.</p>
            </div>
            <Button variant="secondary" size="sm" onClick={() => setRotationResult(null)}>Close</Button>
          </div>
          <CommandRow label="Device key" command={rotationResult.result.deviceKey} onCopy={() => void copyText(rotationResult.result.deviceKey, 'Device key copied')} />
          <CommandRow
            label="Import on the device"
            command={getCredentialImportCommand(rotationResult.runtime, backendApiUrl, rotationResult.result.deviceId)}
            onCopy={() => void copyText(getCredentialImportCommand(rotationResult.runtime, backendApiUrl, rotationResult.result.deviceId), 'Import command copied')}
          />
        </section>
      )}

      <Modal
        show={Boolean(rotationCandidate)}
        onHide={() => {
          if (!actionId) setRotationCandidate(null);
        }}
        aria-labelledby="connected-devices-rotation-title"
        centered
        className={`connected-devices-confirm-modal ${theme}`}
        contentClassName="connected-devices-confirm-modal__content"
      >
        <Modal.Header closeButton={!actionId}>
          <Modal.Title id="connected-devices-rotation-title">Rotate device key?</Modal.Title>
        </Modal.Header>
        <Modal.Body>
          <p><strong>{rotationCandidate && getDeviceDisplayName(rotationCandidate)}</strong></p>
          <p>
            GAIA will create a new device key and show it once. Old keys stop working for future sessions.
          </p>
          <p>
            An already-connected runtime can stay active until it disconnects, you disconnect it, or you revoke the device.
          </p>
          {error && <Alert variant="danger">{error}</Alert>}
        </Modal.Body>
        <Modal.Footer>
          <Button variant="secondary" disabled={Boolean(actionId)} onClick={() => setRotationCandidate(null)}>Cancel</Button>
          <Button
            variant="primary"
            disabled={Boolean(actionId)}
            onClick={() => void rotateDevice()}
          >
            {actionId && <Spinner size="sm" />}
            <span>Rotate key now</span>
          </Button>
        </Modal.Footer>
      </Modal>

      <Dialog
        open={Boolean(revokeCandidate)}
        onClose={() => { if (!revokeInFlight.current) setRevokeCandidate(null); }}
        className={`connected-devices-forget-dialog ${theme}`}
        aria-labelledby="connected-devices-revoke-dialog-title"
        aria-describedby="connected-devices-revoke-dialog-description"
        maxWidth="xs"
        fullWidth
      >
        <DialogTitle id="connected-devices-revoke-dialog-title">Revoke device?</DialogTitle>
        <DialogContent>
          <Typography component="p" className="connected-devices-forget-dialog__copy">
            Revoke {revokeCandidate ? getDeviceDisplayName(revokeCandidate) : 'this device'}?
          </Typography>
          <Typography id="connected-devices-revoke-dialog-description" component="p" className="connected-devices-forget-dialog__copy">
            This disconnects the device, invalidates its credentials, and disables associated rules.
            It must be enrolled again to reconnect. The device stays in your list until you forget it.
          </Typography>
          {revokeError && <Alert variant="danger">{revokeError}</Alert>}
        </DialogContent>
        <DialogActions>
          <MuiButton autoFocus onClick={() => setRevokeCandidate(null)} disabled={revokeInFlight.current} color="inherit">Cancel</MuiButton>
          <MuiButton onClick={() => void revokeDevice()} disabled={revokeInFlight.current} color="error" variant="contained">
            {revokeInFlight.current && <CircularProgress size={16} color="inherit" />}
            <span>Revoke device</span>
          </MuiButton>
        </DialogActions>
      </Dialog>

      <ForgetConnectedDeviceDialog
        device={forgetCandidate}
        open={Boolean(forgetCandidate)}
        busy={Boolean(forgetCandidate && actionId === forgetCandidate.id)}
        theme={theme}
        onCancel={() => setForgetCandidate(null)}
        onConfirm={() => void forgetDevice()}
      />

      <Dialog
        open={Boolean(ruleDeleteCandidate)}
        onClose={() => {
          if (!ruleDeleteInFlight.current) setRuleDeleteCandidate(null);
        }}
        className={`connected-devices-forget-dialog ${theme}`}
        aria-labelledby="connected-device-rule-delete-title"
        aria-describedby="connected-device-rule-delete-description"
        maxWidth="xs"
        fullWidth
      >
        <DialogTitle id="connected-device-rule-delete-title">Delete device rule?</DialogTitle>
        <DialogContent>
          <Typography component="p" className="connected-devices-forget-dialog__copy">{ruleDeleteCandidate?.name}</Typography>
          <Typography id="connected-device-rule-delete-description" component="p" className="connected-devices-forget-dialog__copy">
            This permanently removes the automation rule. To keep its configuration without running it, cancel and pause the rule instead.
          </Typography>
          {ruleDeleteError && <Alert variant="danger">{ruleDeleteError}</Alert>}
        </DialogContent>
        <DialogActions>
          <MuiButton autoFocus disabled={ruleDeleteInFlight.current} onClick={() => setRuleDeleteCandidate(null)} color="inherit">Cancel</MuiButton>
          <MuiButton disabled={ruleDeleteInFlight.current} onClick={() => void deleteRule()} color="error" variant="contained">
            {ruleDeleteInFlight.current && <CircularProgress size={16} color="inherit" />}
            <span>Delete rule</span>
          </MuiButton>
        </DialogActions>
      </Dialog>

      {surface === 'page' && activeFleetTab === 'rules' && (
        <DeviceRulesSection
          rules={eventRules}
          devices={devices}
          busyId={actionId}
          onCreate={() => openCreateRule()}
          onEdit={openEditRule}
          onToggle={toggleRule}
          onDelete={rule => {
            setRuleDeleteError(null);
            setRuleDeleteCandidate(rule);
          }}
        />
      )}

      {surface === 'page' && (
        <DeviceRuleDialog
          open={ruleDialogOpen}
          theme={theme}
          devices={devices}
          eventTypeOptions={eventTypeOptions}
          form={ruleForm}
          error={ruleError}
          busy={savingRule}
          onChange={setRuleForm}
          onCancel={() => setRuleDialogOpen(false)}
          onSave={() => void saveRule()}
        />
      )}

      <ConnectedDeviceEventsDialog
        device={eventDialogDevice}
        events={eventDialogEvents}
        loading={eventDialogLoading}
        loadingMore={eventDialogLoadingMore}
        error={eventDialogError}
        hasMore={eventDialogHasMore}
        theme={theme}
        onClose={() => setEventDialogDevice(null)}
        onLoadMore={loadMoreDeviceEvents}
        onOpenHistory={() => {
          if (!eventDialogDevice) return;
          investigateDevice(eventDialogDevice.id, 'events');
          setEventDialogDevice(null);
        }}
        onRetry={() => {
          if (eventDialogDevice) openDeviceEvents(eventDialogDevice);
        }}
      />

      {surface === 'page' && activeFleetTab === 'overview' && (
        <FleetOverviewPanel
          devices={fleetDevices}
          rules={eventRules}
          commands={overviewCommands}
          degradedComponentCount={degradedComponentCount}
          onOpenDevices={() => updateView({ tab: 'devices' })}
          onOpenRules={() => updateView({ tab: 'rules' })}
          onOpenEvents={() => updateView({ tab: 'events' })}
          onOpenCommands={() => updateView({ tab: 'commands' })}
        />
      )}

      {surface === 'page' && activeFleetTab === 'events' && (
        <FleetEventsPanel
          devices={devices}
          events={fleetEvents}
          loading={fleetEventsLoading}
          error={fleetEventsError}
          hasMore={fleetEventsHasMore}
          deviceId={fleetEventsDeviceId}
          eventType={fleetEventsEventType}
          severity={fleetEventsSeverity}
          hasMedia={fleetEventsHasMedia}
          timeRange={eventTimeRange}
          onTimeRangeChange={value => updateView({ eventTimeRange: value })}
          onOpenDevice={deviceId => investigateDevice(deviceId, 'devices')}
          onOpenCommands={deviceId => investigateDevice(deviceId, 'commands')}
          onDeviceIdChange={value => updateView({ eventDevice: value })}
          onEventTypeChange={value => updateView({ eventType: value }, { replace: true })}
          onSeverityChange={value => updateView({ eventSeverity: value })}
          onHasMediaChange={value => updateView({ eventHasMedia: value })}
          onRefresh={() => void refreshFleetEvents()}
          onLoadMore={loadMoreFleetEvents}
          onClearFilters={clearFleetEventFilters}
        />
      )}

      {surface === 'page' && activeFleetTab === 'commands' && (
        <FleetCommandsPanel
          devices={devices}
          commands={commands}
          loading={commandsLoading}
          error={commandsError}
          hasMore={commandsHasMore}
          deviceId={commandsDeviceId}
          status={commandsStatus}
          action={commandsAction}
          runtimeKind={commandsRuntimeKind}
          timeRange={commandTimeRange}
          onTimeRangeChange={value => updateView({ commandTimeRange: value })}
          onOpenDevice={deviceId => investigateDevice(deviceId, 'devices')}
          onOpenEvents={deviceId => investigateDevice(deviceId, 'events')}
          onDeviceIdChange={value => updateView({ commandDevice: value })}
          onStatusChange={value => updateView({ commandStatus: value })}
          onActionChange={value => updateView({ commandAction: value }, { replace: true })}
          onRuntimeKindChange={value => updateView({ commandRuntime: value })}
          onRefresh={() => void refreshCommands()}
          onLoadMore={loadMoreCommands}
          onClearFilters={clearCommandFilters}
        />
      )}

      {surface === 'page' && activeFleetTab === 'live' && (
        <Suspense
          fallback={(
            <div className="connected-devices-live-loading" role="status">
              <Spinner animation="border" size="sm" />
              <span>Loading live media…</span>
            </div>
          )}
        >
          <RealtimeMediaFleet devices={devices} theme={theme} onOpenDevice={deviceId => investigateDevice(deviceId, 'devices')} />
        </Suspense>
      )}

      {surface === 'page' && activeFleetTab === 'devices' && (
        <>
          <div className="connected-devices-list-header">
            <div>
              <h6>Devices</h6>
              {hiddenRevokedCount > 0 && (
                <p>{hiddenRevokedCount} revoked {hiddenRevokedCount === 1 ? 'device is' : 'devices are'} hidden.</p>
              )}
            </div>
            <div className="connected-devices-panel__actions">
              {visibleDevices.length > 0 && (
                <Button variant="secondary" size="sm" onClick={toggleVisibleDeviceDetails}>
                  {allVisibleDetailsExpanded ? 'Collapse all details' : 'Expand all details'}
                </Button>
              )}
              {revokedDeviceCount > 0 && (
                <Button
                  className="connected-devices-show-revoked"
                  variant="secondary"
                  size="sm"
                  aria-pressed={showRevoked}
                  onClick={() => updateView({ showRevoked: !showRevoked })}
                >
                  {showRevoked ? 'Hide revoked' : 'Show revoked'}
                </Button>
              )}
            </div>
          </div>

          <div className="connected-devices-device-filters" role="search" aria-label="Find a device">
            <Form.Group controlId="connected-devices-search">
              <Form.Label>Search devices</Form.Label>
              <Form.Control type="search" value={deviceSearch} onChange={event => updateView({ deviceSearch: event.target.value }, { replace: true })} placeholder="Name, type or capability" />
            </Form.Group>
            <Form.Group controlId="connected-devices-status">
              <Form.Label>Device status</Form.Label>
              <Form.Select value={deviceStatusFilter} onChange={event => updateView({ deviceStatus: event.target.value })}>
                <option value="">Any status</option>
                <option value="online">Online</option>
                <option value="offline">Offline</option>
              </Form.Select>
            </Form.Group>
            <Form.Group controlId="connected-devices-sort">
              <Form.Label>Sort devices</Form.Label>
              <Form.Select value={deviceSort} onChange={event => updateView({ sort: event.target.value as DeviceSort })}>
                <option value="status">Status and activity</option>
                <option value="name">Name (A–Z)</option>
                <option value="last-seen">Last seen (newest first)</option>
                <option value="attention">Needs attention first</option>
              </Form.Select>
            </Form.Group>
            <Form.Check type="switch" id="connected-devices-attention-filter" label="Components needing attention" checked={attentionOnly} onChange={event => updateView({ attentionOnly: event.target.checked })} />
            <output className="connected-devices-device-filters__result">
              <span>{visibleDevices.length} {visibleDevices.length === 1 ? 'device' : 'devices'} shown</span>
              {hasDeviceFilters && <Button variant="secondary" size="sm" onClick={() => updateView({ deviceSearch: '', deviceStatus: '', attentionOnly: false })}>Clear filters</Button>}
            </output>
          </div>

          {loading && (
            <div className="connected-devices-state">
              <Spinner size="sm" />
              <span>Loading connected devices...</span>
            </div>
          )}
          {!loading && visibleDevices.length === 0 && (
            <DeviceListEmptyState hasFilters={hasDeviceFilters} hasDevices={devices.length > 0} />
          )}

          <div className="connected-devices-list">
            {visibleDevices.map(device => (
              <DeviceCard
                key={device.id}
                device={device}
                events={deviceEvents[device.id] ?? []}
                busy={actionId === device.id}
                nowMs={capabilityNowMs}
                detailsExpanded={expandedDeviceIds.has(device.id)}
                onDetailsExpandedChange={expanded => setDeviceDetailsExpanded(device.id, expanded)}
                onViewEvents={() => openDeviceEvents(device)}
                onViewCommands={() => investigateDevice(device.id, 'commands')}
                onDisconnect={() => runAction(device.id, () => connectedDevicesServiceRef.current.disconnectDevice(device.id))}
                onRevoke={() => { setRevokeError(null); setRevokeCandidate(device); }}
                onForget={() => setForgetCandidate(device)}
                onRotate={() => {
                  setError(null);
                  setRotationCandidate(device);
                }}
              />
            ))}
          </div>
        </>
      )}
    </div>
  );
};

const DeviceListEmptyState = ({ hasFilters, hasDevices }: { hasFilters: boolean; hasDevices: boolean }) => {
  let title = 'No connected devices yet';
  let description: React.ReactNode = <>Start a local agent with <code>gaia agent start</code> or enroll a headless device such as a Raspberry Pi.</>;

  if (hasFilters) {
    title = 'No devices match these filters';
    description = 'Try another name, capability or status, or clear the filters.';
  } else if (hasDevices) {
    title = 'No active connected devices';
    description = 'Revoked devices are hidden. Show revoked devices to view device history.';
  }

  return (
    <div className="connected-devices-empty">
      <div className="connected-devices-empty__title">{title}</div>
      <p>{description}</p>
    </div>
  );
};

const formatFleetTabLabel = (tab: ConnectedDevicesFleetTab) => {
  switch (tab) {
    case 'overview': return 'Overview';
    case 'devices': return 'Devices';
    case 'live': return 'Live';
    case 'rules': return 'Rules';
    case 'events': return 'Events';
    case 'commands': return 'Commands';
    default: return tab;
  }
};

const FleetOverviewPanel = ({ devices, rules, commands, degradedComponentCount, onOpenDevices, onOpenRules, onOpenEvents, onOpenCommands }: {
  devices: ConnectedDevice[];
  rules: ConnectedDeviceEventRule[];
  commands: ConnectedDeviceCommandHistoryItem[];
  degradedComponentCount: number;
  onOpenDevices: () => void;
  onOpenRules: () => void;
  onOpenEvents: () => void;
  onOpenCommands: () => void;
}) => {
  const latestCommand = commands[0];
  return (
    <section className="connected-devices-panel connected-devices-overview" aria-label="Connected devices overview">
      <div className="connected-devices-panel__header">
        <div>
          <h6>Fleet overview</h6>
          <p>Monitor device health, rules, events, and command delivery from one place.</p>
        </div>
      </div>
      <div className="connected-devices-overview__grid">
        <button type="button" className="connected-devices-overview-card" onClick={onOpenDevices}>
          <span>Devices</span>
          <strong>{devices.length}</strong>
          <small>{degradedComponentCount} components need attention</small>
        </button>
        <button type="button" className="connected-devices-overview-card" onClick={onOpenRules}>
          <span>Rules</span>
          <strong>{rules.length}</strong>
          <small>Automations across device events</small>
        </button>
        <button type="button" className="connected-devices-overview-card" onClick={onOpenEvents}>
          <span>Events</span>
          <strong>Recent</strong>
          <small>Sensor and runtime observations</small>
        </button>
        <button type="button" className="connected-devices-overview-card" onClick={onOpenCommands}>
          <span>Commands</span>
          <strong>{latestCommand ? latestCommand.status : 'Ready'}</strong>
          <small>{latestCommand ? `${latestCommand.action} on ${latestCommand.deviceLabel || latestCommand.deviceId || 'device'}` : 'Action and job history'}</small>
        </button>
      </div>
    </section>
  );
};

const FleetEventsPanel = ({ devices, events, loading, error, hasMore, deviceId, eventType, severity, hasMedia, timeRange, onTimeRangeChange, onOpenDevice, onOpenCommands, onDeviceIdChange, onEventTypeChange, onSeverityChange, onHasMediaChange, onRefresh, onLoadMore, onClearFilters }: {
  devices: ConnectedDevice[];
  events: ConnectedDeviceEvent[];
  loading: boolean;
  error: string | null;
  hasMore: boolean;
  deviceId: string;
  eventType: string;
  severity: string;
  hasMedia: boolean;
  timeRange: FleetHistoryTimeRange;
  onTimeRangeChange: (range: FleetHistoryTimeRange) => void;
  onOpenDevice: (deviceId: string) => void;
  onOpenCommands: (deviceId: string) => void;
  onDeviceIdChange: (value: string) => void;
  onEventTypeChange: (value: string) => void;
  onSeverityChange: (value: string) => void;
  onHasMediaChange: (value: boolean) => void;
  onRefresh: () => void;
  onLoadMore: () => void;
  onClearFilters: () => void;
}) => {
  const devicesById = useMemo(() => new Map(devices.map(device => [device.id, device])), [devices]);
  return (
    <section className="connected-devices-panel" aria-label="Connected device events">
      <div className="connected-devices-panel__header">
        <div>
          <h6>Events</h6>
          <p>Fleet-wide device observations, snapshots, and health signals.</p>
        </div>
        <div className="connected-devices-panel__actions">
          {(deviceId || eventType || severity || hasMedia || timeRange.from || timeRange.to) && <Button variant="secondary" size="sm" onClick={onClearFilters}>Clear filters</Button>}
          <Button variant="secondary" size="sm" onClick={onRefresh} disabled={loading}>Refresh</Button>
        </div>
      </div>
      <div className="connected-devices-history-filters">
        <Form.Group controlId="fleet-events-device">
          <Form.Label>Device</Form.Label>
          <Form.Select value={deviceId} onChange={event => onDeviceIdChange(event.target.value)} aria-label="Filter events by device">
            <option value="">All devices</option>
            {devices.map(device => <option key={device.id} value={device.id}>{getDeviceDisplayName(device)}</option>)}
          </Form.Select>
        </Form.Group>
        <Form.Group controlId="fleet-events-type">
          <Form.Label>Event type</Form.Label>
          <Form.Control value={eventType} onChange={event => onEventTypeChange(event.target.value)} placeholder="Event type" aria-label="Filter events by type" />
        </Form.Group>
        <Form.Group controlId="fleet-events-severity">
          <Form.Label>Severity</Form.Label>
          <Form.Select value={severity} onChange={event => onSeverityChange(event.target.value)} aria-label="Filter events by severity">
            <option value="">Any severity</option>
            <option value="info">Info</option>
            <option value="warn">Warn</option>
            <option value="error">Error</option>
          </Form.Select>
        </Form.Group>
        <Form.Check type="switch" id="connected-device-events-media-filter" label="Has media" checked={hasMedia} onChange={event => onHasMediaChange(event.target.checked)} />
      </div>
      <FleetHistoryRange id="events" value={timeRange} onApply={onTimeRangeChange} />
      <p className="connected-device-muted">Times filter when the event occurred. {events.length} loaded.</p>
      {error && <div className="connected-devices-state connected-devices-state--error" role="alert">{error}</div>}
      {loading && events.length > 0 && <output className="connected-device-muted">Updating events…</output>}
      {loading && events.length === 0 && <div className="connected-devices-state"><Spinner size="sm" /><span>Loading events...</span></div>}
      {!loading && !error && events.length === 0 && <div className="connected-devices-empty">No device events match these filters.</div>}
      <div className="connected-devices-history-list">
        {events.map(event => {
          const device = devicesById.get(event.deviceId);
          const mediaId = getEventMediaId(event.payload);
          return (
            <details key={event.id} className="connected-devices-history-row">
              <summary>
                <span className="connected-devices-history-row__primary">{getEventLabel(event.eventType, device?.eventDescriptors || device?.latestConnection?.eventDescriptors)}</span>
                <span>{device ? getDeviceDisplayName(device) : event.deviceId}</span>
                <span>{formatShortEventPayload(event.payload)}</span>
                <span className="connected-devices-history-row__badges">
                  <span className={`connected-devices-command-status connected-devices-command-status--${event.severity}`}>{event.severity}</span>
                  {mediaId && <span className="connected-device-recent-event__media">Image</span>}
                </span>
                <time>{formatDate(event.occurredAt || event.receivedAt)}</time>
              </summary>
              <div className="connected-devices-panel__actions connected-devices-history-links">
                <Button variant="secondary" size="sm" onClick={() => onOpenDevice(event.deviceId)}>View device</Button>
                <Button variant="secondary" size="sm" onClick={() => onOpenCommands(event.deviceId)}>View device commands</Button>
              </div>
              <pre>{JSON.stringify({ id: event.id, mediaId, payload: event.payload }, null, 2)}</pre>
            </details>
          );
        })}
      </div>
      {hasMore && <Button variant="secondary" onClick={onLoadMore} disabled={loading}>Load more</Button>}
    </section>
  );
};

const FleetCommandsPanel = ({ devices, commands, loading, error, hasMore, deviceId, status, action, runtimeKind, timeRange, onTimeRangeChange, onOpenDevice, onOpenEvents, onDeviceIdChange, onStatusChange, onActionChange, onRuntimeKindChange, onRefresh, onLoadMore, onClearFilters }: {
  devices: ConnectedDevice[];
  commands: ConnectedDeviceCommandHistoryItem[];
  loading: boolean;
  error: string | null;
  hasMore: boolean;
  deviceId: string;
  status: string;
  action: string;
  runtimeKind: string;
  timeRange: FleetHistoryTimeRange;
  onTimeRangeChange: (range: FleetHistoryTimeRange) => void;
  onOpenDevice: (deviceId: string) => void;
  onOpenEvents: (deviceId: string) => void;
  onDeviceIdChange: (value: string) => void;
  onStatusChange: (value: string) => void;
  onActionChange: (value: string) => void;
  onRuntimeKindChange: (value: string) => void;
  onRefresh: () => void;
  onLoadMore: () => void;
  onClearFilters: () => void;
}) => (
  <section className="connected-devices-panel" aria-label="Connected device commands">
    <div className="connected-devices-panel__header">
      <div>
        <h6>Commands</h6>
        <p>Read-only history for action invokes and embedded command jobs.</p>
      </div>
      <div className="connected-devices-panel__actions">
        {(deviceId || status || action || runtimeKind || timeRange.from || timeRange.to) && <Button variant="secondary" size="sm" onClick={onClearFilters}>Clear filters</Button>}
        <Button variant="secondary" size="sm" onClick={onRefresh} disabled={loading}>Refresh</Button>
      </div>
    </div>
    <div className="connected-devices-history-filters">
      <Form.Group controlId="fleet-commands-device">
        <Form.Label>Device</Form.Label>
        <Form.Select value={deviceId} onChange={event => onDeviceIdChange(event.target.value)} aria-label="Filter commands by device">
          <option value="">All devices</option>
          {devices.map(device => <option key={device.id} value={device.id}>{getDeviceDisplayName(device)}</option>)}
        </Form.Select>
      </Form.Group>
      <Form.Group controlId="fleet-commands-status">
        <Form.Label>Status</Form.Label>
        <Form.Select value={status} onChange={event => onStatusChange(event.target.value)} aria-label="Filter commands by status">
          <option value="">Any status</option>
          <option value="attention">Needs attention</option>
          {['success', 'error', 'blocked', 'timeout', 'pending', 'leased', 'succeeded', 'failed', 'expired', 'canceled'].map(value => <option key={value} value={value}>{value}</option>)}
        </Form.Select>
      </Form.Group>
      <Form.Group controlId="fleet-commands-action">
        <Form.Label>Action</Form.Label>
        <Form.Control value={action} onChange={event => onActionChange(event.target.value)} placeholder="Action" aria-label="Filter commands by action" />
      </Form.Group>
      <Form.Group controlId="fleet-commands-runtime">
        <Form.Label>Runtime</Form.Label>
        <Form.Select value={runtimeKind} onChange={event => onRuntimeKindChange(event.target.value)} aria-label="Filter commands by runtime">
          <option value="">Any runtime</option>
          <option value="local_agent">Local agent</option>
          <option value="embedded_http">Embedded HTTP</option>
        </Form.Select>
      </Form.Group>
    </div>
    <FleetHistoryRange id="commands" value={timeRange} onApply={onTimeRangeChange} />
    <p className="connected-device-muted">Times filter when the command was created. {commands.length} loaded. Needs attention includes errors, failures, blocked, timed out, expired and canceled commands.</p>
    {error && <div className="connected-devices-state connected-devices-state--error" role="alert">{error}</div>}
    {loading && commands.length > 0 && <output className="connected-device-muted">Updating command history…</output>}
    {loading && commands.length === 0 && <div className="connected-devices-state"><Spinner size="sm" /><span>Loading command history...</span></div>}
    {!loading && !error && commands.length === 0 && <div className="connected-devices-empty">No command history matches these filters.</div>}
    <div className="connected-devices-command-list">
      {commands.map(command => (
        <details key={command.id} className="connected-devices-command-row">
          <summary>
            <span className={`connected-devices-command-status connected-devices-command-status--${command.status}`}>{command.status}</span>
            <span className="connected-devices-command-row__action">{command.action}</span>
            <span>{command.deviceLabel || command.deviceId || 'Device'}</span>
            <span>{formatTransportLabel(command.transport, command.runtimeKind)}</span>
            <time>{formatDate(command.createdAt)}</time>
          </summary>
          {command.deviceId && <div className="connected-devices-panel__actions connected-devices-history-links">
            <Button variant="secondary" size="sm" onClick={() => onOpenDevice(command.deviceId!)}>View device</Button>
            <Button variant="secondary" size="sm" onClick={() => onOpenEvents(command.deviceId!)}>View device events</Button>
          </div>}
          <div className="connected-devices-command-row__details">
            <span>Kind <strong>{command.kind}</strong></span>
            <span>Attempts <strong>{command.attemptCount ?? 0}</strong></span>
            <span>Delivered <strong>{formatDate(command.deliveredAt)}</strong></span>
            <span>Completed <strong>{formatDate(command.completedAt)}</strong></span>
            <span>Expires <strong>{formatDate(command.expiresAt)}</strong></span>
            {command.outcomeCertainty && <span>Outcome <strong>{command.outcomeCertainty === 'known' ? 'Known' : 'Unknown'}</strong></span>}
            {command.errorSummary && <span className="connected-devices-command-row__wide">Error <strong>{command.errorSummary}</strong></span>}
            {command.resultSummary && <span className="connected-devices-command-row__wide">Result <strong>{command.resultSummary}</strong></span>}
          </div>
        </details>
      ))}
    </div>
    {hasMore && <Button variant="secondary" onClick={onLoadMore} disabled={loading}>Load more</Button>}
  </section>
);

const ConnectedDeviceEventsDialog = ({ device, events, loading, loadingMore, error, hasMore, theme, onClose, onLoadMore, onRetry, onOpenHistory }: {
  device: ConnectedDevice | null;
  events: ConnectedDeviceEvent[];
  loading: boolean;
  loadingMore: boolean;
  error: string | null;
  hasMore: boolean;
  theme: 'dark' | 'light';
  onClose: () => void;
  onLoadMore: () => void;
  onRetry: () => void;
  onOpenHistory: () => void;
}) => {
  const eventDescriptors = device?.latestConnection?.eventDescriptors ?? device?.eventDescriptors ?? [];

  return (
    <Modal
      show={Boolean(device)}
      onHide={onClose}
      aria-labelledby="connected-device-events-title"
      centered
      size="lg"
      className={`connected-device-events-modal ${theme}`}
      dialogClassName="connected-device-events-modal__dialog"
      contentClassName="connected-device-events-modal__content"
    >
      <Modal.Header closeButton>
        <Modal.Title id="connected-device-events-title">{device ? `${getDeviceDisplayName(device)} events` : 'Device events'}</Modal.Title>
      </Modal.Header>
      <Modal.Body>
        {error && <Alert variant="danger">{error} <Button variant="secondary" size="sm" onClick={onRetry}>Retry</Button></Alert>}
        {loading && (
          <output className="connected-devices-state">
            <Spinner size="sm" />
            <span>Loading device events...</span>
          </output>
        )}
        {!loading && !error && events.length === 0 && (
          <div className="connected-devices-empty">No events reported yet.</div>
        )}
        {!loading && events.length > 0 && (
          <div className="connected-device-events-dialog__list">
            {events.map(event => (
              <details key={event.id} className="connected-device-events-dialog__item">
                <summary>
                  <span className="connected-device-events-dialog__event">{getEventLabel(event.eventType, eventDescriptors)}</span>
                  <span className="connected-device-events-dialog__payload">{formatShortEventPayload(event.payload)}</span>
                  {getEventMediaId(event.payload) && <span className="connected-device-recent-event__media">Image</span>}
                  <time>{formatDate(event.occurredAt || event.receivedAt)}</time>
                </summary>
                <dl className="connected-device-events-dialog__details">
                  <div>
                    <dt>Event type</dt>
                    <dd>{event.eventType}</dd>
                  </div>
                  <div>
                    <dt>Severity</dt>
                    <dd>{event.severity}</dd>
                  </div>
                  <div>
                    <dt>Occurred</dt>
                    <dd>{formatDate(event.occurredAt)}</dd>
                  </div>
                  <div>
                    <dt>Received</dt>
                    <dd>{formatDate(event.receivedAt)}</dd>
                  </div>
                  {getEventMediaId(event.payload) && (
                    <div>
                      <dt>Media ID</dt>
                      <dd>{getEventMediaId(event.payload)}</dd>
                    </div>
                  )}
                  <div className="connected-device-events-dialog__payload-block">
                    <dt>Payload</dt>
                    <dd><pre>{formatEventPayloadJson(event.payload)}</pre></dd>
                  </div>
                </dl>
              </details>
            ))}
          </div>
        )}
      </Modal.Body>
      <Modal.Footer>
        <Button variant="secondary" onClick={onOpenHistory}>Open event history</Button>
        {hasMore && (
          <Button variant="secondary" disabled={loadingMore} onClick={onLoadMore}>
            {loadingMore && <Spinner size="sm" />}
            <span>Load more</span>
          </Button>
        )}
        <Button variant="primary" onClick={onClose}>Close</Button>
      </Modal.Footer>
    </Modal>
  );
};

const ForgetConnectedDeviceDialog = ({ device, open, busy, theme, onCancel, onConfirm }: {
  device: ConnectedDevice | null;
  open: boolean;
  busy: boolean;
  theme: 'dark' | 'light';
  onCancel: () => void;
  onConfirm: () => void;
}) => (
  <Dialog
    open={open}
    onClose={busy ? undefined : onCancel}
    className={`connected-devices-forget-dialog ${theme}`}
    aria-labelledby="connected-devices-forget-dialog-title"
    maxWidth="xs"
    fullWidth
  >
    <DialogTitle id="connected-devices-forget-dialog-title">Forget revoked device?</DialogTitle>
    <DialogContent>
      <Typography component="p" className="connected-devices-forget-dialog__copy">
        Forget {device ? getDeviceDisplayName(device) : 'this device'}?
      </Typography>
      <Typography component="p" className="connected-devices-forget-dialog__copy">
        This removes the revoked device from your connected-device list and cannot be undone.
        Security audit records may remain for accountability.
      </Typography>
    </DialogContent>
    <DialogActions>
      <MuiButton onClick={onCancel} disabled={busy} color="inherit">Cancel</MuiButton>
      <MuiButton onClick={onConfirm} disabled={busy} color="error" variant="contained">
        {busy && <CircularProgress size={16} color="inherit" />}
        <span>Forget device</span>
      </MuiButton>
    </DialogActions>
  </Dialog>
);

const CommandRow = ({ label, command, onCopy }: { label: string; command: string; onCopy: () => void }) => (
  <div className="connected-devices-command-row">
    <div className="connected-devices-command-row__top">
      <span>{label}</span>
      <Button variant="secondary" size="sm" onClick={onCopy}>Copy</Button>
    </div>
    <code>{command}</code>
  </div>
);

const DeviceCard = ({ device, events, busy, nowMs, detailsExpanded, onDetailsExpandedChange, onViewEvents, onViewCommands, onDisconnect, onRevoke, onForget, onRotate }: {
  device: ConnectedDevice;
  events: ConnectedDeviceEvent[];
  busy: boolean;
  nowMs: number;
  detailsExpanded: boolean;
  onDetailsExpandedChange: (expanded: boolean) => void;
  onViewEvents: () => void;
  onViewCommands: () => void;
  onDisconnect: () => void;
  onRevoke: () => void;
  onForget: () => void;
  onRotate: () => void;
}) => {
  const connection = device.latestConnection;
  const activeConnection = connection?.status === 'connected' ? connection : undefined;
  const actionDescriptors = activeConnection?.actionDescriptors || device.actionDescriptors;
  const supportedActions = activeConnection?.supportedActions || device.supportedActions;
  const actionAvailability = getEffectiveActionAvailability(device, activeConnection?.actionAvailability || device.actionAvailability, supportedActions);
  const eventDescriptors = activeConnection?.eventDescriptors || device.eventDescriptors;
  const supportedEvents = activeConnection?.supportedEvents || device.supportedEvents;
  const components = getEffectiveComponents(device);
  const runtimeMetadata = connection?.metadata?.runtime;

  return (
    <article className={`connected-device-card ${getDeviceStatusClass(device)}`} aria-label={getDeviceDisplayName(device)}>
      <div className="connected-device-card__top">
        <div className="connected-device-card__identity">
          <h6 className="connected-device-card__title">{getDeviceDisplayName(device)}</h6>
          <div className="connected-device-card__meta">
            <span className="connected-device-card__runtime">{device.platform || 'Unknown platform'}</span>
            <span className="connected-device-card__version">{device.clientVersion || 'Unknown version'}</span>
            <span className="connected-device-metadata-chip">{formatIdentityMode(device.identityMode)}</span>
            <span className="connected-device-metadata-chip">{formatTransport(device)}</span>
            {device.physicalLink && (
              <span className="connected-device-metadata-chip">{formatPhysicalLink(device.physicalLink)}</span>
            )}
            {runtimeMetadata && (
              <span className="connected-device-metadata-chip">{runtimeMetadata.name}:{runtimeMetadata.instance}</span>
            )}
          </div>
        </div>
        <StatusPill status={device.status} />
      </div>
      {runtimeMetadata?.executionIdentity === 'privileged' && (
        <output className="connected-device-privilege-warning">
          This agent runs with root authority. Shell and mutation approvals remain required.
        </output>
      )}
      {device.health?.lastIssue && (
        <p className="connected-device-card__issue">Last issue: {device.health.lastIssue.eventType}</p>
      )}
      <DeviceCapabilities
        actionDescriptors={actionDescriptors}
        actionAvailability={actionAvailability}
        eventDescriptors={eventDescriptors}
        supportedActions={supportedActions}
        supportedEvents={supportedEvents}
      />
      <DeviceStatusSummary device={device} componentCount={components?.length ?? 0} nowMs={nowMs} />
      <details className="connected-device-details" open={detailsExpanded} onToggle={event => onDetailsExpandedChange(event.currentTarget.open)}>
        <summary>Device details <span>Components, events, health and access</span></summary>
        <div className="connected-device-details__body">
          <DeviceIdentifier device={device} />
          <DeviceComponents components={components} />
          <CapabilityState
            acceptedAt={activeConnection?.capabilitySnapshotAcceptedAt || device.capabilitySnapshotAcceptedAt}
            nowMs={nowMs}
          />
          <RecentEvents events={events} eventDescriptors={eventDescriptors} onViewEvents={onViewEvents} />
          <DeviceHealth health={device.health} />
          <EventDeliveryHealth health={connection?.metadata?.eventDeliveryHealth} />
          <DeviceFields
            workingDirectory={activeConnection?.workingDirectory || device.defaultWorkingDirectory}
            roots={activeConnection?.allowedRoots || device.defaultAllowedRoots}
            permissions={activeConnection?.permissions || device.defaultPermissions}
            runtime={runtimeMetadata}
            createdAt={device.createdAt}
            connectedAt={activeConnection?.connectedAt || connection?.connectedAt}
            disconnectedAt={connection?.disconnectedAt}
            lastSeenAt={device.lastSeenAt}
            lastHeartbeatAt={activeConnection?.lastHeartbeatAt}
            expiresAt={activeConnection?.expiresAt || connection?.expiresAt}
          />
        </div>
      </details>
      <div className="connected-device-actions">
        <Button variant="secondary" size="sm" onClick={onViewCommands}>View commands</Button>
        <Button variant="secondary" size="sm" disabled={busy || device.status !== 'online'} onClick={onDisconnect}>Disconnect</Button>
        <Button
          variant="secondary"
          size="sm"
          disabled={busy || device.status === 'revoked' || device.mqttProvider === 'azure_event_grid'}
          title={device.mqttProvider === 'azure_event_grid'
            ? 'Rotate this certificate from the enrolled device so its private key never leaves the device.'
            : undefined}
          onClick={onRotate}
        >
          {device.mqttProvider === 'azure_event_grid' ? 'Rotate on device' : 'Rotate key'}
        </Button>
        <Button variant="danger" size="sm" disabled={busy || device.status === 'revoked'} onClick={onRevoke}>Revoke</Button>
        {device.status === 'revoked' && (
          <Button variant="secondary" size="sm" disabled={busy} onClick={onForget}>Forget</Button>
        )}
      </div>
    </article>
  );
};

const DeviceIdentifier = ({ device }: { device: ConnectedDevice }) => {
  const [copyStatus, setCopyStatus] = useState<'idle' | 'copied' | 'failed'>('idle');

  const copyDeviceId = async () => {
    try {
      await navigator.clipboard.writeText(device.id);
      setCopyStatus('copied');
    } catch {
      setCopyStatus('failed');
    }
  };

  return (
    <div className="connected-device-identifier">
      <div>
        <span className="connected-device-field__label">Device ID</span>
        <code>{device.id}</code>
      </div>
      <Button variant="secondary" size="sm" aria-label={`Copy device ID for ${getDeviceDisplayName(device)}`} onClick={() => void copyDeviceId()}>
        Copy ID
      </Button>
      {copyStatus === 'copied' && <output>Device ID copied</output>}
      {copyStatus === 'failed' && <span role="alert">Could not copy. Select the device ID above to copy it manually.</span>}
    </div>
  );
};

const eventOutboxSummary = (health?: ConnectedDeviceEventDeliveryHealth) => {
  if (!health) return 'Not reported';
  if (health.overflowed) return 'Outbox full';

  return `${health.pendingCount} pending`;
};

const DeviceStatusSummary = ({ device, componentCount, nowMs }: {
  device: ConnectedDevice;
  componentCount: number;
  nowMs: number;
}) => (
  <dl className="connected-device-card__summary">
    <div>
      <dt>Last seen</dt>
      <dd title={formatDate(device.lastSeenAt)}>{formatRelativeAge(device.lastSeenAt, nowMs) ?? 'Not reported'}</dd>
    </div>
    <div>
      <dt>Connections</dt>
      <dd>{device.health?.activeConnectionCount ?? 'Not reported'}</dd>
    </div>
    <div>
      <dt>Hardware components</dt>
      <dd>{componentCount}</dd>
    </div>
    <div>
      <dt>Event outbox</dt>
      <dd>{eventOutboxSummary(device.latestConnection?.metadata?.eventDeliveryHealth)}</dd>
    </div>
  </dl>
);

const getEffectiveComponents = (device: ConnectedDevice): ConnectedDevice['components'] => {
  if (device.status === 'online') {
    return device.components;
  }

  return device.components?.map(component => ({
    ...component,
    status: 'offline' as const,
    details: {
      ...(component.details ?? {}),
      reason: 'parent device offline',
    },
  }));
};

const getEffectiveActionAvailability = (
  device: ConnectedDevice,
  actionAvailability: ConnectedDevice['actionAvailability'],
  supportedActions?: string[],
): ConnectedDevice['actionAvailability'] => {
  if (device.status === 'online') {
    return actionAvailability;
  }

  const actionNames = new Set([
    ...(actionAvailability ?? []).map(entry => entry.action),
    ...(supportedActions ?? []),
  ]);
  if (actionNames.size === 0) {
    return actionAvailability;
  }

  const now = new Date().toISOString();
  const existingByAction = new Map((actionAvailability ?? []).map(entry => [entry.action, entry]));
  return [...actionNames].sort().map(action => ({
    ...(existingByAction.get(action) ?? { action }),
    status: 'unavailable' as const,
    reason: 'parent device offline',
    updatedAt: existingByAction.get(action)?.updatedAt ?? device.lastSeenAt ?? now,
  }));
};

const CapabilityState = ({ acceptedAt, nowMs }: { acceptedAt?: string | null; nowMs: number }) => {
  const age = formatRelativeAge(acceptedAt, nowMs);
  if (!age) {
    return null;
  }

  return (
    <div className="connected-device-capability-state">
      Capability state accepted {age}
    </div>
  );
};

const DeviceComponents = ({ components }: { components?: ConnectedDevice['components'] }) => {
  if (!components?.length) {
    return null;
  }

  return (
    <section className="connected-device-components" aria-label="Device components">
      <div className="connected-device-capabilities__label">Components</div>
      <div className="connected-device-components__list">
        {components.map(component => (
          <div key={component.id} className="connected-device-component">
            <div className="connected-device-component__identity">
              <span className="connected-device-component__label">{component.label || component.id}</span>
              <span className="connected-device-component__meta">
                {[component.type, component.role, component.connection].filter(Boolean).join(' · ')}
              </span>
            </div>
            <span className={`connected-device-component__status connected-device-component__status--${component.status}`}>
              {component.status}
            </span>
            {component.lastSeenAt && <time>{formatDate(component.lastSeenAt)}</time>}
          </div>
        ))}
      </div>
    </section>
  );
};

const DeviceHealth = ({ health }: { health?: ConnectedDevice['health'] }) => {
  if (!health) {
    return null;
  }

  return (
    <section className="connected-device-health" aria-label="Device health">
      <div className="connected-device-capabilities__label">Health</div>
      <div className="connected-device-health__grid">
        <span>Heartbeat <strong>{formatDate(health.lastHeartbeatAt || health.lastSeenAt)}</strong></span>
        <span>Last event <strong>{formatDate(health.lastEventAt)}</strong></span>
        <span>Active connections <strong>{health.activeConnectionCount}</strong></span>
        <span>Reconnects 24h <strong>{health.recentReconnectCount}</strong></span>
        <span>Pending artifacts <strong>{health.artifactPendingCount}</strong></span>
        <span>Staged artifact data <strong>{formatEventDeliveryBytes(health.artifactPendingBytes)}</strong></span>
        {health.artifactOldestPendingAgeMs !== undefined && (
          <span>Oldest artifact <strong>{formatEventLifetime(health.artifactOldestPendingAgeMs)}</strong></span>
        )}
        {health.lastIssue && (
          <span className="connected-device-health__issue">Last issue <strong>{health.lastIssue.eventType}</strong></span>
        )}
      </div>
    </section>
  );
};

const DeviceCapabilities = ({ actionDescriptors, actionAvailability, eventDescriptors, supportedActions, supportedEvents }: {
  actionDescriptors?: DeviceActionDescriptor[];
  actionAvailability?: ConnectedDevice['actionAvailability'];
  eventDescriptors?: DeviceEventDescriptor[];
  supportedActions?: string[];
  supportedEvents?: string[];
}) => {
  const capabilityGroups = useMemo(() => groupCapabilityDescriptors(actionDescriptors, eventDescriptors), [actionDescriptors, eventDescriptors]);
  const availabilityByAction = useMemo(() => new Map((actionAvailability ?? []).map(entry => [entry.action, entry])), [actionAvailability]);
  const hasDescriptors = capabilityGroups.length > 0;
  const hasRawActions = Boolean(supportedActions?.length || supportedEvents?.length);

  if (!hasDescriptors && !hasRawActions) {
    return null;
  }

  return (
    <section className="connected-device-capabilities" aria-label="Capabilities">
      <div className="connected-device-capabilities__label">Capabilities</div>
      <div className="connected-device-capabilities__chips">
        {hasDescriptors
          ? capabilityGroups.map(group => (
            <span key={group.capability} className="connected-device-capability-chip">{group.capabilityLabel}</span>
          ))
          : <span className="connected-device-capability-chip">Custom actions</span>}
      </div>
      <details className="connected-device-capabilities__details">
        <summary>{hasDescriptors ? 'Available actions and events' : 'Raw supported capabilities'}</summary>
        {hasDescriptors ? (
          <div className="connected-device-capability-groups">
            <p className="connected-device-capabilities__hint">Actions invoke device behavior. Events report observations with their delivery policy.</p>
            {capabilityGroups.map(group => (
              <div key={group.capability} className="connected-device-capability-group">
                <div className="connected-device-capability-group__title">{group.capabilityLabel}</div>
                {renderCapabilityDescriptorRow('Actions', group.actions.filter(action => !('event' in action)), availabilityByAction)}
                {renderCapabilityDescriptorRow('Events', group.actions.filter(action => 'event' in action), availabilityByAction)}
              </div>
            ))}
          </div>
        ) : (
          <div className="connected-device-raw-actions">
            {supportedActions?.map(action => <code key={action}>{action}</code>)}
            {supportedEvents?.map(event => <code key={event}>{event}</code>)}
          </div>
        )}
      </details>
    </section>
  );
};

const renderCapabilityDescriptorRow = (
  label: string,
  descriptors: CapabilityDescriptor[],
  availabilityByAction: Map<string, NonNullable<ConnectedDevice['actionAvailability']>[number]>,
) => descriptors.length > 0 && (
  <div className="connected-device-capability-group__row">
    <span className="connected-device-capability-group__kind">{label}</span>
    <div className="connected-device-capability-group__actions">
      {descriptors.map(descriptor => (
        <CapabilityChip key={descriptor.action} descriptor={descriptor} availabilityByAction={availabilityByAction} />
      ))}
    </div>
  </div>
);

const CapabilityChip = ({ descriptor, availabilityByAction }: {
  descriptor: CapabilityDescriptor;
  availabilityByAction: Map<string, NonNullable<ConnectedDevice['actionAvailability']>[number]>;
}) => {
  const availability = availabilityByAction.get(descriptor.action);
  const unavailable = !('event' in descriptor) && availability !== undefined && availability.status !== 'available';
  const reason = formatActionAvailabilityTitle(descriptor.action, availabilityByAction);

  return (
    <span
      className={`connected-device-action-chip connected-device-action-chip--${descriptor.kind}${unavailable ? ' connected-device-action-chip--unavailable' : ''}`}
      title={'event' in descriptor ? `${descriptor.label} event` : reason}
      aria-disabled={unavailable}
    >
      {descriptor.label}
      {unavailable && <span className="connected-device-action-chip__reason">{reason}</span>}
      {'event' in descriptor && <span className="connected-device-action-chip__delivery">{formatEventDelivery(descriptor.delivery)}</span>}
    </span>
  );
};

const getEventLabel = (eventType: string, eventDescriptors?: DeviceEventDescriptor[]) =>
  eventDescriptors?.find(descriptor => descriptor.event === eventType)?.label ?? eventType;

const EVENT_DELIVERY_LABELS: Record<NonNullable<DeviceEventDescriptor['delivery']>['mode'], string> = {
  best_effort: 'Best effort',
  latest_state: 'Latest state',
  durable_event: 'Durable',
};

const formatEventDelivery = (delivery?: DeviceEventDescriptor['delivery']): string => {
  const mode = delivery?.mode ?? 'best_effort';
  const label = EVENT_DELIVERY_LABELS[mode];
  return delivery?.maximumAgeMs ? `${label} · ${formatEventLifetime(delivery.maximumAgeMs)}` : label;
};

const formatEventLifetime = (milliseconds: number): string => {
  if (milliseconds < 60_000) return `${Math.max(1, Math.round(milliseconds / 1_000))} sec`;
  const minutes = Math.round(milliseconds / 60_000);
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.round(minutes / 60);
  return `${hours} hr`;
};

const EventDeliveryHealth = ({ health }: { health?: ConnectedDeviceEventDeliveryHealth }) => {
  if (!health) return null;
  return (
    <section className="connected-device-health" aria-label="Event delivery health">
      <div className="connected-device-capabilities__label">Event delivery</div>
      <div className="connected-device-health__grid">
        <span>Pending <strong>{health.pendingCount}</strong></span>
        <span>Queued data <strong>{formatEventDeliveryBytes(health.pendingBytes)}</strong></span>
        <span>Oldest pending <strong>{health.oldestPendingAgeMs === undefined ? 'None' : formatEventLifetime(health.oldestPendingAgeMs)}</strong></span>
        <span>Status <strong>{health.overflowed ? 'Outbox full' : 'Healthy'}</strong></span>
      </div>
    </section>
  );
};

const formatEventDeliveryBytes = (bytes: number): string => {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KiB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MiB`;
};

const RecentEvents = ({ events, eventDescriptors, onViewEvents }: {
  events: ConnectedDeviceEvent[];
  eventDescriptors?: DeviceEventDescriptor[];
  onViewEvents: () => void;
}) => {
  if (events.length === 0) {
    return null;
  }

  return (
    <section className="connected-device-recent-events" aria-label="Recent events">
      <div className="connected-device-recent-events__header">
        <div className="connected-device-capabilities__label">Recent events</div>
        <Button variant="secondary" size="sm" onClick={onViewEvents}>View events</Button>
      </div>
      <div className="connected-device-recent-events__list">
        {events.map(event => (
          <div key={event.id} className="connected-device-recent-event">
            <span>{getEventLabel(event.eventType, eventDescriptors)}</span>
            <span className="connected-device-recent-event__details">
              <span>{formatShortEventPayload(event.payload)}</span>
              {getEventMediaId(event.payload) && <span className="connected-device-recent-event__media">Image</span>}
            </span>
            <time>{formatDate(event.occurredAt || event.receivedAt)}</time>
          </div>
        ))}
      </div>
    </section>
  );
};

const DeviceFields = ({ workingDirectory, roots, permissions, runtime, createdAt, connectedAt, disconnectedAt, lastSeenAt, lastHeartbeatAt, expiresAt }: {
  workingDirectory?: string;
  roots?: string[];
  permissions?: Partial<Record<'read' | 'write' | 'shell' | 'gui', boolean>>;
  runtime?: ConnectedDeviceRuntimeMetadata;
  createdAt?: string;
  connectedAt?: string;
  disconnectedAt?: string;
  lastSeenAt?: string;
  lastHeartbeatAt?: string;
  expiresAt?: string;
}) => (
  <>
    <div className="connected-device-card__grid">
    {runtime && (
      <>
        <Field label="Runtime"><span>{runtime.name}</span></Field>
        <Field label="Instance"><span>{runtime.instance}</span></Field>
        <Field label="Profile"><ValueText value={runtime.profile} /></Field>
        <Field label="Execution Identity"><span>{formatExecutionIdentity(runtime.executionIdentity)}</span></Field>
        <Field label="Effective User"><span>{runtime.effectiveUserClass === 'root' ? 'Root' : 'Non-root'}</span></Field>
        <Field label="Display Backend"><span>{runtime.displayBackend.toUpperCase()}</span></Field>
      </>
    )}
    <Field label="Working Directory">
      <ValueText value={workingDirectory} />
    </Field>
    <Field label="Allowed Roots">
      <PathList roots={roots} />
    </Field>
    <Field label="Permissions">
      <PermissionChips permissions={permissions} />
    </Field>
    <Field label="Created">
      <span>{formatDate(createdAt)}</span>
    </Field>
    <Field label="Connected">
      <span>{formatDate(connectedAt)}</span>
    </Field>
    <Field label="Disconnected">
      <span>{formatDate(disconnectedAt)}</span>
    </Field>
    <Field label="Last Seen">
      <span>{formatDate(lastHeartbeatAt || lastSeenAt)}</span>
    </Field>
    <Field label="Expires">
      <span>{formatDate(expiresAt)}</span>
    </Field>
    </div>
  </>
);

const formatExecutionIdentity = (identity: 'desktop_user' | 'dedicated_user' | 'privileged') => ({
  desktop_user: 'Desktop user',
  dedicated_user: 'Dedicated user',
  privileged: 'Privileged',
}[identity]);

const Field = ({ label, children }: { label: string; children: React.ReactNode }) => (
  <div className="connected-device-field">
    <div className="connected-device-field__label">{label}</div>
    <div className="connected-device-field__value">{children}</div>
  </div>
);

const ValueText = ({ value }: { value?: string }) => (
  value ? <span>{value}</span> : <span className="connected-device-muted">Not reported</span>
);

const PathList = ({ roots }: { roots?: string[] }) => {
  if (!roots?.length) {
    return <span className="connected-device-muted">Not reported</span>;
  }

  return (
    <div className="connected-device-path-list">
      {roots.map(root => <span key={root} className="connected-device-path">{root}</span>)}
    </div>
  );
};

const PermissionChips = ({ permissions }: { permissions?: Partial<Record<typeof permissionKeys[number], boolean>> }) => {
  const allowed = getAllowedPermissions(permissions);

  if (!permissions) {
    return <span className="connected-device-muted">Not reported</span>;
  }

  if (allowed.length === 0) {
    return <span className="connected-device-muted">None</span>;
  }

  return (
    <div className="connected-device-chip-list">
      {allowed.map(permission => <span key={permission} className="connected-device-chip">{permission}</span>)}
    </div>
  );
};

const StatusPill = ({ status }: { status: string }) => {
  const normalized = status.toLowerCase();
  const statusClass = normalized === 'online' || normalized === 'connected'
    ? 'online'
    : normalized === 'revoked'
      ? 'revoked'
      : 'neutral';

  return <span className={`connected-device-status connected-device-status--${statusClass}`}>{status}</span>;
};

const formatActionAvailabilityTitle = (
  action: string,
  availabilityByAction: Map<string, NonNullable<ConnectedDevice['actionAvailability']>[number]>,
) => {
  const availability = availabilityByAction.get(action);
  if (!availability || availability.status === 'available') {
    return undefined;
  }
  return availability.reason
    ? `${availability.status}: ${availability.reason}`
    : availability.status;
};

const formatIdentityMode = (identityMode?: ConnectedDevice['identityMode']) => {
  switch (identityMode) {
    case 'bridged':
      return 'Bridged device';
    case 'subdevice':
      return 'Subdevice';
    case 'standalone':
      return 'Standalone device';
    default:
      return 'Standalone device';
  }
};

const formatTransport = (device: ConnectedDevice) => {
  if (device.runtimeKind === 'embedded_http') {
    return 'Embedded HTTP';
  }
  switch (device.transport) {
    case 'embedded_http':
      return 'Embedded HTTP';
    case 'usb_serial_bridge':
      return 'USB serial bridge';
    case 'local_agent_websocket':
      return 'Local-agent WebSocket';
    case 'mqtt':
      return device.mqttProvider === 'azure_event_grid' ? 'Azure Event Grid MQTT' : 'Generic MQTT';
    default:
      return 'Local-agent WebSocket';
  }
};

const formatTransportLabel = (
  transport?: ConnectedDevice['transport'],
  runtimeKind?: ConnectedDevice['runtimeKind'],
  mqttProvider?: ConnectedDevice['mqttProvider'],
) => {
  if (runtimeKind === 'embedded_http' || transport === 'embedded_http') {
    return 'Embedded HTTP';
  }
  switch (transport) {
    case 'usb_serial_bridge':
      return 'USB serial bridge';
    case 'local_agent_websocket':
      return 'Local-agent WebSocket';
    case 'mqtt':
      return mqttProvider === 'azure_event_grid' ? 'Azure Event Grid MQTT' : 'Generic MQTT';
    default:
      return runtimeKind || 'Unknown transport';
  }
};

const formatPhysicalLink = (physicalLink: string) => {
  switch (physicalLink) {
    case 'wifi':
      return 'Wi-Fi';
    case 'usb-serial':
      return 'USB serial';
    case 'websocket':
      return 'WebSocket';
    default:
      return physicalLink;
  }
};

type CapabilityDescriptor = DeviceActionDescriptor | (DeviceEventDescriptor & { kind: 'sensor'; action: string });

const groupCapabilityDescriptors = (actionDescriptors?: DeviceActionDescriptor[], eventDescriptors?: DeviceEventDescriptor[]) => {
  const descriptors: CapabilityDescriptor[] = [
    ...(actionDescriptors ?? []),
    ...(eventDescriptors ?? []).map(descriptor => ({
      ...descriptor,
      action: descriptor.event,
      kind: 'sensor' as const,
    })),
  ];

  if (!descriptors.length) {
    return [];
  }

  const groups = new Map<string, {
    capability: string;
    capabilityLabel: string;
    actions: CapabilityDescriptor[];
  }>();

  for (const descriptor of descriptors) {
    const group = groups.get(descriptor.capability) ?? {
      capability: descriptor.capability,
      capabilityLabel: descriptor.capabilityLabel,
      actions: [],
    };
    group.actions.push(descriptor);
    groups.set(descriptor.capability, group);
  }

  return [...groups.values()]
    .map(group => ({
      ...group,
      actions: [...group.actions].sort((a, b) => a.label.localeCompare(b.label)),
    }))
    .sort((a, b) => a.capabilityLabel.localeCompare(b.capabilityLabel));
};

const formatShortEventPayload = (payload: unknown): string => {
  if (!payload || typeof payload !== 'object') {
    return payload === undefined ? '' : String(payload);
  }

  const record = payload as Record<string, unknown>;
  if (typeof record.celsius === 'number') {
    return `${record.celsius.toFixed(1)} C`;
  }
  if (typeof record.value === 'number') {
    return String(record.value);
  }

  const text = JSON.stringify(payload);
  return text.length > 48 ? `${text.slice(0, 45)}...` : text;
};

const formatEventPayloadJson = (payload: unknown): string => {
  try {
    return JSON.stringify(payload ?? null, null, 2);
  } catch {
    return String(payload);
  }
};

const getEventMediaId = (payload: unknown): string | undefined => {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return undefined;
  const mediaId = (payload as Record<string, unknown>).mediaId;
  return typeof mediaId === 'string' && mediaId ? mediaId : undefined;
};

export default ConnectedDevicesSettings;

function DeviceEnrollmentSurface({ page, theme, busy, formId, hasCode, onClose, children }: Readonly<{
  page: boolean;
  theme: string;
  busy: boolean;
  formId: string;
  hasCode: boolean;
  onClose: () => void;
  children: React.ReactNode;
}>) {
  const actions = (
    <>
      <Button variant="secondary" disabled={busy} onClick={onClose}>Close</Button>
      <Button type="submit" form={formId} disabled={busy}>
        {busy && <Spinner size="sm" />} {hasCode ? 'Create New Code' : 'Create Code'}
      </Button>
    </>
  );

  if (!page) {
    return (
      <section className="connected-devices-enroll-panel" aria-label="Enroll Device">
        <h6>Enroll Device</h6>
        {children}
        <div className="connected-devices-enroll-actions">{actions}</div>
      </section>
    );
  }

  return (
    <Modal show centered scrollable size="lg" data-bs-theme={theme} className={`connected-device-enrollment ${theme}`}
      aria-labelledby={`${formId}-title`} onHide={onClose} keyboard={!busy} backdrop={busy ? 'static' : true}>
      <Modal.Header closeButton={!busy}>
        <Modal.Title id={`${formId}-title`}>Enroll Device</Modal.Title>
      </Modal.Header>
      <Modal.Body className={`connected-devices-enroll-panel ${theme}`}>{children}</Modal.Body>
      <Modal.Footer>{actions}</Modal.Footer>
    </Modal>
  );
}
