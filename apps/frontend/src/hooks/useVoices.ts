import { useContext } from 'react';
import { VoicesContext } from '../contexts/VoicesContext';

const useVoices = () => {
  const context = useContext(VoicesContext);
  if (!context) {
    throw new Error('useVoices must be used within a VoiceProvider');
  }

  return context;
};

export default useVoices;