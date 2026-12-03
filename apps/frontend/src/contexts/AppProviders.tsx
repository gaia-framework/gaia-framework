import React from 'react';
import { ProjectsProvider } from './ProjectsProvider';
import { ModelsProvider } from "./ModelsProvider";
import { AudioProvider } from './AudioProvider';
import { SettingsProvider } from './SettingsProvider';
import { ServicesProvider } from './ServicesProvider';
import { PromptInstructionsProvider } from './PromptInstructionsProvider';
import { AssistantProvider } from './AssistantProvider';
import { ConversationProvider } from './ConversationProvider';
import { MessagesProvider } from './MessagesProvider';
import { NotificationsProvider } from './NotificationsProvider';
import { RunActivityProvider } from './RunActivityProvider';
import { SidebarProvider } from './SidebarProvider';
import { UserSessionChannelProvider } from './UserSessionChannelProvider';
import { UserSessionPresenceProvider } from './UserSessionPresenceProvider';
import { UserEventsProvider } from './UserEventsProvider';
import { VoicesProvider } from './VoicesProivder';
import { CustomInstructionsProvider } from './CustomInstructionsProvider';

function composeProviders(...providers: React.ComponentType<{ children: React.ReactNode }>[]) {
  return ({ children }: { children: React.ReactNode }) =>
    providers.reduceRight(
      (acc, Provider) => <Provider>{acc}</Provider>,
      children
    );
}

const AppProviders = composeProviders(
  ServicesProvider,
  SettingsProvider,
  CustomInstructionsProvider,
  AudioProvider,
  ModelsProvider,
  VoicesProvider,
  PromptInstructionsProvider,
  UserSessionChannelProvider,
  UserEventsProvider,
  NotificationsProvider,
  ConversationProvider,
  ProjectsProvider,
  UserSessionPresenceProvider,
  MessagesProvider,
  RunActivityProvider,
  AssistantProvider,
  SidebarProvider
);

export default AppProviders;
