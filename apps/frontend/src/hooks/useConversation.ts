import { useContext } from 'react';
import { ConversationContext } from '../contexts/ConversationContext';

export const useConversation = () => {
  const context = useContext(ConversationContext);
  if (!context) {
    throw new Error('useConversationContext must be used within a ConversationProvider');
  }
  return context;
};