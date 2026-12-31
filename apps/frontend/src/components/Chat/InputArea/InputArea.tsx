import { isCodeChatTool } from '../../../utils/codeChatTools';
import InboxOutlined from '@mui/icons-material/InboxOutlined';
import { hasViewableWebSources } from '../../../utils/messageWebSources';
import { hostedModelRouteLabel } from '../../../utils/hostedModelRoute';
import React, { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import type { ChangeEvent, KeyboardEvent } from 'react';
import './InputArea.css';
import { useQueuedRunMessage } from './useQueuedRunMessage';
import HeadsetMicIcon from '@mui/icons-material/HeadsetMic';
import DashboardOutlinedIcon from '@mui/icons-material/DashboardOutlined';
import CheckRoundedIcon from '@mui/icons-material/CheckRounded';
import WarningAmberRoundedIcon from '@mui/icons-material/WarningAmberRounded';
import { toast } from 'react-toastify';
import { useMessages } from '../../../hooks/useMessages';
import { useSettings } from '../../../hooks/useSettings';
import { RunConsent } from '../Companion/RunDock';
import { useComposerDraft } from '../../../contexts/ComposerDrafts';
import AudioAttachmentRecorder from './AudioAttachmentRecorder';
import { attachmentCapacity, attachmentLimitIssue, attachmentSize, chatAttachmentIssue, chatAttachmentTypes } from '../../../utils/chatAttachments';
import { AudioReview, useAudioReview } from './AudioReview';
import { ProcessingSetting, prepareAttachments, recordingUploadError, useVideoReview, VideoReview } from './VideoReview';
import { useFileAttachments } from '../../../hooks/useFileAttachments';
import { useServices } from '../../../hooks/useServices';
import { useAuth } from '../../../hooks/useAuth';
import { useSelectedComputer } from '../../../hooks/computers/useChatComputer';
import useModels from '../../../hooks/useModels';
import { useConversation } from '../../../hooks/useConversation';
import { useAssistant } from '../../../hooks/useAssistant';
import { useRunToolNames } from '../../../hooks/useRunToolNames';
import { allowsResolvedTool, personalChatTools } from '../../../utils/runTools';
import { useRunActivity } from '../../../hooks/useRunActivity';
import { createConversationTitle } from '../../../utils/stringUtils';
import logger from '../../../utils/logger';
import { usePromptInstructions } from '../../../hooks/usePromptInstructions';
import { getSavedMessageMetadata, retainIntermediateContent } from '../../../utils/runMessageUtils';
import type { MessageContentItem } from '../../../types';
import { useModelReasoningEffort } from '../../../hooks/useModelReasoningEffort';
import { paintedEditFileIssue } from '../../../utils/imageUtils';
import ImageEditSelectionReceiver, { type PaintedArea, type SelectedImageReference } from './ImageEditSelectionReceiver';
import { retainToolContent } from '../../../utils/toolPresentation';
import { VoiceConversationHistory } from '../Voice/VoiceConversationHistory';
import { ConversationSubagentsButton } from '../Subagents/ConversationSubagentsButton';
import { useVoiceComposerInput } from '../../../hooks/voice/useVoiceComposerInput';
import GenerationSettingsMenu from './GenerationSettingsMenu';
import { ComputerSelector } from './ComputerSelector';
import { ComputerToolsHint } from './ComputerToolsHint';
import { reconcileRunChatResponse, reconcileRunStreamError, type RunResponseActions } from './inputRunResponse';
import type { SendRunChatMessageOptions } from '../../../services/RunChatService';
import AssistantDraftChip from './AssistantDraftChip';
import ComposerAttachments from './ComposerAttachments';
import ComposerSendButton from './ComposerSendButton';
import { blockedComputerStates } from '../../../hooks/computers/computerAvailability';

interface InputAreaProps {
  routeConversationId?: string | null;
  onMessageAccepted?: () => void;
  onVoiceCallRequest?: () => void;
  voiceCallActive?: boolean;
  aboveInput?: React.ReactNode;
  desktopActions?: React.ReactNode;
}

const computerStatusMessages = {
  ready: '',
  checking: 'Checking access to the selected Computer…',
  offline: `${blockedComputerStates.offline.label}. ${blockedComputerStates.offline.help}`,
  revoked: `${blockedComputerStates.revoked.label}. ${blockedComputerStates.revoked.help}`,
  recovering: `This Computer requires recovery before it can run new work. ${blockedComputerStates.recovery_required.help}`,
  unavailable: 'The selected Computer is unavailable. Choose another Computer to send a new message.',
};

function useChatComputer(activeConversationId: ReturnType<typeof useConversation>['activeConversationId']) {
  const { currentUser, authResolved, isLoggedIn } = useAuth();
  const computerOwner = authResolved && isLoggedIn ? currentUser?.id : undefined;
  const selectionScope = JSON.stringify([computerOwner, activeConversationId]);
  const [selection, setSelection] = useState(() => ({ scope: selectionScope, id: new URLSearchParams(window.location.search).get('computerId') ?? '' }));
  const selectionRevision = useRef(0);
  const linkMatchesChat = activeConversationId ? window.location.pathname === '/conversations/' + activeConversationId : window.location.pathname === '/';
  const linkedComputerId = linkMatchesChat ? new URLSearchParams(window.location.search).get('computerId') : null;
  const computerId = selection.scope === selectionScope ? selection.id : linkedComputerId ?? '';
  const [resume, setResume] = useState(() => {
    const url = new URL(window.location.href);
    const workspaceId = url.searchParams.get('workspaceId');
    const conversationId = /^\/conversations\/([^/]+)\/?$/.exec(url.pathname)?.[1];
    return workspaceId && conversationId && computerId ? { workspaceId, conversationId, computerId } : undefined;
  });
  const clearResume = () => {
    const url = new URL(window.location.href);
    url.searchParams.delete('workspaceId');
    window.history.replaceState(window.history.state, '', url);
    setResume(undefined);
  };
  const selectComputer = (id: string) => {
    clearResume();
    const url = new URL(window.location.href);
    selectionRevision.current++;
    if (id && !activeConversationId) url.searchParams.set('computerId', id);
    else url.searchParams.delete('computerId');
    window.history.replaceState(window.history.state, '', url);
    setSelection({ scope: selectionScope, id });
  };
  return { computerId, computerOwner, selectionRevision, selectionScope, selectComputer, resume, clearResume };
}

type ComposerOptions = {
  conversation: ReturnType<typeof useConversation>;
  assistant: ReturnType<typeof useAssistant>;
  draft: ReturnType<typeof useComposerDraft>['draft'];
  voiceInput: ReturnType<typeof useVoiceComposerInput>;
  switchingChats: boolean;
  computerOwner?: string;
  messages: ReturnType<typeof useMessages>['messages'];
} & Pick<ReturnType<typeof useModels>, 'modelCatalog' | 'selectedModel'>;

function useComposerModel({ conversation, assistant, modelCatalog = [], selectedModel, draft, voiceInput,
  switchingChats, computerOwner, messages }: ComposerOptions) {
  const { currentConversation, activeConversationId, conversations } = conversation;
  const { activeAssistantId, currentAssistant } = assistant;
  const { files: selectedFiles, images: imageReferences } = draft;
  const inputConversation = currentConversation?.id === activeConversationId
    ? currentConversation : conversations.find(convo => convo.id === activeConversationId);
  // Leave an unhydrated existing chat on its server-side model. The global preference applies to new chats.
  const selectedInputModel = currentAssistant?.model ?? inputConversation?.model ?? (activeConversationId ? undefined : selectedModel);
  const inputModel = modelCatalog.find(model => model.id === selectedInputModel);
  const { runToolNames, onRequestScope, requested } = useRunToolNames(
    inputModel?.supportsTools === true && !inputConversation?.assistantId && !voiceInput.active && !switchingChats,
    draft.interactiveRequestScope,
  );
  const scopedTools = inputConversation?.projectId || inputConversation?.assistantId || voiceInput.active
    ? runToolNames?.filter(name => !isCodeChatTool(name)) : runToolNames;
  const nativeImagesOnly = inputModel?.supportsConversationalImageEditing && inputModel.supportsTools === false;
  const chatTools = !activeAssistantId && !currentAssistant
    ? personalChatTools(scopedTools, inputModel?.supportsTools, nativeImagesOnly) : runToolNames;
  const reasoning = useModelReasoningEffort(
    inputModel,
    inputConversation?.model === selectedInputModel ? inputConversation?.settings?.reasoningEffort : undefined,
  );

  const attachments = useComposerMedia({ activeConversationId, messages, inputModel, selectedFiles,
    imageCount: imageReferences.length, voice: voiceInput.active, computerOwner });
  const typedPlaceholder = currentAssistant ? 'Message ' + currentAssistant.name : 'Type your message';
  const placeholder = voiceInput.active ? 'Message or share an image in this call' : typedPlaceholder;
  const canUseFast = !voiceInput.active && inputModel?.supportsFastMode;
  return { inputConversation, selectedInputModel, inputModel, runToolNames, onRequestScope, requested,
    chatTools, reasoning, canUseFast, placeholder, ...attachments };
}

function useComposerMedia({ activeConversationId, messages, inputModel, selectedFiles, imageCount, voice, computerOwner }: {
  activeConversationId: ComposerOptions['conversation']['activeConversationId'];
  messages: ComposerOptions['messages'];
  inputModel: NonNullable<ComposerOptions['modelCatalog']>[number] | undefined;
  selectedFiles: ComposerOptions['draft']['files'];
  imageCount: number;
  voice: boolean;
  computerOwner?: string;
}) {
  const attachmentLabel = voice ? 'Attach images' : 'Attach images, audio or MP4 videos';
  const accept = voice ? 'image/jpeg,image/png,image/webp' : chatAttachmentTypes;
  const mediaModel = voice ? undefined : inputModel;
  const limits = mediaModel?.inputLimits;
  const historyVideo = !!activeConversationId && !!messages?.get(activeConversationId)?.some(message =>
    message.role === 'user' && message.content.some(item => item.type === 'video'));
  const review = useVideoReview(mediaModel, selectedFiles, historyVideo, computerOwner);
  const audio = useAudioReview(selectedFiles, mediaModel);
  const attachmentIssue = chatAttachmentIssue(selectedFiles, mediaModel,
    voice, imageCount) ?? review.issue ?? audio.issue;
  return { attachmentLabel, accept, limits, review, audio, attachmentIssue };
}

const InputArea: React.FC<InputAreaProps> = ({ onVoiceCallRequest, voiceCallActive, routeConversationId, aboveInput, desktopActions, onMessageAccepted }) => {
  const conversation = useConversation();
  const {
    activeConversationId,
    addConversation,
    setActiveConversation,
    updateConversation,
    markConversationActivity,
  } = conversation;
  const { computerId, computerOwner, selectionRevision, selectionScope, selectComputer, resume, clearResume } =
    useChatComputer(activeConversationId);
  const assistant = useAssistant();
  const { activeAssistantId, assistants, currentAssistant, resetActiveAssistant } = assistant;
  const draftConversationId = routeConversationId === undefined ? activeConversationId : routeConversationId;
  const switchingChats = draftConversationId !== activeConversationId;
  const key = draftConversationId ? `chat:${draftConversationId}` : `new:${activeAssistantId ?? ''}`;
  const { store, entry, draft } = useComposerDraft(key);
  const { text: input, files: selectedFiles, images: imageReferences } = draft;
  const updatePaintedArea = (sourceId: string, area?: PaintedArea) => {
    const { images, submitting } = entry.get();
    if (submitting || images[0]?.mediaId !== sourceId) return;
    entry.update({ images: [{ ...images[0], paintedArea: area }, ...images.slice(1)] });
  };
  const { selectedModel, setSelectedModel, models, modelCatalog = [], catalogStatus, retryCatalog } = useModels();
  const {
    messages,
    addStreamingAssistantMessage,
    addUserMessage,
    reconcileUserMessageIdentity,
    associateRunWithMessages = () => undefined,
    updateStreamingAssistantMessage,
    updateStreamingAssistantContentItem,
    removeStreamingFlagFromAssistantMessage,
    discardStreamingAssistantMessage = removeStreamingFlagFromAssistantMessage,
    markRunAssistantMessageIncomplete = () => undefined,
    completeStreamingAssistantMessage,
    updateStreamingAssistantReasoning,
    addRunFailure = () => undefined,
    clearRunFailure = () => undefined,
    retryDraft,
    consumeRetryDraft = () => undefined,
  } = useMessages();
  const { settings } = useSettings();
  const voiceInput = useVoiceComposerInput(activeConversationId);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [isStoppingRun, setIsStoppingRun] = useState(false);
  const visibleDraft = useRef<typeof entry | null>(null);
  useLayoutEffect(() => {
    visibleDraft.current = entry;
    return () => { visibleDraft.current = null; };
  }, [entry]);
  const [isUpdatingConversationModel, setIsUpdatingConversationModel] = useState(false);
  const { pendingInstructions, setPendingInstructions } = usePromptInstructions();
  const { conversationService, runChatService, computersService, imageService, mediaService } = useServices();
  const selectedComputer = useSelectedComputer(computersService, computerOwner, computerId);
  const computerUnavailable = Boolean(computerId) && selectedComputer?.status !== 'ready';
  const computerUnavailableMessage = computerStatusMessages[selectedComputer?.status ?? 'unavailable'];
  const computerScope = useRef({ ownerId: computerOwner, service: computersService, id: computerId, unavailable: computerUnavailable });
  computerScope.current = { ownerId: computerOwner, service: computersService, id: computerId, unavailable: computerUnavailable };
  const {
    pendingRuns,
    registerPendingRun,
    markPendingRunCancelling,
    setPendingRunApproval,
    clearPendingRun,
    isConversationWaiting,
  } = useRunActivity();


  useEffect(() => {
    logger.log(`ActiveConvoId updated in inputarea: ${activeConversationId}`);
  }, [activeConversationId]);

  useEffect(() => {
    logger.log(`activeAssistantId updated:`, activeAssistantId);
  }, [activeAssistantId]);

  useEffect(() => {
    if (!retryDraft || retryDraft.conversationId !== draftConversationId) return;

    entry.update({ text: retryDraft.text });
    consumeRetryDraft();
    requestAnimationFrame(() => textareaRef.current?.focus());
  }, [draftConversationId, consumeRetryDraft, retryDraft, entry]);

  const isWaitingForResponse = isConversationWaiting(activeConversationId);
  const activePendingRun = activeConversationId ? pendingRuns.get(activeConversationId) : undefined;
  const isActiveRunCancelling = activePendingRun?.statusDetail === 'cancelling';
  const { inputConversation, selectedInputModel, inputModel, runToolNames, onRequestScope, requested,
    chatTools, attachmentLabel, reasoning, limits, review, audio, attachmentIssue, canUseFast, placeholder, accept } =
    useComposerModel({ conversation, assistant, modelCatalog, selectedModel, draft, voiceInput, switchingChats,
      computerOwner, messages });
  const attachmentIssueId = useId();
  const mediaTray = useRef<HTMLDivElement>(null);
  const selectImageReference = useCallback((image: SelectedImageReference) => {
    const { images, files } = entry.get();
    if (!images.some(item => item.mediaId === image.mediaId)) {
      const issue = attachmentLimitIssue(files.map(attachmentSize), images.length + 1, limits);
      if (voiceInput.active && images.length + files.length >= 4) toast.error('Voice mode accepts up to four images.');
      else if (issue) toast.error(issue);
      else if (!limits?.maxAttachments && !limits?.maxImages && images.length >= 4) toast.error('Choose up to four saved images.');
      else entry.update({ images: [...images, image] });
    }
    requestAnimationFrame(() => textareaRef.current?.focus());
  }, [entry, limits, voiceInput.active]);
  const { append, handleAttachment, removeFile, handlePaste } = useFileAttachments(entry, limits);
  const capacity = attachmentCapacity(limits, imageReferences.length);
  const [uploading, setUploading] = useState(0);
  const [percent, setPercent] = useState<number>();
  const [fastOwner, setFastOwner] = useState<string>();
  const fastKey = JSON.stringify([computerOwner, selectedInputModel]);
  const fastMode = canUseFast && fastOwner === fastKey;
  const editingEnabled = allowsResolvedTool(runToolNames, 'edit_image');
  const selectionUpload = useRef<AbortController | null>(null);
  useLayoutEffect(() => () => selectionUpload.current?.abort(),
    [entry, imageService, computerOwner, selectedInputModel, editingEnabled, voiceInput.active]);
  // Snapshot permission on Send or Queue, before file uploads and chat setup.
  const companionConsent = React.useContext(RunConsent);

  const getChatResponse = async (input: string, convoId: string, accepted: () => void,
    companion: SendRunChatMessageOptions['companion'], images?: SendRunChatMessageOptions['images'],
    imageMediaIds?: string[], imageEditSelection?: SendRunChatMessageOptions['imageEditSelection']): Promise<void> => {
    logger.log(`ConvoId when sending message: ${convoId}`);

    // An omitted settings object makes the server inherit the conversation's old reasoning effort.
    const validatesReasoningEffort = Boolean(hostedModelRouteLabel(selectedInputModel));
    const overrideReasoning = reasoning.allowed.length > 0
      || (validatesReasoningEffort && inputConversation?.settings?.reasoningEffort !== undefined);

    logger.log(`Active conversation id: ${activeConversationId}`);

    const conversationId = convoId;

    let streamedText = '';
    const streamedTextByContentItemId = new Map<string, string>();
    let streamedIntermediateText = '';
    let streamedReasoning = '';
    const streamedReasoningByContentItemId = new Map<string, string>();
    let completedMessageContent: MessageContentItem[] | undefined;
    let completedMessageId: string | undefined;
    let currentRunId = '';

    const getDisplayContent = (content: MessageContentItem[]) => content.filter((item) => (
      retainIntermediateContent(item, settings.showIntermediateMessages)
      && (settings.showReasoningText !== false || item.type !== 'reasoning_text')
      && retainToolContent(item, settings.showToolInvocations !== false)
    ));

    const responseActions: RunResponseActions = {
      completeStreamingAssistantMessage, markRunAssistantMessageIncomplete, discardStreamingAssistantMessage,
      addRunFailure, markConversationActivity, clearPendingRun, setPendingRunApproval,
    };
    const getResponseState = () => ({
      conversationId, currentRunId, streamedText, completedMessageContent, completedMessageId,
      retryDraft: images?.length || imageMediaIds?.length ? undefined : input,
    });

    addStreamingAssistantMessage(conversationId, { renderKey: crypto.randomUUID() });

    const response = await runChatService.sendMessageWithRunStream(
      input,
      conversationId,
      {
        ...(selectedInputModel && { model: selectedInputModel }),
        ...(fastMode && { fastMode: true }),
        ...(audio.options && { audioUnderstanding: audio.options }),
        ...(review.options && { videoUnderstanding: review.options }),
        ...(computerId ? { computerId } : {}),
        ...(resume?.conversationId === conversationId && resume.computerId === computerId ? { workspaceId: resume.workspaceId } : {}),
        ...(overrideReasoning
          ? { settings: { ...inputConversation?.settings, reasoningEffort: reasoning.effort } }
          : {}),
        images,
        imageMediaIds,
        ...(imageEditSelection ? { imageEditSelection } : {}),
        tools: chatTools,
        providerStreamingEnabled: settings.streamingEnabled,
        ...(companion && { companion }),
      },
      {
        onRunCreated: async (runId, _conversationId, triggerMessageId) => {
          accepted();
          if (resume?.conversationId === conversationId) clearResume();
          logger.log(`Created run ${runId} for conversation ${conversationId}`);

          if (triggerMessageId) {
            reconcileUserMessageIdentity(input, conversationId, triggerMessageId);
          }

          associateRunWithMessages(conversationId, runId, triggerMessageId);
          currentRunId = runId;
          clearRunFailure(conversationId, runId);
          registerPendingRun(conversationId, runId);
        },
        onMessageDelta: async (delta, data, sequence) => {
          if (!delta) {
            return;
          }

          const contentItemId = typeof data?.contentItemId === 'string' ? data.contentItemId : 'gaia_text_1';
          const nextTextContentItemText = `${streamedTextByContentItemId.get(contentItemId) ?? ''}${delta}`;

          streamedTextByContentItemId.set(contentItemId, nextTextContentItemText);
          streamedText += delta;

          updateStreamingAssistantMessage(conversationId, nextTextContentItemText, { contentType: 'text', contentItemId, receivedSequence: sequence });
        },
        onIntermediateMessageDelta: async (delta, data: any, sequence) => {
          if (!retainIntermediateContent({ type: 'intermediate_text', contentItemId: data?.contentItemId }, settings.showIntermediateMessages) || !delta) {
            return;
          }

          streamedIntermediateText += delta;
          updateStreamingAssistantMessage(conversationId, data?.text ?? streamedIntermediateText, {
            contentType: 'intermediate_text',
            contentItemId: data?.contentItemId,
            receivedSequence: sequence,
          });
        },
        onToolInvocationUpdated: async (toolInvocation, _data, sequence) => {
          if (toolInvocation?.type === 'tool_invocation' && retainToolContent(toolInvocation, settings.showToolInvocations !== false)) {
            updateStreamingAssistantContentItem(conversationId, toolInvocation, { receivedSequence: sequence });
          }
        },
        onReasoningDelta: async (reasoningDelta, data, sequence) => {
          if (settings.showReasoningText === false || !reasoningDelta) {
            return;
          }

          const contentItemId = typeof data?.contentItemId === 'string' ? data.contentItemId : undefined;

          if (contentItemId) {
            const reasoningText = `${streamedReasoningByContentItemId.get(contentItemId) ?? ''}${reasoningDelta}`;

            streamedReasoningByContentItemId.set(contentItemId, reasoningText);
            updateStreamingAssistantContentItem(conversationId, { type: 'reasoning_text', contentItemId, text: reasoningText }, { receivedSequence: sequence });

            return;
          }

          streamedReasoning += reasoningDelta;
          updateStreamingAssistantReasoning(conversationId, streamedReasoning);
        },
        onReasoningDone: async (reasoningText, data, sequence) => {
          if (settings.showReasoningText === false || !reasoningText) {
            return;
          }

          updateStreamingAssistantContentItem(conversationId, { type: 'reasoning_text', contentItemId: data?.contentItemId, text: reasoningText }, { receivedSequence: sequence });

          if (typeof data?.contentItemId === 'string') {
            streamedReasoningByContentItemId.set(data.contentItemId, reasoningText);
          }

          streamedReasoning = '';
          updateStreamingAssistantReasoning(conversationId, '');
        },
        onMessageCompleted: async (data) => {
          const content = data?.message?.content;

          completedMessageId = data?.message?.id ?? completedMessageId;

          if (Array.isArray(content)) {
            const displayContent = getDisplayContent(content);

            completedMessageContent = displayContent;

            if (!displayContent.length && !hasViewableWebSources(data?.message)) {
              return;
            }

            completeStreamingAssistantMessage(displayContent, conversationId, {
              messageId: completedMessageId,
              ...(currentRunId ? { runId: currentRunId } : {}),
              ...getSavedMessageMetadata(data?.message),
              ...(typeof data?.message?.sequence === 'number' ? { sequence: data.message.sequence } : {}),
            });
            markConversationActivity(conversationId, 'assistant_message', undefined, data?.message?.sequence);
          } else {
            removeStreamingFlagFromAssistantMessage(conversationId);
          }
        },
        onIntermediateMessageCompleted: async (data: any) => {
          const content = data?.message?.content;

          if (Array.isArray(content)) {
            content
              .filter((item: any) => (item?.type === 'intermediate_text' || item?.type === 'text')
                && retainIntermediateContent({ ...item, type: 'intermediate_text' }, settings.showIntermediateMessages))
              .forEach((item: any) => updateStreamingAssistantMessage(conversationId, item.text ?? '', {
                contentType: 'intermediate_text',
                contentItemId: item.contentItemId,
                skipIfIntermediateTextAlreadyRepresented: true,
              }));
            streamedIntermediateText = '';
          }
        },
        onApprovalRequired: async (approval) => {
          setPendingRunApproval(conversationId, currentRunId, approval);
        },
        onApprovalApproved: async (data) => {
          if (typeof data?.approvalRequestId === 'string') {
            setPendingRunApproval(conversationId, currentRunId, null, { expectedApprovalRequestId: data.approvalRequestId });
          }
        },
        onApprovalRejected: async (data) => {
          if (typeof data?.approvalRequestId === 'string') {
            setPendingRunApproval(conversationId, currentRunId, null, { expectedApprovalRequestId: data.approvalRequestId });
          }
        },
        onRunCancelled: async () => {
          clearPendingRun(conversationId);
        },
        onError: async () => {
          clearPendingRun(conversationId);
        },
      }
    ).catch((error: unknown) => {
      reconcileRunStreamError(error, getResponseState(), responseActions);

      throw error;
    });

    if (response.runId) accepted();
    reconcileRunChatResponse(response, getResponseState(), responseActions, getDisplayContent);
  };

  const createConversationForDraft = async (submitted: typeof draft) => {
    const title = createConversationTitle(submitted.text, 20);
    const assistant = currentAssistant ?? assistants.find(item => item.id === activeAssistantId);
    const id = activeAssistantId
      ? await addConversation(title, assistant?.model ?? selectedModel, undefined, activeAssistantId, { activate: false })
      : await addConversation(title, selectedModel, pendingInstructions ?? undefined, undefined, { activate: false, delegation: submitted.delegation });
    if (!store.active) return;
    if (!id) throw new Error('Conversation creation did not return an ID.');

    const target = store.forKey(`chat:${id}`);
    target.update({
      text: submitted.text, files: submitted.files, images: submitted.images,
      interactiveRequestScope: submitted.interactiveRequestScope, submitting: true,
    });
    const snapshot = target.get();
    entry.removeSubmitted(submitted);
    entry.update({ submitting: false });
    if (!activeAssistantId) {
      if (entry.get().delegation === submitted.delegation) entry.update({ delegation: { enabled: false } });
      setPendingInstructions(current => current === pendingInstructions ? null : current);
    }
    return { id, target, snapshot };
  };

  const handleSendMessage = async (companion: SendRunChatMessageOptions['companion']) => {
    const submitted = entry.get();
    if (attachmentIssue || switchingChats || submitted.submitting || submitted.reading) return;
    if (!voiceInput.active && (isWaitingForResponse || isUpdatingConversationModel || computerUnavailable || !input.trim())) return;

    const originalSelection = selectionRevision.current;
    const canSendFromSelection = () => store.active && computerScope.current.ownerId === computerOwner
      && computerScope.current.service === computersService && selectionRevision.current === originalSelection
      && (!activeConversationId || computerScope.current.id === computerId) && !computerScope.current.unavailable;

    let accepted = false;
    let target = entry;
    let targetSubmission = submitted;
    let conversationId = activeConversationId;
    const mediaIds = imageReferences.map(image => image.mediaId);
    entry.update({ submitting: true });
    try {
      let painted: Awaited<ReturnType<typeof imageService.preparePaintedSelection>> | undefined;
      const base = submitted.images[0];
      if (base?.paintedArea) {
        const fileIssue = paintedEditFileIssue(submitted.files, true);
        if (fileIssue) {
          toast.error(fileIssue);
          return;
        }
        if (voiceInput.active || inputModel?.supportsTools !== true || inputModel.supportsConversationalImageEditing || !editingEnabled) {
          toast.error('Choose a chat model with Image Editing enabled or remove the painted selection.');
          return;
        }
        const controller = new AbortController();
        selectionUpload.current = controller;
        try {
          painted = await imageService.preparePaintedSelection(base.mediaId, base.paintedArea.png,
            base.paintedArea.model, submitted.images.length + submitted.files.length, controller.signal);
        } catch {
          if (!controller.signal.aborted) toast.error('Could not prepare the painted selection. Your draft was kept. Check the image editor and try again.');
          return;
        } finally {
          if (selectionUpload.current === controller) selectionUpload.current = null;
        }
        if (controller.signal.aborted || visibleDraft.current !== entry || !canSendFromSelection()) return;
      }
      if (voiceInput.active) {
        if (await voiceInput.send(input, selectedFiles, mediaIds)) {
          entry.removeSubmitted(submitted);
          if (visibleDraft.current === entry) onMessageAccepted?.();
        }
        return;
      }

      let images: SendRunChatMessageOptions['images'];
      if (selectedFiles.some(file => file.sourceFile)) {
        const controller = new AbortController();
        selectionUpload.current = controller;
        try {
          images = await prepareAttachments(selectedFiles, mediaService, computerOwner ?? '',
            !!limits?.maxVideoUploadBytes, controller.signal, (index, value) => {
              setUploading(index);
              setPercent(value);
            }, limits?.uploadPartBytes);
        } catch (error) {
          if (!controller.signal.aborted) toast.error(recordingUploadError(error));
          return;
        } finally {
          if (selectionUpload.current === controller) selectionUpload.current = null;
          setUploading(0);
        }
        if (controller.signal.aborted || visibleDraft.current !== entry || !canSendFromSelection()) return;
      } else {
        images = selectedFiles.map(file => ({ type: file.type, data: `data:${file.type};base64,${file.data}` }));
      }

      if (!conversationId) {
        const created = await createConversationForDraft(submitted);
        if (!created) return;
        conversationId = created.id;
        target = created.target;
        targetSubmission = created.snapshot;
        if (visibleDraft.current === entry) await setActiveConversation(conversationId);
      }

      if (!canSendFromSelection()) return;
      if (!activeConversationId && computerId) {
        await computersService.setPreference(computerId, conversationId);
        if (!canSendFromSelection()) return;
      }

      const saved = imageReferences.map((image, index) => ({ type: 'url', data: image.url,
        mediaId: image.mediaId, urlExpiresAt: image.urlExpiresAt,
        ...(index === 0 && painted?.selection.maskSourceMediaId === image.mediaId ? { editSelection: painted.preview } : {}),
      }));
      addUserMessage(input, conversationId, painted ? [...saved, ...images] : [...images, ...saved],
        { renderKey: crypto.randomUUID() });
      markConversationActivity(conversationId, 'user_message');
      await getChatResponse(input, conversationId, () => {
        if (accepted) return;
        accepted = true;
        target.removeSubmitted(targetSubmission);
        target.update({ submitting: false });
        if (visibleDraft.current === entry) onMessageAccepted?.();
      }, companion, images, mediaIds, painted?.selection);
    } catch (error) {
      if (!store.active) return;
      logger.error('Error sending message:', error);
      if (conversationId) clearPendingRun(conversationId);
      toast.error(!conversationId && !voiceInput.active
        ? 'GAIA could not create the conversation. Your draft was kept.'
        : 'GAIA could not start the response.');
    } finally {
      if (!accepted) target.update({ submitting: false });
    }
  };

  const followUp = useQueuedRunMessage({
    scope: JSON.stringify([computerOwner, activeConversationId, computerId, resume?.workspaceId, activeAssistantId,
      selectedInputModel, reasoning.effort, chatTools]),
    conversationId: activeConversationId, runId: activePendingRun?.runId, waiting: isWaitingForResponse,
    eligible: !!computerOwner && !!activeConversationId && !switchingChats && !draft.submitting && !draft.reading && !computerUnavailable && !isUpdatingConversationModel
      && !isActiveRunCancelling && !voiceInput.active && !selectedFiles.length && !imageReferences.length,
    text: input, service: runChatService, companion: companionConsent, send: handleSendMessage,
  });

  const handleStopRun = async () => {
    if (!activePendingRun?.runId || isStoppingRun || isActiveRunCancelling) {
      return;
    }

    try {
      setIsStoppingRun(true);

      const result = await runChatService.cancelRun(activePendingRun.runId);

      if (result.status === 'cancelled') {
        if (activeConversationId) {
          clearPendingRun(activeConversationId, { runId: activePendingRun.runId });
        }
      } else if (activeConversationId) {
        markPendingRunCancelling(activeConversationId, activePendingRun.runId);
      }

      setIsStoppingRun(false);
    } catch (error) {
      logger.error('Error cancelling run:', error);
      toast.error('Failed to stop the current response.');
      setIsStoppingRun(false);
    }
  };

  useLayoutEffect(() => {
    const textarea = textareaRef.current;
    if (!textarea) return;

    const fit = () => {
      textarea.style.height = 'auto';
      textarea.style.height = `${textarea.scrollHeight}px`;
    };

    fit();
    if (typeof ResizeObserver === 'undefined') return;

    // Reflow wrapped draft text when the chat pane narrows beside attachments.
    let width = textarea.clientWidth;
    const observer = new ResizeObserver(() => {
      if (width === textarea.clientWidth) return;
      width = textarea.clientWidth;
      fit();
    });
    observer.observe(textarea);

    return () => observer.disconnect();
  }, [input]);

  const handleInputModelChange = async (newModel: string) => {
    if (currentAssistant) {
      return;
    }

    if (!activeConversationId) {
      setSelectedModel(newModel);

      return;
    }

    logger.log(`Updating model for conversation ${activeConversationId} to ${newModel}`);

    setIsUpdatingConversationModel(true);
    try {
      await conversationService.updateConversationModel(activeConversationId, newModel);
      if (inputConversation) {
        updateConversation(activeConversationId, inputConversation.title, newModel, inputConversation.instructions);
      }
    } catch (error) {
      logger.error(`Failed to update model for conversation ${activeConversationId}:`, error);
      toast.error('Failed to update the conversation model.');
    } finally {
      setIsUpdatingConversationModel(false);
    }
  };

  const voiceTitle = voiceCallActive ? 'Return to active call' : 'Start voice call';
  return (
    <div className="input-wrapper">
      <ImageEditSelectionReceiver onSelect={selectImageReference} />
      {aboveInput}
      <div className="input-container">
        <AssistantDraftChip assistant={currentAssistant} hasConversation={Boolean(activeConversationId)}
          onClear={resetActiveAssistant} />

        {limits?.maxAttachments && selectedFiles.length + imageReferences.length > 1 && (
          <div className="composer-attachment-count">
            <span role="status">{selectedFiles.length + imageReferences.length} of {limits.maxAttachments} attachments</span>
            <button type="button" disabled={draft.submitting} onClick={() => {
              const control = mediaTray.current?.querySelector<HTMLSelectElement>('.video-review select');
              control?.focus({ preventScroll: true });
              control?.scrollIntoView({ block: 'center' });
            }}>Review options</button>
          </div>
        )}
        <div className="composer-media" ref={mediaTray}>
          <ComposerAttachments key={key} files={selectedFiles} images={imageReferences} model={inputModel}
            editingEnabled={editingEnabled} layeringEnabled={!voiceInput.active && allowsResolvedTool(runToolNames, 'layerize_image')}
            allowPainting={!voiceInput.active} onRemoveFile={removeFile}
            onPaintedAreaChange={updatePaintedArea} busy={draft.submitting}
            onRemoveImage={mediaId => entry.update({ images: entry.get().images.filter(item => item.mediaId !== mediaId) })} />
          {audio.controls && <AudioReview controls={audio.controls} busy={draft.submitting} />}
          {review.controls && <VideoReview controls={review.controls} busy={draft.submitting} />}
        </div>
        {uploading > 0 && (
          <div className="composer-upload" role="status">
            <span>{percent === 100 ? 'Verifying' : 'Uploading'} recording {uploading} of {selectedFiles.filter(file => file.sourceFile).length}</span>
            <progress aria-label="Upload progress" max="100" value={percent} />
            {percent !== undefined && <span>{percent}%</span>}
            <button type="button" onClick={() => {
              selectionUpload.current?.abort();
              toast.info('Upload canceled. Your attachments are still in the draft.');
            }}>Cancel</button>
          </div>
        )}
        {attachmentIssue && (
          <div id={attachmentIssueId} className="composer-attachment-warning" role="status">
            <WarningAmberRoundedIcon aria-hidden="true" fontSize="inherit" />
            <span>{attachmentIssue}</span>
          </div>
        )}

        <div className="textarea-row">
          <textarea
            ref={textareaRef}
            aria-describedby={attachmentIssue ? attachmentIssueId : undefined}
            value={input}
            onChange={(e: ChangeEvent<HTMLTextAreaElement>) => entry.update({ text: e.target.value })}
            onKeyPress={(e: KeyboardEvent) => {
              if (followUp.queued || (isWaitingForResponse && !voiceInput.active)) {
                if (e.key === 'Enter' && !e.shiftKey && (followUp.queued || followUp.canQueue)) {
                  e.preventDefault();
                  followUp.enqueue();
                }
                return;
              }

              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                void handleSendMessage(companionConsent);
              }
            }}
            onPaste={handlePaste}
            rows={1}
            disabled={voiceInput.busy}
            placeholder={placeholder}
          />
        </div>

        <div className="toolbar-row">
          <input
            ref={fileInputRef}
            type="file"
            accept={accept}
            disabled={voiceInput.busy}
            multiple
            onChange={event => {
              void handleAttachment(event);
              event.currentTarget.value = '';
            }}
            style={{ display: 'none' }}
          />
          <button type="button" className="icon-button attach-button" aria-label={attachmentLabel} title={attachmentLabel}
            disabled={voiceInput.busy} onClick={() => fileInputRef.current?.click()}>+</button>
          {!voiceInput.active && inputModel?.inputModalities?.includes('audio') && (
            <AudioAttachmentRecorder limit={limits?.maxAudioRecordingSeconds} maxDuration={limits?.maxAudioDurationSeconds}
              key={key} append={append}
              disabled={draft.submitting || switchingChats || selectedFiles.length + draft.reading >= capacity} />
          )}
          <ComputerSelector key={selectionScope} conversationId={activeConversationId || undefined} value={computerId} ownerId={computerOwner} observation={selectedComputer} onChange={selectComputer} />
          {desktopActions}
          <a className="icon-button" href={import.meta.env.BASE_URL + "desk"} target="_blank" rel="noopener noreferrer"
            title="Desk" aria-label="Open Desk in a new tab"><InboxOutlined fontSize="small" /></a>

          <button
            className="icon-button"
            onClick={onVoiceCallRequest}
            title={voiceTitle}
            aria-label={voiceTitle}
          >
            <HeadsetMicIcon />
          </button>

          {activeConversationId && <VoiceConversationHistory key={`voice-history:${activeConversationId}`} conversationId={activeConversationId} />}
          {activeConversationId && <ConversationSubagentsButton />}
          {onRequestScope && (
            <button type="button" className="interactive-request"
              aria-label="Interactive answer for this message" aria-pressed={requested}
              title="Allow the model to use interactive controls for this message"
              disabled={draft.submitting || isUpdatingConversationModel || followUp.queued}
              onClick={() => entry.update({ interactiveRequestScope: requested ? undefined : onRequestScope })}>
              {requested ? <CheckRoundedIcon aria-hidden /> : <DashboardOutlinedIcon aria-hidden />}
              Interactive
            </button>
          )}

          <div className="send-button">
            <GenerationSettingsMenu
              processing={review.settings || canUseFast ? <>
                {review.settings && <ProcessingSetting controls={review.settings} busy={draft.submitting} />}
                {canUseFast && <section className="generation-settings-menu__section">
                  <label className="generation-settings-delegation">
                    <span><strong>Fast mode</strong><small>Faster responses at a higher price.</small></span>
                    <input type="checkbox" role="switch" aria-label="Fast mode" checked={!!fastMode} disabled={draft.submitting}
                      onChange={event => setFastOwner(event.target.checked ? fastKey : undefined)} />
                  </label>
                </section>}
              </> : undefined}
              models={models}
              modelCatalog={modelCatalog}
              catalogStatus={catalogStatus}
              onRetryCatalog={retryCatalog}
              selectedModel={selectedInputModel}
              selectedEffort={reasoning.effort}
              allowedEfforts={reasoning.allowed}
              modelSelectionDisabled={Boolean(currentAssistant) || isUpdatingConversationModel || voiceInput.active}
              effortSelectionDisabled={isWaitingForResponse || isUpdatingConversationModel || voiceInput.active}
              modelLocked={Boolean(currentAssistant)}
              onModelChange={model => void handleInputModelChange(model)}
              onEffortChange={reasoning.setEffort}
              delegation={!activeConversationId && !activeAssistantId
                ? { enabled: draft.delegation.enabled, onChange: enabled => entry.update({ delegation: { enabled } }),
                  preference: draft.delegation, onPreference: delegation => entry.update({ delegation }) }
                : undefined}
            />
            {followUp.queued
              ? <button type="button" className="chat-follow-up" onClick={followUp.cancel}>Unqueue message</button>
              : followUp.canQueue && <button type="button" className="chat-follow-up" onClick={followUp.enqueue}>Queue message</button>}
            <ComposerSendButton voiceInput={voiceInput} isWaitingForResponse={isWaitingForResponse}
              isStoppingRun={isStoppingRun} isActiveRunCancelling={isActiveRunCancelling}
              isUpdatingConversationModel={isUpdatingConversationModel || computerUnavailable || Boolean(followUp.queued)}
              draftBusy={Boolean(attachmentIssue) || switchingChats || draft.submitting || draft.reading > 0} hasText={Boolean(input.trim())}
              hasAttachments={selectedFiles.length > 0 || imageReferences.length > 0}
              onSend={() => handleSendMessage(companionConsent)} onStop={handleStopRun} />
          </div>

        </div>
        {followUp.queued && <output className="chat-computer-tool-hint">Queued in this tab. Sends when this Run completes. Editing cancels the queue.</output>}
        {resume && resume.conversationId === activeConversationId && resume.computerId === computerId &&
          <div className="chat-computer-tool-hint">Continue in workspace {resume.workspaceId.slice(0, 8)} <button type="button" onClick={clearResume}>Remove</button></div>}
        {computerUnavailable && <p className="chat-computer-tool-hint">
          <output>{computerUnavailableMessage}</output>
          {selectedComputer && selectedComputer.status !== 'checking' && <> {' '}<button type="button" onClick={selectedComputer.refresh}>Check again</button></>}
        </p>}
        {!computerUnavailable && <ComputerToolsHint computerId={computerId} toolNames={runToolNames} assistant={currentAssistant} />}
      </div>

      {voiceInput.error && <div className="voice-composer-feedback voice-composer-error" role="alert">{voiceInput.error}</div>}
      <div className="response-warning">GAIA can make mistakes. Please double-check responses.</div>

    </div>
  );
};

export default InputArea;
